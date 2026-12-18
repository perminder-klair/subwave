// BPM review decisions are tied to the library recording. Head reanalysis can
// clear the track's BPM temporarily, so decisions live in their own table.
import type Database from 'better-sqlite3';
import { requireDb } from './handle.js';

// What an open owes the review tables, read without a write lock: library.db
// is shared by three processes, so an open with nothing to do must take none
// (a rival writer would otherwise fail this open with SQLITE_BUSY).
function bpmReviewWork(db: Database.Database): boolean {
  const has = (type: string, name: string) =>
    !!db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get(type, name);
  const hasColumn = (table: string, column: string) =>
    !!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column);
  return !has('table', 'bpm_review') || !hasColumn('bpm_review', 'preview_json')
    || !has('table', 'bpm_listening_evidence') || !hasColumn('bpm_listening_evidence', 'choice')
    || !has('index', 'bpm_listening_token');
}

// Outside the user_version chain like the whole-track grid table. Never
// throws: the review tables serve one admin tab, and a failed build must not
// fail open() (state bootstrap is never fatal); the next open tries again.
export function ensureBpmReviewTable(db: Database.Database) {
  try {
    if (!bpmReviewWork(db)) return;
    db.transaction(() => {
      // Recheck under the lock: another opener may have done it meanwhile.
      if (!bpmReviewWork(db)) return;
      db.exec(`CREATE TABLE IF NOT EXISTS bpm_review (
        track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        stamp TEXT NOT NULL, original_bpm REAL NOT NULL, proposed_bpm REAL NOT NULL,
        raw_bpm REAL, origin TEXT NOT NULL, grid_sha TEXT, grid_revision TEXT, decision TEXT,
        chosen_bpm REAL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      if (!db.prepare("SELECT 1 FROM pragma_table_info('bpm_review') WHERE name='preview_json'").get()) {
        db.exec('ALTER TABLE bpm_review ADD COLUMN preview_json TEXT');
      }
      db.exec(`CREATE TABLE IF NOT EXISTS bpm_listening_evidence (
        track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        stamp TEXT NOT NULL, token TEXT NOT NULL, reading TEXT NOT NULL, category TEXT NOT NULL,
        incorrect INTEGER NOT NULL CHECK (incorrect IN (0, 1)),
        PRIMARY KEY (track_id, stamp, reading, category)
      )`);
      if (!db.prepare("SELECT 1 FROM pragma_table_info('bpm_listening_evidence') WHERE name='choice'").get()) {
        db.exec('ALTER TABLE bpm_listening_evidence ADD COLUMN choice TEXT');
      }
      db.exec('CREATE INDEX IF NOT EXISTS bpm_listening_token ON bpm_listening_evidence(track_id, token)');
    }).immediate();
  } catch (err) {
    console.warn(`[library-db] BPM review tables not ensured (${(err as Error).message}); the next open tries again`);
  }
}

// Match the current row's recording metadata. The row id also detects a
// delete/reinsert of a library entry during an in-flight scan.
export const BPM_STAMP_SQL = "json_array(t.rowid, t.file_size, t.file_path, t.duration_sec)";

export function reviewedBpm(id: string): number | null {
  const row = requireDb().prepare(`SELECT r.chosen_bpm FROM bpm_review r JOIN tracks t ON t.id = r.track_id
    WHERE t.id = ? AND r.decision IN ('accept', 'keep') AND r.stamp = ${BPM_STAMP_SQL}`).get(id) as
    { chosen_bpm: number | null } | undefined;
  return row?.chosen_bpm ?? null;
}
