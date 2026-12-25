// One side of a DJ Hot Mix seam from its fitted grid, pure: the rule in
// hot-mix-grid.ts's header, in a module of its own so the bar structure
// (bar-structure.ts) is measured and read on the very line a seam plans on
// without importing the stored-grid readers.

import type { FittedGridResult } from './fitted-grid.js';
import { fittedGridDecision, kickShiftedSegments, type FittedGridPolicyOptions } from './fitted-grid-policy.js';
import type { SeamSegment, SeamSide } from './hot-mix-seam.js';

// THE OFF-BEAT PIECE. Where the kick stops, mostly in an intro or an outro, Beat
// This! can lock onto the off-beat (a hat, an echo) for 9 to 65 beats, its
// downbeats with it. The fit rightly gives those beats a segment of their own,
// at the main segment's tempo and half a beat off its line, and the trust
// figures say nothing about it, because the rest of the track is clean. Of 430
// tracks of one station's Hot Mix sets, 7 have such a piece with the final0
// model and 21 with small0. A seam on it would put one track's off-beats on the
// other's kicks, and its bars, counted with the rest, move every phrase counted
// past it. So its bar line is not read: no seam is placed there, and the bar
// structure leaves it out. The rest of the track stands.
//
// Only a SHORT piece is taken for a misreading, a quarter of the main
// segment's beats at most. A longer one is as good a reading as the main
// segment: one of those tracks sits half a beat off through its whole second
// half, 323 beats after a long break, with both models. The safe transition
// still reads the piece (`line` below): it matches no beat against another.
export const OFF_BEAT_MAX_SHARE = 0.25;
const OFF_BEAT_MIN_PHASE = 0.4;    // beats off the main line, 0.5 at most
const OFF_BEAT_TEMPO = 0.01;       // past it no seam reads the segment anyway

export function offBeatPiece(s: SeamSegment, main: SeamSegment): boolean {
  if (s === main || s.beats > main.beats * OFF_BEAT_MAX_SHARE || Math.abs(s.periodUs / main.periodUs - 1) > OFF_BEAT_TEMPO) return false;
  const period = main.periodUs / 1000;
  const end = (x: SeamSegment) => x.anchorMs + ((x.beats - 1) * x.periodUs) / 1000;
  const beats = (s.anchorMs > main.anchorMs ? s.anchorMs - end(main) : main.anchorMs - end(s)) / period;
  return Math.abs(beats - Math.round(beats)) >= OFF_BEAT_MIN_PHASE;
}

// The segment spanning the most time, the first on a tie (grid-fit.ts
// gridAnswer, which takes the track's tempo from it).
const mainOf = (segments: SeamSegment[]): SeamSegment =>
  segments.reduce((m, s) => ((s.beats - 1) * s.periodUs > (m.beats - 1) * m.periodUs ? s : m));

// The fewest beats a bar Hot Mix plans on (header: a two-beat bar is held).
export const MIN_BEATS_PER_BAR = 3;

// The policy options every Hot Mix decision passes (header).
export const HOT_MIX_GRID_OPTIONS: Readonly<Required<FittedGridPolicyOptions>> = Object.freeze({
  barsOnMainSegment: true,
  barsFromKicks: true,
});

// `side` is what a beat match may read: no downbeat while the bars are held,
// nor on an off-beat piece.
// `line` is the fitted bar line, held or not, for the safe transition alone
// (hot-mix-grid.ts safeSideOf).
export type HotMixGridSide =
  | { ok: true; side: SeamSide; bars: boolean; held: string[]; line: SeamSegment[] }
  | { ok: false; reason: string };

// One side from its fit (null: no stored grid) and its head tempo
// (tracks.bpm, the policy's optional reference). Pure.
export function hotMixSideOf(fit: FittedGridResult | null, headBpm?: number | null): HotMixGridSide {
  if (!fit) return { ok: false, reason: 'no beat grid measured' };
  if (!fit.ok) return { ok: false, reason: `no beat grid fitted (${fit.reason})` };
  const d = fittedGridDecision(fit.grid, headBpm, HOT_MIX_GRID_OPTIONS);
  if (!d.bpm) return { ok: false, reason: `beat grid tempo not trusted (${d.held.join('; ')})` };
  const g = fit.grid;
  const wholeBar = g.beatsPerBar != null && g.beatsPerBar >= MIN_BEATS_PER_BAR;
  const bars = d.bars && wholeBar;
  const held = d.bars && !wholeBar ? [...d.held, `bars: ${g.beatsPerBar} beats a bar, a half-bar reading`] : d.held;
  const placed = bars ? kickShiftedSegments(g.segments, d.kick?.shift ?? 0) : g.segments;
  const main = mainOf(placed);
  return {
    ok: true,
    bars,
    held,
    line: placed,
    side: {
      bpm: g.bpm,
      beatsPerBar: g.beatsPerBar,
      residualMs: g.residualMs,
      segments: placed.map((s) => (bars && !offBeatPiece(s, main) ? { ...s } : { ...s, downbeatMs: null })),
    },
  };
}
