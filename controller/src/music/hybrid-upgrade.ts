// An operator scan supplies its running batch. A separately opted-in pick
// creates its undo history atomically with the guarded change.
import { randomUUID } from 'node:crypto';
import { get as settings } from '../settings/store.js';
import { requireDb } from './library-db/handle.js';
import { BPM_STAMP_SQL, BPM_VERSION, currentUpgrade, state } from './library-db/bpm-review.js';
import { HYBRID_POLICY, noHybridOverrides, type ObservationKey } from './library-db/hybrid-observations.js';
import { markTextVectorDirtyIfSoundChanged } from './library-db/tracks.js';
import { hybridDisposition } from './hybrid-review-reason.js';
import { isHeld } from './held-rows.js';
import { parseStoredWholeBeatGrid } from './beat-grid-codec.js';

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
  writeHybridTempo(batch, key, bpm, token, modelSha);
  if (typeof target !== 'string') {
    requireOne(db.prepare(`UPDATE bpm_scan SET summary=json_set(summary,'$.status','complete',
      '$.processed',1,'$.applied',1,'$.hybrid.applied',1) WHERE id=?`).run(batch));
  }
}

// An operator who listened may save any suggestion, a jump or a decrease
// included: the limits are for what is saved unasked. It joins no scan, so
// Scan History keeps its scans, and it is undone by track instead.
export function commitHybridChoice(key: ObservationKey, bpm: number, token: string, modelSha: string) {
  const db = requireDb();
  if (!db.inTransaction || key.policy !== HYBRID_POLICY || !token
      || hybridDisposition(key.control, bpm, 'observed') === 'deferred') throw new Error('Invalid Hybrid commit');
  const batch = randomUUID();
  // A Basic reading no scan has recorded yet gets the record undo returns to.
  db.prepare(`INSERT OR IGNORE INTO bpm_upgrade (track_id, stamp, version, batch, outcome, revision, state, bpm, prior, token)
    SELECT t.id, ${BPM_STAMP_SQL}, ?, ?, 'estimated', ?, ${state}, t.bpm, NULL, NULL FROM tracks t WHERE t.id=?`)
    .run(BPM_VERSION, batch, key.revision, key.trackId);
  writeHybridTempo(batch, key, bpm, token, modelSha);
}

// The outcome is called hybrid-increase for every saved Hybrid tempo.
function writeHybridTempo(batch: string, key: ObservationKey, bpm: number, token: string, modelSha: string) {
  const db = requireDb();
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
  markTextVectorDirtyIfSoundChanged(key.trackId, ['measured']);
}

// A saved Hybrid tempo that is still exactly as it was saved.
const unchanged = () => `FROM bpm_upgrade u JOIN tracks t ON t.id=u.track_id
    JOIN whole_track_beat_grids g ON g.track_id=t.id LEFT JOIN bpm_review r ON r.track_id=t.id
    WHERE u.outcome='hybrid-increase' AND u.version=${BPM_VERSION} AND u.token IS NULL
      AND ${currentUpgrade} AND ${noHybridOverrides(requireDb())} AND r.track_id IS NULL AND t.track_bpm_estimate='hybrid' AND t.track_bpm=u.bpm
      AND g.status='ready' AND g.model='small0' AND g.source_bytes=t.file_size AND json_valid(u.prior) AND json_type(u.prior)='object'`;

export function savedHybridTempos() {
  return requireDb().prepare(`SELECT t.id, t.title, t.artist, json_extract(u.prior,'$.key.control') AS basic, u.bpm AS proposed
    ${unchanged()} ORDER BY t.artist, t.title, t.id`).all() as { id: string; basic: number; proposed: number }[];
}

// Ordinary undo cannot touch ready grids. This separate branch can restore
// only our own unchanged tempo and the precise upgrade record it replaced:
// every one a scan saved, or one track's.
export function undoHybridIncreases(target: { batch: string } | { id: string }) {
  const db = requireDb();
  if (!db.inTransaction) throw new Error('Hybrid undo requires a transaction');
  const rows = db.prepare(`SELECT t.id, u.prior, u.bpm, g.revision, g.model_sha256 AS modelSha,
      g.grid_json AS json, g.grid_blob AS blob, g.encoding_version AS encoding, t.file_size AS bytes
    ${unchanged()} AND ${'batch' in target ? 'u.batch' : 'u.track_id'}=?`)
    .all('batch' in target ? target.batch : target.id) as { id: string; prior: string; bpm: number; revision: string; modelSha: string;
      json: string; blob: Buffer | null; encoding: number; bytes: number }[];
  let count = 0;
  for (const row of rows) {
    const { key, previous, modelSha, token } = JSON.parse(row.prior) as Undo;
    if (!key || !previous || !token || key.trackId !== row.id || key.revision !== row.revision ||
        key.policy !== HYBRID_POLICY || modelSha !== row.modelSha || isHeld(row.id)) continue;
    const grid = parseStoredWholeBeatGrid(row.json, row.blob, row.encoding);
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
