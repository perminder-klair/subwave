// The `track.like` outbound webhook: fires once per NEW like (a listener's
// POST /like that is not a duplicate, an operator's POST /likes/song/:id that
// was added), carries track.play's track fields plus `via` and `count`, never
// identifies the listener, and never delays or fails the HTTP reply.
//
// Delivery is asynchronous, so a test waits until the expected body arrives. A
// "must not fire" test does not judge by what has ARRIVED: each delivery is its
// own POST on its own connection, so a stray one could land after anything the
// test waits for. It judges by what was SENT: the test wraps the global fetch
// and records every POST to the receiver the moment it is made, which is inside
// the route, before its reply (notify → postOne → fetchWithTimeout → fetch all
// run synchronously up to the network). It still waits for a later sentinel
// like and a short settle, in case a future change sends after the reply, and
// then counts both what was sent and what arrived. Every test sets up its own
// hooks and songs, so each passes when run alone.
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

// Every POST to the receiver, recorded when fetch is CALLED, not when it lands
// (see the header). Only requests to the receiver are recorded; the test's own
// calls to the app pass straight through.
interface Sent { path: string; body: Record<string, unknown> }
const sent: Sent[] = [];
const realFetch = globalThis.fetch;
const receiverOrigin = `http://127.0.0.1:${rport}`;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === receiverOrigin) sent.push({ path: url.pathname, body: JSON.parse(String(init?.body)) });
  return realFetch(input, init);
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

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
  return {
    mine: () => hits.filter((h) => h.path.endsWith(`/${id}`)),
    sent: () => sent.filter((x) => x.path.endsWith(`/${id}`)),
  };
}
type Hook = Awaited<ReturnType<typeof subscribe>>;

// The on-air track as /like reads it: now-playing id plus the queue's own item.
function onAir(id: string, startedAt = new Date().toISOString(), { artist = 'Massive Attack', album = 'Mezzanine' } = {}) {
  (queue as any).getNowPlaying = async () => ({ subsonic_id: id, title: 'Teardrop', artist, timestamp: Date.parse(startedAt) / 1000 });
  (queue as any).current = { track: { id, title: 'Teardrop', artist, album }, startedAt };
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

// How long a stray delivery gets to land after the sentinel. Loopback delivery
// takes a few ms; this only backs up the send-time count, which is the proof.
const SETTLE_MS = 300;

// The subject's requests have all been answered. A later like must be sent and
// arrive, then delivery settles, and only then are the subject's deliveries
// counted, both as sent and as arrived. The sent count alone is sound for the
// current routes (they send before they reply); the sentinel and settle also
// catch a send that a future change moves after the reply.
async function assertFired(h: Hook, song: string, n: number) {
  const id = uid('sentinel');
  assert.equal((await opLike(id)).status, 200);
  assert.ok(h.sent().some((x) => x.body.sourceTrackId === id), 'the sentinel was sent before its reply');
  await until('the sentinel delivery', () => h.mine().some((x) => x.body.sourceTrackId === id));
  await sleep(SETTLE_MS);
  assert.equal(h.sent().filter((x) => x.body.sourceTrackId === song).length, n, 'sent for the subject');
  assert.equal(h.mine().filter((x) => x.body.sourceTrackId === song).length, n, 'arrived for the subject');
}

test('a listener like fires track.like once, with track.play fields, via and count', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  onAir(song);
  assert.equal((await like(freshIp())).status, 200);
  await until('the delivery', () => h.mine().length >= 1);
  await assertFired(h, song, 1);
  const subject = h.mine().filter((x) => x.body.sourceTrackId === song);
  const { t, station: _station, ...rest } = subject[0].body;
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
  await assertFired(h, song, 1);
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
  await assertFired(h, song, 0);
});

test('an operator like fires with via operator; a repeat fires nothing', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  const r = await opLike(song);
  assert.equal(((await r.json()) as any).added, true);
  await until('the delivery', () => h.mine().length >= 1);
  const { t: _t, station: _station, ...rest } = h.mine()[0].body;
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
  await assertFired(h, song, 1);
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

test('a blank artist or album is null, as in track.play, on both routes', async () => {
  const h = await subscribe(['track.like']);
  const opSong = uid('song');
  await opLike(opSong, { title: 'Angel', artist: '', album: '' });
  const song = uid('song');
  onAir(song, undefined, { artist: '', album: '' });
  assert.equal((await like(freshIp())).status, 200);
  await until('both deliveries', () => h.mine().length >= 2);
  for (const id of [opSong, song]) {
    const b = h.mine().find((x) => x.body.sourceTrackId === id)!.body;
    assert.equal(b.artist, null, `artist for ${id}`);
    assert.equal(b.album, null, `album for ${id}`);
  }
});

test('an operator like with an object as album replies 200 and sends album null', async () => {
  const h = await subscribe(['track.like']);
  const song = uid('song');
  // 5000 levels is valid JSON for the parser but would make JSON.stringify throw
  // if it were forwarded. Built as text: stringifying such an object here would
  // throw in the test itself on Node 24's default stack.
  const deep = '{"deep":'.repeat(5000) + '{}' + '}'.repeat(5000);
  const r = await fetch(`${base}/likes/song/${song}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: `{"title":"T","album":${deep},"artist":{"a":1},"year":2020}`,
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
  await assertFired(h, song, 1);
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
  const sentTo = (suffix: string) => sent.filter((x) => x.path.endsWith(`/${id}-${suffix}`));
  onAir(uid('song'));
  assert.equal((await like(freshIp())).status, 200);
  assert.equal((await opLike(uid('song'))).status, 200);
  assert.equal(sentTo('sub').length, 2, 'both sent before their replies');
  await until('both deliveries to the subscribed hook', () => at('sub').length >= 2);
  await sleep(SETTLE_MS);
  assert.equal(sentTo('other').length, 0);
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
    ['album', 'artist', 'count', 'event', 'sourceTrackId', 'station', 't', 'title', 'via']);
});
