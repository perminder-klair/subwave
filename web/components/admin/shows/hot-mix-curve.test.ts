// The Hot Mix tempo curve editor's rules (hot-mix-curve.ts): what a drag, a
// press on the graph and a typed box do to the saved points.
//
// Run: `npm test -- hot-mix-curve`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addPoint,
  CURVE_PRESETS,
  curveTempoAt,
  movePoint,
  nextCurvePoint,
  orderPoints,
  plotPoints,
  tempoSpan,
  tempoTicks,
} from './hot-mix-curve';

const CURVE = [{ at: 0, bpm: 118 }, { at: 50, bpm: 128 }, { at: 100, bpm: 122 }];

test('only finished points are drawn, in show order, under their own index', () => {
  const typing = [{ at: '80', bpm: 126 }, { at: '', bpm: 130 }, { at: 10, bpm: '120' }, { at: 20, bpm: 300 }];
  assert.deepEqual(plotPoints(typing), [{ i: 2, at: 10, bpm: 120 }, { i: 0, at: 80, bpm: 126 }]);
  assert.deepEqual(orderPoints(typing), [typing[2], typing[0], typing[1], typing[3]], 'nothing typed is lost');
});

test('the line reads as the controller reads it: straight between points, flat past the ends', () => {
  const points = plotPoints([{ at: 20, bpm: 118 }, { at: 60, bpm: 128 }]);
  assert.equal(curveTempoAt(points, 0), 118);
  assert.equal(curveTempoAt(points, 40), 123);
  assert.equal(curveTempoAt(points, 100), 128);
  assert.equal(curveTempoAt([], 50), null);
});

test('a dragged point stays between its neighbours and inside the tempo bounds', () => {
  assert.deepEqual(movePoint(CURVE, 1, 62.4, 125.6)[1], { at: 62, bpm: 126 });
  assert.deepEqual(movePoint(CURVE, 1, 130, 500)[1], { at: 99, bpm: 220 });
  assert.deepEqual(movePoint(CURVE, 1, -5, 1)[1], { at: 1, bpm: 40 });
  assert.deepEqual(movePoint(CURVE, 0, 70, 118)[0], { at: 49, bpm: 118 });
  const shuffled = [{ at: 100, bpm: 122 }, { at: 0, bpm: 118 }, { at: 50, bpm: 128 }];
  assert.deepEqual(movePoint(shuffled, 2, 100, 128)[2], { at: 99, bpm: 128 }, 'neighbours in the show, not in the list');
  const tight = [{ at: 50, bpm: 120 }, { at: 51, bpm: 121 }, { at: 52, bpm: 122 }];
  assert.deepEqual(movePoint(tight, 1, 80, 125)[1], { at: 51, bpm: 125 }, 'no room across: only the tempo moves');
});

test('a press on the graph adds a point in order, and never on a taken position', () => {
  const added = addPoint(CURVE, 24.7, 121.2);
  assert.equal(added?.index, 1);
  assert.deepEqual(added?.curve[1], { at: 25, bpm: 121 });
  assert.equal(addPoint(CURVE, 50.3, 121), null);
  const full = Array.from({ length: 8 }, (_, i) => ({ at: i * 10, bpm: 120 }));
  assert.equal(addPoint(full, 95, 120), null);
});

test('Add point goes halfway past the last one, then into the widest gap', () => {
  assert.deepEqual(nextCurvePoint([]), { at: 0, bpm: 124 });
  assert.deepEqual(nextCurvePoint([{ at: 50, bpm: 128 }, { at: 0, bpm: 118 }]), { at: 75, bpm: 128 });
  assert.deepEqual(nextCurvePoint([{ at: '40', bpm: '120' }, { at: '', bpm: 130 }]), { at: 70, bpm: 120 }, 'a half-typed point is skipped');
  assert.deepEqual(nextCurvePoint([{ at: 0, bpm: 118 }, { at: 30, bpm: 120 }, { at: 100, bpm: 127 }]), { at: 65, bpm: 124 });
  // Pressed until the curve is full, it never lands on a point already there.
  let curve: Array<{ at: number | string; bpm: number | string }> = [];
  for (let n = 1; n <= 8; n++) {
    const { at, bpm } = nextCurvePoint(curve);
    curve = addPoint(curve, at, bpm)?.curve ?? curve;
    assert.equal(curve.length, n);
  }
});

test('the graph spans the step band, never less than 16 BPM, with round lines', () => {
  const [lo, hi] = tempoSpan(plotPoints(CURVE), 5);
  assert.ok(lo < 118 * 0.95 && hi > 128 * 1.05);
  const [a, b] = tempoSpan(plotPoints([{ at: 0, bpm: 122 }]), 1);
  assert.ok(b - a >= 16);
  assert.deepEqual(tempoTicks([112, 132]), [115, 120, 125, 130]);
});

test('every starting shape is a curve the editor can hold as it is', () => {
  for (const { curve } of CURVE_PRESETS) assert.equal(plotPoints(curve).length, curve.length);
});
