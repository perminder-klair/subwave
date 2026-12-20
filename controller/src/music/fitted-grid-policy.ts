// When a fitted whole-track grid (music/grid-fit.ts, computed on read by
// music/fitted-grid.ts) may be trusted for its TEMPO and for its BARS. One
// decision for every caller; today the only one is the read-only report
// (scripts/grid-report.ts): nothing on air reads it yet. Pure.
//
// Only what the timestamps alone can decide. The inputs are the fit's own
// figures plus, optionally, the track's stored tempo (tracks.bpm, the head
// analysis's librosa reading). No setting changes the decision, and no
// measurement beyond the stored beat and downbeat times is assumed.
//
// The thresholds were set on a 300-track dry run of real whole-track grids,
// checked track by track, and are kept as they were there.
//
// The TEMPO is trusted only when the model held it with confidence:
//   - most detected beats sit on the fitted grid (coverage >= minCoverage),
//     OR the fitted tempo refines the head's own tempo (below);
//   - the main tempo covers most of the track (steady share >= minSteadyShare),
//     counted over every segment within STEADY_TEMPO_BAND of it: a live drummer
//     or a break splits a steady song into segments that all agree (the main
//     segment alone held 27 such songs out of the 300);
//   - at most maxBpm: the only confident grids above it on the dry run were
//     double-time readings (220 and 226 for songs near 110). Octave-safe: a
//     grid above it is held, never halved to fit.
// The refinement. The head's tempo is librosa beat_track over the first 40 s,
// quantised to the tempogram's lags (…112.35, 117.45, 123.05, 129.20…, about
// 5 % apart near 120): it can be off by half a step even when it found the
// right pulse. A fitted tempo within refineBand (10 %, a plain ratio, NEVER
// octave-folded) of the head agrees with it on the metrical level and is the
// more precise reading of the same pulse, so coverage is asked for only when
// the two disagree on the level (x2, x0.5, 3:2, x1.26…): a metrical
// correction needs the evidence coverage gives. Folding the ratio would let a
// double-time grid "refine" a head half its speed, which is exactly the error
// the coverage gate is there to stop. The steady share and the ceiling still
// apply. No head tempo (null, 0, absent) is the coverage rule alone.
//
// The BARS need the tempo trusted on its coverage (a tempo trusted only by
// the refinement keeps its bars held: coverage is what says the fitted beats
// sit where the music's do), a settled downbeat phase (beats per bar, and a
// downbeat on at least one segment), and the downbeats agreeing on that phase
// (agreement >= minDownbeatAgreement; one real track read 0.56, its bar line
// split across two phases).
//
// Or, the half-bar case. Beat This! often cannot tell beat 1 from beat 3 in
// the body of a 4/4 track: its downbeats land on phase p and p+2 alternately,
// the single-phase agreement falls under the gate although the tempo grid is
// excellent. Nearly every downbeat on that half-bar pair (`downbeatHalfbar` >=
// minHalfbar) says the bar line is one of two places, not which. Blind
// listening tests on half-bar tracks: the model's majority phase was right on
// 20 of 24; the drop rule (the beat where the biggest low-end change lands
// picks the half) matched 23 of 24 verdicts, and 14 of 15 on a fresh set when
// the drop was clear. A wrong bar line is worse than none (a phrase seam two
// beats off, where a plain beat mix was fine), so only a half-bar grid whose
// bar line a clear drop placed (`downbeatPhase` 'drop', `downbeatDropDb` >=
// minDropDb) has trusted bars. The drop is a bass measurement on the audio,
// which a stored grid does not carry: grid-fit.ts then leaves `downbeatPhase`
// null and the bars here stay HELD. That is the cautious direction, on
// purpose, until a later change measures the drop.
//
//   bpm  = (covered || refines) && steady >= 0.6 && bpm <= 200
//   bars = bpm && covered && phased && (agreement >= 0.75 || halfbarTrusted)
//
// Left out on purpose: the fit's residual and main-segment share are reported
// with the decision but gate nothing. Their one use in these rules was a
// rescue: standing the bar line on a main segment clean enough on its own
// (residual <= 8 ms, main share >= 0.8) when whole-track coverage misses,
// kept behind an operator switch that is off by default. With it off the
// decision above is the whole rule, so the conservative default is what is
// here; a rescue would come with its own change.

import type { FittedGrid } from './grid-fit.js';

// A segment counts towards the main tempo within this ratio of it.
export const STEADY_TEMPO_BAND = 0.04;

export const FITTED_GRID_TRUST = {
  minCoverage: 0.8,           // detected beats on the fitted grid
  minSteadyShare: 0.6,        // the track's share on the main tempo (any segment)
  maxBpm: 200,                // above: possibly double time, held
  refineBand: 0.1,            // a fitted tempo this close to the head refines it
  minDownbeatAgreement: 0.75, // downbeats on one phase
  // The half-bar case (header); grid-fit.ts placeHalfBar uses the same edges.
  minHalfbar: 0.9,            // downbeats on the dominant phase or two beats away
  minDropDb: 15,              // the drop that placed a half-bar grid's bar line
} as const;

// The fit's figures the decision reads. The half-bar and quality fields are
// optional: absent reads as null.
export type FittedGridShape = Pick<FittedGrid, 'bpm' | 'segments' | 'decodedMs' | 'coverage' | 'downbeatAgreement' | 'beatsPerBar'> &
  Partial<Pick<FittedGrid, 'downbeatHalfbar' | 'downbeatDropDb' | 'downbeatPhase' | 'mainShare' | 'residualMs'>>;

export interface FittedGridDecision {
  bpm: boolean;
  bars: boolean;
  steadyShare: number | null;
  // Why each part is held, in words (empty: both trusted).
  held: string[];
  // The tempo passed by the refinement alone (coverage under the gate).
  refined: boolean;
  // The bars are held only because the grid is in the half-bar case and no
  // drop placed its bar line (header; a stored grid never carries one): the
  // case a later drop measurement would decide.
  halfBarHeld: boolean;
}

// The share of the track on the main tempo: every segment within
// STEADY_TEMPO_BAND of it, over the decoded length.
export function steadyShare(g: Pick<FittedGrid, 'bpm' | 'segments' | 'decodedMs'>): number | null {
  if (!g.bpm || !g.decodedMs || g.decodedMs <= 0) return null;
  let ms = 0;
  for (const s of g.segments) {
    const bpm = 60_000_000 / s.periodUs;
    if (Math.abs(bpm / g.bpm - 1) <= STEADY_TEMPO_BAND) ms += ((s.beats - 1) * s.periodUs) / 1000;
  }
  return Math.min(1, ms / g.decodedMs);
}

// The fitted tempo over the head's, or null with no usable head.
export function headRatio(gridBpm: number, headBpm: number | null | undefined): number | null {
  return headBpm != null && Number.isFinite(headBpm) && headBpm > 0 && Number.isFinite(gridBpm) ? gridBpm / headBpm : null;
}

// The half-bar case (header): the share at its threshold, and the bar line
// placed by a clear drop.
export function halfbarTrusted(g: Pick<FittedGridShape, 'downbeatHalfbar' | 'downbeatPhase' | 'downbeatDropDb'>): boolean {
  const half = g.downbeatHalfbar;
  const drop = g.downbeatDropDb;
  return half != null && Number.isFinite(half) && half >= FITTED_GRID_TRUST.minHalfbar &&
    g.downbeatPhase === 'drop' && drop != null && Number.isFinite(drop) && drop >= FITTED_GRID_TRUST.minDropDb;
}

const r2 = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const f2 = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? 'n/a' : v.toFixed(2));

export function fittedGridDecision(g: FittedGridShape | null | undefined, headBpm?: number | null): FittedGridDecision {
  if (!g || g.bpm == null || !Number.isFinite(g.bpm) || !g.segments.length) {
    return { bpm: false, bars: false, steadyShare: null, held: ['no fitted grid'], refined: false, halfBarHeld: false };
  }
  const steady = steadyShare(g);
  const held: string[] = [];
  const covered = (g.coverage ?? 0) >= FITTED_GRID_TRUST.minCoverage;
  const ratio = headRatio(g.bpm, headBpm);
  // The band's edge is in (a float epsilon: 110 / 100 - 1 is 0.10000000000000009).
  const refines = ratio != null && Math.abs(ratio - 1) <= FITTED_GRID_TRUST.refineBand + 1e-9;
  if (!covered && !refines) {
    held.push(`coverage ${r2(g.coverage)}` +
      (ratio != null ? `, grid ${g.bpm} vs head ${headBpm} BPM (x${f2(ratio)})` : ''));
  }
  if ((steady ?? 0) < FITTED_GRID_TRUST.minSteadyShare) held.push(`steady tempo on ${r2(steady)} of the track`);
  if (g.bpm > FITTED_GRID_TRUST.maxBpm) held.push(`${g.bpm} BPM, above ${FITTED_GRID_TRUST.maxBpm}: possibly double time`);
  const bpm = held.length === 0;
  const phased = !!g.beatsPerBar && g.segments.some((s) => s.downbeatMs != null);
  const bars = bpm && covered && phased &&
    ((g.downbeatAgreement ?? 0) >= FITTED_GRID_TRUST.minDownbeatAgreement || halfbarTrusted(g));
  if (bpm && !covered) {
    held.push(`bars: coverage ${r2(g.coverage)}`);
  } else if (bpm && !bars) {
    held.push(`bars: downbeat agreement ${r2(g.downbeatAgreement)}` +
      (g.downbeatHalfbar != null
        ? `, half-bar ${f2(g.downbeatHalfbar)}, ${g.downbeatPhase === 'drop' ? `drop ${g.downbeatDropDb} dB` : 'no clear drop'}`
        : ''));
  }
  const halfBarHeld = bpm && covered && phased && !bars && g.beatsPerBar === 4 &&
    g.downbeatHalfbar != null && g.downbeatHalfbar >= FITTED_GRID_TRUST.minHalfbar && g.downbeatPhase !== 'drop';
  return { bpm, bars, steadyShare: steady, held, refined: bpm && !covered, halfBarHeld };
}
