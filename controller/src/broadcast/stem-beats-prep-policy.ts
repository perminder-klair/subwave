// Stem Beats preparation for a held pair (#2723): which pairs may render, how
// much of the clock a render may spend, whether a pair may start rendering in
// the background as soon as its successor is queued, and whether a render
// prepared in the background may still be armed when the drain reaches it.
//
// Pure: queue.ts gathers the facts (both the drain and the background start)
// and broadcast/stem-beats.ts renders, and each asks here, so the drain and the
// background path can never judge one pair two ways. Pinned by
// scripts/stem-beats-prep-policy.test.ts.

import { HARD_DEADLINE_SEC } from './drain-policy.js';

// A render's own deadline is the time left before the pair's outgoing track
// airs, less this: the mixer commitment cutoff plus five seconds to publish.
export const STEM_BEATS_RENDER_RESERVE_SEC = HARD_DEADLINE_SEC + 5;
// No render starts with less budget than this, and none takes more.
export const STEM_BEATS_MIN_BUDGET_SEC = 20;
export const STEM_BEATS_MAX_BUDGET_SEC = 240;
// The least time left in which a render can start: its reserve plus its
// minimum budget.
export const STEM_BEATS_MIN_RUNWAY_SEC = STEM_BEATS_RENDER_RESERVE_SEC + STEM_BEATS_MIN_BUDGET_SEC;
// Missing grids and cues for the pair are filled first, bounded on their own
// so the render keeps its runway.
const EVIDENCE_MAX_MS = 20_000;
const EVIDENCE_RESERVE_SEC = HARD_DEADLINE_SEC + 35;

// The render budget for the time left, in ms; under STEM_BEATS_MIN_BUDGET_SEC
// no render starts.
export function stemBeatsRenderBudgetMs(remainingSec: number): number {
  return Math.min(STEM_BEATS_MAX_BUDGET_SEC * 1000, Math.floor((remainingSec - STEM_BEATS_RENDER_RESERVE_SEC) * 1000));
}

// The pair-evidence budget for the time left, in ms; zero or less prepares
// nothing. An unknown clock counts as none left.
export function stemBeatsEvidenceBudgetMs(remainingSec: number | null): number {
  return Math.min(EVIDENCE_MAX_MS, Math.floor(((remainingSec ?? 0) - EVIDENCE_RESERVE_SEC) * 1000));
}

// The render time a Stem Beats mix is allowed for when it is tried ahead of a
// Stem Blend that would also do. The longest of 17 on a live station took 97 s,
// and all five that ran out of time had been given 113 s or less.
export const STEM_BEATS_FULL_RENDER_SEC = 115;

// Whether a pair gets Stem Beats before Stem Blend. A pair Stem Blend can't mix
// always does. One that suits both does only where the operator asked for it
// (transitions.stemMixFirst), and only with a whole render's time left: nothing
// can stop a render that is running late, and it holds the analyzer until the
// time for a Stem Blend has gone too. Short of that the pair gets the Stem Blend
// it could have had.
export function stemBeatsGoFirst(facts: {
  blendSuits: () => boolean;
  preferred: boolean;
  remainingSec: number | null;
}): boolean {
  const roomFor = facts.remainingSec != null
    && facts.remainingSec >= STEM_BEATS_RENDER_RESERVE_SEC + STEM_BEATS_FULL_RENDER_SEC;
  return (facts.preferred && roomFor) || !facts.blendSuits();
}

type Occurrence = { track: { id?: string | null }; queuedAt?: string };

// One queued occurrence of the pair, which keeps the same recipe across render
// retries (music/stem-beats-pair.ts) and tells a repeated track's plays apart.
export function stemBeatsOccurrence(outgoing: Occurrence, incoming: Occurrence): string {
  return JSON.stringify([outgoing.track.id, outgoing.queuedAt, incoming.track.id, incoming.queuedAt]);
}

// Where the outgoing track's audio starts: its own clip seam's cue-in or its
// head trim, whichever is later. The splice may not land before it.
export function stemBeatsOutCueInSec(
  item: { stemSeam?: boolean; stemCueInSec?: number | null },
  trim: { cueInSec: number | null },
): number {
  return Math.max(item.stemSeam ? item.stemCueInSec ?? 0 : 0, trim.cueInSec ?? 0);
}

export type StemBeatsSeamVeto =
  | 'capped-or-cut'   // the outgoing track is capped or cut at a show boundary: the clip's tail never airs
  | 'incoming-trim';  // the clip starts from the successor's untrimmed head

export const STEM_BEATS_SEAM_VETO_WORDS: Record<StemBeatsSeamVeto, string> = {
  'capped-or-cut': 'the outgoing track is capped or cut at a show boundary',
  'incoming-trim': 'the incoming head has a silence trim',
};

// Whether anything about the seam itself rules Stem Beats out. A boundary cut
// may be given as a thunk, asked only when nothing cheaper has already vetoed,
// because resolving it reads the schedule.
export function stemBeatsSeamVeto(facts: {
  cappedExit: boolean;
  incomingTrimmed: boolean;
  boundaryCut: boolean | (() => boolean);
}): StemBeatsSeamVeto | null {
  if (facts.cappedExit) return 'capped-or-cut';
  if (facts.incomingTrimmed) return facts.boundaryCut === true ? 'capped-or-cut' : 'incoming-trim';
  const cut = typeof facts.boundaryCut === 'function' ? facts.boundaryCut() : facts.boundaryCut;
  return cut ? 'capped-or-cut' : null;
}

// Whether the splice a plan puts the seam at conflicts with an existing cue
// or trim on the outgoing track, or leaves the successor no head.
export function stemBeatsSpliceConflicts(
  cues: { outCueSec: number; inCueSec: number },
  outgoing: { outCueInSec: number; outTrimEndSec: number | null },
): boolean {
  return cues.outCueSec <= Math.max(10, outgoing.outCueInSec + 1)
    || cues.outCueSec > (outgoing.outTrimEndSec ?? Infinity)
    || cues.inCueSec <= 1;
}

export type BackgroundStartVeto =
  | 'off'           // Stem Beats off, or no pair drain (pairDrainActive)
  | 'sent'          // either side is already with the mixer
  | 'no-ids'        // either side has no library id
  | 'already'       // this outgoing occurrence already has a background render
  | 'ineligible'    // the drain would not hand the successor to the mixer
  | 'short-runway'; // unknown clock, or too little time left for a render

// Whether a held pair starts its render in the background as its successor
// is queued. The seam itself is judged after this, by stemBeatsSeamVeto. Every
// push asks, Stem Beats on or off, so the two facts that read the queue and the
// schedule are thunks, asked only once everything cheaper has passed.
export function backgroundStartVeto(facts: {
  enabled: boolean;
  sent: boolean;
  ids: boolean;
  already: boolean;
  successorIneligible: () => boolean;
  remainingSec: () => number | null;
}): BackgroundStartVeto | null {
  if (!facts.enabled) return 'off';
  if (facts.sent) return 'sent';
  if (!facts.ids) return 'no-ids';
  if (facts.already) return 'already';
  if (facts.successorIneligible()) return 'ineligible';
  const remaining = facts.remainingSec();
  if (remaining == null || remaining < STEM_BEATS_MIN_RUNWAY_SEC) return 'short-runway';
  return null;
}

// Whether the drain keeps waiting for a render prepared in the background,
// judged on the time left now, never when the render started: a skip or a fade
// can take the clock under the render's own reserve long before the deadline it
// was started with. Above the reserve, a render on an unmoved clock is still
// inside its own budget, so the wait is exactly as long as before.
export function preparedRenderWaitable(remainingSec: number | null): boolean {
  return remainingSec != null && remainingSec > STEM_BEATS_RENDER_RESERVE_SEC;
}

// Whether a new render waits for one that was abandoned while still running.
// Nothing can cancel the abandoned one (the analyzer request has no caller
// abort, and the worker finishes a job it has started), and until it settles
// it holds the analyzer slot and the stem extraction, so a render started
// beside it is refused. The wait lasts only while a render started after it
// could still have its minimum budget, judged on the time left now.
export function abandonedRenderWaitable(remainingSec: number | null): boolean {
  return remainingSec != null && remainingSec > STEM_BEATS_MIN_RUNWAY_SEC;
}

type Source = { sha256: string; bytes: number };
type Recipe = { timing: unknown; style: unknown; brightness: unknown };

// What a finished render was made from.
export interface PreparedStemBeats {
  outCueSec: number;
  inCueSec: number;
  beatsPlayback: Recipe & { gainsDb: readonly [number, number] };
  preview: { outgoing: { source: Source }; incoming: { source: Source } };
}

export type PreparedRenderVeto =
  | 'off'              // Stem Beats or the pair drain was switched off
  | 'not-adjacent'     // the pair is no longer next to each other
  | 'plan-changed'     // the pair no longer plans, or plans another recipe
  | 'source-changed'   // either recording is not the one the clip was made from
  | 'incoming-trim'    // the successor now has a head trim
  | 'splice-conflict'  // the splice now conflicts with a cue or trim
  | 'gain-changed';    // either side's station gain moved

export const PREPARED_RENDER_VETO_WORDS: Record<PreparedRenderVeto, string> = {
  off: 'Stem Beats or the pair drain was switched off',
  'not-adjacent': 'the pair is no longer adjacent',
  'plan-changed': 'the pair no longer plans the same recipe',
  'source-changed': 'a recording changed since the render',
  'incoming-trim': 'the incoming head now has a silence trim',
  'splice-conflict': 'the splice now conflicts with a cue or trim',
  'gain-changed': 'a station gain changed since the render',
};

// Whether a render prepared in the background may be armed now. Settings,
// evidence, trims and gains may all have moved while it ran, so each is read
// again by the caller and compared with what the render was made from.
export function preparedRenderVeto(render: PreparedStemBeats, now: {
  enabled: boolean;
  adjacent: boolean;
  // The pair's plan now, or null when it no longer plans.
  plan: (Recipe & { outgoing: { source: Source }; incoming: { source: Source } }) | null;
  incomingTrimmed: boolean;
  outCueInSec: number;
  outTrimEndSec: number | null;
  gainsDb: readonly [number, number];
}): PreparedRenderVeto | null {
  if (!now.enabled) return 'off';
  if (!now.adjacent) return 'not-adjacent';
  const made = render.beatsPlayback;
  if (!now.plan || JSON.stringify(now.plan.timing) !== JSON.stringify(made.timing)
    || now.plan.style !== made.style || now.plan.brightness !== made.brightness) return 'plan-changed';
  const sameSource = (a: Source, b: Source) => a.sha256 === b.sha256 && a.bytes === b.bytes;
  if (!sameSource(now.plan.outgoing.source, render.preview.outgoing.source)
    || !sameSource(now.plan.incoming.source, render.preview.incoming.source)) return 'source-changed';
  if (now.incomingTrimmed) return 'incoming-trim';
  if (stemBeatsSpliceConflicts(render, { outCueInSec: now.outCueInSec, outTrimEndSec: now.outTrimEndSec })) {
    return 'splice-conflict';
  }
  if (made.gainsDb[0] !== now.gainsDb[0] || made.gainsDb[1] !== now.gainsDb[1]) return 'gain-changed';
  return null;
}
