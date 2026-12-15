// Per-track peaks for the Library's waveform scrubber (#2465): n bars from 0
// to 1 across the track, computed on the read from the whole-file loudness
// curve the analyzer already stored (loudness v2, whole-loudness-curve.ts).
// Pure: no library, no settings, no decode.
//
// Why the curve. The whole-file pass reads every sample of the file once and
// keeps its EBU R128 short-term loudness, one point a second. That is the only
// whole-track level the station holds: every other measurement stops at the
// analysis window. Reading it costs one indexed row and a parse (1-2 KB for a
// song, ~120 KB for a 6 h set). True peaks would need a second stored series
// and one more whole-file read of every track already measured, and a decode
// on the read path would put ffmpeg behind an admin click. Neither is done
// here: a track the pass has not read answers `peaks: null` with the reason,
// at once, and gets its bars when the pass reaches it.
//
// So a bar is a loudness reading, not a sample peak:
//   - a point is stamped at the END of its 3 s window, so it is drawn at the
//     window's middle (1.5 s earlier). Left at its stamp, every build-up and
//     drop would sit a bar or two late under the seek bar;
//   - between two points the level is a straight line; before the first and
//     after the last it holds (the curve says nothing finer about the first
//     and last 1.5 s);
//   - a bar takes the highest level inside its span, so a bar wider than a
//     second keeps its loudest second (a 6 h set's drops survive at 200 bars)
//     and a bar narrower than one reads the line between points;
//   - a level becomes a height as linear amplitude against the track's own
//     loudest point: 10^((L - Lmax) / 20). The loudest bar is 1 whatever the
//     master's level, 6 dB down is half height, and anything at or under the
//     BS.1770 absolute gate (-70 LUFS, the curve's own idea of silence) is 0.
// Short-term loudness smooths over 3 s, so the bars show a track's shape
// (intro, breakdown, drop, fade), not its transients.
//
// The bars span 0 to `durationMs`: the decoded length when the edges facet
// measured it, else the curve's last stamp (within a second of the end). The
// decoded length is refused when it is shorter than the curve, which only a
// row measured from two different files could say.

import { parseWholeLoudnessCurve, type LoudnessSeries } from './whole-loudness-curve.js';

export const DEFAULT_BARS = 200;
// A bar per pixel on a wide screen; past that a client is asking for the curve.
export const MAX_BARS = 2000;
const SHORT_TERM_WINDOW_MS = 3_000;
const ABS_GATE_TENTHS = -700;

// Why a track has no bars:
//   not-measured  the whole-file loudness pass has not read it (it has not
//                 reached the track yet, the lane is off (Library toggle or
//                 ANALYZE_WHOLE_FILE=0),
//                 or the figure predates the curve);
//   no-curve      the pass ran and had no curve to give (the stored
//                 unavailable marker), or the stored value does not parse;
//   too-short     the file is shorter than one 3 s window: measured, and
//                 nothing to plot.
export type PeaksUnavailable = 'not-measured' | 'no-curve' | 'too-short';

// What a bar measures. Every answer with bars names it, so a client can tell
// these loudness bars from a later true-peak series on a different scale.
//   loudness  short-term loudness as linear amplitude against the track's
//             own loudest point (this module's rule).
export const PEAKS_SCALE = 'loudness';
export type PeaksScale = typeof PEAKS_SCALE;

export interface TrackPeaks {
  peaks: number[];
  durationMs: number;
  scale: PeaksScale;
}

export type TrackPeaksAnswer = TrackPeaks | { peaks: null; reason: PeaksUnavailable };

/** `n` from the query string: the default when absent or not a number,
 *  clamped to 1..MAX_BARS otherwise. */
export function barCount(v: unknown): number {
  if (v == null || v === '') return DEFAULT_BARS;
  const n = Number.parseInt(String(v), 10);
  if (!Number.isFinite(n)) return DEFAULT_BARS;
  return Math.min(MAX_BARS, Math.max(1, n));
}

/** The bars for one `whole` series, or null when it holds no point. */
export function peaksFromSeries(
  whole: LoudnessSeries,
  bars: number,
  decodedDurationMs?: number | null,
): TrackPeaks | null {
  const count = whole.lufs.length;
  if (count === 0) return null;
  const n = Math.min(MAX_BARS, Math.max(1, Math.floor(bars)));

  let loudest = -Infinity;
  for (const x of whole.lufs) if (x > loudest) loudest = x;
  const heights = whole.lufs.map(x => (x <= ABS_GATE_TENTHS ? 0 : 10 ** ((x - loudest) / 200)));

  const lastStampMs = whole.startMs + (count - 1) * whole.stepMs;
  const durationMs = typeof decodedDurationMs === 'number' && Number.isFinite(decodedDurationMs)
    && decodedDurationMs >= lastStampMs
    ? Math.round(decodedDurationMs)
    : lastStampMs;

  // Point i sits at the middle of its window.
  const first = whole.startMs - SHORT_TERM_WINDOW_MS / 2;
  const step = whole.stepMs;
  const levelAt = (tMs: number): number => {
    const pos = (tMs - first) / step;
    if (pos <= 0) return heights[0]!;
    if (pos >= count - 1) return heights[count - 1]!;
    const i = Math.floor(pos);
    return heights[i]! + (heights[i + 1]! - heights[i]!) * (pos - i);
  };

  const peaks: number[] = [];
  for (let k = 0; k < n; k++) {
    const from = (k * durationMs) / n;
    const to = ((k + 1) * durationMs) / n;
    let top = Math.max(levelAt(from), levelAt(to));
    // The points strictly inside the bar.
    const lo = Math.max(0, Math.floor((from - first) / step) + 1);
    const hi = Math.min(count - 1, Math.ceil((to - first) / step) - 1);
    for (let i = lo; i <= hi; i++) if (heights[i]! > top) top = heights[i]!;
    peaks.push(Math.round(top * 1000) / 1000);
  }
  return { peaks, durationMs, scale: PEAKS_SCALE };
}

/** The answer for one library row's stored curve (`loudness_curve_json`). */
export function trackPeaks(
  src: { curveJson: string | null; decodedDurationMs: number | null },
  bars: number,
): TrackPeaksAnswer {
  if (!src.curveJson) return { peaks: null, reason: 'not-measured' };
  const curve = parseWholeLoudnessCurve(src.curveJson);
  if (!curve) return { peaks: null, reason: 'no-curve' };
  return peaksFromSeries(curve.whole, bars, src.decodedDurationMs) ?? { peaks: null, reason: 'too-short' };
}
