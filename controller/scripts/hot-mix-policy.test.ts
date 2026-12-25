// DJ Hot Mix, the pick rules on their own: the tempo resolver, the octave-safe
// step, the curve and the window it anchors, the window's two failure
// directions, the requests toggle, and the saved shape on both the strict save
// path and the lenient load path.
// Run: `npm test -- hot-mix-policy`.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  curveBpmAt, describeTempoWindow, fitsTempoWindow, hotMixOf, hotMixRankTarget, mixTempoOf, nearestTempoFallback, octaveNearest,
  takesRequests, tempoStepPct, tempoWindowFor, withinCurveReach, withinTempoWindow,
} from '../src/music/hot-mix-policy.js';
import { hotMixSideOf } from '../src/music/hot-mix-grid.js';
import { fitStoredGrid } from '../src/music/fitted-grid.js';
import { HOT_MIX_STEP_PCT_DEFAULT, repairHotMix, repairShowForLoad, showSchema } from '../src/schemas/show.js';
import { prevShowChangeMs } from '../src/broadcast/show-boundary.js';

const show = (hotMix: unknown) => ({ hotMix });
const ON = (extra: Record<string, unknown> = {}) => show({ enabled: true, ...extra });

// ─── the tempo a mix can trust ──────────────────────────────────────────────

// Whole-track beats at `bpm` from 200 ms over 300 s, a downbeat every fourth.
// `noisyFrom`: from that share of the track on, an extra off-beat detection
// after every beat, which pulls the fit's coverage down without moving its
// tempo. `steady`: from that share on, the tempo drops by a fifth.
function stored(bpm: number, { noisyFrom = 1, steady = 1 } = {}) {
  const beatsMs: number[] = [];
  const p = 60_000 / bpm;
  for (let t = 200; t < 299_999; t += t / 300_000 < steady ? p : p * 1.25) {
    beatsMs.push(Math.round(t));
    if (t / 300_000 >= noisyFrom) beatsMs.push(Math.round(t + p * 0.37));
  }
  beatsMs.sort((a, b) => a - b);
  return { beatsMs, downbeatsMs: beatsMs.filter((_, i) => i % 4 === 0), durationMs: 300_000 };
}
// The tempo the pick paths judge on: the seam planner's own side.
const tempoOf = (grid: ReturnType<typeof stored>, headBpm: number | null) => mixTempoOf(hotMixSideOf(fitStoredGrid(grid), headBpm));

test('resolver: a grid the Hot Mix policy trusts answers with the fitted tempo, not the stored head estimate', () => {
  // Full coverage: trusted whatever the head said, at the grid's tempo.
  assert.equal(tempoOf(stored(125), 99.38), 125);
  assert.equal(tempoOf(stored(125), null), 125);
  // Coverage under the gate, but the grid refines the head's 123.05: trusted,
  // and the tempo is the grid's 125, never the head's quantised 123.05.
  assert.equal(tempoOf(stored(125, { noisyFrom: 0.7 }), 123.05), 125);
});

test('resolver: a grid held by its coverage on a metrical disagreement is unknown', () => {
  // The head read 99.38 over the first 40 s; the whole-track grid holds 125
  // on too little coverage (0.77). Neither number is trusted for a 3 % step.
  assert.equal(tempoOf(stored(125, { noisyFrom: 0.7 }), 99.38), null);
});

test('resolver: an unsteady grid, no grid, an unfitted one or a side the planner refused is unknown', () => {
  assert.equal(tempoOf(stored(125, { steady: 0.4 }), 99.38), null);
  assert.equal(mixTempoOf(hotMixSideOf(null, 123.05)), null);
  assert.equal(mixTempoOf(hotMixSideOf({ ok: false, reason: 'no-steady-grid' }, 123.05)), null);
  assert.equal(mixTempoOf({ ok: false, reason: 'beat grid tempo not trusted' }), null);
  assert.equal(mixTempoOf(null), null);
  assert.equal(mixTempoOf(undefined), null);
});

test('resolver: a resolved tempo is judged octave-safe like any other', () => {
  const w = tempoWindowFor(ON({ curve: [{ at: 0, bpm: 124 }] }), null, 0)!;
  assert.equal(fitsTempoWindow(tempoOf(stored(62.5), 62.5), w), true);
  assert.equal(fitsTempoWindow(tempoOf(stored(125), 125), w), true);
});

// ─── the step ───────────────────────────────────────────────────────────────

test('the step is octave-safe: half and double time sit next to the anchor', () => {
  assert.equal(octaveNearest(128, 64), 128);
  assert.equal(octaveNearest(128, 256), 128);
  assert.equal(tempoStepPct(128, 64), 0);
  assert.ok(Math.abs((tempoStepPct(120, 126) as number) - 5) < 1e-9);
  // 70 against 128: doubled to 140, 9.4 % away, never read as 45 % slower.
  assert.ok(Math.abs((tempoStepPct(128, 70) as number) - 9.375) < 1e-9);
});

test('an unusable tempo has no step at all', () => {
  assert.equal(tempoStepPct(128, null), null);
  assert.equal(tempoStepPct(null, 128), null);
  assert.equal(tempoStepPct(128, 0), null);
  assert.equal(tempoStepPct(128, Number.NaN), null);
});

// ─── the curve ──────────────────────────────────────────────────────────────

test('the curve is linear between points and flat beyond its ends', () => {
  const curve = [{ at: 0, bpm: 118 }, { at: 50, bpm: 128 }, { at: 100, bpm: 122 }];
  assert.equal(curveBpmAt(curve, 0), 118);
  assert.equal(curveBpmAt(curve, 0.25), 123);
  assert.equal(curveBpmAt(curve, 0.5), 128);
  assert.equal(curveBpmAt(curve, 0.75), 125);
  assert.equal(curveBpmAt([{ at: 20, bpm: 120 }], 0.05), 120);
  assert.equal(curveBpmAt(curve, null), null);
  assert.equal(curveBpmAt([], 0.5), null);
});

// ─── the window ─────────────────────────────────────────────────────────────

test('off, malformed or absent is no window: the show picks as it always did', () => {
  assert.equal(tempoWindowFor(show(undefined), 128, null), null);
  assert.equal(tempoWindowFor(show({ enabled: false }), 128, null), null);
  assert.equal(tempoWindowFor(show('yes'), 128, null), null);
  assert.equal(tempoWindowFor(null, 128, null), null);
  assert.equal(hotMixOf(show({ enabled: 'true' })), null);
});

test('the window is the step around the anchor, the default when the step is bad', () => {
  const w = tempoWindowFor(ON(), 125, null)!;
  assert.equal(HOT_MIX_STEP_PCT_DEFAULT, 3);
  assert.deepEqual(w, { anchorBpm: 125, maxStepPct: HOT_MIX_STEP_PCT_DEFAULT, targetBpm: null, anchoredOn: 'predecessor' });
  assert.equal(tempoWindowFor(ON({ maxStepPct: 400 }), 125, null)!.maxStepPct, HOT_MIX_STEP_PCT_DEFAULT);
  assert.equal(tempoWindowFor(ON({ maxStepPct: 6 }), 125, null)!.maxStepPct, 6);
  assert.equal(fitsTempoWindow(128.75, w), true);
  assert.equal(fitsTempoWindow(129, w), false);
  assert.equal(fitsTempoWindow(62.5, w), true);
  assert.equal(fitsTempoWindow(null, w), false);
});

test('without a curve, an anchor with no tempo has no window', () => {
  assert.equal(tempoWindowFor(ON(), null, 0.5), null);
  assert.equal(tempoWindowFor(ON(), 0, 0.5), null);
});

test('with a curve the window is the step around the curve\'s tempo, never the predecessor\'s', () => {
  // The predecessor closed the previous show at 96; the curve asks for 122.
  const curve = [{ at: 0, bpm: 122 }, { at: 50, bpm: 124 }, { at: 75, bpm: 123 }, { at: 90, bpm: 122 }];
  const w = tempoWindowFor(ON({ curve, maxStepPct: 3 }), 96, 0)!;
  assert.deepEqual(w, { anchorBpm: 122, maxStepPct: 3, targetBpm: 122, anchoredOn: 'curve' });
  assert.equal(fitsTempoWindow(125, w), true);
  assert.equal(fitsTempoWindow(99.38, w), false);
  assert.equal(fitsTempoWindow(98.9, w), false, 'within a step of the predecessor is no longer enough');
  // The same window whatever the predecessor, unknown included.
  assert.deepEqual(tempoWindowFor(ON({ curve, maxStepPct: 3 }), null, 0), w);
  assert.deepEqual(tempoWindowFor(ON({ curve, maxStepPct: 3 }), 140, 0), w);
  // Interpolated at the pick's own position.
  assert.equal(tempoWindowFor(ON({ curve, maxStepPct: 3 }), 96, 0.25)!.anchorBpm, 123);
  // A curve at an unknown position stands aside: the predecessor anchors.
  assert.deepEqual(tempoWindowFor(ON({ curve, maxStepPct: 3 }), 120, null), { anchorBpm: 120, maxStepPct: 3, targetBpm: null, anchoredOn: 'predecessor' });
  assert.match(describeTempoWindow(w), /^118-126 BPM around 122 \(±3%, the curve's tempo\)$/);
  assert.match(describeTempoWindow(tempoWindowFor(ON(), 124, null)!), /around 124 \(±3%, the previous track's tempo\)/);
});

test('inside a curve\'s window the tempos on its target come first, each group in the order it came', () => {
  const w = tempoWindowFor(ON({ curve: [{ at: 0, bpm: 122 }], maxStepPct: 3 }), 96, 0)!;
  const tracks = [{ id: 'edge-low', bpm: 118.5 }, { id: 'far', bpm: 130 }, { id: 'on', bpm: 122.5 }, { id: 'edge-high', bpm: 125 }, { id: 'half', bpm: 61 }, { id: 'none', bpm: null }];
  assert.deepEqual(withinTempoWindow(tracks, w, (t) => t.bpm).map((t) => t.id), ['on', 'half', 'edge-low', 'edge-high']);
  // Without a curve the window keeps the order it was given.
  const free = tempoWindowFor(ON({ maxStepPct: 3 }), 122, null)!;
  assert.deepEqual(withinTempoWindow(tracks, free, (t) => t.bpm).map((t) => t.id), ['edge-low', 'on', 'edge-high', 'half']);
});

test('the ranking aims at the window\'s anchor tempo with the predecessor\'s key', () => {
  const w = tempoWindowFor(ON({ curve: [{ at: 0, bpm: 122 }] }), 96, 0)!;
  assert.deepEqual(hotMixRankTarget(w, { bpm: 96, key: '8A', keyEnd: '9A' }), { bpm: 122, key: '8A', keyEnd: '9A' });
  assert.deepEqual(hotMixRankTarget(w, null), { key: null, bpm: 122 });
  const pred = { bpm: 96, key: '8A' };
  assert.equal(hotMixRankTarget(null, pred), pred);
});

test('the curve\'s reach: the step around its lowest to highest tempo, octave-safe', () => {
  const hm = hotMixOf(ON({ curve: [{ at: 0, bpm: 120 }, { at: 100, bpm: 126 }], maxStepPct: 3 }))!;
  assert.equal(withinCurveReach(116.5, hm), true);
  assert.equal(withinCurveReach(129.7, hm), true);
  assert.equal(withinCurveReach(64, hm), true);
  assert.equal(withinCurveReach(99.38, hm), false);
  assert.equal(withinCurveReach(null, hm), false);
  assert.equal(withinCurveReach(122, hotMixOf(ON())!), false);
});

test('the hard window drops unknown tempos and hands back a fresh array', () => {
  const w = tempoWindowFor(ON(), 128, null)!;
  const input = [{ bpm: 128 }];
  const out = withinTempoWindow(input, w, (t) => t.bpm);
  assert.notEqual(out, input);
  assert.deepEqual(withinTempoWindow([{ bpm: null }, { bpm: 200 }], w, (t) => t.bpm), []);
});

// ─── never-starve ───────────────────────────────────────────────────────────

test('the fallback measures from the curve\'s target, not the predecessor', () => {
  const w = tempoWindowFor(ON({ curve: [{ at: 0, bpm: 122 }], maxStepPct: 3 }), 96, 0)!;
  const fit = nearestTempoFallback([
    { id: 'near-predecessor', bpm: 97, key: null },
    { id: 'nearest-target', bpm: 128, key: null },
    { id: 'unknown', bpm: null, key: null },
  ], w, (t) => t, null);
  assert.equal(fit.relaxed, true);
  assert.deepEqual(fit.tracks.map((t) => t.id), ['nearest-target']);
});

test('the fallback keeps the window when it has anything', () => {
  const w = tempoWindowFor(ON(), 128, null)!;
  const fit = nearestTempoFallback([{ id: 'in', bpm: 130, key: null }, { id: 'out', bpm: 150, key: null }], w, (t) => t, null);
  assert.equal(fit.relaxed, false);
  assert.deepEqual(fit.tracks.map((t) => t.id), ['in']);
});

test('with nothing in the window: nearest tempo first, a compatible key breaks near-ties', () => {
  const w = tempoWindowFor(ON({ maxStepPct: 2 }), 128, null)!;
  const tracks = [
    { id: 'far', bpm: 150, key: '8A' },
    { id: 'near-clash', bpm: 134, key: '3B' },
    { id: 'near-match', bpm: 134.5, key: '9A' },
    { id: 'unknown', bpm: null, key: '8A' },
  ];
  const fit = nearestTempoFallback(tracks, w, (t) => t, '8A');
  assert.equal(fit.relaxed, true);
  // 150 is 17 % away, beyond one step past the nearest (4.7 % + 2 %): left out.
  assert.deepEqual(fit.tracks.map((t) => t.id), ['near-match', 'near-clash']);
});

test('the fallback never returns its input, and only offers unknown tempos when nothing else exists', () => {
  const w = tempoWindowFor(ON(), 128, null)!;
  const input = [{ bpm: null, key: null }];
  const fit = nearestTempoFallback(input, w, (t) => t, null);
  assert.notEqual(fit.tracks, input);
  assert.deepEqual(fit.tracks, input);
});

// ─── requests ───────────────────────────────────────────────────────────────

test('a Hot Mix show closes requests by default; the toggle opens them', () => {
  assert.equal(takesRequests(null), true);
  assert.equal(takesRequests(show(undefined)), true);
  assert.equal(takesRequests(show({ enabled: false, closeRequests: true })), true);
  assert.equal(takesRequests(ON()), false);
  assert.equal(takesRequests(ON({ closeRequests: true })), false);
  assert.equal(takesRequests(ON({ closeRequests: false })), true);
});

// ─── the saved shape ────────────────────────────────────────────────────────

const ctx = { personaIds: null, moodNames: null, themeIds: null, minTrackSeconds: null };
const parse = (extra: Record<string, unknown>) => showSchema(ctx).safeParse({ name: 'Mix', personaId: 'p', ...extra });
const OFF = { enabled: false, maxStepPct: 3, curve: [], closeRequests: true, phraseBars: 16, phraseMix: true, preferPhraseReady: true };

test('a show saved before the field keeps no block; a block without the new fields reads the defaults', () => {
  const r = parse({});
  assert.ok(r.success);
  assert.equal(r.data.hotMix, undefined);
  assert.equal(parse({ hotMix: null }).data?.hotMix, undefined);
  assert.deepEqual(parse({ hotMix: { enabled: true, maxStepPct: 3 } }).data?.hotMix, { ...OFF, enabled: true });
});

test('save: numeric strings are read, the curve is ordered and de-duplicated by position', () => {
  const r = parse({ hotMix: { enabled: true, maxStepPct: '4', curve: [{ at: '100', bpm: 124 }, { at: 0, bpm: '118' }, { at: 100, bpm: 126 }], closeRequests: false } });
  assert.ok(r.success);
  assert.deepEqual(r.data.hotMix, { ...OFF, enabled: true, maxStepPct: 4, curve: [{ at: 0, bpm: 118 }, { at: 100, bpm: 126 }], closeRequests: false });
  // Only an explicit false opens requests.
  assert.equal(parse({ hotMix: { enabled: true, closeRequests: 'no' } }).data?.hotMix?.closeRequests, true);
});

test('save REFUSES an out-of-bounds step or curve point; load drops or defaults it', () => {
  assert.equal(parse({ hotMix: { enabled: true, maxStepPct: 50 } }).success, false);
  assert.equal(parse({ hotMix: { enabled: true, curve: [{ at: 120, bpm: 128 }] } }).success, false);
  assert.equal(parse({ hotMix: { enabled: true, curve: [{ at: 50, bpm: 400 }] } }).success, false);
  assert.equal(parse({ hotMix: { enabled: true, curve: Array.from({ length: 9 }, (_, i) => ({ at: i * 10, bpm: 120 })) } }).success, false);
  assert.deepEqual(repairHotMix({ enabled: true, maxStepPct: 50, curve: [{ at: 120, bpm: 128 }, { at: 50, bpm: 126 }, 'x'] }),
    { ...OFF, enabled: true, curve: [{ at: 50, bpm: 126 }] });
  assert.deepEqual(repairHotMix('on'), OFF);
});

test('the phrase settings: on at 16 bars by default, an explicit false kept, another length refused on save and repaired on load', () => {
  const full = { ...OFF, enabled: true };
  const off = { phraseMix: false, preferPhraseReady: false };
  for (const read of [(hotMix: object) => parse({ hotMix }).data?.hotMix, repairHotMix]) {
    assert.deepEqual(read({ enabled: true }), full, 'a block from before the keys is the whole feature');
    assert.deepEqual(read({ enabled: true, phraseMix: null, preferPhraseReady: 'no' }), full);
    assert.deepEqual(read({ enabled: true, ...off, phraseBars: '32' }), { ...full, ...off, phraseBars: 32 });
  }
  for (const phraseBars of [12, 0, 64, 'x']) {
    assert.equal(parse({ hotMix: { enabled: true, phraseBars } }).success, false, String(phraseBars));
    assert.equal(repairHotMix({ enabled: true, phraseBars }).phraseBars, 16);
  }
});

test('the load path repairs before the schema, so a stale block costs the value, not the show', () => {
  const repaired = repairShowForLoad({ name: 'Mix', personaId: 'p', hotMix: { enabled: true, maxStepPct: 99, curve: [{ at: 'x', bpm: 1 }] } }, null);
  const r = showSchema(ctx).safeParse(repaired);
  assert.ok(r.success);
  assert.deepEqual(r.data.hotMix, { ...OFF, enabled: true });
  assert.equal(repairShowForLoad({ name: 'Mix', personaId: 'p' }, null).hotMix, undefined);
});

// ─── the show's start ───────────────────────────────────────────────────────

test('prevShowChangeMs: the hour the show on air began, or null past the horizon', () => {
  const H = 3_600_000;
  const t0 = 1_000 * H;
  // Shows change at t0 and t0 + 3h; the one on air at t0 + 2.5h began at t0.
  const keyAt = (ms: number) => (ms < t0 ? 'a' : ms < t0 + 3 * H ? 'b' : 'c');
  const minuteAt = (ms: number) => Math.floor(ms / 60_000) % 60;
  assert.equal(prevShowChangeMs({ atMs: t0 + 2.5 * H, horizonMs: 12 * H, keyAt, minuteAt }), t0);
  assert.equal(prevShowChangeMs({ atMs: t0 + 2.5 * H, horizonMs: 2 * H, keyAt, minuteAt }), null);
  // A takeover edge between hours is a change like any other.
  assert.equal(prevShowChangeMs({ atMs: t0 + 2.5 * H, horizonMs: 12 * H, keyAt: (ms) => (ms < t0 + 2.2 * H ? 'b' : 'x'), minuteAt, extra: [t0 + 2.2 * H] }), t0 + 2.2 * H);
});
