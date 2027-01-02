// The per-bar structure of a track, one row beside its whole-track grid
// (whole_track_beat_grids): the measured bars, or why there are none. Written
// and judged by music/bar-structure.ts; this module is only the rows.
//
// A table of its own because every reader of a grid row reads the whole row, and because its attempts must never
// touch the track's shared analysis failure count. The bars are deflated JSON,
// about 1 KB a track against 5.3 KB plain. `phase` is the percussion phase
// measured in those bars' windows (percussion-phase-policy.ts, JSON), with its
// own failure count: it is written onto the row after its bars, and whatever
// replaces the bars clears it.
//
// A row lives exactly as long as the grid row it was measured on, and triggers
// on the grid table say so once for every path and every connection: a grid
// deleted (a prune, a replaced file, the losing side of an ID adoption) takes
// it along, a grid moved to a new track id moves it, a grid measured again
// drops it. `stamp` names the grid and the bar line it was measured on; what
// the triggers cannot see (a drop or kicks that move the bar line of the same
// grid) makes the stamp differ, and the row is then unread and due again.
//
// The Observatory's map reads none of this, so both writers run inside
// offMapWrite (map-token.ts): a long bar-line run never has it built again.

import type Database from 'better-sqlite3';
import { requireDb } from './handle.js';
import { offMapWrite } from './map-token.js';

export interface BarStructureRow {
  stamp: string;
  status: 'ok' | 'unmeasurable' | 'failed';
  reason: string | null;
  attempts: number;
  bars: Buffer | null;
  phase: string | null;
  phaseAttempts: number;
}

const OBJECTS = ['track_bar_structures', 'track_bar_structures_grid_delete', 'track_bar_structures_grid_move', 'track_bar_structures_grid_remeasure'];

// Whether the table and its triggers exist: an open that found the library
// locked leaves them to the next one, and nothing is measured until then.
export function barStructuresReady(d: Database.Database = requireDb()): boolean {
  return d.prepare(`SELECT count(*) FROM sqlite_master WHERE name IN (${OBJECTS.map(() => '?').join(', ')})`).pluck().get(...OBJECTS) === OBJECTS.length;
}

// Outside the user_version chain and never throwing, like the grid table it
// follows; an open with nothing to do writes nothing.
export function ensureBarStructures(d: Database.Database): void {
  try {
    if (barStructuresReady(d)) return;
    d.transaction(() => d.exec(`
      CREATE TABLE IF NOT EXISTS track_bar_structures (
        track_id    TEXT NOT NULL PRIMARY KEY,
        stamp       TEXT NOT NULL,
        status      TEXT NOT NULL CHECK (status IN ('ok', 'unmeasurable', 'failed')),
        reason      TEXT,
        attempts    INTEGER NOT NULL DEFAULT 0,
        bars        BLOB,
        measured_at TEXT NOT NULL,
        phase       TEXT,
        phase_attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE TRIGGER IF NOT EXISTS track_bar_structures_grid_delete AFTER DELETE ON whole_track_beat_grids BEGIN
        DELETE FROM track_bar_structures WHERE track_id = OLD.track_id;
      END;
      CREATE TRIGGER IF NOT EXISTS track_bar_structures_grid_move AFTER UPDATE OF track_id ON whole_track_beat_grids
      WHEN NEW.track_id IS NOT OLD.track_id BEGIN
        DELETE FROM track_bar_structures WHERE track_id = NEW.track_id;
        UPDATE track_bar_structures SET track_id = NEW.track_id WHERE track_id = OLD.track_id;
      END;
      CREATE TRIGGER IF NOT EXISTS track_bar_structures_grid_remeasure AFTER UPDATE OF revision ON whole_track_beat_grids
      WHEN NEW.revision IS NOT OLD.revision BEGIN
        DELETE FROM track_bar_structures WHERE track_id = NEW.track_id;
      END;
    `)).immediate();
  } catch (err) {
    console.warn(`[library-db] bar structures not ensured (${(err as Error).message}); the next open tries again`);
  }
}

export function barStructureRow(trackId: string): BarStructureRow | undefined {
  return requireDb().prepare('SELECT stamp, status, reason, attempts, bars, phase, phase_attempts AS phaseAttempts FROM track_bar_structures WHERE track_id = ?')
    .get(trackId) as BarStructureRow | undefined;
}

// Store one answer, only while the grid it was measured on is still the
// track's. A failure on the same stamp counts on from the last; anything else
// starts again.
export function writeBarStructure(
  trackId: string,
  gridRevision: string,
  row: Pick<BarStructureRow, 'stamp' | 'status' | 'reason' | 'bars'>,
): boolean {
  return offMapWrite(() => requireDb().prepare(`INSERT INTO track_bar_structures (track_id, stamp, status, reason, attempts, bars, measured_at)
    SELECT track_id, @stamp, @status, @reason, @status = 'failed', @bars, @at
    FROM whole_track_beat_grids WHERE track_id = @trackId AND revision = @gridRevision
    ON CONFLICT(track_id) DO UPDATE SET
      attempts = excluded.attempts + CASE WHEN excluded.attempts > 0 AND stamp = excluded.stamp THEN attempts ELSE 0 END,
      stamp = excluded.stamp, status = excluded.status, reason = excluded.reason, bars = excluded.bars,
      measured_at = excluded.measured_at, phase = NULL, phase_attempts = 0`)
    .run({ ...row, trackId, gridRevision, at: new Date().toISOString() })).changes === 1;
}

// Store the percussion phase measured on the bars of `stamp`, or count one
// failure (null), only while those are still the row's bars.
export function writePercussionPhase(trackId: string, stamp: string, phase: string | null): boolean {
  return offMapWrite(() => requireDb().prepare(`UPDATE track_bar_structures
    SET phase = @phase, phase_attempts = CASE WHEN @phase IS NULL THEN phase_attempts + 1 ELSE 0 END
    WHERE track_id = @trackId AND stamp = @stamp AND status = 'ok'`).run({ trackId, stamp, phase })).changes === 1;
}
