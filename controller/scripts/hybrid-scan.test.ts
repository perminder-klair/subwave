import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'subwave-hybrid-scan-'));
process.env.STATE_DIR = dir;
process.env.NAVIDROME_URL = 'http://music.test';
process.env.NAVIDROME_USER = 'test';
process.env.NAVIDROME_PASS = 'test';
const calls: string[] = [];
let during: (() => void) | undefined;
let duringPulse: (() => Promise<void>) | undefined;
const sha = 'a'.repeat(64);
let source = sha;
let outdated = false;
let initialBasic = false;
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/health') { res.end(JSON.stringify({ ok: true, engines: ['analyze'] })); return; }
  let body = '';
  for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body);
  if (payload.score_librosa_pulse) {
    await duringPulse?.();
    res.end(JSON.stringify({ ok: true, pulse_score: {
      version: 'librosa-pulse-v1', bpm: payload.pulse_context.base, switched: false, margin: 0,
    } }));
    return;
  }
  const request = payload.hybrid_sections;
  calls.push(request?.revision ?? 'librosa');
  await during?.();
  res.end(JSON.stringify({ ok: true, librosa_tempos: {
    source_sha256: source, bytes: 1234, duration_s: 200, windows: { headEnd: 40, tailStart: 180, tailEnd: 200 },
    ...(request && outdated ? { legacy_head: request.basic } : request ? { legacy_head: request.basic, hybrid_sections: {
      basic: request.basic, grid: request.grid, sectionSourceSha: sha, sectionRevision: request.revision,
      sections: request.basic === 95 ? [[1, 0], [0, 1]] : [[0, 1], [0, 1]],
    } } : initialBasic ? { legacy_head: 105, track: { bpm: null, support: 0 } }
      : { track: { bpm: 120, support: .95 }, pulse_evidence: 'test-evidence' }),
  } }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert.ok(address && typeof address !== 'string');
process.env.ANALYZE_URL = `http://127.0.0.1:${address.port}`;

const db = await import('../src/music/library-db.js');
const review = await import('../src/music/bpm-review.js');
const scan = await import('../src/music/hybrid-scan.js');
const analyzer = await import('../src/music/analyzer.js');
const settings = await import('../src/settings.js');
const { recordHeldRows } = await import('../src/music/held-rows.js');
const { BPM_STAMP_SQL, BPM_VERSION, state } = await import('../src/music/library-db/bpm-review.js');
const { beatThisModelSha256 } = await import('../src/schemas/beat-grid.js');
await db.open({ embeddingDim: 8, adoptStoredDim: true });
const sql = db.requireDb();
after(async () => {
  analyzer.shutdown();
  db.close();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await removeTempDir(dir);
});
await settings.update({ audio: { wholeTrackBeatGrids: true, analyzeQuietOnly: false } });

function addBasic(id: string, basic: number) {
  db.upsertTrackMeta(id, { title: id, artist: 'Artist', duration: 200 });
  sql.prepare(`UPDATE tracks SET file_size=1234, decoded_duration_ms=200000, file_path=?,
    bpm=?, track_bpm=?, head_bpm=81, tail_bpm=82, track_bpm_estimate='legacy-head' WHERE id=?`)
    .run(id + '.mp3', basic, basic, id);
  sql.prepare(`INSERT INTO bpm_upgrade (track_id,stamp,version,batch,outcome,state,bpm)
    SELECT id,${BPM_STAMP_SQL},?,'prior','estimated',${state},bpm FROM tracks t WHERE id=?`).run(BPM_VERSION, id);
}
function addGrid(id: string, weak = false, bpm = 120) {
  const beatsMs = Array.from({ length: weak ? 12 : Math.floor(200 * bpm / 60) }, (_, i) => Math.round(i * 60000 / bpm));
  const modelSha256 = beatThisModelSha256.small0[0];
  const grid = { status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0', modelSha256,
    preprocessingVersion: 1, durationMs: 200000, beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0),
    source: { sha256: sha, bytes: 1234, complete: true } };
  sql.prepare(`INSERT INTO whole_track_beat_grids
    (track_id,revision,grid_json,status,source_bytes,model,model_sha256) VALUES (?,?,?,'ready',1234,'small0',?)`)
    .run(id, 'rev-' + id, JSON.stringify(grid), modelSha256);
}
function readings() {
  return ['tracks', 'bpm_review', 'bpm_upgrade', 'whole_track_beat_grids'].map(table =>
    sql.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all());
}
function removeFixture(id: string) {
  for (const table of ['hybrid_observations', 'bpm_review', 'bpm_upgrade', 'whole_track_beat_grids']) {
    sql.prepare('DELETE FROM ' + table + ' WHERE track_id=?').run(id);
  }
  sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
}

test('ready grids without a first assessment can enter a guarded scan and undo both changes', async () => {
  const id = 'unassessed-grid';
  db.upsertTrackMeta(id, { title: id, artist: 'Artist', duration: 200 });
  sql.prepare(`UPDATE tracks SET bpm=100, file_size=1234, decoded_duration_ms=200000, file_path=?
    WHERE id=?`).run(id + '.mp3', id);
  addGrid(id);
  initialBasic = true;
  try {
    const preview = await run('preview', [id]);
    assert.equal(preview.applied, 0);
    assert.equal(preview.suggested, 1);
    assert.equal(review.bpmApprovalBatch(0, [id]).count, 1);
    assert.equal(sql.prepare('SELECT 1 FROM bpm_upgrade WHERE track_id=?').get(id), undefined);
    const result = await run('upgrade', [id], 0, 'complete', true);
    assert.equal(result.hybrid?.applied, 1, JSON.stringify(result));
    assert.deepEqual(sql.prepare('SELECT bpm, track_bpm_estimate FROM tracks WHERE id=?').get(id),
      { bpm: 120, track_bpm_estimate: 'hybrid' });
    assert.equal(review.undoBpmScan(result.batch), 2);
    assert.deepEqual(sql.prepare('SELECT bpm, track_bpm, track_bpm_estimate FROM tracks WHERE id=?').get(id),
      { bpm: 100, track_bpm: null, track_bpm_estimate: null });
  } finally {
    initialBasic = false;
    removeFixture(id);
  }
});

test('pick-time first assessment respects playback budget and then reaches Hybrid', async () => {
  const id = 'unassessed-pick';
  db.upsertTrackMeta(id, { title: id, artist: 'Artist', duration: 200 });
  sql.prepare(`UPDATE tracks SET bpm=105, file_size=1234, decoded_duration_ms=200000, file_path=?
    WHERE id=?`).run(id + '.mp3', id);
  addGrid(id);
  await settings.update({ audio: { pickTimeHybrid: true } });
  initialBasic = true;
  try {
    assert.equal(await review.prepareQueuedBpmRecovery([id], () => 30), 'defer');
    assert.equal(sql.prepare('SELECT 1 FROM bpm_upgrade WHERE track_id=?').get(id), undefined);
    assert.equal(await review.prepareQueuedBpmRecovery([id], () => 120), 'worked');
    assert.equal(sql.prepare('SELECT track_bpm_estimate FROM tracks WHERE id=?').pluck().get(id), 'legacy-head');
    await review.prepareQueuedHybrid([id], () => 120);
    assert.equal(sql.prepare('SELECT track_bpm_estimate FROM tracks WHERE id=?').pluck().get(id), 'hybrid');
  } finally {
    initialBasic = false;
    removeFixture(id);
    await settings.update({ audio: { pickTimeHybrid: false } });
  }
});

test('a first-assessment preview can be applied and individually undone', async () => {
  const id = 'unassessed-preview';
  db.upsertTrackMeta(id, { title: id, artist: 'Artist', duration: 200 });
  sql.prepare(`UPDATE tracks SET bpm=100, file_size=1234, decoded_duration_ms=200000, file_path=?
    WHERE id=?`).run(id + '.mp3', id);
  addGrid(id);
  initialBasic = true;
  try {
    assert.equal((await run('preview', [id])).suggested, 1);
    sql.prepare("UPDATE whole_track_beat_grids SET revision='refreshed' WHERE track_id=?").run(id);
    assert.equal(review.bpmApprovalBatch(0, [id]).count, 0);
    assert.equal((await run('preview', [id])).suggested, 1);
    const entry = review.bpmApprovalBatch(0, [id]).entries[0];
    assert.ok(entry);
    assert.equal(review.decideBpm(id, true, 100, 105, true, entry.token), true);
    assert.equal(review.listBpmReviews(0, 20, true).total, 1);
    assert.equal(review.undoBpmDecision(id, 105, entry.token), true);
    assert.deepEqual(sql.prepare('SELECT bpm, track_bpm FROM tracks WHERE id=?').get(id), { bpm: 100, track_bpm: null });
    // The undo holds against the queue, and an operator scan can still retry.
    assert.equal(await review.prepareQueuedBpmRecovery([id], () => 120), 'idle');
    assert.equal(sql.prepare('SELECT bpm FROM tracks WHERE id=?').pluck().get(id), 100);
    assert.equal((await run('preview', [id])).suggested, 1);
    const retry = review.bpmApprovalBatch(0, [id]).entries[0];
    assert.equal(review.decideBpm(id, false, 100, 105, true, retry.token), true);
    assert.equal(review.undoBpmDecision(id, 100, retry.token), true);
    assert.equal(await review.prepareQueuedBpmRecovery([id], () => 120), 'idle');
    assert.equal((await run('upgrade', [id])).applied, 1);
    assert.equal(sql.prepare('SELECT bpm FROM tracks WHERE id=?').pluck().get(id), 105);
  } finally {
    initialBasic = false;
    removeFixture(id);
  }
});

test('a library pass keeps ready-grid protection when Beat Grids turn on while it scores', async () => {
  const id = 'library-late-grids';
  db.upsertTrackMeta(id, { title: id, artist: 'Artist', duration: 200 });
  sql.prepare(`UPDATE tracks SET bpm=80, file_size=1234, decoded_duration_ms=200000, file_path=?
    WHERE id=?`).run(id + '.mp3', id);
  addGrid(id);
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  let scored = 0;
  duringPulse = async () => {
    scored++;
    await settings.update({ audio: { wholeTrackBeatGrids: true } });
  };
  try {
    await review.libraryBpmPass()(id, () => {});
    assert.equal(scored, 1);
    assert.deepEqual(sql.prepare('SELECT bpm, track_bpm FROM tracks WHERE id=?').get(id), { bpm: 80, track_bpm: null });
    assert.equal(sql.prepare('SELECT 1 FROM bpm_upgrade WHERE track_id=?').get(id), undefined);
  } finally {
    duringPulse = undefined;
    await settings.update({ audio: { wholeTrackBeatGrids: true } });
    removeFixture(id);
  }
});

test('queued recovery works without Hybrid opt-in and preserves unsafe catalogue changes', async () => {
  const ids = ['recover-safe', 'recover-large', 'recover-decrease'];
  const operatorId = 'recover-operator';
  db.upsertTrackMeta(operatorId, { title: operatorId, artist: 'Artist', duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=100 WHERE id=?').run(operatorId);
  const operator = await run('upgrade', [operatorId]);
  for (const [i, id] of ids.entries()) {
    db.upsertTrackMeta(id, { title: id, artist: 'Artist', duration: 200 });
    sql.prepare(`UPDATE tracks SET bpm=?, file_size=1234, decoded_duration_ms=200000, file_path=?
      WHERE id=?`).run([115, 80, 130][i], id + '.mp3', id);
    addGrid(id);
  }
  await settings.update({ audio: { pickTimeHybrid: false } });
  try {
    assert.equal(await review.prepareQueuedBpmRecovery(ids, () => 30), 'defer');
    await review.libraryBpmPass()(ids[1], () => {});
    assert.equal(sql.prepare('SELECT bpm FROM tracks WHERE id=?').pluck().get(ids[1]), 80);
    const history = sql.prepare('SELECT count(*) FROM bpm_scan').pluck();
    const count = Number(history.get());
    for (const id of ids) assert.equal(await review.prepareQueuedBpmRecovery([id], () => 120), 'worked');
    assert.deepEqual(sql.prepare('SELECT bpm,track_bpm FROM tracks WHERE id=?').get(ids[0]), { bpm: 120, track_bpm: 120 });
    for (const [id, bpm] of [[ids[1], 80], [ids[2], 130]] as const) {
      assert.deepEqual(sql.prepare('SELECT bpm,track_bpm FROM tracks WHERE id=?').get(id), { bpm, track_bpm: null });
      assert.equal(await review.prepareQueuedBpmRecovery([id], () => 120), 'idle');
    }
    assert.equal(history.get(), count + 1);
    assert.equal(sql.prepare('SELECT outcome FROM bpm_upgrade WHERE track_id=?').pluck().get(ids[2]), 'deferred');
    const batch = sql.prepare('SELECT batch FROM bpm_upgrade WHERE track_id=?').pluck().get(ids[0]) as string;
    assert.equal(review.undoBpmScan(batch), 1);
    assert.equal(review.undoBpmScan(operator.batch), 1);
    sql.prepare("UPDATE bpm_upgrade SET outcome='unavailable' WHERE track_id=?").run(ids[1]);
    assert.ok(review.listBpmReviews(0, 20, false, 'no-beat').noBeat?.some(row => row.id === ids[1]));
    assert.equal((await run('upgrade', [ids[0], ids[2]])).applied, 2);
  } finally {
    for (const id of ids) removeFixture(id);
    removeFixture(operatorId);
  }
});
async function run(mode: 'preview' | 'upgrade' | 'apply', ids: string[] | null, limit = 0, status = 'complete', guarded = false, failures = 0) {
  const token = mode === 'apply' ? review.bpmApprovalBatch(limit, ids).token : undefined;
  assert.equal(review.startBpmReview(mode, limit, ids, () => false, undefined, token, guarded), true);
  for (let i = 0; i < 500 && review.bpmReviewBusy(); i++) await delay(10);
  const job = review.bpmReviewJob()!;
  assert.equal(job.status, status, JSON.stringify(job));
  assert.equal(job.failed, failures, JSON.stringify(job));
  return job;
}

test('late grids use a shared limit and cache decisions without changing readings or Apply', async () => {
  calls.length = 0;
  const cases = { up: 105, double: 60, down: 150, same: 120, weak: 90, unsupported: 95 };
  for (const [id, basic] of Object.entries(cases)) addBasic(id, basic);
  assert.equal((await run('upgrade', null)).total, 0);
  for (const id of Object.keys(cases)) addGrid(id, id === 'weak');
  const before = readings();
  const preview = await run('preview', null, 2);
  assert.equal(preview.total, 2);
  assert.equal(preview.hybrid?.increase, 1, JSON.stringify(preview));
  assert.equal(preview.hybrid?.nearDouble, 1);
  const rest = await run('upgrade', null);
  assert.equal(rest.total, 4);
  assert.deepEqual(rest.hybrid, { ...scan.hybridCounts(), decrease: 1, agreement: 1, weak: 1, unsupported: 1 });
  assert.equal((await run('upgrade', null)).total, 0);
  assert.equal((await run('preview', null)).total, 0);
  assert.deepEqual(calls, ['rev-up','rev-double','rev-down','rev-unsupported']);
  assert.equal(scan.listHybridResults(0, 2).total, 3);
  assert.equal(scan.listHybridResults(2, 2).hybrid.length, 1);
  assert.equal(review.hasEligibleBpmPreview(0, null), false);
  assert.deepEqual(readings(), before);
  assert.equal(review.bpmScanHistory()[0].canUndo, false);
});

test('stale or protected evidence is hidden and an interrupted assessment stays pending', async () => {
  const baseline = scan.listHybridResults(0, 10).total;
  addBasic('refresh', 105);
  addGrid('refresh');
  const ids = ['refresh'];
  assert.equal((await run('preview', ids)).hybrid?.increase, 1);
  sql.exec("UPDATE whole_track_beat_grids SET revision='changed' WHERE track_id='refresh'");
  assert.equal(scan.listHybridResults(0, 10).total, baseline);
  during = () => { sql.exec("UPDATE whole_track_beat_grids SET revision='next' WHERE track_id='refresh'"); };
  assert.equal((await run('upgrade', ids)).hybrid?.deferred, 1);
  during = () => { review.cancelBpmReview(); };
  await run('preview', ids, 0, 'cancelled');
  during = undefined;
  assert.equal(scan.hybridScanScope(ids).length, 1);
  assert.equal((await run('upgrade', ids)).hybrid?.increase, 1);
  assert.equal(scan.listHybridResults(0, 10).total, baseline + 1);
  recordHeldRows(ids);
  assert.equal(scan.listHybridResults(0, 10).total, baseline);
  recordHeldRows([]);
  sql.exec("UPDATE tracks SET file_path='other.mp3' WHERE id='refresh'");
  assert.equal(scan.listHybridResults(0, 10).total, baseline);
  assert.equal(scan.hybridScanScope(ids).length, 0);
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  assert.equal(scan.listHybridResults(0, 10).total, 0);
  await settings.update({ audio: { wholeTrackBeatGrids: true } });
});

test('Full, reviewed, deferred and inconsistent controls are protected, new Librosa work has priority', async () => {
  const ids = ['full', 'review', 'deferred', 'mismatch', 'changed-edge', 'pending'];
  for (const id of ids) { addBasic(id, 105); addGrid(id); }
  sql.exec(`UPDATE tracks SET track_bpm_estimate=NULL WHERE id='full';
    INSERT INTO bpm_review (track_id,stamp,original_bpm,proposed_bpm,origin,decision)
      SELECT id,${BPM_STAMP_SQL},80,90,'test','keep' FROM tracks t WHERE id='review';
    UPDATE bpm_upgrade SET outcome='deferred' WHERE track_id='deferred';
    UPDATE tracks SET head_bpm=90 WHERE id='changed-edge';
    UPDATE tracks SET bpm=85 WHERE id='mismatch'`);
  assert.deepEqual(scan.hybridScanScope(ids).map(row => row.id), ['pending']);
  db.upsertTrackMeta('new', { title: 'new', artist: 'Artist', duration: 200 });
  sql.exec("UPDATE tracks SET bpm=120 WHERE id='new'");
  const mixed = await run('upgrade', [...ids, 'new'], 1);
  assert.equal(mixed.processed, 1);
  assert.equal(calls.at(-1), 'librosa');
  assert.equal((await run('upgrade', ids, 1)).hybrid?.increase, 1);
});

test('mixed Preview and Apply only change Librosa, a Hybrid-only scan preserves the undo target', async () => {
  addBasic('guarded', 105);
  addGrid('guarded');
  db.upsertTrackMeta('ordinary', { title: 'Ordinary', artist: 'Artist', duration: 200 });
  sql.exec("UPDATE tracks SET bpm=117.5 WHERE id='ordinary'");
  const ids = ['guarded', 'ordinary'];
  const before = sql.prepare("SELECT * FROM tracks WHERE id='guarded'").get();
  const preview = await run('preview', ids);
  assert.equal(preview.hybrid?.increase, 1);
  assert.deepEqual(review.bpmApprovalBatch(0, ids).entries.map(row => row.id), ['ordinary']);
  assert.equal((await run('apply', ids)).applied, 1);
  assert.equal(sql.prepare("SELECT bpm FROM tracks WHERE id='ordinary'").pluck().get(), 120);
  assert.deepEqual(sql.prepare("SELECT * FROM tracks WHERE id='guarded'").get(), before);
  db.upsertTrackMeta('undo', { title: 'Undo', artist: 'Artist', duration: 200 });
  sql.exec("UPDATE tracks SET bpm=117.5 WHERE id='undo'");
  const upgrade = await run('upgrade', ['undo']);
  assert.equal(upgrade.applied, 1);
  sql.exec("UPDATE whole_track_beat_grids SET revision='guarded-next' WHERE track_id='guarded'");
  const observation = await run('upgrade', ['guarded']);
  assert.equal(observation.hybrid?.increase, 1);
  assert.equal(review.undoBpmScan(observation.batch), null);
  assert.equal(review.undoBpmScan(upgrade.batch), 1);
  assert.equal(sql.prepare("SELECT bpm FROM tracks WHERE id='undo'").pluck().get(), 117.5);
  assert.deepEqual(sql.prepare("SELECT * FROM tracks WHERE id='guarded'").get(), before);
});

const guarded = (ids: string[], limit = 0) => run('upgrade', ids, limit, 'complete', true);
const readTrack = (id: string) => sql.prepare(`SELECT bpm,track_bpm,track_bpm_estimate,head_bpm,tail_bpm FROM tracks WHERE id=?`).get(id);
const readUpgrade = (id: string) => sql.prepare('SELECT * FROM bpm_upgrade WHERE track_id=?').get(id);
const basicReading = { bpm: 105, track_bpm: 105, track_bpm_estimate: 'legacy-head', head_bpm: 81, tail_bpm: 82 };
const increased = { ...basicReading, bpm: 120, track_bpm: 120, track_bpm_estimate: 'hybrid' };

test('guarded upgrade confirms the preview, preserves edges and restores the original upgrade and prior on undo', async () => {
  const { trackTempoSql } = await import('../src/music/library-db/playback-tempos.js');
  const cases = { increase: 105, twice: 60, lower: 150, agree: 120, votes: 95, unstamped: 105 };
  const ids = Object.keys(cases);
  for (const [id, bpm] of Object.entries(cases)) { addBasic(id, bpm); addGrid(id); }
  sql.exec(`UPDATE bpm_upgrade SET prior='{"bpm":72}', revision='before' WHERE track_id='increase';
    DELETE FROM bpm_upgrade WHERE track_id='unstamped'`);
  const before = readings();
  const start = calls.length;
  await run('preview', ids);
  assert.deepEqual(readings(), before);
  assert.equal(calls.length - start, 5);
  assert.equal(review.startBpmReview('preview', 0, ids, () => false, undefined, undefined, true), false);
  const job = await guarded(ids);
  assert.equal(job.total, 1);
  assert.equal(job.hybrid?.applied, 1, JSON.stringify(job));
  assert.equal(job.applied, 1);
  assert.equal(calls.length - start, 6);
  assert.deepEqual(readTrack('increase'), increased);
  for (const [id, bpm] of Object.entries(cases)) {
    if (id !== 'increase') assert.deepEqual(readTrack(id), { ...basicReading, bpm, track_bpm: bpm });
  }
  assert.equal(sql.prepare(`SELECT ${trackTempoSql()} FROM tracks t WHERE id='increase'`).pluck().get(), 120);
  assert.equal((await guarded(ids)).total, 0);
  assert.equal(review.undoBpmScan(job.batch), 1);
  assert.deepEqual(readings(), before);
  assert.equal(review.undoBpmScan(job.batch), null);
  assert.equal((await guarded(ids)).total, 0);
  assert.equal(calls.length - start, 6);
  sql.exec("UPDATE whole_track_beat_grids SET revision='new-evidence' WHERE track_id='increase'");
  const fresh = await guarded(ids);
  assert.equal(fresh.hybrid?.applied, 1);
  assert.equal(review.undoBpmScan(fresh.batch), 1);
});

test('guarded writes reject stale source, cancellation, changed state and switched permissions', async () => {
  const ids = ['stale-source', 'stop', 'later-edit', 'new-grid', 'switch', 'bad-token'];
  for (const id of ids) { addBasic(id, 105); addGrid(id); }
  source = 'b'.repeat(64);
  assert.equal((await guarded(['stale-source'])).hybrid?.deferred, 1);
  source = sha;
  during = () => { review.cancelBpmReview(); };
  await run('upgrade', ['stop'], 0, 'cancelled', true);
  during = () => { sql.exec("UPDATE tracks SET tail_bpm=93 WHERE id='later-edit'"); };
  assert.equal((await guarded(['later-edit'])).hybrid?.deferred, 1);
  during = () => { sql.exec("UPDATE whole_track_beat_grids SET revision='replace' WHERE track_id='new-grid'"); };
  assert.equal((await guarded(['new-grid'])).hybrid?.deferred, 1);
  during = async () => { await settings.update({ audio: { wholeTrackBeatGrids: false } }); };
  assert.equal((await guarded(['switch'])).hybrid?.deferred, 1);
  during = undefined;
  await settings.update({ audio: { wholeTrackBeatGrids: true } });
  await run('preview', ['bad-token']);
  sql.exec(`UPDATE hybrid_observations SET evidence_json=json_set(evidence_json,'$.decision.token','stale')
    WHERE track_id='bad-token'`);
  assert.equal((await guarded(['bad-token'])).hybrid?.deferred, 1);
  for (const id of ids) assert.deepEqual(readTrack(id), id === 'later-edit' ? { ...basicReading, tail_bpm: 93 } : basicReading);
});

test('mixed undo skips later decisions, changed audio, grid, edge, source label and held rows', async () => {
  const ids = ['untouched', 'decision', 'audio', 'grid', 'edge', 'label', 'held', 'path', 'corrupt'];
  for (const id of ids) { addBasic(id, 105); addGrid(id); }
  db.upsertTrackMeta('normal', { title: 'Normal', artist: 'Artist', duration: 200 });
  sql.exec("UPDATE tracks SET bpm=117.5 WHERE id='normal'");
  const job = await guarded([...ids, 'normal']);
  assert.equal(job.applied, ids.length + 1);
  sql.exec(`INSERT INTO bpm_review (track_id,stamp,original_bpm,proposed_bpm,origin,decision)
      SELECT id,${BPM_STAMP_SQL},120,90,'test','keep' FROM tracks t WHERE id='decision';
    UPDATE whole_track_beat_grids SET grid_json=json_set(grid_json,'$.source.sha256','${'b'.repeat(64)}') WHERE track_id='audio';
    UPDATE whole_track_beat_grids SET revision='other' WHERE track_id='grid';
    UPDATE whole_track_beat_grids SET grid_json='{' WHERE track_id='corrupt';
    UPDATE tracks SET head_bpm=87 WHERE id='edge';
    UPDATE tracks SET track_bpm_estimate=NULL WHERE id='label';
    UPDATE tracks SET file_path='changed.mp3' WHERE id='path'`);
  recordHeldRows(['held']);
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  assert.equal(review.undoBpmScan(job.batch), 2);
  assert.equal(sql.prepare("SELECT bpm FROM tracks WHERE id='normal'").pluck().get(), 117.5);
  assert.deepEqual(readTrack('untouched'), basicReading);
  for (const id of ids.slice(1)) assert.equal(sql.prepare('SELECT bpm FROM tracks WHERE id=?').pluck().get(id), 120);
  recordHeldRows([]);
  await settings.update({ audio: { wholeTrackBeatGrids: true } });
});

test('a failed history update rolls back both observation and catalogue, then retries safely', async () => {
  addBasic('rollback', 105);
  addGrid('rollback');
  const previous = readUpgrade('rollback');
  sql.exec(`CREATE TEMP TRIGGER fail_history BEFORE UPDATE ON bpm_upgrade WHEN NEW.track_id='rollback'
    BEGIN SELECT RAISE(ABORT, 'history failure'); END`);
  const failed = await run('upgrade', ['rollback'], 0, 'complete', true, 1);
  assert.equal(failed.applied, 0);
  assert.deepEqual(readTrack('rollback'), basicReading);
  assert.deepEqual(readUpgrade('rollback'), previous);
  assert.equal(scan.hybridScanScope(['rollback']).length, 1);
  sql.exec('DROP TRIGGER fail_history');
  const next = await guarded(['rollback']);
  assert.equal(next.applied, 1);
  assert.equal(review.undoBpmScan(next.batch), 1);
});

test('undo transaction can be retried after a silently suppressed write', async () => {
  addBasic('retry-undo', 105);
  addGrid('retry-undo');
  const prior = readUpgrade('retry-undo');
  const job = await guarded(['retry-undo']);
  assert.equal(job.applied, 1);
  sql.exec(`CREATE TEMP TRIGGER block_restore BEFORE UPDATE ON bpm_upgrade WHEN NEW.track_id='retry-undo'
    BEGIN SELECT RAISE(IGNORE); END`);
  assert.throws(() => review.undoBpmScan(job.batch), /Incomplete Hybrid update/);
  assert.deepEqual(readTrack('retry-undo'), increased);
  assert.equal(review.bpmScanHistory()[0].canUndo, true);
  sql.exec('DROP TRIGGER block_restore');
  assert.equal(review.undoBpmScan(job.batch), 1);
  assert.deepEqual(readTrack('retry-undo'), basicReading);
  assert.deepEqual(readUpgrade('retry-undo'), prior);
});

test('a new valid upgrade stamp during analysis cancels the old selection', async () => {
  addBasic('replaced', 105);
  addGrid('replaced');
  during = () => sql.exec(`UPDATE tracks SET head_bpm=101 WHERE id='replaced';
    UPDATE bpm_upgrade SET state=(SELECT ${state} FROM tracks t WHERE id='replaced') WHERE track_id='replaced'`);
  const job = await guarded(['replaced']);
  during = undefined;
  assert.equal(job.hybrid?.deferred, 1);
  assert.deepEqual(readTrack('replaced'), { ...basicReading, head_bpm: 101 });
});

test('guarded mode requires Beat Grids permission', async () => {
  const start = () => review.startBpmReview('upgrade', 0, ['replaced'], () => false, undefined, undefined, true);
  await settings.update({ audio: { wholeTrackBeatGrids: false } });
  assert.equal(start(), false);
  await settings.update({ audio: { wholeTrackBeatGrids: true } });
});

test('existing Tail and historical grid decisions survive selection and later undo', async () => {
  sql.exec('CREATE TABLE IF NOT EXISTS grid_tempo_decisions (track_id TEXT PRIMARY KEY, source_sha TEXT, chosen_bpm REAL)');
  sql.exec("CREATE TABLE tail_bpm_overrides (id TEXT PRIMARY KEY, track_id TEXT, baseline REAL, bpm REAL, source_sha TEXT, grid_revision TEXT, evidence TEXT, invalidated_at TEXT, undone_at TEXT)");
  const ids = ['has-tail', 'old-grid', 'later-tail', 'later-grid'];
  for (const id of ids) { addBasic(id, 105); addGrid(id); }
  const tail = sql.prepare(`INSERT INTO tail_bpm_overrides (id,track_id,baseline,bpm,source_sha,grid_revision,evidence)
    VALUES (?,?,82,84,?,?,'{}')`);
  tail.run('t1', 'has-tail', sha, 'rev-has-tail');
  const grid = sql.prepare('INSERT INTO grid_tempo_decisions (track_id,source_sha,chosen_bpm) VALUES (?,?,80)');
  grid.run('old-grid', sha);
  const job = await guarded(ids);
  assert.equal(job.total, 2);
  assert.equal(job.applied, 2);
  tail.run('t2','later-tail',sha,'rev-later-tail');
  grid.run('later-grid',sha);
  assert.equal(review.undoBpmScan(job.batch), 0);
  assert.equal(sql.prepare('SELECT count(*) FROM tail_bpm_overrides WHERE invalidated_at IS NULL').pluck().get(), 2);
  assert.deepEqual(readTrack('has-tail'), basicReading);
  assert.deepEqual(readTrack('old-grid'), basicReading);
  assert.deepEqual(readTrack('later-tail'), increased);
  assert.deepEqual(readTrack('later-grid'), increased);
});

test('180 BPM is inclusive and higher suggestions stay read-only across cache, upgrade and undo', async () => {
  const { hybridDisposition } = await import('../src/music/hybrid-review-reason.js');
  assert.equal(hybridDisposition(160, 179.99, 'observed'), 'increase');
  assert.equal(hybridDisposition(160, 180.01, 'observed'), 'aboveCeiling');
  assert.equal(hybridDisposition(90, 180, 'observed'), 'nearDouble');
  assert.equal(hybridDisposition(97, 194, 'observed'), 'nearDouble');
  assert.equal(hybridDisposition(199, 190, 'observed'), 'decrease');
  const ids = ['boundary', 'over-limit', 'old-preview'];
  for (const id of ids) {
    addBasic(id, 170);
    addGrid(id, false, id === 'boundary' ? 180 : 194.25);
  }
  const before = readings();
  const preview = await run('preview', ['boundary', 'old-preview']);
  assert.equal(preview.hybrid?.aboveCeiling, 1);
  assert.equal(preview.hybrid?.increase, 1);
  sql.exec(`UPDATE hybrid_observations SET evidence_json=json_set(evidence_json,'$.disposition','increase')
    WHERE track_id='old-preview'`);
  assert.deepEqual(scan.hybridScanScope(ids, true).map(r => r.id), ['boundary', 'over-limit']);
  const job = await guarded(ids);
  assert.equal(job.hybrid?.applied, 1);
  assert.equal(job.hybrid?.aboveCeiling, 1);
  assert.deepEqual(readTrack('boundary'), { ...increased, bpm: 180, track_bpm: 180 });
  const rows = scan.listHybridResults(0, 100).hybrid;
  for (const id of ['over-limit', 'old-preview']) {
    assert.deepEqual(readTrack(id), { ...basicReading, bpm: 170, track_bpm: 170 });
    assert.partialDeepStrictEqual(rows.find(r => r.id === id), { disposition: 'aboveCeiling' });
  }
  assert.equal(review.undoBpmScan(job.batch), 1);
  assert.deepEqual(readings(), before);
  assert.equal((await guarded(ids)).total, 0);
});

test('pick-time Hybrid requires opt-in, idle slot and a safe transition window, then rechecks before commit', async () => {
  const slot = await import('../src/music/analyzer-job-slot.js');
  for (const id of ['pick-up', 'pick-late', 'pick-held', 'pick-double', 'pick-off', 'pick-cache']) {
    addBasic(id, id === 'pick-double' ? 60 : 105);
    addGrid(id, false, id === 'pick-held' ? 194.25 : 120);
  }
  const pick = (id: string, time: number | null = 120) => review.prepareQueuedHybrid([id], () => time);
  assert.equal(settings.get().audio.pickTimeHybrid, false);
  const start = calls.length;
  await pick('pick-up');
  assert.equal(calls.length, start);
  await settings.update({ audio: { pickTimeHybrid: true, beatGridBackgroundPaused: false, analyzeQuietOnly: false } });
  assert.equal(settings.get().audio.pickTimeHybrid, true);
  for (const left of [null, NaN, Infinity, 89.99]) await pick('pick-up', left);
  assert.ok(slot.claimAnalyzerJob('pick-time-stems'));
  await pick('pick-up');
  slot.releaseAnalyzerJob('pick-time-stems');
  await settings.update({ audio: { beatGridBackgroundPaused: true } });
  await pick('pick-up');
  await settings.update({ audio: { beatGridBackgroundPaused: false } });
  assert.equal(calls.length, start);
  const before = readings();
  let left = 150;
  during = () => { left = 15; };
  await review.prepareQueuedHybrid(['pick-late'], () => left);
  during = undefined;
  assert.equal(calls.length, start + 1);
  assert.deepEqual(readings(), before);
  assert.equal(scan.hybridScanScope(['pick-late']).length, 1);
  during = async () => { await settings.update({ audio: { pickTimeHybrid: false } }); };
  await pick('pick-off');
  during = undefined;
  assert.deepEqual(readings(), before);
  await settings.update({ audio: { pickTimeHybrid: true } });
  const batches = () => sql.prepare('SELECT count(*) FROM bpm_scan').pluck().get();
  const count = batches();
  await pick('pick-held');
  await pick('pick-double');
  await run('preview', ['pick-cache']);
  await pick('pick-cache');
  assert.deepEqual(readings(), before);
  assert.equal(batches(), count);
  const previousUndo = review.bpmScanHistory().find(s => s.canUndo)?.id;
  assert.ok(previousUndo);
  await Promise.all([pick('pick-up', 90), pick('pick-up')]);
  assert.deepEqual(readTrack('pick-up'), increased);
  assert.equal(batches(), Number(count) + 1);
  const entry = review.bpmScanHistory()[0];
  assert.equal(entry.canUndo, true);
  assert.equal(review.bpmScanHistory().find(s => s.id === previousUndo)?.canUndo, true);
  assert.equal(entry.summary.pickTime, true);
  assert.equal(entry.summary.status, 'complete');
  assert.equal(entry.summary.hybrid?.applied, 1);
  assert.equal(review.undoBpmScan(entry.id), 1);
  assert.deepEqual(readings(), before);
  await pick('pick-up');
  assert.deepEqual(readings(), before);
  await settings.update({ audio: { pickTimeHybrid: false } });
});

test('watcher checks transition time and rejects a replaced queue pair during analysis', async () => {
  const { queue } = await import('../src/broadcast/queue.js');
  const at = new Date().toISOString();
  const item = (id: string) => ({ track: { id, duration: 200 }, queuedAt: at, sent: false, startedAt: at });
  for (const id of ['watch-air', 'watch-next', 'watch-other']) { addBasic(id, 105); addGrid(id); }
  const original = { current: queue.current, upcoming: queue.upcoming };
  try {
    await settings.update({ audio: { pickTimeHybrid: true, wholeTrackBeatGrids: true, analyzeQuietOnly: false } });
    queue.current = item('watch-air');
    queue.upcoming = [item('watch-next')];
    const start = calls.length;
    queue.current.startedAt = new Date(Date.now() - 150000).toISOString();
    await queue.maybePrepareQueuedBeatGrid();
    assert.equal(calls.length, start);
    queue.current.startedAt = at;
    during = () => { queue.upcoming = [item('watch-other')]; };
    await queue.maybePrepareQueuedBeatGrid();
    during = undefined;
    assert.equal(calls.length, start + 1);
    assert.deepEqual(readTrack('watch-next'), basicReading);
    await queue.maybePrepareQueuedBeatGrid();
    assert.deepEqual(readTrack('watch-other'), increased);
    assert.equal(review.undoBpmScan(review.bpmScanHistory()[0].id), 1);
    assert.deepEqual(readTrack('watch-other'), basicReading);
  } finally {
    during = undefined;
    Object.assign(queue, original);
    await settings.update({ audio: { pickTimeHybrid: false } });
  }
});

test('an increase short of a double is saved, a near-double or more stays a suggestion', async () => {
  const { hybridDisposition } = await import('../src/music/hybrid-review-reason.js');
  for (const [basic, proposed, expected] of [
    [117.5, 121.99, 'increase'], [80, 120, 'increase'], [90, 120, 'increase'], [89.1, 134.99, 'increase'],
    [90, 170.9, 'increase'], [90, 171, 'nearDouble'],
    // Basic a few percent off, so its double is not exactly 2.
    [87, 174, 'nearDouble'], [83.35, 174, 'nearDouble'], [89.1, 174, 'nearDouble'],
    [80, 168, 'nearDouble'], [80, 168.1, 'largeIncrease'], [60, 175, 'largeIncrease'],
  ] as const) assert.equal(hybridDisposition(basic, proposed, 'observed'), expected, `${basic} to ${proposed}`);
  const cases = { 'one-and-half': [80, 120], 'off-double': [83.35, 174], 'past-double': [60, 175], 'edge-double': [90, 171] } as const;
  const ids = Object.keys(cases);
  for (const [id, [basic, grid]] of Object.entries(cases)) { addBasic(id, basic); addGrid(id, false, grid); }
  const before = readings();
  const job = await guarded(ids);
  assert.equal(job.applied, 1);
  assert.equal(job.hybrid?.nearDouble, 2);
  assert.equal(job.hybrid?.largeIncrease, 1);
  assert.deepEqual(readTrack('one-and-half'), increased);
  assert.equal(review.undoBpmScan(job.batch), 1);
  assert.deepEqual(readings(), before);
});

test('a stored suggestion is judged by the limits of today, not the word it was saved under', async () => {
  const cases = { 'was-large': [80, 120, 'largeIncrease'], 'was-savable': [83.35, 174, 'increase'] } as const;
  const ids = Object.keys(cases);
  for (const [id, [basic, grid]] of Object.entries(cases)) { addBasic(id, basic); addGrid(id, false, grid); }
  await run('preview', ids);
  for (const [id, [, , word]] of Object.entries(cases)) {
    sql.prepare("UPDATE hybrid_observations SET evidence_json=json_set(evidence_json,'$.disposition',?) WHERE track_id=?").run(word, id);
  }
  const listed = Object.fromEntries(scan.listHybridResults(0, 500).hybrid.map(r => [r.id, r.disposition]));
  assert.partialDeepStrictEqual(listed, { 'was-large': 'increase', 'was-savable': 'nearDouble' });
  const job = await guarded(ids);
  assert.equal(job.total, 1);
  assert.equal(job.applied, 1);
  assert.deepEqual(readTrack('was-large'), increased);
  assert.equal(sql.prepare("SELECT bpm FROM tracks WHERE id='was-savable'").pluck().get(), 83.35);
});

test('an increase is still undone after its track moved to a new id, and so is the upgrade under it', async () => {
  const { canonicalId } = await import('../src/music/id-canonical.js');
  const old = 'd'.repeat(32);
  const id = canonicalId(old);
  addBasic(old, 105);
  addGrid(old);
  // The Basic upgrade this increase replaces keeps an undo record of its own.
  sql.prepare('UPDATE bpm_upgrade SET prior=? WHERE track_id=?')
    .run(JSON.stringify({ bpm: 99, review: { track_id: old, stamp: 'old-stamp' } }), old);
  const job = await guarded([old]);
  assert.equal(job.applied, 1);
  db.upsertTrackMeta(id, { title: old, artist: 'Artist', duration: 200 });
  sql.prepare('UPDATE tracks SET file_path=?, file_size=1234 WHERE id=?').run(old + '.mp3', id);
  assert.equal(db.adoptRotatedIds(new Set(sql.prepare('SELECT id FROM tracks WHERE id != ?').pluck().all(old) as string[])).map.get(old), id);
  assert.deepEqual(readTrack(id), increased);
  assert.equal(review.undoBpmScan(job.batch), 1);
  assert.deepEqual(readTrack(id), basicReading);
  const upgrade = readUpgrade(id) as { prior: string; outcome: string; stamp: string };
  assert.equal(upgrade.outcome, 'estimated');
  assert.deepEqual(JSON.parse(upgrade.prior), { bpm: 99, review: { track_id: id, stamp: upgrade.stamp } });
  assert.equal((await guarded([id])).total, 0, 'an undone increase does not come back');
});

test('an analyzer from before Hybrid is said once per scan, not measured track by track', async () => {
  const ids = ['image-1', 'image-2', 'image-3'];
  for (const id of ids) { addBasic(id, 105); addGrid(id); }
  outdated = true;
  const start = calls.length;
  const job = await run('preview', ids);
  assert.equal(job.hybrid?.outdated, 3);
  assert.equal(job.hybrid?.deferred, 0);
  assert.equal(calls.length, start + 1);
  outdated = false;
  assert.equal((await run('preview', ids)).hybrid?.increase, 3);
  addBasic('image-pick', 105);
  addGrid('image-pick');
  outdated = true;
  await settings.update({ audio: { pickTimeHybrid: true } });
  await review.prepareQueuedHybrid(['image-pick'], () => 120);
  addBasic('image-later', 105);
  addGrid('image-later');
  const asked = calls.length;
  await review.prepareQueuedHybrid(['image-later'], () => 120);
  assert.equal(calls.length, asked);
  outdated = false;
  await settings.update({ audio: { pickTimeHybrid: false } });
});

test('a preview that no longer matches is dropped, so the next scan measures it afresh', async () => {
  addBasic('drifted', 105);
  addGrid('drifted');
  await run('preview', ['drifted']);
  sql.exec(`UPDATE hybrid_observations SET evidence_json=json_set(evidence_json,'$.decision.token','other') WHERE track_id='drifted'`);
  assert.equal((await guarded(['drifted'])).hybrid?.deferred, 1);
  assert.deepEqual(readTrack('drifted'), basicReading);
  assert.equal((await guarded(['drifted'])).applied, 1);
});

test('an operator can accept any suggestion as listed, and undo it by itself', async () => {
  const cases = { 'acc-small': [105, 120], 'acc-jump': [80, 120], 'acc-double': [62, 120], 'acc-lower': [150, 120], 'acc-fast': [170, 190] } as const;
  const ids = Object.keys(cases);
  for (const [id, [basic, grid]] of Object.entries(cases)) { addBasic(id, basic); addGrid(id, false, grid); }
  // A Basic reading no scan has recorded.
  sql.exec("DELETE FROM bpm_upgrade WHERE track_id='acc-jump'");
  await run('preview', ids);
  const before = ids.map(readTrack);
  const suggested = (id: string) => scan.listHybridResults(0, 500).hybrid.some(r => r.id === id);
  const savedRow = (id: string) => scan.listSavedHybrid(0, 500).hybrid.find(r => r.id === id);
  const history = review.bpmScanHistory().map(h => [h.id, h.canUndo]);
  for (const [id, [basic, grid]] of Object.entries(cases)) {
    assert.ok(suggested(id));
    assert.equal(review.decideHybrid(id, 'accept', basic, grid), true, id);
    assert.deepEqual(readTrack(id), { ...basicReading, bpm: grid, track_bpm: grid, track_bpm_estimate: 'hybrid' });
    assert.equal(suggested(id), false);
    assert.partialDeepStrictEqual(savedRow(id), { basic, proposed: grid });
    assert.equal(review.decideHybrid(id, 'accept', basic, grid), false, 'accepted once');
  }
  assert.deepEqual(review.bpmScanHistory().map(h => [h.id, h.canUndo]), history, 'Scan History and its undo target are untouched');
  assert.equal(review.decideHybrid('acc-jump', 'undo', 80, 120), true);
  assert.deepEqual(readTrack('acc-jump'), before[1]);
  assert.equal(savedRow('acc-jump'), undefined);
  assert.ok(savedRow('acc-double'), 'only that one was undone');
  // Listed again for the operator, never saved again by a scan.
  assert.ok(suggested('acc-jump'));
  assert.equal(review.decideHybrid('acc-small', 'undo', 105, 120), true);
  assert.equal((await guarded(ids)).applied, 0);
  assert.equal(review.decideHybrid('acc-jump', 'accept', 80, 120), true);
  for (const id of ids.slice(1)) assert.equal(review.decideHybrid(id, 'undo', 1, 1), true);
  assert.deepEqual(ids.map(readTrack), before);
});

test('accept refuses anything but the suggestion the operator was shown', async () => {
  const ids = ['shown', 'held-back', 'edited', 'regrid'];
  for (const id of ids) { addBasic(id, 80); addGrid(id); }
  addBasic('unassessed', 80);
  addGrid('unassessed');
  await run('preview', ids);
  assert.equal(review.decideHybrid('shown', 'accept', 80, 121), false);
  assert.equal(review.decideHybrid('shown', 'accept', 81, 120), false);
  assert.equal(review.decideHybrid('unassessed', 'accept', 80, 120), false);
  assert.equal(review.decideHybrid('shown', 'undo', 80, 120), false);
  sql.exec(`UPDATE tracks SET head_bpm=99 WHERE id='edited';
    UPDATE whole_track_beat_grids SET revision='replaced' WHERE track_id='regrid'`);
  recordHeldRows(['held-back']);
  for (const id of ['held-back', 'edited', 'regrid']) assert.equal(review.decideHybrid(id, 'accept', 80, 120), false, id);
  recordHeldRows([]);
  for (const id of [...ids, 'unassessed']) assert.equal(sql.prepare('SELECT bpm FROM tracks WHERE id=?').pluck().get(id), 80);
});

test('one automatic increase can be undone without the rest of its scan', async () => {
  const ids = ['one-of', 'other-of'];
  for (const id of ids) { addBasic(id, 105); addGrid(id); }
  const job = await guarded(ids);
  assert.equal(job.applied, 2);
  assert.equal(review.decideHybrid('one-of', 'undo', 105, 120), true);
  assert.deepEqual(readTrack('one-of'), basicReading);
  assert.deepEqual(readTrack('other-of'), increased);
  assert.equal(review.undoBpmScan(job.batch), 1);
  assert.deepEqual(readTrack('other-of'), basicReading);
});

test('a drop and kicks added to the stored grid leave a preview current', async () => {
  addBasic('dropped', 105);
  addGrid('dropped');
  await run('preview', ['dropped']);
  sql.exec(`UPDATE whole_track_beat_grids SET grid_json=json_set(grid_json,
    '$.halfBarDrop', json('{"beatMs":64000,"jumpDb":20}'),
    '$.kickBeats', json('{"anchorMs":0,"periodUs":500000,"hits":"1111"}')) WHERE track_id='dropped'`);
  assert.equal((await guarded(['dropped'])).applied, 1);
});
