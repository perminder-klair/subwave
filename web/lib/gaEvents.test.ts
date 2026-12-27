import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { gaClick, gaEvent, isGaClick } from './gaEvents';

const g = globalThis as { gtag?: unknown };
afterEach(() => {
  delete g.gtag;
});

test('without gtag.js an event is dropped quietly', () => {
  assert.doesNotThrow(() => gaEvent('stream_play'));
});

test('with gtag.js an event is sent with its name and params', () => {
  const sent: unknown[][] = [];
  g.gtag = (...args: unknown[]) => sent.push(args);
  gaEvent('setup_click', { label: 'hero' });
  assert.deepEqual(sent, [['event', 'setup_click', { label: 'hero' }]]);
});

test('a marked link carries a name the click listener accepts, and no other', () => {
  assert.equal(isGaClick(gaClick('store_click', 'ios')['data-ga']), true);
  assert.equal(isGaClick('page_view'), false);
  assert.equal(isGaClick(undefined), false);
});
