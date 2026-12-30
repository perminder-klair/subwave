import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { categoryFor, edgeCorrection, trustLevel } from '../src/music/bpm-trust.js';

const dir = createTempDir(join(tmpdir(), 'subwave-bpm-review-'));
process.env.STATE_DIR = dir;
process.env.NAVIDROME_URL = 'http://music.test';
process.env.NAVIDROME_USER = 'test';
process.env.NAVIDROME_PASS = 'test';
let measured = 120;
let measuredHead = 118;
let measuredTail = 124;
let pulseFailure = false;
let pulseSwitch = false;
let pulseRequests = 0;
let lastPulseStored: number | null | undefined;
let comparisonOverride: object | undefined;
let lastLegacyFallback: boolean | undefined;
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/health') { res.end(JSON.stringify({ ok: true, engines: ['analyze'] })); return; }
  let body = '';
  for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body);
  if (payload.score_librosa_pulse) {
    pulseRequests++;
    lastPulseStored = payload.pulse_context.stored;
    if (pulseFailure) { res.statusCode = 500; res.end('{}'); return; }
    res.end(JSON.stringify({ ok: true, pulse_score: {
      version: 'librosa-pulse-v1', bpm: pulseSwitch ? 180 : payload.pulse_context.base,
      margin: pulseSwitch ? .8 : 0, switched: pulseSwitch,
    } }));
    return;
  }
  assert.equal(payload.compare_librosa_tempos, true);
  lastLegacyFallback = payload.include_legacy_fallback;
  res.end(JSON.stringify({ ok: true, librosa_tempos: {
    ...(payload.include_pulse_evidence && { pulse_evidence: 'test-evidence' }),
    source_sha256: 'a'.repeat(64), track: { bpm: measured, support: .95 },
    head: { raw: 117.5, candidate: measuredHead }, tail: { raw: 123, candidate: measuredTail },
    ...comparisonOverride,
  } }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const addr = server.address();
assert.ok(addr && typeof addr !== 'string');
process.env.ANALYZE_URL = `http://127.0.0.1:${addr.port}`;

const db = await import('../src/music/library-db.js');
const library = await import('../src/music/library.js');
const review = await import('../src/music/bpm-review.js');
const analyzer = await import('../src/music/analyzer.js');
await db.open({ embeddingDim: 8, adoptStoredDim: true });
const sql = db.requireDb();
for (const id of ['a', 'b', 'c']) {
  db.upsertTrackMeta(id, { title: id, artist: 'Artist', duration: 200 });
  sql.prepare("UPDATE tracks SET bpm=117.5, musical_key='8A', intro_ms=1234 WHERE id=?").run(id);
}

after(async () => {
  analyzer.shutdown();
  db.close();
  server.close();
  await removeTempDir(dir);
});

async function waitForJob() {
  for (let i = 0; i < 500 && review.bpmReviewBusy(); i++) await delay(10);
  assert.equal(review.bpmReviewBusy(), false);
  assert.equal(review.bpmReviewJob()?.status, 'complete', JSON.stringify(review.bpmReviewJob()));
}

test('individual tempo choices are validated and undo restores all readings', async () => {
  db.upsertTrackMeta('adjust', { title: 'Adjust', artist: 'Artist', duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5, track_bpm=117.5, head_bpm=118, tail_bpm=62 WHERE id=?').run('adjust');
  assert.equal(review.hasEligibleBpmPreview(0, ['adjust']), false);
  assert.equal(review.startBpmReview('preview', 0, ['adjust'], () => false), true);
  await waitForJob();
  assert.equal(review.hasEligibleBpmPreview(0, ['adjust']), true);
  assert.equal(review.hasEligibleBpmPreview(0, ['a']), false);
  const row = review.listBpmReviews(0, 50).rows.find(r => r.id === 'adjust') as { token: string };
  assert.ok(row);
  const custom = { track: 86.25, head: 'stored', tail: 'stored' } as const;
  for (const track of [NaN, 29.99, 300.01]) {
    assert.equal(review.decideBpm('adjust', true, 117.5, 120, true, row.token, { ...custom, track }, true), false);
  }
  assert.equal(review.decideBpm('adjust', true, 117.5, 120, true, 'stale', custom, true), false);
  assert.equal(review.decideBpm('adjust', true, 117.5, 120, true, row.token, custom), false);
  assert.equal(review.decideBpm('adjust', true, 117.5, 120, true, row.token, custom, true), true);
  assert.deepEqual(sql.prepare("SELECT bpm, track_bpm, head_bpm, tail_bpm FROM tracks WHERE id='adjust'").get(),
    { bpm: 86.25, track_bpm: 86.25, head_bpm: 118, tail_bpm: 62 });
  assert.equal(review.undoBpmDecision('adjust', 86.25, row.token), true);
  assert.equal(review.startBpmReview('preview', 0, ['adjust'], () => false), true);
  await waitForJob();
  row.token = (review.listBpmReviews(0, 50).rows.find(r => r.id === 'adjust') as { token: string }).token;
  assert.equal(review.decideBpm('adjust', true, 117.5, 120, true, row.token,
    { track: 'proposed', head: 'double', tail: 'half' }, true), true);
  assert.equal(review.bpmTrustStats()['head:unchanged']?.doubles, 1);
  assert.equal(review.bpmTrustStats()['tail:double']?.halves, 1);
  assert.equal(review.hasEligibleBpmPreview(0, ['adjust']), false);
  assert.deepEqual(sql.prepare('SELECT bpm, track_bpm, head_bpm, tail_bpm FROM tracks WHERE id=?').get('adjust'),
    { bpm: 120, track_bpm: 120, head_bpm: 236, tail_bpm: 62 });
  assert.equal(review.undoBpmDecision('adjust', 120, row.token), true);
  assert.deepEqual(sql.prepare('SELECT bpm, track_bpm, head_bpm, tail_bpm FROM tracks WHERE id=?').get('adjust'),
    { bpm: 117.5, track_bpm: 117.5, head_bpm: 118, tail_bpm: 62 });
  sql.prepare('DELETE FROM tracks WHERE id=?').run('adjust');
});

test('preview, decisions and bulk apply touch only BPM and preserve decisions on reanalysis', async () => {
  assert.equal(review.startBpmReview('preview', 0, ['a', 'b', 'c'], () => false), true);
  await waitForJob();
  assert.equal(review.listBpmReviews(0, 50).total, 3);
  assert.equal((sql.prepare("SELECT bpm FROM tracks WHERE id='a'").get() as { bpm: number }).bpm, 117.5);
  assert.equal(review.listBpmReviews(0, 50, false, 'review').total, 0);
  const eligible = review.listBpmReviews(0, 50, false, 'eligible').rows as {id: string; token: string}[];
  const token = (id: string) => eligible.find(row => row.id === id)!.token;
  assert.equal(review.decideBpm('a', true, 117.5, 120, true, token('a')), true);
  assert.equal(review.decideBpm('b', false, 117.5, 120, true, token('b')), true);
  assert.equal(review.decideBpm('a', true, 117.5, 120), false);
  assert.equal(review.startBpmReview('apply', 0, null, () => false, undefined, review.bpmApprovalBatch(0, null).token), true);
  await waitForJob();
  assert.equal(review.bpmReviewJob()?.applied, 1);
  assert.deepEqual(review.bpmTrustStats(), {}, 'bulk applies do not build trust');
  const rows = sql.prepare('SELECT id, bpm, musical_key, intro_ms FROM tracks ORDER BY id').all();
  assert.deepEqual(rows, [
    { id: 'a', bpm: 120, musical_key: '8A', intro_ms: 1234 },
    { id: 'b', bpm: 117.5, musical_key: '8A', intro_ms: 1234 },
    { id: 'c', bpm: 120, musical_key: '8A', intro_ms: 1234 },
  ]);
  assert.equal(db.getTrack('c')?.headBpm, 118);
  assert.equal(db.getTrack('c')?.tailBpm, 124);
  assert.equal(db.getTrack('c')?.outro, null);
  assert.equal(db.getTrack('b')?.headBpm, null);
  db.clearAnalysis({ keepVocal: true });
  const head = { bpm: 119, musicalKey: '9A', introMs: 0, confidence: 1, sections: null,
    pace: null, beats: null, bars: null, keyRanges: null, leadSilenceMs: null };
  for (const id of ['a', 'b']) db.writeFacetResults(id, { head, source: 'full' });
  assert.deepEqual(sql.prepare("SELECT bpm FROM tracks WHERE id IN ('a','b') ORDER BY id").pluck().all(), [120, 117.5]);
  assert.equal(review.undoBpmDecision('a', 120, token('a')), false);
  assert.equal(review.undoBpmDecision('a', 120, token('a'), true), true);
  assert.equal(db.getTrack('a')?.headBpm, 119);
  db.clearTrackAudio('a', 999);
  assert.equal(sql.prepare("SELECT 1 FROM bpm_review WHERE track_id='a'").get(), undefined);
});

test('edge-only apply and undo retain a real outro and reject a stale token', async () => {
  db.upsertTrackMeta('edge', { title: 'Edge', duration: 200 });
  const outro = JSON.stringify({ bpm: 126, startMs: 180000, ending: 'fade', beats: [1, 2] });
  sql.prepare("UPDATE tracks SET bpm=120, track_bpm=120, head_bpm=115, outro_json=? WHERE id='edge'").run(outro);
  async function preview() {
    review.startBpmReview('preview', 0, ['edge'], () => false);
    await waitForJob();
    return (review.listBpmReviews(0, 50, false, 'eligible').rows as {id:string; token:string}[]).find(r => r.id === 'edge')!.token;
  }
  const stale = await preview();
  const token = await preview();
  assert.equal(review.decideBpm('edge', true, 120, 120, true, stale), false);
  assert.equal(db.getTrack('edge')?.outro?.bpm, 126);
  review.startBpmReview('apply', 0, ['edge'], () => false, undefined, review.bpmApprovalBatch(0, ['edge']).token);
  await waitForJob();
  assert.equal(review.bpmReviewJob()?.applied, 1);
  assert.equal(db.getTrack('edge')?.outro?.bpm, 124);
  assert.equal(db.getTrack('edge')?.headBpm, 118);
  assert.equal(review.undoBpmDecision('edge', 120, stale), false);
  assert.equal(review.undoBpmDecision('edge', 120, token), true);
  assert.equal(db.getTrack('edge')?.headBpm, 115);
  assert.equal(db.getTrack('edge')?.outro?.bpm, 126);
  assert.equal(sql.prepare("SELECT outro_json FROM tracks WHERE id='edge'").pluck().get(), outro);
});

test('Basic recovers low catalogue BPMs with matching preview, apply, upgrade and undo', async () => {
  const id = 'conflicting-edges';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=17.6 WHERE id=?').run(id);
  comparisonOverride = { legacy_head: 118, track: { bpm: null, support: 0 },
    head: { candidate: 120 }, tail: { candidate: 60 } };
  const read = () => sql.prepare('SELECT bpm,track_bpm,head_bpm,tail_bpm,track_bpm_estimate FROM tracks WHERE id=?').get(id);
  const expected = { bpm: 118, track_bpm: 118, head_bpm: 120, tail_bpm: 60, track_bpm_estimate: 'legacy-head' };
  try {
    const original = read();
    assert.ok(review.startBpmReview('preview', 0, [id], () => false));
    await waitForJob();
    assert.deepEqual(read(), original);
    const batch = review.bpmApprovalBatch(0, [id]);
    assert.equal(batch.count, 1);
    const token = batch.entries[0].token;
    assert.ok(review.decideBpm(id, true, 17.6, 118, true, token));
    assert.deepEqual(read(), expected);
    assert.ok(review.undoBpmDecision(id, 118, token));
    assert.deepEqual(read(), original);
    assert.ok(review.startBpmReview('upgrade', 0, [id], () => false));
    await waitForJob();
    assert.deepEqual(read(), expected);
    assert.equal(review.undoBpmScan(review.bpmReviewJob()!.batch), 1);
    assert.deepEqual(read(), original);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('listening trust requires sufficient evidence for each correction type', () => {
  assert.equal(categoryFor('tail', 120, 240), 'tail:double');
  assert.equal(categoryFor('tail', 120, 60), 'tail:half');
  assert.equal(categoryFor('head', 120, 122), 'head:small');
  assert.equal(trustLevel(59, 0).trusted, false);
  assert.equal(trustLevel(60, 0).trusted, true);
  assert.equal(trustLevel(60, 1).trusted, false);
  assert.equal(trustLevel(150, 1).trusted, true);
});



test('only a measured Track and matching opposite edge can correct an octave', () => {
  for (const edge of ['head', 'tail'] as const) {
    for (const [original, bpm] of [[172.5, 86.3], [43.1, 86.2]]) {
      assert.deepEqual(edgeCorrection({ head: 86.3, track: 86.4, tail: 86.3, [edge]: original }),
        { edge, original, bpm });
    }
  }
  for (const [head, track, tail] of [
    [null, 86, 172], [86, null, 172], [86, 172, null], [172, 86, 172],
    [86, 86, 125], [86, 86, 86], [180, 180, 180], [104, 100, 192],
    [0, 86, 172], [86, 86, NaN],
  ]) assert.equal(edgeCorrection({ head, track, tail }), null);
});



test('normal analysis aligns both edges only with fresh three-point measurements', () => {
  const id = 'normal-edges';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  const outro = { bpm: 172.5, startMs: 180000, ending: 'fade' as const, lufs: null, beats: null, bars: null };
  db.upsertTrackAnalysis(id, { bpm: 86.3, trackBpm: 86.4, outro, tailVersion: 2 });
  assert.equal(db.getTrack(id)?.outro?.bpm, 86.3);
  assert.equal(db.getTrack(id)?.bpm, 86.4);
  assert.equal(sql.prepare("SELECT json_extract(outro_json, '$.bpm') FROM tracks WHERE id=?").pluck().get(id), 172.5);
  db.upsertTrackAnalysis(id, { bpm: 43.1, trackBpm: 86.4, outro: { ...outro, bpm: 86.3 } });
  assert.equal(db.getTrack(id)?.headBpm, 43.1, 'unplaced tail lost to the stored placed answer');
  const head = { bpm: 43.1, trackBpm: 86.4, musicalKey: null, introMs: null, confidence: null,
    sections: null, pace: null, beats: null, bars: null, keyRanges: null, leadSilenceMs: null };
  db.writeFacetResults(id, { head, source: 'full', tail: {
    outro: { ...outro, bpm: 86.3 }, tailSilenceMs: null, tailStartMs: null, version: 2,
  } });
  assert.equal(db.getTrack(id)?.headBpm, 86.2);
  db.writeFacetResults(id, { head, source: 'full' });
  assert.equal(db.getTrack(id)?.headBpm, 43.1, 'a stored tail cannot corroborate a fresh head');
});



test('a slower edge is never doubled above 185', () => {
  assert.equal(edgeCorrection({ track: 195, tail: 195, head: 97.5 }), null);
  assert.equal(edgeCorrection({ head: 92.5, track: 185, tail: 185 })?.bpm, 185);
});

test('acoustic refinement changes eligible proposals and apply uses the refined tempo', async () => {
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [120, 118, 124];
  pulseSwitch = true;
  db.upsertTrackMeta('pulse-test', { title: 'Pulse', duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5 WHERE id=?').run('pulse-test');
  try {
    const count = pulseRequests;
    review.startBpmReview('preview', 0, ['pulse-test'], () => false);
    await waitForJob();
    const row = review.listBpmReviews(0, 100).rows.find(r => r.id === 'pulse-test') as {
      proposed: number; previousTrack: number; refinementVersion: string; reason: string | null;
    };
    assert.equal(pulseRequests, count + 1);
    assert.equal(row.proposed, 180);
    assert.equal(row.previousTrack, null);
    assert.equal(row.refinementVersion, null);
    assert.equal(row.reason, null);
    assert.equal(review.bpmReviewJob()?.pulseRefined, 1);
    review.startBpmReview('apply', 0, ['pulse-test'], () => false, undefined, review.bpmApprovalBatch(0, ['pulse-test']).token);
    await waitForJob();
    assert.equal((sql.prepare('SELECT bpm FROM tracks WHERE id=?').get('pulse-test') as { bpm: number }).bpm, 180);
    assert.equal(pulseRequests, count + 1);
  } finally {
    [measured, measuredHead, measuredTail] = tempos;
    pulseSwitch = false;
    sql.prepare('DELETE FROM tracks WHERE id=?').run('pulse-test');
  }
});

test('pulse scoring failure leaves previews and upgrades retryable', async () => {
  const id = 'pulse-failure';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5 WHERE id=?').run(id);
  pulseFailure = true;
  try {
    for (const mode of ['preview', 'upgrade'] as const) {
      assert.ok(review.startBpmReview(mode, 0, [id], () => false));
      await waitForJob();
      assert.equal(review.bpmReviewJob()?.failed, 1);
      assert.equal(review.bpmApprovalBatch(0, [id]).count, 0);
      assert.equal(db.getTrack(id)?.bpm, 117.5);
    }
  } finally {
    pulseFailure = false;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('a run holds between tracks while mustWait says the analyzer is busy, and refuses a start only on maintenance', async () => {
  db.upsertTrackMeta('wait', { title: 'Wait', artist: 'Artist', duration: 200 });
  sql.prepare("UPDATE tracks SET bpm=117.5, musical_key='8A' WHERE id=?").run('wait');
  assert.equal(review.startBpmReview('preview', 0, ['wait'], () => true, () => false), false, 'maintenance refuses a start');
  let analyzerBusy = true;
  assert.equal(review.startBpmReview('preview', 0, ['wait'], () => false, () => analyzerBusy), true, 'a busy analyzer does not');
  for (let i = 0; i < 100 && !review.bpmReviewJob()?.waiting; i++) await delay(10);
  assert.equal(review.bpmReviewJob()?.waiting, true);
  assert.equal(review.bpmReviewJob()?.processed, 0);
  analyzerBusy = false;
  await waitForJob();
  assert.equal(review.bpmReviewJob()?.processed, 1);
  sql.prepare('DELETE FROM bpm_review WHERE track_id=?').run('wait');
  sql.prepare('DELETE FROM tracks WHERE id=?').run('wait');
});

test('upgrade advances through a limited scope, saves no votes and undoes only matching rows', async () => {
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [120, 118, 124];
  const ids = ['auto-one', 'auto-two', 'auto-three'];
  for (const id of ids) {
    db.upsertTrackMeta(id, { title: id, duration: 200 });
    sql.prepare("UPDATE tracks SET bpm=117.5, musical_key='8A', intro_ms=234 WHERE id=?").run(id);
  }
  const run = async (limit: number) => {
    assert.equal(review.startBpmReview('upgrade', limit, ids, () => false), true);
    await waitForJob();
    return review.bpmReviewJob()!;
  };
  try {
    const trust = review.bpmTrustStats();
    const first = await run(1);
    assert.equal(first.applied, 1);
    assert.equal(db.getTrack(ids[0])?.bpm, 120);
    assert.equal(db.getTrack(ids[0])?.headBpm, 118);
    assert.equal(db.getTrack(ids[0])?.tailBpm, 124);
    assert.equal(db.getTrack(ids[1])?.bpm, 117.5);
    const second = await run(2);
    assert.equal(second.applied, 2);
    assert.equal(review.undoBpmScan(first.batch), null);
    assert.deepEqual(review.bpmTrustStats(), trust);
    assert.equal(sql.prepare("SELECT count(*) FROM bpm_review WHERE track_id LIKE 'auto-%'").pluck().get(), 0);
    sql.prepare('UPDATE tracks SET head_bpm=121 WHERE id=?').run(ids[1]);
    assert.equal(review.undoBpmScan(second.batch), 1);
    assert.equal(review.undoBpmScan(second.batch), null);
    assert.equal(db.getTrack(ids[1])?.headBpm, 121);
    assert.equal(db.getTrack(ids[2])?.bpm, 117.5);
    assert.equal(db.getTrack(ids[2])?.headBpm, null);
    assert.equal((await run(0)).total, 2);
    assert.equal((await run(0)).total, 0);
    assert.equal(review.startBpmReview('remeasure', 0, ids, () => false), true);
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.unchanged, 3);
  } finally {
    [measured, measuredHead, measuredTail] = tempos;
    for (const id of ids) sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});



test('new Library tracks assess independent windows without a qualified Track', async () => {
  const measure = review.libraryBpmPass();
  const outcome = sql.prepare('SELECT outcome FROM bpm_upgrade WHERE track_id=?').pluck();
  const cases = [
    ['agree', 107.2, 107, undefined, 'estimated'],
    ['conflict', 107.2, 150, undefined, 'deferred'],
    ['weak', null, null, undefined, 'estimated'],
    ['silent', null, null, undefined, 'unavailable'],
    ['head-only', 107.2, null, undefined, 'estimated'],
    ['long', null, null, 'recording-too-long', 'estimated'],
    ['retry', null, null, 'source-not-complete', undefined],
  ] as const;
  try {
    for (const [id, head, tail, reason, expected] of cases) {
      db.upsertTrackMeta(id, { title: id, duration: 200 });
      comparisonOverride = { reason, track: { bpm: null, support: .4 },
        head: { candidate: head }, tail: { candidate: tail } };
      const work = measure(id, () => db.upsertTrackAnalysis(id, { bpm: id === 'silent' || id === 'head-only' ? null : 107.2 }));
      await work;
      assert.equal(outcome.get(id), expected, id);
      if (reason !== 'source-not-complete') {
        const row = sql.prepare('SELECT bpm, track_bpm, track_bpm_estimate FROM tracks WHERE id=?').get(id) as
          { bpm: number; track_bpm: number; track_bpm_estimate: string };
        assert.equal(row.bpm, id === 'silent' ? null : 107.2, id);
        assert.equal(row.track_bpm, row.bpm, id);
        assert.equal(row.track_bpm_estimate, id === 'silent' ? null : head != null ? 'head' : 'analysis', id);
      }
      if (id === 'head-only') {
        assert.equal(db.getTrack(id)?.bpm, 107.2);
        assert.equal(db.getTrack(id)?.headBpm, 107.2);
        assert.equal(sql.prepare('SELECT 1 FROM bpm_review WHERE track_id=?').get(id), undefined);
      }
      if (id === 'agree') assert.equal(db.getTrack(id)?.tailBpm, 107);
    }
  } finally {
    comparisonOverride = undefined;
    for (const [id] of cases) {
      sql.prepare('DELETE FROM bpm_upgrade WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
    }
  }
});

test('fresh Library tagging scores without a prior BPM', async () => {
  const id = 'fresh-no-prior';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  try {
    lastPulseStored = undefined;
    await review.libraryBpmPass()(id, () => db.upsertTrackAnalysis(id, { bpm: 117.5 }));
    assert.equal(lastPulseStored, null);
    assert.equal(db.getTrack(id)?.bpm, measured);
    assert.equal(db.getTrack(id)?.headBpm, measuredHead);
    assert.equal(db.getTrack(id)?.tailBpm, measuredTail);
  } finally {
    sql.prepare('DELETE FROM bpm_upgrade WHERE track_id=?').run(id);
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('Library analysis uses the same fresh assessment and preserves individually chosen tempos', async () => {
  const id = 'library-auto';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5 WHERE id=?').run(id);
  try {
    const measure = review.libraryBpmPass();
    lastPulseStored = undefined;
    await measure(id, () => db.upsertTrackAnalysis(id, { bpm: 93, trackBpm: 95 }));
    assert.equal(lastPulseStored, null);
    assert.equal(db.getTrack(id)?.bpm, 120);
    assert.equal(db.getTrack(id)?.tailBpm, 124);
    review.startBpmReview('upgrade', 0, [id], () => false);
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.total, 0);
    comparisonOverride = { track: { bpm: 121, support: .95 }, head: { candidate: 121 }, tail: { candidate: 121 } };
    assert.ok(review.startBpmReview('preview', 0, [id], () => false));
    await waitForJob();
    const row = (review.listBpmReviews(0, 100, false, 'eligible').rows as {id: string; token: string}[]).find(r => r.id === id)!;
    assert.ok(row);
    assert.ok(review.decideBpm(id, true, 120, 121, true, row.token, undefined, true));
    const count = pulseRequests;
    await measure(id, () => db.upsertTrackAnalysis(id, { bpm: 93, trackBpm: 95 }));
    assert.equal(db.getTrack(id)?.bpm, 121);
    assert.equal(pulseRequests, count);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('failed scoring leaves an upgrade retryable and a no-op scan preserves batch undo', async () => {
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [120, 118, 124];
  const id = 'retry-upgrade';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5 WHERE id=?').run(id);
  const run = async () => {
    assert.ok(review.startBpmReview('upgrade', 0, [id], () => false));
    await waitForJob();
    return review.bpmReviewJob()!;
  };
  try {
    pulseFailure = true;
    assert.equal((await run()).failed, 1);
    assert.equal(db.getTrack(id)?.bpm, 117.5);
    pulseFailure = false;
    const retry = await run();
    assert.equal(retry.applied, 1);
    assert.equal((await run()).total, 0);
    assert.equal(review.bpmScanHistory()[0].id, retry.batch);
    assert.equal(review.undoBpmScan(retry.batch), 1);
  } finally {
    pulseFailure = false;
    [measured, measuredHead, measuredTail] = tempos;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('a library re-scan keeps the BPM baseline and timing until replacement is assessed', () => {
  const id = 'rescan-preserves-bpm';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5, track_bpm=118, head_bpm=119, tail_bpm=120, outro_json=? WHERE id=?')
    .run(JSON.stringify({ bpm: 120, startMs: 180000 }), id);
  try {
    db.clearAnalysis({ preserveBpm: true });
    const row = sql.prepare('SELECT bpm, track_bpm, head_bpm, tail_bpm, outro_json FROM tracks WHERE id=?').get(id);
    assert.deepEqual(row, { bpm: 117.5, track_bpm: 118, head_bpm: 119, tail_bpm: 120,
      outro_json: JSON.stringify({ bpm: 120, startMs: 180000 }) });
  } finally {
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('apparent matches are scored before being classified unchanged', async () => {
  const id = 'score-match';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=120, track_bpm=120, head_bpm=118, tail_bpm=124 WHERE id=?').run(id);
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [120, 118, 124];
  pulseSwitch = true;
  try {
    const count = pulseRequests;
    assert.ok(review.startBpmReview('preview', 0, [id], () => false));
    await waitForJob();
    assert.equal(pulseRequests, count + 1);
    assert.equal(review.bpmReviewJob()?.pulseRefined, 1);
    const row = sql.prepare('SELECT proposed_bpm FROM bpm_review WHERE track_id=?').get(id) as { proposed_bpm: number };
    assert.equal(row.proposed_bpm, 180);
  } finally {
    [measured, measuredHead, measuredTail] = tempos;
    pulseSwitch = false;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('failed or partial remeasurement preserves a pending review and invalidates old batch confirmations on refresh', async () => {
  const id = 'preserve-pending';
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [120, 118, 124];
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5 WHERE id=?').run(id);
  const read = () => sql.prepare('SELECT preview_json FROM bpm_review WHERE track_id=?').pluck().get(id);
  try {
    assert.ok(review.startBpmReview('preview', 0, [id], () => false));
    await waitForJob();
    const original = read();
    assert.ok(original);
    const batch = review.bpmApprovalBatch(0, [id]);
    assert.equal(batch.count, 1);
    pulseFailure = true;
    assert.ok(review.startBpmReview('preview', 0, [id], () => false));
    await waitForJob();
    assert.equal(read(), original);
    pulseFailure = false;
    comparisonOverride = { legacy_head: 115, track: { bpm: null, support: 0 } };
    for (const mode of ['preview', 'upgrade'] as const) {
      assert.ok(review.startBpmReview(mode, 0, [id], () => false));
      await waitForJob();
      assert.equal(read(), original);
      assert.equal(db.getTrack(id)?.bpm, 117.5);
    }
    comparisonOverride = { tail: null, stale_tail_window: true };
    assert.ok(review.startBpmReview('preview', 0, [id], () => false));
    await waitForJob();
    assert.equal(read(), original);
    comparisonOverride = undefined;
    assert.ok(review.startBpmReview('preview', 0, [id], () => false));
    await waitForJob();
    assert.equal(review.startBpmReview('apply', 0, [id], () => false, undefined, batch.token), false);
    assert.equal(review.startBpmReview('apply', 0, null, () => false, undefined, review.bpmApprovalBatch(0, [id]).token), false);
  } finally {
    [measured, measuredHead, measuredTail] = tempos;
    pulseFailure = false;
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('unscored previews cannot be bulk or individually approved', async () => {
  const id = 'unscored-preview';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5 WHERE id=?').run(id);
  pulseFailure = true;
  try {
    assert.ok(review.startBpmReview('preview', 0, [id], () => false));
    await waitForJob();
    assert.equal(review.bpmApprovalBatch(0, [id]).count, 0);
    assert.equal(sql.prepare('SELECT 1 FROM bpm_review WHERE track_id=?').get(id), undefined);
  } finally {
    pulseFailure = false;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('fresh tagging and upgrades produce the same readings regardless of the old BPM', async () => {
  const ids = ['fresh-parity', 'old-slow', 'old-fast'];
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [120, 118, 151];
  for (const id of ids) db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=? WHERE id=?').run(65, ids[1]);
  sql.prepare('UPDATE tracks SET bpm=? WHERE id=?').run(190, ids[2]);
  try {
    const tag = review.libraryBpmPass();
    await tag(ids[0], () => db.upsertTrackAnalysis(ids[0], { bpm: 99 }));
    assert.equal(lastPulseStored, null);
    assert.ok(review.startBpmReview('upgrade', 0, ids.slice(1), () => false));
    await waitForJob();
    assert.equal(lastPulseStored, null);
    assert.equal(review.bpmReviewJob()?.manual, 0);
    const read = sql.prepare('SELECT bpm, track_bpm, head_bpm, tail_bpm FROM tracks WHERE id=?');
    const expected = { bpm: 120, track_bpm: 120, head_bpm: 118, tail_bpm: 151 };
    for (const id of ids) assert.deepEqual(read.get(id), expected);
    assert.equal(review.undoBpmScan(review.bpmReviewJob()!.batch), 2);
    assert.equal(db.getTrack(ids[1])?.bpm, 65);
    assert.equal(db.getTrack(ids[2])?.bpm, 190);
    assert.deepEqual(read.get(ids[0]), expected);
  } finally {
    [measured, measuredHead, measuredTail] = tempos;
    for (const id of ids) sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('corroborated edge correction is shared by tagging and upgrades and can be undone', async () => {
  const ids = ['edge-new', 'edge-old'];
  for (const id of ids) db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=90, track_bpm=90, head_bpm=90, tail_bpm=90 WHERE id=?').run(ids[1]);
  comparisonOverride = { track: { bpm: 120, support: .95 }, head: { candidate: 119 }, tail: { candidate: 60 } };
  try {
    await review.libraryBpmPass()(ids[0], () => db.upsertTrackAnalysis(ids[0], { bpm: 99 }));
    assert.ok(review.startBpmReview('upgrade', 0, [ids[1]], () => false));
    await waitForJob();
    const read = sql.prepare('SELECT bpm, track_bpm, head_bpm, tail_bpm FROM tracks WHERE id=?');
    for (const id of ids) assert.deepEqual(read.get(id), { bpm: 120, track_bpm: 120, head_bpm: 119, tail_bpm: 120 });
    assert.equal(review.undoBpmScan(review.bpmReviewJob()!.batch), 1);
    assert.deepEqual(read.get(ids[1]), { bpm: 90, track_bpm: 90, head_bpm: 90, tail_bpm: 90 });
  } finally {
    comparisonOverride = undefined;
    for (const id of ids) sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('batch undo restores the previous pending review as well as the old readings', async () => {
  const id = 'undo-pending';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=90, track_bpm=90, head_bpm=90, tail_bpm=90 WHERE id=?').run(id);
  const read = () => sql.prepare('SELECT preview_json FROM bpm_review WHERE track_id=?').pluck().get(id);
  try {
    comparisonOverride = { track: { bpm: 119, support: .95 }, head: { candidate: 118 }, tail: { candidate: 120 } };
    assert.ok(review.startBpmReview('preview', 0, [id], () => false));
    await waitForJob();
    const original = read();
    assert.ok(original);
    comparisonOverride = { track: { bpm: 120, support: .95 }, head: { candidate: 118 }, tail: { candidate: 124 } };
    assert.ok(review.startBpmReview('remeasure', 0, [id], () => false));
    await waitForJob();
    assert.equal(db.getTrack(id)?.bpm, 120);
    assert.equal(read(), undefined);
    assert.equal(review.undoBpmScan(review.bpmReviewJob()!.batch), 1);
    assert.equal(db.getTrack(id)?.bpm, 90);
    assert.equal(db.getTrack(id)?.headBpm, 90);
    assert.equal(db.getTrack(id)?.tailBpm, 90);
    assert.equal(read(), original);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('library upgrades are undoable and a no-op remeasurement keeps the original undo', async () => {
  const id = 'library-undo';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=90, track_bpm=90, head_bpm=90, tail_bpm=90 WHERE id=?').run(id);
  try {
    const measure = review.libraryBpmPass();
    await measure(id, () => {});
    const batch = review.bpmScanHistory()[0].id;
    assert.notEqual(db.getTrack(id)?.bpm, 90);
    assert.ok(review.startBpmReview('remeasure', 0, [id], () => false));
    await waitForJob();
    assert.equal(review.undoBpmScan(batch), 1);
    assert.equal(db.getTrack(id)?.bpm, 90);
    assert.equal(db.getTrack(id)?.headBpm, 90);
    assert.equal(db.getTrack(id)?.tailBpm, 90);
  } finally {
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('Tail-only measurements stay unavailable and preserve the existing catalogue', async () => {
  const id = 'tail-only-unavailable';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=90, track_bpm=90, head_bpm=90, tail_bpm=90 WHERE id=?').run(id);
  comparisonOverride = { track: { bpm: null, support: 0 }, head: { candidate: null }, tail: { candidate: 120 } };
  try {
    assert.ok(review.startBpmReview('upgrade', 0, [id], () => false));
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.rejected, 1);
    assert.equal(review.bpmReviewJob()?.rejectionReasons['tail-only'], 1);
    assert.equal(review.bpmReviewJob()?.manual, 0);
    assert.deepEqual(sql.prepare('SELECT bpm, track_bpm, head_bpm, tail_bpm FROM tracks WHERE id=?').get(id),
      { bpm: 90, track_bpm: 90, head_bpm: 90, tail_bpm: 90 });
    assert.equal(sql.prepare('SELECT outcome FROM bpm_upgrade WHERE track_id=?').pluck().get(id), 'unavailable');
    comparisonOverride = undefined;
    assert.ok(review.startBpmReview('remeasure', 0, [id], () => false));
    await waitForJob();
    assert.equal(db.getTrack(id)?.bpm, measured);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('qualified Track upgrades without either edge and remains undoable', async () => {
  const ids = ['track-no-head', 'track-no-tail', 'track-no-edges'];
  const edges = [[null, 121], [119, null], [null, null]] as const;
  try {
    for (const id of ids) {
      db.upsertTrackMeta(id, { title: id, duration: 200 });
      sql.prepare('UPDATE tracks SET bpm=90, track_bpm=90, head_bpm=90, tail_bpm=90 WHERE id=?').run(id);
    }
    for (const [index, id] of ids.entries()) {
      const [head, tail] = edges[index];
      comparisonOverride = { track: { bpm: 120, support: .95 }, head: { candidate: head }, tail: { candidate: tail } };
      assert.ok(review.startBpmReview('upgrade', 0, [id], () => false));
      await waitForJob();
      assert.equal(review.bpmReviewJob()?.manual, 0);
      assert.deepEqual(sql.prepare('SELECT bpm, track_bpm, head_bpm, tail_bpm FROM tracks WHERE id=?').get(id),
        { bpm: 120, track_bpm: 120, head_bpm: head ?? 90, tail_bpm: tail ?? 90 });
      assert.equal(review.undoBpmScan(review.bpmReviewJob()!.batch), 1);
      assert.equal(db.getTrack(id)?.bpm, 90);
    }
  } finally {
    comparisonOverride = undefined;
    for (const id of ids) sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('Head-only upgrades retain the catalogue without requesting review', async () => {
  const id = 'head-only-upgrade';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=90, track_bpm=90, head_bpm=90, tail_bpm=90 WHERE id=?').run(id);
  comparisonOverride = { track: { bpm: null, support: 0 }, head: { candidate: 120 }, tail: { candidate: null } };
  try {
    assert.ok(review.startBpmReview('upgrade', 0, [id], () => false));
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.rejected, 1);
    assert.equal(review.bpmReviewJob()?.rejectionReasons['head-only'], 1);
    assert.equal(review.bpmReviewJob()?.manual, 0);
    assert.deepEqual(sql.prepare('SELECT bpm, track_bpm, head_bpm, tail_bpm FROM tracks WHERE id=?').get(id),
      { bpm: 90, track_bpm: 90, head_bpm: 90, tail_bpm: 90 });
    assert.equal(sql.prepare('SELECT 1 FROM bpm_review WHERE track_id=?').get(id), undefined);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('fresh Tail-only tagging saves a labelled Track estimate without review', async () => {
  const id = 'fresh-tail-only';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  comparisonOverride = { track: { bpm: null, support: 0 }, head: { candidate: null }, tail: { candidate: 120 } };
  try {
    await review.libraryBpmPass()(id, () => db.upsertTrackAnalysis(id, { bpm: 99, trackBpm: 99 }));
    assert.deepEqual(sql.prepare('SELECT bpm, track_bpm, head_bpm, tail_bpm FROM tracks WHERE id=?').get(id),
      { bpm: 120, track_bpm: 120, head_bpm: null, tail_bpm: 120 });
    assert.equal(sql.prepare('SELECT track_bpm_estimate FROM tracks WHERE id=?').pluck().get(id), 'tail');
    assert.equal(sql.prepare('SELECT outcome FROM bpm_upgrade WHERE track_id=?').pluck().get(id), 'estimated');
    assert.equal(sql.prepare('SELECT 1 FROM bpm_review WHERE track_id=?').get(id), undefined);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('a qualified remeasurement replaces a fresh estimate and undo restores its source', async () => {
  const id = 'estimate-refinement';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  const read = () => sql.prepare('SELECT bpm, track_bpm, track_bpm_estimate FROM tracks WHERE id=?').get(id);
  try {
    comparisonOverride = { track: { bpm: null, support: 0 }, head: { candidate: null }, tail: { candidate: 100 } };
    await review.libraryBpmPass()(id, () => db.upsertTrackAnalysis(id, { bpm: null }));
    assert.deepEqual(read(), { bpm: 100, track_bpm: 100, track_bpm_estimate: 'tail' });
    assert.ok(review.startBpmReview('remeasure', 0, [id], () => false));
    await waitForJob();
    assert.deepEqual(read(), { bpm: 100, track_bpm: 100, track_bpm_estimate: 'tail' });
    comparisonOverride = { track: { bpm: 120, support: .95 }, head: { candidate: 119 }, tail: { candidate: 121 } };
    assert.ok(review.startBpmReview('remeasure', 0, [id], () => false));
    await waitForJob();
    assert.deepEqual(read(), { bpm: 120, track_bpm: 120, track_bpm_estimate: null });
    assert.equal(review.undoBpmScan(review.bpmReviewJob()!.batch), 1);
    assert.deepEqual(read(), { bpm: 100, track_bpm: 100, track_bpm_estimate: 'tail' });
    comparisonOverride = { track: { bpm: 100, support: .95 }, head: { candidate: null }, tail: { candidate: 100 } };
    assert.ok(review.startBpmReview('remeasure', 0, [id], () => false));
    await waitForJob();
    assert.deepEqual(read(), { bpm: 100, track_bpm: 100, track_bpm_estimate: null });
    assert.equal(review.undoBpmScan(review.bpmReviewJob()!.batch), 1);
    assert.deepEqual(read(), { bpm: 100, track_bpm: 100, track_bpm_estimate: 'tail' });
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM bpm_upgrade WHERE track_id=?').run(id);
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('fresh tagging uses the legacy opening measurement only when Track is unqualified', async () => {
  const id = 'fresh-legacy-fallback';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  comparisonOverride = { legacy_head: 112, track: { bpm: null, support: 0 },
    head: { candidate: 107 }, tail: { candidate: null } };
  try {
    await review.libraryBpmPass()(id, () => db.upsertTrackAnalysis(id, { bpm: null }));
    assert.equal(lastLegacyFallback, true);
    assert.deepEqual(sql.prepare('SELECT bpm, track_bpm, track_bpm_estimate FROM tracks WHERE id=?').get(id),
      { bpm: 112, track_bpm: 112, track_bpm_estimate: 'legacy-head' });
    assert.equal(sql.prepare('SELECT 1 FROM bpm_review WHERE track_id=?').get(id), undefined);
    assert.ok(review.startBpmReview('remeasure', 0, [id], () => false));
    await waitForJob();
    assert.equal(lastLegacyFallback, true);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM bpm_upgrade WHERE track_id=?').run(id);
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('previously unavailable, deferred and Track-less current records re-enter upgrades', async () => {
  for (const outcome of ['unavailable', 'deferred', 'current']) {
    const id = 'recover-' + outcome;
    db.upsertTrackMeta(id, { title: id, duration: 200 });
    sql.prepare('UPDATE tracks SET bpm=100 WHERE id=?').run(id);
    sql.prepare(`INSERT INTO bpm_upgrade (track_id,stamp,version,batch,outcome,state,bpm)
      SELECT id,json_array(rowid,file_size,file_path,duration_sec),5,'old',?,
        json_array(track_bpm,head_bpm,tail_bpm,CASE WHEN json_valid(outro_json) THEN json_extract(outro_json,'$.bpm') END,
          edge_tail_ms,decoded_duration_ms),bpm FROM tracks WHERE id=?`).run(outcome, id);
    comparisonOverride = { legacy_head: 101, track: { bpm: null, support: 0 },
      head: { candidate: 102 }, tail: { candidate: 150 } };
    try {
      assert.ok(review.startBpmReview('upgrade', 0, [id], () => false));
      await waitForJob();
      assert.deepEqual(sql.prepare('SELECT bpm,track_bpm,head_bpm,tail_bpm,track_bpm_estimate FROM tracks WHERE id=?').get(id),
        { bpm: 101, track_bpm: 101, head_bpm: 102, tail_bpm: 150, track_bpm_estimate: 'legacy-head' });
      assert.equal(review.undoBpmScan(review.bpmReviewJob()!.batch), 1);
      assert.deepEqual(sql.prepare('SELECT bpm,track_bpm,track_bpm_estimate FROM tracks WHERE id=?').get(id),
        { bpm: 100, track_bpm: null, track_bpm_estimate: null });
      comparisonOverride = { track: { bpm: null }, head: { candidate: null }, tail: { candidate: null } };
      assert.ok(review.startBpmReview('upgrade', 0, [id], () => false));
      await waitForJob();
      assert.deepEqual(sql.prepare('SELECT bpm,track_bpm,track_bpm_estimate FROM tracks WHERE id=?').get(id),
        { bpm: 100, track_bpm: 100, track_bpm_estimate: 'catalogue' });
    } finally {
      comparisonOverride = undefined;
      sql.prepare('DELETE FROM bpm_upgrade WHERE track_id=?').run(id);
      sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
    }
  }
});

test('queued Librosa respects the station gate and only measures one due track per tick', async () => {
  const ids = ['queued-existing', 'queued-new'];
  for (const id of ids) db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=90 WHERE id=?').run(ids[0]);
  const track = (id: string) => sql.prepare('SELECT track_bpm FROM tracks WHERE id=?').pluck().get(id);
  try {
    await review.prepareQueuedLibrosa(ids, () => false);
    assert.equal(track(ids[0]), null);
    await review.prepareQueuedLibrosa(ids, () => true);
    assert.equal(track(ids[0]), measured);
    assert.equal(track(ids[1]), null);
    comparisonOverride = { track: { bpm: null }, legacy_head: 112 };
    await review.prepareQueuedLibrosa(ids, () => true);
    assert.equal(track(ids[1]), 112);
    assert.equal(track(ids[0]), measured);
  } finally {
    comparisonOverride = undefined;
    for (const id of ids) sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('default station measures queued BPM with Stem mixes and Beat Grids off', async () => {
  const settings = await import('../src/settings.js');
  const { queue } = await import('../src/broadcast/queue.js');
  const id = 'default-queued-bpm';
  const previous = queue.upcoming;
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  try {
    assert.equal(settings.get().transitions.stemMixes, false);
    assert.equal(settings.get().audio.wholeTrackBeatGrids, false);
    queue.upcoming = [{ track: { id, duration: 200 }, queuedAt: new Date().toISOString(), sent: false }];
    const before = pulseRequests;
    await queue.maybePrepareQueuedBeatGrid();
    assert.equal(pulseRequests, before + 1);
    assert.equal(sql.prepare('SELECT track_bpm FROM tracks WHERE id=?').pluck().get(id), measured);
  } finally {
    queue.upcoming = previous;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('failed new-track comparison saves key and intro and leaves BPM retryable', async () => {
  const id = 'older-analyzer';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  try {
    comparisonOverride = { reason: 'source-not-complete' };
    await review.libraryBpmPass()(id, () => db.upsertTrackAnalysis(id, { bpm: null, musicalKey: '8A', introMs: 2345 }));
    assert.deepEqual(sql.prepare('SELECT bpm, musical_key, intro_ms FROM tracks WHERE id=?').get(id),
      { bpm: null, musical_key: '8A', intro_ms: 2345 });
    assert.equal(sql.prepare('SELECT 1 FROM bpm_upgrade WHERE track_id=?').get(id), undefined);
    comparisonOverride = undefined;
    await review.prepareQueuedLibrosa([id], () => true);
    assert.equal(db.getTrack(id)?.bpm, measured);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('a queued correction leaves scan undo available and respects the restored recording', async () => {
  const ids = ['undo-library', 'undo-queue'];
  for (const id of ids) {
    db.upsertTrackMeta(id, { title: id, duration: 200 });
    sql.prepare('UPDATE tracks SET bpm=90 WHERE id=?').run(id);
  }
  try {
    assert.ok(review.startBpmReview('upgrade', 0, [ids[0]], () => false));
    await waitForJob();
    const batch = review.bpmReviewJob()!.batch;
    await review.prepareQueuedLibrosa([ids[1]], () => true);
    assert.equal(db.getTrack(ids[1])?.bpm, measured);
    assert.equal(review.undoBpmScan(batch), 1);
    const before = pulseRequests;
    await review.prepareQueuedLibrosa([ids[0]], () => true);
    assert.equal(pulseRequests, before);
    assert.equal(db.getTrack(ids[0])?.bpm, 90);
    assert.equal(db.getTrack(ids[1])?.bpm, measured);
  } finally {
    for (const id of ids) sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('a rotated ID carries the listening decision, evidence and upgrade stamp', async () => {
  const old = '1'.repeat(32);
  const { canonicalId } = await import('../src/music/id-canonical.js');
  const id = canonicalId(old);
  for (const key of [old, id]) db.upsertTrackMeta(key, { title: 'rotate', duration: 200 });
  try {
    sql.prepare('UPDATE tracks SET bpm=90 WHERE id=?').run(old);
    assert.ok(review.startBpmReview('preview', 0, [old], () => false));
    await waitForJob();
    const token = review.bpmApprovalBatch(0, [old]).entries[0].token;
    assert.ok(review.decideBpm(old, true, 90, measured, true, token, undefined, true));
    sql.prepare(`INSERT INTO bpm_upgrade(track_id, stamp, version, batch, outcome, state, bpm)
      SELECT track_id, stamp, 6, 'rotate', 'current', '[]', chosen_bpm FROM bpm_review WHERE track_id=?`).run(old);
    assert.equal(db.adoptRotatedIds(new Set([id])).map.get(old), id);
    for (const table of ['bpm_review', 'bpm_listening_evidence', 'bpm_upgrade']) {
      assert.ok(sql.prepare(`SELECT 1 FROM ${table} r JOIN tracks t ON t.id=r.track_id
        WHERE t.id=? AND r.stamp=json_array(t.rowid,t.file_size,t.file_path,t.duration_sec)`).get(id), table);
      assert.equal(sql.prepare(`SELECT 1 FROM ${table} WHERE track_id=?`).get(old), undefined);
    }
    assert.equal(db.getTrack(id)?.bpm, measured);
  } finally {
    for (const key of [old, id]) sql.prepare('DELETE FROM tracks WHERE id=?').run(key);
  }
});

test('analysed zero BPMs upgrade once, while untouched placeholders wait for analysis', async () => {
  const ids = ['zero-analysed', 'zero-placeholder'];
  for (const id of ids) {
    db.upsertTrackMeta(id, { title: id, duration: 200 });
    sql.prepare('UPDATE tracks SET bpm=0, analysis_version=? WHERE id=?').run(id === ids[0] ? 7 : null, id);
  }
  try {
    assert.ok(review.startBpmReview('upgrade', 0, ids, () => false));
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.total, 1);
    assert.equal(db.getQueueTempos(ids[0])?.bpm, measured);
    assert.equal(db.getQueueTempos(ids[1])?.bpm, null);
    const batch = review.bpmReviewJob()!.batch;
    assert.ok(review.startBpmReview('upgrade', 0, ids, () => false));
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.total, 0);
    assert.equal(review.undoBpmScan(batch), 1);
    assert.equal(sql.prepare('SELECT bpm FROM tracks WHERE id=?').pluck().get(ids[0]), 0);
  } finally {
    for (const id of ids) sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('No Suitable Beat suppresses a retained catalogue tempo only for the matching recording', async () => {
  const id = 'silent-catalogue';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare("UPDATE tracks SET bpm=18, musical_key='8A' WHERE id=?").run(id);
  comparisonOverride = { track: { bpm: null }, head: { candidate: null }, tail: { candidate: null } };
  const inPool = () => db.mixPool([{ min: 17, max: 19 }]).some(([key]) => key === id);
  try {
    assert.ok(review.startBpmReview('upgrade', 0, [id], () => false));
    await waitForJob();
    assert.equal(db.getTrack(id)?.bpm, 18);
    assert.equal(db.getQueueTempos(id)?.bpm, null);
    await library.load();
    assert.equal(library.bpmKeyFor(db.getTrack(id)).bpm, null, 'the row\'s own hidden value does not come back as a file tag');
    assert.equal(inPool(), false);
    assert.ok(review.listBpmReviews(0, 100, false, 'no-beat').noBeat?.some(row => row.id === id));
    sql.prepare('UPDATE tracks SET file_size=999 WHERE id=?').run(id);
    assert.equal(db.getQueueTempos(id)?.bpm, 18);
    assert.equal(inPool(), true);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});

test('unchanged retry retires an orphaned review token and edge agreement preserves Track', async () => {
  const id = 'retry-orphan';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=100 WHERE id=?').run(id);
  const scan = async (mode: 'upgrade' | 'remeasure') => {
    assert.ok(review.startBpmReview(mode, 0, [id], () => false));
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.failed, 0);
    return review.bpmReviewJob()?.total;
  };
  try {
    assert.equal(await scan('upgrade'), 1);
    sql.prepare("UPDATE bpm_upgrade SET outcome='review',token='gone',prior=NULL WHERE track_id=?").run(id);
    assert.equal(await scan('upgrade'), 1);
    assert.equal(await scan('upgrade'), 0);
    comparisonOverride = { track: { bpm: null }, head: { candidate: 161.4 }, tail: { candidate: 161.5 } };
    assert.equal(await scan('remeasure'), 1);
    assert.deepEqual(sql.prepare('SELECT bpm,track_bpm FROM tracks WHERE id=?').get(id),
      { bpm: measured, track_bpm: measured });
    assert.equal(await scan('upgrade'), 0);
  } finally {
    comparisonOverride = undefined;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});
