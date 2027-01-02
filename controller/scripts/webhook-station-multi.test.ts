// In multi-station mode a webhook's `station.id` is the station this process booted,
// even after the active pointer has moved to another one: a switch writes the
// pointer first and restarts the controller afterwards.
//
// Run: `npm test -- webhook-station-multi`.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(path.join(tmpdir(), 'subwave-webhook-station-'));
const point = (id: string) => writeFileSync(path.join(root, 'stations', 'active.json'), JSON.stringify({ activeId: id }));
for (const id of ['alpha', 'beta']) mkdirSync(path.join(root, 'stations', id), { recursive: true });
point('alpha');
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const { notify } = await import('../src/broadcast/webhooks.js');

const sent: any[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
  sent.push(JSON.parse(String(init?.body)));
  return new Response('ok');
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

test('station.id is the booted station, before and after the pointer moves', async () => {
  await settings.load();
  await settings.update({ webhooks: [{ id: 'hook', url: 'http://receiver.test/', events: ['track.play'], enabled: true }] });
  notify('track.play', {});
  point('beta');
  notify('track.play', {});
  assert.deepEqual(sent.map((b) => b.station.id), ['alpha', 'alpha']);
});
