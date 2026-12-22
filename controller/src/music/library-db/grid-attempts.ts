// How often the automatic Hot Mix measuring (music/beat-grid-run.ts) has failed
// on a track: a recording the analyzer can never measure is asked for a few
// times, not on every run. A grid that failed has no row of its own to count
// on, and a track's shared analysis failure count would take the track out of
// tempo and key analysis, so the count has a table of its own.
//
// `subject` names what was tried (the file's size for a track without a grid,
// the grid's revision for one that has it), so a replaced file or a new grid
// starts again. The operator's own Backfill neither reads nor writes this.

import type Database from 'better-sqlite3';
import { requireDb } from './handle.js';

// Outside the user_version chain and never throwing, like the grid table.
export function ensureGridAttempts(d: Database.Database): void {
  try {
    if (d.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'beat_grid_run_failures'`).get()) return;
    d.exec(`CREATE TABLE IF NOT EXISTS beat_grid_run_failures (
      track_id TEXT NOT NULL PRIMARY KEY,
      subject  TEXT NOT NULL,
      attempts INTEGER NOT NULL,
      reason   TEXT
    )`);
  } catch (err) {
    console.warn(`[library-db] beat-grid run failures not ensured (${(err as Error).message}); the next open tries again`);
  }
}

// Every counted failure, by track. Rows of tracks gone from the library go first.
export function gridRunFailures(): Map<string, { subject: string; attempts: number }> {
  const d = requireDb();
  ensureGridAttempts(d);
  d.prepare('DELETE FROM beat_grid_run_failures WHERE NOT EXISTS (SELECT 1 FROM tracks t WHERE t.id = beat_grid_run_failures.track_id)').run();
  const rows = d.prepare('SELECT track_id AS id, subject, attempts FROM beat_grid_run_failures').all() as Array<{ id: string; subject: string; attempts: number }>;
  return new Map(rows.map(({ id, ...r }) => [id, r]));
}

export function recordGridRunFailure(trackId: string, subject: string, reason: string): void {
  requireDb().prepare(`INSERT INTO beat_grid_run_failures (track_id, subject, attempts, reason) VALUES (?, ?, 1, ?)
    ON CONFLICT(track_id) DO UPDATE SET attempts = CASE WHEN subject = excluded.subject THEN attempts + 1 ELSE 1 END,
      subject = excluded.subject, reason = excluded.reason`).run(trackId, subject, reason.slice(0, 240));
}

export function clearGridRunFailure(trackId: string): void {
  requireDb().prepare('DELETE FROM beat_grid_run_failures WHERE track_id = ?').run(trackId);
}
