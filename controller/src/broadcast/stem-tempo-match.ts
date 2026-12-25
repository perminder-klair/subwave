// Tempo matching for the New Style Stem Blend (`transitions.newStyleTempoMatch`,
// off by default). Without it the blend lines up beat one and then plays both
// tracks at their own tempo for eight bars, so a gap its 3% gate allows grows
// beat by beat: 0.25% is already a flam by the last bar, 3% almost a whole
// beat. With it the OUTGOING stems are stretched onto the incoming tempo,
// offline, by the renderer Stem Beats already uses (stem_beats_audition.py
// `_stretch`, Rubber Band). The incoming track is never touched, so the clip
// hands back to it sample for sample as before.
//
// Everything is read off a straight line fitted through the window's beats,
// never off single grid beats: Beat This places a beat on a 20 ms frame, so a
// map pinned to each beat would wobble the tempo by up to 1% a bar, and a tempo
// read from one interval is wrong by up to 4% (124 BPM reads 125 or 120).
import { CLIP_SEAM_CROSS_SEC } from './stem-seam.js';

// How far apart two tempos may be for one to be stretched onto the other, as a
// share of the outgoing one (half and double time folded). Unstretched blends
// keep the 3% of music/mix.ts. Chosen by ear and by the kicks: 23 real pairs
// were rendered at 2 to 7%, the kicks held as well at the wide end as at the
// narrow one, and in a blind test of seven, up to 6.7%, all sounded good.
export const TEMPO_MATCH_MAX_SHARE = 0.06;

// How far a beat may sit off the line. 10 ms is the grid's own rounding; the
// rest is 15-20 ms, where two kicks start to be heard as two (#2636). A window
// that strays further is not one steady tempo (a live drummer, a tempo change,
// a misread beat), and one stretch cannot lock it.
export const BEAT_LINE_MAX_OFF_MS = 30;

// The clip opens over the outgoing track's own last 0.3 s (stem-seam.ts), so
// it plays that audio untouched, then a short splice into the stretched stems.
const SPLICE_SEC = 0.05;

/** A stretch of steady beats: beat k falls at startMs + k * beatMs. */
export interface BeatLine { startMs: number; beatMs: number }

/**
 * The least-squares line through the beats from `startMs` to `endMs`, or null
 * unless they are exactly `intervals` steady beats.
 */
export function fitBeatLine(
  beatsMs: readonly number[], startMs: number, endMs: number, intervals: number,
): BeatLine | null {
  const beats = beatsMs.filter(at => at >= startMs && at <= endMs);
  if (intervals < 4 || beats.length !== intervals + 1) return null;
  const midIndex = intervals / 2;
  const midMs = beats.reduce((sum, at) => sum + at, 0) / beats.length;
  let above = 0;
  let below = 0;
  beats.forEach((at, i) => {
    above += (i - midIndex) * (at - midMs);
    below += (i - midIndex) ** 2;
  });
  const beatMs = above / below;
  const lineStart = midMs - midIndex * beatMs;
  if (!(beatMs > 0)) return null;
  const steady = beats.every((at, i) => Math.abs(at - (lineStart + i * beatMs)) <= BEAT_LINE_MAX_OFF_MS);
  return steady ? { startMs: lineStart, beatMs } : null;
}

/** One point of the time map: this outgoing sample plays at this clip sample,
 *  both counted from the start of the window. Straight lines join them. */
export type StretchPoint = [source: number, clip: number];

/**
 * The outgoing window's time map: native speed through the seam overlap and the
 * splice, the few milliseconds that costs made up by the end of the first bar,
 * then one constant rate to the last beat.
 */
export function tempoMatchMap(
  sourceSamples: number, clipSamples: number, bars: number, sampleRate: number,
): StretchPoint[] | null {
  const native = Math.round((CLIP_SEAM_CROSS_SEC + SPLICE_SEC) * sampleRate);
  const firstBar: StretchPoint = [Math.round(sourceSamples / bars), Math.round(clipSamples / bars)];
  // Under two native lengths, making up the difference would be a lurch.
  if (Math.min(...firstBar) < 2 * native) return null;
  return [[native, native], firstBar, [sourceSamples, clipSamples]];
}
