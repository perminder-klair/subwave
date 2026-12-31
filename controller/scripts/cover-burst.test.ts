// /cover/:id against a fake Subsonic server on a real socket: requests to the
// server go through one FIFO limiter (4 in flight), a "no art" answer is
// asked once more before it is believed, a missing answer is cached for 30
// seconds, never a day, and one answered during or just after a library scan
// is not cached at all.
//
// Run: npm test -- cover-burst

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, beforeEach, mock } from 'node:test';
import { removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const dir = mkdtempSync(join(tmpdir(), 'subwave-cover-burst-'));
process.env.STATE_DIR = dir;

const { config } = await import('../src/config.js');
const express = (await import('express')).default;
const { router: publicRoutes } = await import('../src/routes/public.js');
const { cors } = await import('../src/middleware/cors.js');
const placeholder = await import('../src/music/cover-placeholder.js');
const {
  coverLimiter, COVER_MAX_IN_FLIGHT, COVER_QUEUE_DEADLINE_MS, _setCoverQueueDeadlineForTests,
} = await import('../src/music/cover-limiter.js');
const coverScan = await import('../src/music/cover-scan.js');
const { MISSING_TTL_MS, SCAN_READ_WAIT_MS } = await import('../src/music/cover-policy.js');

// A cover-sized JPEG (a real 512 px cover is 20-70 KB): at least MIN_ART_BYTES.
const img = (tag: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag.padEnd(24_000, '.'))]);
const PLACEHOLDER = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), Buffer.from('nd-placeholder')]);
// 'empty' is what Navidrome answered while re-reading a file during a scan:
// HTTP 200, no body, application/octet-stream. 'empty-jpeg' and 'tiny' are the
// same with an image type, and a body cut to a few bytes. 'fail' is an HTTP
// 500, the server failing outright.
type Kind = 'art' | 'ph' | 'err' | 'empty' | 'empty-jpeg' | 'tiny' | 'fail';

// Per id, the answers in order; the last one repeats. `scan` is what
// getScanStatus answers: a scan state, or 'error' for a server that does not
// report one.
const LONG_AGO = '2020-01-01T00:00:00Z';
type Scan = { scanning: boolean; lastScan?: string } | 'error';
const fake = {
  script: new Map<string, Kind[]>(), asked: [] as string[], inFlight: 0, peak: 0, delayMs: 0,
  scan: { scanning: false, lastScan: LONG_AGO } as Scan, scanReads: 0, scanDelayMs: 0,
};
const nd = await listen(async (req, res) => {
  const u = new URL(req.url || '/', 'http://x');
  if (/getScanStatus/.test(u.pathname)) {
    fake.scanReads++;
    if (fake.scanDelayMs) await new Promise(resolve => setTimeout(resolve, fake.scanDelayMs));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ 'subsonic-response': fake.scan === 'error'
      ? { status: 'failed', error: { code: 0, message: 'does not report scan status' } }
      : { status: 'ok', scanStatus: { ...fake.scan, count: 10 } } }));
  }
  const id = String(u.searchParams.get('id'));
  fake.asked.push(id);
  fake.inFlight++;
  fake.peak = Math.max(fake.peak, fake.inFlight);
  if (fake.delayMs) await new Promise(resolve => setTimeout(resolve, fake.delayMs));
  fake.inFlight--;
  if (id === '') { res.writeHead(200, { 'Content-Type': 'image/webp' }); return res.end(PLACEHOLDER); }
  const answers = fake.script.get(id) ?? ['art'];
  const kind = answers.length > 1 ? answers.shift()! : answers[0];
  if (kind === 'art') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(img(id)); }
  if (kind === 'ph') { res.writeHead(200, { 'Content-Type': 'image/webp' }); return res.end(PLACEHOLDER); }
  if (kind === 'empty') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(); }
  if (kind === 'empty-jpeg') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(); }
  if (kind === 'fail') { res.writeHead(500); return res.end(); }
  if (kind === 'tiny') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(img(id).subarray(0, 12)); }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{"subsonic-response":{"status":"failed","error":{"code":70,"message":"Artwork not found"}}}');
});
nd.server.unref();
config.navidrome.url = nd.url;

const app = express();
app.use(cors);
app.use(publicRoutes);
const { server, url: base } = await listen(app);
server.unref();
after(async () => { await removeTempDir(dir); });

const get = async (path: string) => {
  const r = await fetch(`${base}${path}`);
  return {
    status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'),
    missingHeader: r.headers.get('x-cover-missing'), exposed: r.headers.get('access-control-expose-headers') ?? '',
    body: Buffer.from(await r.arrayBuffer()),
  };
};
const askedFor = (id: string) => fake.asked.filter(x => x === id).length;

beforeEach(() => {
  placeholder._reset();
  coverScan._reset();
  fake.scan = { scanning: false, lastScan: LONG_AGO };
  fake.scanReads = 0;
  fake.scanDelayMs = 0;
  fake.script.clear();
  fake.asked = [];
  fake.peak = 0;
  fake.delayMs = 0;
});

test('real art is served for a day, immutable', async () => {
  const r = await get('/cover/art1');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, img('art1'));
  assert.equal(r.cache, 'public, max-age=86400, immutable');
  assert.equal(r.missingHeader, null);
  assert.equal(askedFor('art1'), 1, 'art is believed on the first answer');
  assert.equal(fake.scanReads, 0, 'real art never costs a scan-state read');
});

test('a placeholder that turns into art when asked again is served as the art', async () => {
  fake.script.set('flaky1', ['ph', 'art']);
  const r = await get('/cover/flaky1');
  assert.deepEqual(r.body, img('flaky1'));
  assert.equal(r.cache, 'public, max-age=86400, immutable');
  assert.equal(askedFor('flaky1'), 2);
});

test('a passing error document is asked again too', async () => {
  fake.script.set('flaky2', ['err', 'art']);
  const r = await get('/cover/flaky2');
  assert.deepEqual(r.body, img('flaky2'));
  assert.equal(askedFor('flaky2'), 2);
});

test('art that is really missing: asked twice, never a third time, cached 30 seconds', async () => {
  fake.script.set('noart1', ['ph']);
  const r = await get('/cover/noart1');
  assert.deepEqual(r.body, PLACEHOLDER, 'the server placeholder, as sent');
  assert.equal(r.cache, 'public, max-age=30');
  assert.equal(r.missingHeader, '1', 'a player can tell it stood in for missing art');
  assert.match(r.exposed, /X-Cover-Missing/, 'readable by a cross-origin player');
  assert.equal(askedFor('noart1'), 2);
  fake.script.set('unknown1', ['err']);
  const u = await get('/cover/unknown1');
  assert.equal(u.cache, 'public, max-age=30', 'an error document is not kept a day either');
  assert.equal(askedFor('unknown1'), 2);
});

test('the in-process cache forgets a missing answer after 30 seconds, and keeps art', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    fake.script.set('later1', ['ph']);
    assert.deepEqual((await get('/cover/later1')).body, PLACEHOLDER);
    fake.script.set('later1', ['art']); // the server finds the art afterwards
    assert.deepEqual((await get('/cover/later1')).body, PLACEHOLDER, 'within the TTL: from the cache');
    assert.equal(askedFor('later1'), 2, 'no new request within the TTL');
    await get('/cover/art2');
    mock.timers.tick(MISSING_TTL_MS);
    const r = await get('/cover/later1');
    assert.deepEqual(r.body, img('later1'), 'after the TTL the server is asked again');
    assert.equal(r.cache, 'public, max-age=86400, immutable');
    await get('/cover/art2');
    assert.equal(askedFor('art2'), 1, 'art stays cached');
  } finally {
    mock.timers.reset();
  }
});

test('a burst of thumbnails reaches the server at most 4 at a time', async () => {
  assert.equal(COVER_MAX_IN_FLIGHT, 4);
  fake.delayMs = 30;
  const ids = Array.from({ length: 16 }, (_, i) => `burst${i}`);
  const all = await Promise.all(ids.map(id => get(`/cover/${id}`)));
  assert.ok(all.every((r, i) => r.status === 200 && r.body.equals(img(ids[i]))));
  assert.equal(fake.peak, COVER_MAX_IN_FLIGHT);
});

test('a request still queued at the deadline gets 503, never cached, and never reaches the server', async (t) => {
  // The route's answer at the deadline, reached at 300 ms rather than the
  // production 10 s, which is pinned on its own.
  assert.equal(COVER_QUEUE_DEADLINE_MS, 10_000);
  const deadlineMs = 300;
  _setCoverQueueDeadlineForTests(deadlineMs);
  t.after(() => _setCoverQueueDeadlineForTests(null));
  const release: Array<() => void> = [];
  const holders = Array.from({ length: COVER_MAX_IN_FLIGHT }, () =>
    coverLimiter.run(() => new Promise<void>(resolve => { release.push(resolve); })));
  try {
    const t0 = Date.now();
    const r = await get('/cover/queued1');
    assert.equal(r.status, 503);
    assert.equal(r.cache, 'no-store');
    assert.ok(Date.now() - t0 >= deadlineMs - 20);
    assert.equal(askedFor('queued1'), 0);
  } finally {
    release.forEach(open => open());
    await Promise.all(holders);
  }
  assert.equal((await get('/cover/queued1')).status, 200, 'the next ask is served');
});

test('a miss answered while the server scans is served no-store, never cached; after the scan, the art', async () => {
  fake.scan = { scanning: true, lastScan: LONG_AGO };
  fake.script.set('scan1', ['ph']);
  const r = await get('/cover/scan1');
  assert.deepEqual(r.body, PLACEHOLDER);
  assert.equal(r.cache, 'no-store', 'the browser keeps no doubted miss');
  assert.equal(r.missingHeader, '1');
  assert.equal(askedFor('scan1'), 2);
  fake.scan = { scanning: false, lastScan: new Date(Date.now() - 600_000).toISOString() };
  fake.script.set('scan1', ['art']); // the scan has put the album back
  const again = await get('/cover/scan1');
  assert.equal(askedFor('scan1'), 3, 'the LRU kept nothing: the server is asked again at once');
  assert.deepEqual(again.body, img('scan1'));
  assert.equal(again.cache, 'public, max-age=86400, immutable');
  assert.equal(again.missingHeader, null);
});

test('a miss answered within a minute of a scan ending is not believed either', async () => {
  fake.scan = { scanning: false, lastScan: new Date(Date.now() - 10_000).toISOString() };
  fake.script.set('settle1', ['ph']);
  assert.equal((await get('/cover/settle1')).cache, 'no-store');
  await get('/cover/settle1');
  assert.equal(askedFor('settle1'), 4, 'asked twice per request, nothing kept');
});

test('a miss long after the last scan is believed and kept; one scan read serves every miss for a while', async () => {
  fake.script.set('old1', ['ph']);
  fake.script.set('old2', ['err']);
  assert.equal((await get('/cover/old1')).cache, 'public, max-age=30');
  assert.equal((await get('/cover/old2')).cache, 'public, max-age=30');
  await get('/cover/old1');
  assert.equal(askedFor('old1'), 2, 'the believed miss answers from the LRU');
  assert.equal(fake.scanReads, 1, 'two misses judged on one read');
});

test('an unknown scan state fails open: the miss is believed, as before', async () => {
  fake.scan = 'error';
  fake.script.set('noscan1', ['ph']);
  const r = await get('/cover/noscan1');
  assert.equal(r.cache, 'public, max-age=30');
  assert.equal(r.missingHeader, '1');
  assert.equal(fake.scanReads, 1);
});

test('a scan read slower than its wait never holds the cover: the miss is believed', async (t) => {
  // The wait runs at 200 ms here; the production 2 s is pinned on its own.
  assert.equal(SCAN_READ_WAIT_MS, 2_000);
  const waitMs = 200;
  coverScan._setScanReadWaitForTests(waitMs);
  t.after(() => coverScan._setScanReadWaitForTests(null));
  fake.scan = { scanning: true };
  fake.scanDelayMs = waitMs + 1_000;
  fake.script.set('slowscan1', ['ph']);
  const t0 = Date.now();
  const r = await get('/cover/slowscan1');
  const took = Date.now() - t0;
  assert.ok(took < waitMs + 900, `answered in ${took} ms`);
  assert.equal(r.cache, 'public, max-age=30', 'unknown in time: believed');
});

test('concurrent asks for one id share one fetch, and each gets the whole picture', async () => {
  fake.delayMs = 50;
  const first = get('/cover/shared1');
  await new Promise(resolve => setTimeout(resolve, 20)); // joins the fetch already under way
  const all = await Promise.all([first, ...[1, 2, 3].map(() => get('/cover/shared1'))]);
  for (const r of all) {
    assert.equal(r.status, 200);
    assert.equal(r.body.length, img('shared1').length, 'no participant gets an empty or cut body');
    assert.ok(r.body.equals(img('shared1')));
    assert.equal(r.cache, 'public, max-age=86400, immutable');
  }
  assert.equal(askedFor('shared1'), 1);
  const cached = await get('/cover/shared1');
  assert.ok(cached.body.equals(img('shared1')), 'the shared buffer is intact after being sent');
});

test('an empty octet-stream answer (seen during a scan) is a miss, never art kept a day', async () => {
  fake.script.set('empty1', ['empty']);
  const r = await get('/cover/empty1');
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 0);
  assert.equal(r.cache, 'public, max-age=30', 'never immutable');
  assert.equal(r.missingHeader, '1', 'the player asks again');
  assert.equal(askedFor('empty1'), 2, 'asked once more before it is believed');
});

test('an empty answer that turns into art when asked again is served as the art', async () => {
  fake.script.set('empty2', ['empty', 'art']);
  const r = await get('/cover/empty2');
  assert.ok(r.body.equals(img('empty2')));
  assert.equal(r.cache, 'public, max-age=86400, immutable');
  assert.equal(r.missingHeader, null);
});

test('an empty answer during a scan is kept by nobody; the next ask gets the art', async () => {
  fake.scan = { scanning: true, lastScan: LONG_AGO };
  fake.script.set('empty3', ['empty-jpeg', 'empty-jpeg', 'art']);
  const r = await get('/cover/empty3');
  assert.equal(r.body.length, 0);
  assert.equal(r.cache, 'no-store');
  assert.equal(r.missingHeader, '1');
  const again = await get('/cover/empty3');
  assert.ok(again.body.equals(img('empty3')), 'the LRU kept nothing');
  assert.equal(again.cache, 'public, max-age=86400, immutable');
});

test('an empty image/jpeg or a truncated tiny body is a miss too', async () => {
  fake.script.set('empty4', ['empty-jpeg']);
  fake.script.set('tiny1', ['tiny']);
  for (const id of ['empty4', 'tiny1']) {
    const r = await get(`/cover/${id}`);
    assert.equal(r.cache, 'public, max-age=30', id);
    assert.equal(r.missingHeader, '1', id);
    assert.equal(askedFor(id), 2, id);
  }
});

test('concurrent asks sharing an empty answer all get a miss, none a day of nothing', async () => {
  fake.delayMs = 50;
  fake.script.set('empty5', ['empty']);
  const all = await Promise.all([1, 2, 3].map(() => get('/cover/empty5')));
  assert.ok(all.every(r => r.cache === 'public, max-age=30' && r.missingHeader === '1'));
  assert.equal(askedFor('empty5'), 2, 'one shared fetch, asked twice');
});

test('a miss whose second ask fails is served as the miss, never a 502', async () => {
  fake.script.set('fail2', ['ph', 'fail']);
  const r = await get('/cover/fail2');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, PLACEHOLDER, 'the first answer, as sent');
  assert.equal(r.cache, 'public, max-age=30', 'a short-lived miss, never a day');
  assert.equal(r.missingHeader, '1', 'the player asks again');
  assert.equal(askedFor('fail2'), 2);
  coverScan._reset(); // the first half's read would answer for 5 s
  fake.scan = { scanning: true, lastScan: LONG_AGO };
  fake.script.set('fail3', ['empty', 'fail']);
  const s = await get('/cover/fail3');
  assert.equal(s.status, 200);
  assert.equal(s.cache, 'no-store', 'still judged against the scan');
  assert.equal(s.missingHeader, '1');
});

test('a first ask that fails is still a 502', async () => {
  fake.script.set('fail1', ['fail', 'art']);
  const r = await get('/cover/fail1');
  assert.equal(r.status, 502);
  assert.equal(askedFor('fail1'), 1, 'a failure is not a miss: no second ask');
});
