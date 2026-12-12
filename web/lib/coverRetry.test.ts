// lib/coverRetry.ts: a cover that came back as "no art" is asked for again
// while it is shown, and the page's COVER changes only once a retry finds the art.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COVER_RETRY_DELAYS_MS,
  coverNeedsRetry,
  coverRetryUrl,
  createCoverRetryStore,
  maxAgeMs,
  retryDelayMs,
} from './coverRetry';

type Answer = 'art' | 'miss' | 'doubtful' | 'down' | 'offline';

function headers(h: Record<string, string>) {
  const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => lower[name.toLowerCase()] ?? null };
}

/** A fake controller answering each asked COVER from a script, and a hand-driven clock. */
function harness(script: Answer[]) {
  const asked: string[] = [];
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const store = createCoverRetryStore({
    fetch: async (url, init) => {
      assert.equal(init.method, 'HEAD');
      asked.push(url);
      const a = script.length > 1 ? script.shift()! : script[0];
      if (a === 'offline') throw new TypeError('Failed to fetch');
      if (a === 'down') return { ok: false, headers: headers({ 'Cache-Control': 'no-store' }) };
      if (a === 'art') return { ok: true, headers: headers({ 'Cache-Control': 'public, max-age=86400, immutable' }) };
      return {
        ok: true,
        headers: headers({ 'X-Cover-Missing': '1', 'Cache-Control': a === 'doubtful' ? 'no-store' : 'public, max-age=30' }),
      };
    },
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: t => { (t as unknown as { cleared: boolean }).cleared = true; },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  /** Run the next pending timer; returns its delay. */
  const fire = async () => {
    const t = timers.find(x => !x.cleared && x.fn);
    assert.ok(t, 'a retry is pending');
    const { fn, ms } = t;
    t.cleared = true;
    fn();
    await settle();
    return ms;
  };
  const pending = () => timers.filter(t => !t.cleared).length;
  return { store, asked, fire, pending, settle };
}

const COVER = 'https://radio.example/api/cover/abc';

test('the header and status say when to ask again', () => {
  assert.equal(coverNeedsRetry({ ok: true, headers: headers({ 'X-Cover-Missing': '1' }) }), true);
  assert.equal(coverNeedsRetry({ ok: true, headers: headers({}) }), false);
  assert.equal(coverNeedsRetry({ ok: false, headers: headers({}) }), true, 'a 503 queue deadline or a 502');
  assert.equal(maxAgeMs('public, max-age=30'), 30_000);
  assert.equal(maxAgeMs('no-store'), 0);
  assert.equal(maxAgeMs(null), 0);
});

test('retries back off, never sooner than the miss may be cached, and stop', () => {
  assert.deepEqual(COVER_RETRY_DELAYS_MS, [15_000, 45_000, 120_000]);
  assert.equal(retryDelayMs(1, 'no-store'), 15_000);
  assert.equal(retryDelayMs(1, 'public, max-age=30'), 30_000);
  assert.equal(retryDelayMs(2, 'public, max-age=30'), 45_000);
  assert.equal(retryDelayMs(3, null), 120_000);
  assert.equal(retryDelayMs(4, null), null);
});

test('each retry is a fresh COVER the controller ignores the query of', () => {
  assert.equal(coverRetryUrl(COVER, 0), COVER);
  assert.equal(coverRetryUrl(COVER, 2), `${COVER}?r=2`);
  assert.equal(coverRetryUrl(`${COVER}?auth=x`, 1), `${COVER}?auth=x&r=1`);
});

test('real art: one probe, no retry, the COVER unchanged', async () => {
  const h = harness(['art']);
  let changes = 0;
  h.store.watch(COVER, () => { changes++; });
  await h.settle();
  assert.deepEqual(h.asked, [COVER]);
  assert.equal(h.pending(), 0);
  assert.equal(h.store.current(COVER), COVER);
  assert.equal(changes, 0);
});

test('a miss during a scan heals on the first retry, and the page gets the retry COVER once', async () => {
  const h = harness(['doubtful', 'art']);
  let changes = 0;
  h.store.watch(COVER, () => { changes++; });
  await h.settle();
  assert.equal(h.store.current(COVER), COVER, 'the stand-in stays until art is found');
  assert.equal(await h.fire(), 15_000, 'no-store: the first back-off step');
  assert.deepEqual(h.asked, [COVER, `${COVER}?r=1`]);
  assert.equal(h.store.current(COVER), `${COVER}?r=1`);
  assert.equal(changes, 1);
  assert.equal(h.pending(), 0, 'healed: nothing more to ask');
});

test('a believed miss waits out its max-age; a cover that stays missing is asked three more times, no more', async () => {
  const h = harness(['miss']);
  h.store.watch(COVER, () => {});
  await h.settle();
  assert.equal(await h.fire(), 30_000);
  assert.equal(await h.fire(), 45_000);
  assert.equal(await h.fire(), 120_000);
  assert.equal(h.pending(), 0);
  assert.equal(h.asked.length, 4);
  assert.equal(h.store.current(COVER), COVER, 'never a retry COVER that holds no art');
});

test('a failed or refused probe is retried like a miss', async () => {
  const h = harness(['offline', 'down', 'art']);
  h.store.watch(COVER, () => {});
  await h.settle();
  await h.fire();
  await h.fire();
  assert.equal(h.store.current(COVER), `${COVER}?r=2`);
});

test('every surface showing one cover shares one probe; when none shows it, retries stop', async () => {
  const h = harness(['miss']);
  const leaveA = h.store.watch(COVER, () => {});
  const leaveB = h.store.watch(COVER, () => {});
  await h.settle();
  assert.equal(h.asked.length, 1, 'one probe for both');
  leaveA();
  assert.equal(h.pending(), 1, 'still shown by the other');
  leaveB();
  assert.equal(h.pending(), 0, 'the pending retry is cancelled');
  h.store.watch(COVER, () => {});
  await h.settle();
  assert.equal(h.asked.length, 2, 'shown again later: probed afresh');
});

test('an answer that lands after the cover left the screen changes nothing', async () => {
  const h = harness(['doubtful']);
  const leave = h.store.watch(COVER, () => {});
  leave();
  await h.settle();
  assert.equal(h.pending(), 0, 'no retry scheduled for a cover nobody shows');
});
