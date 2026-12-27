// The tracks whose entry tempo is within reach of a target's, for the Library's
// Mixes ranking (music/library-mixes.ts): just the id, tempo and key it scores,
// by the same policy playback uses (playback-tempos.ts).
//
// A window can hold half the library, so the read must not visit the rows: a
// `tracks` row carries kilobytes of analysis JSON (#1937). Almost every track
// enters at its Track tempo, which SQLite walks from idx_tracks_mix_track as a
// covering index. Only a song whose Head reading the operator reviewed can enter
// at another tempo, so only those rows are read, and they leave the
// first half, as do the songs a scan found no suitable beat in.
import { requireDb } from './handle.js';
import { NO_BEAT_IDS_SQL, reviewedEdgeSql } from './playback-tempos.js';

/** One candidate: its id, its entry tempo, and musical_key as stored. */
export type MixPoolRow = readonly [id: string, bpm: number, key: string];

export const MIX_POOL_SQL = `WITH reviewed AS MATERIALIZED (
  SELECT id, tempo, musical_key FROM (
    SELECT t.id, ${reviewedEdgeSql('head')} AS tempo, t.musical_key
    FROM (SELECT DISTINCT track_id FROM bpm_listening_evidence WHERE reading = 'head') h
    CROSS JOIN tracks t ON t.id = h.track_id
  ) WHERE tempo IS NOT NULL
)
SELECT id, COALESCE(track_bpm, bpm), musical_key FROM tracks
  WHERE COALESCE(track_bpm, bpm) BETWEEN ? AND ? AND COALESCE(track_bpm, bpm) IS NOT NULL
    AND musical_key IS NOT NULL AND id NOT IN (SELECT id FROM reviewed)
    AND id NOT IN (${NO_BEAT_IDS_SQL})
UNION ALL
SELECT id, tempo, musical_key FROM reviewed WHERE tempo BETWEEN ? AND ? AND musical_key IS NOT NULL`;

/**
 * Every measured track with an entry tempo inside one of `windows` (inclusive),
 * which must not overlap. Rows come as arrays: a window of a large library is
 * tens of thousands of rows, and an object each costs three times the read.
 */
export function mixPool(windows: ReadonlyArray<{ min: number; max: number }>): MixPoolRow[] {
  const stmt = requireDb().prepare(MIX_POOL_SQL).raw();
  return windows.flatMap(w => stmt.all(w.min, w.max, w.min, w.max) as MixPoolRow[]);
}
