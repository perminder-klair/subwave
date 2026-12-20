// A stored whole-track beat grid, fitted (music/grid-fit.ts) on read.
//
// Why on read, not stored. The fit is pure arithmetic over the beat and
// downbeat times whole_track_beat_grids already holds, a few milliseconds a
// track, so every grid ever measured has a fit with no analyzer change, no
// schema step and no migration, and a change to the fit reaches every grid at
// once. Storing it is a later step, once something on air reads it. Today
// nothing does: the only reader is the read-only report
// (scripts/grid-report.ts); the trust rules are fitted-grid-policy.ts.
//
// The memo. A fit belongs to one grid measurement: the row's `revision`
// changes whenever the grid is measured again, so (track id, revision) is the
// key, and a re-measured grid misses the memo instead of reading a stale fit.
// The map is bounded (MEMO_MAX, oldest evicted first) so a whole-library walk
// cannot grow it without limit.

import { parseStoredWholeBeatGrid } from './beat-grid-codec.js';
import { fitWholeTrackGrid, gridMissReason, type FittedGrid, type GridMissReason } from './grid-fit.js';
import type { WholeTrackBeatGrid } from '../schemas/beat-grid.js';

export type FittedGridResult =
  | { ok: true; grid: FittedGrid }
  // `unreadable`: the stored row did not decode or the schema refused it.
  | { ok: false; reason: GridMissReason | 'unreadable' };

export const MEMO_MAX = 2000;
const memo = new Map<string, FittedGridResult>();

// The fit of a decoded grid, unmemoised. The stored grid carries no half-bar
// drop measurement, so a grid in the half-bar case keeps `downbeatPhase` null
// (grid-fit.ts header) and its bars are held by the policy.
export function fitStoredGrid(grid: Pick<WholeTrackBeatGrid, 'beatsMs' | 'downbeatsMs' | 'durationMs'>): FittedGridResult {
  const fitted = fitWholeTrackGrid({ beatsMs: grid.beatsMs, downbeatsMs: grid.downbeatsMs, durationMs: grid.durationMs });
  return fitted ? { ok: true, grid: fitted } : { ok: false, reason: gridMissReason(grid.beatsMs) };
}

// One stored row, as whole_track_beat_grids holds it.
export interface StoredGridRow {
  trackId: string;
  revision: string;
  gridJson: string | null;
  gridBlob: Buffer | null;
  encodingVersion: number | null;
}

// The fit of one stored row, memoised on (track id, revision).
export function fittedGridForRow(row: StoredGridRow): FittedGridResult {
  const key = `${row.trackId}\u0000${row.revision}`;
  const hit = memo.get(key);
  if (hit) {
    // Refresh its place: the oldest unused entry goes first.
    memo.delete(key);
    memo.set(key, hit);
    return hit;
  }
  const grid = parseStoredWholeBeatGrid(row.gridJson, row.gridBlob, row.encodingVersion);
  const result: FittedGridResult = grid ? fitStoredGrid(grid) : { ok: false, reason: 'unreadable' };
  memo.set(key, result);
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value!);
  return result;
}

// For tests: the memo's size, and a way to empty it.
export const fittedGridMemoSize = (): number => memo.size;
export function clearFittedGridMemo(): void {
  memo.clear();
}
