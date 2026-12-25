// Numeric env vars. A mistyped one must warn and use its default: a NaN handed
// to setTimeout fires at once, so a typo in a timeout failed every call it was
// meant to allow more time for.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

process.env.ROUTER_OP_TIMEOUT_MS = '30s';
process.env.ROUTER_MEDIA_TIMEOUT_MS = 'abc';
process.env.ROUTER_PLUGIN_FETCH_TIMEOUT_MS = '20,000';
process.env.PORT = 'http';

const { envInt } = await import('../src/env.js');
const { PORT } = await import('../src/config.js');
const { prefixedCodec } = await import('../src/host/ids.js');
const { resolveStream } = await import('../src/host/media.js');
const { pluginFetch } = await import('../src/host/registry.js');
const { wrapPlugin } = await import('../src/host/wrap.js');

/** Slower than any timer that fires at once, far quicker than a real timeout. */
const SLOW_MS = 100;

async function slowUpstream(run: (url: string) => Promise<void>): Promise<void> {
  const server = createServer((_req, res) => {
    setTimeout(() => res.writeHead(200, { 'content-type': 'audio/mpeg' }).end('audio'), SLOW_MS);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  } finally {
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
  }
}

test('a mistyped op timeout still gives a plugin time to answer', async () => {
  const src = wrapPlugin(
    {
      song: async (id) => { await sleep(SLOW_MS); return { id, title: id }; },
      album: async () => undefined,
      artist: async () => undefined,
      genres: async () => [],
      albumList: async () => [],
      songsByGenre: async () => [],
      randomSongs: async () => [],
      search: async () => ({ artists: [], albums: [], songs: [] }),
      stream: async () => undefined,
      coverArt: async () => undefined,
    },
    { name: 'fake', label: 'Fake', codec: prefixedCodec('fake'), log: { info() {}, warn() {}, error() {} } },
  );
  assert.equal((await src.song('fake-1'))?.title, '1');
});

test('a mistyped fetch or media timeout still gives an upstream time to answer', async () => {
  await slowUpstream(async (url) => {
    assert.equal((await pluginFetch()(url)).status, 200);
    assert.equal((await resolveStream({ url }, undefined)).status, 200);
  });
});

test('a mistyped port is the default port', () => {
  assert.equal(PORT, 4534);
});

test('envInt reads whole numbers in range, and says when it does not', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const read = (value: string | undefined, opts?: { min?: number; max?: number }): number => {
    if (value === undefined) delete process.env.ROUTER_TEST_VAR;
    else process.env.ROUTER_TEST_VAR = value;
    return envInt('ROUTER_TEST_VAR', 10, opts);
  };
  assert.equal(read('45'), 45);
  assert.equal(read(' 45 '), 45);
  assert.equal(read('0', { min: 0 }), 0);
  assert.equal(read(undefined), 10);
  assert.equal(read(''), 10);
  assert.equal(read('  '), 10);
  assert.equal(warn.mock.callCount(), 0, 'a good value and an unset one are both silent');

  for (const [bad, opts] of [['abc'], ['30s'], ['1.5'], ['0'], ['-5'], ['70000', { max: 65_535 }]] as const) {
    assert.equal(read(bad, opts), 10, bad);
  }
  assert.equal(warn.mock.callCount(), 6, 'each bad value is named once');
  assert.match(String(warn.mock.calls[1]!.arguments[0]), /ROUTER_TEST_VAR="30s".*using 10/);
});
