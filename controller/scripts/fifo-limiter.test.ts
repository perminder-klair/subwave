// util/fifo-limiter.ts: the cap, first-in-first-out starts, and the queue
// deadline that answers "busy" instead of hanging.
//
// Run: npm test -- fifo-limiter

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFifoLimiter, QueueTimeoutError } from '../src/util/fifo-limiter.js';

function gate() {
  let open!: () => void;
  const p = new Promise<void>(resolve => { open = resolve; });
  return { p, open };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('never more than max jobs run at once', async () => {
  const lim = createFifoLimiter({ max: 3, queueTimeoutMs: 5_000 });
  let running = 0;
  let peak = 0;
  const jobs = Array.from({ length: 10 }, (_, i) => lim.run(async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise(resolve => setTimeout(resolve, 5 + (i % 3) * 3));
    running--;
    return i;
  }));
  assert.deepEqual(await Promise.all(jobs), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(peak, 3);
  assert.equal(lim.active, 0);
  assert.equal(lim.waiting, 0);
});

test('waiting jobs start in arrival order', async () => {
  const lim = createFifoLimiter({ max: 1, queueTimeoutMs: 5_000 });
  const first = gate();
  const started: number[] = [];
  const all = [lim.run(async () => { started.push(0); await first.p; })];
  for (let i = 1; i <= 5; i++) all.push(lim.run(async () => { started.push(i); }));
  await tick();
  assert.deepEqual(started, [0]);
  assert.equal(lim.waiting, 5);
  first.open();
  await Promise.all(all);
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5]);
});

test('a job that waits past the deadline is rejected and never runs; the queue moves on', async () => {
  const lim = createFifoLimiter({ max: 1, queueTimeoutMs: 40 });
  const hold = gate();
  const holder = lim.run(() => hold.p);
  let ran = false;
  const t0 = Date.now();
  await assert.rejects(lim.run(async () => { ran = true; }), QueueTimeoutError);
  assert.ok(Date.now() - t0 >= 35, 'rejected at the deadline, not before');
  assert.equal(lim.waiting, 0, 'dropped from the queue');
  hold.open();
  await holder;
  await tick();
  assert.equal(ran, false, 'a timed-out job never starts later');
  assert.equal(await lim.run(async () => 'next'), 'next');
});

test('a started job is not cut by the deadline', async () => {
  const lim = createFifoLimiter({ max: 1, queueTimeoutMs: 20 });
  assert.equal(await lim.run(() => new Promise(resolve => setTimeout(() => resolve('slow'), 60))), 'slow');
});

test('a failing job frees its slot, thrown or rejected', async () => {
  const lim = createFifoLimiter({ max: 1, queueTimeoutMs: 1_000 });
  await assert.rejects(lim.run(async () => { throw new Error('rejected'); }), /rejected/);
  await assert.rejects(lim.run((() => { throw new Error('thrown'); }) as () => Promise<void>), /thrown/);
  assert.equal(lim.active, 0);
  assert.equal(await lim.run(async () => 'ok'), 'ok');
});
