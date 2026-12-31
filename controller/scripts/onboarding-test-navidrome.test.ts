// POST /onboarding/test-navidrome: a passed test also says how many tracks
// the server holds, when the server says, and when this login finds no music at
// all; neither fails a test.
//
// Run: `npm test -- onboarding-test-navidrome`.

import assert from 'node:assert/strict';
import { listen as listenHttp } from './test-utils/http.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-onboarding-test-navidrome-'));
process.env.STATE_DIR = stateRoot;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const express = (await import('express')).default;
const { router } = await import('../src/routes/onboarding.js');

const app = express();
app.use(express.json());
app.use(router);
const { server, url: base } = await listenHttp(app);
server.unref();

function stubNavidrome(t: test.TestContext, scan: () => Response): string[] {
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.startsWith(base)) return realFetch(url, init);
    const u = new URL(target);
    asked.push(u.pathname);
    assert.equal(u.searchParams.get('u'), 'dj');
    assert.equal(u.searchParams.get('p'), null, 'the password must never be on the query');
    if (u.pathname === '/rest/ping') {
      return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', type: 'navidrome' } });
    }
    return scan();
  }) as typeof fetch);
  return asked;
}

const probe = async () => {
  const res = await fetch(`${base}/onboarding/test-navidrome`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'http://nd.test:4533/', user: 'dj', pass: 'secret' }),
  });
  return await res.json() as { ok: boolean; serverType?: string; tracks?: number; empty?: boolean };
};

test('a passed test carries the track count from the scan status', async (t) => {
  const asked = stubNavidrome(t, () => Response.json({ 'subsonic-response': { status: 'ok', scanStatus: { scanning: false, count: 12480 } } }));
  const r = await probe();
  assert.equal(r.ok, true);
  assert.equal(r.serverType, 'navidrome');
  assert.equal(r.tracks, 12480);
  assert.deepEqual(asked, ['/rest/ping', '/rest/getScanStatus', '/rest/getRandomSongs']);
});

test('a login that finds no music says so, without the whole server\'s count', async (t) => {
  stubNavidrome(t, () => Response.json({ 'subsonic-response': { status: 'ok', scanStatus: { scanning: false, count: 12480 }, randomSongs: {} } }));
  const r = await probe();
  assert.equal(r.ok, true);
  assert.equal(r.empty, true);
  assert.equal('tracks' in r, false);
});

test('a server that does not count, or fails the count, still passes without one', async (t) => {
  stubNavidrome(t, () => Response.json({ 'subsonic-response': { status: 'ok', scanStatus: { scanning: true } } }));
  const noCount = await probe();
  assert.equal(noCount.ok, true);
  assert.equal('tracks' in noCount, false);

  t.mock.restoreAll();
  stubNavidrome(t, () => new Response('nope', { status: 500 }));
  const failed = await probe();
  assert.equal(failed.ok, true);
  assert.equal('tracks' in failed, false);
});
