// The fitted grid's trust rules (src/music/fitted-grid-policy.ts), pure.
//
// Why this is pinned:
//   - Beat This! often reads beat 1 and beat 3 alternately in the body of a
//     4/4 track, so the downbeats split between two phases half a bar apart and
//     the single-phase agreement falls under the gate although the tempo grid
//     is excellent. The bars are trusted on that half-bar pair (half-bar >=
//     0.9) only once a clear drop placed the bar line; a stored grid carries no
//     drop, so its bars stay held (`halfBarHeld`), the cautious direction.
//   - A grid without the half-bar share (null or absent) decides on the
//     single-phase rule alone, with the plain held message.
//   - A grid held ONLY by its coverage still has its tempo trusted when it
//     refines the head's own estimate (within refineBand, a plain ratio, never
//     octave-folded): the head is librosa's 40 s beat_track, quantised to
//     tempogram lags about 5 % apart, so a grid within 10 % is the same
//     metrical level, measured more precisely. Its bars stay held on coverage,
//     and a metrical disagreement (x2, x0.5, 3:2, x1.26) still needs the
//     coverage. No head tempo (null/0/NaN/absent): the coverage rule alone.
//   - The 200 BPM ceiling and the steady share hold whatever else passes.
//   - The fit's residual and main share gate nothing while the main-segment
//     case's option is off (the default).
//   - With `barsOnMainSegment` on, a grid held on coverage whose tempo passed
//     by the refinement may stand its bar line on the main segment: coverage
//     >= 0.6, main share >= 0.8, residual <= 8 ms, steady >= 0.9, 4 beats a
//     bar, each an inclusive edge, a missing figure never rescued, and the
//     downbeat test unchanged (agreement, or a drop-placed half-bar).
// Run: npm test -- fitted-grid-policy

import test from 'node:test';
import assert from 'node:assert/strict';
import { FITTED_GRID_TRUST, fittedGridDecision, steadyShare } from '../src/music/fitted-grid-policy.js';

const base = {
  bpm: 124, beatsPerBar: 4, decodedMs: 340_000, coverage: 0.97,
  segments: [{ anchorMs: 480, periodUs: 483871, beats: 700, downbeatMs: 480 }],
  downbeatAgreement: 0.84,
};

test('the thresholds', () => {
  assert.deepEqual(FITTED_GRID_TRUST, {
    minCoverage: 0.8, minSteadyShare: 0.6, maxBpm: 200, refineBand: 0.1,
    minDownbeatAgreement: 0.75, minHalfbar: 0.9, minDropDb: 15,
    mainSegment: { minCoverage: 0.6, minMainShare: 0.8, maxResidualMs: 8, minSteadyShare: 0.9, beatsPerBar: 4 },
  });
});

test('no fitted grid: nothing trusted', () => {
  for (const g of [null, undefined, { ...base, segments: [] }, { ...base, bpm: Number.NaN }]) {
    const d = fittedGridDecision(g);
    assert.equal(d.bpm, false);
    assert.equal(d.bars, false);
    assert.deepEqual(d.held, ['no fitted grid']);
  }
});

test('a covered, steady, phased grid: tempo and bars trusted', () => {
  const d = fittedGridDecision(base);
  assert.equal(d.bpm, true);
  assert.equal(d.bars, true);
  assert.deepEqual(d.held, []);
  assert.equal(d.refined, false);
  assert.equal(d.halfBarHeld, false);
});

test('coverage and the steady share are inclusive edges', () => {
  assert.equal(fittedGridDecision({ ...base, coverage: 0.8 }).bars, true);
  assert.equal(fittedGridDecision({ ...base, coverage: 0.799 }).bpm, false);
  // 0.6 of 340 s on the main tempo, exactly.
  const at = (beats: number) => ({ ...base, decodedMs: 1_000_000, segments: [{ anchorMs: 0, periodUs: 500_000, beats, downbeatMs: 0 }], bpm: 120 });
  assert.equal(steadyShare(at(1201)), 0.6);
  assert.equal(fittedGridDecision(at(1201)).bpm, true);
  assert.equal(fittedGridDecision(at(1200)).bpm, false);
});

test('half-bar absent or null: the single-phase rule', () => {
  assert.equal(fittedGridDecision(base).bars, true);
  assert.deepEqual(fittedGridDecision({ ...base, downbeatHalfbar: null }), fittedGridDecision(base));
  const held = fittedGridDecision({ ...base, downbeatAgreement: 0.53 });
  assert.equal(held.bpm, true);
  assert.equal(held.bars, false);
  assert.deepEqual(held.held, ['bars: downbeat agreement 0.53']);
  assert.equal(held.halfBarHeld, false);
  assert.deepEqual(fittedGridDecision({ ...base, downbeatAgreement: 0.53, downbeatHalfbar: null }), held);
  assert.deepEqual(fittedGridDecision({ ...base, downbeatAgreement: 0.53, downbeatHalfbar: undefined }), held);
  // The agreement edge is in.
  assert.equal(fittedGridDecision({ ...base, downbeatAgreement: 0.75 }).bars, true);
});

test('a half-bar split at or over 0.9 has trusted bars when a clear drop placed its bar line', () => {
  const drop = { downbeatPhase: 'drop' as const, downbeatDropDb: 22.6 };
  const d = fittedGridDecision({ ...base, downbeatAgreement: 0.53, downbeatHalfbar: 0.98, ...drop });
  assert.equal(d.bars, true);
  assert.deepEqual(d.held, []);
  // At both thresholds exactly.
  assert.equal(fittedGridDecision({ ...base, downbeatAgreement: 0.5, downbeatHalfbar: 0.9, downbeatPhase: 'drop', downbeatDropDb: 15 }).bars, true);
  // A passing single phase stays passing whatever the half-bar share says.
  assert.equal(fittedGridDecision({ ...base, downbeatHalfbar: 0.5 }).bars, true);
});

test('a half-bar split with no drop, left on the majority, or on a weak drop, keeps its bars held', () => {
  // What every stored grid gives today: no drop measured, downbeatPhase null.
  const none = fittedGridDecision({ ...base, downbeatAgreement: 0.53, downbeatHalfbar: 0.98, downbeatPhase: null, downbeatDropDb: null });
  assert.equal(none.bpm, true);
  assert.equal(none.bars, false);
  assert.equal(none.halfBarHeld, true);
  assert.deepEqual(none.held, ['bars: downbeat agreement 0.53, half-bar 0.98, no clear drop']);
  assert.equal(fittedGridDecision({ ...base, downbeatAgreement: 0.53, downbeatHalfbar: 0.98 }).bars, false, 'absent placement');
  const majority = fittedGridDecision({ ...base, downbeatAgreement: 0.53, downbeatHalfbar: 0.98, downbeatPhase: 'majority', downbeatDropDb: null });
  assert.equal(majority.bars, false);
  assert.deepEqual(majority.held, ['bars: downbeat agreement 0.53, half-bar 0.98, no clear drop']);
  const weak = fittedGridDecision({ ...base, downbeatAgreement: 0.53, downbeatHalfbar: 0.98, downbeatPhase: 'drop', downbeatDropDb: 11.6 });
  assert.equal(weak.bars, false);
  assert.deepEqual(weak.held, ['bars: downbeat agreement 0.53, half-bar 0.98, drop 11.6 dB']);
});

test('not the half-bar case under 0.9: the held message names both scores', () => {
  const half = fittedGridDecision({ ...base, downbeatAgreement: 0.53, downbeatHalfbar: 0.89, downbeatPhase: 'drop', downbeatDropDb: 30 });
  assert.equal(half.bars, false);
  assert.equal(half.halfBarHeld, false);
  assert.deepEqual(half.held, ['bars: downbeat agreement 0.53, half-bar 0.89, drop 30 dB']);
});

test('the half-bar rescue never bypasses the tempo gate, the metre or a placed downbeat', () => {
  const rescue = { downbeatAgreement: 0.53, downbeatHalfbar: 0.98, downbeatPhase: 'drop' as const, downbeatDropDb: 22.6 };
  const lowCoverage = fittedGridDecision({ ...base, ...rescue, coverage: 0.5 });
  assert.equal(lowCoverage.bpm, false);
  assert.equal(lowCoverage.bars, false);
  assert.equal(fittedGridDecision({ ...base, ...rescue, bpm: 240 }).bars, false);
  assert.equal(fittedGridDecision({ ...base, ...rescue, beatsPerBar: null }).bars, false);
  assert.equal(fittedGridDecision({ ...base, ...rescue, segments: [{ ...base.segments[0], downbeatMs: null }] }).bars, false);
});

// The refinement rule. 124.0 over a head of 123.05, 0.786 of the beats on the
// grid, the main tempo on ~0.92 of the track.
const at = (bpm: number) => {
  const periodUs = Math.round(60_000_000 / bpm);
  return { bpm, segments: [{ anchorMs: 480, periodUs, beats: Math.round(312_800_000 / periodUs) + 1, downbeatMs: 480 }] };
};
const refine = { ...base, coverage: 0.786, ...at(124.0) };

test('a coverage-held grid within 10 % of the head has its tempo trusted, never its bars', () => {
  const d = fittedGridDecision(refine, 123.05);
  assert.ok((d.steadyShare ?? 0) > 0.9);
  assert.equal(d.bpm, true);
  assert.equal(d.bars, false, 'the bars still need the coverage');
  assert.deepEqual(d.held, ['bars: coverage 0.79']);
  assert.equal(d.refined, true);
  // Both edges of the band, plain ratio.
  assert.equal(fittedGridDecision({ ...refine, ...at(110) }, 100).bpm, true);
  assert.equal(fittedGridDecision({ ...refine, ...at(90) }, 100).bpm, true);
  assert.equal(fittedGridDecision({ ...refine, ...at(111) }, 100).bpm, false);
  assert.equal(fittedGridDecision({ ...refine, ...at(89) }, 100).bpm, false);
});

test('a coverage-held grid on another metrical level stays held: the ratio is never octave-folded', () => {
  // 125 against a head of 99.38: ratio 1.26.
  const far = fittedGridDecision({ ...refine, ...at(125) }, 99.38);
  assert.equal(far.bpm, false);
  assert.equal(far.bars, false);
  assert.equal(far.refined, false);
  assert.match(far.held.join('; '), /^coverage 0.79/);
  assert.match(far.held.join('; '), /head 99.38/);
  // An octave either way, and 3:2.
  assert.equal(fittedGridDecision(refine, 62).bpm, false);
  assert.equal(fittedGridDecision(refine, 248).bpm, false);
  assert.equal(fittedGridDecision(refine, 82.7).bpm, false);
});

test('no head tempo: the coverage rule alone', () => {
  const old = fittedGridDecision(refine);
  assert.equal(old.bpm, false);
  assert.deepEqual(old.held, ['coverage 0.79']);
  assert.deepEqual(fittedGridDecision(refine, null), old);
  assert.deepEqual(fittedGridDecision(refine, 0), old);
  assert.deepEqual(fittedGridDecision(refine, Number.NaN), old);
});

test('at full coverage the head tempo changes nothing, whatever the ratio', () => {
  const full = fittedGridDecision(base);
  assert.equal(full.refined, false);
  for (const head of [62, 99.38, 123.05, 248, null]) {
    assert.deepEqual(fittedGridDecision(base, head), full, `head ${head}`);
  }
  const split = fittedGridDecision({ ...base, downbeatAgreement: 0.53 }, 62);
  assert.deepEqual(split.held, ['bars: downbeat agreement 0.53']);
});

test('the refinement never bypasses the steady share or the 200 BPM ceiling', () => {
  const fast = fittedGridDecision({ ...refine, bpm: 205, segments: [{ anchorMs: 480, periodUs: 292683, beats: 1070, downbeatMs: 480 }] }, 200);
  assert.equal(fast.bpm, false);
  assert.match(fast.held.join('; '), /above 200/);
  const unsteady = fittedGridDecision({ ...refine, segments: [{ anchorMs: 480, periodUs: 483871, beats: 300, downbeatMs: 480 }] }, 123.05);
  assert.equal(unsteady.bpm, false);
  assert.match(unsteady.held.join('; '), /steady tempo on/);
});

test('a covered grid over 200 BPM is held, never halved: octave-safe', () => {
  const periodUs = Math.round(60_000_000 / 220);
  const d = fittedGridDecision({ ...base, bpm: 220, segments: [{ anchorMs: 480, periodUs, beats: 1240, downbeatMs: 480 }] }, 110);
  assert.equal(d.bpm, false);
  assert.equal(d.bars, false);
  assert.deepEqual(d.held, ['220 BPM, above 200: possibly double time']);
  // At the ceiling itself: trusted.
  const top = Math.round(60_000_000 / 200);
  assert.equal(fittedGridDecision({ ...base, bpm: 200, segments: [{ anchorMs: 480, periodUs: top, beats: 1130, downbeatMs: 480 }] }).bpm, true);
});

test('the residual and the main share gate nothing; a main segment never rescues held bars', () => {
  assert.deepEqual(fittedGridDecision({ ...base, residualMs: 24, mainShare: 0.1 }), fittedGridDecision(base));
  // A clean main body under the coverage gate (coverage 0.7, residual 3 ms,
  // main share 0.95), tempo refining the head: tempo trusted, bars held on
  // coverage.
  const d = fittedGridDecision({ ...refine, coverage: 0.7, residualMs: 3, mainShare: 0.95 }, 123.05);
  assert.equal(d.bpm, true);
  assert.equal(d.bars, false);
  assert.deepEqual(d.held, ['bars: coverage 0.7']);
  assert.equal(d.mainSegment, false);
  assert.deepEqual(fittedGridDecision({ ...refine, coverage: 0.7, residualMs: 3, mainShare: 0.95 }, 123.05, { barsOnMainSegment: false }), d);
});

// The main-segment case. A clean main body under the coverage gate: coverage
// 0.7, residual 3 ms, main share 0.95, steady ~0.92 (refine's segment), the
// tempo refining a head of 123.05.
const ON = { barsOnMainSegment: true };
const clean = { ...refine, coverage: 0.7, residualMs: 3, mainShare: 0.95 };

test('the main-segment case: on, a clean main body stands the bar line on its own', () => {
  const d = fittedGridDecision(clean, 123.05, ON);
  assert.equal(d.bpm, true);
  assert.equal(d.bars, true);
  assert.equal(d.mainSegment, true);
  assert.equal(d.refined, true);
  assert.deepEqual(d.held, []);
  // A covered grid never needs it: mainSegment stays false.
  const covered = fittedGridDecision(base, 123.05, ON);
  assert.equal(covered.bars, true);
  assert.equal(covered.mainSegment, false);
  assert.deepEqual(covered, { ...fittedGridDecision(base, 123.05), mainSegment: false });
});

test('the main-segment case: every threshold is an inclusive edge', () => {
  const bars = (over: object) => fittedGridDecision({ ...clean, ...over }, 123.05, ON).bars;
  assert.equal(bars({ coverage: 0.6 }), true);
  assert.equal(bars({ coverage: 0.599 }), false);
  assert.equal(bars({ mainShare: 0.8 }), true);
  assert.equal(bars({ mainShare: 0.799 }), false);
  assert.equal(bars({ residualMs: 8 }), true);
  assert.equal(bars({ residualMs: 8.1 }), false);
  assert.equal(bars({ beatsPerBar: 3 }), false);
  assert.equal(bars({ beatsPerBar: 2 }), false, 'a 2-beat reading is never rescued');
  // The steady share at 0.9 exactly (1,000 s decoded, 900 s on the main tempo).
  const steadyAt = (beats: number) => ({ ...clean, bpm: 120, decodedMs: 1_000_000, segments: [{ anchorMs: 0, periodUs: 500_000, beats, downbeatMs: 0 }] });
  assert.equal(steadyShare(steadyAt(1801)), 0.9);
  assert.equal(fittedGridDecision(steadyAt(1801), 118, ON).bars, true);
  assert.equal(fittedGridDecision(steadyAt(1800), 118, ON).bars, false);
});

test('the main-segment case: a missing figure is never rescued, and the held message names the misses', () => {
  for (const missing of [{ mainShare: null }, { residualMs: null }, { mainShare: undefined }, { residualMs: Number.NaN }]) {
    assert.equal(fittedGridDecision({ ...clean, ...missing }, 123.05, ON).bars, false, JSON.stringify(missing));
  }
  const d = fittedGridDecision({ ...clean, coverage: 0.55, residualMs: 11, beatsPerBar: 2 }, 123.05, ON);
  assert.equal(d.bpm, true);
  assert.deepEqual(d.held, ['bars: coverage 0.55 (main segment: coverage 0.55, residual 11 ms, 2 beats a bar)']);
});

test('the main-segment case: only for a tempo the refinement passed', () => {
  // No head, or one on another metrical level: the tempo is held, no rescue.
  assert.equal(fittedGridDecision(clean, null, ON).bars, false);
  assert.equal(fittedGridDecision(clean, 62, ON).bpm, false);
  assert.equal(fittedGridDecision(clean, 62, ON).mainSegment, false);
  // The steady share and the ceiling still hold the tempo first.
  const unsteady = fittedGridDecision({ ...clean, segments: [{ anchorMs: 480, periodUs: 483871, beats: 300, downbeatMs: 480 }] }, 123.05, ON);
  assert.equal(unsteady.bpm, false);
  assert.equal(unsteady.bars, false);
});

test('the main-segment case: the downbeat test still applies unchanged', () => {
  const split = fittedGridDecision({ ...clean, downbeatAgreement: 0.53 }, 123.05, ON);
  assert.equal(split.bars, false);
  assert.equal(split.mainSegment, false);
  assert.deepEqual(split.held, ['bars: downbeat agreement 0.53']);
  // The half-bar case on a main segment: held without a drop (halfBarHeld),
  // trusted with a clear one.
  const half = { ...clean, downbeatAgreement: 0.53, downbeatHalfbar: 0.98 };
  const held = fittedGridDecision(half, 123.05, ON);
  assert.equal(held.bars, false);
  assert.equal(held.halfBarHeld, true);
  assert.equal(fittedGridDecision(half, 123.05).halfBarHeld, false, 'off: held on coverage, not the half-bar case');
  const placed = fittedGridDecision({ ...half, downbeatPhase: 'drop', downbeatDropDb: 18 }, 123.05, ON);
  assert.equal(placed.bars, true);
  assert.equal(placed.mainSegment, true);
  assert.equal(fittedGridDecision({ ...clean, segments: [{ ...clean.segments[0], downbeatMs: null }] }, 123.05, ON).bars, false);
});
