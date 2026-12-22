// A DJ Hot Mix show's phrase-ready preference (show.hotMix.preferPhraseReady):
// which candidates a phrase mix (phrase-mix-policy.ts) can place, and the order
// that puts them first. Pure; phrase-ready.ts reads the facts.
//
// Why. A phrase seam needs measured bars on BOTH tracks and an intro that holds
// a phrase before its first hard kick, and a pick blind to both loses it often:
// over a week on one station 490 of 832 Hot Mix seams fell back to the searched
// placement, 286 because one side had no usable structure and 163 on the
// incoming intro alone. One unmeasured track costs the seam into it and the
// seam out of it.
//
// The tiers, judged on the incoming side of the planner's own checks:
//   0  phrase-ready: bars measured on the line the seam would be planned on
//      (hot-mix-grid.ts hotMixStructureFor), and an intro the planner enters on
//      at the show's phraseBars after the silence trim (incomingEntry, the
//      planner's own function, so the two can never disagree);
//   1  usable bars whose intro the planner would refuse;
//   2  no usable bars.
// The outgoing side is the predecessor's and is not the pick's to choose.
//
// A PREFERENCE, never a filter: every candidate stays, the order within a tier
// is the order it came in (nearest the target tempo first, or the soft
// re-rank's), and the answer is always a fresh array. A show without Hot Mix,
// or with either switch off, never asks: its candidates, order and prompt bytes
// are what they were.

import { hotMixOf } from './hot-mix-policy.js';
import { incomingEntry } from './phrase-mix-policy.js';
import { structurePoints } from './structure-policy.js';
import type { BarStructureRead } from './bar-structure.js';

export type PhraseReadyTier = 0 | 1 | 2;

export const PHRASE_READY_TIER_LABELS: Record<PhraseReadyTier, string> = {
  0: 'phrase-ready',
  1: 'structure measured, intro does not fit',
  2: 'no usable structure',
};

// The show's phraseBars while the preference is on (Hot Mix, its phrase mix and
// the switch), else null.
export function phraseReadyBarsOf(show: object | null | undefined): number | null {
  const hm = hotMixOf(show);
  return hm?.phraseMix && hm.preferPhraseReady ? hm.phraseBars : null;
}

// One candidate's tier. `cueInSec` is its silence trim's cue-in, 0 without one.
export function phraseReadyVerdict(structure: BarStructureRead, bars: number, cueInSec: number): { tier: PhraseReadyTier; why: string } {
  if (!structure.ok) return { tier: 2, why: structure.reason };
  const entry = incomingEntry(structurePoints(structure.bars), structure.bars.runs, bars, cueInSec);
  return entry.ok ? { tier: 0, why: 'intro fits' } : { tier: 1, why: entry.reason };
}

// Tier 0 first, then 1, then 2, each in the order it came. Never drops a
// candidate; always a fresh array.
export function preferPhraseReady<T>(items: readonly T[], tierOf: (t: T) => PhraseReadyTier): T[] {
  const tiers: [T[], T[], T[]] = [[], [], []];
  for (const t of items) tiers[tierOf(t)].push(t);
  return tiers.flat();
}

// The candidate flag the model reads: present only on tier 0.
export const PHRASE_READY_FLAG = 'phrase_ready';

// The one clause of pick guidance: a tie-breaker after flow.
export const PHRASE_READY_CLAUSE =
  '\n\nDJ Hot Mix: a candidate with "phrase_ready" lets the station phrase-mix into it; after flow, prefer it as a tie-breaker.';

export function phraseReadyClause(show: object | null | undefined): string {
  return phraseReadyBarsOf(show) == null ? '' : PHRASE_READY_CLAUSE;
}
