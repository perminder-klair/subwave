// settings.mic through the admin route (S20, #2583). GET /settings `values` is
// an allowlist, and `mic` was missing from it: DJ Behaviour hydrated the live
// mic as off at the default limit, and its next save posted `enabled: false`,
// turning the mic off and asking for a mixer restart nobody wanted.
//
// Run: `npm test -- mic-settings-route`.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir } from './test-utils/temp-dir.js';
import { coldLoadSettings } from './test-utils/settings.js';

process.env.STATE_DIR = createTempDir(join(tmpdir(), 'subwave-mic-settings-'));
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASS = 'admin-pass';

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const express = (await import('express')).default;
const { router } = await import('../src/routes/settings/core.js');

const app = express();
app.use(express.json());
app.use(router);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const authorization = `Basic ${Buffer.from('admin:admin-pass').toString('base64')}`;
after(() => server.close());

type MicValues = { enabled?: boolean; maxSeconds?: number };

async function readMic(): Promise<MicValues | undefined> {
  const res = await fetch(`${base}/settings`, { headers: { authorization } });
  assert.equal(res.status, 200);
  const body = await res.json() as { values?: { mic?: MicValues } };
  return body.values?.mic;
}

async function save(patch: Record<string, unknown>): Promise<{ requiresRestart?: boolean }> {
  const res = await fetch(`${base}/settings`, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  assert.equal(res.status, 200, await res.clone().text());
  return res.json() as Promise<{ requiresRestart?: boolean }>;
}

test('a saved mic switch and limit read back through GET /settings, across a cold load', async () => {
  await coldLoadSettings({});
  assert.deepEqual(await readMic(), { enabled: false, maxSeconds: 180 }, 'defaults read back too');

  // Both away from their defaults, so a form that fell back to them would show.
  const saved = await save({ mic: { enabled: true, maxSeconds: 240 } });
  assert.equal(saved.requiresRestart, true, 'turning the mic on needs the mixer');
  assert.deepEqual(await readMic(), { enabled: true, maxSeconds: 240 });

  setCache(null);
  await settings.load();
  assert.deepEqual(await readMic(), { enabled: true, maxSeconds: 240 }, 'after a restart');
});

test('a DJ Behaviour save built from what GET returned leaves the mic as it was', async () => {
  await save({ mic: { enabled: true, maxSeconds: 300 } });
  const read = await readMic();
  // The form posts the mic block with every DJ Behaviour save, hydrated as
  // web's settingsForm() does: a missing switch reads off, a missing limit 180.
  const mic = { enabled: read?.enabled === true, maxSeconds: read?.maxSeconds ?? 180 };
  const saved = await save({ djTalkOnlyBetweenTracks: true, mic });
  assert.equal(saved.requiresRestart, false, 'an unchanged mic asks for no restart');
  assert.deepEqual(settings.get().mic, { enabled: true, maxSeconds: 300 });
});
