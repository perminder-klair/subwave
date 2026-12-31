import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REST_FPS, restSlot } from './restFrames';

const drawn = (hz: number, from: number) => {
  let last = -1;
  let draws = 0;
  for (let i = 0; i < hz * 10; i++) {
    const slot = restSlot(from + (i * 1000) / hz);
    if (slot !== last) draws++;
    last = slot;
  }
  return draws / 10;
};

test('a slot is drawn once, whatever the screen runs at', () => {
  for (const hz of [60, 120, 144]) assert.ok(Math.abs(drawn(hz, 12_345.6) - REST_FPS) <= 0.2, `${hz} Hz`);
});

test('a screen slower than the pace draws every frame', () => {
  assert.ok(Math.abs(drawn(24, 0) - 24) <= 0.2);
});
