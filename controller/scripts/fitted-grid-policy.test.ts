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
//   - With `barsFromKicks` on, a grid whose bars are held only for their
//     downbeat phase reads the kicks measured on its line: the fitted line
//     confirmed or a line two beats on (confirmed on the moved line) trusts
//     the bars; a one-beat winner, no winner, a move the moved line does not
//     confirm, and no kicks measured hold them; a line already trusted, a bar
//     line held on coverage and any metre but 4/4 are never read. Off, the
//     decision is the one before, kicks stored or not. kickEvidenceDue says
//     which grids want them measured.
//   - A drop and the kicks are measured on the main segment, so they trust its
//     bar line alone: an intro or an outro the fit split off keeps its beats
//     and has its bars held (`barSegment`, trustedBarSegments). Downbeats that
//     agree over the track trust every segment.
// Run: npm test -- fitted-grid-policy

import test from 'node:test';
import assert from 'node:assert/strict';
import { fitWholeTrackGrid } from '../src/music/grid-fit.js';
import { FITTED_GRID_TRUST, fittedGridDecision, kickEvidenceDue, kickShiftedSegments, steadyShare, trustedBarSegments } from '../src/music/fitted-grid-policy.js';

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

// The kick case. A kick coming back once per cycle (6 quiet bars, the entry,
// 8 full bars) `shifts[i]` beats after the fitted bar line, as the analyzer's
// per-beat string; `cut` beats dropped from the end.
function hitsOf(shifts: readonly number[], cut = 0): string {
  const beats: boolean[] = [];
  for (const s of shifts) for (let b = 0; b < 15 * 4; b++) beats.push(b >= 24 + s && b < 56 + s);
  for (let i = 0; i < 24; i++) beats.push(false);
  return beats.slice(0, beats.length - cut).map((b) => (b ? '1' : '0')).join('');
}
const KICKS = { barsFromKicks: true };
const kicked = (hits: string, over: object = {}) => ({
  bpm: 120, beatsPerBar: 4, decodedMs: hits.length * 500 + 480, coverage: 0.97, downbeatAgreement: 0.53,
  segments: [{ anchorMs: 480, periodUs: 500_000, beats: hits.length, downbeatMs: 480 }],
  kickBeats: { segment: 0, hits }, ...over,
});

test('the kick case: off, nothing changes, kicks stored or not', () => {
  const g = kicked(hitsOf([2, 2]));
  const off = fittedGridDecision(g, 120);
  assert.equal(off.bars, false);
  assert.equal(off.kick, null);
  assert.deepEqual(off, fittedGridDecision({ ...g, kickBeats: undefined }, 120));
  assert.deepEqual(fittedGridDecision(g, 120, { barsFromKicks: false }), off);
  assert.deepEqual(off.held, ['bars: downbeat agreement 0.53']);
});

test('the kick case: the kicks confirm the fitted line, or move it two beats once the moved line confirms it', () => {
  const confirm = fittedGridDecision(kicked(hitsOf([0, 0])), 120, KICKS);
  assert.equal(confirm.bars, true);
  assert.deepEqual(confirm.held, []);
  assert.deepEqual([confirm.kick?.group, confirm.kick?.verdict, confirm.kick?.shift], ['phase', 'accepted', 0]);
  const moved = fittedGridDecision(kicked(hitsOf([2, 2])), 120, KICKS);
  assert.equal(moved.bars, true);
  assert.deepEqual([moved.kick?.verdict, moved.kick?.shift], ['accepted', 2]);
  assert.match(moved.kick!.why, /confirmed on the moved line/);
  // The decision moves nothing itself: kickShiftedSegments does, by two beats.
  const g = kicked(hitsOf([2, 2]));
  assert.deepEqual(kickShiftedSegments(g.segments, 2).map((s) => s.downbeatMs), [1480]);
  assert.equal(kickShiftedSegments(g.segments, 0)[0], g.segments[0]);
  assert.deepEqual(kickShiftedSegments([{ periodUs: 500_000, downbeatMs: null }], 2), [{ periodUs: 500_000, downbeatMs: null }]);
});

test('the kick case: never a one-beat move; no winner, an unconfirmed move, no kicks: held', () => {
  for (const s of [1, 3]) {
    const d = fittedGridDecision(kicked(hitsOf([s, s])), 120, KICKS);
    assert.equal(d.bars, false, `one beat ${s}`);
    assert.deepEqual([d.kick?.verdict, d.kick?.shift], ['held', null]);
    assert.match(d.held.join('; '), /one-beat move is not trusted/);
  }
  const split = fittedGridDecision(kicked(hitsOf([0, 0, 2, 2])), 120, KICKS);
  assert.deepEqual([split.bars, split.kick?.verdict], [false, 'held']);
  assert.deepEqual(split.held, ['bars: downbeat agreement 0.53 (kicks: the kick entries do not agree on one line)']);
  // Two beats on wins on the fitted grouping, but regrouped on the moved line
  // the last entry (the bar the first grouping leaves out) breaks its margin.
  const unconfirmed = fittedGridDecision(kicked(hitsOf([0, 2, 2, 0], 41)), 120, KICKS);
  assert.deepEqual([unconfirmed.bars, unconfirmed.kick?.verdict, unconfirmed.kick?.shift], [false, 'unconfirmed', null]);
  const none = fittedGridDecision(kicked(hitsOf([0, 0]), { kickBeats: undefined }), 120, KICKS);
  assert.deepEqual([none.bars, none.kick?.verdict], [false, 'unmeasured']);
  assert.match(none.held.join('; '), /no kicks measured on this line/);
});

test('the kick case: the half-bar group compares the fitted line and two beats on only', () => {
  const half = { downbeatHalfbar: 0.98 };
  const moved = fittedGridDecision(kicked(hitsOf([2, 2]), half), 120, KICKS);
  assert.deepEqual([moved.bars, moved.kick?.group, moved.kick?.shift], [true, 'halfbar', 2]);
  assert.equal(moved.halfBarHeld, false, 'placed by the kicks');
  const oneOff = fittedGridDecision(kicked(hitsOf([1, 1]), half), 120, KICKS);
  assert.deepEqual([oneOff.bars, oneOff.kick?.verdict], [false, 'held']);
  assert.equal(oneOff.halfBarHeld, true);
  assert.equal(oneOff.kick?.scores.length, 2);
  // A clear drop already placed it: the kicks are not read.
  const dropped = fittedGridDecision(kicked(hitsOf([2, 2]), { ...half, downbeatPhase: 'drop', downbeatDropDb: 20 }), 120, KICKS);
  assert.deepEqual([dropped.bars, dropped.kick], [true, null]);
});

test('the kick case: a trusted line, a bar line held on coverage, another metre: never read', () => {
  const trusted = fittedGridDecision(kicked(hitsOf([2, 2]), { downbeatAgreement: 0.84 }), 120, KICKS);
  assert.deepEqual([trusted.bars, trusted.kick], [true, null], 'a trusted line is never moved');
  const lowCoverage = fittedGridDecision(kicked(hitsOf([0, 0]), { coverage: 0.7, residualMs: 3, mainShare: 0.99 }), 120, KICKS);
  assert.deepEqual([lowCoverage.bars, lowCoverage.kick], [false, null]);
  // With the main-segment case on, that bar line stands, and the kicks read.
  const both = fittedGridDecision(kicked(hitsOf([0, 0]), { coverage: 0.7, residualMs: 3, mainShare: 0.99 }), 120, { ...KICKS, barsOnMainSegment: true });
  assert.deepEqual([both.bars, both.kick?.verdict, both.mainSegment], [true, 'accepted', true]);
  assert.equal(fittedGridDecision(kicked(hitsOf([0, 0]), { beatsPerBar: 3 }), 120, KICKS).kick, null);
  assert.equal(fittedGridDecision(kicked(hitsOf([0, 0]), { bpm: 240 }), 120, KICKS).kick, null, 'tempo held');
  // A segment without a downbeat reads no kicks.
  const noLine = kicked(hitsOf([0, 0]));
  const unplaced = fittedGridDecision({ ...noLine, segments: [noLine.segments[0], { ...noLine.segments[0], downbeatMs: null }], kickBeats: { segment: 1, hits: noLine.kickBeats.hits } }, 120, KICKS);
  assert.equal(unplaced.kick?.verdict, 'unmeasured');
});

test('kickEvidenceDue: grids held only for their downbeat phase, without kicks', () => {
  const g = kicked(hitsOf([0, 0]));
  assert.equal(kickEvidenceDue({ ...g, kickBeats: undefined }, 120), true);
  assert.equal(kickEvidenceDue(g, 120), false, 'measured');
  assert.equal(kickEvidenceDue({ ...g, kickBeats: undefined, downbeatAgreement: 0.84 }, 120), false, 'trusted');
  assert.equal(kickEvidenceDue({ ...g, kickBeats: undefined, beatsPerBar: 3 }, 120), false, '3/4');
  assert.equal(kickEvidenceDue({ ...g, kickBeats: undefined, bpm: 240 }, 120), false, 'tempo held');
  assert.equal(kickEvidenceDue(null, 120), false);
  // A bar line only the main-segment case stands wants them too: the widest
  // the options can read.
  assert.equal(kickEvidenceDue({ ...g, kickBeats: undefined, coverage: 0.7, residualMs: 3, mainShare: 0.99 }, 120), true);
  assert.equal(kickEvidenceDue({ ...g, kickBeats: undefined, coverage: 0.7, residualMs: 3, mainShare: 0.99 }, null), false, 'no refinement');
  // The half-bar case without a drop wants them; with a clear drop it does not.
  assert.equal(kickEvidenceDue({ ...g, kickBeats: undefined, downbeatHalfbar: 0.98 }, 120), true);
  assert.equal(kickEvidenceDue({ ...g, kickBeats: undefined, downbeatHalfbar: 0.98, downbeatPhase: 'drop', downbeatDropDb: 20 }, 120), false);
});

// A half-bar track in two parts split by a break off the beat (so the fit
// cannot join them). In both, the bar really starts on beat 2 of the part, and
// the model's downbeats put most bars on beat 0: two beats off.
function twoParts(firstBeats: number, secondBeats: number, drop: 'first' | 'second') {
  const part = (from: number, n: number) => {
    const beats = Array.from({ length: n }, (_, i) => from + i * 500);
    return { beats, downs: Array.from({ length: n / 4 }, (_, j) => beats[j * 4 + (j % 8 < 5 ? 0 : 2)]) };
  };
  const a = part(0, firstBeats);
  const b = part(firstBeats * 500 + 1680, secondBeats);
  const fit = fitWholeTrackGrid({
    beatsMs: [...a.beats, ...b.beats], downbeatsMs: [...a.downs, ...b.downs], durationMs: b.beats[secondBeats - 1] + 1000,
    halfBarDrop: { beatMs: (drop === 'first' ? a : b).beats[130], jumpDb: 20 },
  })!;
  assert.equal(fit.segments.length, 2);
  return fit;
}
const phases = (segments: ReadonlyArray<{ anchorMs: number; periodUs: number; downbeatMs: number | null }>) =>
  segments.map((s) => (s.downbeatMs == null ? null : Math.round((s.downbeatMs - s.anchorMs) / (s.periodUs / 1000)) % 4));

test('a drop trusts the bars of the segment it was measured on, never an intro or outro split off it', () => {
  for (const [fit, main] of [[twoParts(256, 96, 'first'), 0], [twoParts(96, 256, 'second'), 1]] as const) {
    const d = fittedGridDecision(fit);
    assert.deepEqual([d.bars, d.barSegment], [true, main]);
    const other = 1 - main;
    assert.equal(phases(fit.segments)[other], 0, 'the other part is fitted two beats off');
    const read = trustedBarSegments(fit.segments, d);
    assert.equal(phases(read)[main], 2, 'the drop placed this one');
    assert.equal(read[other].downbeatMs, null, 'nothing placed this one: its bars are held');
    assert.deepEqual({ ...read[other], downbeatMs: 0 }, { ...fit.segments[other], downbeatMs: 0 }, 'its beats stay');
  }
});

test('the kicks trust the bars of the segment they were measured on alone, moved or confirmed', () => {
  for (const shift of [0, 2]) {
    const g = kicked(hitsOf([shift, shift]));
    const outro = { anchorMs: 90_000, periodUs: 500_000, beats: 40, downbeatMs: 90_000 };
    const two = { ...g, decodedMs: g.decodedMs + 20_000, segments: [...g.segments, outro] };
    const d = fittedGridDecision(two, 120, KICKS);
    assert.deepEqual([d.bars, d.kick?.shift, d.barSegment], [true, shift, 0]);
    assert.deepEqual(trustedBarSegments(two.segments, d).map((s) => s.downbeatMs), [480 + shift * 500, null]);
  }
});

test('downbeats that agree trust every segment; held bars trust none', () => {
  const segments = [...base.segments, { anchorMs: 345_000, periodUs: 483871, beats: 40, downbeatMs: 345_000 }];
  const agreed = fittedGridDecision({ ...base, segments });
  assert.deepEqual([agreed.bars, agreed.barSegment], [true, null]);
  assert.deepEqual(trustedBarSegments(segments, agreed), segments);
  const held = fittedGridDecision({ ...base, segments, downbeatAgreement: 0.5 });
  assert.deepEqual([held.bars, held.barSegment], [false, null]);
  assert.deepEqual(trustedBarSegments(segments, held).map((s) => s.downbeatMs), [null, null]);
});
