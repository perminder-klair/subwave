// The projection DJ Doc is drawn with: which way each turn goes, and that a
// turning box only ever shows the faces turned to the viewer.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, core, facesOf, hull, lit, mul, pitchM, plane, rollM, screen, yawM, type Frame, type M3, type V3 } from './space';

const I: M3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const at0 = (m: M3): Frame => ({ m, o: [0, 0, 0] });
const near = (a: readonly number[], b: readonly number[]) =>
  a.forEach((v, i) => assert.ok(Math.abs(v - (b[i] ?? NaN)) < 1e-9, `${a} vs ${b}`));

const NOSE: V3 = [0, 0, 1];
const UP: V3 = [0, 1, 0];

test('a positive yaw faces the viewer’s right, pitch looks up, roll leans right', () => {
  near(apply(yawM(90), NOSE), [1, 0, 0]);
  near(apply(pitchM(90), NOSE), [0, 1, 0]);
  near(apply(rollM(90), UP), [1, 0, 0]);
});

test('turning keeps lengths, in any order', () => {
  const v = apply(mul(mul(yawM(37), pitchM(-21)), rollM(12)), [3, 4, 12]);
  assert.ok(Math.abs(Math.hypot(...v) - 13) < 1e-9);
});

test('the screen’s y runs down', () => {
  assert.deepEqual(screen(at0(I), [2, 5, 9]), [2, -5]);
});

test('a box shows its front head on, its back turned round, and never a hidden face', () => {
  const box = { c: [0, 0, 0] as V3, h: [5, 4, 3] as V3 };
  const sides = (m: M3) => facesOf(at0(m), box).map(f => f.side).sort();
  assert.deepEqual(sides(I), ['front']);
  assert.deepEqual(sides(yawM(180)), ['back']);
  assert.deepEqual(sides(yawM(-40)), ['front', 'right']);
  assert.deepEqual(sides(yawM(40)), ['front', 'left']);
  assert.deepEqual(sides(mul(pitchM(-13), yawM(40))), ['front', 'left', 'top']);
  for (let a = 0; a < 360; a += 7) assert.ok(sides(mul(pitchM(-13), yawM(a))).length <= 3);
});

test('a face’s matrix puts its artwork’s corner on the box’s corner', () => {
  const f = facesOf(at0(I), { c: [0, 0, 0], h: [5, 4, 3] })[0];
  assert.equal(f?.t, 'matrix(1 0 0 1 -5 -4)');
  assert.deepEqual([f?.w, f?.h], [10, 8]);
  assert.equal(plane(at0(I), [1, 2, 3], [1, 0, 0], [0, -1, 0]), 'matrix(1 0 0 1 1 -2)');
});

test('the lamp is up and to the left', () => {
  assert.ok(lit([0, 1, 0]) > lit([0, -1, 0]));
  assert.ok(lit([-1, 0, 0]) > lit([1, 0, 0]));
});

test('hull keeps only the outside, and a rounded box’s core sits inside by its radius', () => {
  assert.equal(hull([[0, 0], [4, 0], [4, 4], [0, 4], [2, 2], [2, 0]]).length, 4);
  assert.equal(core(at0(I), { c: [0, 0, 0], h: [5, 4, 3] }, 1), 'M-4 -3L4 -3L4 3L-4 3Z');
});
