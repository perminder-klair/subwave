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
//     reads;
//   - the two-beat fold: a 2-beat fit of 4/4 material (downbeats on beat 1
//     and beat 3, spacings of 2 and 4 nearly tied) is read as 4/4 in the
//     half-bar case, so its bars are held until a drop places them and the
//     drop's line is asked for it; a genuine 2/4 reading (no 4-beat spacing),
//     a 3/4, and a 2-beat fit outside the half-bar case's edges stay as
//     fitted. The parity fit itself is untouched;
//   - the kicks a grid stores ride on the fit only while its main segment is
//     still the line they were measured on (mainSegmentLine, kickLineOf).
// Run: npm test -- grid-fit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { GRID_MIN_BEATS, fitGrid, fitGridTempo, fitWholeTrackGrid, gridMissReason, roundHalfEven } from '../src/music/grid-fit.js';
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

test('the Hybrid BPM reading keeps the join its limits were chosen on', () => {
  const ms = (beats: number[]) => beats.map((t) => Math.round(t * 1000));
  const jumping = ms(jumpingLine());
  assert.equal(fitGridTempo(jumping, 392_000), null, 'the two joins drop the longer body: no grid');
  const steady = Array.from({ length: 400 }, (_, i) => i * 480);
  assert.deepEqual(fitGridTempo(steady, 200_000), { bpm: 125, coverage: 1, steadyShare: 0.9576, segmentCount: 1, mainShare: 0.9576 });
  assert.equal(fitGridTempo(steady, 0), null);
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

// The two-beat fold. 120 BPM, 513 beats; downbeats on beats 0, 2 and 4 of
// every 8 (spacings 2, 2, 4): the fit's most common spacing is two beats.
const twoBeatBeats = Array.from({ length: 513 }, (_, i) => 1000 + i * 500);
const twoBeatDownbeats = (pattern: readonly number[], unit: number, beats = twoBeatBeats.length) => {
  const out: number[] = [];
  for (let u = 0; u * unit < beats; u++) for (const k of pattern) if (u * unit + k < beats) out.push(1000 + (u * unit + k) * 500);
  return out;
};

test('the two-beat fold: a 2-beat fit of 4/4 material is read as 4/4 in the half-bar case', async () => {
  const { foldTwoBeatBars, halfBarDropLine } = await import('../src/music/grid-fit.js');
  const downbeatsMs = twoBeatDownbeats([0, 2, 4], 8);
  const raw = fitGrid(twoBeatBeats.map((ms) => ms / 1000), downbeatsMs.map((ms) => ms / 1000))!;
  assert.equal(raw.beatsPerBar, 2, 'the parity fit reads 2 beats a bar');
  assert.equal(raw.twoBeatFolded, undefined);
  const g = fitWholeTrackGrid({ beatsMs: twoBeatBeats, downbeatsMs, durationMs: 258_000 })!;
  assert.equal(g.beatsPerBar, 4);
  assert.equal(g.twoBeatFolded, true);
  assert.equal(g.downbeatHalfbar, 1);
  assert.ok(g.downbeatAgreement! > 0.6 && g.downbeatAgreement! < 0.75, String(g.downbeatAgreement));
  const m = g.segments[0];
  assert.equal(Math.round((m.downbeatMs! - m.anchorMs) / (m.periodUs / 1000)) % 4, 0, 'the majority phase in fours');
  assert.equal(g.downbeatPhase, null);
  assert.equal(g.bpm, 120, 'the tempo never moves');
  const held = fittedGridDecision(g);
  assert.equal(held.bpm, true);
  assert.equal(held.bars, false, 'held until a drop places it');
  assert.equal(held.halfBarHeld, true);
  // Without the fold, the policy trusted it as 2-beat bars.
  assert.equal(fittedGridDecision({ ...g, beatsPerBar: 2, downbeatAgreement: raw.downbeatAgreement, downbeatHalfbar: null }).bars, true);
  // The drop's line is asked for it, over the main segment.
  const line = halfBarDropLine({ beatsMs: twoBeatBeats, downbeatsMs })!;
  assert.ok(line);
  assert.equal(line.lastK, 512);
  // A clear drop places it: on the majority it stays, a beat or two after it
  // moves the line two beats; bars trusted.
  for (const [k, want] of [[256, 0], [257, 2], [258, 2], [255, 0]] as const) {
    const placed = fitWholeTrackGrid({ beatsMs: twoBeatBeats, downbeatsMs, durationMs: 258_000, halfBarDrop: { beatMs: 1000 + k * 500, jumpDb: 18 } })!;
    const pm = placed.segments[0];
    assert.equal(Math.round((pm.downbeatMs! - pm.anchorMs) / (pm.periodUs / 1000)) % 4, want, `drop at beat ${k}`);
    assert.equal(placed.downbeatPhase, 'drop');
    assert.equal(fittedGridDecision(placed).bars, true);
  }
  // The fold on the parity fit's own object, in place.
  const again = fitGrid(twoBeatBeats.map((ms) => ms / 1000), downbeatsMs.map((ms) => ms / 1000))!;
  assert.equal(foldTwoBeatBars(again, downbeatsMs.map((ms) => ms / 1000)), true);
  assert.equal(again.beatsPerBar, 4);
  assert.equal(foldTwoBeatBars(again, downbeatsMs.map((ms) => ms / 1000)), false, 'a 4-beat fit is never folded');
});

test('the two-beat fold leaves a genuine 2/4, a 3/4 and the edges of the case alone', async () => {
  const { foldTwoBeatBars, halfBarDropLine } = await import('../src/music/grid-fit.js');
  const asIs = (downbeatsMs: number[], beatsMs = twoBeatBeats) => {
    const g = fitWholeTrackGrid({ beatsMs, downbeatsMs, durationMs: 258_000 })!;
    return { g, line: halfBarDropLine({ beatsMs, downbeatsMs }) };
  };
  // A downbeat every two beats, no four: a 2/4 reading stays 2/4.
  const twoFour = asIs(twoBeatDownbeats([0], 2));
  assert.equal(twoFour.g.beatsPerBar, 2);
  assert.equal(twoFour.g.twoBeatFolded, undefined);
  assert.equal(twoFour.line, null, 'no drop asked for');
  // 3/4 is never 2 beats a bar.
  const threeFour = asIs(twoBeatDownbeats([0], 3, 511), twoBeatBeats.slice(0, 511));
  assert.equal(threeFour.g.beatsPerBar, 3);
  assert.equal(threeFour.g.twoBeatFolded, undefined);
  // The four-beat share: one four for every three twos is at the edge, in
  // (0, 2, 4, 6 then 10, the last downbeat a four on); one for every four twos is out.
  const atEdge = twoBeatDownbeats([0, 2, 4, 6], 10, 401);
  assert.equal(asIs(atEdge, twoBeatBeats.slice(0, 401)).g.twoBeatFolded, true, 'four share 0.25');
  const under = twoBeatDownbeats([0, 2, 4, 6, 8], 12, 481);
  const u = asIs(under, twoBeatBeats.slice(0, 481));
  assert.equal(u.g.beatsPerBar, 2, 'four share 0.2');
  assert.equal(u.line, null);
  // Spacings 2, 2, 4, 4 (tied: the fit takes two beats) put 0.75 of the
  // downbeats on one phase in fours: a plain 4/4 reading's agreement, outside
  // the half-bar case, so never folded into it.
  const agreeing = asIs(twoBeatDownbeats([0, 2, 4, 8], 12, 505), twoBeatBeats.slice(0, 505));
  assert.equal(agreeing.g.beatsPerBar, 2);
  assert.equal(agreeing.line, null);
  // The half-bar share's edge, on a fit built by hand: one segment, 400 beats,
  // 20 downbeats in the pattern 0, 2, 4 (spacings 2, 2, 4), two of them a beat
  // off: half-bar share 0.9, in; three off: 0.85, out.
  const handFit = () => ({
    segments: [{ anchorS: 0, periodS: 0.5, lastK: 400, hits: 401, downbeatS: 0 }], beatsPerBar: 2, coverage: 1, residualS: 0,
    downbeatAgreement: 0.8, downbeatHalfbar: null, mainSegment: 0,
  });
  const ks = Array.from({ length: 20 }, (_, j) => Math.floor(j / 3) * 8 + [0, 2, 4][j % 3]);
  const off = (n: number) => ks.map((k, j) => (j > 0 && j % 9 === 0 && j / 9 <= n ? k + 1 : k) * 0.5);
  assert.equal(ks.filter((_, j) => j > 0 && j % 9 === 0).length, 2);
  const two = handFit();
  assert.equal(foldTwoBeatBars(two, off(2)), true);
  assert.equal(two.downbeatHalfbar, 0.9);
  const ks3 = ks.map((k, j) => (j === 1 || j === 9 || j === 18 ? k + 1 : k) * 0.5);
  assert.equal(foldTwoBeatBars(handFit(), ks3), false, 'half-bar share 0.85');
  assert.equal(foldTwoBeatBars(handFit(), []), false, 'no downbeat placed');
});

test('stored kicks ride on the fit only on the line they were measured on', async () => {
  const { kickLineOf, mainSegmentLine, sameKickLine } = await import('../src/music/grid-fit.js');
  const beatsMs = Array.from({ length: 256 }, (_, i) => 1000 + i * 500);
  const g = { beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0), durationMs: 130_000 };
  const line = mainSegmentLine(g)!;
  assert.ok(Math.abs(line.anchorS - 1) < 1e-9 && Math.abs(line.periodS - 0.5) < 1e-9 && line.lastK === 255, JSON.stringify(line));
  assert.deepEqual(kickLineOf(line), { anchorMs: 1000, periodUs: 500_000, beats: 256 });
  assert.equal(mainSegmentLine({ beatsMs: beatsMs.slice(0, 8), downbeatsMs: [] }), null, 'no grid, no line');
  const hits = '1000'.repeat(64);
  const kicked = fitWholeTrackGrid({ ...g, kickBeats: { anchorMs: 1000, periodUs: 500_000, hits } })!;
  assert.deepEqual(kicked.kickBeats, { segment: 0, hits });
  assert.deepEqual({ ...kicked, kickBeats: undefined }, { ...fitWholeTrackGrid(g)!, kickBeats: undefined }, 'nothing else moves');
  assert.equal('kickBeats' in fitWholeTrackGrid(g)!, false);
  // Another line (the anchor, the period, the length): not this fit's.
  for (const other of [{ anchorMs: 1001, periodUs: 500_000, hits }, { anchorMs: 1000, periodUs: 500_001, hits }, { anchorMs: 1000, periodUs: 500_000, hits: hits.slice(1) }]) {
    assert.equal(fitWholeTrackGrid({ ...g, kickBeats: other })!.kickBeats, undefined, JSON.stringify(other).slice(0, 50));
    assert.equal(sameKickLine(other, line), false);
  }
  assert.equal(sameKickLine({ anchorMs: 1000, periodUs: 500_000, hits }, line), true);
});

test('a line grown a beat at a time on kept sums is the refitted line, to the last bit', async () => {
  const { fitLine, fitLineFrom } = await import('../src/music/grid-fit.js');
  // The refit in full, as it was before the sums were kept.
  const refit = (ks: number[], ts: number[]) => {
    const n = ks.length;
    const mk = ks.reduce((x, k) => x + k, 0) / n;
    const mt = ts.reduce((x, t) => x + t, 0) / n;
    let sxx = 0;
    let sxy = 0;
    ks.forEach((k, i) => { sxx += (k - mk) * (k - mk); sxy += (k - mk) * (ts[i] - mt); });
    return { a: mt - (sxy / sxx) * mk, p: sxy / sxx };
  };
  let seed = 11;
  const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const ks: number[] = [];
  const ts: number[] = [];
  let sumK = 0;
  let sumT = 0;
  for (let i = 0; i < 3000; i++) {
    const k = i + Math.floor(i / 90) * 3; // beats missed at each break
    const t = 0.273 + k * 0.4838709 + noise() * 0.02;
    ks.push(k);
    ts.push(t);
    sumK += k;
    sumT += t;
    if (!i) continue;
    const want = refit(ks, ts);
    assert.deepEqual(fitLineFrom(ks, ts, sumK, sumT), want);
    assert.deepEqual(fitLine(ks, ts), want);
  }
});
