// The library-wide Hot Mix reads give way to a running pick, and still finish.
// Run: npm test -- slice-yielder
import assert from 'node:assert/strict';
import test from 'node:test';
import { backgroundYielder, PICK_REST_MS, setPickProbe } from '../src/util/slice-yielder.js';

async function rests(turns: number): Promise<number> {
  const pause = backgroundYielder(0);
  const from = performance.now();
  for (let i = 0; i < turns; i++) {
    assert.equal(pause.due(), true);
    await pause.now();
  }
  return performance.now() - from;
}

test('a count rests after every slice while a pick runs, and only then', async () => {
  let picking = true;
  setPickProbe(() => picking);
  // A timer may fire a millisecond early.
  assert.ok(await rests(4) >= 4 * (PICK_REST_MS - 2), 'resting');
  picking = false;
  assert.ok(await rests(4) < PICK_REST_MS, 'one turn of the event loop each');
});

test('the queue is what says a pick runs', async () => {
  const { queue } = await import('../src/broadcast/queue.js');
  queue.pickerBusy = true;
  try {
    assert.ok(await rests(2) >= 2 * (PICK_REST_MS - 2));
  } finally {
    queue.pickerBusy = false;
  }
  assert.ok(await rests(2) < PICK_REST_MS);
});
