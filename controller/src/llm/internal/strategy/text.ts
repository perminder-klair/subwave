// djText — free-text DJ generation (intros, links, idents, skill segments).
//
// Runs inside withFailover (primary→fallback on host-unreachable) with a
// transient-retry on the active leg. Resolves its model + sampling per leg, so a
// primary→fallback switch across different providers picks the right path.

import { generateText } from 'ai';
import { withFailover } from '../core/failover.js';
import { withTransientRetry } from '../core/retry.js';
import { stripThinking, truncationError, usageOf, perfOf, warningsOf, failureDiagnostics } from '../core/pure.js';
import { llmCallOptions, repeatPenaltyApplies, samplingWithLocalKnobs } from '../provider/capabilities.js';
import { personaLanguages, resolveMaxOutputTokens } from '../../../settings.js';
import { foldLabels, scriptLeakVerdict, type ScriptLeak } from '../../../util/script-leak-policy.js';
import { rememberWriterSources } from '../../../util/script-leak-sources.js';
import { logEvent } from '../../../observability/events.js';
import { judgeHostNames } from '../../../broadcast/host-name-guard.js';
import { findRuSpeechViolations, isRussianPersona, ruSpeechRetryNote, sanitizeRuSpokenLine, shouldAcceptRuRetry } from '../prompts/ru-speech-guard.js';
import type { WrongHost } from '../../../util/host-name-policy.js';
import { speechBoundaryDrop } from '../../../broadcast/speech-boundary-policy.js';

// Hard output-token cap. A reasoning model with no cap can generate until it
// fills the whole context window — one runaway <think> ramble then ties up the
// inference slot for minutes. Generous backstop for normal output (idents are
// ~150 tokens); raise it if you turn `llm.reasoning` on and need room for the
// chain-of-thought. The operator can override via settings.llm.maxOutputTokens
// (issue #712); 0 there keeps this default.
const MAX_TOKENS_TEXT = 4000;

// `speaker` is the persona the line will be spoken by. When a caller names it,
// the reply is checked for a word from a writing system the speaker's language
// does not use (util/script-leak-policy.ts), judged against everything the
// model was handed (system + prompt carry the names it may write), and a leak
// is regenerated ONCE, with a note naming the stray letters. The homelab
// default is slow, so never more than once. Look-alike letters alone (a
// Cyrillic а inside a Greek word) are folded into the word's script and the
// mended line comes back with no retry (the policy's `fold`). The retry's own
// answer is returned whatever it holds: queue.speakable is the gate that drops
// a line still leaking, so a dropped line is never recorded as said. Whatever
// comes back is remembered with the system prompt and prompt it was judged
// against (util/script-leak-sources.ts), never the retry's note, so the gate
// exempts the same names and only a line still leaking goes. Without
// `speaker` the call is unchanged.
//
// The same one regeneration also answers a line that names another station
// presenter who is not on the air (util/host-name-policy.ts, asked through
// broadcast/host-name-guard.ts): after an operator moved a live show to
// another host, every ident by the new host named the previous one as the
// voice on air. Both checks share the single retry, so a line is never
// generated more than twice. `handover` is the next-show nod the writer's
// prompt carried (undefined: the live one), so a presenter the prompt offered
// is never judged off the air. `suppliedNames` are the line's own credits the
// rule may take a persona-like word for (a link's track, an operator's
// instruction): the same list the speech gate gets as `credits`, so the writer
// never spends its retry on a line the gate would air. Never the whole prompt,
// whose recap can carry the previous host.
export async function djText(args: any): Promise<string> {
  const out = await djTextOnce(args);
  if (args?.speaker === undefined) return out;
  const sources = [args.system, args.prompt];
  const answer = (line: string) => {
    rememberWriterSources(line, sources);
    return line;
  };
  const languages = personaLanguages(args.speaker);
  const kind = args.kind || 'sdk.djText';
  const isRu = isRussianPersona(args.speaker) && kind !== 'generateAnnounceLinkFallback';
  const verdict = scriptLeakVerdict(out, { languages, names: sources, surface: 'speech', retry: true });
  let text = isRu ? sanitizeRuSpokenLine(out) : out;
  let note = '';
  // Look-alike letters, or a space missing before a name, are mended in
  // place: the line is right once they are, so it costs no second call.
  if (verdict.action === 'fold') {
    logEvent('speech.scriptLeak', { kind, stage: 'writer', outcome: 'folded', language: languages.primary, folded: foldLabels(verdict.folds) });
    text = verdict.text;
  } else if (verdict.action === 'regenerate') {
    const { leak } = verdict;
    logEvent('speech.scriptLeak', { kind, stage: 'retry', language: languages.primary, runs: leak.runs, scripts: leak.scripts });
    note += scriptLeakRetryNote(languages.primary, leak);
  }
  const host = judgeHostNames(text, {
    speaker: args.speaker, kind, retry: true, handover: args.handover,
    names: Array.isArray(args.suppliedNames) ? args.suppliedNames : [],
  });
  if (host.action === 'regenerate') {
    logEvent('speech.wrongHost', { kind, stage: 'retry', personaId: args.speaker?.id ?? null, named: host.named.map(n => n.personaId), said: host.named.map(n => n.said) });
    note += wrongHostRetryNote(args.speaker, host.named);
  }
  let ruViolations: string[] = [];
  const hasOtherRetry = Boolean(note);
  const ruIgnoreNames = Array.isArray(args.suppliedNames) ? args.suppliedNames.map((v: unknown) => String(v ?? '')) : [];
  const promptLeak = speechBoundaryDrop(text);
  if (promptLeak) {
    logEvent('speech.promptLeak', { kind, stage: 'retry', reason: promptLeak });
    note += '\n\nAIR BOUNDARY: the draft exposed internal prompt, field, metadata or editorial language. Rewrite it as plain listener-facing speech without those terms. If the supplied facts do not support a claim, omit that claim instead of explaining the uncertainty.';
  }
  if (isRu) {
    ruViolations = findRuSpeechViolations(text, { ignoreNames: ruIgnoreNames });
    if (ruViolations.length) {
      logEvent('speech.ruGuard', { kind, stage: 'retry', violations: ruViolations });
      note += ruSpeechRetryNote(ruViolations);
    }
  }
  if (!note) return answer(text);
  try {
    const retried = await djTextOnce({
      ...args,
      prompt: `${args.prompt}${note}`,
      seed: typeof args.seed === 'number' ? (args.seed + 1) % 2147483647 : args.seed,
    });
    const cleanRetried = isRu ? sanitizeRuSpokenLine(retried) : retried;
    const retryScript = scriptLeakVerdict(cleanRetried, { languages, names: sources, surface: 'speech', retry: true });
    const retryHost = judgeHostNames(cleanRetried, {
      speaker: args.speaker, kind, retry: true, handover: args.handover,
      names: Array.isArray(args.suppliedNames) ? args.suppliedNames : [],
    });
    if (speechBoundaryDrop(cleanRetried) || retryScript.action === 'regenerate' || retryHost.action === 'regenerate') {
      logEvent('speech.writerRetryRejected', { kind, reason: 'guard' });
      return answer('');
    }
    const accepted = retryScript.action === 'fold' ? retryScript.text : cleanRetried;
    if (ruViolations.length && !hasOtherRetry) {
      const retryViolations = findRuSpeechViolations(accepted, { ignoreNames: ruIgnoreNames });
      if (!shouldAcceptRuRetry(ruViolations, retryViolations)) {
        logEvent('speech.ruGuard', { kind, stage: 'retry-rejected', initial: ruViolations, retry: retryViolations });
        return answer('');
      }
      logEvent('speech.ruGuard', { kind, stage: 'retry-accepted', initial: ruViolations, retry: retryViolations });
    }
    return answer(accepted);
  } catch {
    return answer('');
  }
}

function wrongHostRetryNote(speaker: { name?: unknown } | null | undefined, named: readonly WrongHost[]): string {
  const self = typeof speaker?.name === 'string' && speaker.name.trim() ? speaker.name.trim() : 'the presenter on the air';
  return `\n\nPRESENTER: a draft of this line named ${named.map(n => `"${n.said}"`).join(', ')}, another presenter of this station who is not on the air now. You are ${self}. Write the line again as yourself: never introduce yourself, or the station, with another presenter's name.`;
}

function scriptLeakRetryNote(language: string, leak: ScriptLeak): string {
  return `\n\nWRITING SYSTEM: a draft of this line slipped letters from another writing system into it (${leak.runs.map((r) => `"${r}"`).join(', ')}). Write the line again in ${language}, in its own script, with no word from any other writing system. Names keep exactly the spelling given above.`;
}

async function djTextOnce({
  system,
  prompt,
  temperature = 0.9,
  topP = 0.95,
  repeatPenalty = 1.15,
  seed = null,
  maxOutputTokens = resolveMaxOutputTokens(MAX_TOKENS_TEXT),
  kind = 'sdk.djText',
  // Caller budgets/cancellation take precedence over the provider deadline.
  signal = undefined,
}: any): Promise<string> {
  return withFailover(
    kind,
    (err) => ({ user: prompt, ...failureDiagnostics(err) }),
    async (leg) => {
      const result = await withTransientRetry(kind, () => generateText({
        model: leg.model,
        instructions: system,
        prompt,
        temperature,
        topP,
        ...(seed != null ? { seed } : {}),
        maxOutputTokens,
        ...llmCallOptions(leg.cfg),
        ...(signal ? { abortSignal: signal } : {}),
      }), signal);
      // A free-text DJ script that hit the output-token cap is never a usable
      // reply — real scripts run ~150 tokens against the 4000-token backstop,
      // so 'length' means a reasoning model ran away mid-thought (issue #947:
      // it tied up the TTS GPU for minutes). Fail the call instead —
      // announce-path callers catch and skip the segment, so the station
      // stays on air, just without this talk break.
      const truncated = truncationError(result);
      if (truncated) throw truncated;
      const out = stripThinking(result.text);
      // Only record sampling knobs that actually reached the model — see
      // repeatPenaltyApplies() (currently false everywhere: ai-sdk-ollama v4
      // lost the per-call channel) and samplingWithLocalKnobs() for the
      // body-injection providers.
      const sampling: any = { temperature, top_p: topP, seed };
      if (repeatPenaltyApplies(leg.cfg)) sampling.repeat_penalty = repeatPenalty;
      samplingWithLocalKnobs(leg.cfg, sampling);
      return {
        value: out,
        via: 'ai-sdk',
        sampling,
        usage: usageOf(result),
        perf: perfOf(result),
        warnings: warningsOf(result),
        // Full, untruncated — the /debug surface shows the whole system prompt.
        extra: { system, user: prompt, response: out },
      };
    },
    undefined,
    signal,
  );
}
