import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOLD_FROM, UNFOLDED, stepFold, type Fold } from './headerFold';

const MAX = 10_000;
const run = (ys: number[], from: Fold = UNFOLDED, max = MAX) =>
  ys.reduce((s, y) => stepFold(s, y, max), from);

test('stays out near the top and folds on the way down', () => {
  assert.equal(run([40, 80, FOLD_FROM]).folded, false);
  assert.equal(run([100, 200, 300]).folded, true);
});

test('a slow scroll folds it too', () => {
  const ys = Array.from({ length: 60 }, (_, i) => 200 + i);
  assert.equal(run(ys, { folded: false, y: 200, travel: 0 }).folded, true);
});

test('a small correction upwards does not bring it back, a real one does', () => {
  const down = run([400, 800]);
  assert.equal(run([790, 775], down).folded, true);
  assert.equal(run([790, 775, 750], down).folded, false);
});

test('a jitter in place changes nothing', () => {
  const down = run([400, 800]);
  assert.equal(run([797, 800, 796, 801, 797], down).folded, true);
});

test('comes back at the foot, and the rubber band past it does not fold it', () => {
  const down = run([400, 5000]);
  assert.equal(down.folded, true);
  const foot = run([MAX], down);
  assert.equal(foot.folded, false);
  assert.equal(run([MAX + 80, MAX + 20, MAX], foot).folded, false);
});

test('the rubber band above the top never folds it', () => {
  assert.equal(run([-90, -40, 0]).folded, false);
});

test('a page too short to scroll never folds it', () => {
  assert.equal(run([0, 10], UNFOLDED, 20).folded, false);
});
