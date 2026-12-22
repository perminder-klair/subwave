import type { LibrosaTempos, PulseScore, PulseScoreContext } from './analyzer.js';

const valid = (v: number | null | undefined): number | null =>
  v != null && Number.isFinite(v) && v >= 30 && v <= 300 ? v : null;

// New recordings have no catalogue baseline. A Track pulse decision must
// never replace an independently measured Head or Tail.
export function newTrackBpm(result: LibrosaTempos, score: PulseScore | null) {
  const empty = { track: null, head: null, tail: null };
  if (result.reason || !result.source_sha256) return empty;
  const track = valid(result.track?.bpm);
  return {
    track: track && score ? valid(score.bpm) : null,
    head: valid(result.head?.candidate),
    tail: result.stale_tail_window ? null : valid(result.tail?.candidate),
  };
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
