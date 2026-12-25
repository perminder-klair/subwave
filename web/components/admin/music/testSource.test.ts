// Testing a draft source (testSource.ts): a first read is waited out, not
// reported as a dead server, and the wait ends when nobody is there for it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testSource } from './testSource';

const jf = { plugin: 'jellyfin', config: { url: ' http://jf:8096 ' }, secretsSet: [] };
const plugin = { name: 'jellyfin', label: 'Jellyfin', config: [{ key: 'url', label: 'URL', type: 'url' }] } as never;

function server(answers: unknown[]) {
  const bodies: unknown[] = [];
  return {
    bodies,
    fetch: async (_path: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      const body = answers.length > 1 ? answers.shift() : answers[0];
      if (body instanceof Error) throw body;
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    },
  };
}
const READING = { ok: false, state: 'unreachable', reading: true, readCount: 40, error: 'still reading its library' };

test('a source reading its library is asked again until it is ready', async () => {
  const s = server([READING, { ...READING, readCount: 90 }, { ok: true, state: 'healthy' }]);
  const seen: (number | null)[] = [];
  const r = await testSource(s.fetch, jf, plugin, (n) => seen.push(n), () => true, 1);
  assert.equal(r.ok, true);
  assert.deepEqual(seen, [40, 90]);
  assert.deepEqual(s.bodies[0], { plugin: 'jellyfin', config: { url: 'http://jf:8096' } });
});

test('the wait stops once the form is gone, and gives up in the end', async () => {
  const gone = server([READING]);
  await testSource(gone.fetch, jf, plugin, () => {}, () => false, 1);
  assert.equal(gone.bodies.length, 1);
  const slow = server([READING]);
  const r = await testSource(slow.fetch, jf, plugin, () => {}, () => true, 1);
  assert.equal(slow.bodies.length, 13);
  assert.match(r.error ?? '', /try again in a minute/);
});

test('a controller that cannot be reached is a failed test, not a throw', async () => {
  const s = server([new TypeError('Failed to fetch')]);
  const r = await testSource(s.fetch, jf, plugin, () => {}, () => true, 1);
  assert.equal(r.ok, false);
  assert.ok(r.error);
});
