// The scope pane's two chart instruments, drawn with tui: the spectrum is a
// `drawSparkline` of the bands with peak hold, and the oscilloscope is a
// `createChart` braille line. tui gives each one style, so both are tinted
// by row afterwards: the spectrum warms toward its top, and the trace warms
// as it swings away from the centre line. The picture instruments (electric,
// filament) stay in instruments.ts.

import { drawSparkline, setCell, text, type Chart, type Frame, type Rect } from 'tui';
import { hzToCol, waveGain } from './instruments';
import { clamp } from './term/noise';
import { cool, hot, ink, mute } from './term/palette';
import { bandAt, type Signal } from './term/signal';

const BAR_FIRST = 0x2581;
const BAR_LAST = 0x2588;
const BRAILLE_FIRST = 0x2800;
const BRAILLE_LAST = 0x28ff;

/** Recolours the cells in `r` whose glyph is in [first, last], by row:
 *  `fg(row)` is the palette index for a row counted from the rect's top. */
function tint(f: Frame, r: Rect, first: number, last: number, fg: (row: number) => number): void {
  const { cells } = f;
  for (let row = 0; row < r.rows; row++) {
    const style = f.styles.style({ fg: fg(row) });
    const y = r.y + row;
    if (y < 0 || y >= cells.rows) continue;
    for (let x = Math.max(0, r.x); x < Math.min(cells.columns, r.x + r.columns); x++) {
      const i = y * cells.columns + x;
      const cp = cells.chars[i]!;
      if (cp >= first && cp <= last) cells.styles[i] = style;
    }
  }
}

/** The spectrum: two-cell bars with a gap once there's room, a dB and Hz
 *  axis when the pane is big enough, and a peak marker over each bar. */
export function drawSpectrum(f: Frame, r: Rect, sig: Signal): void {
  const axis = r.columns >= 36 && r.rows >= 5;
  const x0 = r.x + (axis ? 4 : 0);
  const w = r.columns - (axis ? 4 : 0);
  const h = r.rows - (axis ? 1 : 0);
  if (w < 2 || h < 1) return;
  const quiet = { fg: mute(0.5) };
  if (axis) {
    text(f, r.x, r.y, '  0', quiet);
    text(f, r.x, r.y + Math.floor(h / 2), '-30', quiet);
    text(f, r.x, r.y + h - 1, '-60', quiet);
    const rule = f.styles.style({ fg: ink(0) });
    for (let x = x0; x < x0 + w; x++) setCell(f.cells, x, r.y + h, 0x2508, rule);
    for (const [hz, label] of [[100, '100'], [1000, '1k'], [10000, '10k']] as const) {
      text(f, x0 + hzToCol(hz, w) - Math.floor(label.length / 2), r.y + h, label, quiet);
    }
  }

  const pitch = w >= 60 ? 3 : 1;
  const values: number[] = [];
  for (let c = 0; c < w; c++) {
    if (pitch > 1 && c % pitch === pitch - 1) { values.push(Number.NaN); continue; }
    const u = (c - (c % pitch)) / Math.max(1, w - 1);
    values.push(sig.active ? bandAt(sig.bands, u) : 0);
  }
  const bars = { x: x0, y: r.y, columns: w, rows: h };
  drawSparkline(f, bars, values, { min: 0, max: 1, style: { fg: ink(0.55) } });
  tint(f, bars, BAR_FIRST, BAR_LAST, row => {
    const frac = (h - 1 - row) / h;
    return frac > 0.78 ? hot(0.9) : frac > 0.5 ? ink(0.95) : ink(0.55 + frac * 0.6);
  });

  // A resting floor under silent bars, and the peak floating where each
  // bar last reached.
  const floor = f.styles.style({ fg: mute(0.25) });
  const peakStyle = f.styles.style({ fg: cool(0.95) });
  for (let c = 0; c < w; c++) {
    const v = values[c]!;
    if (Number.isNaN(v)) continue;
    const eighths = Math.round(v * h * 8);
    if (eighths === 0) setCell(f.cells, x0 + c, r.y + h - 1, BAR_FIRST, floor);
    const u = (c - (c % pitch)) / Math.max(1, w - 1);
    const peak = sig.active ? bandAt(sig.peaks, u) * h : 0;
    const pr = Math.floor(peak);
    if (peak > 0.3 && pr < h && pr * 8 + 4 > eighths) {
      setCell(f.cells, x0 + c, r.y + h - 1 - pr, peak - pr < 0.5 ? BAR_FIRST : 0x2594, peakStyle);
    }
  }
}

/** The oscilloscope: the wave across the pane as a braille line, auto-gained,
 *  fading to the centre at both edges the way a trace does between sweeps. */
export function drawScopeTrace(f: Frame, r: Rect, sig: Signal, chart: Chart): void {
  if (r.columns < 2 || r.rows < 1) return;
  const mid = r.y + Math.floor(r.rows / 2);
  const rule = f.styles.style({ fg: ink(0) });
  for (let x = 1; x < r.columns; x += 2) setCell(f.cells, r.x + x, mid, 0x2508, rule);

  const n = Math.max(2, r.columns * 2);
  const gain = waveGain(sig.wave);
  const values: number[] = [];
  for (let i = 0; i < n; i++) {
    const edge = Math.min(1, Math.min(i, n - 1 - i) / (n * 0.06));
    values.push(clamp((sig.wave[Math.floor((i / n) * sig.wave.length)] ?? 0) * gain * edge, -1, 1));
  }
  chart.draw(f, r, {
    series: [{ values, style: { fg: sig.active ? ink(1) : mute(0.45) } }],
    min: -1,
    max: 1,
    format: v => (v > 0 ? '+' : '−'),
  });
  if (!sig.active) return;
  const half = r.rows / 2;
  tint(f, r, BRAILLE_FIRST, BRAILLE_LAST, row => {
    const off = Math.abs(row + 0.5 - half) / half;
    return off > 0.6 ? hot(0.95) : off > 0.3 ? ink(1) : ink(0.75);
  });
}

