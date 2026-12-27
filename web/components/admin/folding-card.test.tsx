import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Card, type CardProps } from './ui';
import { parseFold } from '../../lib/adminView';

const card = (props: CardProps) =>
  renderToStaticMarkup(createElement(Card, { title: 'Takeover', ...props }, 'BODY'));

test('a card with no fold key has no fold button', () => {
  const html = card({});
  assert.doesNotMatch(html, /<button|data-folded|data-over-fold/);
});

test('a folding card starts open unless told otherwise, and keeps its body mounted when shut', () => {
  const open = card({ foldKey: 'x' });
  assert.match(open, /aria-expanded="true"/);
  assert.doesNotMatch(open, /data-folded/);
  const shut = card({ foldKey: 'x', foldShut: true });
  assert.match(shut, /aria-expanded="false"/);
  assert.match(shut, /data-folded=""/);
  assert.match(shut, /BODY/);
});

test('a card held open by a live state has no fold, whatever it was told', () => {
  const html = card({ foldKey: 'x', foldShut: true, foldHold: true });
  assert.doesNotMatch(html, /data-folded|aria-expanded/);
});

test('the button names the body it folds', () => {
  const html = card({ foldKey: 'x' });
  const id = html.match(/aria-controls="([^"]+)"/)?.[1];
  assert.ok(id && html.includes(`id="${id}"`));
});

test('only a stored choice overrides the default', () => {
  assert.equal(parseFold('shut', false), true);
  assert.equal(parseFold('open', true), false);
  assert.equal(parseFold(null, true), true);
  assert.equal(parseFold('junk', false), false);
});
