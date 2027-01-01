// When a fitted whole-track grid (music/grid-fit.ts, computed on read by
// music/fitted-grid.ts) may be trusted for its TEMPO and for its BARS. One
// decision for every caller; today the only one is the read-only report
// (scripts/grid-report.ts): nothing on air reads it yet. Pure.
//
// Only what the timestamps alone can decide. The inputs are the fit's own
// figures plus, optionally, the track's stored tempo (tracks.bpm, the head
// analysis's librosa reading). No setting changes the decision: its options
// (FittedGridPolicyOptions, each off when absent) are the caller's arguments,
// and with every one off no measurement beyond the stored grid is assumed.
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
// Or, the main-segment case (`barsOnMainSegment`, a policy option, off by
// default: off, the decision above is the whole rule and the fit's residual
// and main share gate nothing). Coverage is hits over EVERY detected beat, so
// extra off-beat detections and the lost beats of a breakdown pull it under
// the gate on a grid whose main body is as clean as any covered one. When the
// tempo already passed by the refinement (it agrees with the head on the
// metrical level), the bar line may stand on the main segment instead of
// whole-track coverage: coverage >= mainSegment.minCoverage (0.6), the main
// segment on >= minMainShare (0.8) of the track, a fit residual <=
// maxResidualMs (8 ms), the main tempo on >= minSteadyShare (0.9) of the
// track, and 4 beats a bar (a 2-beat reading leaves beat 1 against beat 3
// open: never rescued). The downbeat test below still applies unchanged, and
// a missing main share or residual is never rescued. The values are those of
// the same rule as a running station applies it to its own grids, unchanged.
// So, with the option on:
//   bars = bpm && (covered || (refines && coverage >= 0.6 && mainShare >= 0.8
//          && residualMs <= 8 && steady >= 0.9 && beatsPerBar === 4))
//          && phased && (agreement >= 0.75 || halfbarTrusted)
//
// Or, the kick case (`barsFromKicks`, a policy option, off by default: off,
// every decision is the one above). A grid whose bars are held ONLY for the
// downbeat phase (tempo trusted, the bar line's coverage or the main-segment
// case passed, 4 beats a bar, agreement under the gate, no drop-placed
// half-bar) has a good beat grid and an unknown beat 1. The beat the kick
// comes back on after a break can tell: the analyzer measures the kicks with
// the drop, on the fit's main segment (grid-fit.ts, THE KICKS ON THE LINE),
// and bar-phase-policy.ts scores every competing phase from them. The groups:
// 'halfbar' (half-bar share >= minHalfbar without a clear drop: the fitted
// line and two beats on compete) and 'phase' (the rest: all four). A winner on
// the fitted line trusts the bars as they are; one two beats on trusts them
// moved two beats, once the bars regrouped on the moved line confirm it (the
// same scoring must pick that line again); a winner one beat off is never
// trusted (bar-phase-policy.ts TRUSTED_SHIFTS) and holds the bars, as does no
// winner and no kicks measured. So the kicks can confirm a held line or move
// it two beats, never by one, and never touch a line already trusted. With
// the option on:
//   bars = todayBars || (kick case && kicks accepted, shift 0 or 2)
// and the decision's `kick.shift` says how far the bar line moves
// (trustedBarSegments). kickEvidenceDue is the one rule that says which grids
// want their kicks measured.
//
// WHICH SEGMENTS. Downbeats that agree over the whole track trust every
// segment's bar line. A drop and the kicks are measured on the main segment
// alone, and say nothing about a part the fit split off (an intro, or an outro
// after a break): its bar line is still the model's guess between beat 1 and
// beat 3, and can be two beats off. `barSegment` names the one segment they
// placed, and trustedBarSegments holds the bars of the rest. Its beats stay
// good, so a reader that matches no bar line can still use them.

import type { FittedGrid } from './grid-fit.js';
import { kickBarsOf, resolveBarPhase, type KickGroup, type PhaseScore } from './bar-phase-policy.js';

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
  // The main-segment case (header), only with `barsOnMainSegment` on.
  mainSegment: {
    minCoverage: 0.6,
    minMainShare: 0.8,
    maxResidualMs: 8,
    minSteadyShare: 0.9,
    beatsPerBar: 4,
  },
} as const;

// The policy's options. Absent = off: the decision before the option existed.
// No setting reads them yet: a caller passes them.
export interface FittedGridPolicyOptions {
  barsOnMainSegment?: boolean;
  barsFromKicks?: boolean;
}

// The fit's figures the decision reads. The half-bar and quality fields are
// optional: absent reads as null.
export type FittedGridShape = Pick<FittedGrid, 'bpm' | 'segments' | 'decodedMs' | 'coverage' | 'downbeatAgreement' | 'beatsPerBar'> &
  Partial<Pick<FittedGrid, 'downbeatHalfbar' | 'downbeatDropDb' | 'downbeatPhase' | 'mainShare' | 'residualMs' | 'kickBeats'>>;

// The kick case's reading of one grid (header; only with `barsFromKicks` on):
//   accepted     the kicks chose a line: bars trusted, moved by `shift` (0 or 2);
//   held         no line won, or the winner is one beat off: bars held;
//   unconfirmed  two beats on won, but the bars regrouped on that moved line
//                do not confirm it: bars held;
//   unmeasured   no kicks measured on this fit's line yet: bars held.
export type KickVerdict = 'accepted' | 'held' | 'unconfirmed' | 'unmeasured';
export interface KickDecision {
  group: KickGroup;
  verdict: KickVerdict;
  // The accepted move of the bar line in beats, else null.
  shift: number | null;
  why: string;
  scores: PhaseScore[];
}

export interface FittedGridDecision {
  bpm: boolean;
  // The bar line is trusted: on `barSegment` alone when it is set, else on
  // every segment. Read the segments through trustedBarSegments.
  bars: boolean;
  // The one segment a drop or the kicks placed the bar line on (header, WHICH
  // SEGMENTS). Null: the downbeats agree over the track, or the bars are held.
  barSegment: number | null;
  steadyShare: number | null;
  // Why each part is held, in words (empty: both trusted).
  held: string[];
  // The tempo passed by the refinement alone (coverage under the gate).
  refined: boolean;
  // The bars are held only because the grid is in the half-bar case and no
  // drop placed its bar line (header): the case a drop measurement decides.
  halfBarHeld: boolean;
  // The bar line stands on the main segment, not on whole-track coverage (the
  // main-segment case; only with `barsOnMainSegment` on).
  mainSegment: boolean;
  // The kick case (header; null with `barsFromKicks` off or outside its
  // groups). An accepted shift moves the bar line by that many beats
  // (trustedBarSegments).
  kick: KickDecision | null;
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

// The main-segment case's own figures (header), each threshold an inclusive
// edge; the inputs that miss, for the held message (empty: it passes).
function mainSegmentMisses(g: FittedGridShape, steady: number | null): string[] {
  const m = FITTED_GRID_TRUST.mainSegment;
  const ok = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
  const out: string[] = [];
  if (!ok(g.coverage) || g.coverage < m.minCoverage) out.push(`coverage ${r2(g.coverage)}`);
  if (!ok(g.mainShare) || g.mainShare < m.minMainShare) out.push(`main segment on ${r2(g.mainShare)}`);
  if (!ok(g.residualMs) || g.residualMs > m.maxResidualMs) out.push(`residual ${r2(g.residualMs)} ms`);
  if (!ok(steady) || steady < m.minSteadyShare) out.push(`steady ${r2(steady)}`);
  if (g.beatsPerBar !== m.beatsPerBar) out.push(`${g.beatsPerBar ?? 'n/a'} beats a bar`);
  return out;
}

export function fittedGridDecision(
  g: FittedGridShape | null | undefined,
  headBpm?: number | null,
  opts: FittedGridPolicyOptions = {},
): FittedGridDecision {
  if (!g || g.bpm == null || !Number.isFinite(g.bpm) || !g.segments.length) {
    return { bpm: false, bars: false, barSegment: null, steadyShare: null, held: ['no fitted grid'], refined: false, halfBarHeld: false, mainSegment: false, kick: null };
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
  // The main-segment case (header): only with the option on, only for a tempo
  // the refinement passed (trusted without coverage: refined).
  const misses = opts.barsOnMainSegment === true && bpm && !covered ? mainSegmentMisses(g, steady) : null;
  const mainSegment = misses != null && misses.length === 0;
  const barLine = covered || mainSegment;
  const phased = !!g.beatsPerBar && g.segments.some((s) => s.downbeatMs != null);
  const agreed = (g.downbeatAgreement ?? 0) >= FITTED_GRID_TRUST.minDownbeatAgreement;
  const todayBars = bpm && barLine && phased && (agreed || halfbarTrusted(g));
  const kick = opts.barsFromKicks === true ? kickDecisionOf(g, bpm && barLine && phased, todayBars) : null;
  const bars = todayBars || kick?.shift != null;
  if (bpm && !barLine) {
    held.push(`bars: coverage ${r2(g.coverage)}` + (misses ? ` (main segment: ${misses.join(', ')})` : ''));
  } else if (bpm && !bars) {
    held.push(`bars: downbeat agreement ${r2(g.downbeatAgreement)}` +
      (g.downbeatHalfbar != null
        ? `, half-bar ${f2(g.downbeatHalfbar)}, ${g.downbeatPhase === 'drop' ? `drop ${g.downbeatDropDb} dB` : 'no clear drop'}`
        : '') + (kick ? ` (kicks: ${kick.why})` : ''));
  }
  const halfBarHeld = bpm && barLine && phased && !bars && g.beatsPerBar === 4 &&
    g.downbeatHalfbar != null && g.downbeatHalfbar >= FITTED_GRID_TRUST.minHalfbar && g.downbeatPhase !== 'drop';
  const barSegment = bars && !agreed ? mainSegmentIndex(g.segments) : null;
  return { bpm, bars, barSegment, steadyShare: steady, held, refined: bpm && !covered, halfBarHeld, mainSegment: bars && mainSegment, kick };
}

// The kick case's group of a grid (header), or null. `lineable`: the tempo
// and the bar line's coverage passed and a downbeat phase is settled.
export function kickGroupOf(g: FittedGridShape, lineable: boolean, todayBars: boolean): KickGroup | null {
  if (!lineable || todayBars || g.beatsPerBar !== 4) return null;
  const half = g.downbeatHalfbar;
  return half != null && Number.isFinite(half) && half >= FITTED_GRID_TRUST.minHalfbar ? 'halfbar' : 'phase';
}

// The beat index on a segment's line its bar line starts from (0..3).
const barStartOf = (s: FittedGrid['segments'][number]): number | null => {
  if (s.downbeatMs == null) return null;
  const k = Math.round((s.downbeatMs - s.anchorMs) / (s.periodUs / 1000));
  return ((k % 4) + 4) % 4;
};

function kickDecisionOf(g: FittedGridShape, lineable: boolean, todayBars: boolean): KickDecision | null {
  const group = kickGroupOf(g, lineable, todayBars);
  if (!group) return null;
  const kb = g.kickBeats;
  const seg = kb ? g.segments[kb.segment] : undefined;
  const first = seg ? barStartOf(seg) : null;
  if (!kb || !seg || first == null) return { group, verdict: 'unmeasured', shift: null, why: 'no kicks measured on this line', scores: [] };
  const v = resolveBarPhase(kickBarsOf(kb.hits, first, seg.anchorMs, seg.periodUs), group);
  if (v.shift == null) return { group, verdict: 'held', shift: null, why: v.why, scores: v.scores };
  if (v.shift === 0) return { group, verdict: 'accepted', shift: 0, why: v.why, scores: v.scores };
  // Two beats on: the bars regrouped on the moved line must confirm it.
  const moved = resolveBarPhase(kickBarsOf(kb.hits, first + v.shift, seg.anchorMs, seg.periodUs), group);
  return moved.shift === 0
    ? { group, verdict: 'accepted', shift: v.shift, why: `${v.why}, confirmed on the moved line`, scores: v.scores }
    : { group, verdict: 'unconfirmed', shift: null, why: `${v.why}, not confirmed on the moved line (${moved.why})`, scores: v.scores };
}

// The segment a drop and the kicks are measured on: the most beats, the first
// on a tie (grid-fit.ts fitGrid's mainSegment).
function mainSegmentIndex(segments: ReadonlyArray<{ beats: number }>): number {
  let main = 0;
  for (let i = 1; i < segments.length; i++) if (segments[i].beats > segments[main].beats) main = i;
  return main;
}

// The segments with only the bar lines the decision trusts (header, WHICH
// SEGMENTS): moved by the kicks' accepted shift, and no downbeat where the bar
// line is held. A reader that lines bars up reads these, never `segments`.
export function trustedBarSegments<S extends { periodUs: number; downbeatMs: number | null }>(
  segments: readonly S[],
  d: Pick<FittedGridDecision, 'bars' | 'barSegment' | 'kick'>,
): S[] {
  return kickShiftedSegments(segments, d.kick?.shift ?? 0)
    .map((s, i) => (d.bars && (d.barSegment == null || d.barSegment === i) ? s : { ...s, downbeatMs: null }));
}

// Each segment's bar line moved by `shift` beats (an accepted kick verdict),
// trusted or not: trustedBarSegments says which may be read.
export function kickShiftedSegments<S extends { periodUs: number; downbeatMs: number | null }>(segments: readonly S[], shift: number): S[] {
  if (!shift) return [...segments];
  return segments.map((s) => (s.downbeatMs == null ? s : { ...s, downbeatMs: s.downbeatMs + (shift * s.periodUs) / 1000 }));
}

// Whether a grid wants its kicks measured (the drop-only Backfill and a new
// grid's preparation ask this): it falls in the kick case with every option
// that could read them on, and no kicks are measured on its line. The one
// eligibility rule.
export function kickEvidenceDue(g: FittedGridShape | null | undefined, headBpm?: number | null): boolean {
  if (!g || g.kickBeats) return false;
  return fittedGridDecision(g, headBpm, { barsOnMainSegment: true, barsFromKicks: true }).kick?.verdict === 'unmeasured';
}
