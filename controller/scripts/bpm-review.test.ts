import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { categoryFor, competingPulse, reviewPulses, trustLevel } from '../src/music/bpm-trust.js';

const dir = createTempDir(join(tmpdir(), 'subwave-bpm-review-'));
process.env.STATE_DIR = dir;
process.env.NAVIDROME_URL = 'http://music.test';
process.env.NAVIDROME_USER = 'test';
process.env.NAVIDROME_PASS = 'test';
let measured = 120;
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/health') { res.end(JSON.stringify({ ok: true, engines: ['analyze'] })); return; }
  let body = '';
  for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body);
  assert.equal(payload.compare_librosa_tempos, true);
  res.end(JSON.stringify({ ok: true, librosa_tempos: {
    source_sha256: 'a'.repeat(64), track: { bpm: measured, support: .95 },
    head: { raw: 117.5, candidate: 118 }, tail: { raw: 123, candidate: 124 },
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
  assert.equal(review.startBpmReview('apply', 0, null, () => false), true);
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
  review.startBpmReview('apply', 0, ['edge'], () => false);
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
  review.startBpmReview('apply', 0, ['edge'], () => false);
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
