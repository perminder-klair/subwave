// The live mic's rules (broadcast/mic-policy.ts, S20): when the station closes
// a DJ's mic by itself, and what the mixer's answers to undoing a hold mean.
//
// Run: npm test -- mic-policy

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  afterHoldCancel, micArmRequest, micCloseDue, micHoldTurn, MIC_HOLD_FILE, micOverDuck, micOverMeetsChange, micOverRefusal, MIC_TIMING,
  type MicWatch,
} from '../src/broadcast/mic-policy.js';

const T0 = 1_000_000;
const armed = (over: Partial<MicWatch> = {}): MicWatch => ({
  phase: 'armed', armedAt: T0, openedAt: null, harborReady: false, lastAudioAt: 0, lastPongAt: T0, ...over,
});
const open = (over: Partial<MicWatch> = {}): MicWatch => armed({
  phase: 'open', openedAt: T0, lastAudioAt: T0, ...over,
});

test('an armed mic waits for its change, up to the armed limit', () => {
  assert.equal(micCloseDue(armed(), T0 + 1_000), null);
  assert.equal(micCloseDue(armed({ lastPongAt: T0 + MIC_TIMING.armedMaxMs }), T0 + MIC_TIMING.armedMaxMs), null);
  assert.equal(micCloseDue(armed({ lastPongAt: T0 + MIC_TIMING.armedMaxMs }), T0 + MIC_TIMING.armedMaxMs + 1), 'expired');
});

test('a console that stops answering pings is gone, armed or open', () => {
  const late = T0 + MIC_TIMING.pongDeadlineMs + 1;
  assert.equal(micCloseDue(armed(), T0 + MIC_TIMING.pongDeadlineMs), null);
  assert.equal(micCloseDue(armed(), late), 'disconnected');
  assert.equal(micCloseDue(open({ harborReady: true, lastAudioAt: late }), late), 'disconnected');
});

test('an open mic closes on no first audio, and on audio that stops', () => {
  assert.equal(micCloseDue(open(), T0 + MIC_TIMING.firstAudioMs), null);
  assert.equal(micCloseDue(open(), T0 + MIC_TIMING.firstAudioMs + 1), 'no-audio');
  const ready = open({ harborReady: true, lastAudioAt: T0 + 1_000 });
  assert.equal(micCloseDue(ready, T0 + 1_000 + MIC_TIMING.stallMs), null);
  assert.equal(micCloseDue(ready, T0 + 1_000 + MIC_TIMING.stallMs + 1), 'audio-stopped');
});

test('the timing can be passed in', () => {
  const t = { ...MIC_TIMING, stallMs: 50 };
  assert.equal(micCloseDue(open({ harborReady: true }), T0 + 51, t), 'audio-stopped');
});

test('the mixer\'s status opens the mic on its own hold, and a hold that left the air is its limit', () => {
  assert.equal(micHoldTurn('armed', { holdOnAir: true, holdId: 'abc' }, 'abc'), 'open');
  assert.equal(micHoldTurn('armed', { holdOnAir: true, holdId: 'other' }, 'abc'), null);
  assert.equal(micHoldTurn('armed', { holdOnAir: false, holdId: '' }, 'abc'), null);
  assert.equal(micHoldTurn('open', { holdOnAir: true, holdId: 'abc' }, 'abc'), null);
  assert.equal(micHoldTurn('open', { holdOnAir: false, holdId: '' }, 'abc'), 'limit');
  assert.equal(micHoldTurn('open', { holdOnAir: true, holdId: 'other' }, 'abc'), 'limit');
});

test('a cancel the mixer could not take back is either deferred or ended, never dropped', () => {
  assert.equal(afterHoldCancel('OK'), 'cancelled');
  assert.equal(afterHoldCancel('DEFERRED'), 'deferred');
  assert.equal(afterHoldCancel('ON_AIR'), 'end');
  assert.equal(afterHoldCancel('NOT_FOUND'), 'end');
  assert.equal(afterHoldCancel(''), 'end', 'no answer: it may still be on air');
  assert.equal(afterHoldCancel('ERROR: unknown command'), 'end');
});

test('a hold file sweep matches only the names the controller writes', () => {
  assert.equal(MIC_HOLD_FILE.exec('0123456789abcdef.wav')?.[1], '0123456789abcdef');
  for (const name of ['0123456789abcdef.wav.tmp', 'notes.wav', '0123456789ABCDEF.wav', 'x0123456789abcdef.wav', '0123456789abcde.wav']) {
    assert.equal(MIC_HOLD_FILE.test(name), false, name);
  }
});

test('a talk-over closes at its limit; a break between tracks is its hold\'s to end', () => {
  const limit = 30_000;
  assert.equal(micCloseDue(open({ harborReady: true, lastAudioAt: T0 + limit - 1, lastPongAt: T0 + limit, overLimitMs: limit }), T0 + limit - 1), null);
  assert.equal(micCloseDue(open({ harborReady: true, lastAudioAt: T0 + limit, lastPongAt: T0 + limit, overLimitMs: limit }), T0 + limit), 'limit');
  assert.equal(micCloseDue(open({ harborReady: true, lastAudioAt: T0 + limit, lastPongAt: T0 + limit }), T0 + limit), null, 'no over limit: the hold ends it');
  assert.equal(micCloseDue(armed({ overLimitMs: 1 }), T0 + 10), null, 'an armed mic has not opened');
});

test('an arm is a break between tracks unless it says over: true', () => {
  assert.deepEqual(micArmRequest({}), { over: false, depth: 'normal' });
  assert.deepEqual(micArmRequest({ over: 'yes' }), { over: false, depth: 'normal' });
  assert.deepEqual(micArmRequest({ over: true, depth: 'deep' }), { over: true, depth: 'deep' });
  assert.deepEqual(micArmRequest({ over: true, depth: 0.5 }), { over: true, depth: 'normal' });
});

test('a talk-over\'s depth comes from the station\'s two ducks', () => {
  const ducks = { voice: 0.22, intro: 0.3 };
  assert.equal(micOverDuck('normal', ducks), 0.22);
  assert.equal(micOverDuck('light', ducks), 0.3);
  assert.equal(micOverDuck('deep', ducks), 0.11);
  assert.equal(micOverDuck('light', { voice: 0.4, intro: 0.3 }), 0.4, 'Light never ducks deeper than Normal');
  assert.equal(micOverDuck('normal', { voice: 1.5, intro: 0.3 }), 1, 'bounded');
});

test('a change may come under a talk-over when it is due before the limit, or unknown', () => {
  assert.equal(micOverMeetsChange(null, 180), true, 'unknown is soon');
  assert.equal(micOverMeetsChange(180, 180), true);
  assert.equal(micOverMeetsChange(181, 180), false);
});

test('a talk-over is refused over the station voice and a pause-and-talk break', () => {
  const free = { voiceBusy: false, breakCommitted: null, meetsChange: true };
  assert.equal(micOverRefusal(free), null);
  assert.equal(micOverRefusal({ ...free, voiceBusy: true }), 'speech');
  assert.equal(micOverRefusal({ ...free, breakCommitted: { releasing: false } }), 'break');
  assert.equal(micOverRefusal({ ...free, breakCommitted: { releasing: false }, meetsChange: false }), null, 'the break is past the limit');
  assert.equal(micOverRefusal({ ...free, breakCommitted: { releasing: true }, meetsChange: false }), 'break', 'on air now');
});
