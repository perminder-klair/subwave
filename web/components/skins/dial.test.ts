// The arithmetic behind the skins' knobs and faders (dial.ts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dragAxis, dragBy, keyTo, settle, takeSteps, wheelTravel, type DialRange } from './dial';

const VOLUME: DialRange = { min: 0, max: 100, step: 1, keyStep: 5, pageStep: 10 };
const ROTOR: DialRange = { step: 1 };
const wheel = (deltaX: number, deltaY: number, deltaMode = 0, shiftKey = false) =>
  ({ deltaX, deltaY, deltaMode, shiftKey });
const key = (k: string, mods: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {}) =>
  ({ key: k, ...mods }) as KeyboardEvent;

test('a value settles on a step inside the bounds, and a wheel that goes round has none', () => {
  assert.equal(settle(41.6, VOLUME), 42);
  assert.equal(settle(-9, VOLUME), 0);
  assert.equal(settle(140, VOLUME), 100);
  assert.equal(settle(-31.2, ROTOR), -31);
});

test('a drag keeps the way it set off', () => {
  assert.equal(dragAxis(-6, 4), 'x');
  assert.equal(dragAxis(2, -5), 'y');
});

test('a drag that overshoots an end turns back at once', () => {
  let v = dragBy(90, 400, 2, VOLUME);
  assert.equal(v, 100);
  v = dragBy(v, -10, 2, VOLUME);
  assert.equal(v, 95);
});

test('slow drags add up below a step', () => {
  let v = 50;
  for (let i = 0; i < 10; i++) v = dragBy(v, 1, 2, VOLUME);
  assert.equal(settle(v, VOLUME), 55);
});

test('the wheel reads away and right as more, in pixels or lines', () => {
  assert.equal(wheelTravel(wheel(0, -100)), 100);
  assert.equal(wheelTravel(wheel(40, 3)), 40);
  assert.equal(wheelTravel(wheel(0, 3, 1)), -99, 'a Firefox notch is about a Chrome one');
  assert.equal(wheelTravel(wheel(100, 0, 0, true)), -100, 'Shift turns a wheel sideways, not round');
});

test('a mouse notch and a touchpad glide of the same length turn it the same', () => {
  const notch = takeSteps(0, 100, 20);
  assert.deepEqual(notch, { steps: 5, rest: 0 });
  let rest = 0;
  let steps = 0;
  for (let i = 0; i < 25; i++) {
    const t = takeSteps(rest, 4, 20);
    rest = t.rest;
    steps += t.steps;
  }
  assert.equal(steps, 5);
});

test('turning the wheel back starts afresh', () => {
  assert.deepEqual(takeSteps(18, -4, 20), { steps: 0, rest: -4 });
});

test('the keys', () => {
  assert.equal(keyTo(50, key('ArrowUp'), VOLUME), 55);
  assert.equal(keyTo(50, key('ArrowRight'), VOLUME), 55);
  assert.equal(keyTo(62, key('ArrowUp'), VOLUME), 65, 'off the grid lands on it');
  assert.equal(keyTo(50, key('ArrowLeft', { shiftKey: true }), VOLUME), 40);
  assert.equal(keyTo(97, key('PageUp'), VOLUME), 100);
  assert.equal(keyTo(50, key('Home'), VOLUME), 0);
  assert.equal(keyTo(50, key('End'), VOLUME), 100);
  assert.equal(keyTo(50, key('m'), VOLUME), null);
  assert.equal(keyTo(50, key('ArrowUp', { metaKey: true }), VOLUME), null, 'the browser keeps its own');
  assert.equal(keyTo(3, key('Home'), ROTOR), null, 'a wheel that goes round has no end');
  assert.equal(keyTo(25, key('ArrowUp'), ROTOR), 26);
});
