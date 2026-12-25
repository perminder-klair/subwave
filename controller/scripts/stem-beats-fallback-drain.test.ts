// The drain tries Stem Beats first; a pair it turns down still gets a try as a
// Stem Blend before the normal crossfade (queue.drainToLiquidsoap). Both
// renders are stubbed on the queue's own seams.
//
// Run: `npm test -- stem-beats-fallback-drain`.

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-stem-beats-fallback-'));
process.env.STATE_DIR = stateRoot;
process.env.LRCLIB_URL = 'http://127.0.0.1:9';
// No Navidrome: the pair stamps' ReplayGain lookup fails fast instead of on DNS.
process.env.NAVIDROME_URL = 'http://127.0.0.1:9';

const settings = await import('../src/settings.js');
const { updateReplacedStems } = await import('./test-utils/legacy-stems.js');
const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');

await settings.load();
await updateReplacedStems({
  personas: settings.get().personas.map(p => ({ ...p, djMode: true })),
  // This scenario requires the pair to be held until its render is planned.
  transitions: { pairDrain: true },
});

// Liquidsoap's poll: consume next.txt as it lands, so back-to-back handoffs
// don't each wait out writeHandoff's consumption window.
const consumer = setInterval(() => rmSync(config.liquidsoap.queueFile, { force: true }), 20);

const q = queue as any;

beforeEach(() => {
  q.verifyPushResolved = async () => {}; // no Liquidsoap to probe
  // W on air with 110 s left: inside the deadline-pick window.
  q.current = {
    track: { id: 'W', title: 'W', artist: 'a', duration: 300 },
    startedAt: new Date(Date.now() - 190_000).toISOString(),
  };
});

after(async () => {
  clearInterval(consumer);
  if (q._persistTimer) clearTimeout(q._persistTimer);
  if (q._recentPlaysTimer) clearTimeout(q._recentPlaysTimer);
  await removeTempDir(stateRoot);
});

const item = (id: string, artist: string) =>
  ({ track: { id, title: id, artist, duration: 240 }, sent: false, queuedAt: new Date().toISOString() });

test('a rejected Stem Beats pair still tries Regular Stem Blend', async () => {
  const previous = settings.get().transitions;
  const originalBeats = q._renderStemBeats;
  const order: string[] = [];
  await updateReplacedStems({ transitions: {
    stemsEnabled: true, stemsStyle: 'new-style', newStyleStemBeats: true, newStyleStemBlends: true,
  } });
  q._renderStemBeats = async () => { order.push('beats'); return null; };
  q._renderBlend = async () => { order.push('blend'); return null; };
  try {
    q.upcoming = [item('X', 'b'), item('Y', 'c')];
    await queue.drainToLiquidsoap();
    assert.deepEqual(order, ['beats', 'blend']);
  } finally {
    q._renderStemBeats = originalBeats;
    await updateReplacedStems({ transitions: {
      stemsEnabled: previous.stemsEnabled, stemsStyle: previous.stemsStyle,
      newStyleStemBeats: previous.newStyleStemBeats, newStyleStemBlends: previous.newStyleStemBlends,
    } });
  }
});
