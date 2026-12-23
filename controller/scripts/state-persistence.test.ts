// What a stop, a crash or a long life does to the state files:
//  - a file that will not load is kept beside the new one, never written over;
//  - saves still waiting on a debounce are written as the process exits, and a
//    store with nothing pending writes nothing (a stop before recover() has run
//    must not replace queue.json with an empty queue);
//  - listeners.jsonl keeps HISTORY_KEEP_DAYS of rows.
//
// Run: npm test -- state-persistence

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'subwave-state-persistence-'));
process.env.STATE_DIR = dir;
after(() => removeTempDir(dir));
const at = (name: string) => join(dir, name);
const json = (name: string) => JSON.parse(readFileSync(at(name), 'utf8'));
const DAY = 86_400_000;

const TORN = '{"days":[{"date":"2026-01-01","sess';
writeFileSync(at('audience.json'), TORN);
writeFileSync(at('likes.json'), TORN);
writeFileSync(at('queue.json'), '{"upcoming":["kept"]}');

const settings = await import('../src/settings.js');
await settings.load();
const audience = await import('../src/broadcast/audience.js');
const likes = await import('../src/broadcast/likes.js');
const listeners = await import('../src/broadcast/listeners.js');
const { queue } = await import('../src/broadcast/queue.js');
const { flushPendingState } = await import('../src/state-flush.js');

test('a stop with nothing pending writes nothing', () => {
  flushPendingState();
  assert.equal(readFileSync(at('queue.json'), 'utf8'), '{"upcoming":["kept"]}');
  assert.equal(readFileSync(at('audience.json'), 'utf8'), TORN);
});

test('a torn audience or likes file is set aside, not overwritten', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'setInterval', () => ({}) as NodeJS.Timeout);
  await audience.startAudienceMonitor();
  await likes.load();
  for (const name of ['audience.json', 'likes.json']) {
    const kept = readdirSync(dir).filter(f => f.startsWith(`${name}.corrupt-`));
    assert.equal(kept.length, 1, `${name} kept once`);
    assert.equal(readFileSync(at(kept[0]!), 'utf8'), TORN);
    assert.equal(existsSync(at(name)), false);
  }
});

test('saves waiting on a debounce land at exit', () => {
  audience.record({ ip: '10.0.0.1', path: '/' });
  queue.persist();
  queue.persistRecentPlays();
  flushPendingState();
  assert.equal(json('audience.json').days[0].sessions, 1);
  assert.deepEqual(json('queue.json').upcoming, []);
  assert.ok(Array.isArray(json('recent-plays.json')));
  assert.ok(json('likes.json').secret, 'the secret likes.load() minted, still on its timer');
});

test('listener history keeps its retention and nothing older', async () => {
  const now = Date.now();
  const row = (ageDays: number) => JSON.stringify({ t: new Date(now - ageDays * DAY).toISOString(), count: 2 });
  const keep = listeners.HISTORY_KEEP_DAYS;
  const file = at('listeners.jsonl');

  assert.equal(await listeners.trimHistory(now), 0, 'no file yet');

  writeFileSync(file, `${row(keep + 0.5)}\n${row(1)}\n`);
  assert.equal(await listeners.trimHistory(now), 0, 'less than a day over: left for a later pass');

  writeFileSync(file, `${row(keep + 90)}\n${row(keep + 2)}\nnot json\n${row(keep - 1)}\n${row(1)}\n`);
  assert.equal(await listeners.trimHistory(now), 3);
  assert.equal(readFileSync(file, 'utf8'), `${row(keep - 1)}\n${row(1)}\n`);
  assert.equal((await listeners.history({ since: new Date(now - 14 * DAY) })).length, 1);
});
