// Cover art fetched for a plugin (host/media.ts resolveArt): what a backend's
// refusal means, and a body that is too big or never ends.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.ROUTER_MEDIA_TIMEOUT_MS = '300';
let server: Server;
let base = '';
let sent = 0;

before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/404') return void res.writeHead(404).end();
    if (req.url === '/503') return void res.writeHead(503).end();
    res.writeHead(200, { 'content-type': 'image/jpeg' });
    if (req.url === '/ok') return void res.end(Buffer.alloc(100, 1));
    if (req.url === '/stall') return void res.write(Buffer.alloc(100, 1));
    // /huge: 40 MB, no content-length
    const chunk = Buffer.alloc(256 * 1024, 1);
    const pump = () => {
      while (sent < 40 * 1024 * 1024) {
        sent += chunk.length;
        if (!res.write(chunk)) return void res.once('drain', pump);
      }
      res.end();
    };
    pump();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => (server.closeAllConnections(), void server.close()));

const art = async (path: string) => (await import('../src/host/media.js')).resolveArt({ url: base + path });

test('no art is undefined; a failing backend throws', async () => {
  assert.equal((await art('/ok'))?.data.byteLength, 100);
  assert.equal(await art('/404'), undefined);
  await assert.rejects(art('/503'), /HTTP 503/);
});

test('an art body that stalls is given up on', { timeout: 5000 }, async () => {
  await assert.rejects(art('/stall'), /within 300ms/);
});

test('an oversized image is refused without downloading all of it', async () => {
  assert.equal(await art('/huge'), undefined);
  assert.ok(sent < 30 * 1024 * 1024, `${sent} bytes were sent`);
});

test('a compressed upstream does not pass on a length that would cut the body short', async () => {
  const { gzipSync } = await import('node:zlib');
  const plain = Buffer.alloc(50_000, 7);
  const gz = createServer((_req, res) => {
    const body = gzipSync(plain);
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-encoding': 'gzip', 'content-length': body.length }).end(body);
  });
  await new Promise<void>((ok) => gz.listen(0, '127.0.0.1', ok));
  try {
    const { resolveStream } = await import('../src/host/media.js');
    const s = await resolveStream({ url: `http://127.0.0.1:${(gz.address() as AddressInfo).port}` }, undefined);
    let got = 0;
    for await (const c of s.body!) got += c.byteLength;
    assert.equal(got, plain.length);
    assert.equal(s.headers['content-length'], undefined);
  } finally {
    gz.closeAllConnections();
    gz.close();
  }
});
