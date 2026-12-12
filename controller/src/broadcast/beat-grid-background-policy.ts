// Whether the now-playing watcher may prepare a missing whole-track beat grid
// in the background (queue.maybePrepareQueuedBeatGrid). Background grids are
// speculative: a grid only helps a later play of the track, so every gate here
// yields to work that serves the broadcast or that the operator asked for.
//
// Station facts first, with no IO behind them, then the worker's owners:
//   - off / paused: the opt-in and the panel's pause switch.
//   - quiet-only: an operator who asked for analysis only while nobody
//     listens has said no to analyzer work during the broadcast, as pick-time
//     stems read it (pick-stems-policy.ts stationVeto).
//   - pick-time-stems: a station that can separate at pick time keeps the
//     analyzer for it. A background grid holding the slot would make a
//     separation stand down (its `beat-grid` busy veto), and the separation
//     serves the seam about to air. The explicit backfill and the per-track
//     route still take the slot: the operator asked for those.
//   - tagger / bulk-pass: a tagging run or a CLI analysis pass holds the
//     single-flight worker (tagger-lock.ts bulkPassRunning, its pidfile).
// Pinned by scripts/beat-grid-background-policy.test.ts.

export type BackgroundGridVeto =
  | 'off'
  | 'paused'
  | 'nothing-queued'
  | 'quiet-only'
  | 'pick-time-stems'
  | 'tagger'
  | 'bulk-pass';

export interface BackgroundGridStation {
  enabled: boolean;
  paused: boolean;
  queued: boolean;
  quietOnly: boolean;
  // Pick-time stems pass their station-level gates (pick-stems.ts mayClaimAnalyzer).
  pickTimeStems: boolean;
}

export function stationVeto(s: BackgroundGridStation): BackgroundGridVeto | null {
  if (!s.enabled) return 'off';
  if (s.paused) return 'paused';
  if (!s.queued) return 'nothing-queued';
  if (s.quietOnly) return 'quiet-only';
  if (s.pickTimeStems) return 'pick-time-stems';
  return null;
}

export function busyVeto(b: { taggerRunning: boolean; bulkPassRunning: boolean }): BackgroundGridVeto | null {
  if (b.taggerRunning) return 'tagger';
  if (b.bulkPassRunning) return 'bulk-pass';
  return null;
}
