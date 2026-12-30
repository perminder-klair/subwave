import type Database from 'better-sqlite3'

export const HYBRID_POLICY = 'hybrid-track-observation-v3'
export type ObservationKey = { trackId: string; sourceSha: string; revision: string; control: number; policy: string }

export function ensureHybridObservations(db: Database.Database) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hybrid_observations'").get()) return
  try { db.exec(`CREATE TABLE IF NOT EXISTS hybrid_observations (
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE ON UPDATE CASCADE,
    source_sha TEXT NOT NULL, grid_revision TEXT NOT NULL, control REAL NOT NULL, policy TEXT NOT NULL,
    evidence_json TEXT NOT NULL, measured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (track_id, source_sha, grid_revision, control, policy)
  )`) } catch (error) {
    console.warn(`[hybrid] observation table unavailable: ${(error as Error).message}`)
  }
}

export function readHybridObservation(db: Database.Database, key: ObservationKey): unknown | null {
  const row = db.prepare(`SELECT evidence_json FROM hybrid_observations
    WHERE track_id=? AND source_sha=? AND grid_revision=? AND control=? AND policy=? AND json_valid(evidence_json)`)
    .get(key.trackId, key.sourceSha, key.revision, key.control, key.policy) as { evidence_json: string } | undefined
  return row ? JSON.parse(row.evidence_json) : null
}

export function saveHybridObservation(db: Database.Database, key: ObservationKey, evidence: unknown) {
  return db.prepare(`INSERT OR IGNORE INTO hybrid_observations
    (track_id, source_sha, grid_revision, control, policy, evidence_json) VALUES (?,?,?,?,?,?)`)
    .run(key.trackId, key.sourceSha, key.revision, key.control, key.policy, JSON.stringify(evidence)).changes > 0
}

// Earlier station builds kept grid decisions outside bpm_review. Track or
// upgrade changes can invalidate a reviewed Tail through generation triggers.
export function noHybridOverrides(db: Database.Database) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
  const guards = ['NOT EXISTS (SELECT 1 FROM bpm_listening_evidence e WHERE e.track_id=t.id)']
  for (const table of ['grid_tempo_decisions', 'grid_tempo_review_log', 'tail_bpm_overrides']) {
    if (exists.get(table)) guards.push(`NOT EXISTS (SELECT 1 FROM ${table} p WHERE p.track_id=t.id${table === 'tail_bpm_overrides' ? ' AND p.undone_at IS NULL' : ''})`)
  }
  return guards.join(' AND ')
}
