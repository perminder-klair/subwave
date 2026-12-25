// A Hot Mix show picks the held track's successor 240 s before the seam, not
// 120: a round that lands after the hard deadline costs the planned seam. Asked
// of the real Queue, so the watcher is proven to read the show on air.
// Run: `npm test -- hot-mix-pick-lead`.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-hot-mix-pick-lead-'));
process.env.STATE_DIR = root;
process.env.LIQUIDSOAP_HOST = 'hot-mix-pick-lead-mixer.invalid';

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const { queue } = await import('../src/broadcast/queue.js');

await settings.load();
const defaults = settings.get();

after(async () => {
  await new Promise(resolve => setTimeout(resolve, 650));
  await removeTempDir(root);
});

// How many picks one watcher tick starts, with the on-air track ending in
// `remainingSec` and one held track behind it.
function picksAt(remainingSec: number, hotMix: boolean): number {
  const now = Date.now();
  setCache({
    ...defaults,
    shows: [{ id: 'hour', name: 'Hour', hotMix: { enabled: hotMix } }],
    scheduleOverride: { showId: 'hour', startedAt: now - 60_000, expiresAt: now + 3_600_000 },
  } as never);
  const q = Object.create(queue);
  q.current = { track: { id: 'air', title: 'Air', artist: 'A', duration: 400 }, startedAt: new Date(now - (400 - remainingSec) * 1000).toISOString() };
  q.upcoming = [{ track: { id: 'held', title: 'Held', artist: 'H', duration: 400 }, sent: false }];
  q.pickerBusy = false;
  q.pickGateClosed = () => null;
  q.pairDrainActive = () => true;
  q._deadlinePickAt = 0;
  let picks = 0;
  q.runPickCycle = () => { picks++; };
  q.maybeDeadlinePick();
  return picks;
}

test('a Hot Mix show picks the successor from 240 s out', () => {
  assert.equal(picksAt(300, true), 0, 'not before its window');
  assert.equal(picksAt(200, true), 1);
  assert.equal(picksAt(100, true), 1);
  assert.equal(picksAt(30, true), 0, 'the hard deadline still owns the end');
});

test('any other show keeps the 120 s window', () => {
  assert.equal(picksAt(200, false), 0);
  assert.equal(picksAt(100, false), 1);
});
