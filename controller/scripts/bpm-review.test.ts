import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { consistentTempo, categoryFor, competingPulse, edgeCorrection, supportedEdgeCorrection, reviewPulses, trustLevel } from '../src/music/bpm-trust.js';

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
let pulseScores: number[][] | undefined;
let pulseRequests = 0;
let lastPulseStored: number | null | undefined;
let comparisonOverride: object | undefined;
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
      scores: pulseScores,
    } }));
    return;
  }
  assert.equal(payload.compare_librosa_tempos, true);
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
  assert.equal(review.hasEligibleBpmPreview(0, ['adjust']), false);
  assert.ok((review.listBpmReviews(0, 50, false, 'review').rows as { id: string }[]).find(r => r.id === 'adjust'));
  assert.equal(review.hasEligibleBpmPreview(0, ['a']), false);
  const row = review.listBpmReviews(0, 50).rows.find(r => r.id === 'adjust') as { token: string };
  assert.ok(row);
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

test('competing pulse requires review and changed edges veto acceptance', async () => {
  measured = 60;
  review.startBpmReview('preview', 0, ['edge'], () => false);
  await waitForJob();
  const rows = review.listBpmReviews(0, 50, false, 'review').rows as {id:string; token:string}[];
  const token = rows.find(r => r.id === 'edge')!.token;
  review.startBpmReview('apply', 0, ['edge'], () => false, undefined, review.bpmApprovalBatch(0, ['edge']).token);
  await waitForJob();
  assert.equal(review.bpmReviewJob()?.applied, 0);
  sql.exec("UPDATE tracks SET head_bpm=113 WHERE id='edge'");
  assert.equal(review.decideBpm('edge', true, 120, 60, true, token), false);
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

test('individual decisions promote matching pending previews and undo removes evidence', async () => {
  // Keep this trust test free of cross-window octave conflicts.
  measured = 75;
  for (const id of ['trust-a', 'trust-b']) {
    db.upsertTrackMeta(id, { title: id, duration: 200 });
    sql.prepare('UPDATE tracks SET bpm=150, track_bpm=150, head_bpm=118, tail_bpm=124 WHERE id=?').run(id);
  }
  for (let i = 0; i < 59; i++) {
    const id = 'evidence-' + i;
    db.upsertTrackMeta(id, { title: id, duration: 200 });
    sql.prepare(`INSERT INTO bpm_listening_evidence (track_id, stamp, token, reading, category, incorrect)
      SELECT id, json_array(rowid, file_size, file_path, duration_sec), 'seed', 'track', 'track:half', 0
      FROM tracks WHERE id=?`).run(id);
  }
  review.startBpmReview('preview', 0, ['trust-a', 'trust-b'], () => false);
  await waitForJob();
  const rows = review.listBpmReviews(0, 500, false, 'review').rows as { id: string; token: string }[];
  const token = rows.find(r => r.id === 'trust-a')!.token;
  assert.ok(rows.find(r => r.id === 'trust-b'));
  assert.equal(review.decideBpm('trust-a', true, 150, 75, true, token, undefined, true), true);
  assert.equal(review.bpmTrustStats()['track:half']?.trusted, true);
  assert.ok((review.listBpmReviews(0, 500, false, 'eligible').rows as { id: string }[]).find(r => r.id === 'trust-b'));
  assert.equal(review.undoBpmDecision('trust-a', 75, token), true);
  assert.equal(review.bpmTrustStats()['track:half']?.trusted, false);
  assert.ok((review.listBpmReviews(0, 500, false, 'review').rows as { id: string }[]).find(r => r.id === 'trust-b'));
  const other = rows.find(r => r.id === 'trust-b')!;
  assert.equal(review.decideBpm('trust-b', false, 150, 75, true, other.token, undefined, true), true);
  assert.equal(review.bpmTrustStats()['track:half']?.errors, 1);
});

test('cross-window evidence proposes half time without folding steady fast tracks', () => {
  const previous = { track: 86, head: 86, tail: 172 };
  const fast = { head: 171, track: 172, tail: 173 };
  assert.deepEqual(reviewPulses(fast, previous, { track: .8 }, {}), { values: fast, reason: null });
  const pulse = reviewPulses({ ...fast, head: 85.5 }, previous, {}, {});
  assert.deepEqual(pulse.values, { head: 85.5, track: 86, tail: 86.5 });
  assert.match(pulse.reason!, /Tail halved/);
  const split = { head: null, track: 172, tail: 86 };
  assert.deepEqual(reviewPulses(split, fast, {}, {}).values, split);
  assert.equal(competingPulse(split), true);
  assert.equal(reviewPulses(split, fast, { track: .5 }, {}).values.track, 86);
  assert.equal(reviewPulses(split, fast, {}, {
    'tail:half': { total: 60, halves: 0, doubles: 60 },
  }).values.tail, 172);
});

test('octave suggestions only change previews that already require review', async () => {
  measured = 60;
  for (const id of ['minor', 'major']) {
    db.upsertTrackMeta(id, { title: id, duration: 200 });
    sql.prepare('UPDATE tracks SET bpm=?, head_bpm=?, tail_bpm=? WHERE id=?').run(id === 'minor' ? 61 : 95, id === 'minor' ? 118 : 60, id === 'minor' ? 124 : 60, id);
  }
  review.startBpmReview('preview', 0, ['minor', 'major'], () => false);
  await waitForJob();
  assert.equal(review.hasEligibleBpmPreview(0, ['minor']), true);
  assert.equal(review.hasEligibleBpmPreview(0, ['major']), false);
  const rows = review.listBpmReviews(0, 500).rows as { id: string; head: number; tail: number }[];
  assert.equal(rows.find(r => r.id === 'minor')?.head, 118);
  assert.equal(rows.find(r => r.id === 'minor')?.tail, 124);
  assert.equal(rows.find(r => r.id === 'major')?.head, 59);
  assert.equal(rows.find(r => r.id === 'major')?.tail, 62);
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

test('eligible edge corrections survive refresh, apply and undo without changing unrelated review flags', async () => {
  measured = 86.4;
  measuredHead = 86.3;
  measuredTail = 172.5;
  const ids = ['auto-tail', 'review-track'];
  for (const id of ids) {
    db.upsertTrackMeta(id, { title: id, duration: 200 });
    sql.prepare('UPDATE tracks SET bpm=?, head_bpm=86.3, tail_bpm=172.5 WHERE id=?')
      .run(id === 'auto-tail' ? 86.4 : 125, id);
  }
  review.startBpmReview('preview', 0, ids, () => false);
  await waitForJob();
  assert.equal(review.hasEligibleBpmPreview(0, ['auto-tail']), true);
  assert.equal(review.hasEligibleBpmPreview(0, ['review-track']), false);
  const row = review.listBpmReviews(0, 500, false, 'eligible').rows.find(r => r.id === 'auto-tail') as
    { token: string; tail: number; originalEdge: number; correctedEdge: string };
  assert.equal(row.correctedEdge, 'tail');
  assert.equal(row.originalEdge, 172.5);
  assert.equal(row.tail, 86.3);
  assert.equal(db.getTrack('auto-tail')?.tailBpm, 172.5);
  review.startBpmReview('apply', 0, ids, () => false, undefined, review.bpmApprovalBatch(0, ids).token);
  await waitForJob();
  assert.equal(review.bpmReviewJob()?.applied, 1);
  assert.equal(db.getTrack('auto-tail')?.tailBpm, 86.3);
  assert.equal(db.getTrack('review-track')?.tailBpm, 172.5);
  assert.equal(review.undoBpmDecision('auto-tail', 86.4, row.token), true);
  assert.equal(db.getTrack('auto-tail')?.tailBpm, 172.5);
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

test('a competing whole-track pulse stays in review instead of doubling the corroborated head', async () => {
  measured = 171.3;
  measuredHead = 85.7;
  measuredTail = 171.3;
  const id = 'slow-head';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=86.1 WHERE id=?').run(id);
  review.startBpmReview('preview', 0, [id], () => false);
  await waitForJob();
  const row = review.listBpmReviews(0, 500, false, 'review').rows.find(r => r.id === id) as
    { head: number; proposed: number; tail: number; correctedEdge: string | null };
  assert.deepEqual([row.head, row.proposed, row.tail], [85.7, 85.7, 85.7]);
  assert.equal(row.correctedEdge, null);
  assert.equal(review.hasEligibleBpmPreview(0, [id]), false);
});

test('one supporting reading resolves an existing octave conflict only', () => {
  const missing = { head: 119.9, track: 120, tail: null };
  const weak = { head: null, track: null, tail: 240.2 };
  const displayed = { ...missing, tail: 234.9 };
  assert.deepEqual(supportedEdgeCorrection(missing, weak, displayed),
    { edge: 'tail', original: 240.2, bpm: 120.1 });
  assert.equal(supportedEdgeCorrection(missing, weak, missing), null);
  assert.equal(supportedEdgeCorrection(missing, weak, { ...displayed, tail: 124 }), null);
  assert.equal(supportedEdgeCorrection({ ...missing, head: null }, { ...weak, head: 120 }, displayed), null);
  assert.equal(supportedEdgeCorrection({ ...displayed, track: null }, { ...weak, track: 84 }, displayed), null);
  assert.equal(supportedEdgeCorrection({ ...displayed, head: null }, { ...weak, head: 120 }, displayed)?.bpm, 117.5);
});

test('fast pulses require corroboration and a slower edge is never doubled above 185', () => {
  const fast = { head: 194.3, track: 97.9, tail: 200.1 };
  assert.deepEqual(reviewPulses(fast, fast, {}, {}).values, { head: 97.2, track: 97.9, tail: 100.1 });
  const steady = { head: 195, track: 195, tail: 195 };
  assert.deepEqual(reviewPulses(steady, steady, {}, {}).values, steady);
  assert.equal(edgeCorrection({ ...steady, head: 97.5 }), null);
  assert.equal(edgeCorrection({ head: 92.5, track: 185, tail: 185 })?.bpm, 185);
});

test('a weak window cannot halve an independently measured plausible fast edge', () => {
  const measured = { head: null, track: 66.8, tail: 134.1 };
  const supporting = { head: 66.8, track: null, tail: null };
  assert.equal(supportedEdgeCorrection(measured, supporting, measured), null);
  const fast = { head: null, track: 167.5, tail: 84.2 };
  assert.equal(supportedEdgeCorrection(fast, { ...supporting, head: 165.1 }, fast)?.bpm, 168.4);
});


test('automatic tempo agreement requires coverage of both mixing windows and a fresh edge', () => {
  const track = { support: .95, sections: [[0, 30, 120], [30, 60, 120], [60, 90, 119]] as [number, number, number][] };
  const windows = { headEnd: 40, tailStart: 70, tailEnd: 90 };
  const readings = { track: 120, head: 121, tail: 119 };
  assert.equal(consistentTempo(track, windows, readings, readings), true);
  assert.equal(consistentTempo({ ...track, support: .7 }, windows, readings, readings), false);
  assert.equal(consistentTempo(track, undefined, readings, readings), false);
  assert.equal(consistentTempo(track, { ...windows, tailStart: 90, tailEnd: 110 }, readings, readings), false);
  assert.equal(consistentTempo(track, windows, { ...readings, head: null, tail: null }, readings), false);
  assert.equal(consistentTempo(track, windows, readings, { ...readings, tail: 90 }), false);
  track.sections[2][2] = 90;
  assert.equal(consistentTempo(track, windows, readings, readings), false);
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
    assert.equal(row.previousTrack, 120);
    assert.equal(row.refinementVersion, 'librosa-pulse-v1');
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

test('pulse scoring failure preserves the normal preview', async () => {
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [120, 118, 124];
  pulseFailure = true;
  db.upsertTrackMeta('pulse-failure', { title: 'Pulse failure', duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5 WHERE id=?').run('pulse-failure');
  try {
    review.startBpmReview('preview', 0, ['pulse-failure'], () => false);
    await waitForJob();
    const row = review.listBpmReviews(0, 100).rows.find(r => r.id === 'pulse-failure') as {
      proposed: number; refinementVersion: string | null;
    };
    assert.equal(row.proposed, measured);
    assert.equal(row.refinementVersion, null);
    assert.equal(review.bpmReviewJob()?.pulseFailed, 1);
  } finally {
    [measured, measuredHead, measuredTail] = tempos;
    pulseFailure = false;
    sql.prepare('DELETE FROM tracks WHERE id=?').run('pulse-failure');
  }
});

test('ranked evidence can release a Track preview while preserving measured edges', async () => {
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [60, 118, 124];
  db.upsertTrackMeta('ranked', { title: 'Ranked', duration: 200 });
  sql.exec("UPDATE tracks SET bpm=120, head_bpm=115, tail_bpm=126 WHERE id='ranked'");
  try {
    review.startBpmReview('preview', 0, ['ranked'], () => false);
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.manual, 1);
    pulseScores = [[60, .95], [120, .1]];
    review.startBpmReview('preview', 0, ['ranked'], () => false);
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.manual, 0);
    const read = () => sql.prepare("SELECT bpm, head_bpm, tail_bpm FROM tracks WHERE id='ranked'").get();
    assert.deepEqual(read(), { bpm: 120, head_bpm: 115, tail_bpm: 126 });
    review.startBpmReview('apply', 0, ['ranked'], () => false, undefined, review.bpmApprovalBatch(0, ['ranked']).token);
    await waitForJob();
    assert.deepEqual(read(), { bpm: 60, head_bpm: 115, tail_bpm: 126 });
  } finally {
    pulseScores = undefined;
    [measured, measuredHead, measuredTail] = tempos;
    sql.exec("DELETE FROM tracks WHERE id='ranked'");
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

test('an uncertain Tail leaves a review after independently saving Track and Head', async () => {
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [120, 119, 151];
  db.upsertTrackMeta('mixed', { title: 'Mixed', duration: 200 });
  sql.exec("UPDATE tracks SET bpm=117.5, tail_bpm=112 WHERE id='mixed'");
  try {
    review.startBpmReview('upgrade', 0, ['mixed'], () => false);
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.manual, 1);
    assert.equal(db.getTrack('mixed')?.bpm, 120);
    assert.equal(db.getTrack('mixed')?.headBpm, 119);
    assert.equal(db.getTrack('mixed')?.tailBpm, 112);
    const row = (review.listBpmReviews(0, 100, false, 'review').rows as {id: string; token: string}[]).find(r => r.id === 'mixed')!;
    assert.ok(row);
    const batch = review.bpmReviewJob()!.batch;
    assert.equal(review.decideBpm('mixed', true, 120, 120, true, row.token, undefined, true), true);
    assert.equal(review.undoBpmScan(batch), 0);
    assert.equal(db.getTrack('mixed')?.tailBpm, 151);
  } finally {
    [measured, measuredHead, measuredTail] = tempos;
    sql.exec("DELETE FROM tracks WHERE id='mixed'");
  }
});

test('new Library tracks assess independent windows without a qualified Track', async () => {
  const measure = review.libraryBpmPass();
  const outcome = sql.prepare('SELECT outcome FROM bpm_upgrade WHERE track_id=?').pluck();
  const cases = [
    ['agree', 107.2, 107, undefined, 'current'],
    ['conflict', 107.2, 150, undefined, 'review'],
    ['weak', null, null, undefined, 'unavailable'],
    ['silent', null, null, undefined, 'unavailable'],
    ['head-only', 107.2, null, undefined, 'current'],
    ['long', null, null, 'recording-too-long', 'unavailable'],
    ['retry', null, null, 'source-not-complete', undefined],
  ] as const;
  try {
    for (const [id, head, tail, reason, expected] of cases) {
      db.upsertTrackMeta(id, { title: id, duration: 200 });
      comparisonOverride = { reason, track: { bpm: null, support: .4 },
        head: { candidate: head }, tail: { candidate: tail } };
      const work = measure(id, () => db.upsertTrackAnalysis(id, { bpm: id === 'silent' || id === 'head-only' ? null : 107.2 }));
      if (reason === 'source-not-complete') await assert.rejects(work, /retry Library analysis/);
      else await work;
      assert.equal(outcome.get(id), expected, id);
      assert.equal(sql.prepare('SELECT track_bpm FROM tracks WHERE id=?').pluck().get(id), null, id);
      if (id === 'head-only') assert.equal(db.getTrack(id)?.bpm, 107.2);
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

test('Library analysis shares the upgrade engine and preserves individually chosen tempos on rescan', async () => {
  const tempos = [measured, measuredHead, measuredTail];
  [measured, measuredHead, measuredTail] = [120, 118, 124];
  const id = 'library-auto';
  db.upsertTrackMeta(id, { title: id, duration: 200 });
  sql.prepare('UPDATE tracks SET bpm=117.5 WHERE id=?').run(id);
  try {
    const measure = review.libraryBpmPass();
    lastPulseStored = undefined;
    await measure(id, () => {
      assert.equal(db.getTrack(id)?.bpm, 117.5);
      db.upsertTrackAnalysis(id, { bpm: 93, trackBpm: 95 });
    });
    assert.equal(lastPulseStored, null);
    assert.equal(db.getTrack(id)?.bpm, 120);
    assert.equal(db.getTrack(id)?.tailBpm, 124);
    review.startBpmReview('upgrade', 0, [id], () => false);
    await waitForJob();
    assert.equal(review.bpmReviewJob()?.total, 0);
    [measured, measuredHead, measuredTail] = [121, 119, 150];
    await measure(id, () => {});
    const row = (review.listBpmReviews(0, 100, false, 'review').rows as {id: string; token: string}[]).find(r => r.id === id)!;
    assert.ok(row);
    assert.ok(review.decideBpm(id, true, 121, 121, true, row.token, undefined, true));
    await measure(id, () => db.upsertTrackAnalysis(id, {
      bpm: 93, trackBpm: 95, outro: { bpm: 96, startMs: 180000, ending: 'cold', lufs: null, beats: null, bars: null },
    }));
    assert.equal(db.getTrack(id)?.bpm, 121);
    assert.equal(db.getTrack(id)?.headBpm, 119);
    assert.equal(db.getTrack(id)?.tailBpm, 150);
    const count = pulseRequests;
    await measure(id, () => {});
    assert.equal(pulseRequests, count);
  } finally {
    [measured, measuredHead, measuredTail] = tempos;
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
    const row = sql.prepare("SELECT json_extract(preview_json, '$.token') AS token, proposed_bpm FROM bpm_review WHERE track_id=?").get(id) as { token: string; proposed_bpm: number };
    assert.equal(review.decideBpm(id, true, 117.5, row.proposed_bpm, true, row.token), false);
  } finally {
    pulseFailure = false;
    sql.prepare('DELETE FROM tracks WHERE id=?').run(id);
  }
});
