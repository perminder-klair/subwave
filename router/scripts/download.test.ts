// Subsonic `download`: the source's original file, the same bytes `stream`
// serves (a source's stream() already hands over the stored file, and the
// router never transcodes). The admin Library download asks for it first, so
// a station on any source gets the file on its first request. It is a binary
// endpoint like `stream`: no failure answers 200, Range reaches the source and
// its 206 comes back, and the media guard refuses a text body.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { authQuery, configWith, startRouter, type RunningRouter } from './helpers.js';

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/plugins');

let r: RunningRouter;

before(async () => {
  r = await startRouter({ pluginsDir: FIXTURES });
});

after(async () => {
  await r.close();
});

async function use(sources: unknown[]): Promise<void> {
  r.writeConfig(configWith(sources));
  const resp = await r.internal('/reload', { method: 'POST' });
  assert.equal(resp.status, 200);
}

const bytes = async (resp: Response) => Buffer.from(await resp.arrayBuffer());

test('download answers the same bytes and headers as stream', async () => {
  await use([{ plugin: 'mock' }]);
  const song = (await r.rest('getRandomSongs', { size: 1 })).randomSongs.song[0];
  const dl = await fetch(`${r.base}/rest/download?${r.auth()}&id=${song.id}`);
  const st = await fetch(`${r.base}/rest/stream?${r.auth()}&id=${song.id}&format=raw`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'audio/wav');
  assert.equal(dl.headers.get('content-length'), st.headers.get('content-length'));
  const file = await bytes(dl);
  assert.equal(file.length, song.size, 'the whole file the source declares');
  assert.equal(file.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.ok(file.equals(await bytes(st)));
});

test('an unknown or missing id is a 404, never a 200 envelope', async () => {
  await use([{ plugin: 'mock' }]);
  assert.equal((await fetch(`${r.base}/rest/download?${r.auth()}&id=mock-nope`)).status, 404);
  assert.equal((await fetch(`${r.base}/rest/download?${r.auth()}`)).status, 404);
});

test('a refused login on download is a 401, as on every binary endpoint', async () => {
  await use([{ plugin: 'mock' }]);
  const resp = await fetch(`${r.base}/rest/download?${authQuery(undefined, 'wrong-password')}&id=mock-nope`);
  assert.equal(resp.status, 401);
});

test('Range reaches the source and its 206 comes back unchanged', async () => {
  await use([{ plugin: 'range-stream' }]);
  const seen = (globalThis as any).__rangeStream as { ranges: (string | null)[] };
  seen.ranges.length = 0;
  const whole = await bytes(await fetch(`${r.base}/rest/download?${r.auth()}&id=rs-r1`));
  const part = await fetch(`${r.base}/rest/download?${r.auth()}&id=rs-r1`, { headers: { Range: 'bytes=100-199' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 100-199/10000');
  assert.equal(part.headers.get('accept-ranges'), 'bytes');
  assert.ok((await bytes(part)).equals(whole.subarray(100, 200)));
  assert.deepEqual(seen.ranges, [null, 'bytes=100-199']);
});

test('the media guard refuses a text body on download too', async () => {
  await use([{ plugin: 'json-stream' }]);
  const resp = await fetch(`${r.base}/rest/download?${r.auth()}&id=js-x1`);
  assert.equal(resp.status, 502);
  const body = ((await resp.json()) as any)['subsonic-response'];
  assert.match(body.error.message, /refused a application\/json body/);
});

// fetch() unpacks a compressed body but keeps the packed length, which would
// save a file cut short.
test('a file the backend compressed regardless downloads whole', async () => {
  const plain = Buffer.alloc(50_000, 7);
  const packed = gzipSync(plain);
  const asked: (string | undefined)[] = [];
  const backend = createServer((req, res) => {
    asked.push(req.headers['accept-encoding'] as string | undefined);
    res.writeHead(200, { 'content-type': 'audio/flac', 'content-encoding': 'gzip', 'content-length': packed.length }).end(packed);
  });
  await new Promise<void>((ok) => backend.listen(0, '127.0.0.1', ok));
  try {
    await use([{ plugin: 'url-stream', config: { url: `http://127.0.0.1:${(backend.address() as AddressInfo).port}/file` } }]);
    const resp = await fetch(`${r.base}/rest/download?${r.auth()}&id=us-u1`);
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get('content-length'), null);
    assert.ok((await bytes(resp)).equals(plain));
    assert.deepEqual(asked, ['identity']);
  } finally {
    backend.closeAllConnections();
    backend.close();
  }
});
