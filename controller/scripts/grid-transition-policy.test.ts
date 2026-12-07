import assert from 'node:assert/strict';
import test from 'node:test';
import { gridTransitionPolicy } from '../src/broadcast/grid-transition-policy.js';

const beatsMs = Array.from({ length: 242 }, (_, i) => 250 + i * 500);
const grid = {
  status: 'ready' as const, version: 1 as const, backend: 'beat-this-onnx' as const, model: 'small0' as const,
  modelSha256: '5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf',
  preprocessingVersion: 1 as const, durationMs: 120850,
  source: { sha256: 'd'.repeat(64), bytes: 123, complete: true as const },
  beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0),
};
const window = { crossSec: 9, cueInSec: 4, cueOutSec: 118.85, maxSec: 10 };

test('grid-transition policy selects each available seam and preserves priority', () => {
  assert.equal(gridTransitionPolicy(grid, { window, washout: true, loop: true })?.transition.kind, 'washout');
  assert.equal(gridTransitionPolicy(grid, { window, loop: true, chopPair: true })?.transition.kind, 'loop');
  assert.equal(gridTransitionPolicy(grid, { window, chopPair: true })?.transition.kind, 'chop');
  assert.equal(gridTransitionPolicy(grid, { window, hasPair: true, nextIntroMs: 9500 })?.transition.kind, 'cross');
  assert.equal(gridTransitionPolicy(grid, { window, hasPair: true, nextIntroMs: 8500 }), null);

  const exit = gridTransitionPolicy(grid, { cutoff: 112.7, minPlaySec: 4, window, washout: true });
  assert.ok(exit);
  assert.equal(exit?.transition.kind, 'exit');
  assert.equal(exit?.baselineSec, 112.7);
  assert.ok(exit.transition.kind === 'exit' && exit.transition.seconds < 112.7);
  assert.equal(gridTransitionPolicy(grid, { cutoff: 4, minPlaySec: 4, window, nextIntroMs: 9500 }), null);
});
