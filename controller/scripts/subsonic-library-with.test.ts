// What a connection test says is behind a login (subsonic.ts libraryWith):
// "empty" only when this login gets no song, never from a count of 0 alone.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

let scan: unknown;
let random: unknown;
let status = 200;
const server = createServer((req, res) => {
  const body = /getRandomSongs/.test(req.url ?? '') ? { randomSongs: random } : { scanStatus: scan };
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ 'subsonic-response': { status: 'ok', ...body } }));
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const target = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, user: 'u', pass: 'p' };
const { libraryWith } = await import('../src/music/subsonic.js');

test.beforeEach(() => { status = 200; });
test.after(() => new Promise<void>(resolve => server.close(() => resolve())));

test('a library with music answers its count', async () => {
  scan = { scanning: false, count: 1234 };
  random = { song: [{ id: 'a' }] };
  assert.deepEqual(await libraryWith(target), { tracks: 1234 });
});

test('a login that gets no song is empty, whatever the whole server counts', async () => {
  random = {};
  for (const count of [0, 1234, undefined]) {
    scan = { count };
    assert.deepEqual(await libraryWith(target), { empty: true });
  }
});

test('a count of 0 with a song to play is not empty', async () => {
  scan = { scanning: false, count: 0 };
  random = { song: { id: 'only one, as an object' } };
  assert.deepEqual(await libraryWith(target), {});
});

test('a server that cannot say is never called empty', async () => {
  scan = undefined;
  random = undefined;
  assert.deepEqual(await libraryWith(target), {});
  status = 500;
  random = {};
  assert.deepEqual(await libraryWith(target), {});
  assert.deepEqual(await libraryWith({ ...target, url: 'http://127.0.0.1:9' }), {});
});
