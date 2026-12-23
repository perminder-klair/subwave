import { createHash } from 'node:crypto';
import type { WholeTrackBeatGrid } from '../schemas/beat-grid.js';
import type { TrackRecord } from '../music/library-db/types.js';
import { musicEndMs } from '../music/curve-ending.js';
import { CLIP_SEAM_CROSS_SEC } from './stem-seam.js';
import { tempoMatch, TEMPO_LOCKED_SHARE } from '../music/mix.js';

const SAMPLE_RATE = 44_100;
const STYLES = ['drums-late', 'rhythm-late', 'vocals-late'] as const;
export type RegularStemBlendStyle = typeof STYLES[number];

function eightBars(bars: readonly number[], startMs: number, endMs: number, side: 'head' | 'tail') {
  const covered = bars.filter(at => at >= startMs && at <= endMs);
  if (covered.length < 9) return null;
  const first = side === 'head' ? 0 : covered.length - 9;
  return { startMs: covered[first], endMs: covered[first + 8] };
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
) {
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
  const tail = eightBars(outGrid.downbeatsMs, start, Math.min(end, outGrid.durationMs), 'tail');
  const head = eightBars(inGrid.downbeatsMs, 0, inGrid.durationMs, 'head');
  if (!tail || !head || tail.startMs <= 10_000
    || tail.startMs + CLIP_SEAM_CROSS_SEC * 1000 >= Math.min(outGrid.durationMs, (outTrimEndSec ?? Infinity) * 1000)) return null;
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
  const styleIndex = createHash('sha256').update(JSON.stringify([out.id, inn.id])).digest()[0] % STYLES.length;
  return {
    outgoing: { trackId: out.id, source: outGrid.source, startSample: tailStart, endSample: tailEnd },
    incoming: { trackId: inn.id, source: inGrid.source, startSample: headStart, endSample: headEnd },
    style: STYLES[styleIndex],
    sampleRate: SAMPLE_RATE,
  };
}
