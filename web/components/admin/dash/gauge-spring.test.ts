import assert from 'node:assert/strict';
import { test } from 'node:test';
import { springStep, type Spring } from './gauge-spring';

/** Frames until it stops, at 60 a second. */
function settle(s: Spring, target: number, omega: number, rest: number): number {
  for (let frame = 1; frame <= 600; frame++) {
    if (!springStep(s, target, 1 / 60, omega, rest)) return frame;
  }
  return Infinity;
}

test('a needle stops, exactly on its value, so the loop driving it can end', () => {
  for (const [target, omega, rest] of [[3, 7, 0.01], [45_000, 6, 1], [100, 7, 0.01]] as const) {
    const s = { x: 0, v: 0 };
    const frames = settle(s, target, omega, rest);
    assert.ok(frames < 240, `${target}: ${frames} frames`);
    assert.deepEqual(s, { x: target, v: 0 });
  }
});

test('a needle already there does not start', () => {
  assert.equal(springStep({ x: 3, v: 0 }, 3, 1 / 60, 7, 0.01), false);
});

test('passing near the target at speed is not arriving', () => {
  assert.equal(springStep({ x: 2.999, v: 50 }, 3, 1 / 60, 7, 0.01), true);
});
