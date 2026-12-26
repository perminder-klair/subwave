// An operator scan supplies its running batch. A separately opted-in pick
// creates its undo history atomically with the guarded change.
import { get as settings } from '../settings/store.js';
import { requireDb } from './library-db/handle.js';
import { BPM_VERSION, currentUpgrade, state } from './library-db/bpm-review.js';
import { HYBRID_POLICY, noHybridOverrides, type ObservationKey } from './library-db/hybrid-observations.js';
import { markTextVectorDirtyIfSoundChanged } from './library-db/tracks.js';
import { hybridDisposition } from './hybrid-review-reason.js';
import { isHeld } from './held-rows.js';
import { parseSavedGrid } from './whole-beat-grid.js';

type Previous = { batch: string; revision: string | null; prior: string | null; state: string };
type Undo = { key: ObservationKey; previous: Previous; modelSha: string; token: string };

// A trigger can skip a write without raising an error. A partial upgrade or
// partial restore must roll back with its observation and scan history.
function requireOne(result: { changes: number }) {
  if (result.changes !== 1) throw new Error('Incomplete Hybrid update');
}

// Called inside the observer's immediate transaction, after rechecking the
// selected upgrade, live eligibility, source, section votes and decision token.
export type IncreaseBatch = string | { batch: string; summary: object };
export function commitHybridIncrease(target: IncreaseBatch, key: ObservationKey, bpm: number, token: string, modelSha: string) {
  const db = requireDb();
  const batch = typeof target === 'string' ? target : target.batch;
  if (typeof target !== 'string') {
    if (!db.inTransaction || !settings().audio.pickTimeHybrid) throw new Error('Pick-time Hybrid is not authorized');
    requireOne(db.prepare('INSERT INTO bpm_scan (id,summary) VALUES (?,?)').run(batch, JSON.stringify(target.summary)));
  }
  if (!db.inTransaction || key.policy !== HYBRID_POLICY ||
      !db.prepare(`SELECT 1 FROM bpm_scan WHERE id=? AND undone IS NULL
        AND json_extract(summary,'$.mode')='upgrade' AND json_extract(summary,'$.guardedIncreases')=1
        AND json_extract(summary,'$.status')='running'`).get(batch) ||
      hybridDisposition(key.control, bpm, 'observed') !== 'increase' || !token) throw new Error('Invalid Hybrid commit');
  const previous = db.prepare(`SELECT u.batch, u.revision, u.prior, u.state FROM bpm_upgrade u
    JOIN whole_track_beat_grids g ON g.track_id=u.track_id
    WHERE u.track_id=? AND u.version=? AND u.outcome='estimated' AND u.bpm=? AND u.token IS NULL
      AND u.deferred_json IS NULL AND g.revision=? AND g.model_sha256=?`)
    .get(key.trackId, BPM_VERSION, key.control, key.revision, modelSha) as Previous | undefined;
  if (!previous) throw new Error('Missing Basic upgrade');
  const prior: Undo = { key, previous, modelSha, token };
  requireOne(db.prepare("UPDATE tracks SET bpm=?, track_bpm=?, track_bpm_estimate='hybrid' WHERE id=?")
    .run(bpm, bpm, key.trackId));
  requireOne(db.prepare(`UPDATE bpm_upgrade SET batch=?, revision=?, prior=?, outcome='hybrid-increase',
    bpm=?, state=(SELECT ${state} FROM tracks t WHERE t.id=?) WHERE track_id=?`)
    .run(batch, key.revision, JSON.stringify(prior), bpm, key.trackId, key.trackId));
  if (typeof target !== 'string') {
    requireOne(db.prepare(`UPDATE bpm_scan SET summary=json_set(summary,'$.status','complete',
      '$.processed',1,'$.applied',1,'$.hybrid.applied',1) WHERE id=?`).run(batch));
  }
  markTextVectorDirtyIfSoundChanged(key.trackId, ['measured']);
}

// Ordinary undo cannot touch ready grids. This separate branch can restore
// only our own unchanged increase and the precise upgrade record it replaced.
export function undoHybridIncreases(batch: string) {
  const db = requireDb();
  if (!db.inTransaction) throw new Error('Hybrid undo requires a transaction');
  const rows = db.prepare(`SELECT t.id, u.prior, u.bpm, g.revision, g.model_sha256 AS modelSha,
      g.grid_json AS json, g.grid_blob AS blob, g.encoding_version AS encoding, t.file_size AS bytes
    FROM bpm_upgrade u JOIN tracks t ON t.id=u.track_id
    JOIN whole_track_beat_grids g ON g.track_id=t.id LEFT JOIN bpm_review r ON r.track_id=t.id
    WHERE u.batch=? AND u.outcome='hybrid-increase' AND u.version=? AND u.token IS NULL
      AND ${currentUpgrade} AND ${noHybridOverrides(db)} AND r.track_id IS NULL AND t.track_bpm_estimate='hybrid' AND t.track_bpm=u.bpm
      AND g.status='ready' AND g.model='small0' AND g.source_bytes=t.file_size AND json_valid(u.prior) AND json_type(u.prior)='object'`)
    .all(batch, BPM_VERSION) as { id: string; prior: string; bpm: number; revision: string; modelSha: string;
      json: string; blob: Buffer | null; encoding: number; bytes: number }[];
  let count = 0;
  for (const row of rows) {
    const { key, previous, modelSha, token } = JSON.parse(row.prior) as Undo;
    if (!key || !previous || !token || key.trackId !== row.id || key.revision !== row.revision ||
        key.policy !== HYBRID_POLICY || modelSha !== row.modelSha || isHeld(row.id)) continue;
    const grid = parseSavedGrid(row.json, row.blob, row.encoding);
    if (grid?.status !== 'ready' || grid.modelSha256 !== modelSha ||
        grid.source.sha256 !== key.sourceSha || grid.source.bytes !== row.bytes) continue;
    // Keep the decision for audit and suppress automatic reapplication of
    // the same evidence, even after a restart.
    const marked = db.prepare(`UPDATE hybrid_observations SET evidence_json=json_set(evidence_json,'$.undone',1)
      WHERE track_id=? AND control=? AND grid_revision=? AND source_sha=? AND policy=? AND json_valid(evidence_json)
      AND json_extract(evidence_json,'$.decision.token')=? AND json_extract(evidence_json,'$.decision.bpm')=?`)
      .run(row.id, key.control, key.revision, key.sourceSha, key.policy, token, row.bpm);
    if (marked.changes !== 1) continue;
    requireOne(db.prepare("UPDATE tracks SET bpm=?, track_bpm=?, track_bpm_estimate='legacy-head' WHERE id=?")
      .run(key.control, key.control, row.id));
    requireOne(db.prepare(`UPDATE bpm_upgrade SET batch=?, revision=?, prior=?, outcome='estimated', bpm=?, state=? WHERE track_id=?`)
      .run(previous.batch, previous.revision, previous.prior, key.control, previous.state, row.id));
    markTextVectorDirtyIfSoundChanged(row.id, ['measured']);
    count++;
  }
  return count;
}
