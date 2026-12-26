// Choosing a held track's successor while the track ahead of it is still
// waiting to air. A short one used to leave the held track's Stem Beats render
// only its own length: seen live, 2m15s, 75s of it left for a render that takes
// 50 to 97, while the minutes before it went by with nothing to do.
//
// Driven through the real Queue. The render and the pick are stubbed; when the
// pick is due is broadcast/drain-policy.ts `shouldPickAhead`.
// Run: `npm test -- pick-ahead`.

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { failingMusicServer } from './test-utils/http.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-pick-ahead-'));
process.env.STATE_DIR = stateRoot;
process.env.LRCLIB_URL = 'http://127.0.0.1:9';
process.env.NAVIDROME_URL = await failingMusicServer();
process.env.LIQUIDSOAP_HOST = '127.0.0.1';
process.env.LIQUIDSOAP_PORT = '1';

const settings = await import('../src/settings.js');
const { setCache } = await import('../src/settings/store.js');
const session = await import('../src/broadcast/session.js');
const { queue } = await import('../src/broadcast/queue.js');
const { config } = await import('../src/config.js');

await settings.load();
await settings.update({
  personas: settings.get().personas.map(p => ({ ...p, djMode: true })),
  audio: { wholeTrackBeatGrids: true },
  transitions: { pairDrain: true, stemMixes: true },
});
const base = settings.get();
const CROSS = base.crossfadeDuration;

const consumer = setInterval(() => rmSync(config.liquidsoap.queueFile, { force: true }), 20);
after(async () => {
  clearInterval(consumer);
  await removeTempDir(stateRoot);
});

const q = queue as any;
const realCycle = q.runPickCycle;
const track = (id: string, duration: number) => ({ id, title: id, artist: `${id} act`, duration });
let anchors: string[] = [];

beforeEach(() => {
  anchors = [];
  setCache({ ...base } as never);
  q.upcoming = [];
  q.history = [];
  q.pickerBusy = false;
  q._deadlinePickAt = 0;
  q.pickGateClosed = () => null;
  q.runPickCycle = ({ pickAnchorItem }: any) => { anchors.push(pickAnchorItem?.track.id ?? 'none'); };
});

// NOW on air with `left` seconds to go, NEXT with the mixer, TAIL held.
function stage({ left = 60, next = 135, tail = 200 } = {}) {
  q.current = { track: track('NOW', 200), startedAt: new Date(Date.now() - (200 - left) * 1000).toISOString(), source: 'ai' };
  q.upcoming = [{ track: track('NEXT', next), sent: true }, { track: track('TAIL', tail), sent: false }];
}
const change = (inSec: number) => setCache({
  ...base,
  shows: [{ id: 'hour', name: 'The Hour' }],
  scheduleOverride: { showId: 'hour', startedAt: Date.now() + inSec * 1000, expiresAt: Date.now() + 7_200_000 },
} as never);

test('a short track ahead: the successor is chosen before that track starts, and no sooner than needed', () => {
  // NEXT fades in over the end of NOW, so the tail is one crossfade nearer
  // than the two spans together.
  stage({ left: 80 + CROSS });
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, [], '215s before the tail airs is early enough to wait');
  stage({ left: 70 + CROSS });
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, ['TAIL']);
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, ['TAIL'], 'one attempt per cooldown');
});

test('a long track ahead waits for its own start, as before', () => {
  stage({ left: 60, next: 200 });
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, []);
  q.current = { track: track('NEXT', 200), startedAt: new Date().toISOString(), source: 'ai' };
  q.upcoming = [{ track: track('TAIL', 200), sent: false }];
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, ['TAIL']);
});

test('never more than one successor ahead', () => {
  stage({ left: 60 });
  q.upcoming.push({ track: track('AFTER', 200), sent: false });
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, []);
});

test('a show change the pick could reach leaves it to the ordinary deadline', () => {
  // The tail ends 60 + 135 + 200 = 395s out, plus the two-minute look-ahead.
  stage({ left: 60 });
  change(480);
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, []);
  change(560);
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, ['TAIL']);
});

// A clip into NEXT plays before NEXT's own file, and this forecast used to leave
// it out: seen live, a 96s Stem Beats mix had the pick made 254s before the held
// track aired. Every song picked early is one more a listener request waits
// behind.
const clipIntoNext = () => {
  q.current.stemBlend = { clipSec: 96, clipPath: '/x.wav', outCueSec: 190, inCueSec: 20 };
  Object.assign(q.upcoming[0], { stemSeam: true, stemCueInSec: 20, cueInSec: 20 });
};

test('a mix clip on the way to the track ahead counts', () => {
  stage({ left: 60 });
  clipIntoNext();
  // 60 left, 96 of clip and 135 - 20 of file, less the fade at each end of the clip.
  const until = q.remainingUntilItemAirs(q.upcoming[1]);
  assert.ok(Math.abs(until - (60 + 96 + 115 - 2 * CROSS)) < 1, `${until}s`);
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, []);
  stage({ left: 15 });
  clipIntoNext();
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, ['TAIL']);
});

test('a show change is judged with the mix clip counted', () => {
  // The tail ends 206 + 200s out, 526s with the look-ahead. Without the clip it
  // would seem to clear a change at 500s.
  stage({ left: 15 });
  clipIntoNext();
  change(500);
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, []);
  change(560);
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, ['TAIL']);
});

test('a bed on the way to the track ahead counts', () => {
  stage({ left: 60 });
  const plain = q.remainingUntilItemAirs(q.upcoming[1]);
  Object.assign(q.upcoming[0], { bedded: true, bedDelaySec: 12 });
  // The bed's delay, and no crossfade between the two songs either side of it.
  assert.ok(Math.abs(q.remainingUntilItemAirs(q.upcoming[1]) - plain - 12 - CROSS) < 1);
});

test('stem mixes off: nothing is picked ahead', () => {
  setCache({ ...base, transitions: { ...base.transitions, stemMixes: false } } as never);
  stage({ left: 60 });
  q.maybeDeadlinePick();
  assert.deepEqual(anchors, []);
});

test('the pick made ahead gives the render its whole budget', async () => {
  stage({ left: 60 + CROSS });
  const budgets: number[] = [];
  q._stemBlendSuits = () => false;
  q._renderBlend = async () => null;
  q._renderStemBeats = async (_out: unknown, _in: unknown, remaining: number) => { budgets.push(remaining); return null; };
  q.runPickCycle = () => { void queue.push({ track: track('AFTER', 200) as never }); };
  q.maybeDeadlinePick();
  for (let i = 0; i < 100 && !budgets.length; i++) await delay(25);
  assert.ok(budgets[0] > 190, `${budgets[0]}s before the held track airs, where its predecessor's start left 135`);
});

test('the DJ is told what the held track follows: the one waiting, not the one on air', async () => {
  stage({ left: 60 });
  await session.maybeRoll({ time: { period: 'day' } } as never);
  q.runPickCycle = realCycle;
  q.maybeDeadlinePick();
  const seen = () => JSON.stringify(session.getSession());
  for (let i = 0; i < 400 && !/Pick-cycle anchor/.test(seen()); i++) await delay(25);
  assert.match(seen(), /Pick-cycle anchor: \\"TAIL\\" by TAIL act \(after \\"NEXT\\" by NEXT act\)/);
  for (let i = 0; i < 400 && q.pickerBusy; i++) await delay(25);
});
