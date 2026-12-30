import { commitHybridChoice, savedHybridTempos, undoHybridIncreases, type IncreaseBatch } from './hybrid-upgrade.js';
// Read-only by default. Keep the ready-grid protection on all normal
// Librosa decisions, approvals and undo. A newer grid can arrive after upgrade.
import { get as settings } from '../settings/store.js';
import { beatThisModelSha256 } from '../schemas/beat-grid.js';
import { rejectHeld, isHeld } from './held-rows.js';
import { requireDb } from './library-db/handle.js';
import { BPM_STAMP_SQL, BPM_VERSION, state } from './library-db/bpm-review.js';
import { HYBRID_POLICY, noHybridOverrides } from './library-db/hybrid-observations.js';
import { assessSavedHybrid } from './hybrid-shadow.js';
import { hybridDisposition, MAX_HYBRID_INCREASE_BPM, NEAR_DOUBLE_FROM } from './hybrid-review-reason.js';

export function hybridCounts() {
  return { applied: 0, increase: 0, largeIncrease: 0, aboveCeiling: 0, nearDouble: 0, decrease: 0, agreement: 0, weak: 0, unsupported: 0, deferred: 0, outdated: 0, cached: 0 };
}

const sources = `FROM tracks t JOIN whole_track_beat_grids g ON g.track_id=t.id
  LEFT JOIN bpm_upgrade u ON u.track_id=t.id
  LEFT JOIN bpm_review r ON r.track_id=t.id`;
// A saved grid revision identifies its audio. Do not require u.revision = g.revision:
// that would exclude precisely the completed Basic tracks newly given a grid.
const eligible = () => `${noHybridOverrides(requireDb())} AND t.track_bpm_estimate='legacy-head' AND t.track_bpm>0 AND t.bpm=t.track_bpm
  AND t.decoded_duration_ms>0 AND g.status='ready' AND g.model='small0'
  AND g.source_bytes=t.file_size AND g.revision!='' AND r.track_id IS NULL
  AND (u.track_id IS NULL OR (u.version=${BPM_VERSION} AND u.outcome='estimated' AND u.token IS NULL AND u.state=${state}
    AND u.bpm=t.track_bpm AND u.stamp=${BPM_STAMP_SQL}))`;

const current = `h.track_id=t.id AND h.grid_revision=g.revision AND h.control=t.track_bpm
  AND h.policy=? AND json_valid(h.evidence_json)
  AND json_extract(h.evidence_json,'$.filePath') IS t.file_path
  AND json_extract(h.evidence_json,'$.sourceBytes')=t.file_size
  AND json_extract(h.evidence_json,'$.durationMs')=t.decoded_duration_ms
  AND json_extract(h.evidence_json,'$.modelSha256')=g.model_sha256`;

function available() {
  return settings().audio.wholeTrackBeatGrids && requireDb().prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='hybrid_observations'").get();
}

// hybridDisposition's 'increase', read from the stored tempo and not from the
// word a preview was saved under: that can predate today's limits.
const savable = `json_extract(h.evidence_json,'$.decision.reason')='observed'
  AND json_extract(h.evidence_json,'$.decision.bpm') > h.control
  AND json_extract(h.evidence_json,'$.decision.bpm') <= ${MAX_HYBRID_INCREASE_BPM}
  AND json_extract(h.evidence_json,'$.decision.bpm') < h.control * ${NEAR_DOUBLE_FROM}`;

const writable = "u.track_id IS NOT NULL AND u.deferred_json IS NULL";
type HybridRow = {
  id: string; revision: string; control: number; batch: string | null; modelSha: string; stamp: string; state: string;
};

export function hybridScanScope(ids: string[] | null, guarded = false) {
  if (!available()) return [];
  const db = requireDb();
  return rejectHeld(db.prepare(`SELECT t.id, g.revision, t.track_bpm AS control,
      g.model_sha256 AS modelSha, ${BPM_STAMP_SQL} AS stamp, ${state} AS state, CASE WHEN ${writable} THEN u.batch END AS batch ${sources}
    WHERE ${eligible()} AND g.model_sha256 IN (SELECT value FROM json_each(?))
    AND NOT EXISTS (SELECT 1 FROM hybrid_observations h WHERE ${current}
      ${guarded ? `AND NOT (${writable} AND ${savable}
        AND json_extract(h.evidence_json,'$.undone') IS NULL)` : ''})
    ${ids ? 'AND t.id IN (SELECT value FROM json_each(?))' : ''}
    ORDER BY t.rowid`).all(JSON.stringify(beatThisModelSha256.small0), HYBRID_POLICY, ...(ids ? [JSON.stringify(ids)] : [])) as HybridRow[]);
}

export async function assessHybridRow(row: HybridRow, active: () => boolean, batch?: IncreaseBatch) {
  const check = requireDb().prepare(`SELECT 1 ${sources} WHERE t.id=? AND g.revision=? AND t.track_bpm=?
    AND ${BPM_STAMP_SQL}=? AND ${state}=? AND g.model_sha256=? AND (CASE WHEN ${writable} THEN u.batch END) IS ? AND ${eligible()}`);
  const result = await assessSavedHybrid(row.id, () => active() && !isHeld(row.id)
    && !!check.get(row.id, row.revision, row.control, row.stamp, row.state, row.modelSha, row.batch), row.batch ? batch : undefined);
  if (result.reason === 'applied') return 'applied';
  if (result.reason === 'cached') return 'cached';
  if (result.reason === 'outdated') return 'outdated';
  return 'bpm' in result ? hybridDisposition(row.control, result.bpm, result.reason) : 'deferred';
}

// The suggestion as it stands now, or nothing: the same rules the listing reads.
export function acceptHybrid(id: string, basic: number, proposed: number): boolean {
  if (!available() || isHeld(id)) return false;
  const db = requireDb();
  return db.transaction(() => {
    const row = db.prepare(`SELECT h.source_sha AS sourceSha, g.revision, g.model_sha256 AS modelSha,
        json_extract(h.evidence_json,'$.decision.token') AS token
      ${sources} JOIN hybrid_observations h ON ${current}
      WHERE ${eligible()} AND g.model_sha256 IN (SELECT value FROM json_each(?)) AND t.id=? AND t.track_bpm=?
        AND json_extract(h.evidence_json,'$.decision.reason')='observed' AND json_extract(h.evidence_json,'$.decision.bpm')=?`)
      .get(HYBRID_POLICY, JSON.stringify(beatThisModelSha256.small0), id, basic, proposed) as
      { sourceSha: string; revision: string; modelSha: string; token: string | null } | undefined;
    if (!row?.token) return false;
    commitHybridChoice({ trackId: id, sourceSha: row.sourceSha, revision: row.revision, control: basic, policy: HYBRID_POLICY },
      proposed, row.token, row.modelSha);
    return true;
  }).immediate();
}

export function undoHybrid(id: string): boolean {
  return requireDb().transaction(() => undoHybridIncreases({ id }) === 1).immediate();
}

// One page of either list, each row with what kind of change it is.
function hybridPage(rows: { id: string; basic: number; proposed: number }[], offset: number, limit: number) {
  const results = rejectHeld(rows);
  return { total: results.length, rows: [], hybrid: results.slice(offset, offset + limit)
    .map(row => ({ ...row, disposition: hybridDisposition(row.basic, row.proposed, 'observed') })) };
}

export function listSavedHybrid(offset: number, limit: number) {
  return hybridPage(savedHybridTempos(), offset, limit);
}

// An undone tempo is listed again. Only a scan and a pick never save it twice.
export function listHybridResults(offset: number, limit: number) {
  const db = requireDb();
  if (!available()) {
    return { total: 0, hybrid: [], rows: [] };
  }
  return hybridPage(db.prepare(`SELECT t.id,t.title,t.artist,t.track_bpm AS basic,
      json_extract(h.evidence_json,'$.decision.bpm') AS proposed
    ${sources} JOIN hybrid_observations h ON ${current}
    WHERE ${eligible()} AND g.model_sha256 IN (SELECT value FROM json_each(?))
      AND json_extract(h.evidence_json,'$.decision.reason')='observed'
    ORDER BY h.measured_at DESC, t.id`).all(HYBRID_POLICY, JSON.stringify(beatThisModelSha256.small0)) as { id: string; basic: number; proposed: number }[], offset, limit);
}
