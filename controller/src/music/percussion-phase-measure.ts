// One track's stored percussion phase, measured from its audio
// (percussion-phase-policy.ts has the rule and the windows). The decode is
// percussion-phase.ts decodeHighBand's, the one the seam's live check reads:
// the controller's own ffmpeg, no analyzer and no model, sequential, so it
// reads the timeline the mixer plays. One decode per end: the head's reads the
// file's opening, the tail's up to 16 bars past the last hard kick. Each
// 16-beat fold runs on its own slice, which gives the same fold as over the
// whole decode (the envelope is a 2 ms running sum, and every fold starts
// 120 ms into its slice). Never throws.
import { beatOffset, decodeHighBand, FOLD_SEC, PHASE_SR, type BeatOffset } from './percussion-phase.js';
import {
  HEAD_WINDOWS, SUB_BEATS, TAIL_WINDOWS, gridBeats, phaseWindowsOf, robustPhase, storedWindowOf, windowBeats,
  type PhaseWindow, type StoredPhase, type WindowName,
} from './percussion-phase-policy.js';
import { structurePoints } from './structure-policy.js';
import type { SeamSegment } from './hot-mix-seam.js';
import type { BarStructure } from '../schemas/beat-grid.js';

const DECODE_TIMEOUT_MS = 120_000;

// The folds of one window's beats, SUB_BEATS at a time, each on its slice of
// `pcm` (sample 0 at `fromSec`).
export function slicedSubWindowOffsets(pcm: Int16Array, fromSec: number, beats: readonly number[]): Array<BeatOffset | null> {
  const out: Array<BeatOffset | null> = [];
  for (let i = 0; i + SUB_BEATS <= beats.length; i += SUB_BEATS) {
    const run = beats.slice(i, i + SUB_BEATS);
    const s0 = Math.max(0, Math.floor((run[0] - 2 * FOLD_SEC - fromSec) * PHASE_SR));
    const s1 = Math.min(pcm.length, Math.ceil((run[run.length - 1] + 2 * FOLD_SEC - fromSec) * PHASE_SR));
    out.push(s1 > s0 ? beatOffset(pcm.subarray(s0, s1), PHASE_SR, fromSec + s0 / PHASE_SR, run) : null);
  }
  return out;
}

export type PhaseMeasure = { ok: true; phase: StoredPhase } | { ok: false; reason: string };

export async function measureStoredPhase(source: string, segments: readonly SeamSegment[], bars: BarStructure): Promise<PhaseMeasure> {
  const windows = phaseWindowsOf(structurePoints(bars), bars.runs);
  const beats = gridBeats(segments);
  const phase: StoredPhase = { entry: null, open: null, exit: null };
  for (const names of [HEAD_WINDOWS, TAIL_WINDOWS]) {
    const used: Array<{ k: WindowName; w: PhaseWindow; beats: number[] }> = [];
    for (const k of names) {
      const w = windows[k];
      if (!w) continue;
      const own = windowBeats(beats, w);
      if (own.length < SUB_BEATS) phase[k] = storedWindowOf(w, robustPhase([]));
      else used.push({ k, w, beats: own });
    }
    if (!used.length) continue;
    // The decode's first sample is the one nearest the requested start as
    // ffmpeg reads it (0.1 ms text), so the folds count from that sample.
    const from = Number(Math.max(0, Math.min(...used.map((p) => p.beats[0])) - 2 * FOLD_SEC).toFixed(4));
    const to = Math.max(...used.map((p) => p.beats[p.beats.length - 1])) + 2 * FOLD_SEC;
    const { pcm, reason } = await decodeHighBand(source, from, to, DECODE_TIMEOUT_MS);
    if (!pcm) return { ok: false, reason };
    const origin = Math.round(from * PHASE_SR) / PHASE_SR;
    for (const p of used) phase[p.k] = storedWindowOf(p.w, robustPhase(slicedSubWindowOffsets(pcm, origin, p.beats)));
  }
  return { ok: true, phase };
}
