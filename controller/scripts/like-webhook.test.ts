// The `track.like` outbound webhook: fires once per NEW like (a listener's
// POST /like that is not a duplicate, an operator's POST /likes/song/:id that
// was added), carries track.play's track fields plus `via` and `count`, never
// identifies the listener, and never delays or fails the HTTP reply.
//
// Delivery is asynchronous, so a test waits until the expected body arrives. A
// "must not fire" test sends a later sentinel like that MUST arrive, then checks
// that nothing for the subject came first. Every test sets up its own hooks and
// songs, so each passes when run alone.
//
// Run: `npm test -- like-webhook`.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-like-webhook-'));
process.env.STATE_DIR = stateRoot;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
// Navidrome write-back (likes.starInNavidrome) must never reach a real server.
process.env.NAVIDROME_URL = 'http://127.0.0.1:1';

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const { router } = await import('../src/routes/likes.js');
const { queue } = await import('../src/broadcast/queue.js');

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => r()); });
  server.unref();
  return (server.address() as any).port;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

// A receiver that records every body. `/hang/...` takes the request and never
// answers, which is what a stuck endpoint does (a refused connection fails at
// once and proves nothing about the reply waiting).
interface Hit { path: string; body: any; raw: string }
const hits: Hit[] = [];
const receiver = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    hits.push({ path: req.url ?? '', body: JSON.parse(raw), raw });
    if (!(req.url ?? '').startsWith('/hang')) res.writeHead(200).end('ok');
  });
});
const rport = await listen(receiver);
after(() => receiver.closeAllConnections());

const app = express();
app.use(express.json());
app.use(router);
const base = `http://127.0.0.1:${await listen(createServer(app))}`;

let n = 0;
const uid = (p: string) => `${p}-${++n}`;

// One hook id per test, so a test sees only its own deliveries. likes.starInNavidrome
// is off unless the test says otherwise.
async function subscribe(events: string[], { star = false, hang = false } = {}) {
  const id = uid('h');
  await settings.update({
    likes: { enabled: true, starInNavidrome: star },
    webhooks: [{ id: `${id}_x`.replace(/[^a-z0-9_]/g, '_'), url: `http://127.0.0.1:${rport}/${hang ? 'hang' : 'ok'}/${id}`, events, enabled: true }],
  });
  return { mine: () => hits.filter((h) => h.path.endsWith(`/${id}`)) };
}

// The on-air track as /like reads it: now-playing id plus the queue's own item.
function onAir(id: string, startedAt = new Date().toISOString()) {
  (queue as any).getNowPlaying = async () => ({ subsonic_id: id, title: 'Teardrop', artist: 'Massive Attack', startedAt });
  (queue as any).current = { track: { id, title: 'Teardrop', artist: 'Massive Attack', album: 'Mezzanine' } };
}

let ipn = 0;
const freshIp = () => `203.0.113.${++ipn}`;
const like = (ip: string, body: object = {}) =>
  fetch(`${base}/like`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
const opLike = (id: string, body: object = { title: 'Angel', artist: 'Massive Attack', album: 'Mezzanine' }) =>
  fetch(`${base}/likes/song/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

// Proves delivery has caught up: a later like must arrive, so anything the
// subject sent earlier would already be in the list.
async function sentinel(h: { mine: () => Hit[] }) {
  const id = uid('sentinel');
  assert.equal((await opLike(id)).status, 200);
  await until('the sentinel delivery', () => h.mine().some((x) => x.body.sourceTrackId === id));
}

test('a listener like fires track.like once, with track.play fields, via and count', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  onAir(song);
  assert.equal((await like(freshIp())).status, 200);
  await until('the delivery', () => h.mine().length >= 1);
  await sentinel(h);
  const subject = h.mine().filter((x) => x.body.sourceTrackId === song);
  assert.equal(subject.length, 1);
  const { t, ...rest } = subject[0].body;
  assert.ok(!Number.isNaN(Date.parse(t)));
  assert.deepEqual(rest, {
    event: 'track.like',
    title: 'Teardrop',
    artist: 'Massive Attack',
    album: 'Mezzanine',
    sourceTrackId: song,
    via: 'listener',
    count: 1,
  });
});

test('a second listener on the same airing fires again, with the total count', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  onAir(song, '2026-12-14T10:01:00Z');
  await like(freshIp());
  await like(freshIp());
  await until('two deliveries', () => h.mine().length >= 2);
  assert.deepEqual(h.mine().map((x) => x.body.count).sort(), [1, 2]);
});

test('a duplicate like (same listener, same airing) fires nothing', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  onAir(song, '2026-12-14T10:05:00Z');
  const ip = freshIp();
  assert.equal((await like(ip)).status, 200);
  await until('the first delivery', () => h.mine().length >= 1);
  await sleep(2100); // past the per-client cooldown, so the store, not the limiter, answers
  const r = await like(ip);
  assert.equal(((await r.json()) as any).alreadyLiked, true);
  await sentinel(h);
  assert.equal(h.mine().filter((x) => x.body.sourceTrackId === song).length, 1);
});

test('a refused like fires nothing: stale song, rate limited, nothing on air, disabled', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  onAir(song, '2026-12-14T10:10:00Z');
  const ip = freshIp();
  assert.equal((await like(ip, { songId: 'other' })).status, 409); // stale tap
  assert.equal((await like(ip)).status, 429); // inside the cooldown the stale tap spent
  (queue as any).getNowPlaying = async () => ({ title: 'Jingle' }); // no subsonic_id
  assert.equal((await like(freshIp())).status, 409);
  await settings.update({ likes: { enabled: false } });
  onAir(song, '2026-12-14T10:10:00Z');
  assert.equal((await like(freshIp())).status, 403);
  await settings.update({ likes: { enabled: true } });
  await sentinel(h);
  assert.equal(h.mine().filter((x) => x.body.sourceTrackId === song).length, 0);
});

test('an operator like fires with via operator; a repeat fires nothing', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  const r = await opLike(song);
  assert.equal(((await r.json()) as any).added, true);
  await until('the delivery', () => h.mine().length >= 1);
  const { t: _t, ...rest } = h.mine()[0].body;
  assert.deepEqual(rest, {
    event: 'track.like',
    title: 'Angel',
    artist: 'Massive Attack',
    album: 'Mezzanine',
    sourceTrackId: song,
    via: 'operator',
    count: 1,
  });
  const again = await opLike(song);
  assert.equal(((await again.json()) as any).added, false);
  await sentinel(h);
  assert.equal(h.mine().filter((x) => x.body.sourceTrackId === song).length, 1);
});

test('an unknown field is null and a missing title is "unknown"', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  await opLike(song, { artist: 'Only Artist' });
  await until('the delivery', () => h.mine().length >= 1);
  const b = h.mine()[0].body;
  assert.equal(b.title, 'unknown');
  assert.equal(b.artist, 'Only Artist');
  assert.equal(b.album, null);
  assert.equal(b.sourceTrackId, song);
});

test('an operator like with an object as album replies 200 and sends album null', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  let deep: any = {};
  for (let i = 0; i < 5000; i++) deep = { deep };
  const r = await fetch(`${base}/likes/song/${song}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // 5000 levels is valid JSON for the parser but would make JSON.stringify throw if it were forwarded.
    body: `{"title":"T","album":${JSON.stringify(deep)},"artist":{"a":1},"year":2020}`,
  });
  assert.equal(r.status, 200);
  assert.equal(((await r.json()) as any).added, true);
  await until('the delivery', () => h.mine().length >= 1);
  const b = h.mine()[0].body;
  assert.equal(b.album, null);
  assert.equal(b.artist, null);
  assert.equal(b.title, 'T');
});

test('unlike and clear fire nothing', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  await opLike(song);
  await until('the delivery', () => h.mine().length >= 1);
  await fetch(`${base}/likes/song/${song}/operator`, { method: 'DELETE' });
  await fetch(`${base}/likes/song/${song}`, { method: 'DELETE' });
  await fetch(`${base}/likes`, { method: 'DELETE' });
  await sentinel(h);
  assert.equal(h.mine().filter((x) => x.body.sourceTrackId === song).length, 1);
});

test('a hook not subscribed to track.like gets nothing, and the event fires with starInNavidrome on', async () => {
  const id = uid('pair');
  await settings.update({
    likes: { enabled: true, starInNavidrome: true },
    webhooks: [
      { id: 'sub_' + id.replace(/\W/g, '_'), url: `http://127.0.0.1:${rport}/ok/${id}-sub`, events: ['track.like'], enabled: true },
      { id: 'oth_' + id.replace(/\W/g, '_'), url: `http://127.0.0.1:${rport}/ok/${id}-other`, events: ['track.play', 'request.received'], enabled: true },
    ],
  });
  const at = (suffix: string) => hits.filter((x) => x.path.endsWith(`/${id}-${suffix}`));
  onAir(uid('song'));
  assert.equal((await like(freshIp())).status, 200);
  assert.equal((await opLike(uid('song'))).status, 200);
  await until('both deliveries to the subscribed hook', () => at('sub').length >= 2);
  assert.equal(at('other').length, 0);
});

test('a hook that never answers does not delay or change either reply', async () => {
  const h = await subscribe(['track.like'], { hang: true });
  const song = uid('song');
  onAir(song);
  const t0 = Date.now();
  const r = await like(freshIp());
  const j: any = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.ok, true);
  assert.equal(j.alreadyLiked, false);
  const o = await opLike(uid('song'));
  assert.equal(o.status, 200);
  assert.equal(((await o.json()) as any).added, true);
  assert.ok(Date.now() - t0 < 1500, 'a reply waited on the hook');
  // The hook did receive both requests, so the replies above were not skipped deliveries.
  await until('both deliveries reached the hung hook', () => h.mine().length >= 2);
});

test('nothing in the body identifies the listener', async () => {
  const h = await subscribe(['track.like']);
  onAir(uid('song'));
  const ip = '198.51.100.77';
  await like(ip);
  await until('the delivery', () => h.mine().length >= 1);
  const hit = h.mine()[0];
  assert.ok(!hit.raw.includes(ip), 'the IP leaked');
  assert.deepEqual(Object.keys(hit.body).sort(),
    ['album', 'artist', 'count', 'event', 'sourceTrackId', 't', 'title', 'via']);
});
