// When the lit dust cover shows words and when it goes back to the card.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PublicLyricsPayload } from '@/lib/schemas.generated';
import { lidLyric } from './lidLyric';

const lyrics = (lines: Array<[number | null, string]>, synced = true) => ({
  songId: 's', synced, lines: lines.map(([startMs, text]) => ({ startMs, text })),
}) as unknown as PublicLyricsPayload;

const song = lyrics([[20_000, 'first'], [23_000, 'second'], [26_000, ''], [31_000, 'third'], [34_000, ''], [60_000, 'last']]);

test('the card has an intro, and the first line is teased before it is sung', () => {
  assert.equal(lidLyric(song, 5_000), null);
  assert.deepEqual(lidLyric(song, 18_000), { line: '', next: 'first' });
  assert.deepEqual(lidLyric(song, 20_500), { line: 'first', next: 'second' });
});

test('a short gap keeps the words up, a long one gives the card back', () => {
  assert.deepEqual(lidLyric(song, 26_500), { line: '', next: 'third' });
  assert.equal(lidLyric(song, 40_000), null);
  assert.deepEqual(lidLyric(song, 58_000), { line: '', next: 'last' });
});

test('once the next line is up it stays up until it is sung', () => {
  let up = false;
  for (let t = 34_000; t < 60_000; t += 250) {
    const now = lidLyric(song, t) != null;
    assert.ok(now || !up, `the card came back at ${t}`);
    up = now;
  }
  assert.ok(up);
});

test('untimed or missing lyrics never take the glass', () => {
  assert.equal(lidLyric(null, 1_000), null);
  assert.equal(lidLyric(lyrics([[null, 'words']], false), 1_000), null);
});
