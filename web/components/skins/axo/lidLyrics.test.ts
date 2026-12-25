// The lid's words: which line has the glass at a moment, when the card has it
// back, and that whatever is sung stays inside its rows.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PublicLyricsPayload } from '@/lib/schemas.generated';
import { SIDE_SIZE, lidWords, lidWordsLayout, type LidWords } from './lidLyrics';
import { SCREEN, screenLayout } from './screen';

const song = (lines: Array<[number | null, string]>, synced = true) =>
  ({ songId: 's1', synced, lines: lines.map(([startMs, text]) => ({ startMs, text })) }) as unknown as PublicLyricsPayload;

const verse = song([
  [20_000, 'Down by the harbour wall'],
  [24_000, 'I heard the engines call'],
  [28_000, ''],
  [60_000, 'And the lights came on'],
  [64_000, 'One by one'],
]);

test('the card keeps the glass through the intro, until the first line is near', () => {
  assert.equal(lidWords(verse, 0), null);
  assert.equal(lidWords(verse, 16_000), null);
  const near = lidWords(verse, 17_000)!;
  assert.deepEqual([near.text, near.progress, near.prev, near.next], ['Down by the harbour wall', 0, '', 'I heard the engines call']);
});

test('a line comes up unlit in the place it is then sung from', () => {
  const before = lidWordsLayout(lidWords(verse, 19_000)!);
  const during = lidWordsLayout(lidWords(verse, 21_000)!);
  assert.deepEqual(during.rows.map(r => r.y), before.rows.map(r => r.y));
  assert.ok(before.rows.every(r => r.words.every(w => !w.lit)));
  const lit = during.rows.flatMap(r => r.words).map(w => w.lit);
  assert.ok(lit[0] && !lit.at(-1), 'the first words are lit, the last are still to come');
});

test('a break gives the card the glass back, and empty lines are never shown', () => {
  assert.equal(lidWords(verse, 29_000), null);
  assert.equal(lidWords(verse, 50_000), null);
  const back = lidWords(verse, 57_500)!;
  assert.equal(back.text, 'And the lights came on');
  assert.equal(back.prev, 'I heard the engines call');
  assert.equal(lidWords(verse, 25_000)!.next, 'And the lights came on');
});

test('the outro gives it back too', () => {
  assert.equal(lidWords(verse, 65_000)!.text, 'One by one');
  assert.equal(lidWords(verse, 90_000), null);
});

test('untimed lyrics, or none, never take the glass', () => {
  assert.equal(lidWords(null, 30_000), null);
  assert.equal(lidWords(song([[null, 'No clock on this one']], false), 30_000), null);
});

test('the sung line stays between its neighbours, and all of it above the bar', () => {
  const card = screenLayout({
    eyebrow: '', onAir: false, title: 'X', artist: '', detail: '', elapsed: '0:01', duration: '3:00', ratio: 0,
    foot: { kind: 'next', text: 'Y' },
  });
  const lines = ['Oh', 'And the lights came on', 'I heard the engines call across the water tonight', 'And the lights came on, one by one by one, all along the pier until the morning', 'la '.repeat(90)];
  for (const text of lines) {
    const words: LidWords = { index: 1, prev: 'Before', text, next: 'After '.repeat(20), progress: 1 };
    const L = lidWordsLayout(words);
    const first = L.rows[0]!.y, last = L.rows.at(-1)!.y;
    assert.ok(L.prev!.y - SIDE_SIZE > card.eyebrow.y, 'clear of the eyebrow');
    assert.ok(first - L.size * 0.75 > L.prev!.y, `"${text.slice(0, 20)}" runs into the line before`);
    assert.ok(last + L.size * 0.22 < L.next!.y - SIDE_SIZE * 0.75, `"${text.slice(0, 20)}" runs into the line after`);
    assert.ok(L.next!.y + 5 < card.bar.y && card.bar.y < SCREEN.y + SCREEN.h);
    if (text.length <= 100) assert.equal(L.rows.flatMap(r => r.words).map(w => w.text).join(' '), text, 'nothing sung is cut');
    assert.ok(L.rows.flatMap(r => r.words).every(w => w.lit), 'all lit once it is sung');
  }
});
