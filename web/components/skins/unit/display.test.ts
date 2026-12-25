import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayMode, displayStops, speechPageAt, speechPages } from './display';

test('a stored lyrics choice falls back to levels while the station has lyrics off', () => {
  assert.equal(displayMode('lyrics', displayStops(true)), 'lyrics');
  assert.equal(displayMode('lyrics', displayStops(false)), 'levels');
  assert.equal(displayMode('wave', displayStops(false)), 'wave');
  assert.equal(displayMode(null, displayStops(true)), 'levels');
  assert.equal(displayMode('nonsense', displayStops(true)), 'levels');
});

const LINE = 'That was Settle Down. It is a clear one outside, twenty-two degrees, windows open all over town, '
  + 'and nobody I know is asleep. Stay close!';

test('pages fit the screen and lose no words', () => {
  for (const max of [30, 66, 90]) {
    const pages = speechPages(LINE, max);
    assert.ok(pages.every(p => p.length <= max), `${max}`);
    assert.equal(pages.join(' '), LINE);
  }
});

test('a word longer than the screen gets its own page rather than vanishing', () => {
  assert.deepEqual(speechPages('ok aaaaaaaaaaaaaaaaaaaa ok', 10), ['ok', 'aaaaaaaaaaaaaaaaaaaa', 'ok']);
});

test('a line with nothing in it has no pages', () => {
  assert.deepEqual(speechPages('   ', 60), []);
  assert.equal(speechPageAt([], 0.5), 0);
});

test('pages turn by words said, first to last', () => {
  const pages = ['one two three', 'four'];
  assert.equal(speechPageAt(pages, 0), 0);
  assert.equal(speechPageAt(pages, 0.7), 0);
  assert.equal(speechPageAt(pages, 0.8), 1);
  assert.equal(speechPageAt(pages, 1), 1);
  assert.equal(speechPageAt(pages, 7), 1);
});
