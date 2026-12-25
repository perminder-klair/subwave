// What a DJ Hot Mix pick reads of its candidates (each track's trusted tempo,
// whether its bars can be matched, its phrase-ready tier), without holding the event loop. A first read fits the
// track's grid and parses its bars, 1 to 4 ms, and a source pool can be
// thousands of tracks: read in one go, a cold pick stopped the controller for
// seconds.
//
// chooseOnHotMix reads in slices of SLICE_MS, then chooses in one synchronous
// step on what it read, so a choice is never made half on old facts and half on
// new. A grid can be measured again while it waits: the tracks the choice
// relies on are read once more, in the same step, and a changed one sends the
// whole list round again. The values, and so the choice and its order, are the
// ones a single synchronous read gives.
//
// Facts are kept by candidate object, not by id: a row outside the library is
// judged on its own fields.

import { fitsTempoWindow, type TempoWindow } from './hot-mix-policy.js';
import type { HotMixPickFacts } from './hot-mix-grid.js';
import * as library from './library.js';
import { phraseReadyTierOf } from './phrase-ready.js';
import type { PhraseReadyTier } from './phrase-ready-policy.js';
import { sliceYielder } from '../util/slice-yielder.js';

export interface HotMixWant {
  tempo: boolean;
  // The show's phraseBars, or null when it has no phrase-ready preference.
  bars: number | null;
  // Read tiers only inside this window: tracks outside it are never offered.
  within?: TempoWindow | null;
}

export interface HotMixFacts {
  tempoOf(track: unknown): number | null;
  // Whether the seam planner can match its bars; false for a track not read.
  syncedOf(track: unknown): boolean;
  // 2 (no usable structure) for a track that was not read.
  tierOf(track: unknown): PhraseReadyTier;
}

const MAX_READS = 3;
const UNREAD: HotMixPickFacts = Object.freeze({ bpm: null, synced: false });

const wantsTier = (want: HotMixWant, tempo: number | null) => want.bars != null && (!want.within || fitsTempoWindow(tempo, want.within));

async function readFacts(tracks: readonly unknown[], want: HotMixWant): Promise<HotMixFacts> {
  const mix = new Map<unknown, HotMixPickFacts>();
  const tiers = new Map<unknown, PhraseReadyTier>();
  const pause = sliceYielder();
  for (const t of tracks) {
    if (mix.has(t) || !t) continue;
    const read = want.tempo ? library.mixPickFactsFor(t) : UNREAD;
    const tempo = read.bpm;
    mix.set(t, read);
    if (pause.due()) await pause.now();
    if (wantsTier(want, tempo)) {
      tiers.set(t, phraseReadyTierOf(t, want.bars!));
      if (pause.due()) await pause.now();
    }
  }
  // The choice gets a turn of its own.
  await pause.now();
  return { tempoOf: (t) => mix.get(t)?.bpm ?? null, syncedOf: (t) => mix.get(t)?.synced ?? false, tierOf: (t) => tiers.get(t) ?? 2 };
}

function unchanged(t: unknown, facts: HotMixFacts, want: HotMixWant): boolean {
  const { bpm: tempo, synced } = want.tempo ? library.mixPickFactsFor(t) : UNREAD;
  if (tempo !== facts.tempoOf(t) || synced !== facts.syncedOf(t)) return false;
  return !wantsTier(want, tempo) || phraseReadyTierOf(t, want.bars!) === facts.tierOf(t);
}

/**
 * `choose` on facts read in slices, then `settle` on its answer in the same
 * step, so nothing else runs between the last check and what the caller
 * records. `reliesOn` names the tracks the answer offers (a handful).
 * `current` is false when their facts were still changing after MAX_READS
 * reads. `choose` may run more than once, so it changes nothing.
 */
export async function chooseOnHotMix<T, R, S>(
  tracks: readonly T[], want: HotMixWant, choose: (facts: HotMixFacts) => R, reliesOn: (answer: R) => readonly T[],
  settle: (answer: R, current: boolean, facts: HotMixFacts) => S,
): Promise<S> {
  for (let reads = 1; ; reads++) {
    const facts = await readFacts(tracks, want);
    const answer = choose(facts);
    const current = reliesOn(answer).every((t) => unchanged(t, facts, want));
    if (current || reads >= MAX_READS) return settle(answer, current, facts);
  }
}
