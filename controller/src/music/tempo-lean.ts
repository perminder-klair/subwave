// The DJ's lean towards a close tempo while New Style Stem Blend runs
// (broadcast/regular-stem-mode.ts pickTempoLeanEnabled). A blend needs two
// tempos within 6% (stem-tempo-match.ts), and a discovery tool finds plenty of
// those, but its shuffle showed the model about two in eight.
//
// A soft RANKING signal like the airing memory beside it: it reorders what the
// show's filters left and removes nothing. docs/internals/music.md has the
// measurements.

import { freshnessBiasedOrder, type AiredIndex } from './airing.js';
import { gridBpm } from './bar-metre.js';
import * as library from './library.js';
import { bpmCompat } from './mix.js';
import type { CandidateLike } from './recency.js';
import { cachedWholeBeatGrid } from './whole-beat-grid.js';

// Against the Math.random() base in [0,1), the same as the freshness term and
// the pool picker's own tempo term (picker.ts softRankByCompat).
export const TEMPO_LEAN_WEIGHT = 0.4;

// The most tracks the lean chooses between. The cap keeps it a lean: the best
// eight of a mood's two thousand tracks would all be the same tempo.
export const TEMPO_LEAN_DRAW = 60;

// The tempo the lean compares: the whole-track beat grid's, which is what a
// blend is planned on, else the library's. The library's is a coarse estimate
// (steps of 4 to 5%), and on 1,238 songs holding both it was past the blend's
// 6% on 198.
// The library's is read for the side that meets the seam: the anchor's exit, a
// candidate's entry.
export function leanBpmOf(track: { id?: string | null }, side: 'track' | 'head' | 'tail' = 'track'): number | null {
  const grid = cachedWholeBeatGrid(track?.id);
  return (grid && gridBpm(grid)) ?? library.bpmKeyFor(track, side).bpm;
}

// `list` is already freshness-shuffled and filtered. The first TEMPO_LEAN_DRAW
// are drawn again with the tempo term added; the rest keep their places. A
// track with no known tempo scores 0, like one that is far off.
export function leanTowardsTempo<T extends CandidateLike>(
  list: T[],
  anchorBpm: number | null,
  bpmOf: (song: T) => number | null,
  index: AiredIndex,
  nowMs: number,
): T[] {
  if (!anchorBpm || anchorBpm <= 0) return list;
  const drawn = freshnessBiasedOrder(list.slice(0, TEMPO_LEAN_DRAW), index, nowMs,
    song => TEMPO_LEAN_WEIGHT * bpmCompat(anchorBpm, bpmOf(song)));
  return [...drawn, ...list.slice(TEMPO_LEAN_DRAW)];
}
