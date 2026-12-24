import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FoldChips, foldedPositions } from './FoldChips';

const chips = (n: number) => Array.from({ length: n }, (_, i) => createElement('b', { key: `c${i}` }, `chip-${i}`));
const hiddenCount = (html: string) => html.match(/max-sm:hidden/g)?.length ?? 0;

test('pills past the limit fold', () => {
  assert.deepEqual([...foldedPositions(6, 3)], [3, 4, 5]);
  assert.deepEqual([...foldedPositions(3, 3)], []);
});

test('a lone pill past the limit is shown, not swapped for a button', () => {
  assert.deepEqual([...foldedPositions(4, 3)], []);
});

test('a selected pill past the limit stays on screen', () => {
  assert.deepEqual([...foldedPositions(7, 3, i => i === 5)], [3, 4, 6]);
});

test('every pill is in the markup and the button counts only the folded ones', () => {
  const html = renderToStaticMarkup(createElement(FoldChips, { limit: 4, noun: 'tags' }, chips(9)));
  assert.equal(html.match(/chip-\d/g)?.length, 9);
  assert.equal(hiddenCount(html), 5);
  assert.match(html, /\+5 more/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-label="Show 5 more tags"/);
});

test('a short list has no button, and empty children do not count', () => {
  const html = renderToStaticMarkup(createElement(FoldChips, { limit: 4 }, chips(3), null, false));
  assert.doesNotMatch(html, /<button/);
  assert.equal(hiddenCount(html), 0);
});
