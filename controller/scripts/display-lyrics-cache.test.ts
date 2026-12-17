import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { getDisplayLyricsCached } from '../src/music/display-lyrics-cache.js';
import type { DisplayLyrics } from '../src/music/lyrics-display.js';

function document(id: string): DisplayLyrics {
  return { id, timing: 'line', lines: [{ id: '0', text: 'A line', startMs: 0 }] };
}

test('coalesces concurrent listener requests and caches one track answer', async () => {
  const songId = `cache-${randomUUID()}`;
  let resolve!: (value: DisplayLyrics) => void;
  let calls = 0;
  const load = () => {
    calls += 1;
    return new Promise<DisplayLyrics>(done => { resolve = done; });
  };

  const first = getDisplayLyricsCached(songId, load);
  const second = getDisplayLyricsCached(songId, load);
  assert.equal(calls, 1);
  resolve(document(songId));
  assert.deepEqual(await first, await second);
  assert.deepEqual(await getDisplayLyricsCached(songId, load), document(songId));
  assert.equal(calls, 1);
});

test('does not cache upstream failures', async () => {
  const songId = `failure-${randomUUID()}`;
  let calls = 0;
  let shouldFail = true;
  const load = async () => {
    calls += 1;
    if (shouldFail) throw new Error('Navidrome unavailable');
    return document(songId);
  };

  await assert.rejects(getDisplayLyricsCached(songId, load), /Navidrome unavailable/);
  shouldFail = false;
  const result = await getDisplayLyricsCached(songId, load);
  assert.equal(result?.id, songId);
  assert.equal(calls, 2);
});

test('caches a confirmed no-lyrics answer instead of repeating the lookup', async () => {
  const songId = `empty-${randomUUID()}`;
  let calls = 0;
  const load = async () => {
    calls += 1;
    return null;
  };

  assert.equal(await getDisplayLyricsCached(songId, load), null);
  assert.equal(await getDisplayLyricsCached(songId, load), null);
  assert.equal(calls, 1);
});
