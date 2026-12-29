// What DJ Hot Mix alone reads of a grid (src/music/hot-mix-grid.ts): the line
// the safe transition is timed on, held bars included, and a seam that enters on
// the trusted line, not on an off-beat piece before it. The trusted side itself
// is grid-side.test.ts.
// Run: npm test -- hot-mix-grid
import assert from 'node:assert/strict';
import test from 'node:test';
import { safeSideOf } from '../src/music/hot-mix-grid.js';
import { gridSideOf } from '../src/music/grid-side.js';
import type { FittedGrid } from '../src/music/grid-fit.js';
import { planHotMixSeam } from '../src/music/hot-mix-seam.js';

const fit = (over: Partial<FittedGrid> = {}): FittedGrid => ({
  bpm: 120, beatsPerBar: 4,
  segments: [{ anchorMs: 500, periodUs: 500_000, beats: 590, downbeatMs: 500 }],
  coverage: 0.97, residualMs: 4, downbeatAgreement: 0.92, downbeatHalfbar: null, downbeatDropDb: null,
  downbeatPhase: null, mainShare: 0.98, beatsDetected: 590, decodedMs: 300_000,
  ...over,
});

test('the safe side: the fitted line, held or not; a two-beat bar is half a 4/4 one; a held tempo only the track\'s own', () => {
  const held = gridSideOf({ ok: true, grid: fit({ downbeatAgreement: 0.6 }) }, 120);
  assert.ok(held.ok && !held.bars && held.side.segments[0].downbeatMs === null);
  const safe = safeSideOf(held, 99);
  assert.ok('segments' in safe);
  assert.equal(safe.segments[0].downbeatMs, 500, 'a cut on a held line is still on a beat');
  assert.equal(safe.bpm, 120);
  const two = safeSideOf(gridSideOf({ ok: true, grid: fit({ beatsPerBar: 2 }) }, 120), 99);
  assert.ok('beatsPerBar' in two && two.beatsPerBar === 4);
  assert.deepEqual(safeSideOf(gridSideOf(null), 99), { bpm: 99 });
  assert.deepEqual(safeSideOf(gridSideOf(null), 'x'), { bpm: null });
});

test('an eight-bar seam enters on the kick line, not on the off-beat hats before it', () => {
  // A real fit: an intro of hats half a beat off the line that starts at 19.7 s.
  const b = gridSideOf({ ok: true, grid: fit({ bpm: 122.5, decodedMs: 318_000, segments: [
    { anchorMs: 845, periodUs: 489_743, beats: 39, downbeatMs: 1825 },
    { anchorMs: 19_711, periodUs: 489_797, beats: 605, downbeatMs: 19_711 },
  ] }) }, 122.5);
  assert.ok(b.ok && b.bars);
  const plan = (segments: typeof b.line) => {
    const v = planHotMixSeam({
      stepPct: 3, overlapBeats: 32,
      a: { segments: [{ anchorMs: 154, periodUs: 491_807, beats: 769, downbeatMs: 154 }], beatsPerBar: 4, bpm: 122, cueInSec: 0, endSec: 378, start: null },
      b: { ...b.side, segments, cueInSec: 0, durationSec: 318 },
    });
    assert.ok(v.ok, JSON.stringify(v));
    return v.plan.inCueSec;
  };
  assert.equal(plan(b.line), 1.825, 'the fitted line as it is: half a beat off the kicks');
  assert.equal(plan(b.side.segments), 19.711);
});
