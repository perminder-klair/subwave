// The controller's grid fit (src/music/grid-fit.ts), pinned.
//
// Pinned here:
//   - a frozen corpus of beat lists with the answers a Python reference fit
//     gave for them (scripts/fixtures/grid-fit-parity.json, compared by
//     scripts/grid-fit-parity.ts): breakdowns, tempo changes, a hair-off intro
//     joined to its body, offbeat and double-time detections, missed beats,
//     drift, 3/4 and stray downbeat phases, on 50 fps frames. Same segments to
//     the µs, same beats per bar, the figures within their last digit;
//   - a real track's Beat This! beats (8Kays, Waves (John Digweed & Nick Muir
//     Remix)), which an earlier merge rule put at 124.83 BPM: 125.00 here;
//   - the whole-track grid's shape (integer ms) goes in as it is;
//   - Python's rounding: half to even;
//   - the half-bar choice, once a drop is measured (placeHalfBar), and its
//     absence on a stored grid: downbeatPhase null, bars held;
//   - the line the drop is measured over (halfBarDropLine): the main
//     segment, only in the half-bar case, on the same answer placeHalfBar
//     reads.
// Run: npm test -- grid-fit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { GRID_MIN_BEATS, fitGrid, fitWholeTrackGrid, gridMissReason, roundHalfEven } from '../src/music/grid-fit.js';
import { fittedGridDecision } from '../src/music/fitted-grid-policy.js';
import { compareCase, type ParityCase } from './grid-fit-parity.js';

const fixture = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'grid-fit-parity.json'), 'utf8')) as { cases: ParityCase[] };

test('every corpus case gives the reference fit\'s answer', () => {
  assert.ok(fixture.cases.length >= 45, `${fixture.cases.length} cases`);
  const kinds = new Set(fixture.cases.map((c) => c.name.split('-k')[1]));
  assert.equal(kinds.size, 9, 'every scenario kind is in the corpus');
  const bad = fixture.cases.map((c) => [c.name, compareCase(c)] as const).filter(([, d]) => d.length);
  assert.deepEqual(bad, []);
});

// [frames between beats, how many times], from frame 9 (50 fps).
const WAVES_RLE = [[24, 31], [25, 1], [24, 37], [23, 1], [25, 1], [23, 1], [25, 1], [23, 1], [24, 5], [25, 1], [23, 1],
  [24, 5], [25, 1], [24, 1], [23, 1], [24, 3], [25, 1], [24, 8], [23, 1], [24, 1], [25, 1], [24, 1],
  [23, 1], [24, 1], [25, 1], [24, 1], [23, 1], [24, 1], [25, 1], [23, 1], [24, 2], [25, 1], [24, 1],
  [23, 1], [24, 5], [25, 1], [24, 79], [23, 1], [25, 1], [24, 1], [23, 1], [25, 1], [24, 659], [23, 1],
  [25, 1], [23, 1], [25, 1], [23, 1], [24, 2], [25, 1], [23, 1], [24, 2], [25, 1], [23, 1], [24, 4],
  [25, 1], [23, 1], [25, 1], [24, 8], [23, 1], [24, 3]];

test('a real track: one segment at 125.00 BPM, its beats a few ms off the line', () => {
  const frames = [9];
  for (const [step, count] of WAVES_RLE) for (let i = 0; i < count; i++) frames.push(frames[frames.length - 1] + step);
  const beatsMs = frames.map((f) => f * 20);
  const downbeatsMs = beatsMs.filter((_, i) => i % 4 === 0);
  const g = fitWholeTrackGrid({ beatsMs, downbeatsMs, durationMs: 441_420 });
  assert.ok(g);
  assert.equal(beatsMs.length, 900);
  assert.equal(g.segments.length, 1);
  assert.equal(g.bpm, 125);
  assert.ok(g.residualMs! < 5, `residual ${g.residualMs}`);
  assert.equal(g.beatsPerBar, 4);
  assert.equal(g.downbeatAgreement, 1);
  assert.equal(g.downbeatPhase, null, 'the drop-placed half-bar case is not decided here');
  assert.equal(g.decodedMs, 441_420);
  assert.ok(g.mainShare! > 0.97);
});

test('too few beats, or no pulse, is no grid', () => {
  assert.equal(fitWholeTrackGrid({ beatsMs: [0, 500, 1000], downbeatsMs: [0], durationMs: 2000 }), null);
  const scattered = Array.from({ length: 60 }, (_, i) => Math.round(1000 * Math.sqrt(i) * 7.3));
  assert.equal(fitWholeTrackGrid({ beatsMs: scattered, downbeatsMs: [], durationMs: 60_000 }), null);
});

// A seeded walk, so the take is the same on every run: mulberry32 + Box-Muller.
function seededNormal(seed: number): () => number {
  let s = seed >>> 0;
  const u = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
}

test('why no grid: too few beats is no-beat, a drifting tempo is no-steady-grid', () => {
  const few = Array.from({ length: GRID_MIN_BEATS - 1 }, (_, i) => i * 500);
  assert.equal(fitWholeTrackGrid({ beatsMs: few, downbeatsMs: [], durationMs: 10_000 }), null);
  assert.equal(gridMissReason(few), 'no-beat');
  // A live take like the ones the fit refuses (a real one: 1,086 beats over 8
  // minutes, 29 % fitted), drawn looser than that one: a tempo wandering +-3
  // BPM around 138, each beat played 25 ms either side. No one line holds it:
  // whatever the fit finds is short pieces, and the grid policy trusts it with
  // no bars (before the merge guard, the old merge's over-dropping left no
  // grid at all: an accident of the merge, not the rule).
  const n = 1000;
  const noise = seededNormal(7);
  let t = 0;
  const drift: number[] = [];
  for (let i = 0; i < n; i++) {
    const bpm = 138 + 3 * Math.sin((10 * Math.PI * i) / (n - 1)) + 0.8 * noise();
    t += 60 / bpm;
    drift.push(Math.round((t + 0.025 * noise()) * 1000));
  }
  drift.sort((a, b) => a - b);
  const fit = fitWholeTrackGrid({ beatsMs: drift, downbeatsMs: [], durationMs: Math.ceil(t * 1000) + 500 });
  assert.ok(fit == null || (fit.mainShare ?? 0) < 0.2, `main share ${fit?.mainShare}`);
  if (fit) assert.equal(fittedGridDecision(fit, 138).bars, false);
  assert.equal(gridMissReason(drift), 'no-steady-grid');
});

// The shape of a real 125 BPM club track whose beat line jumps a few times
// (Tanzmann & Voight, Lady Colt): a 53-beat intro, the 459-beat body 97 ms
// off it, 36 beats back on the intro's line, 246 more 40 ms off, an 18-beat
// tail on the intro's line again. The merge joined the 36 back to the intro
// and dropped the body between as "the lost beat", the tail then dropped the
// 246: 115 beats of 812 on a grid, no grid at all.
const jumpingLine = (): number[] => {
  const p = 60 / 125;
  const beats: number[] = [];
  let k = 0;
  for (const [n, off] of [[53, 0], [459, 0.097], [36, 0], [246, 0.04], [18, 0]]) {
    for (let i = 0; i < n; i++, k++) beats.push(0.2 + k * p + off);
  }
  return beats;
};

test('a short part landing back on an early line never drops the longer body between', () => {
  const fit = fitGrid(jumpingLine(), null);
  assert.ok(fit, 'a grid');
  assert.equal(fit.coverage, 1);
  assert.deepEqual(fit.segments.map((s) => s.hits), [53, 459, 36, 246, 18]);
});

test('a breakdown shorter than the part the beat comes back with is still the lost beat', () => {
  // 200 beats, 13 of a breakdown half a beat off, then 300 back on the line.
  const p = 60 / 125;
  const beats: number[] = [];
  for (let k = 0; k < 513; k++) beats.push(0.2 + k * p + (k >= 200 && k < 213 ? p / 2 : 0));
  const fit = fitGrid(beats, null);
  assert.ok(fit);
  assert.deepEqual(fit.segments.map((s) => s.hits), [500]);
  assert.equal(fit.segments[0].lastK, 512);
});

test('rounding is Python\'s: half to even', () => {
  assert.deepEqual([0.5, 1.5, 2.5, -0.5, 2.4999, 2.5001].map(roundHalfEven), [0, 2, 2, 0, 2, 3]);
});

// The half-bar case's drop is a bass measurement on the audio that a stored
// grid does not carry: placeHalfBar applies it once a caller has one.
test('a whole-track grid in the half-bar case: the drop places the bar line, no drop leaves it held', async () => {
  const { placeHalfBar } = await import('../src/music/grid-fit.js');
  // 120 BPM, 256 beats; downbeats on phase 0 in five bars of eight, phase 2 in the rest.
  const beatsMs = Array.from({ length: 256 }, (_, i) => i * 500);
  const downbeatsMs = Array.from({ length: 64 }, (_, j) => (j * 4 + (j % 8 < 5 ? 0 : 2)) * 500);
  const base = { beatsMs, downbeatsMs, durationMs: 128_000 };
  const phaseOf = (g: ReturnType<typeof fitWholeTrackGrid>) => {
    const m = g!.segments[0];
    return Math.round((m.downbeatMs! - m.anchorMs) / (m.periodUs / 1000)) % 4;
  };
  const plain = fitWholeTrackGrid(base)!;
  assert.equal(phaseOf(plain), 0);
  assert.equal(plain.downbeatPhase, null, 'no drop measured: bars stay held');
  assert.equal(plain.downbeatDropDb, null);
  const held = fittedGridDecision(plain);
  assert.equal(held.bpm, true);
  assert.equal(held.bars, false, 'the half-bar case without a drop keeps its bars held');
  assert.equal(held.halfBarHeld, true);
  // d = drop beat − majority, mod 4: 0 and 3 keep it, 1 and 2 move it two beats.
  for (const [k, want] of [[128, 0], [129, 2], [130, 2], [127, 0]] as const) {
    const g = fitWholeTrackGrid({ ...base, halfBarDrop: { beatMs: k * 500, jumpDb: 20.1 } })!;
    assert.equal(phaseOf(g), want, `drop at beat ${k}`);
    assert.equal(g.downbeatPhase, 'drop');
    assert.equal(g.downbeatDropDb, 20.1);
    assert.equal(g.bpm, plain.bpm, 'the tempo never moves');
    assert.equal(fittedGridDecision(g).bars, true, 'a clear drop placed the bar line: bars trusted');
  }
  // A weak drop, or none found: the majority, source 'majority'.
  for (const drop of [{ beatMs: 129 * 500, jumpDb: 14.9 }, { beatMs: null, jumpDb: null }]) {
    const g = fitWholeTrackGrid({ ...base, halfBarDrop: drop })!;
    assert.equal(phaseOf(g), 0);
    assert.equal(g.downbeatPhase, 'majority');
    assert.equal(g.downbeatDropDb, drop.jumpDb);
    assert.equal(fittedGridDecision(g).bars, false, 'left on the majority: bars held');
  }
  // Outside the case (the downbeats agree), a drop changes nothing.
  const agreeing = { beatsMs, downbeatsMs: Array.from({ length: 64 }, (_, j) => (j * 4 + 1) * 500), durationMs: 128_000 };
  const a = fitWholeTrackGrid({ ...agreeing, halfBarDrop: { beatMs: 129 * 500, jumpDb: 20 } })!;
  assert.deepEqual(a, fitWholeTrackGrid(agreeing));
  assert.equal(placeHalfBar({ segments: [], beatsPerBar: 3, coverage: 1, residualS: 0, downbeatAgreement: 0.5, downbeatHalfbar: 1, mainSegment: 0 },
    { beatMs: 0, jumpDb: 30 }), null, 'not 4/4');
});

test('the drop is asked for only in the half-bar case, over the main segment\'s line', async () => {
  const { halfBarDropClear, halfBarDropLine } = await import('../src/music/grid-fit.js');
  const beatsMs = Array.from({ length: 256 }, (_, i) => 1000 + i * 500);
  const half = { beatsMs, downbeatsMs: Array.from({ length: 64 }, (_, j) => 1000 + (j * 4 + (j % 8 < 5 ? 0 : 2)) * 500) };
  const line = halfBarDropLine(half)!;
  assert.ok(line, 'in the case: a line');
  assert.ok(Math.abs(line.anchorS - 1) < 1e-9 && Math.abs(line.periodS - 0.5) < 1e-9, JSON.stringify(line));
  assert.equal(line.lastK, 255);
  // Every grid placeHalfBar would leave alone gets no line.
  const agreeing = { beatsMs, downbeatsMs: Array.from({ length: 64 }, (_, j) => 1000 + (j * 4 + 1) * 500) };
  assert.equal(halfBarDropLine(agreeing), null, 'the downbeats agree');
  const offBeat = { beatsMs, downbeatsMs: Array.from({ length: 64 }, (_, j) => 1000 + (j * 4 + [0, 2, 1, 2][(j >> 2) % 4]) * 500) };
  assert.equal(halfBarDropLine(offBeat), null, 'a quarter of the bars a beat off: half-bar share under 0.9');
  const threeFour = { beatsMs: beatsMs.slice(0, 255), downbeatsMs: Array.from({ length: 85 }, (_, j) => 1000 + j * 3 * 500) };
  assert.equal(halfBarDropLine(threeFour), null, 'not 4/4');
  assert.equal(halfBarDropLine({ beatsMs: beatsMs.slice(0, 8), downbeatsMs: [1000] }), null, 'no grid');
  // The line and the choice read the same answer: a drop on it places the bar.
  for (const g of [half, agreeing, offBeat, threeFour]) {
    const withDrop = fitWholeTrackGrid({ ...g, durationMs: 130_000, halfBarDrop: { beatMs: 1000 + 129 * 500, jumpDb: 20 } })!;
    assert.equal(withDrop.downbeatPhase === 'drop', halfBarDropLine(g) !== null);
  }
  // Clear: found, and a jump of at least 15 dB.
  assert.equal(halfBarDropClear({ beatMs: 1000, jumpDb: 15 }), true);
  assert.equal(halfBarDropClear({ beatMs: 1000, jumpDb: 14.99 }), false);
  assert.equal(halfBarDropClear({ beatMs: null, jumpDb: 30 }), false);
  assert.equal(halfBarDropClear({ beatMs: 1000, jumpDb: null }), false);
});
