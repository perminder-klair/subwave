// lib/thumbRetry.ts: an admin cover thumbnail that failed asks again, a
// bounded number of times and never in a burst, and then shows its letter.
//
// Run: npm test -- thumbRetry

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  THUMB_RETRY_CONCURRENCY,
  THUMB_RETRY_DELAYS_MS,
  THUMB_RETRY_SLOT_MS,
  createThumbRetryStore,
  thumbLoadOk,
} from './thumbRetry';

const COVER = (id: string) => `/api/cover/${id}`;
const [SHORT, LONG] = THUMB_RETRY_DELAYS_MS as [number, number];

/** A store on a hand-driven clock. */
function harness() {
  const timers: Array<{ fn: () => void; ms: number; done: boolean }> = [];
  const store = createThumbRetryStore({
    setTimeout: (fn, ms) => {
      const t = { fn, ms, done: false };
      timers.push(t);
      return t as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: t => { (t as unknown as { done: boolean }).done = true; },
  });
  const pending = (ms?: number) => timers.filter(t => !t.done && (ms === undefined || t.ms === ms));
  /** Run every pending timer of `ms`; returns how many ran. */
  const fire = (ms: number) => {
    const due = pending(ms);
    for (const t of due) { t.done = true; t.fn(); }
    return due.length;
  };
  /** A thumbnail on screen: its current src and how often it re-rendered. */
  const mount = (url: string) => {
    const m = { renders: 0, leave: () => {} };
    m.leave = store.watch(url, () => { m.renders += 1; });
    return m;
  };
  return { store, pending, fire, mount };
}

test('the retry budget is two delays, the second past the controller\'s 30 s miss memory', () => {
  assert.equal(THUMB_RETRY_DELAYS_MS.length, 2);
  assert.ok(SHORT >= 3_000 && SHORT <= 5_000);
  assert.ok(LONG > 30_000 && LONG <= 60_000);
});

test('a thumbnail that errors shows its letter, then heals through ?r=1 after the short wait', () => {
  const h = harness();
  const url = COVER('t1');
  const m = h.mount(url);
  assert.equal(h.store.current(url), url, 'the plain cover first');

  h.store.report(url, url, false);
  assert.equal(h.store.current(url), null, 'the letter tile while it waits');
  assert.equal(h.pending(SHORT).length, 1);
  assert.equal(h.fire(SHORT - 1), 0, 'nothing sooner than the wait');

  h.fire(SHORT);
  assert.equal(h.store.current(url), `${url}?r=1`, 'a URL the browser never cached');
  h.store.report(url, `${url}?r=1`, true);
  assert.equal(h.store.current(url), `${url}?r=1`, 'the art stays');
  assert.equal(h.pending().length, 0, 'no more timers once it showed');
  assert.ok(m.renders >= 2);

  // A remount (paging back, another tab) shows the healed URL at once.
  m.leave();
  assert.equal(h.store.current(url), `${url}?r=1`);
  h.mount(url);
  assert.equal(h.store.current(url), `${url}?r=1`);
});

test('a cover that stays missing ends on the letter tile after two retries, and asks nothing more', () => {
  const h = harness();
  const url = COVER('t2');
  h.mount(url);
  const asked: string[] = [];
  const fail = () => {
    const src = h.store.current(url);
    assert.ok(src);
    asked.push(src);
    h.store.report(url, src, false);
  };
  fail();
  h.fire(SHORT);
  fail();
  assert.equal(h.store.current(url), null);
  assert.equal(h.pending(LONG).length, 1, 'the second wait is the long one');
  h.fire(LONG);
  fail();

  assert.deepEqual(asked, [url, `${url}?r=1`, `${url}?r=2`]);
  assert.equal(h.store.current(url), null, 'the letter tile for good');
  assert.equal(h.pending().length, 0, 'no retry left pending');
  // A late or repeated report changes nothing.
  h.store.report(url, `${url}?r=2`, false);
  h.store.report(url, url, false);
  assert.equal(h.pending().length, 0);
});

test('an image that decodes to 0×0 counts as a failure', () => {
  assert.equal(thumbLoadOk({ naturalWidth: 0, naturalHeight: 0 }), false);
  assert.equal(thumbLoadOk({ naturalWidth: 120, naturalHeight: 0 }), false);
  assert.equal(thumbLoadOk({ naturalWidth: 512, naturalHeight: 512 }), true);
});

test('a thumbnail in a "Load more" section heals without touching the rows above or the list', () => {
  const h = harness();
  const rows = Object.freeze([{ id: 'a' }, { id: 'b' }].map(r => Object.freeze(r)));
  const first = rows.map(r => h.mount(COVER(r.id)));
  // "Load more" appends rows; the first page stays mounted.
  const more = Object.freeze([...rows, { id: 'c' }, { id: 'd' }]);
  const added = more.slice(rows.length).map(r => h.mount(COVER(r.id)));

  h.store.report(COVER('c'), COVER('c'), false);
  h.fire(SHORT);
  h.store.report(COVER('c'), `${COVER('c')}?r=1`, true);

  assert.equal(h.store.current(COVER('c')), `${COVER('c')}?r=1`);
  assert.deepEqual(first.map(m => m.renders), [0, 0], 'the first page never re-rendered');
  assert.equal(added[1]!.renders, 0, 'nor its neighbour');
  assert.deepEqual(rows.map(r => h.store.current(COVER(r.id))), [COVER('a'), COVER('b')]);
  assert.deepEqual(more.map(r => r.id), ['a', 'b', 'c', 'd'], 'the list itself is unchanged');
});

test('no retry storm: a page of failed thumbnails retries a few at a time, each at most twice', () => {
  const h = harness();
  const urls = Array.from({ length: 50 }, (_, i) => COVER(`p${i}`));
  for (const u of urls) h.mount(u);
  for (const u of urls) h.store.report(u, u, false);

  h.fire(SHORT);
  const loading = () => urls.filter(u => h.store.current(u) !== null);
  assert.equal(loading().length, THUMB_RETRY_CONCURRENCY, 'only a few retry loads at once');

  // Each answer frees a slot for the next one in line, in order.
  let loads = 0;
  while (loading().length > 0) {
    const now = loading();
    assert.ok(now.length <= THUMB_RETRY_CONCURRENCY);
    for (const u of now) { loads += 1; h.store.report(u, h.store.current(u)!, false); }
  }
  assert.equal(loads, urls.length, 'every cover retried once in the first round');

  h.fire(LONG);
  while (loading().length > 0) {
    assert.ok(loading().length <= THUMB_RETRY_CONCURRENCY);
    for (const u of loading()) { loads += 1; h.store.report(u, h.store.current(u)!, false); }
  }
  assert.equal(loads, urls.length * THUMB_RETRY_DELAYS_MS.length, 'and once more, then never again');
  assert.equal(h.pending().filter(t => t.ms !== THUMB_RETRY_SLOT_MS).length, 0);
});

test('a retry the browser never loads gives its slot back, and a reported twice failure retries once', () => {
  const h = harness();
  const urls = [COVER('x'), COVER('y'), COVER('z')] as [string, string, string];
  for (const u of urls) h.mount(u);
  // Two rows of one track (History) report the same failure: one retry.
  h.mount(urls[0]);
  h.store.report(urls[0], urls[0], false);
  h.store.report(urls[0], urls[0], false);
  assert.equal(h.pending(SHORT).length, 1);
  h.store.report(urls[1], urls[1], false);
  h.store.report(urls[2], urls[2], false);
  h.fire(SHORT);
  assert.equal(urls.filter(u => h.store.current(u) !== null).length, THUMB_RETRY_CONCURRENCY);
  assert.equal(h.store.current(urls[2]), null, 'the third waits its turn');

  // Lazy <img>s scrolled away never answer: their slots come back.
  h.fire(THUMB_RETRY_SLOT_MS);
  assert.equal(h.store.current(urls[2]), `${urls[2]}?r=1`);
});

test('a thumbnail that unmounts stops its retry and frees its slot', () => {
  const h = harness();
  const a = h.mount(COVER('u1'));
  h.mount(COVER('u2'));
  h.mount(COVER('u3'));
  for (const id of ['u1', 'u2', 'u3']) h.store.report(COVER(id), COVER(id), false);
  h.fire(SHORT);
  assert.equal(h.store.current(COVER('u3')), null);
  a.leave();
  assert.equal(h.store.current(COVER('u3')), `${COVER('u3')}?r=1`, 'its slot went to the next in line');

  const b = h.mount(COVER('u4'));
  h.store.report(COVER('u4'), COVER('u4'), false);
  b.leave();
  assert.equal(h.pending(SHORT).length, 0, 'the wait is cancelled');
});
