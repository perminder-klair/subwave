import { createHash } from 'node:crypto';
import type { WholeTrackBeatGrid } from '../schemas/beat-grid.js';
import type { TrackRecord } from '../music/library-db/types.js';
import { musicEndMs } from '../music/curve-ending.js';
import { CLIP_SEAM_CROSS_SEC } from './stem-seam.js';
import { tempoMatch, TEMPO_LOCKED_SHARE } from '../music/mix.js';
import { fitBeatLine, tempoMatchMap, TEMPO_MATCH_MAX_SHARE, type BeatLine, type StretchPoint } from './stem-tempo-match.js';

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
  /** With it, the incoming bar lines the plan was made on, for the clip
   *  verifier: the grid's own may hold extra marks inside a bar. */
  incomingGrid?: { bars_sec: number[]; beats_per_bar: number };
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

/** Told why a pair cannot blend, in the words the booth log shows. */
export type Refused = (why: string) => void;

const bpmText = (bpm: number) => bpm.toFixed(1);

/** A grid's overall tempo, for the log: the mean of its ordinary beats, since
 *  one 20 ms-rounded interval is up to 4% off. Never used to plan. */
export function gridBpm(grid: Pick<WholeTrackBeatGrid, 'beatsMs'>): number | null {
  const gaps = grid.beatsMs.slice(1).map((at, i) => at - grid.beatsMs[i]);
  if (gaps.length < 4) return null;
  const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  const usual = gaps.filter(gap => Math.abs(gap / median - 1) <= .1);
  return 60_000 / (usual.reduce((sum, gap) => sum + gap, 0) / usual.length);
}

/** Two tempos and how far apart they are, half and double time folded. */
export function tempoGapText(out: number | null, inn: number | null): string {
  const match = tempoMatch(out, inn);
  if (!match) return `${out ? bpmText(out) : 'unknown'} into ${inn ? bpmText(inn) : 'unknown'} BPM`;
  return `${bpmText(out!)} into ${bpmText(inn!)} BPM, ${(match.share * 100).toFixed(1)}% apart`
    + (match.factor === 1 ? '' : match.factor === 2 ? ' at double time' : ' at half time');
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
  refused: Refused = () => {},
): RegularStemPlan | null {
  const no = (why: string): null => { refused(why); return null; };
  const outroSource = out.outro?.gridProvenance?.source;
  if (outroSource?.complete
    && (outroSource.sha256 !== outGrid.source.sha256 || outroSource.bytes !== outGrid.source.bytes)) return no('the outgoing beat grid and its analysis are of different recordings');
  const tailCurve = out.outro?.loudnessCurve;
  const measuredEnd = out.decodedDurationMs != null && out.edgeTailMs != null
    ? out.decodedDurationMs - out.edgeTailMs
    : out.tailStartMs ?? (tailCurve ? musicEndMs(tailCurve) : null);
  const fadeCue = out.outro?.ending === 'fade' ? out.outro.startMs : null;
  const start = out.edgeLeadMs ?? out.leadSilenceMs ?? 0;
  const end = fadeCue != null && fadeCue > start && fadeCue < (measuredEnd ?? outGrid.durationMs)
    ? fadeCue : measuredEnd ?? out.outro?.startMs;
  if (end == null || !Number.isFinite(end) || end <= start) return no('the outgoing music has no measured end');
  // Leave the actual seam overlap inside both the recording and any trim.
  const tail = barWindow(outGrid.downbeatsMs, start, Math.min(end, outGrid.durationMs), 'tail');
  const head = barWindow(inGrid.downbeatsMs, 0, inGrid.durationMs, 'head');
  if (!tail || !head) return no(`the ${tail ? 'incoming' : 'outgoing'} beat grid holds fewer than eight bars`);
  if (tail.startMs <= 10_000
    || tail.startMs + CLIP_SEAM_CROSS_SEC * 1000 >= Math.min(outGrid.durationMs, (outTrimEndSec ?? Infinity) * 1000)) return no('the outgoing track is too short, or its ending is trimmed inside the blend');
  const styleIndex = createHash('sha256').update(JSON.stringify([out.id, inn.id])).digest()[0] % STYLES.length;
  const style = STYLES[styleIndex];
  if (tempoMatched) return planTempoMatched(out.id, inn.id, outGrid, inGrid, tail, Math.max(start, 10_000), style, no);
  const outBpm = windowBpm(outGrid.beatsMs, tail.startMs, tail.endMs);
  const inBpm = windowBpm(inGrid.beatsMs, head.startMs, head.endMs);
  const tempo = tempoMatch(outBpm, inBpm);
  if (!tempo || tempo.share > TEMPO_LOCKED_SHARE) return no(tooFarApart(outBpm, inBpm, TEMPO_LOCKED_SHARE));

  const toSample = (ms: number) => Math.round(ms * SAMPLE_RATE / 1000);
  const tailStart = toSample(tail.startMs);
  const tailEnd = toSample(tail.endMs);
  const headStart = toSample(head.startMs);
  const headEnd = Math.max(toSample(head.endMs), headStart + tailEnd - tailStart);
  if (headEnd > toSample(inGrid.durationMs) || headEnd - headStart > 120 * SAMPLE_RATE
    || tailEnd > 1200 * SAMPLE_RATE || headEnd > 1200 * SAMPLE_RATE
    || tailEnd - tailStart <= 2 * SAMPLE_RATE) return no(OUTSIDE);
  return {
    outgoing: { trackId: out.id, source: outGrid.source, startSample: tailStart, endSample: tailEnd },
    incoming: { trackId: inn.id, source: inGrid.source, startSample: headStart, endSample: headEnd },
    style,
    sampleRate: SAMPLE_RATE,
  };
}

const tooFarApart = (out: number | null, inn: number | null, most: number) =>
  `the tempos are too far apart (${tempoGapText(out, inn)}, at most ${most * 100}% allowed)`;
const OUTSIDE = 'the eight-bar windows run outside the recordings or the renderer\'s limits';

// How much music a tempo-matched blend may step over to find a steady window:
// off the outgoing track's end, and off the incoming track's start. Intros and
// outros often have no drums, and a grid is least sure of itself there. Of the
// 1,056 pairs 33 measured songs make, 165 locked on the outermost bars alone and
// 421 with this. Further in finds a few more, at the cost of the song.
const STEADY_SEARCH_MS = 15_000;
// Two beats to a bar or fewer is a misread bar line, not a metre.
const MIN_METRE = 3;

const noSteady = (where: 'start' | 'end', side: 'outgoing' | 'incoming') =>
  `no steady beat near the ${where} of the ${side} track`;

interface SteadyWindow { line: BeatLine; metre: number; bars: number; barsMs: number[] }

/** The bar length, in beats, a grid reads most often, misread bars left out. */
function usualMetre(grid: WholeTrackBeatGrid): number | null {
  const beatAt = new Map(grid.beatsMs.map((at, i) => [at, i]));
  const counts = new Map<number, number>();
  for (let i = 0; i + 1 < grid.downbeatsMs.length; i++) {
    const beats = (beatAt.get(grid.downbeatsMs[i + 1]) ?? NaN) - (beatAt.get(grid.downbeatsMs[i]) ?? NaN);
    if (beats >= MIN_METRE) counts.set(beats, (counts.get(beats) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

// `bars` steady bars of `metre` beats that start (or end) on the downbeat `edgeMs`.
// Beat This often marks the middle of a 4/4 bar as a downbeat too, or shifts its
// marks by half a bar, over beats that never waver. So the bars are counted in
// beats, and the marks only have to agree: at most one bar line in eight without
// a mark, and at most half the bars holding an extra one. A longer misread
// stretch is not bridged: the good bars either side of it agree on where the bar
// starts no more often than chance.
function steadyWindow(
  grid: WholeTrackBeatGrid, edgeMs: number, bars: number, edge: 'start' | 'end', metre: number,
): SteadyWindow | null {
  const firstBeat = grid.beatsMs.indexOf(edgeMs) - (edge === 'start' ? 0 : bars * metre);
  if (firstBeat < 0 || firstBeat + bars * metre >= grid.beatsMs.length) return null;
  const barsMs = Array.from({ length: bars + 1 }, (_, bar) => grid.beatsMs[firstBeat + bar * metre]);
  const marks = grid.downbeatsMs.filter(ms => ms >= barsMs[0] && ms <= barsMs[bars]);
  const unmarked = barsMs.filter(ms => !marks.includes(ms)).length;
  const split = barsMs.slice(1).filter((end, bar) => marks.some(ms => ms > barsMs[bar] && ms < end)).length;
  if (unmarked > bars / 8 || split > bars / 2) return null;
  const line = fitBeatLine(grid.beatsMs, barsMs[0], barsMs[bars], bars * metre);
  return line && { line, metre, bars, barsMs };
}

// The tempo-matched form of the same blend: eight outgoing bars, the incoming
// bars that last as long (eight, or four or sixteen at half or double time),
// and the map that carries the first onto the second. Each side takes the
// outermost steady window, a bar at a time inwards. The windows start on the
// fitted beat lines, not on single grid beats, which are up to 10 ms off. null
// whenever the two cannot be locked: the setting's promise is no unsynced
// overlap, so the seam is then the normal transition.
function planTempoMatched(
  outId: string, inId: string, outGrid: WholeTrackBeatGrid, inGrid: WholeTrackBeatGrid,
  tail: { startMs: number; endMs: number }, earliestMs: number, style: RegularStemBlendStyle,
  no: (why: string) => null,
): RegularStemPlan | null {
  const outMetre = usualMetre(outGrid);
  if (!outMetre) return no(noSteady('end', 'outgoing'));
  const inMetre = usualMetre(inGrid);
  if (!inMetre) return no(noSteady('start', 'incoming'));
  let out: SteadyWindow | null = null;
  for (let last = outGrid.downbeatsMs.indexOf(tail.endMs); last >= 0 && !out; last--) {
    if (tail.endMs - outGrid.downbeatsMs[last] > STEADY_SEARCH_MS) break;
    const found = steadyWindow(outGrid, outGrid.downbeatsMs[last], BLEND_BARS, 'end', outMetre);
    if (found && found.barsMs[0] <= earliestMs) break;
    out = found;
  }
  if (!out) return no(noSteady('end', 'outgoing'));

  let inn: SteadyWindow | null = null;
  let octave: 1 | 2 | 0.5 = 1;
  for (let first = 0; first < inGrid.downbeatsMs.length && !inn; first++) {
    if (inGrid.downbeatsMs[first] - inGrid.downbeatsMs[0] > STEADY_SEARCH_MS) break;
    const probeEndMs = inGrid.downbeatsMs[first + BLEND_BARS / 2];
    const probeBpm = probeEndMs === undefined ? null
      : windowBpm(inGrid.beatsMs, inGrid.downbeatsMs[first], probeEndMs);
    if (!probeBpm) continue;
    // Which octave the incoming beat sits in; its exact tempo is the fit's below.
    octave = tempoMatch(60_000 / out.line.beatMs, probeBpm)!.factor;
    inn = steadyWindow(inGrid, inGrid.downbeatsMs[first], BLEND_BARS / octave, 'start', inMetre);
  }
  if (!inn) return no(noSteady('start', 'incoming'));
  if (inn.metre !== out.metre) return no(`the tracks have different metres (${out.metre} beats a bar into ${inn.metre})`);
  const tempo = tempoMatch(60_000 / out.line.beatMs, 60_000 / inn.line.beatMs);
  if (!tempo || tempo.factor !== octave || tempo.share > TEMPO_MATCH_MAX_SHARE) {
    return no(tooFarApart(60_000 / out.line.beatMs, 60_000 / inn.line.beatMs, TEMPO_MATCH_MAX_SHARE));
  }

  const outMs = out.bars * out.metre * out.line.beatMs;
  const inMs = inn.bars * inn.metre * inn.line.beatMs;
  // A track that opens on its first beat can fit to a few ms before its own
  // start, where it has no audio. Both sides then start those few ms late, so
  // the beats still meet and no bar of the intro is skipped.
  const lateMs = Math.max(0, -inn.line.startMs);
  const toSample = (ms: number) => Math.round(ms * SAMPLE_RATE / 1000);
  const outStart = toSample(out.line.startMs + lateMs * outMs / inMs);
  const outEnd = toSample(out.line.startMs + outMs);
  const inStart = toSample(inn.line.startMs + lateMs);
  const inEnd = toSample(inn.line.startMs + inMs);
  if (outEnd > toSample(outGrid.durationMs) || inEnd > toSample(inGrid.durationMs)
    || Math.max(outEnd - outStart, inEnd - inStart) > 120 * SAMPLE_RATE
    || Math.max(outEnd, inEnd) > 1200 * SAMPLE_RATE) return no(OUTSIDE);
  const stretch = tempoMatchMap(outEnd - outStart, inEnd - inStart, BLEND_BARS, SAMPLE_RATE);
  if (!stretch) return no(OUTSIDE);
  return {
    outgoing: { trackId: outId, source: outGrid.source, startSample: outStart, endSample: outEnd },
    incoming: { trackId: inId, source: inGrid.source, startSample: inStart, endSample: inEnd },
    style,
    sampleRate: SAMPLE_RATE,
    stretch,
    incomingGrid: { bars_sec: inn.barsMs.map(ms => ms / 1000), beats_per_bar: inn.metre },
  };
}
