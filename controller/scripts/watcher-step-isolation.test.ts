// The now-playing watcher runs track starts, bed starts, the deadline pick, the
// drain and auto-return in one tick. A throw in one used to skip every step
// after it, so a fault in a track start also held back the hand-off of the next
// track. Each step fails alone, and a fault that stays is logged once a minute.
//
// Run: npm test -- watcher-step-isolation

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const dir = createTempDir(join(tmpdir(), 'subwave-watcher-steps-'));
process.env.STATE_DIR = dir;
after(() => removeTempDir(dir));
const { queue } = await import('../src/broadcast/queue.js');

test('a failing track start does not hold back the drain or auto-return', async (t) => {
  let tick!: () => Promise<void>;
  t.mock.method(globalThis, 'setInterval', (fn: () => Promise<void>) => { tick = fn; return {} as NodeJS.Timeout; });
  const warn = t.mock.method(console, 'warn', () => {});
  const ran: string[] = [];
  t.mock.method(queue, 'onTrackStarted', () => { throw new Error('boom'); });
  t.mock.method(queue, 'maybeAirJingleOverlay', async () => {});
  t.mock.method(queue, 'maybePrepareQueuedBeatGrid', async () => {});
  t.mock.method(queue, 'maybeDeadlinePick', () => { ran.push('pick'); });
  t.mock.method(queue, 'drainToLiquidsoap', async () => { ran.push('drain'); });
  t.mock.method(queue, 'maybeAutoReturn', () => { ran.push('auto-return'); });

  queue.startWatcher();
  await tick();
  await tick();
  assert.ok(ran.filter(s => s === 'drain').length >= 2, 'the drain runs every tick');
  assert.ok(ran.includes('pick') && ran.includes('auto-return'));
  const lines = warn.mock.calls.filter(c => String(c.arguments[0]).includes('track start failed: boom'));
  assert.equal(lines.length, 1, 'the repeat is held back');
});
