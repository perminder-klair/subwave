// The health probe's three answers for a source that does not answer in time:
// a dead one is `unreachable`; one that says it is scanning is `unreachable`
// and `reading`, so the admin form waits instead of reporting a dead server.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { probe } from '../src/host/health.js';
import type { HostSource } from '../src/host/types.js';

const never = new Promise<never>(() => {});

function source(over: Record<string, unknown>, caps: Record<string, boolean>): HostSource {
  return { capabilities: { stats: true, scanStatus: false, ...caps }, stats: () => never, scanStatus: async () => null, ...over } as unknown as HostSource;
}

test('a source that answers is healthy with its counts', async () => {
  const stats = { artists: 1, albums: 2, songs: 3, genres: 0 };
  const h = await probe(source({ stats: async () => stats }, {}), 50);
  assert.equal(h.state, 'healthy');
  assert.deepEqual(h.stats, stats);
  assert.equal(h.reading, undefined);
});

test('a silent source with no scan status is plainly unreachable', async () => {
  const h = await probe(source({}, {}), 30);
  assert.equal(h.state, 'unreachable');
  assert.match(h.error ?? '', /no answer within/);
  assert.equal(h.reading, undefined);
});

test('a silent source that reports a scan is reading, with its count', async () => {
  const h = await probe(source({ scanStatus: async () => ({ scanning: true, count: 800 }) }, { scanStatus: true }), 30);
  assert.equal(h.state, 'unreachable');
  assert.equal(h.reading, true);
  assert.equal(h.readCount, 800);
  assert.match(h.error ?? '', /still reading its library \(800 tracks so far\)/);
});

test('a scan status that is not scanning, or throws, changes nothing', async () => {
  const idle = await probe(source({ scanStatus: async () => ({ scanning: false }) }, { scanStatus: true }), 30);
  assert.equal(idle.reading, undefined);
  const broken = await probe(source({ scanStatus: async () => { throw new Error('boom'); } }, { scanStatus: true }), 30);
  assert.equal(broken.reading, undefined);
  assert.match(broken.error ?? '', /no answer within/);
});

test('a source that throws is unreachable with its own error, never reading', async () => {
  const h = await probe(source({ stats: async () => { throw new Error('bad key'); }, scanStatus: async () => ({ scanning: true }) }, { scanStatus: true }), 50);
  assert.equal(h.state, 'unreachable');
  assert.equal(h.error, 'bad key');
  assert.equal(h.reading, undefined);
});
