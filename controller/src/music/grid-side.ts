// What a transition may read of one track's fitted grid, pure: the tempo and
// the bar line, each only as far as fitted-grid-policy.ts trusts it. The bar
// structure (bar-structure.ts) is measured on this line, and any reader that
// lines two tracks up can plan on the same one.
//
// The rule:
//   - no stored grid, no fit, or a tempo the policy holds: nothing to match
//     (`ok: false`);
//   - a trusted tempo with held bars: the segments come without their
//     downbeats, so no bar line is matched;
//   - both trusted: the fitted segments, on a bar of three or more beats, with
//     the bar lines the policy trusts (trustedBarSegments). Downbeats that agree
//     over the track trust every segment's. A drop or the kicks are measured on
//     the main segment and trust its bar line alone, moved by the kicks'
//     accepted shift: an intro, or an outro after a break, that the fit split
//     off keeps its beats and comes without its downbeat. A fit that settles on two-beat bars and was not
//     folded to 4/4 (grid-fit.ts, THE TWO-BEAT FOLD) would have half its bar
//     lines mid-bar: its bars are held here.
// A held part is never guessed back: a wrong bar line is worse than none.
//
// Both policy options are on here (GRID_SIDE_OPTIONS): kickEvidenceDue already
// measures the kicks for a reader with both. Every other reader of the policy
// keeps its defaults.

import type { FittedGridResult } from './fitted-grid.js';
import { fittedGridDecision, kickShiftedSegments, trustedBarSegments, type FittedGridPolicyOptions } from './fitted-grid-policy.js';

// One fitted grid segment (grid-fit.ts FittedGrid): its first beat, its period,
// its beat count and one downbeat (null: no bar line to read).
export interface GridSegment { anchorMs: number; periodUs: number; beats: number; downbeatMs: number | null }

export interface GridTiming {
  segments: GridSegment[];
  beatsPerBar: number | null;
  bpm: number | null;
  // The fit's median beat residual; absent or null = not reported.
  residualMs?: number | null;
}

// THE OFF-BEAT PIECE. Where the kick stops, mostly in an intro or an outro, Beat
// This! can lock onto the off-beat (a hat, an echo) for 9 to 65 beats, its
// downbeats with it. The fit rightly gives those beats a segment of their own,
// at the main segment's tempo and half a beat off its line, and the trust
// figures say nothing about it, because the rest of the track is clean. Of 430
// tracks of one station's mixed sets, 7 have such a piece with the final0
// model and 21 with small0. A mix on it would put one track's off-beats on the
// other's kicks, and its bars, counted with the rest, move every phrase counted
// past it. So its bar line is not read: nothing is mixed there, and the bar
// structure leaves it out. The rest of the track stands.
//
// Only a SHORT piece is taken for a misreading, a quarter of the main
// segment's beats at most. A longer one is as good a reading as the main
// segment: one of those tracks sits half a beat off through its whole second
// half, 323 beats after a long break, with both models. `line` below keeps
// the piece, for a reader that matches no beat against another.
export const OFF_BEAT_MAX_SHARE = 0.25;
const OFF_BEAT_MIN_PHASE = 0.4;    // beats off the main line, 0.5 at most
const OFF_BEAT_TEMPO = 0.01;       // past it the segment is another tempo

export function offBeatPiece(s: GridSegment, main: GridSegment): boolean {
  if (s === main || s.beats > main.beats * OFF_BEAT_MAX_SHARE || Math.abs(s.periodUs / main.periodUs - 1) > OFF_BEAT_TEMPO) return false;
  const period = main.periodUs / 1000;
  const end = (x: GridSegment) => x.anchorMs + ((x.beats - 1) * x.periodUs) / 1000;
  const beats = (s.anchorMs > main.anchorMs ? s.anchorMs - end(main) : main.anchorMs - end(s)) / period;
  return Math.abs(beats - Math.round(beats)) >= OFF_BEAT_MIN_PHASE;
}

// The segment spanning the most time, the first on a tie (grid-fit.ts
// gridAnswer, which takes the track's tempo from it).
const mainOf = (segments: GridSegment[]): GridSegment =>
  segments.reduce((m, s) => ((s.beats - 1) * s.periodUs > (m.beats - 1) * m.periodUs ? s : m));

// The fewest beats in a bar to mix on (header: a two-beat bar is held).
export const MIN_BEATS_PER_BAR = 3;

// The policy options every decision here passes (header).
export const GRID_SIDE_OPTIONS: Readonly<Required<FittedGridPolicyOptions>> = Object.freeze({
  barsOnMainSegment: true,
  barsFromKicks: true,
});

// `side` is what a beat match may read: no downbeat while the bars are held,
// on a segment whose bar line nothing placed, nor on an off-beat piece.
// `line` is the fitted bar line, held or not: a line that may be half a bar
// off is still on a beat.
export type GridSide =
  | { ok: true; side: GridTiming; bars: boolean; held: string[]; line: GridSegment[] }
  | { ok: false; reason: string };

// One side from its fit (null: no stored grid) and its head tempo
// (tracks.bpm, the policy's optional reference). Pure.
export function gridSideOf(fit: FittedGridResult | null, headBpm?: number | null): GridSide {
  if (!fit) return { ok: false, reason: 'no beat grid measured' };
  if (!fit.ok) return { ok: false, reason: `no beat grid fitted (${fit.reason})` };
  const d = fittedGridDecision(fit.grid, headBpm, GRID_SIDE_OPTIONS);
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
      segments: trustedBarSegments(g.segments, { ...d, bars }).map((s, i) => (offBeatPiece(placed[i], main) ? { ...s, downbeatMs: null } : { ...s })),
    },
  };
}
