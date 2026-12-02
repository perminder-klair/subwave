// /cover/:id against a fake Subsonic server on a real socket: requests to the
// server go through one FIFO limiter (4 in flight), a "no art" answer is
// asked once more before it is believed, and a missing answer is cached for
// minutes, never a day.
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
const placeholder = await import('../src/music/cover-placeholder.js');
const { coverLimiter, COVER_MAX_IN_FLIGHT, COVER_QUEUE_DEADLINE_MS } = await import('../src/music/cover-limiter.js');

const img = (tag: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag.padEnd(16, '.'))]);
const PLACEHOLDER = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), Buffer.from('nd-placeholder')]);
type Kind = 'art' | 'ph' | 'err';

// Per id, the answers in order; the last one repeats.
const fake = { script: new Map<string, Kind[]>(), asked: [] as string[], inFlight: 0, peak: 0, delayMs: 0 };
const nd = await listen(async (req, res) => {
  const u = new URL(req.url || '/', 'http://x');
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
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{"subsonic-response":{"status":"failed","error":{"code":70,"message":"Artwork not found"}}}');
});
nd.server.unref();
config.navidrome.url = nd.url;

const app = express();
app.use(publicRoutes);
const { server, url: base } = await listen(app);
server.unref();
after(async () => { await removeTempDir(dir); });

const get = async (path: string) => {
  const r = await fetch(`${base}${path}`);
  return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), body: Buffer.from(await r.arrayBuffer()) };
};
const askedFor = (id: string) => fake.asked.filter(x => x === id).length;

beforeEach(() => {
  placeholder._reset();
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
  assert.equal(askedFor('art1'), 1, 'art is believed on the first answer');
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

test('art that is really missing: asked twice, never a third time, cached five minutes', async () => {
  fake.script.set('noart1', ['ph']);
  const r = await get('/cover/noart1');
  assert.deepEqual(r.body, PLACEHOLDER, 'the server placeholder, as sent');
  assert.equal(r.cache, 'public, max-age=300');
  assert.equal(askedFor('noart1'), 2);
  fake.script.set('unknown1', ['err']);
  const u = await get('/cover/unknown1');
  assert.equal(u.cache, 'public, max-age=300', 'an error document is not kept a day either');
  assert.equal(askedFor('unknown1'), 2);
});

test('the in-process cache forgets a missing answer after five minutes, and keeps art', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    fake.script.set('later1', ['ph']);
    assert.deepEqual((await get('/cover/later1')).body, PLACEHOLDER);
    fake.script.set('later1', ['art']); // the server finds the art afterwards
    assert.deepEqual((await get('/cover/later1')).body, PLACEHOLDER, 'within the TTL: from the cache');
    assert.equal(askedFor('later1'), 2, 'no new request within the TTL');
    await get('/cover/art2');
    mock.timers.tick(300_000);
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

test('a request still queued at the deadline gets 503, never cached, and never reaches the server', async () => {
  const release: Array<() => void> = [];
  const holders = Array.from({ length: COVER_MAX_IN_FLIGHT }, () =>
    coverLimiter.run(() => new Promise<void>(resolve => { release.push(resolve); })));
  try {
    const t0 = Date.now();
    const r = await get('/cover/queued1');
    assert.equal(r.status, 503);
    assert.equal(r.cache, 'no-store');
    assert.ok(Date.now() - t0 >= COVER_QUEUE_DEADLINE_MS - 100);
    assert.equal(askedFor('queued1'), 0);
  } finally {
    release.forEach(open => open());
    await Promise.all(holders);
  }
  assert.equal((await get('/cover/queued1')).status, 200, 'the next ask is served');
});
