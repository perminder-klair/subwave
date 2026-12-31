// Every outbound webhook says which station sent it: `station` { id, name, url }.
// `id` and `name` are what GET /state publishes, `url` is SITE_URL. Two separate
// installs both have a null id, so `url` is what a shared receiver keys on.
// The multi-station id is frozen at import, so it has its own file
// (webhook-station-multi.test.ts).
//
// Run: `npm test -- webhook-station`.

import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';

const settings = await import('../src/settings.js');
const { fireTest, notify } = await import('../src/broadcast/webhooks.js');

// Bodies as sent. No network: notify() calls fetch before it returns.
const sent: any[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
  sent.push(JSON.parse(String(init?.body)));
  return new Response('ok');
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

const hook = { id: 'hook', url: 'http://receiver.test/', events: ['track.play' as const], enabled: true, authHeader: '' };
await settings.load();
await settings.update({ station: 'Radio One', webhooks: [hook] });

beforeEach(() => {
  sent.length = 0;
  process.env.SITE_URL = 'https://one.example.com';
});

test('an event carries the station beside its own fields', () => {
  notify('track.play', { title: 'Teardrop' });
  assert.equal(sent.length, 1);
  const { t, ...rest } = sent[0];
  assert.ok(!Number.isNaN(Date.parse(t)));
  assert.deepEqual(rest, {
    event: 'track.play',
    title: 'Teardrop',
    station: { id: null, name: 'Radio One', url: 'https://one.example.com' },
  });
});

test('the Test button sends the same station', async () => {
  assert.deepEqual(await fireTest(hook), { ok: true, status: 200 });
  assert.equal(sent[0].event, 'test');
  assert.deepEqual(sent[0].station, { id: null, name: 'Radio One', url: 'https://one.example.com' });
});

test('url loses its trailing slash, and is null when SITE_URL is unset or blank', () => {
  process.env.SITE_URL = ' https://one.example.com/ ';
  notify('track.play', {});
  process.env.SITE_URL = '  ';
  notify('track.play', {});
  delete process.env.SITE_URL;
  notify('track.play', {});
  assert.deepEqual(sent.map((b) => b.station.url), ['https://one.example.com', null, null]);
});

test('a rename shows on the next event, and url does not move', async () => {
  await settings.update({ station: 'Radio Two' });
  notify('track.play', {});
  assert.deepEqual(sent[0].station, { id: null, name: 'Radio Two', url: 'https://one.example.com' });
});

test('a blank station name sends the one GET /state falls back to', (t) => {
  const s = settings.get();
  const named = s.station;
  t.after(() => { s.station = named; });
  s.station = '';
  notify('track.play', {});
  assert.equal(sent[0].station.name, 'SUB/WAVE');
});

test("an event's own field can never replace the station", () => {
  notify('track.play', { station: 'spoofed' });
  assert.equal(sent[0].station.url, 'https://one.example.com');
});
