// What a DJ Hot Mix seam reads of a fitted grid (src/music/hot-mix-grid.ts),
// pure: the tempo only when fitted-grid-policy.ts trusts it, the bar line only
// when it trusts the bars too, on a bar of at least three beats, with every
// policy option on (HOT_MIX_GRID_OPTIONS). Anything held reaches the planner
// with no downbeat, so the seam takes the safe transition.
//
// Run: `npm test -- hot-mix-grid`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { HOT_MIX_GRID_OPTIONS, hotMixSideOf } from '../src/music/hot-mix-grid.js';
import { fittedGridDecision } from '../src/music/fitted-grid-policy.js';
import type { FittedGrid } from '../src/music/grid-fit.js';

const fit = (over: Partial<FittedGrid> = {}): FittedGrid => ({
  bpm: 120, beatsPerBar: 4,
  segments: [{ anchorMs: 500, periodUs: 500_000, beats: 590, downbeatMs: 500 }],
  coverage: 0.97, residualMs: 4, downbeatAgreement: 0.92, downbeatHalfbar: null, downbeatDropDb: null,
  downbeatPhase: null, mainShare: 0.98, beatsDetected: 590, decodedMs: 300_000,
  ...over,
});

test('trusted tempo and bars: the fitted segments, downbeats and all', () => {
  const s = hotMixSideOf({ ok: true, grid: fit() }, 120);
  assert.ok(s.ok);
  assert.equal(s.bars, true);
  assert.equal(s.side.bpm, 120);
  assert.equal(s.side.residualMs, 4);
  assert.equal(s.side.segments[0].downbeatMs, 500);
});

test('no stored grid, no fit, or a tempo the policy holds: no side at all', () => {
  assert.deepEqual(hotMixSideOf(null), { ok: false, reason: 'no beat grid measured' });
  assert.deepEqual(hotMixSideOf({ ok: false, reason: 'no-steady-grid' }), { ok: false, reason: 'no beat grid fitted (no-steady-grid)' });
  const low = hotMixSideOf({ ok: true, grid: fit({ coverage: 0.5 }) }, 90);
  assert.equal(low.ok, false);
  assert.match((low as { reason: string }).reason, /beat grid tempo not trusted \(coverage 0\.5/);
  const fast = hotMixSideOf({ ok: true, grid: fit({ bpm: 230, segments: [{ anchorMs: 500, periodUs: 260_870, beats: 1100, downbeatMs: 500 }] }) });
  assert.equal(fast.ok, false, 'above 200 BPM: possibly double time, never halved to fit');
});

test('held bars: the tempo stands, the downbeats go, so no bar line is matched', () => {
  const s = hotMixSideOf({ ok: true, grid: fit({ downbeatAgreement: 0.6 }) }, 120);
  assert.ok(s.ok);
  assert.equal(s.bars, false);
  assert.equal(s.side.bpm, 120, 'the tempo still times the safe transition\'s bar');
  assert.equal(s.side.segments[0].downbeatMs, null);
  assert.match(s.held.join(' '), /downbeat agreement 0\.6/);
  // The half-bar case with no drop and no kicks measured.
  const half = hotMixSideOf({ ok: true, grid: fit({ downbeatAgreement: 0.55, downbeatHalfbar: 0.97 }) }, 120);
  assert.ok(half.ok && !half.bars && half.side.segments[0].downbeatMs === null);
  assert.match(half.held.join(' '), /no kicks measured on this line/, 'the kick case was asked');
  // A clear drop placed the line: trusted.
  const dropped = hotMixSideOf({ ok: true, grid: fit({ downbeatAgreement: 0.55, downbeatHalfbar: 0.97, downbeatPhase: 'drop', downbeatDropDb: 18 }) }, 120);
  assert.ok(dropped.ok && dropped.bars);
});

test('a fit that settles on two-beat bars has its bars held: half its lines sit mid-bar', () => {
  const s = hotMixSideOf({ ok: true, grid: fit({ beatsPerBar: 2 }) }, 120);
  assert.ok(s.ok);
  assert.equal(s.bars, false);
  assert.equal(s.side.segments[0].downbeatMs, null);
  assert.match(s.held.join(' '), /2 beats a bar, a half-bar reading/);
  const three = hotMixSideOf({ ok: true, grid: fit({ beatsPerBar: 3 }) }, 120);
  assert.ok(three.ok && three.bars, 'three beats a bar is a bar');
});

test('Hot Mix decides with every policy option on; the policy\'s own default stays off', () => {
  assert.deepEqual({ ...HOT_MIX_GRID_OPTIONS }, { barsOnMainSegment: true, barsFromKicks: true });
  assert.ok(Object.isFrozen(HOT_MIX_GRID_OPTIONS));
  // The main-segment case: coverage under 0.8 on a clean main body, the
  // tempo refined by the head.
  const main = fit({ coverage: 0.7, residualMs: 3, mainShare: 0.95 });
  assert.equal(fittedGridDecision(main, 123).bars, false, 'default: held on coverage');
  const s = hotMixSideOf({ ok: true, grid: main }, 123);
  assert.ok(s.ok);
  assert.equal(s.bars, true, 'Hot Mix: the bar line stands on the main segment');
  assert.equal(s.side.segments[0].downbeatMs, 500);
});

// The kick case (fixture shape of fitted-grid-policy.test.ts): a kick coming
// back once per cycle `shifts[i]` beats after the fitted bar line.
function hitsOf(shifts: readonly number[]): string {
  const beats: boolean[] = [];
  for (const s of shifts) for (let b = 0; b < 15 * 4; b++) beats.push(b >= 24 + s && b < 56 + s);
  for (let i = 0; i < 24; i++) beats.push(false);
  return beats.map((b) => (b ? '1' : '0')).join('');
}
const kicked = (hits: string): FittedGrid => fit({
  decodedMs: hits.length * 500 + 480, downbeatAgreement: 0.53, beatsDetected: hits.length,
  segments: [{ anchorMs: 480, periodUs: 500_000, beats: hits.length, downbeatMs: 480 }],
  kickBeats: { segment: 0, hits },
});

test('the kicks place a held bar line, and move it two beats when they say so', () => {
  const same = kicked(hitsOf([0, 0]));
  assert.equal(fittedGridDecision(same, 120).bars, false, 'default: held on agreement');
  const a = hotMixSideOf({ ok: true, grid: same }, 120);
  assert.ok(a.ok && a.bars);
  assert.equal(a.side.segments[0].downbeatMs, 480, 'confirmed: the fitted line');
  const moved = hotMixSideOf({ ok: true, grid: kicked(hitsOf([2, 2])) }, 120);
  assert.ok(moved.ok && moved.bars);
  assert.equal(moved.side.segments[0].downbeatMs, 480 + 2 * 500, 'two beats on: every bar line moves');
  const oneBeat = hotMixSideOf({ ok: true, grid: kicked(hitsOf([1, 1])) }, 120);
  assert.ok(oneBeat.ok && !oneBeat.bars && oneBeat.side.segments[0].downbeatMs === null, 'a one-beat move is never trusted');
});
