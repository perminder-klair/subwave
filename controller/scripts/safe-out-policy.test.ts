// The DJ Hot Mix safe transition's placement (music/safe-out-policy.ts): the
// outgoing track cut one bar after one of its bar lines, the incoming track's
// first downbeat on that bar line, two bars buffered before it, where the
// mixer once rode the bass out (now one quick pot cut at the line), and the
// fallback a planned seam arms for a partner that does not arrive.
//
// Run: `npm test -- safe-out-policy`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fallbackForPlannedCut, planSafeOut, safeCrossSec, PRE_ROLL_SEC, FALLBACK_BAR_SEC } from '../src/music/safe-out-policy.js';

// One trusted segment at `bpm`, beats from `anchor`, a downbeat on the first beat.
const grid = (bpm: number, anchor = 0.5, beats = 600) => ({
  bpm, beatsPerBar: 4,
  segments: [{ anchorMs: anchor * 1000, periodUs: 60e6 / bpm, beats, downbeatMs: anchor * 1000 }],
});
const near = (x: number, y: number, eps = 1e-3) => assert.ok(Math.abs(x - y) < eps, `${x} vs ${y}`);

test('on a grid: the latest bar line one bar before the end, the incoming downbeat on it', () => {
  const bar = 4 * 60 / 120; // 2 s
  const p = planSafeOut({ a: { ...grid(120, 0.5), endSec: 200.9 }, b: { ...grid(134, 1.2), cueInSec: 0.4 } });
  assert.ok(p);
  assert.equal(p.source, 'grid');
  near(p.barSec, bar);
  // bar lines at 0.5 + 2k; the latest with a bar after it before 200.9 is 198.5
  near(p.entrySec, 198.5);
  near(p.outCueSec, 200.5);
  // the incoming downbeat at 1.2 s, started PRE_ROLL_SEC before it
  near(p.inCueSec!, 1.2 - PRE_ROLL_SEC);
  near(p.leadSec, bar + PRE_ROLL_SEC);
  near(safeCrossSec(p), 3 * bar + PRE_ROLL_SEC);
});

test('the pre-roll never reaches before the incoming cue-in', () => {
  const p = planSafeOut({ a: { ...grid(120), endSec: 200 }, b: { ...grid(128, 0.55), cueInSec: 0.5 } });
  near(p!.inCueSec!, 0.5);
  near(p!.leadSec, p!.barSec + 0.05);
});

test('no incoming downbeat within 30 s, or no incoming side: the incoming keeps its cue', () => {
  const far = planSafeOut({ a: { ...grid(120), endSec: 200 }, b: { ...grid(128, 40), cueInSec: 0 } });
  assert.equal(far!.inCueSec, null);
  near(far!.leadSec, far!.barSec);
  const coast = planSafeOut({ a: { ...grid(120), endSec: 200 } });
  assert.equal(coast!.inCueSec, null);
});

test('no outgoing grid: the bar from the tempo, folded, the bar line a bar before the end', () => {
  const tag = planSafeOut({ a: { bpm: 62, endSec: 180 } });
  assert.equal(tag!.source, 'tempo');
  near(tag!.barSec, 4 * 60 / 124);
  near(tag!.outCueSec, 180);
  const none = planSafeOut({ a: { endSec: 180 } });
  assert.equal(none!.source, 'fallback');
  near(none!.barSec, FALLBACK_BAR_SEC);
  near(none!.entrySec, 178);
});

test('the ride stays inside the track; a track too short for it gets no plan', () => {
  assert.equal(planSafeOut({ a: { endSec: 5 } }), null);
  assert.equal(planSafeOut({ a: { endSec: 0 } }), null);
  // a grid whose bar lines all sit too close to the cue-in falls back to the tempo
  const p = planSafeOut({ a: { ...grid(120, 0.5, 8), endSec: 120, cueInSec: 0 } });
  assert.equal(p!.source, 'tempo');
});

// A planned Hot Mix seam's fallback for a partner that does not arrive: the
// cut stays the mix cut, so the lead is measured to it.
test('a fallback for a planned cut: the bar line one bar before the cut, the lead to the cut', () => {
  // A mix cut on a bar line (0.5 + 2k): the entry is one bar before it.
  const cut = 196.5;
  const p = planSafeOut({ a: { ...grid(120, 0.5), endSec: cut }, b: null });
  near(p!.entrySec, 194.5);
  assert.deepEqual(fallbackForPlannedCut(p, cut), { barSec: 2, leadSec: 2 });
  // Off a bar line (a grid the cut was not planned on): the latest line a bar
  // before it, the lead between one and two bars, never the plan's own cut.
  const off = 197.3;
  const q = planSafeOut({ a: { ...grid(120, 0.5), endSec: off }, b: null });
  near(q!.outCueSec, 196.5);
  const fb = fallbackForPlannedCut(q, off)!;
  near(fb.leadSec, 2.8);
  near(fb.barSec, 2);
});

test('a fallback is in output seconds at the closing tempo, and refuses what cannot be one', () => {
  const p = planSafeOut({ a: { ...grid(120, 0.5), endSec: 196.5 }, b: null });
  const fb = fallbackForPlannedCut(p, 196.5, 1.025)!;
  near(fb.barSec, 2 / 1.025);
  near(fb.leadSec, 2 / 1.025);
  // A tempo outside the mixer's range reads as untouched, as radio.liq does.
  assert.deepEqual(fallbackForPlannedCut(p, 196.5, 1.3), { barSec: 2, leadSec: 2 });
  assert.deepEqual(fallbackForPlannedCut(p, 196.5, Number.NaN), { barSec: 2, leadSec: 2 });
  assert.equal(fallbackForPlannedCut(null, 196.5), null, 'no plan');
  assert.equal(fallbackForPlannedCut(p, p!.entrySec), null, 'a cut at the entry leaves no lead');
  assert.equal(fallbackForPlannedCut(p, Number.NaN), null);
  assert.equal(fallbackForPlannedCut({ barSec: 0, entrySec: 10 }, 12), null, 'no bar');
});
