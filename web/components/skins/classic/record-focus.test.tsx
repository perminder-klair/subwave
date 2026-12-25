// The classic skin's focus mode: which song each set of rings holds, and what
// the record does about the air.
//
// Run: npm test -- record-focus

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AT_REST,
  FADE_SEC,
  NO_RECORD,
  nextRecord,
  recordDial,
  recordHears,
  recordPace,
  recordScale,
  recordStill,
  ringTitle,
  settledRecord,
  stepRecord,
} from './recordFocus';
import { TURN } from '../../stem-dial/geometry';
import { restPulse, stepPulse } from '../levels';

const on = { playing: true, talking: false, pace: 1 };
const off = { playing: false, talking: false, pace: 1 };
/** The look of the set that is showing. */
const look = (p: typeof NO_RECORD) => (p.warm === (p.changed ? 'to' : 'from') ? 'warm' : 'cool');

test('the first song is simply there: nothing fades in when the mode opens', () => {
  const first = nextRecord(NO_RECORD, 'a', 'One');
  assert.equal(first.changed, false);
  assert.equal(recordDial(first.changed, AT_REST).dissolve, 0);
});

test('at each change the song going out keeps its name and look, and the next has the other look', () => {
  let pair = nextRecord(NO_RECORD, 'a', 'One');
  for (const [key, title] of [['b', 'Two'], ['c', 'Three'], ['d', 'Four']] as const) {
    const before = pair;
    pair = nextRecord(pair, key, title);
    assert.equal(pair.songs[0], before.songs[before.changed ? 1 : 0]);
    assert.equal(pair.songs[1], title.toUpperCase());
    assert.equal(pair.warm === 'from' ? 'warm' : 'cool', look(before));
    assert.notEqual(look(pair), look(before));
  }
});

test('the same song, or none, leaves the record as it is', () => {
  const pair = nextRecord(NO_RECORD, 'a', 'One');
  assert.equal(nextRecord(pair, 'a', 'One'), pair);
  assert.equal(nextRecord(pair, null, ''), pair);
});

test('a new song fades in over the whole record and no ring is ever thrown off', () => {
  let motion = { ...AT_REST, fade: 0 };
  let before = 0;
  for (let t = 0; t < FADE_SEC - 0.1; t += 0.05) {
    motion = stepRecord(motion, 0.05, on);
    const state = recordDial(true, motion);
    assert.ok(state.dissolve > before);
    assert.ok(Object.values(state.rings).every(ring => ring.since < -1 && ring.share === 0));
    before = state.dissolve;
  }
  // Then the new rings are the record, with nothing painted under them.
  const done = recordDial(true, stepRecord(motion, 1, on));
  assert.equal(done.dissolve, 0);
  assert.ok(Object.values(done.rings).every(ring => ring.since > 0.28 && ring.share === 0));
});

test('it turns only while tuned in, and once all is still there is nothing left to draw', () => {
  let motion = AT_REST;
  for (let i = 0; i < 100; i++) motion = stepRecord(motion, 0.05, on);
  assert.equal(motion.speed, 1);
  assert.equal(recordStill(motion, on), false);
  for (let i = 0; i < 200; i++) motion = stepRecord(motion, 0.05, off);
  assert.equal(recordStill(motion, off), true);
  assert.equal(stepRecord(motion, 0.05, off).turn, motion.turn);
});

test('the glass lights while the DJ talks, also for a listener who wants no motion', () => {
  const talking = { playing: false, talking: true, pace: 1 };
  let motion = AT_REST;
  for (let i = 0; i < 100; i++) motion = stepRecord(motion, 0.05, talking);
  assert.ok(recordDial(false, motion).voice > 0.5);
  assert.equal(recordStill(motion, talking), true);
  assert.equal(settledRecord(AT_REST, true).glass, motion.glass);
  assert.equal(settledRecord(motion, false).glass, 0);
});

test('the small print stays off the rings, unless it is the whole title', () => {
  assert.equal(ringTitle('Heroes (2017 Remaster)'), 'HEROES');
  assert.equal(ringTitle('Untitled [Live]'), 'UNTITLED');
  assert.equal(ringTitle('(Untitled)'), '(UNTITLED)');
});

test('one turn takes sixteen beats, a tempo read at double or half included, and no tempo keeps the dial\'s speed', () => {
  assert.ok(Math.abs((Math.PI * 2) / (TURN * recordPace(120)) - 8) < 1e-9);
  assert.equal(recordPace(180), recordPace(90));
  assert.equal(recordPace(50), recordPace(100));
  assert.ok(recordPace(75) < recordPace(100) && recordPace(100) < recordPace(130));
  for (const none of [null, undefined, 0, Number.NaN]) assert.equal(recordPace(none), 1);
});

test('the next song\'s pace is eased into, never jumped to', () => {
  let motion = { ...AT_REST, speed: 1 };
  const fast = { ...on, pace: 1.2 };
  motion = stepRecord(motion, 1 / 60, fast);
  assert.ok(motion.pace > 1 && motion.pace < 1.01);
  for (let i = 0; i < 200; i++) motion = stepRecord(motion, 0.05, fast);
  assert.equal(motion.pace, 1.2);
  // Standing still there is nothing to ease.
  assert.equal(stepRecord(AT_REST, 1 / 60, fast).pace, 1.2);
});

test('it swells on a low hit and lets go before the next one', () => {
  const quiet = new Uint8Array(2048).fill(60);
  const hit = Uint8Array.from(quiet, (v, i) => (i < 64 ? 220 : v));
  const pulse = restPulse();
  let most = 0;
  let least = 1;
  for (let frame = 0; frame < 600; frame++) {
    // 120 BPM at 60 frames a second: a hit of 6 frames every 30.
    stepPulse(pulse, recordHears(true, frame % 30 < 6 ? hit : quiet, 0, null), 1 / 60);
    if (frame > 300) { most = Math.max(most, pulse.kick); least = Math.min(least, pulse.kick); }
  }
  assert.ok(most > 0.6, `peak ${most}`);
  assert.ok(least < 0.15, `rest ${least}`);
  assert.equal(recordScale(0), 1);
  assert.ok(recordScale(1) <= 1.03);
});

test('no sound means no pulse, and unreadable sound pulses only at a tempo the song has', () => {
  assert.equal(recordHears(false, new Uint8Array(2048).fill(255), 0, 120).bass, 0);
  assert.equal(recordHears(true, null, 0, null).bass, 0);
  assert.ok(recordHears(true, null, 0, 120).bass > 0.4);
});
