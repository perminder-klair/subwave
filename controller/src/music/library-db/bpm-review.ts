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
  return !has('table', 'bpm_upgrade') || !has('table', 'bpm_scan')
    || !hasColumn('bpm_upgrade', 'deferred_json')
    || !has('table', 'bpm_review') || !hasColumn('bpm_review', 'preview_json')
    || !has('table', 'bpm_listening_evidence') || !hasColumn('bpm_listening_evidence', 'choice')
    || !has('index', 'bpm_listening_token') || !has('index', 'bpm_upgrade_no_beat');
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
      // Keep automatic measurements independent of explicit listening decisions.
      db.exec(`CREATE TABLE IF NOT EXISTS bpm_scan (
        id TEXT PRIMARY KEY, started TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        summary TEXT NOT NULL, undone INTEGER
      );
      CREATE TABLE IF NOT EXISTS bpm_upgrade (
        track_id TEXT PRIMARY KEY, stamp TEXT NOT NULL, version INTEGER NOT NULL,
        batch TEXT NOT NULL, outcome TEXT NOT NULL, revision TEXT, state TEXT NOT NULL,
        bpm REAL NOT NULL, prior TEXT, token TEXT
      );
      CREATE INDEX IF NOT EXISTS bpm_upgrade_batch ON bpm_upgrade(batch);
      CREATE INDEX IF NOT EXISTS bpm_upgrade_no_beat ON bpm_upgrade(track_id) WHERE outcome = 'unavailable'`);
      if (!db.prepare("SELECT 1 FROM pragma_table_info('bpm_upgrade') WHERE name='deferred_json'").get()) {
        db.exec('ALTER TABLE bpm_upgrade ADD COLUMN deferred_json TEXT');
      }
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

// Keep the original override separate from the outro's own BPM. Undo can
// then remove an override without rewriting any of the other outro fields.
export const outroTempo = "CASE WHEN json_valid(t.outro_json) THEN json_extract(t.outro_json, '$.bpm') END";
export const state = `json_array(t.track_bpm, t.head_bpm, t.tail_bpm, ${outroTempo}, t.edge_tail_ms, t.decoded_duration_ms)`;
// A version belongs to the recording and the actual saved readings. A new
// file, changed grid or later acoustic write invalidates it without a reset.
export const BPM_VERSION = 6;
// A valid saved state can still be undone after a policy version changes.
export const currentUpgrade = `u.version IN (3, 4, 5, ${BPM_VERSION}) AND u.stamp = ${BPM_STAMP_SQL}
  AND u.revision IS g.revision AND u.bpm = coalesce(t.bpm, 0) AND u.state = ${state}
  AND (u.token IS NULL OR u.token = json_extract(r.preview_json, '$.token'))`;
// Only completed attempts under the Basic fallback policy qualify.
export const noSuitableBeat = `(u.version = ${BPM_VERSION} AND u.outcome = 'unavailable' AND t.track_bpm IS NULL)`;

export function reviewedBpm(id: string): number | null {
  const row = requireDb().prepare(`SELECT r.chosen_bpm FROM bpm_review r JOIN tracks t ON t.id = r.track_id
    WHERE t.id = ? AND r.decision IN ('accept', 'keep') AND r.stamp = ${BPM_STAMP_SQL}`).get(id) as
    { chosen_bpm: number | null } | undefined;
  return row?.chosen_bpm ?? null;
}

// An individual decision records the applied values in preview.state. Earlier
// versions recorded listening evidence but did not set the individual flag.
// A bulk Apply alone is never evidence that a person chose an edge.
export function restoreReviewedEdges(id: string, head: boolean, tail: boolean) {
  const db = requireDb();
  const row = db.prepare(`SELECT json_extract(r.preview_json, '$.state') AS state
    FROM bpm_review r JOIN tracks t ON t.id = r.track_id
    WHERE r.track_id = ? AND r.decision IN ('accept','keep') AND r.stamp = ${BPM_STAMP_SQL}
      AND t.bpm = r.chosen_bpm AND r.origin = 'librosa'
      AND (json_extract(r.preview_json, '$.individual') = 1 OR EXISTS
        (SELECT 1 FROM bpm_listening_evidence e WHERE e.track_id = t.id
          AND e.stamp = r.stamp AND e.token = json_extract(r.preview_json, '$.token')))
      AND NOT EXISTS (SELECT 1 FROM whole_track_beat_grids WHERE track_id = t.id AND status = 'ready')`)
    .get(id) as { state: string | null } | undefined;
  if (!row?.state) return;
  const [, opening, ending, outro] = JSON.parse(row.state);
  db.prepare(`UPDATE tracks SET head_bpm = coalesce(?, head_bpm),
    tail_bpm = coalesce(?, tail_bpm) WHERE id = ?`)
    .run(head ? opening : null, tail ? ending ?? outro : null, id);
}
