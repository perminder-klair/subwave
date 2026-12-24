// Rank Mixes using the same entry tempo policy as playback. Search both the
// possible reviewed Head and the whole-track fallback before applying the policy.
import { requireDb } from './handle.js';
import { playbackTempoSql } from './playback-tempos.js';

export type MixPoolRow = readonly [id: string, bpm: number, key: string];

export const MIX_POOL_SQL = `WITH hits AS (
  SELECT id FROM tracks WHERE COALESCE(head_bpm, bpm) BETWEEN ? AND ?
    AND COALESCE(head_bpm, bpm) IS NOT NULL AND musical_key IS NOT NULL
  UNION ALL
  SELECT id FROM tracks WHERE COALESCE(track_bpm, bpm) BETWEEN ? AND ?
    AND COALESCE(track_bpm, bpm) IS NOT NULL AND musical_key IS NOT NULL
), candidates AS (SELECT DISTINCT id FROM hits), tempos AS MATERIALIZED (
  SELECT t.id, ${playbackTempoSql('head')} AS tempo, t.musical_key
  FROM candidates c JOIN tracks t ON t.id = c.id
)
SELECT id, tempo, musical_key FROM tempos WHERE tempo BETWEEN ? AND ?`;

/** Every measured track with an effective entry tempo in the requested windows. */
export function mixPool(windows: ReadonlyArray<{ min: number; max: number }>): MixPoolRow[] {
  const stmt = requireDb().prepare(MIX_POOL_SQL).raw();
  return windows.flatMap(w => stmt.all(w.min, w.max, w.min, w.max, w.min, w.max) as MixPoolRow[]);
}
