// The stored percussion phase: where a track's on-beat percussion sits against
// its grid in the windows a Hot Mix seam plays it through (its head coming in,
// its tail going out), measured once with the bar structure
// (percussion-phase-measure.ts) and kept on the structure's row
// (library-db/bar-structure.ts). Pure: the folds in, the stored value or the
// seam's choice out.
//
// Why stored, and why sub-windows. The seam's live check (percussion-phase.ts)
// folds the overlap's 32-64 beats at once and trusts the fold only when its
// peak holds PEAK_MIN_SHARE of them. That peak is 1-2 ms wide, so the share
// measures how sample-tight the percussion repeats against the grid's period,
// not how clear it is: a 0.01 % period error, or a slightly loose groove,
// smears it under 0.35 while every 16 beats of the same overlap read the same
// offset clearly. On 15 seams judged blind the live gate refused the four
// largest errors (25-49 ms) it had measured right. Folded over 16-beat
// sub-windows instead and summarised robustly, a per-track value predicts the
// accepted offset within 10 ms on 13 of the 15.
//
// The rule (robustPhase): fold each run of SUB_BEATS consecutive grid beats
// (the percussion-phase.ts fold, unchanged); keep a sub-window whose peak
// holds at least SUB_MIN_SHARE of its beats and sits within SUB_ON_BEAT_SEC
// of the grid (16th-note hats read a quarter beat early, ~-117 ms at 128 BPM:
// not an on-beat point); drop kept values more than OUTLIER_SEC from their
// median (a sub-window that switched element); the window is measured only
// with at least MIN_KEPT left whose spread is at most SPREAD_MAX_SEC, its
// value their median. Anything else is unmeasured, never a guess.
//
// The windows (phaseWindowsOf), in the structure's bars, are the ones the
// planner plays each side through:
//   entry  (head) the ENTRY_BARS bars before the first hard kick: the phrase
//          mix enters L <= 16 bars before that kick;
//   open   (head) the track's first EDGE_BARS bars: the searched seam enters
//          on a downbeat within 30 s of the cue-in;
//   exit   (tail) EXIT_BEFORE_BARS bars up to and EXIT_AFTER_BARS after the
//          last hard kick: the phrase mix leaves after that kick or a phrase
//          or two before it.
// Grids drift slowly within a segment (one record moved 23 ms over 170 s), and
// head and tail differ by more than 10 ms on ~8 % of tracks: one value per
// track would be wrong for one end of it. There is no window over a track's
// last 16 bars, where the searched seam leaves: in a blind test of 10 seams the
// stored alignment won all 7 that read the windows above and lost 2 of the 3
// that read that one.
//
// At the seam (seamPhaseOf): the live check runs first, and its correction,
// when its own gate passes, stands. Only when it refuses (or never ran), and
// each side has a measured window of its end holding at least IN_USE_SHARE of
// the beats the seam plays it through (the one holding most, when two do),
// does the stored value decide: the drift B - A, as percussion-phase.ts,
// applied from STORED_MIN_SEC (the measure's noise floor) and refused past
// STORED_MAX_SEC (one judged seam wanted 31-34 ms, past the live check's cap).
// The grid itself never moves: bars and structure read it.

import type { BeatOffset, PhaseVerdict } from './percussion-phase.js';
import type { SeamSegment } from './hot-mix-seam.js';
import { barStartMs, type StructurePoints } from './structure-policy.js';

export const SUB_BEATS = 16;
export const SUB_MIN_SHARE = 0.2;
export const SUB_ON_BEAT_SEC = 0.06;
export const OUTLIER_SEC = 0.01;
export const MIN_KEPT = 2;
export const SPREAD_MAX_SEC = 0.008;
export const STORED_MIN_SEC = 0.005;
export const STORED_MAX_SEC = 0.045;
const ENTRY_BARS = 16;
const EXIT_BEFORE_BARS = 16;
const EXIT_AFTER_BARS = 16;
const EDGE_BARS = 16;
const IN_USE_SHARE = 0.5;
// A beat belongs to a bar from this much before its line (the bar line and its
// first beat are the same instant on two roundings).
const BAR_EDGE_SEC = 0.05;
// The stored JSON's shape; another version reads as unmeasured, and is due.
const STORED_PHASE_VERSION = 1;

const ms1 = (sec: number) => Math.round(sec * 10000) / 10; // 0.1 ms
const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export type RobustPhase =
  | { ok: true; offsetMs: number; spreadMs: number; kept: number; subs: number }
  | { ok: false; why: string; subs: number };

// The header's rule over one window's sub-window folds, in 0.1 ms: a value on
// a bound reads the same twice.
export function robustPhase(folds: ReadonlyArray<BeatOffset | null>): RobustPhase {
  const subs = folds.length;
  if (subs < MIN_KEPT) return { ok: false, why: 'too few beats', subs };
  const clear = folds.filter((o): o is BeatOffset => !!o && o.share >= SUB_MIN_SHARE && Math.abs(ms1(o.offsetSec)) <= SUB_ON_BEAT_SEC * 1000)
    .map((o) => ms1(o.offsetSec));
  if (clear.length < MIN_KEPT) return { ok: false, why: 'no clear on-beat percussion', subs };
  const m = median(clear);
  const kept = clear.filter((v) => Math.abs(v - m) <= OUTLIER_SEC * 1000 + 1e-9);
  if (kept.length < MIN_KEPT) return { ok: false, why: 'no two windows agree', subs };
  const spread = Math.max(...kept) - Math.min(...kept);
  if (spread > SPREAD_MAX_SEC * 1000 + 1e-9) return { ok: false, why: 'windows disagree', subs };
  return { ok: true, offsetMs: Math.round(median(kept) * 10) / 10, spreadMs: Math.round(spread * 10) / 10, kept: kept.length, subs };
}

export interface PhaseWindow { fromSec: number; toSec: number }

type Runs = ReadonlyArray<readonly [number, number, number]>;

export const HEAD_WINDOWS = ['entry', 'open'] as const;
export const TAIL_WINDOWS = ['exit'] as const;
export type WindowName = typeof HEAD_WINDOWS[number] | typeof TAIL_WINDOWS[number];
const WINDOW_NAMES: readonly WindowName[] = [...HEAD_WINDOWS, ...TAIL_WINDOWS];

// Bars fromBar..toBar, clipped to the track's, in seconds; null when none is left.
function windowOf(runs: Runs, fromBar: number, toBar: number): PhaseWindow | null {
  const total = runs.reduce((n, r) => n + r[2], 0);
  const from = Math.max(1, fromBar);
  const to = Math.min(total, toBar);
  const startMs = barStartMs(runs, from);
  const lastMs = barStartMs(runs, to);
  if (to < from || startMs == null || lastMs == null) return null;
  const endMs = barStartMs(runs, to + 1) ?? lastMs + runs[runs.length - 1][1] / 1000;
  return { fromSec: Math.round(startMs) / 1000, toSec: Math.round(endMs) / 1000 };
}

// The header's three windows on one structure, null where it has none.
export function phaseWindowsOf(points: StructurePoints, runs: Runs): Record<WindowName, PhaseWindow | null> {
  const { firstHardKick: first, lastHardKick: last } = points;
  return {
    entry: first == null ? null : windowOf(runs, first - ENTRY_BARS, first - 1),
    open: windowOf(runs, 1, EDGE_BARS),
    exit: last == null ? null : windowOf(runs, last - EXIT_BEFORE_BARS + 1, last + EXIT_AFTER_BARS),
  };
}

// Every beat of a side's line, file seconds, ascending.
export function gridBeats(segments: readonly SeamSegment[]): number[] {
  return segments.flatMap((s) => Array.from({ length: s.beats }, (_, k) => (s.anchorMs + (k * s.periodUs) / 1000) / 1000))
    .sort((a, b) => a - b);
}

// The beats a window plays: from its first bar line to its last bar's end.
export function windowBeats(beats: readonly number[], w: PhaseWindow): number[] {
  return beats.filter((b) => b >= w.fromSec - BAR_EDGE_SEC && b < w.toSec - BAR_EDGE_SEC);
}

// ── The stored value ────────────────────────────────────────────────────────

export type StoredWindow = PhaseWindow & (
  | { offsetMs: number; spreadMs: number; kept: number; subs: number }
  | { why: string; subs: number }
);
export type StoredPhase = Record<WindowName, StoredWindow | null>;

export function storedWindowOf({ fromSec, toSec }: PhaseWindow, r: RobustPhase): StoredWindow {
  const { ok: _ok, ...rest } = r;
  return { fromSec, toSec, ...rest } as StoredWindow;
}

export function storedPhaseJson(phase: StoredPhase): string {
  return JSON.stringify({ v: STORED_PHASE_VERSION, ...phase });
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseWindow(v: unknown): StoredWindow | null {
  const w = (v ?? {}) as Record<string, unknown>;
  if (!fin(w.fromSec) || !fin(w.toSec) || !(w.toSec > w.fromSec) || !fin(w.subs)) return null;
  const at = { fromSec: w.fromSec, toSec: w.toSec, subs: w.subs };
  if (fin(w.offsetMs)) {
    if (Math.abs(w.offsetMs) > SUB_ON_BEAT_SEC * 1000 || !fin(w.spreadMs) || !fin(w.kept)) return null;
    return { ...at, offsetMs: w.offsetMs, spreadMs: w.spreadMs, kept: w.kept };
  }
  return typeof w.why === 'string' ? { ...at, why: w.why } : null;
}

// The stored JSON, or null for none, anything malformed or another version.
export function parseStoredPhase(json: string | null | undefined): StoredPhase | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    if (v?.v !== STORED_PHASE_VERSION) return null;
    return Object.fromEntries(WINDOW_NAMES.map((k) => [k, parseWindow(v[k])])) as StoredPhase;
  } catch {
    return null;
  }
}

// ── The seam ────────────────────────────────────────────────────────────────

// One side's stored offset for the beats a seam plays it through: of that
// end's measured windows (A's tail, B's head) holding at least IN_USE_SHARE
// of them, the one holding most. Null when none does.
export function storedOffsetFor(phase: StoredPhase | null | undefined, end: 'head' | 'tail', beats: readonly number[]):
  { offsetSec: number; window: WindowName } | null {
  let best: { offsetSec: number; window: WindowName; cover: number } | null = null;
  for (const k of end === 'head' ? HEAD_WINDOWS : TAIL_WINDOWS) {
    const w = phase?.[k];
    if (!w || !('offsetMs' in w) || !beats.length) continue;
    const cover = beats.filter((b) => b >= w.fromSec - BAR_EDGE_SEC && b < w.toSec + BAR_EDGE_SEC).length / beats.length;
    if (cover >= IN_USE_SHARE && (!best || cover > best.cover)) best = { offsetSec: w.offsetMs / 1000, window: k, cover };
  }
  return best && { offsetSec: best.offsetSec, window: best.window };
}

export type SeamPhase =
  | { source: 'live'; driftSec: number; cueShiftSec: number }
  | { source: 'stored'; driftSec: number; cueShiftSec: number; windows: [WindowName, WindowName] }
  | { source: 'none'; reason: string | null };

export interface SeamPhaseInput {
  live: PhaseVerdict | null;      // the live check's verdict, null when it did not run
  a: StoredPhase | null;          // A's stored phase (its tail is read), null when none
  b: StoredPhase | null;          // B's (its head)
  aBeats: readonly number[];
  bBeats: readonly number[];
  r: number;                      // B's and A's tempo factors through the overlap,
  q?: number;                     // as percussion-phase.ts
}

// The header's choice. `none` leaves the live check's own outcome standing;
// `reason` says why stored values that exist were refused.
export function seamPhaseOf(input: SeamPhaseInput): SeamPhase {
  const { live, r, q = 1 } = input;
  if (live?.ok) return { source: 'live', driftSec: live.driftSec, cueShiftSec: live.cueShiftSec };
  const a = storedOffsetFor(input.a, 'tail', input.aBeats);
  const b = storedOffsetFor(input.b, 'head', input.bBeats);
  if (!a || !b) return { source: 'none', reason: null };
  // In whole microseconds, so a value on a bound reads the same every time.
  const drift = Math.round((b.offsetSec / r - a.offsetSec / q) * 1e6) / 1e6;
  if (Math.abs(drift) > STORED_MAX_SEC) {
    return { source: 'none', reason: `stored drift ${Math.round(drift * 1000)} ms, past the ${STORED_MAX_SEC * 1000} ms cap` };
  }
  const cueShiftSec = Math.abs(drift) < STORED_MIN_SEC ? 0 : Math.round(drift * r * 1e6) / 1e6;
  return { source: 'stored', driftSec: drift, cueShiftSec, windows: [a.window, b.window] };
}
