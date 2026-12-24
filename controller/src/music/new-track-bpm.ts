import { freshEdgeCorrection } from './bpm-fresh-edges.js';
import { scoreLibrosaPulse, type LibrosaTempos, type PulseScore, type PulseScoreContext } from './analyzer.js';

const valid = (v: number | null | undefined): number | null =>
  v != null && Number.isFinite(v) && v >= 30 && v <= 300 ? v : null;

// Fresh recordings still need a catalogue tempo when the whole-track gate
// cannot qualify one. Keep the source explicit so it can be replaced later.
export function freshTrackEstimate(result: LibrosaTempos, analysisBpm: number | null | undefined) {
  const candidates = [
    ['legacy-head', result.legacy_head],
    ['whole-track-supporting', result.track?.supporting],
    ['head', result.head?.candidate],
    ['whole-track-median', result.track?.median],
    ['whole-track-pulse', result.vanilla_full],
    ['tail', result.stale_tail_window ? null : result.tail?.candidate],
    ['head-raw', result.head?.raw],
    ['analysis', analysisBpm],
    ['tail-raw', result.stale_tail_window ? null : result.tail?.raw],
  ] as const;
  for (const [source, value] of candidates) {
    const bpm = valid(value);
    if (bpm != null) return { bpm, source };
  }
  return { bpm: 120, source: 'nominal' as const };
}

// New recordings have no catalogue baseline. Adjust an independently measured
// edge only when the other two readings corroborate its subdivision.
export function newTrackBpm(result: LibrosaTempos, score: PulseScore | null) {
  const empty = { track: null, head: null, tail: null };
  if (result.reason || !result.source_sha256) return empty;
  const track = valid(result.track?.bpm);
  const values = {
    track: track && score ? valid(score.bpm) : null,
    head: valid(result.head?.candidate),
    tail: result.stale_tail_window ? null : valid(result.tail?.candidate),
  };
  const correction = freshEdgeCorrection(values, result);
  if (correction) values[correction.edge] = correction.bpm;
  return values;
}

// Score the acoustic evidence without giving the model a catalogue preference.
// A measured edge can anchor scoring when the full Track is unqualified.
export function librosaPulseContext(result: LibrosaTempos): PulseScoreContext | null {
  const base = valid(result.track?.bpm) ?? valid(result.head?.candidate) ?? valid(result.tail?.candidate);
  if (!base) return null;
  return {
    base, stored: null, head: result.head?.candidate ?? null, tail: result.tail?.candidate ?? null,
    vanilla: result.vanilla_full ?? null, support: result.track?.support ?? 0,
    headAccent: result.head?.accent ?? 0, tailAccent: result.tail?.accent ?? 0,
  };
}

// The same audio evidence is assessed for every recording. No catalogue
// tempo is passed to the scorer.
export async function assessFreshLibrosa(id: string, result: LibrosaTempos) {
  if (result.reason || !result.source_sha256) return null;
  const context = librosaPulseContext(result);
  if (!context) return null;
  if (!result.pulse_evidence) throw new Error('Pulse scoring unavailable');
  const score = await scoreLibrosaPulse(id, result.pulse_evidence, context);
  const correction = freshEdgeCorrection({
    track: valid(result.track?.bpm) ? valid(score.bpm) : null,
    head: valid(result.head?.candidate),
    tail: result.stale_tail_window ? null : valid(result.tail?.candidate),
  }, result);
  const values = newTrackBpm(result, score);
  // Without a qualified whole-track pulse, conflicting edges need a listener.
  const reason = !values.track && values.head && values.tail
    && Math.abs(values.head / values.tail - 1) > .05 ? 'Head and Tail disagree without a qualified Track' : null;
  // A single edge describes its own window. It cannot establish Track BPM.
  const catalogue = values.track ?? (!reason && values.head && values.tail ? values.head : null);
  return { values, score, reason, correction, catalogue };
}
