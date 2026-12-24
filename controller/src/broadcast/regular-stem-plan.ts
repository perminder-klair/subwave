import { createHash } from 'node:crypto';
import type { WholeTrackBeatGrid } from '../schemas/beat-grid.js';
import type { TrackRecord } from '../music/library-db/types.js';
import { musicEndMs } from '../music/curve-ending.js';
import { CLIP_SEAM_CROSS_SEC } from './stem-seam.js';
import { tempoMatch, TEMPO_LOCKED_SHARE } from '../music/mix.js';
import { gridBeatsPerBar } from '../music/bar-metre.js';
import { fitBeatLine, tempoMatchMap, type StretchPoint } from './stem-tempo-match.js';

const SAMPLE_RATE = 44_100;
const STYLES = ['drums-late', 'rhythm-late', 'vocals-late'] as const;
export type RegularStemBlendStyle = typeof STYLES[number];

const BLEND_BARS = 8;

interface StemWindow {
  trackId: string;
  source: WholeTrackBeatGrid['source'];
  startSample: number;
  endSample: number;
}

export interface RegularStemPlan {
  outgoing: StemWindow;
  incoming: StemWindow;
  style: RegularStemBlendStyle;
  sampleRate: number;
  /** The outgoing window's time map onto the clip. Absent: no tempo match, and
   *  the clip is the outgoing window's length. */
  stretch?: StretchPoint[];
}

function barWindow(bars: readonly number[], startMs: number, endMs: number, side: 'head' | 'tail', count = BLEND_BARS) {
  const covered = bars.filter(at => at >= startMs && at <= endMs);
  if (covered.length < count + 1) return null;
  const first = side === 'head' ? 0 : covered.length - count - 1;
  return { startMs: covered[first], endMs: covered[first + count] };
}

function windowBpm(beatsMs: readonly number[], startMs: number, endMs: number): number | null {
  const beats = beatsMs.filter(at => at >= startMs && at <= endMs);
  const intervals = beats.slice(1).map((at, i) => at - beats[i]).sort((a, b) => a - b);
  if (intervals.length < 4) return null;
  const middle = Math.floor(intervals.length / 2);
  const beatMs = intervals.length % 2 ? intervals[middle] : (intervals[middle - 1] + intervals[middle]) / 2;
  return 60_000 / beatMs;
}

type AcousticEvidence = Pick<TrackRecord,
  'id' | 'outro' | 'edgeLeadMs' | 'leadSilenceMs' | 'decodedDurationMs' | 'edgeTailMs' | 'tailStartMs'>;

export function planRegularStemBlend(
  out: AcousticEvidence, inn: AcousticEvidence,
  outGrid: WholeTrackBeatGrid, inGrid: WholeTrackBeatGrid,
  outTrimEndSec?: number | null,
  // transitions.newStyleTempoMatch: the outgoing side stretched onto the
  // incoming tempo, or no blend. Off, both sides play at their own tempo.
  tempoMatched = false,
): RegularStemPlan | null {
  const outroSource = out.outro?.gridProvenance?.source;
  if (outroSource?.complete
    && (outroSource.sha256 !== outGrid.source.sha256 || outroSource.bytes !== outGrid.source.bytes)) return null;
  const tailCurve = out.outro?.loudnessCurve;
  const measuredEnd = out.decodedDurationMs != null && out.edgeTailMs != null
    ? out.decodedDurationMs - out.edgeTailMs
    : out.tailStartMs ?? (tailCurve ? musicEndMs(tailCurve) : null);
  const fadeCue = out.outro?.ending === 'fade' ? out.outro.startMs : null;
  const start = out.edgeLeadMs ?? out.leadSilenceMs ?? 0;
  const end = fadeCue != null && fadeCue > start && fadeCue < (measuredEnd ?? outGrid.durationMs)
    ? fadeCue : measuredEnd ?? out.outro?.startMs;
  if (end == null || !Number.isFinite(end) || end <= start) return null;
  // Leave the actual seam overlap inside both the recording and any trim.
  const tail = barWindow(outGrid.downbeatsMs, start, Math.min(end, outGrid.durationMs), 'tail');
  const head = barWindow(inGrid.downbeatsMs, 0, inGrid.durationMs, 'head');
  if (!tail || !head || tail.startMs <= 10_000
    || tail.startMs + CLIP_SEAM_CROSS_SEC * 1000 >= Math.min(outGrid.durationMs, (outTrimEndSec ?? Infinity) * 1000)) return null;
  const styleIndex = createHash('sha256').update(JSON.stringify([out.id, inn.id])).digest()[0] % STYLES.length;
  const style = STYLES[styleIndex];
  if (tempoMatched) return planTempoMatched(out.id, inn.id, outGrid, inGrid, tail, style);
  const tempo = tempoMatch(windowBpm(outGrid.beatsMs, tail.startMs, tail.endMs),
    windowBpm(inGrid.beatsMs, head.startMs, head.endMs));
  if (!tempo || tempo.share > TEMPO_LOCKED_SHARE) return null;

  const toSample = (ms: number) => Math.round(ms * SAMPLE_RATE / 1000);
  const tailStart = toSample(tail.startMs);
  const tailEnd = toSample(tail.endMs);
  const headStart = toSample(head.startMs);
  const headEnd = Math.max(toSample(head.endMs), headStart + tailEnd - tailStart);
  if (headEnd > toSample(inGrid.durationMs) || headEnd - headStart > 120 * SAMPLE_RATE
    || tailEnd > 1200 * SAMPLE_RATE || headEnd > 1200 * SAMPLE_RATE
    || tailEnd - tailStart <= 2 * SAMPLE_RATE) return null;
  return {
    outgoing: { trackId: out.id, source: outGrid.source, startSample: tailStart, endSample: tailEnd },
    incoming: { trackId: inn.id, source: inGrid.source, startSample: headStart, endSample: headEnd },
    style,
    sampleRate: SAMPLE_RATE,
  };
}

// The tempo-matched form of the same blend: the same eight outgoing bars, the
// incoming bars that last as long (eight, or four or sixteen at half or double
// time), and the map that carries the first onto the second. Its windows start
// on the fitted beat lines, not on single grid beats, which are up to 10 ms
// off. null whenever the two cannot be locked: the setting's promise is no
// unsynced overlap, so the seam is then the normal transition.
function planTempoMatched(
  outId: string, inId: string, outGrid: WholeTrackBeatGrid, inGrid: WholeTrackBeatGrid,
  tail: { startMs: number; endMs: number }, style: RegularStemBlendStyle,
): RegularStemPlan | null {
  const metre = gridBeatsPerBar(outGrid.beatsMs, outGrid.downbeatsMs, tail.startMs, tail.endMs);
  if (metre == null) return null;
  const outLine = fitBeatLine(outGrid.beatsMs, tail.startMs, tail.endMs, BLEND_BARS * metre);
  const probe = barWindow(inGrid.downbeatsMs, 0, inGrid.durationMs, 'head', BLEND_BARS / 2);
  const probeBpm = probe && windowBpm(inGrid.beatsMs, probe.startMs, probe.endMs);
  if (!outLine || !probeBpm) return null;
  // Which octave the incoming beat sits in; its exact tempo is the fit's below.
  const octave = tempoMatch(60_000 / outLine.beatMs, probeBpm)!.factor;
  const inBars = BLEND_BARS / octave;
  const head = barWindow(inGrid.downbeatsMs, 0, inGrid.durationMs, 'head', inBars);
  if (!head || gridBeatsPerBar(inGrid.beatsMs, inGrid.downbeatsMs, head.startMs, head.endMs) !== metre) return null;
  const inLine = fitBeatLine(inGrid.beatsMs, head.startMs, head.endMs, inBars * metre);
  if (!inLine) return null;
  const tempo = tempoMatch(60_000 / outLine.beatMs, 60_000 / inLine.beatMs);
  if (!tempo || tempo.factor !== octave || tempo.share > TEMPO_LOCKED_SHARE) return null;

  const outMs = BLEND_BARS * metre * outLine.beatMs;
  const inMs = inBars * metre * inLine.beatMs;
  // A track that opens on its first beat can fit to a few ms before its own
  // start, where it has no audio. Both sides then start those few ms late, so
  // the beats still meet and no bar of the intro is skipped.
  const lateMs = Math.max(0, -inLine.startMs);
  const toSample = (ms: number) => Math.round(ms * SAMPLE_RATE / 1000);
  const outStart = toSample(outLine.startMs + lateMs * outMs / inMs);
  const outEnd = toSample(outLine.startMs + outMs);
  const inStart = toSample(inLine.startMs + lateMs);
  const inEnd = toSample(inLine.startMs + inMs);
  if (outEnd > toSample(outGrid.durationMs) || inEnd > toSample(inGrid.durationMs)
    || Math.max(outEnd - outStart, inEnd - inStart) > 120 * SAMPLE_RATE
    || Math.max(outEnd, inEnd) > 1200 * SAMPLE_RATE) return null;
  const stretch = tempoMatchMap(outEnd - outStart, inEnd - inStart, BLEND_BARS, SAMPLE_RATE);
  return stretch && {
    outgoing: { trackId: outId, source: outGrid.source, startSample: outStart, endSample: outEnd },
    incoming: { trackId: inId, source: inGrid.source, startSample: inStart, endSample: inEnd },
    style,
    sampleRate: SAMPLE_RATE,
    stretch,
  };
}
