// The sums behind SW-9's dot-matrix screen (UnitScreen.tsx draws them). Both
// pictures, the level columns and the wave, are one grid of whole cells: each
// column says which cells are lit and where its peak dot sits, so a frame is a
// handful of integers and the painter redraws only the columns that changed.

import { ease } from '../levels';

export type Picture = 'levels' | 'wave';

export interface Grid {
  cols: number;
  rows: number;
  /** Device pixels from one cell to the next, and the dark gaps in it. */
  pitchY: number;
  gapX: number;
  gapY: number;
  /** Rows are counted up from here. */
  height: number;
}

/** One column: cells `lo` to `hi` lit, counted from the bottom, `hi`
 *  exclusive, and the peak dot's cell, -1 for none. */
export interface Column {
  lo: number;
  hi: number;
  peak: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The grid for a canvas of w×h device pixels at `dpr`. */
export function gridFor(picture: Picture, w: number, h: number, dpr: number): Grid {
  const cssW = w / dpr;
  const cssH = h / dpr;
  if (picture === 'levels') {
    const cols = clamp(Math.round(cssW / 26), 14, 32);
    // Taller screens get bigger cells as well as more of them.
    const pitchY = Math.max(2, Math.round(clamp(cssH / 26, 7, 13) * dpr));
    return {
      cols, pitchY, height: h,
      rows: Math.max(1, Math.floor(h / pitchY)),
      gapX: Math.max(1, Math.round((cssW < 420 ? 3 : 5) * dpr)),
      gapY: Math.max(1, Math.round(pitchY * 0.28)),
    };
  }
  const pitch = Math.max(2, Math.round(clamp(cssH / 26, 5, 9) * dpr));
  const gap = Math.max(1, Math.round(pitch * 0.28));
  return {
    cols: Math.max(1, Math.round((w + gap) / pitch)),
    rows: Math.max(1, Math.floor(h / pitch)),
    pitchY: pitch, gapX: gap, gapY: gap, height: h,
  };
}

/** Column `i`'s left edge and width in whole pixels, so the last one ends
 *  exactly at the canvas's right edge, level with the progress bar. */
export function columnBox(grid: Grid, w: number, i: number): { x: number; width: number } {
  const pitch = (w + grid.gapX) / grid.cols;
  const x = Math.round(i * pitch);
  return { x, width: Math.max(1, Math.round((i + 1) * pitch) - grid.gapX - x) };
}

/* ── levels ────────────────────────────────────────────────────────── */

// Swept logarithmically, equal width per octave. A linear split would hand
// most columns to >8 kHz, where music carries almost no energy.
const FREQ_LO = 50;
const FREQ_HI = 16_000;

/** Per-column [start, end) analyser-bin spans, never empty. */
export function bandRanges(count: number, binCount: number, sampleRate: number): Array<[number, number]> {
  const nyquist = sampleRate / 2;
  const hi = Math.min(FREQ_HI, nyquist);
  return Array.from({ length: count }, (_, i) => {
    const f0 = FREQ_LO * Math.pow(hi / FREQ_LO, i / count);
    const f1 = FREQ_LO * Math.pow(hi / FREQ_LO, (i + 1) / count);
    const b0 = clamp(Math.floor((f0 / nyquist) * binCount), 0, binCount - 1);
    const b1 = clamp(Math.ceil((f1 / nyquist) * binCount), b0 + 1, binCount);
    return [b0, b1];
  });
}

/** One column's level, 0..1, from its bins. */
export function bandLevel(bins: Uint8Array, [b0, b1]: [number, number], at: number): number {
  let sum = 0;
  let peak = 0;
  for (let b = b0; b < b1; b++) {
    const v = bins[b] ?? 0;
    sum += v;
    if (v > peak) peak = v;
  }
  // Half mean, half peak: a pure mean barely twitches on a wide band, a pure
  // peak jitters on a narrow sound. Lifted toward the top of the sweep,
  // because recorded music sheds energy with frequency, then opened out so
  // the loud end, where a mastered track lives, isn't all one height.
  const raw = (sum / (b1 - b0) / 255) * 0.5 + (peak / 255) * 0.5;
  return Math.pow(clamp(raw * (0.92 + 0.4 * at), 0, 1), 1.35);
}

/** Where the analyser can't be read (iOS, a WebKit build that returns zeros):
 *  levels at the track's tempo, a kick low down and a hat up top. */
export function syntheticLevel(seconds: number, bpm: number, i: number, count: number): number {
  const x = i / Math.max(1, count - 1);
  const phase = (seconds * bpm) / 60;
  const kick = Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * phase), 6) * (1 - x) ** 2;
  const hat = Math.pow(0.5 + 0.5 * Math.cos(4 * Math.PI * (phase + 0.25)), 8) * x;
  const drift = Math.sin(seconds * (0.8 + ((i * 37) % 11) / 6) + i * 1.7);
  return clamp(0.5 - 0.24 * x + 0.32 * kick + 0.2 * hat + 0.12 * drift, 0.04, 1);
}

// Up on a transient, back down slowly. Rates are per second.
const ATTACK = 26;
const RELEASE = 6;
const PEAK_HOLD_SEC = 0.6;
/** How fast a let-go peak dot falls, in screen heights per second². */
const PEAK_GRAVITY = 1.6;

export interface Follower {
  level: number;
  peak: number;
  /** Seconds since the peak was last pushed up. */
  since: number;
}

/** One column a frame later: the level follows, and its peak dot hangs a
 *  moment, then drops with gathering speed onto the column. */
export function follow(f: Follower, target: number, dt: number): Follower {
  const level = ease(f.level, target, target > f.level ? ATTACK : RELEASE, dt);
  if (level >= f.peak) return { level, peak: level, since: 0 };
  const since = f.since + dt;
  const falling = Math.max(0, since - PEAK_HOLD_SEC);
  return { level, since, peak: Math.max(level, f.peak - PEAK_GRAVITY * falling * dt) };
}

/** Whether a follower with nothing to follow has come to rest. */
export function settled(f: Follower): boolean {
  return f.level < 0.004 && f.peak < 0.004;
}

/** A column never goes dark: its bottom cell is the screen's standby light.
 *  The peak dot shows only once it stands clear of the column. */
export function levelColumn(f: Follower, rows: number): Column {
  const hi = clamp(Math.round(f.level * rows), 1, rows);
  const peak = clamp(Math.round(f.peak * rows) - 1, 0, rows - 1);
  return { lo: 0, hi, peak: peak > hi ? peak : -1 };
}

/* ── wave ──────────────────────────────────────────────────────────── */

/** Samples across the screen, a little over 30 ms. */
const WINDOW = 1536;
const SILENCE = 128;

/** Where to start reading, so a steady note stands still: the first rise
 *  through the middle, or 0 when there is none to be found. */
export function triggerAt(wave: Uint8Array): number {
  const end = wave.length - WINDOW;
  for (let i = 1; i < end; i++) {
    if ((wave[i - 1] ?? SILENCE) < SILENCE && (wave[i] ?? SILENCE) >= SILENCE) return i;
  }
  return 0;
}

const WAVE_GAIN = 1.5;

/** The cells column `i` crosses. `sample` answers -1..1 for 0..1 across the
 *  screen; a few are read so a fast swing fills its column. */
export function waveColumn(sample: (x: number) => number, i: number, cols: number, rows: number): Column {
  let min = 1;
  let max = -1;
  for (let k = 0; k <= 4; k++) {
    const v = clamp(sample((i + k / 4) / cols) * WAVE_GAIN, -1, 1);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const cell = (v: number) => clamp(Math.floor((v * 0.5 + 0.5) * rows), 0, rows - 1);
  return { lo: cell(min), hi: cell(max) + 1, peak: -1 };
}

export function waveSampler(wave: Uint8Array): (x: number) => number {
  const from = triggerAt(wave);
  const span = Math.min(WINDOW, wave.length - 1);
  return x => ((wave[from + Math.round(x * span)] ?? SILENCE) - SILENCE) / 128;
}

/** The stand-in wave: two slow partials that swell on the beat. */
export function syntheticWave(seconds: number, bpm: number): (x: number) => number {
  const beat = Math.pow(0.5 + 0.5 * Math.cos((2 * Math.PI * seconds * bpm) / 60), 3);
  const size = 0.18 + 0.3 * beat;
  return x => size * (Math.sin(x * 15 + seconds * 2.1) * 0.7 + Math.sin(x * 37 - seconds * 3.3) * 0.3);
}
