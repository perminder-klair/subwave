// A bedded link whose clock has already drifted is dropped at the drain, bed
// and all (#2525).
// Run: `npm test -- bed-link-clock`.
//
// airIntro drops a link whose clock stamp lands more than
// LINK_CLOCK_DRIFT_TOLERANCE_SEC from its real air moment (linkClockDrifted,
// #1314). A bedded link is judged that way only once its bed is on air, so a
// link already drifted when the bed was committed was dropped under the bed,
// which then aired ~30 s of instrumental with nobody talking. The observed
// case: the operator faded the track on air ~100 s early, the next pick
// drained while the following track played, and the bed was committed
// although the seam had already moved.
//
// The commit now asks the same question first, against the running order's
// forecast of when the link would air (queue/pure.ts bedLinkClockDrifted),
// never the live clock: the seam is still a track away at the drain. A
// drifted link is dropped there, not left for airIntro: airIntro would judge
// it at the item's own start, an entry cross earlier than the bedded moment,
// and a seam just inside that window would air it unbedded over the song.

import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(path.join(tmpdir(), 'subwave-bed-link-clock-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const bedPolicy = await import('../src/broadcast/bed-policy.js');
const {
  LINK_CLOCK_DRIFT_TOLERANCE_SEC,
  bedLinkClockDriftSec,
  linkClockDrifted,
} = await import('../src/broadcast/queue/pure.js');

const q = queue as any;
const realBedCatalog = q._bedCatalog;
const realBedGetPath = q._bedGetPath;
const realWriteHandoff = q._writeHandoff;

let writes: string[] = [];

beforeEach(async () => {
  queue.senderBusy = true;
  queue.upcoming = [];
  queue.history = [];
  await settings.update({ beds: { enabled: true, thresholdSec: 1 } } as never);
  writes = [];
  q._bedCatalog = async () => [{ name: 'test-bed', durationSec: 600 }];
  q._bedGetPath = async () => '/tmp/test-bed.mp3';
  q._writeHandoff = async (_file: string, uri: string) => { writes.push(uri); return true; };
});

after(async () => {
  q._bedCatalog = realBedCatalog;
  q._bedGetPath = realBedGetPath;
  q._writeHandoff = realWriteHandoff;
  queue.senderBusy = false;
  queue.upcoming = [];
  queue.current = null;
  await new Promise(resolve => setTimeout(resolve, 600));
  await removeTempDir(root);
});

// Track A on air with `leftSec` to go, B already in the mixer, and C the
// pick being drained with a long link stamped `linkClockAt`.
function stage(leftSec: number, linkClockAt: number | null, { bDuration = 155 as number | null } = {}) {
  const now = Date.now();
  queue.current = {
    track: { id: 'a', title: 'Track A', artist: 'Artist', duration: 240 },
    startedAt: new Date(now - (240 - leftSec) * 1000).toISOString(),
  } as any;
  const b = {
    track: { id: 'b', title: 'Track B', artist: 'Artist', duration: bDuration, crossSec: 5 },
    requestedBy: null, sent: true, confirmedInLiquidsoap: true, queuedAt: new Date(now).toISOString(),
  } as any;
  const c = {
    track: { id: 'c', title: 'Track C', artist: 'Artist', duration: 240 },
    requestedBy: null,
    introScript: 'A deliberately long spoken link, with enough words in it that it needs an instrumental bed under it before this incoming song starts for the listeners tonight.',
    introKind: 'link',
    introWav: '/tmp/bed-link-clock.wav',
    introAired: false,
    aiPicked: true,
    linkPrev: null,
    linkClockAt,
    sent: false,
    confirmedInLiquidsoap: false,
    queuedAt: new Date(now).toISOString(),
  } as any;
  queue.upcoming = [b, c];
  return c;
}

// When C's seam is by the running order (C's fade-start, the bed's marker),
// and when its link would air over a bed: that plus the entry cross
// onBedStarted holds the link for.
function forecastSeamMs(c: any) {
  const idx = queue.upcoming.indexOf(c);
  return Date.now() + queue.upcomingTiming()[idx].airsInSec! * 1000;
}
function entryCrossOf(c: any) {
  const idx = queue.upcoming.indexOf(c);
  return bedPolicy.entryCrossSecFor(queue.upcoming[idx - 1].track.crossSec);
}
function forecastLinkAirMs(c: any) {
  return forecastSeamMs(c) + entryCrossOf(c) * 1000;
}

function assertLinkDropped(c: any) {
  assert.equal(writes.length, 0, 'no bed reaches next.txt');
  assert.notEqual(c.bedded, true);
  assert.equal(c.bedDelaySec, undefined, 'the running order is not told of a bed');
  assert.equal(c.introScript, null, 'the link is dropped at the drain');
  assert.equal(c.introWav, null);
  assert.equal(c.linkClockAt, null);
}

test('a link stamped for a seam that has since moved 100 s gets no bed, and is dropped', async () => {
  // The issue's numbers: the stamp is the pre-fade forecast, and the fade
  // pulled the seam 100 s earlier, past the 90 s tolerance.
  const c = stage(30, null);
  c.linkClockAt = forecastLinkAirMs(c) + 100_000;
  await queue.maybePushBed(c);
  assertLinkDropped(c);
});

test('a seam that moved later is drift too', async () => {
  const c = stage(30, null);
  c.linkClockAt = forecastLinkAirMs(c) - 100_000;
  await queue.maybePushBed(c);
  assertLinkDropped(c);
});

test('a seam late by just under tolerance at its start, but past it over a bed, drops the link', async () => {
  // Judged over a bed the line airs an entry cross after the seam; judged at
  // the item's own start it does not. Declining only the bed left this line
  // to airIntro at the seam, inside tolerance there, so it aired unbedded
  // over the opening vocal the bed was wanted for.
  const c = stage(30, null);
  const entry = entryCrossOf(c);
  assert.ok(entry > 0, 'the predecessor stamps an entry cross');
  const seamMs = forecastSeamMs(c);
  c.linkClockAt = seamMs - (LINK_CLOCK_DRIFT_TOLERANCE_SEC - entry / 2) * 1000;
  assert.equal(linkClockDrifted(c.linkClockAt, seamMs), false, 'the unbedded air-time check alone would air it');
  await queue.maybePushBed(c);
  assertLinkDropped(c);
});

test('a link still on its forecast keeps its bed', async () => {
  const c = stage(30, null);
  c.linkClockAt = forecastLinkAirMs(c) + 40_000; // structural slack, inside tolerance
  await queue.maybePushBed(c);
  assert.equal(writes.length, 1, 'the bed is committed');
  assert.equal(c.bedded, true);
});

test('a link written under a clock ban is never judged on the clock', async () => {
  const c = stage(30, null);
  await queue.maybePushBed(c);
  assert.equal(writes.length, 1);
});

test('an unknown forecast is not drift: the bed goes ahead, the air-time check stays the guard', async () => {
  const c = stage(30, Date.now() - 3_600_000, { bDuration: null });
  assert.equal(queue.upcomingTiming()[1].airsInSec, null, 'the walk cannot see past B');
  await queue.maybePushBed(c);
  assert.equal(writes.length, 1);
});

test('bedLinkClockDriftSec judges the forecast air moment, not the live clock', () => {
  const now = Date.parse('2026-12-08T12:50:08.759Z');
  const tol = LINK_CLOCK_DRIFT_TOLERANCE_SEC;
  const at = { nowMs: now, airsInSec: 94, entryCrossSec: 12.5 };
  // The observed case: drained 94 s before the seam, 12.5 s entry cross, the
  // stamp 100 s past the real air moment, so the seam is 100 s early. The
  // live clock alone reads ~207 s.
  const stamp = now + (94 + 12.5 + 100) * 1000;
  assert.equal(bedLinkClockDriftSec(stamp, at), -100);
  assert.equal(bedLinkClockDriftSec(now + (94 + 12.5 - 100) * 1000, at), 100, 'a later seam is positive');
  // A stamp on its forecast is not drift, though the live clock is minutes off.
  const onTime = now + (94 + 12.5) * 1000;
  assert.equal(bedLinkClockDriftSec(onTime, at), null);
  // The tolerance edge is linkClockDrifted's, unchanged.
  assert.equal(bedLinkClockDriftSec(onTime + tol * 1000, at), null);
  assert.notEqual(bedLinkClockDriftSec(onTime + tol * 1000 + 1, at), null);
  // Unknown forecast, or no stamp: never drift.
  for (const airsInSec of [null, undefined, NaN, Infinity]) {
    assert.equal(bedLinkClockDriftSec(stamp, { ...at, airsInSec }), null, `airsInSec=${airsInSec}`);
  }
  assert.equal(bedLinkClockDriftSec(null, at), null);
});
