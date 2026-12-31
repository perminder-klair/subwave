// One ownership seam for the stateless listener-request paths. Both the normal
// cascade and "more like this" spend model time before queueing; capture the
// writer before that work and validate the result after echo-guard regeneration.
// The row the request will queue behind is captured at the same moment and
// returned as `linkPrev`, with the rows behind it the request paths show a
// prompt (queue.requestIntroAhead) as `linkSeen`, for the caller to hand to
// queue.push(): a pick queued while the model writes must not become the
// track the line is judged against (#2607), and a line naming the track on
// air must not air after the picks queued behind it (#2610).

import * as dj from '../llm/dj.js';
import { withDeadline } from '../llm/sdk.js';
import { guardIntro } from '../util/request-guard.js';
import { autoVoiceAllowed } from './voice-policy.js';
import { requestsAllowed } from './dj-budget.js';
import * as session from './session.js';
import { queue } from './queue.js';
import type { LinkRow, Persona } from './queue/types.js';
import type { HostSpeechStamp } from './session.js';
import { dedicationSpeech } from '../alexa/dedications.js';
import type { RequestDedication } from './request-ledger.js';

export interface QueuedRequestIntro {
  introScript: string | null;
  introPersona: Persona | null;
  introHostSpeech: HostSpeechStamp | null;
  guard: string | null;
  failure?: string | null;
  // The row ahead of the request when the prompt was built, and the rows
  // behind it then that a request prompt is shown (queue.requestIntroAhead()).
  // Pass both to queue.push().
  linkPrev: LinkRow | null;
  linkSeen: LinkRow[];
}

export async function generateQueuedRequestIntro(
  args: Record<string, unknown>,
  requestText: string,
  generate: (args: Record<string, unknown>) => Promise<string> = dj.generateIntro,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<QueuedRequestIntro> {
  const owner = session.captureAutomaticHostSpeech(session.onAirPersona());
  const { linkPrev, linkSeen } = queue.requestIntroAhead();
  const dedication = args.dedication as RequestDedication | null | undefined;
  const { dedication: _dedication, ...promptArgs } = args;
  const deadlineAt = options.timeoutMs == null ? null : Date.now() + Math.max(0, options.timeoutMs);
  const runGenerate = async (input: Record<string, unknown>): Promise<string> => {
    const withSignal = options.signal ? { ...input, signal: options.signal } : input;
    if (deadlineAt == null) return generate(withSignal);
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw new Error('request intro deadline');
    return withDeadline(remaining, 'request intro', deadlineSignal => {
      const signal = options.signal && deadlineSignal
        ? AbortSignal.any([options.signal, deadlineSignal])
        : options.signal || deadlineSignal;
      return generate(signal ? { ...input, signal } : input);
    });
  };
  // Past the hard token cap with requests not exempt, the request still
  // queues and acks; it just airs without a written intro.
  try {
    const script = autoVoiceAllowed() && requestsAllowed()
      ? await runGenerate({ ...promptArgs, requestText, persona: owner.persona })
      : null;
    // The retry must see no listener-derived text at all, or it can echo again:
    // the request text is withheld, and so is the missed artist's NAME (the miss
    // itself stays flagged, so the retry is still honest about the stand-in).
    const { missedArtist: _missedArtist, ...withoutListenerText } = promptArgs;
    const guarded = await guardIntro(script, requestText, () =>
      runGenerate({ ...withoutListenerText, persona: owner.persona }));
    const current = session.finalizeAutomaticHostSpeech(guarded.script, owner);
    const introScript = dedication?.target
      ? [dedicationSpeech(dedication.target, dedication.locale), current.text].filter(Boolean).join(' ')
      : current.text;
    return {
      introScript: introScript || null,
      introPersona: current.persona,
      introHostSpeech: current.hostSpeech,
      guard: guarded.guard,
      linkPrev,
      linkSeen,
    };
  } catch (err) {
    console.error(`[request] optional intro failed: ${err instanceof Error ? err.message : String(err)}`);
    // A dedication is user-visible request metadata, not optional LLM copy.
    // Keep the deterministic announcement when intro generation is unavailable.
    return {
      introScript: dedication?.target
        ? dedicationSpeech(dedication.target, dedication.locale)
        : null,
      introPersona: null,
      introHostSpeech: null,
      guard: null,
      failure: 'intro-failed',
      linkPrev,
      linkSeen,
    };
  }
}
