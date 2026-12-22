// The tracks a library run owes its automatic Hot Mix measuring: those added
// while a saved show had Hot Mix on, each until it is measured
// (music/beat-grid-run.ts). `tracks` keeps no date a row was added: tagged_at,
// enriched_at and the facet rows' `at` move when a track is tagged, enriched or
// analysed again, and an unset analysis_version also means an older analysis.
//
// The mark is made by a trigger on the insert itself, so a run killed, stopped
// or limited at any later point still leaves it, whichever writer added the row
// (a tagging run, a Reconcile, an analysis walk). It goes with the track, or
// once the track wants no measurement. An update is no insert: a replaced file
// is not a new track, and an adopted id takes its old row's mark, or none
// (id-adoption.ts).
//
// `beat_grid_new_track_switch` says whether inserts are marked. Every walk sets
// it from the saved shows before its first row, and it is off in a library that
// never had a Hot Mix show, so turning Hot Mix on makes no existing track new.

import type Database from 'better-sqlite3';
import { canonicalId } from '../id-canonical.js';
import { requireDb } from './handle.js';

const OBJECTS = ['beat_grid_new_tracks', 'beat_grid_new_track_switch', 'beat_grid_new_tracks_insert', 'beat_grid_new_tracks_delete'];

const ready = (d: Database.Database): boolean =>
  d.prepare(`SELECT count(*) FROM sqlite_master WHERE name IN (${OBJECTS.map(() => '?').join(', ')})`).pluck().get(...OBJECTS) === OBJECTS.length;

// Outside the user_version chain and never throwing, like the grid table.
export function ensureNewTracks(d: Database.Database): void {
  try {
    if (ready(d)) return;
    d.transaction(() => d.exec(`
      CREATE TABLE IF NOT EXISTS beat_grid_new_tracks (
        track_id TEXT NOT NULL PRIMARY KEY,
        added_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS beat_grid_new_track_switch (
        pk      INTEGER PRIMARY KEY CHECK (pk = 1),
        marking INTEGER NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS beat_grid_new_tracks_insert AFTER INSERT ON tracks
      WHEN (SELECT marking FROM beat_grid_new_track_switch WHERE pk = 1) = 1 BEGIN
        INSERT OR IGNORE INTO beat_grid_new_tracks (track_id, added_at) VALUES (NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      END;
      CREATE TRIGGER IF NOT EXISTS beat_grid_new_tracks_delete AFTER DELETE ON tracks BEGIN
        DELETE FROM beat_grid_new_tracks WHERE track_id = OLD.id;
      END;
    `)).immediate();
  } catch (err) {
    console.warn(`[library-db] new-track marks not ensured (${(err as Error).message}); the next open tries again`);
  }
}

// Whether tracks inserted from now on are marked. Writes only a change.
export function setNewTrackMarking(on: boolean): void {
  const d = requireDb();
  ensureNewTracks(d);
  d.prepare(`INSERT INTO beat_grid_new_track_switch (pk, marking) VALUES (1, @on)
    ON CONFLICT(pk) DO UPDATE SET marking = excluded.marking WHERE marking <> excluded.marking`).run({ on: on ? 1 : 0 });
}

// The marked tracks, oldest first. A row whose track is still here under its
// id from before a Navidrome id migration is that track, not a new one: the
// next complete walk adopts it (a walk cut short leaves both).
export function newTrackIds(): string[] {
  const d = requireDb();
  ensureNewTracks(d);
  const marked = new Set(d.prepare('SELECT track_id FROM beat_grid_new_tracks ORDER BY added_at, rowid').pluck().all() as string[]);
  if (!marked.size) return [];
  for (const id of d.prepare('SELECT id FROM tracks').pluck().all() as string[]) {
    const canonical = canonicalId(id);
    if (canonical !== id) marked.delete(canonical);
  }
  return [...marked];
}

export function clearNewTrack(trackId: string): void {
  requireDb().prepare('DELETE FROM beat_grid_new_tracks WHERE track_id = ?').run(trackId);
}

// The new id is as new as the old one was. Called inside the adoption's
// transaction, before the old row goes. Nothing to move in a library whose
// open could not create the table.
export function adoptNewTrackMark(d: Database.Database): (oldId: string, newId: string) => void {
  if (!ready(d)) return () => {};
  const drop = d.prepare('DELETE FROM beat_grid_new_tracks WHERE track_id = ?');
  const move = d.prepare('UPDATE beat_grid_new_tracks SET track_id = ? WHERE track_id = ?');
  return (oldId, newId) => {
    drop.run(newId);
    move.run(newId, oldId);
  };
}
