import type { LibrosaTempos, PulseScore } from './analyzer.js';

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
