// BPM review decisions are tied to the library recording. Head reanalysis can
// clear the track's BPM temporarily, so decisions live in their own table.
import type Database from 'better-sqlite3';
import { requireDb } from './handle.js';

export function ensureBpmReviewTable(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS bpm_review (
    track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    stamp TEXT NOT NULL, original_bpm REAL NOT NULL, proposed_bpm REAL NOT NULL,
    raw_bpm REAL, origin TEXT NOT NULL, grid_sha TEXT, grid_revision TEXT, decision TEXT,
    chosen_bpm REAL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  db.transaction(() => {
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
