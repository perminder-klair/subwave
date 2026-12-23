// Subsonic handlers against a hand-made source, where a slow or failing
// backend is easier to stage than over HTTP.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { activitySnapshot, resetActivity, trackRequest } from '../src/host/activity.js';
import { MediaError } from '../src/host/media.js';
import type { HostSource } from '../src/host/types.js';
import { handlers } from '../src/subsonic/handlers.js';

class FakeRes extends EventEmitter {
  statusCode = 200;
  body: any;
  destroyed = false;
  writableFinished = false;
  chunks: Uint8Array[] = [];
  status(n: number) { this.statusCode = n; return this; }
  setHeader() { return this; }
  json(v: any) { this.body = v['subsonic-response']; this.end(); return this; }
  write(c: Uint8Array) { this.chunks.push(c); return true; }
  end() { this.writableFinished = true; this.emit('finish'); this.emit('close'); }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('close'); } }
}

const song = { id: 'x-1', title: 'T', coverArt: 'x-al' };
async function run(endpoint: string, src: Partial<HostSource>, query: Record<string, string> = { id: 'x-1' }) {
  const req = { query: { f: 'json', ...query }, headers: {}, get: () => 'node' } as unknown as Request;
  const res = new FakeRes();
  await trackRequest(req, res as unknown as Response, endpoint, async () =>
    handlers[endpoint]!(req, res as unknown as Response, { name: 'x', label: 'X', capabilities: {}, ...src } as unknown as HostSource));
  return res;
}

test('a favourites read that hangs does not hold up the song it would decorate', async () => {
  const started = Date.now();
  const res = await run('getSong', {
    song: async () => song as any,
    starred: () => new Promise((ok) => setTimeout(() => ok(new Map()), 4000).unref()),
  });
  assert.equal(res.body.song.id, 'x-1');
  assert.ok(Date.now() - started < 2500, `took ${Date.now() - started}ms`);
});

test('favourites still decorate a song when they answer', async () => {
  const res = await run('getSong', { song: async () => song as any, starred: async () => new Map([['x-1', 'then']]) });
  assert.equal(res.body.song.starred, 'then');
});

// `stream` and `download` serve the same bytes, so a rule about one holds for both.
const MEDIA = ['stream', 'download'] as const;

for (const endpoint of MEDIA) test(`a ${endpoint} the backend breaks off is reported as that, not as the client leaving`, async () => {
  resetActivity();
  await run(endpoint, {
    stream: async () => ({
      status: 200,
      headers: {},
      body: (async function* () { yield new Uint8Array(8); throw new Error('upstream reset'); })(),
    }),
  });
  assert.equal(activitySnapshot().requests[0]!.endpoint, endpoint);
  assert.match(activitySnapshot().requests[0]!.error ?? '', /upstream reset/);
});

for (const endpoint of MEDIA) for (const [kind, fail] of [
  ['rejects', async () => { throw new Error('close failed'); }],
  ['throws', () => { throw new Error('close failed'); }],
] as const) test(`${endpoint}: a plugin body whose cleanup ${kind} does not take the process down`, async () => {
  const unhandled: unknown[] = [];
  const note = (e: unknown) => unhandled.push(e);
  process.on('unhandledRejection', note);
  try {
    const res = new FakeRes();
    const req = { query: { id: 'x-1' }, headers: {}, get: () => 'node' } as unknown as Request;
    const body = { [Symbol.asyncIterator]: () => ({
      next: async () => { res.destroy(); return { done: false as const, value: new Uint8Array(1) }; },
      return: fail,
    }) };
    await handlers[endpoint]!(req, res as unknown as Response, { name: 'x', stream: async () => ({ status: 200, headers: {}, body }) } as unknown as HostSource);
    await new Promise((ok) => setTimeout(ok, 20));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', note);
  }
});

test('art: a backend failure is an error, but the album is asked first', async () => {
  const down = async () => { throw new MediaError('upstream answered HTTP 503'); };
  assert.equal((await run('getCoverArt', { coverArt: down, song: async () => song as any })).statusCode, 502);
  const rescued = await run('getCoverArt', {
    coverArt: async (id: string) => (id === 'x-al' ? { contentType: 'image/png', data: new Uint8Array(4) } : down()),
    song: async () => song as any,
  });
  assert.equal(rescued.statusCode, 200);
  assert.equal((await run('getCoverArt', { coverArt: async () => undefined, song: async () => undefined })).statusCode, 404);
});
