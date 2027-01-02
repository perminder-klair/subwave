// Per-track peaks for the Library's waveform scrubber (#2465): n bars from 0
// to 1 across the track, computed on the read from the whole-file loudness
// curve the analyzer already stored (loudness v2, whole-loudness-curve.ts);
// or, for a close view, from the 25 ms levels stored beside it (#2691, below).
// Pure: no library, no settings, no decode.
//
// Why the curve. The whole-file pass reads every sample of the file once and
// keeps its EBU R128 short-term loudness, one point a second. That is the only
// whole-track level most libraries hold: every other measurement stops at the
// analysis window. Reading it costs one indexed row and a parse (1-2 KB for a
// song, ~120 KB for a 6 h set). A decode on the read path would put ffmpeg
// behind an admin click, so there is none: a track the pass has not read answers `peaks: null` with the reason,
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
// The transients are the 25 ms levels' (fine-levels.ts, scale 'rms'). A read
// uses them when it names a range and asks for more bars than the curve has
// points in it. A request without a range always gets the curve, whatever its
// `n`, as it did before they existed: clients that draw a whole track (the
// Library preview, the Observatory, installed desktop apps) read no `scale`.
// A whole-track view that wants the levels says from=0. Their rule:
//   - a frame belongs to the bar its middle falls in, and a bar is the LOUDEST
//     of its frames. A mean would sink a kick into the gap after it as the view
//     zooms out: over 12 loud masters, at 240 ms a bar, a kick stands 2.3 dB
//     over what follows it with the maximum and 1.5 dB with the mean;
//   - a bar too narrow to hold a frame's middle takes the frame it sits in;
//   - heights are linear amplitude against the loudest frame of the whole
//     TRACK, never of the range, so a hit keeps its height as a view scrolls.
//
// The bars span 0 to `durationMs`: the decoded length when the edges facet
// measured it, else the curve's last stamp (within a second of the end). The
// decoded length is refused when it is shorter than the curve, which only a
// row measured from two different files could say.

import { readFineLevels, type FineLevels } from './fine-levels.js';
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
//                 unavailable marker), the stored value does not parse, or
//                 every point of it is silence: a row of zeros reads as bars,
//                 and a player would swap its stand-in for a flat line;
//   too-short     the file is shorter than one 3 s window: measured, and
//                 nothing to plot.
export type PeaksUnavailable = 'not-measured' | 'no-curve' | 'too-short';

// What a bar measures. Every answer with bars names it, so a client can tell
// the two series apart: the same track is far flatter in one than the other.
//   loudness  short-term loudness as linear amplitude against the track's
//             own loudest point (this module's rule);
//   rms       the loudest 25 ms RMS in the bar, as linear amplitude against
//             the track's own loudest 25 ms.
const PEAKS_SCALE = 'loudness';
const FINE_PEAKS_SCALE = 'rms';
export type PeaksScale = typeof PEAKS_SCALE | typeof FINE_PEAKS_SCALE;

/** A stretch of the file, in ms. `toMs` null = the end. */
export interface PeaksRange {
  fromMs: number;
  toMs: number | null;
}

export interface TrackPeaks {
  peaks: number[];
  durationMs: number;
  scale: PeaksScale;
  // The stretch the bars cover, on an answer to a request that named one.
  fromMs?: number;
  toMs?: number;
  // The finest detail there is, on the `rms` scale: bars narrower repeat it.
  frameMs?: number;
}

export type TrackPeaksAnswer = TrackPeaks | { peaks: null; reason: PeaksUnavailable };

/** The range starts at or past the end of the track. */
export class PeaksRangeError extends Error {}

const clampBars = (n: number) => Math.min(MAX_BARS, Math.max(1, Math.floor(n)));

// The range on the track, its end clamped to the track's.
function spanOf(range: PeaksRange | null | undefined, durationMs: number): { lo: number; hi: number } {
  if (!range) return { lo: 0, hi: durationMs };
  if (range.fromMs >= durationMs) throw new PeaksRangeError(`from is past the end of the track (${durationMs} ms)`);
  return { lo: range.fromMs, hi: Math.min(range.toMs ?? durationMs, durationMs) };
}

const rangeFields = (range: PeaksRange | null | undefined, lo: number, hi: number) =>
  range ? { fromMs: lo, toMs: hi } : {};

/** `n` from the query string: the default when absent or not a number,
 *  clamped to 1..MAX_BARS otherwise. */
export function barCount(v: unknown): number {
  if (v == null || v === '') return DEFAULT_BARS;
  const n = Number.parseInt(String(v), 10);
  if (!Number.isFinite(n)) return DEFAULT_BARS;
  return clampBars(n);
}

/** The bars for one `whole` series, or null when it holds no point. */
export function peaksFromSeries(
  whole: LoudnessSeries,
  bars: number,
  decodedDurationMs?: number | null,
  range?: PeaksRange | null,
): TrackPeaks | null {
  const count = whole.lufs.length;
  if (count === 0) return null;
  const n = clampBars(bars);

  let loudest = -Infinity;
  for (const x of whole.lufs) if (x > loudest) loudest = x;
  const heights = whole.lufs.map(x => (x <= ABS_GATE_TENTHS ? 0 : 10 ** ((x - loudest) / 200)));

  const durationMs = curveDurationMs(whole, decodedDurationMs);
  const { lo: start, hi: end } = spanOf(range, durationMs);
  const span = end - start;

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
    const from = start + (k * span) / n;
    const to = start + ((k + 1) * span) / n;
    let top = Math.max(levelAt(from), levelAt(to));
    // The points strictly inside the bar.
    const lo = Math.max(0, Math.floor((from - first) / step) + 1);
    const hi = Math.min(count - 1, Math.ceil((to - first) / step) - 1);
    for (let i = lo; i <= hi; i++) if (heights[i]! > top) top = heights[i]!;
    peaks.push(Math.round(top * 1000) / 1000);
  }
  return { peaks, durationMs, scale: PEAKS_SCALE, ...rangeFields(range, start, end) };
}

function curveDurationMs(whole: LoudnessSeries, decodedDurationMs?: number | null): number {
  const lastStampMs = whole.startMs + (whole.lufs.length - 1) * whole.stepMs;
  return typeof decodedDurationMs === 'number' && Number.isFinite(decodedDurationMs)
    && decodedDurationMs >= lastStampMs
    ? Math.round(decodedDurationMs)
    : lastStampMs;
}

// How many of the curve's points a view of this range draws: past that many
// bars it is reading the line between them.
function curvePointsIn(whole: LoudnessSeries, range: PeaksRange | null | undefined, decodedDurationMs: number | null): number {
  const { lo, hi } = spanOf(range, curveDurationMs(whole, decodedDurationMs));
  const first = whole.startMs - SHORT_TERM_WINDOW_MS / 2;
  const from = Math.max(0, Math.ceil((lo - first) / whole.stepMs));
  const to = Math.min(whole.lufs.length - 1, Math.floor((hi - first) / whole.stepMs));
  return Math.max(0, to - from + 1);
}

/** The bars for the 25 ms levels, or null when they hold no frame. */
export function peaksFromFine(
  fine: FineLevels,
  bars: number,
  decodedDurationMs?: number | null,
  range?: PeaksRange | null,
): TrackPeaks | null {
  const { levels, frameMs } = fine;
  const count = levels.length;
  if (count === 0) return null;
  const n = clampBars(bars);

  let loudest = 0;
  for (const q of levels) if (q > loudest) loudest = q;
  const stepDb = -fine.floorDb / 255;
  const height = (q: number) => (q === 0 ? 0 : 10 ** (((q - loudest) * stepDb) / 20));

  // The last frame may be a short one, so the decoded length sits inside it. A
  // length that does not was read from another file.
  const framesMs = count * frameMs;
  const durationMs = typeof decodedDurationMs === 'number' && decodedDurationMs > framesMs - frameMs - 1
    && decodedDurationMs < framesMs + 1 ? Math.max(1, Math.round(decodedDurationMs)) : framesMs;
  const { lo: start, hi: end } = spanOf(range, durationMs);
  const span = end - start;

  // The first frame whose middle is at or after `ms`.
  const frameFrom = (ms: number) => Math.max(0, Math.ceil(ms / frameMs - 0.5));
  const peaks: number[] = [];
  for (let k = 0; k < n; k++) {
    const from = start + (k * span) / n;
    const to = start + ((k + 1) * span) / n;
    const a = frameFrom(from);
    // A short last frame's middle can lie past the end: the last bar takes it.
    const b = k === n - 1 && end === durationMs ? count : Math.min(count, frameFrom(to));
    let top = 0;
    if (a < b) for (let i = a; i < b; i++) top = Math.max(top, levels[i]!);
    else top = levels[Math.min(count - 1, Math.floor((from + to) / 2 / frameMs))]!;
    peaks.push(Math.round(height(top) * 1000) / 1000);
  }
  return { peaks, durationMs, scale: FINE_PEAKS_SCALE, frameMs, ...rangeFields(range, start, end) };
}

/** Points, and none above the gate. Silence in part of a track is the track's. */
const isSilent = ({ lufs }: LoudnessSeries) => lufs.length > 0 && lufs.every(x => x <= ABS_GATE_TENTHS);

/** The answer for one library row's stored curve (`loudness_curve_json`). */
export function trackPeaks(
  src: { curveJson: string | null; decodedDurationMs: number | null },
  bars: number,
  range?: PeaksRange | null,
): TrackPeaksAnswer {
  if (!src.curveJson) return { peaks: null, reason: 'not-measured' };
  const curve = parseWholeLoudnessCurve(src.curveJson);
  if (!curve || isSilent(curve.whole)) return { peaks: null, reason: 'no-curve' };
  return peaksFromSeries(curve.whole, bars, src.decodedDurationMs, range) ?? { peaks: null, reason: 'too-short' };
}

/** The admin read's answer: the 25 ms levels when the request names a range
 *  and wants more bars than the curve has points in it, else trackPeaks.
 *  `readFine` reads the stored levels, and is called only when they could be
 *  the answer. */
export function detailedTrackPeaks(
  src: { curveJson: string | null; decodedDurationMs: number | null },
  bars: number,
  range: PeaksRange | null,
  readFine: () => Uint8Array | null,
): TrackPeaksAnswer {
  // No whole-file figure, so no levels either: they are written together.
  if (range && src.curveJson) {
    const whole = parseWholeLoudnessCurve(src.curveJson)?.whole;
    const points = whole?.lufs.length ? curvePointsIn(whole, range, src.decodedDurationMs) : 0;
    const fine = bars > points ? readFineLevels(readFine()) : null;
    const answer = fine?.levels.some(q => q > 0) && peaksFromFine(fine, bars, src.decodedDurationMs, range);
    if (answer) return answer;
  }
  return trackPeaks(src, bars, range);
}
