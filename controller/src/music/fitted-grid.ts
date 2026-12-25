// A stored whole-track beat grid, fitted (music/grid-fit.ts) on read.
//
// Why on read, not stored. The fit is pure arithmetic over the beat and
// downbeat times whole_track_beat_grids already holds, a few milliseconds a
// track, so every grid ever measured has a fit with no analyzer change, no
// schema step and no migration, and a change to the fit reaches every grid at
// once. Storing it is a later step. Its readers are the read-only report
// (scripts/grid-report.ts) and, on a DJ Hot Mix show only, the seam planner
// (music/hot-mix-grid.ts); the trust rules are fitted-grid-policy.ts.
//
// The memo. A fit belongs to one stored grid: the row's `revision` changes
// whenever the grid is measured again, so (track id, revision) is the key, and
// a re-measured grid misses the memo instead of reading a stale fit. A row can
// also gain its half-bar drop without being measured again (whole-beat-grid.ts
// prepareHalfBarDrop): the beats are the same, so the revision stays, and the
// Stem Beats cues and stem windows keyed on it stay valid. The fit does
// change, so each entry also keeps a digest of the stored bytes and a row
// whose bytes moved misses. The map is bounded (MEMO_MAX, oldest evicted
// first) so a whole-library walk cannot grow it without limit.

import { createHash } from 'node:crypto';
import { parseStoredWholeBeatGrid } from './beat-grid-codec.js';
import { fitWholeTrackGrid, gridMissReason, type FittedGrid, type GridMissReason } from './grid-fit.js';
import type { WholeTrackBeatGrid } from '../schemas/beat-grid.js';

export type FittedGridResult =
  | { ok: true; grid: FittedGrid }
  // `unreadable`: the stored row did not decode or the schema refused it.
  | { ok: false; reason: GridMissReason | 'unreadable' };

export const MEMO_MAX = 2000;
const memo = new Map<string, { bytes: string; result: FittedGridResult }>();

// What the row stores, as a digest: its encoding and payload. Also the key of
// hot-mix-grid.ts's tempo memo.
export function storedBytes(row: Pick<StoredGridRow, 'encodingVersion' | 'gridJson' | 'gridBlob'>): string {
  const h = createHash('sha256');
  h.update(String(row.encodingVersion ?? '')).update('\u0000').update(row.gridJson ?? '').update('\u0000');
  if (row.gridBlob) h.update(row.gridBlob);
  return h.digest('base64');
}

// The fit of a decoded grid, unmemoised. A grid in the half-bar case places
// its bar line with the drop it stores (`halfBarDrop`); without one it keeps
// `downbeatPhase` null (grid-fit.ts header) and its bars are held by the
// policy. The kicks it stores (`kickBeats`) ride along while they are on the
// fit's main segment.
export function fitStoredGrid(
  grid: Pick<WholeTrackBeatGrid, 'beatsMs' | 'downbeatsMs' | 'durationMs' | 'halfBarDrop' | 'kickBeats'>,
): FittedGridResult {
  const fitted = fitWholeTrackGrid({
    beatsMs: grid.beatsMs, downbeatsMs: grid.downbeatsMs, durationMs: grid.durationMs, halfBarDrop: grid.halfBarDrop,
    kickBeats: grid.kickBeats,
  });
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

// The fit of one stored row, memoised on (track id, revision) and checked
// against the stored bytes.
export function fittedGridForRow(row: StoredGridRow): FittedGridResult {
  const key = `${row.trackId}\u0000${row.revision}`;
  const bytes = storedBytes(row);
  const hit = memo.get(key);
  memo.delete(key);
  if (hit && hit.bytes === bytes) {
    // Refresh its place: the oldest unused entry goes first.
    memo.set(key, hit);
    return hit.result;
  }
  const grid = parseStoredWholeBeatGrid(row.gridJson, row.gridBlob, row.encodingVersion);
  const result: FittedGridResult = grid ? fitStoredGrid(grid) : { ok: false, reason: 'unreadable' };
  memo.set(key, { bytes, result });
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value!);
  return result;
}

// For tests: the memo's size, and a way to empty it.
export const fittedGridMemoSize = (): number => memo.size;
export function clearFittedGridMemo(): void {
  memo.clear();
}
