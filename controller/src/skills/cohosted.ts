// Return persona lines; queue.announceExchange owns TTS and playback.
// settings.llm.segmentRuntime selects model tool calls or code-side data gathering.
// Direct mode fetches and checks grounding before its single structured model call.

import { djAgent, djObject } from '../llm/sdk.js';
import { buildSegmentTools, fetchSegmentData, dataBlock } from '../llm/segment-tools.js';
import * as settings from '../settings.js';
import { cohostedSkillSchema, cohostedSkillSystem } from '../llm/internal/prompts/cohosted-skill.js';
import { withoutStandIns } from '../broadcast/stand-in-policy.js';
import { groundingDecision, isSourceRubric, requiresGrounding, type GroundingIssue } from './abstain-policy.js';
import type { ProgrammeFeatureEvidence } from '../broadcast/programme-feature-context.js';
import { episodeBriefEvidenceRefs } from '../broadcast/episode-brief.js';
import { stripEpisodeCta } from '../broadcast/episode-cta.js';
import {
  MIDSHOW_MAX_TURN_CHARS,
  MIDSHOW_MAX_TURN_SENTENCES,
  populatedEvidenceRefs,
} from '../llm/internal/prompts/dialogue.js';
import { cleanRuArtistName, cleanRuTrackTitle, countRuChatMentions, findRuSpeechViolations, isRussianPersona, ruSpeechRetryNote, sanitizeRuSpokenLine, shouldAcceptRuRetry } from '../llm/internal/prompts/ru-speech-guard.js';

interface Persona {
  id: string;
  name?: string;
  soul?: string;
  language?: string;
  tts?: unknown;
  [key: string]: unknown;
}

interface CohostedResult {
  aired: boolean;
  lines: Array<{ persona: Persona; text: string }> | null;
  reason: string | null;
  outcome?: 'no_data' | 'source_failure' | 'model_standdown';
  evidence?: 'web' | 'none';
  sourceIssue?: GroundingIssue | null;
  /** Nothing aired because every line was a stand-in (stand-in-policy). */
  standIn?: boolean;
}

type CohostedObject = {
  reason?: unknown;
  air?: unknown;
  lines?: Array<{
    speaker?: unknown;
    text?: unknown;
    turnKind?: unknown;
    intent?: unknown;
    replyTo?: unknown;
    evidenceRef?: unknown;
  }>;
} | undefined;

type AgentRunner = (args: Record<string, unknown>) => Promise<{ object?: unknown; steps?: number; toolCalls?: unknown[] }>;
type ObjectRunner = (args: Record<string, unknown>) => Promise<unknown>;

function agentDeadlineMs(): number {
  return settings.get().llm?.agentTimeoutMs ?? 45000;
}

// Wall-clock guard for the pool path's single structured call, the same reason
// deadlinedSegmentObject exists in _agent.ts: djObject carries no deadline of
// its own and a grammar-constrained model can ramble inside an unbounded string
// field all the way to the output-token cap. The agent path gets the same
// ceiling through djAgent's own `timeoutMs`.
async function deadlinedObject(runObject: ObjectRunner, args: Record<string, unknown>): Promise<unknown> {
  const ms = agentDeadlineMs();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`co-hosted segment call exceeded ${ms}ms deadline`)), ms);
  try {
    return await runObject({ ...args, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function runCohostedCapability({
  capability, host, guests, context, situation, segmentState, forced = false, onData,
  programmeEvidence = null, sourcePreflightError = null, recap = null,
  runAgent = djAgent as unknown as AgentRunner,
  runObject = djObject as unknown as ObjectRunner,
}: {
  capability: any;
  host: Persona;
  guests: Persona[];
  context: any;
  situation: string;
  segmentState: any;
  forced?: boolean;
  programmeEvidence?: ProgrammeFeatureEvidence | null;
  sourcePreflightError?: string | null;
  recap?: string | null;
  // Sees every result the skill's tool returns, on both paths (the weather
  // segment records what its tool handed over). Never fatal.
  onData?: (kind: string, data: unknown) => void;
  runAgent?: AgentRunner;
  runObject?: ObjectRunner;
}): Promise<CohostedResult> {
  const cast = [host, ...guests];
  const grounded = requiresGrounding(capability);
  const episodeBrief = programmeEvidence?.episode.brief ?? null;
  const programmeDialogue = Boolean(isSourceRubric(capability) && episodeBrief);
  const isRu = isRussianPersona(host);
  const dialoguePriorText = [
    recap,
    episodeBrief && 'topic' in episodeBrief ? episodeBrief.topic : null,
    episodeBrief && 'mainQuestion' in episodeBrief ? episodeBrief.mainQuestion : null,
  ].filter((value): value is string => Boolean(String(value || '').trim()));
  const dialogueContract = (sourceData: unknown) => {
    const evidenceRefs = [...new Set([
      ...populatedEvidenceRefs(sourceData),
      ...episodeBriefEvidenceRefs(episodeBrief),
    ])];
    return {
      system: cohostedSkillSystem({ capability, host, guests, grounded, episodeBrief }),
      schema: cohostedSkillSchema(cast, {
        programmeDialogue,
        evidenceRefs,
        priorText: programmeDialogue ? dialoguePriorText : null,
      }),
      ask: programmeDialogue
        ? `Write the complete 4–6-turn programme discussion now. Use the episode question, ask/answer/react/disagree gently, and finish with a callback. Every fact turn must cite one supplied evidenceRef: ${evidenceRefs.join(', ') || '(none)'}.`
        : isRu
        ? `Write the complete co-hosted discussion now. CRITICAL: when air is true, lines MUST contain EXACTLY ${cast.length} items in exact order [${cast.map((p) => p.id).join(', ')}] — one turn per host, never ${cast.length + 1} items.`
        : 'Write the complete co-hosted discussion now.',
    };
  };

  let out: CohostedObject;
  let capturedToolData: unknown = null;
  let promptSourceData: unknown = null;
  let contract: ReturnType<typeof dialogueContract> | null = null;
  let evidence: 'web' | 'none' = 'none';
  let sourceIssue: GroundingIssue | null = null;
  const hasZeroInputTool = typeof capability?.toolFn === 'function' && !Object.keys(capability?.toolInputs || {}).length;

  if (settings.get().llm?.segmentRuntime === 'direct' || isSourceRubric(capability) || (isRu && hasZeroInputTool)) {
    // Pool mode: fetch in code, decide in code, one structured call. A skill
    // that writes from the moment survives a failed fetch (it writes from its
    // brief, as it always could); a GROUNDED one gets no model call unless a
    // programme source rubric fails closed without external evidence, using
    // the same rule and wording as the solo pool path in runCapability.
    const data = sourcePreflightError
      ? { error: sourcePreflightError }
      : await fetchSegmentData(capability, context, segmentState);
    capturedToolData = data;
    try { onData?.(capability.kind, data); } catch { /* observation is never fatal */ }
    const grounding = groundingDecision(capability, data);
    evidence = grounding.evidence;
    sourceIssue = grounding.issue;
    if (grounding.reason) {
      return {
        aired: false, lines: null, reason: grounding.reason,
        outcome: grounding.issue || 'no_data', evidence, sourceIssue,
      };
    }
    promptSourceData = data;
    contract = dialogueContract(promptSourceData);
    const { system, schema, ask } = contract;
    out = await deadlinedObject(runObject, {
      system,
      prompt: `${situation}${promptSourceData && !(promptSourceData as any).error ? dataBlock(promptSourceData) : ''}\n\n${ask}`,
      schema,
      temperature: 0.9,
      kind: 'generateCohostedSkill',
    }) as CohostedObject;
  } else {
    // Agent mode: the model calls the skill's tool itself, so the grounding
    // check runs on what the tool reported back rather than on what the prompt
    // asked for. A single usable result clears the run; the reason kept is the
    // most recent failure, for the log.
    let usableSeen = false;
    let blocked: string | null = null;
    let blockedIssue: GroundingIssue | null = null;
    contract = dialogueContract(null);
    const { system, schema, ask } = contract;
    const tools = buildSegmentTools(context, segmentState, [capability], {
      onResult: (kind, data) => {
        capturedToolData = data;
        try { onData?.(kind, data); } catch { /* observation is never fatal */ }
        const decision = groundingDecision(capability, data);
        if (decision.reason) {
          blocked = decision.reason;
          blockedIssue = decision.issue;
        } else {
          usableSeen = true;
          evidence = decision.evidence;
          sourceIssue = decision.issue;
        }
      },
    });

    const { object } = await runAgent({
      system,
      messages: [{ role: 'user', content: `${situation}\n\n${ask}` }],
      tools,
      schema,
      // Discovery (step 0) + exactly one committed done-tool attempt (step 1),
      // pinned for the same reason as directorAgent's cap in _agent.ts: djAgent's
      // default of 8 grows an "I already declined" trail on providers that don't
      // comply on the first forced attempt, and was the direct cause of a run
      // burning the FULL agentTimeoutMs before recovery got a turn (#555).
      maxSteps: 2,
      temperature: 0.9,
      kind: 'generateCohostedSkill',
      timeoutMs: agentDeadlineMs(),
    });
    out = object as CohostedObject;

    if (!usableSeen && grounded) {
      return {
        aired: false,
        lines: null,
        reason: blocked || 'the skill obtained no usable source data for the discussion',
        outcome: blockedIssue || 'no_data',
        evidence: 'none',
        sourceIssue: blockedIssue,
      };
    }
  }

  if (out?.air === false) {
    const reason = String(out.reason || '').trim() || 'nothing usable to discuss';
    if (forced && !grounded) throw new Error(`skill "${capability.skill || capability.kind}" declined the forced co-hosted discussion`);
    return { aired: false, lines: null, reason, outcome: 'model_standdown', evidence, sourceIssue };
  }

  const byId = new Map(cast.map((persona) => [persona.id, persona]));
  const mapCohostLines = (raw: CohostedObject) => (raw?.lines || []).map((line) => ({
    persona: byId.get(String(line.speaker || '')),
    speaker: String(line.speaker || ''),
    text: programmeEvidence
      ? stripEpisodeCta(isRu ? sanitizeRuSpokenLine(line.text) : String(line.text || '').trim())
      : (isRu ? sanitizeRuSpokenLine(line.text) : String(line.text || '').trim()),
    turnKind: line.turnKind,
    intent: line.intent,
    replyTo: line.replyTo,
    evidenceRef: line.evidenceRef,
  }));
  let lines = mapCohostLines(out);
  const usableLineCount = (items: typeof lines) => programmeDialogue
    ? items.length >= 4 && items.length <= 6 && new Set(items.map(line => line.persona?.id).filter(Boolean)).size >= 2
    : items.length === cast.length;
  if (!programmeDialogue && (!usableLineCount(lines) || lines.some((line) => !line.persona || !line.text))) {
    throw new Error(`skill "${capability.skill || capability.kind}" produced no co-hosted discussion`);
  }
  const programmeIssues = (raw: CohostedObject, mapped: typeof lines) => {
    if (!programmeDialogue || !contract) return [];
    const parsed = contract.schema.safeParse({
      reason: String(raw?.reason || '').trim() || 'programme discussion',
      air: true,
      lines: mapped,
    });
    return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
  };
  const validationIssues = programmeIssues(out, lines);
  if (isRu || validationIssues.length) {
    const npArtist = cleanRuArtistName(context?.nowPlaying?.artist);
    const npTitle = cleanRuTrackTitle(context?.nowPlaying?.title, npArtist);
    const ignoreNames = [context?.activeShow?.name, context?.nowPlaying?.title, context?.nowPlaying?.artist, npArtist, npTitle].filter(Boolean).map(String);
    const evalCohost = (ls: { text: string }[]) => {
      const v = findRuSpeechViolations(ls.map((l) => l.text).join('\n'), { ignoreNames });
      if (countRuChatMentions(ls) > 0) v.push('упоминание чата в рубрике середины часа');
      return v;
    };
    const violations = isRu ? evalCohost(lines) : [];
    if (violations.length || validationIssues.length) {
      const draftText = lines.map((l) => `${l.persona?.name || 'DJ'}: ${l.text}`).join('\n');
      try {
        const retryData = promptSourceData ?? capturedToolData;
        const retryContract = contract!;
        const structureNote = validationIssues.length
          ? `\n\nREWRITE THE INVALID DIALOGUE. Keep the evidence and linked conversation, but make every turn at most ${MIDSHOW_MAX_TURN_SENTENCES} short sentences and ${MIDSHOW_MAX_TURN_CHARS} characters, vary each turn's meaning, and do not restate the already-given opening topic. Validation failures: ${validationIssues.join('; ')}.`
          : '';
        const ruNote = violations.length ? ruSpeechRetryNote(violations, draftText) : '';
        const retryPrompt = `${situation}${retryData && !(retryData as any).error ? dataBlock(retryData) : ''}\n\n${retryContract.ask}${structureNote}${ruNote}`;
        const retryOut = await deadlinedObject(runObject, {
          system: retryContract.system,
          prompt: retryPrompt,
          schema: retryContract.schema,
          temperature: 0.85,
          kind: 'generateCohostedSkill',
        }) as CohostedObject;
        if (retryOut?.air !== false && retryOut?.air !== undefined) {
          const retryLines = mapCohostLines(retryOut);
          if (usableLineCount(retryLines) && retryLines.every((l) => l.persona && l.text)) {
            const retryViolations = evalCohost(retryLines);
            const retryProgrammeIssues = programmeIssues(retryOut, retryLines);
            if (
              !retryProgrammeIssues.length
              && (!violations.length || shouldAcceptRuRetry(violations, retryViolations))
            ) {
              out = retryOut;
              lines = retryLines;
            }
          }
        }
      } catch {
        // A failed rewrite cannot make invalid programme dialogue safe to air.
      }
    }
  }
  if (programmeIssues(out, lines).length) {
    return {
      aired: false, lines: null, reason: 'the programme dialogue did not satisfy its spoken bounds after one rewrite',
      standIn: true, outcome: 'model_standdown', evidence, sourceIssue,
    };
  }
  // The gate drops a stand-in before TTS (queue.speakable), so `lines` leaves
  // it out: callers report and record these lines as what aired. A discussion
  // with nothing left is a stand-down the callers already back off on, not a
  // failed render, and that holds for a forced run too.
  const spoken = withoutStandIns(lines, cast.map((persona) => persona.name || ''));
  if (programmeDialogue && !contract?.schema.safeParse({
    reason: String(out?.reason || '').trim() || 'programme discussion',
    air: true,
    lines: spoken,
  }).success) {
    return {
      aired: false, lines: null, reason: 'the programme dialogue lost its linked 4–6-turn shape after speech guards',
      standIn: true, outcome: 'model_standdown', evidence, sourceIssue,
    };
  }
  if (!spoken.length) {
    return {
      aired: false, lines: null, reason: 'the DJs wrote stand-ins, not lines, so nothing aired',
      standIn: true, outcome: 'model_standdown', evidence, sourceIssue,
    };
  }
  return {
    aired: true,
    lines: spoken.map(({ persona, text }) => ({ persona: persona!, text })) as Array<{ persona: Persona; text: string }>,
    reason: String(out?.reason || '').trim() || null,
    evidence,
    sourceIssue,
  };
}
