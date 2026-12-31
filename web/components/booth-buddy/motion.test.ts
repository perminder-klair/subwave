// How DJ Doc turns to things: angles from page positions, springs that arrive
// and stop (the frame loop runs until they do), and spins that end facing front.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOOKS, type BuddyMood } from './looks';
import { BuddyMotion, MAX_YAW, bobSeconds, gazeTo, restPose } from './motion';

const FRONT = { yaw: 0, pitch: 0 };
/** Run until it rests; fails if it never does. */
function settle(m: BuddyMotion, limitSec = 12): number {
  for (let t = 0; t < limitSec; t += 1 / 60) if (!m.step(1 / 60)) return t;
  assert.fail(`still moving after ${limitSec}s`);
}

test('it can face either way, and up and down', () => {
  assert.ok(gazeTo(400, 0).yaw > 30);
  assert.ok(gazeTo(-400, 0).yaw < -30);
  assert.ok(gazeTo(0, -400).pitch > 0);
  assert.ok(gazeTo(0, 400).pitch < 0);
  assert.equal(gazeTo(99999, 0).yaw, MAX_YAW);
  assert.equal(gazeTo(-99999, 0).yaw, -MAX_YAW);
});

test('a sleeper’s head doesn’t follow', () => {
  assert.equal(restPose('sleepy', { yaw: 50, pitch: 10 }).yaw, 0);
  assert.equal(restPose('content', { yaw: 50, pitch: 10 }).yaw, 50);
});

test('every mood comes to rest where it is aimed, so the frame loop stops', () => {
  for (const mood of Object.keys(LOOKS) as BuddyMood[]) {
    const m = new BuddyMotion('content', FRONT);
    m.aim(mood, { yaw: 40, pitch: -8 });
    settle(m, 6);
    const want = restPose(mood, { yaw: 40, pitch: -8 });
    const got = m.pose();
    assert.ok(Math.abs(got.yaw - want.yaw) < 0.6, `${mood} yaw ${got.yaw}`);
    assert.ok(Math.abs(got.pitch - want.pitch) < 0.6, `${mood} pitch ${got.pitch}`);
    assert.ok(Math.abs(got.hands[1][1] - want.hands[1][1]) < 0.5, `${mood} hand`);
  }
});

test('the eyes get there before the head does', () => {
  const m = new BuddyMotion('content', FRONT);
  m.aim('content', { yaw: MAX_YAW, pitch: 0 });
  for (let i = 0; i < 6; i++) m.step(1 / 60);
  assert.ok(m.pose().eyeX > m.pose().yaw / MAX_YAW);
});

test('a slow turn by hand comes back to the front with no dizziness', () => {
  const m = new BuddyMotion('content', FRONT);
  m.hold();
  for (let i = 0; i < 40; i++) {
    m.drag(2, 1 / 30);
    m.step(1 / 60);
  }
  assert.ok(Math.abs(m.pose().turn - 80) < 1);
  m.release();
  settle(m);
  assert.equal(m.pose().turn % 360, 0);
  assert.equal(m.takeDizzy(), false);
});

test('a hard fling goes round, makes it dizzy once, and still ends facing front', () => {
  for (const dir of [1, -1]) {
    const m = new BuddyMotion('content', FRONT);
    m.hold();
    for (let i = 0; i < 12; i++) m.drag(22 * dir, 1 / 60);
    m.release();
    settle(m);
    assert.equal(m.pose().turn % 360, 0);
    assert.equal(m.takeDizzy(), true);
    assert.equal(m.takeDizzy(), false);
  }
});

test('a long frame gap doesn’t launch it', () => {
  const m = new BuddyMotion('content', FRONT);
  m.aim('content', { yaw: 50, pitch: 0 });
  m.step(30);
  assert.ok(m.pose().yaw <= 60);
});

test('the bob is octave-safe, and absent without a tempo', () => {
  assert.equal(bobSeconds(120), 1);
  assert.equal(bobSeconds(60), bobSeconds(120));
  assert.equal(bobSeconds(240), bobSeconds(120));
  assert.equal(bobSeconds(174), bobSeconds(87));
  for (const none of [null, undefined, 0, -5, NaN, Infinity]) assert.equal(bobSeconds(none), null);
});
