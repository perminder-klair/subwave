// The drain tries Stem Blend first by default (transitions.stemMixFirst); a pair
// it can't mix still gets a try as Stem Beats before the normal crossfade
// (queue.drainToLiquidsoap). Both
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
const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');

await settings.load();
await settings.update({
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

// Which renders the drain asks for, in order, when Stem Blend answers BLEND.
async function rendersTried(blend: object | null, first: 'blend' | 'beats' = 'blend') {
  const previous = settings.get().transitions;
  const originals = [q._renderStemBeats, q._renderBlend];
  const order: string[] = [];
  await settings.update({ transitions: { stemMixes: true, stemMixFirst: first } });
  q._renderStemBeats = async () => { order.push('beats'); return null; };
  q._renderBlend = async () => { order.push('blend'); return blend; };
  try {
    q.upcoming = [item('X', 'b'), item('Y', 'c')];
    const [x] = q.upcoming;
    await queue.drainToLiquidsoap();
    return { order, kind: x.stemBlend?.kind };
  } finally {
    [q._renderStemBeats, q._renderBlend] = originals;
    await settings.update({ transitions: { stemMixes: previous.stemMixes, stemMixFirst: 'blend' } });
  }
}

test('a pair Stem Blend turns down is then tried as Stem Beats', async () => {
  assert.deepEqual(await rendersTried(null), { order: ['blend', 'beats'], kind: undefined });
});

test('a pair Stem Blend mixes never renders Stem Beats', async () => {
  const clipPath = path.join(stateRoot, 'blend.wav');
  assert.deepEqual(await rendersTried({ clipPath, outCueSec: 200, inCueSec: 20, clipSec: 30 }),
    { order: ['blend'], kind: 'stem-blend' });
});

// The queue as a restart recovers it: the pair is there, with no background render.
test('Stem Beats first with no background render: the drain makes it, and Stem Blend is the backup', async () => {
  const suits = q._stemBlendSuits;
  q._stemBlendSuits = () => true;
  try {
    assert.deepEqual((await rendersTried(null, 'beats')).order, ['blend', 'beats'], '110 s is too little for a whole render');
    q.current.track.duration = 480; // 290 s left
    assert.deepEqual((await rendersTried(null, 'beats')).order, ['beats', 'blend']);
    assert.deepEqual((await rendersTried(null)).order, ['blend', 'beats'], 'the default order, whatever the time');
  } finally {
    q._stemBlendSuits = suits;
  }
});
