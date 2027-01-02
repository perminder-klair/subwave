// What a transition may read of a fitted grid (src/music/grid-side.ts),
// pure: the tempo only when fitted-grid-policy.ts trusts it, the bar line only
// when it trusts the bars too, on a bar of at least three beats, with every
// policy option on (GRID_SIDE_OPTIONS). Anything held comes
// with no downbeat: every bar line, or those of the segments a drop or the
// kicks were not measured on. An off-beat piece
// comes with none either, on real fits.
//
// Run: `npm test -- grid-side`.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GRID_SIDE_OPTIONS, gridSideOf, offBeatPiece } from '../src/music/grid-side.js';
import { fittedGridDecision } from '../src/music/fitted-grid-policy.js';
import { fitWholeTrackGrid, type FittedGrid } from '../src/music/grid-fit.js';
import { trustedBarLine } from '../src/music/bar-structure.js';

const fit = (over: Partial<FittedGrid> = {}): FittedGrid => ({
  bpm: 120, beatsPerBar: 4,
  segments: [{ anchorMs: 500, periodUs: 500_000, beats: 590, downbeatMs: 500 }],
  coverage: 0.97, residualMs: 4, downbeatAgreement: 0.92, downbeatHalfbar: null, downbeatDropDb: null,
  downbeatPhase: null, mainShare: 0.98, beatsDetected: 590, decodedMs: 300_000,
  ...over,
});

test('trusted tempo and bars: the fitted segments, downbeats and all', () => {
  const s = gridSideOf({ ok: true, grid: fit() }, 120);
  assert.ok(s.ok);
  assert.equal(s.bars, true);
  assert.equal(s.side.bpm, 120);
  assert.equal(s.side.residualMs, 4);
  assert.equal(s.side.segments[0].downbeatMs, 500);
});

test('no stored grid, no fit, or a tempo the policy holds: no side at all', () => {
  assert.deepEqual(gridSideOf(null), { ok: false, reason: 'no beat grid measured' });
  assert.deepEqual(gridSideOf({ ok: false, reason: 'no-steady-grid' }), { ok: false, reason: 'no beat grid fitted (no-steady-grid)' });
  const low = gridSideOf({ ok: true, grid: fit({ coverage: 0.5 }) }, 90);
  assert.equal(low.ok, false);
  assert.match((low as { reason: string }).reason, /beat grid tempo not trusted \(coverage 0\.5/);
  const fast = gridSideOf({ ok: true, grid: fit({ bpm: 230, segments: [{ anchorMs: 500, periodUs: 260_870, beats: 1100, downbeatMs: 500 }] }) });
  assert.equal(fast.ok, false, 'above 200 BPM: possibly double time, never halved to fit');
});

test('held bars: the tempo stands, the downbeats go, so no bar line is matched', () => {
  const s = gridSideOf({ ok: true, grid: fit({ downbeatAgreement: 0.6 }) }, 120);
  assert.ok(s.ok);
  assert.equal(s.bars, false);
  assert.equal(s.side.bpm, 120, 'the tempo stands');
  assert.equal(s.side.segments[0].downbeatMs, null);
  assert.match(s.held.join(' '), /downbeat agreement 0\.6/);
  // The half-bar case with no drop and no kicks measured.
  const half = gridSideOf({ ok: true, grid: fit({ downbeatAgreement: 0.55, downbeatHalfbar: 0.97 }) }, 120);
  assert.ok(half.ok && !half.bars && half.side.segments[0].downbeatMs === null);
  assert.match(half.held.join(' '), /no kicks measured on this line/, 'the kick case was asked');
  // A clear drop placed the line: trusted.
  const dropped = gridSideOf({ ok: true, grid: fit({ downbeatAgreement: 0.55, downbeatHalfbar: 0.97, downbeatPhase: 'drop', downbeatDropDb: 18 }) }, 120);
  assert.ok(dropped.ok && dropped.bars);
});

test('a fit that settles on two-beat bars has its bars held: half its lines sit mid-bar', () => {
  const s = gridSideOf({ ok: true, grid: fit({ beatsPerBar: 2 }) }, 120);
  assert.ok(s.ok);
  assert.equal(s.bars, false);
  assert.equal(s.side.segments[0].downbeatMs, null);
  assert.match(s.held.join(' '), /2 beats a bar, a half-bar reading/);
  const three = gridSideOf({ ok: true, grid: fit({ beatsPerBar: 3 }) }, 120);
  assert.ok(three.ok && three.bars, 'three beats a bar is a bar');
});

test('it decides with every policy option on; the policy\'s own default stays off', () => {
  assert.deepEqual({ ...GRID_SIDE_OPTIONS }, { barsOnMainSegment: true, barsFromKicks: true });
  assert.ok(Object.isFrozen(GRID_SIDE_OPTIONS));
  // The main-segment case: coverage under 0.8 on a clean main body, the
  // tempo refined by the head.
  const main = fit({ coverage: 0.7, residualMs: 3, mainShare: 0.95 });
  assert.equal(fittedGridDecision(main, 123).bars, false, 'default: held on coverage');
  const s = gridSideOf({ ok: true, grid: main }, 123);
  assert.ok(s.ok);
  assert.equal(s.bars, true, 'the bar line stands on the main segment');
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
  const a = gridSideOf({ ok: true, grid: same }, 120);
  assert.ok(a.ok && a.bars);
  assert.equal(a.side.segments[0].downbeatMs, 480, 'confirmed: the fitted line');
  const moved = gridSideOf({ ok: true, grid: kicked(hitsOf([2, 2])) }, 120);
  assert.ok(moved.ok && moved.bars);
  assert.equal(moved.side.segments[0].downbeatMs, 480 + 2 * 500, 'two beats on: every bar line moves');
  const oneBeat = gridSideOf({ ok: true, grid: kicked(hitsOf([1, 1])) }, 120);
  assert.ok(oneBeat.ok && !oneBeat.bars && oneBeat.side.segments[0].downbeatMs === null, 'a one-beat move is never trusted');
});

// A half-bar track in two parts, split by a break off the beat so the fit cannot
// join them. In both, the bar really starts on beat 2 of the part, and the
// model's downbeats put most bars on beat 0, two beats off. The drop is measured
// on the longer part.
function twoParts(firstBeats: number, secondBeats: number): FittedGrid {
  const part = (from: number, n: number) => {
    const beats = Array.from({ length: n }, (_, i) => from + i * 500);
    return { beats, downs: Array.from({ length: n / 4 }, (_, j) => beats[j * 4 + (j % 8 < 5 ? 0 : 2)]) };
  };
  const a = part(0, firstBeats);
  const b = part(firstBeats * 500 + 1680, secondBeats);
  const grid = fitWholeTrackGrid({
    beatsMs: [...a.beats, ...b.beats], downbeatsMs: [...a.downs, ...b.downs], durationMs: b.beats[secondBeats - 1] + 1000,
    halfBarDrop: { beatMs: (firstBeats > secondBeats ? a : b).beats[130], jumpDb: 20 },
  })!;
  assert.equal(grid.segments.length, 2);
  return grid;
}

test('a drop trusts the bar line of the part it was measured on; an outro or intro split off keeps only its beats', () => {
  for (const [grid, main] of [[twoParts(256, 96), 0], [twoParts(96, 256), 1]] as const) {
    const s = gridSideOf({ ok: true, grid }, 120);
    assert.ok(s.ok && s.bars);
    const other = 1 - main;
    const { anchorMs } = grid.segments[main];
    assert.equal(Math.round((s.side.segments[main].downbeatMs! - anchorMs) / 500) % 4, 2, 'the drop placed this one');
    assert.equal(s.side.segments[other].downbeatMs, null, 'nothing placed this one');
    assert.deepEqual({ ...s.side.segments[other], downbeatMs: 0 }, { ...grid.segments[other], downbeatMs: 0 }, 'its beats stay');
    assert.deepEqual(s.line, grid.segments, 'the fitted line keeps both');
    // So the bar structure is counted on the placed bars alone.
    assert.deepEqual(trustedBarLine('r', s)!.segments.map((x) => x.downbeatMs != null), [main === 0, main === 1]);
  }
});

test('the kicks move the bar line of the part they were measured on alone; downbeats that agree trust both parts', () => {
  const outro = { anchorMs: 90_000, periodUs: 500_000, beats: 40, downbeatMs: 90_000 };
  const withOutro = (g: FittedGrid): FittedGrid => ({ ...g, decodedMs: g.decodedMs + 30_000, segments: [...g.segments, outro] });
  for (const shift of [0, 2]) {
    const s = gridSideOf({ ok: true, grid: withOutro(kicked(hitsOf([shift, shift]))) }, 120);
    assert.ok(s.ok && s.bars);
    assert.deepEqual(s.side.segments.map((x) => x.downbeatMs), [480 + shift * 500, null]);
    assert.deepEqual(s.line.map((x) => x.downbeatMs), [480 + shift * 500, 90_000 + shift * 500]);
  }
  const agreed = gridSideOf({ ok: true, grid: { ...withOutro(kicked(hitsOf([0, 0]))), downbeatAgreement: 0.92 } }, 120);
  assert.ok(agreed.ok && agreed.bars);
  assert.deepEqual(agreed.side.segments.map((x) => x.downbeatMs), [480, 90_000]);
});

// Real fits, [anchorMs, periodUs, beats, downbeatMs] per segment.
type Row = [number, number, number, number];
const REAL: Record<string, { bpm: number; decodedMs: number; rows: Row[] }> = {
  // An outro the model holds on the off-beat, with the final0 model then with
  // small0, which leaves the main line 10 s later.
  outroFinal: { bpm: 124, decodedMs: 476_129, rows: [[8, 483_875, 923, 8], [446_870, 483_360, 33, 448_320]] },
  outroSmall: { bpm: 124, decodedMs: 476_129, rows: [[22, 483_871, 944, 22], [456_550, 484_197, 15, 457_034]] },
  // An intro of hats before the kick.
  introFinal: { bpm: 122.5, decodedMs: 318_000, rows: [[351, 489_799, 65, 1820], [31_946, 489_794, 579, 33_416]] },
  introSmall: { bpm: 122.5, decodedMs: 318_000, rows: [[845, 489_743, 39, 1825], [19_711, 489_797, 605, 19_711]] },
  // Half a beat off through a whole second half (the break between them, at
  // other tempos, left out).
  secondHalf: { bpm: 123, decodedMs: 410_000, rows: [[35, 487_805, 380, 35], [248_617, 487_726, 323, 250_080]] },
};
const real = (k: string) => {
  const { bpm, decodedMs, rows } = REAL[k];
  const segments = rows.map(([anchorMs, periodUs, beats, downbeatMs]) => ({ anchorMs, periodUs, beats, downbeatMs }));
  const s = gridSideOf({ ok: true, grid: fit({ bpm, decodedMs, segments }) }, bpm);
  assert.ok(s.ok && s.bars, k);
  return s;
};
const read = (k: string) => real(k).side.segments.map((s) => s.downbeatMs);

test('a short piece half a beat off the main line has no bar line to mix on; the rest of the track stands', () => {
  assert.deepEqual(read('outroFinal'), [8, null]);
  assert.deepEqual(read('outroSmall'), [22, null]);
  assert.deepEqual(read('introFinal'), [null, 33_416]);
  assert.deepEqual(read('introSmall'), [null, 19_711]);
  assert.deepEqual(read('secondHalf'), [35, 250_080], 'a second half is no misreading');
  // The fitted line is kept beside it.
  assert.deepEqual(real('outroFinal').line.map((s) => s.downbeatMs), [8, 448_320]);
  // The bar structure is asked for on the same line, so its bars leave the piece out.
  assert.deepEqual(trustedBarLine('r', real('outroFinal'))!.segments.map((s) => s.downbeatMs), [8, null]);
});

test('its edges: how far off the beat, how long, and at what tempo', () => {
  const main = { anchorMs: 10_000, periodUs: 500_000, beats: 400, downbeatMs: 10_000 };   // ends at 209,500
  const after = (beatsOn: number, beats = 20, periodUs = 500_000) => offBeatPiece({ anchorMs: 209_500 + beatsOn * 500, periodUs, beats, downbeatMs: null }, main);
  const before = (beatsOn: number) => offBeatPiece({ anchorMs: 10_000 - (19 + beatsOn) * 500, periodUs: 500_000, beats: 20, downbeatMs: null }, main);
  assert.deepEqual([1, 1.3, 1.42, 1.5, 1.58, 1.7].map((b) => after(b)), [false, false, true, true, true, false]);
  assert.deepEqual([1, 1.3, 1.5, 1.7].map(before), [false, false, true, false]);
  assert.deepEqual([after(1.5, 100), after(1.5, 101)], [true, false], 'a quarter of the main segment, no more');
  assert.equal(after(1.5, 20, 510_000), false, 'another tempo is another reading');
  assert.equal(offBeatPiece(main, main), false);
});
