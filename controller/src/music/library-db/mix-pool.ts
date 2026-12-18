// The tracks whose tempo is within reach of a target's, for the Library's
// Mixes ranking (music/library-mixes.ts): just the id, tempo and key the
// ranking scores, for every measured track inside the windows asked.
//
// A window can hold half the library, so the read must not visit the rows: a
// `tracks` row carries kilobytes of analysis JSON (#1937). The WHERE and the
// columns are exactly idx_tracks_mix_entry (stats.ts), which SQLite walks as a
// covering index, one range per window. The tempo is the entry tempo: the Head
// reading where the analyzer kept one, else bpm. Without that index the answer is the
// same and slower.

import { requireDb } from './handle.js';

/** One candidate: its id, its tempo, and musical_key as stored (a Camelot code when the analyzer wrote it). */
export type MixPoolRow = readonly [id: string, bpm: number, key: string];

export const MIX_POOL_SQL =
  `SELECT id, COALESCE(head_bpm, bpm), musical_key FROM tracks
    WHERE COALESCE(head_bpm, bpm) >= ? AND COALESCE(head_bpm, bpm) <= ? AND musical_key IS NOT NULL`;

/**
 * Every measured track with a tempo inside one of `windows` (inclusive), which
 * must not overlap. Rows come as arrays: a window of a large library is tens
 * of thousands of rows, and an object each costs three times the read.
 */
export function mixPool(windows: ReadonlyArray<{ min: number; max: number }>): MixPoolRow[] {
  const stmt = requireDb().prepare(MIX_POOL_SQL).raw();
  return windows.flatMap(w => stmt.all(w.min, w.max) as MixPoolRow[]);
}
