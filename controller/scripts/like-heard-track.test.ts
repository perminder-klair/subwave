// POST and GET /like for the song a listener hears, which is a buffer behind
// the live edge: a song that has just ended still takes a like, once per
// listener per airing, and one long gone does not.
//
// Run: `npm test -- like-heard-track`.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { beforeEach } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

process.env.STATE_DIR = createTempDir(path.join(tmpdir(), 'subwave-like-heard-'));
process.env.NAVIDROME_URL = 'http://127.0.0.1:1';

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const likes = await import('../src/broadcast/likes.js');
const { router } = await import('../src/routes/likes.js');
const { queue } = await import('../src/broadcast/queue.js');
await settings.update({ likes: { enabled: true, starInNavidrome: false } });

const app = express();
app.use(express.json());
app.use(router);
const server = createServer(app);
await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => r()); });
server.unref();
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

let ipn = 0;
const freshIp = () => `203.0.113.${++ipn}`;
async function like(ip: string, songId?: string) {
  const r = await fetch(`${base}/like`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(songId ? { songId } : {}),
  });
  return { status: r.status, body: await r.json() as Record<string, unknown> };
}
async function status(ip: string, songId?: string) {
  const r = await fetch(`${base}/like${songId ? `?songId=${songId}` : ''}`, { headers: { 'x-forwarded-for': ip } });
  return await r.json() as Record<string, unknown>;
}

const T0 = Date.parse('2026-12-25T18:00:00Z');
const play = (id: string, atMin = 0) => ({ track: { id, title: `Song ${id}`, artist: 'Artist' }, startedAt: new Date(T0 + atMin * 60_000).toISOString() });
type Play = ReturnType<typeof play>;
/** The live edge: what the mixer says is on, and the queue's rows. */
function air(onAirId: string, current: Play | null, history: Play[] = []) {
  Object.assign(queue, {
    getNowPlaying: async () => ({ subsonic_id: onAirId, title: `Song ${onAirId}`, artist: 'Artist', timestamp: T0 / 1000 }),
    current,
    history,
  });
}
let n = 0;
let a = '', b = '';
beforeEach(() => { a = `a${++n}`; b = `b${n}`; });

test('a song that has just ended takes the like, not the one now on air', async () => {
  air(b, play(b, 4), [play(a)]);
  const ip = freshIp();
  const r = await like(ip, a);
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.songId, r.body.title, r.body.count], [a, `Song ${a}`, 1]);
  assert.deepEqual(await status(ip, a), { enabled: true, songId: a, liked: true, count: 1 });
  assert.deepEqual(await status(ip), { enabled: true, songId: b, liked: false, count: 0 }, 'no id: the live edge, as before');
});

test('the change does not turn one airing into two', async () => {
  const ip = freshIp();
  air(a, play(a));
  assert.equal((await like(ip, a)).status, 200);
  air(b, play(b, 4), [play(a)]);
  assert.equal((await status(ip, a)).liked, true);
  const again = await likes.recordLike({ track: play(a).track, startedAt: play(a).startedAt, ip });
  assert.equal(again.duplicate, true);
});

test('the same song aired again later is likeable again', async () => {
  const ip = freshIp();
  air(a, play(a));
  await like(ip, a);
  air(a, play(a, 240));
  assert.deepEqual(await status(ip, a), { enabled: true, songId: a, liked: false, count: 1 });
});

test('the song just left is still likeable while the one on air has no row sent yet', async () => {
  air(b, play(a));
  assert.equal((await like(freshIp(), a)).body.songId, a);
});

test('the song just left is still likeable once the stream has stopped', async () => {
  air(b, play(a));
  Object.assign(queue, { getNowPlaying: async () => null });
  assert.equal((await like(freshIp(), a)).body.songId, a);
});

test('a like taken before the queue row lands still counts for that airing after it', async () => {
  const ip = freshIp();
  air(a, null);
  assert.equal((await like(ip, a)).status, 200);
  const row = { ...play(a), startedAt: new Date(T0 + 40_000).toISOString() };
  air(a, row);
  assert.deepEqual(await status(ip, a), { enabled: true, songId: a, liked: true, count: 1 });
  assert.equal((await likes.recordLike({ track: row.track, startedAt: row.startedAt, ip })).duplicate, true);
});

test('a malformed songId on the read is refused, not answered for another song', async () => {
  air(a, play(a));
  for (const q of ['songId=', `songId=${a}&songId=x`, `songId=${'x'.repeat(201)}`]) {
    assert.equal((await fetch(`${base}/like?${q}`)).status, 400, q.slice(0, 30));
  }
});

test('a song on air with no queue row is likeable', async () => {
  air(a, null);
  assert.equal((await like(freshIp(), a)).body.title, `Song ${a}`);
});

test('a song long gone is refused, with the one on now, and reads as unliked', async () => {
  air(b, play(b, 20), [play('x1', 16), play('x2', 12), play('x3', 8), play(a)]);
  const r = await like(freshIp(), a);
  assert.equal(r.status, 409);
  assert.equal(r.body.songId, b);
  assert.deepEqual(await status(freshIp(), a), { enabled: true, songId: null, liked: false, count: 0 });
});
