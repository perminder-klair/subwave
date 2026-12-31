// Unit tests for the DJ transition-effect helpers in music/mix.ts — the pure
// maths behind the sweep/washout gate (PR #606 rework). Run:
// `npm test -- mix-fx`.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chopPeriodFor,
  crossSecondsFor,
  endingCrossSecondsFor,
  washoutCrossSecondsFor,
  washoutDelayFor,
  effectAllowedFor,
  gainForLoudness,
  boostNeedsPeak,
  loopBarFor,
  loopCrossSecondsFor,
  loudnessFromReplayGain,
  WASHOUT_CROSS_TARGET_SECONDS,
  CROSS_MAX_SECONDS,
  LOUDNESS_MAX_BOOST_DB,
  LOUDNESS_CUT_CLAMP_DB,
  REPLAYGAIN_REFERENCE_LUFS,
} from '../src/music/mix.js';

test('half/double readings produce identical transition timing', () => {
  // The measured failure in #1417 is strictly octave-shaped: slow material
  // at 62–88 BPM is often stored at 124–176. Either reading describes the
  // same rhythmic grid for transition purposes, so no timing consumer may
  // change merely because beat_track chose the other octave.
  const slow = { bpm: 76, key: '8A' };
  const doubled = { bpm: 152, key: '8A' };
  const next = { bpm: 103, key: '3B' };

  assert.equal(crossSecondsFor(slow, next), crossSecondsFor(doubled, next));
  assert.equal(
    endingCrossSecondsFor({ ...slow, ending: 'cold' }, null),
    endingCrossSecondsFor({ ...doubled, ending: 'cold' }, null),
  );
  assert.equal(washoutDelayFor(slow.bpm), washoutDelayFor(doubled.bpm));
  assert.equal(loopBarFor(slow.bpm), loopBarFor(doubled.bpm));
  assert.equal(loopCrossSecondsFor(slow), loopCrossSecondsFor(doubled));
  assert.equal(chopPeriodFor(slow.bpm), chopPeriodFor(doubled.bpm));
  assert.equal(chopPeriodFor(55), chopPeriodFor(110));

  // A second corpus edge catches rounding inside the washout canvas: this
  // pair differs under raw BPM even though 65 and 130 are the same pulse.
  assert.equal(
    washoutCrossSecondsFor({ bpm: 65, key: null }),
    washoutCrossSecondsFor({ bpm: 130, key: null }),
  );
});

// Equality between two readings is necessary but NOT sufficient: two equally
// OFF-grid values compare equal just as happily as two aligned ones, and
// that is precisely how a clamp applied after the octave fold flattened the
// whole 110–160 band onto a flat 0.75s chop gate while the invariance test
// above stayed green. So assert the property the doc comments actually
// promise: the stamped period is the track's beat (or its dotted eighth)
// scaled by a power of two, i.e. it lands ON the grid at some octave.
//
// `unit` is derived from the RAW bpm on purpose, so this cannot be satisfied
// by mirroring whatever timingBpm happens to do — any octave of the reading
// is a power of two away from it either way. Division by an exact power of
// two is exact in binary FP, so the only slack is the 2-dp stamp rounding,
// which the expectation reproduces rather than tolerates.
function assertOnGrid(value: number, unit: number, lo: number, hi: number, label: string) {
  const octave = Math.round(Math.log2(unit / value));
  const exact = unit / Math.pow(2, octave);
  assert.equal(
    value, Math.round(exact * 100) / 100,
    `${label}: ${value}s is not a power-of-two multiple of ${unit}s (nearest is ${exact})`,
  );
  assert.ok(value >= lo && value <= hi, `${label}: ${value}s outside the audible window [${lo}, ${hi}]`);
}

test('effect periods stay on the beat grid across the whole tempo range', () => {
  // 30–300 BPM in 0.1 steps: every real reading, both octaves of it, and the
  // 110 fold boundary from both sides.
  for (let tenths = 300; tenths <= 3000; tenths++) {
    const bpm = tenths / 10;
    const beat = 60 / bpm;
    assertOnGrid(chopPeriodFor(bpm), beat, 0.25, 0.75, `chop @ ${bpm}`);
    assertOnGrid(washoutDelayFor(bpm), 0.75 * beat, 0.18, 0.45, `washout tap @ ${bpm}`);
    assertOnGrid(loopBarFor(bpm), 4 * beat, 1.2, 3.4, `loop bar @ ${bpm}`);
  }
});

test('effect periods are octave-invariant below the 110 fold line too', () => {
  // timingBpm only folds at or above 110, so a true 52 BPM track stored as
  // 104 is left raw — the measured #1417 corpus starts at 124. The effect
  // periods must not care: they fold their own result by powers of two, so
  // they agree on either side of that threshold. The bar-snapped canvases
  // legitimately do not, which is why they are not asserted here.
  for (const bpm of [41.7, 52, 55, 56.2, 63, 76, 104, 109]) {
    assert.equal(chopPeriodFor(bpm), chopPeriodFor(bpm * 2), `chop @ ${bpm}`);
    assert.equal(washoutDelayFor(bpm), washoutDelayFor(bpm * 2), `washout tap @ ${bpm}`);
    assert.equal(loopBarFor(bpm), loopBarFor(bpm * 2), `loop bar @ ${bpm}`);
  }
});

test('the 110–160 band keeps a one-beat chop gate (the #1434 regression)', () => {
  // The clamp-after-fold bug returned a flat 0.75s here — 1.38 beats at 110
  // rising to 1.90 at 152 — so the gate walked the grid and cut mid-note,
  // against chopPeriodFor's own "opens at each beat start" contract.
  assert.equal(chopPeriodFor(110), 0.55);
  assert.equal(chopPeriodFor(120), 0.5);
  assert.equal(chopPeriodFor(128), 0.47);
  assert.equal(chopPeriodFor(140), 0.43);
  // 152 is the doubled reading of 76: half a beat of the folded pulse.
  assert.equal(chopPeriodFor(152), 0.39);
  assert.equal(chopPeriodFor(76), 0.39);
});

test('snaps to whole bars of the flagged track', () => {
  // 120 BPM → bar = 2s → 6 bars = exactly the 12s target.
  assert.equal(washoutCrossSecondsFor({ bpm: 120, key: null }), 12);
  // 100 BPM → bar = 2.4s → round(12 / 2.4) = 5 bars = 12s.
  assert.equal(washoutCrossSecondsFor({ bpm: 100, key: null }), 12);
  // 140 is the doubled reading of 70, so both use the slower pulse: bar
  // ≈3.43s → round(3.5) = 4 bars ≈13.7s (within [8,14]).
  assert.equal(washoutCrossSecondsFor({ bpm: 140, key: null }), 13.7);
  assert.equal(washoutCrossSecondsFor({ bpm: 70, key: null }), 13.7);
});

test('unknown BPM → fixed 10s fallback', () => {
  assert.equal(washoutCrossSecondsFor({ bpm: null, key: null }), 10);
  assert.equal(washoutCrossSecondsFor({ bpm: null, key: '8A' }), 10);
  assert.equal(washoutCrossSecondsFor({ bpm: 0, key: null }), 10);
});

test('clamped to [8, 14] regardless of tempo', () => {
  // 30 BPM → bar = 8s → 2 bars = 16s, over CROSS_MAX_SECONDS → the nearest
  // half bar under it, 12s, never a clamp to 14 that sits on no beat.
  assert.equal(washoutCrossSecondsFor({ bpm: 30, key: null }), 12);
  // Absurdly fast tempo still lands in range.
  const fast = washoutCrossSecondsFor({ bpm: 300, key: null });
  assert.ok(fast >= 8 && fast <= CROSS_MAX_SECONDS, `got ${fast}`);
});

test('admin crossfade ceiling wins over the target', () => {
  // 120 folds to a 4s bar: under a 9s ceiling the 12s target lands on the
  // half bar at 8s, not on the ceiling itself.
  assert.equal(washoutCrossSecondsFor({ bpm: 120, key: null }, 9), 8);
  // A ceiling below the 8s floor wins too — an explicit short crossfade is
  // the operator's call (same rule as crossSecondsFor).
  assert.equal(washoutCrossSecondsFor({ bpm: 120, key: null }, 6), 6);
  // A ceiling above CROSS_MAX changes nothing.
  assert.equal(washoutCrossSecondsFor({ bpm: 30, key: null }, 20), 12);
});

test('target constant is what the maths aims at', () => {
  assert.equal(WASHOUT_CROSS_TARGET_SECONDS, 12);
});

test('dotted eighth of the octave-safe timing pulse', () => {
  // 120 folds to the 60 BPM pulse: its 0.75s tap is out of the audible
  // window, so it HALVES to 0.375 — a dotted eighth of the 120 reading and a
  // dotted sixteenth of the folded pulse, which is the same instant.
  assert.equal(washoutDelayFor(120), 0.38);
  // 100 BPM → 0.45s (right at the window edge, no halving needed).
  assert.equal(washoutDelayFor(100), 0.45);
});

test('halved, not clamped, for extreme tempi', () => {
  // Slow → the dotted eighth overshoots the window and halves onto the grid.
  // A clamp would have parked this at the 0.45 ceiling, which is 0.45 of a
  // beat at 60 BPM and a subdivision of nothing.
  assert.equal(washoutDelayFor(60), 0.38);
  // 300 folds through 150 to the 75 BPM pulse, then halves once: 0.3s is
  // 1.5 beats of the raw reading, still on the eighth-note grid.
  assert.equal(washoutDelayFor(300), 0.3);
});

test('unknown BPM → 0.30s neutral default (radio.liq fallback twin)', () => {
  assert.equal(washoutDelayFor(null), 0.3);
  assert.equal(washoutDelayFor(0), 0.3);
  assert.equal(washoutDelayFor(-5), 0.3);
});

test('sweep blocked between tempo/key-locked tracks', () => {
  // Same tempo, same key → mixCompat 1.0 → a beat-blend beats a sweep.
  assert.equal(effectAllowedFor('sweep', { bpm: 124, key: '8A' }, { bpm: 124, key: '8A' }), false);
  // Locked tempo, adjacent key → still ≥ 0.6.
  assert.equal(effectAllowedFor('sweep', { bpm: 124, key: '8A' }, { bpm: 124, key: '9A' }), false);
});

test('sweep allowed on a real clash', () => {
  // Unrelated tempo and key → mixCompat 0.
  assert.equal(effectAllowedFor('sweep', { bpm: 80, key: '3B' }, { bpm: 128, key: '9A' }), true);
  // Big tempo jump, no key data.
  assert.equal(effectAllowedFor('sweep', { bpm: 80, key: null }, { bpm: 128, key: null }), true);
});

test('sweep passes when either side is un-analysed (data cannot contradict)', () => {
  assert.equal(effectAllowedFor('sweep', { bpm: null, key: null }, { bpm: 124, key: '8A' }), true);
  assert.equal(effectAllowedFor('sweep', { bpm: 124, key: '8A' }, { bpm: null, key: null }), true);
});

test('blend is the sweep mirror — compatible pairs only', () => {
  // Locked tempo + key → handover territory.
  assert.equal(effectAllowedFor('blend', { bpm: 124, key: '8A' }, { bpm: 124, key: '8A' }), true);
  // Full clash → the handover would expose it.
  assert.equal(effectAllowedFor('blend', { bpm: 80, key: '3B' }, { bpm: 128, key: '9A' }), false);
  // Un-analysed → trust the DJ.
  assert.equal(effectAllowedFor('blend', { bpm: null, key: null }, { bpm: 124, key: '8A' }), true);
});

test('washout is never data-gated (cooldown rations it)', () => {
  assert.equal(effectAllowedFor('washout', { bpm: 124, key: '8A' }, { bpm: 124, key: '8A' }), true);
  assert.equal(effectAllowedFor('washout', { bpm: null, key: null }, { bpm: null, key: null }), true);
});

test('no measurement → null (unity gain, pre-feature behaviour)', () => {
  assert.equal(gainForLoudness(null), null);
  assert.equal(gainForLoudness(undefined), null);
  assert.equal(gainForLoudness(NaN), null);
});

// A boost needs a known peak (see the next block); these cases pin the
// clamps, so they give the track ample headroom.
const ROOM = { peakDb: -30 };

test('within-cap gains are the exact target distance', () => {
  assert.equal(gainForLoudness(-18, ROOM), 4);    // quiet → +4 toward −14
  assert.equal(gainForLoudness(-10), -4);   // loud → −4
  assert.equal(gainForLoudness(-14), 0);    // on target → 0
});

test('boost capped at the default max, cut gets the wider clamp', () => {
  // −28 LUFS wants +14 → capped at the default +6.
  assert.equal(gainForLoudness(-28, ROOM), LOUDNESS_MAX_BOOST_DB);
  // −4 LUFS wants −10 → allowed (cut clamp is 12, not 6).
  assert.equal(gainForLoudness(-4), -10);
  // Absurdly loud still stops at the cut clamp.
  assert.equal(gainForLoudness(0), -LOUDNESS_CUT_CLAMP_DB);
});

test('measured peak headroom caps the boost below the operator max', () => {
  // −28 LUFS, peak −4 dBFS → headroom to the −1 ceiling is 3 dB < cap 9.
  assert.equal(gainForLoudness(-28, { peakDb: -4, maxBoostDb: 9 }), 3);
  // Peak already at/above the ceiling → no boost at all (never negative).
  assert.equal(gainForLoudness(-20, { peakDb: -0.5 }), 0);
  // Plenty of headroom → the operator max is what bites.
  assert.equal(gainForLoudness(-28, { peakDb: -20, maxBoostDb: 9 }), 9);
});

test('an unknown peak holds a boost at 0 dB', () => {
  // No peak from any source: the headroom is unknown, so no boost at all,
  // whatever maxBoostDb allows (it used to be the full cap, up to 12 dB).
  assert.equal(gainForLoudness(-28), 0);
  assert.equal(gainForLoudness(-28, { peakDb: null, maxBoostDb: 12 }), 0);
  assert.equal(gainForLoudness(-20, { peakDb: NaN }), 0);
  assert.equal(gainForLoudness(-18, { targetLufs: -16 }), 0);
  assert.equal(boostNeedsPeak(10, null), true);
  assert.equal(boostNeedsPeak(10, -12), false);
});

test('an unknown peak never stops a cut', () => {
  assert.equal(gainForLoudness(0, { peakDb: null }), -LOUDNESS_CUT_CLAMP_DB);
  assert.equal(boostNeedsPeak(-4, null), false);
  assert.equal(boostNeedsPeak(0, null), false);
});

test('peak never limits the cut direction', () => {
  // Loud track with peaks at the ceiling still gets turned down.
  assert.equal(gainForLoudness(-8, { peakDb: -0.1 }), -6);
});

test('operator target and boost-cap overrides apply', () => {
  assert.equal(gainForLoudness(-20, { ...ROOM, targetLufs: -16 }), 4);
  assert.equal(gainForLoudness(-10, { targetLufs: -16 }), -6);
  assert.equal(gainForLoudness(-28, { ...ROOM, maxBoostDb: 12 }), 12);
  // maxBoostDb 0 = cut-only levelling.
  assert.equal(gainForLoudness(-28, { ...ROOM, maxBoostDb: 0 }), 0);
  // Junk overrides fall back to the defaults.
  assert.equal(gainForLoudness(-28, { ...ROOM, targetLufs: NaN, maxBoostDb: -3 }), LOUDNESS_MAX_BOOST_DB);
});

test('rounded to 0.1 dB', () => {
  assert.equal(gainForLoudness(-15.55, ROOM), 1.6);
  assert.equal(gainForLoudness(-13.333), -0.7);
});

test('trackGain inverts around the −18 LUFS reference', () => {
  assert.equal(REPLAYGAIN_REFERENCE_LUFS, -18);
  // The issue-#998 track: RG trackGain −9.8 dB → the file really sits at −8.2 LUFS.
  assert.deepEqual(loudnessFromReplayGain({ trackGain: -9.8 }), { lufs: -8.2, peakDb: null });
  // A quiet master: +4 of gain needed → −22 LUFS.
  assert.deepEqual(loudnessFromReplayGain({ trackGain: 4 }), { lufs: -22, peakDb: null });
  // Exactly at reference.
  assert.deepEqual(loudnessFromReplayGain({ trackGain: 0 }), { lufs: -18, peakDb: null });
});

test('linear trackPeak converts to dBFS', () => {
  assert.deepEqual(loudnessFromReplayGain({ trackGain: -9.8, trackPeak: 1.0 }), { lufs: -8.2, peakDb: 0 });
  assert.equal(loudnessFromReplayGain({ trackGain: 0, trackPeak: 0.5 })!.peakDb, -6.02);
  // Junk peak (0, negative, non-number) → null peak, gain still usable.
  assert.equal(loudnessFromReplayGain({ trackGain: 0, trackPeak: 0 })!.peakDb, null);
  assert.equal(loudnessFromReplayGain({ trackGain: 0, trackPeak: 'x' })!.peakDb, null);
});

test('untagged / malformed shapes → null (fall through to measured)', () => {
  assert.equal(loudnessFromReplayGain(null), null);
  assert.equal(loudnessFromReplayGain(undefined), null);
  assert.equal(loudnessFromReplayGain({}), null); // Navidrome's empty block for untagged files
  assert.equal(loudnessFromReplayGain({ trackGain: NaN }), null);
  assert.equal(loudnessFromReplayGain({ trackGain: '−9.8' }), null);
  assert.equal(loudnessFromReplayGain('replaygain'), null);
});

test('feeds gainForLoudness like a measurement (end-to-end for #998)', () => {
  // Target −18: the −8.2 LUFS track gets the full −9.8 cut (within the 12 dB clamp)
  // instead of the −4.3 the mis-measured −13.7 produced.
  const rg = loudnessFromReplayGain({ trackGain: -9.8 })!;
  assert.equal(gainForLoudness(rg.lufs, { targetLufs: -18 }), -9.8);
});

// The snap runs INSIDE the range. It used to run first and the clamp after it,
// so whenever the clamp moved the length it came off the bar: under the default
// 10 s station crossfade every washout and loop canvas was exactly 10.0 s, and
// every locked pair's blend exactly 6.0 s, whatever the tempo.
const onGrid = (secs: number, unitSec: number) => {
  const n = secs / unitSec;
  return Math.abs(n - Math.round(n)) * unitSec <= 0.051; // the 0.1 s quantise
};
// Half a bar of the octave-safe pulse: tempos of 110 and up fold to half-time.
const halfBar = (bpm: number) => (bpm >= 110 ? 240 / (bpm / 2) : 240 / bpm) / 2;

test('a washout canvas under the default 10 s ceiling stays on the half-bar grid', () => {
  for (const bpm of [84, 90, 100, 110, 120, 124, 128, 140, 174]) {
    const secs = washoutCrossSecondsFor({ bpm, key: null }, 10);
    assert.ok(secs >= 8 && secs <= 10, `${bpm} BPM: ${secs}s is inside [8, 10]`);
    assert.ok(onGrid(secs, halfBar(bpm)), `${bpm} BPM: ${secs}s is a whole number of half bars (${halfBar(bpm).toFixed(3)}s)`);
  }
  assert.equal(washoutCrossSecondsFor({ bpm: 128, key: null }, 10), 9.4, '128 BPM: 5 bars, not 5.3');
});

test('a loop canvas under the ceiling holds whole loops', () => {
  for (const bpm of [84, 90, 100, 110, 120, 124, 128, 140, 174]) {
    const bar = loopBarFor(bpm);
    const secs = loopCrossSecondsFor({ bpm, key: null }, 10);
    assert.ok(secs >= 8 && secs <= 10, `${bpm} BPM: ${secs}s is inside [8, 10]`);
    assert.ok(onGrid(secs, bar), `${bpm} BPM: ${secs}s is whole loops of ${bar}s`);
    assert.ok(Math.round(secs / bar) >= 3, `${bpm} BPM: at least three loops`);
  }
  // No whole count fits [8, 10] at a 3.4 s bar (2 loops 6.8, 3 loops 10.2):
  // the clamp stands, as before.
  assert.equal(loopCrossSecondsFor({ bpm: 70.6, key: null }, 10), 10);
  // In range already: untouched (120 BPM, 2 s bar, 6 loops).
  assert.equal(loopCrossSecondsFor({ bpm: 120, key: null }), 12);
});

test('a locked pair blends over whole bars at the floor, not a flat 6.0 s', () => {
  for (const bpm of [90, 100, 110, 120, 124, 128, 140, 174]) {
    const t = { bpm, key: '8A' };
    const secs = crossSecondsFor(t, t, { maxSec: 10 });
    assert.ok(secs != null && secs >= 6 && secs <= 10, `${bpm} BPM: ${secs}s is inside [6, 10]`);
    assert.ok(onGrid(secs!, halfBar(bpm)), `${bpm} BPM: ${secs}s is a whole number of half bars`);
    // The shortest such length: a locked pair still takes the tightest blend.
    assert.ok(secs! - halfBar(bpm) < 6, `${bpm} BPM: ${secs}s is the first one at or past the floor`);
  }
});

test('a bar that misses a bound by less than the quantise is taken at the bound', () => {
  // Judged to the nanosecond, three half bars at 120.1 BPM (5.99 s) were under
  // the 6 s floor and five at 119.9 (10.01 s) over a 10 s ceiling, so a hair
  // of tempo moved a locked blend from 6.0 to 8.0 s and a washout from 10.0 to
  // 8.0 s, at the commonest tempo there is.
  for (const bpm of [119, 119.5, 119.9, 120, 120.1, 120.5, 121]) {
    const t = { bpm, key: '8A' };
    const pair = crossSecondsFor(t, t, { maxSec: 10 })!;
    assert.ok(pair >= 6 && pair <= 6.1, `${bpm} BPM: a locked pair blends over the bar at the floor, got ${pair}s`);
    const wash = washoutCrossSecondsFor({ bpm, key: null }, 10);
    assert.ok(wash >= 9.9 && wash <= 10, `${bpm} BPM: washout ${wash}s stays at the ceiling's bar`);
    const loop = loopCrossSecondsFor({ bpm, key: null }, 10);
    assert.ok(loop >= 9.9 && loop <= 10, `${bpm} BPM: loop ${loop}s keeps five loops`);
  }
  // Never past a bound: the multiple is clamped onto it.
  for (let bpm = 60; bpm <= 200; bpm += 0.7) {
    const t = { bpm, key: '8A' };
    const pair = crossSecondsFor(t, t, { maxSec: 10 })!;
    assert.ok(pair >= 6 && pair <= 10, `${bpm} BPM: pair ${pair}s`);
    const wash = washoutCrossSecondsFor({ bpm, key: null }, 10);
    assert.ok(wash >= 8 && wash <= 10, `${bpm} BPM: washout ${wash}s`);
    const loop = loopCrossSecondsFor({ bpm, key: null }, 10);
    assert.ok(loop >= 8 && loop <= 10, `${bpm} BPM: loop ${loop}s`);
  }
  // Past the tolerance the next bar is still the answer (124 BPM: 5.81 s).
  assert.equal(crossSecondsFor({ bpm: 124, key: '8A' }, { bpm: 124, key: '8A' }, { maxSec: 10 }), 7.7);
});

test('a whole-bar snap already in range is kept, and the intro cap is part of the range', () => {
  const a = { bpm: 120, key: '8A' };
  const b = { bpm: 126, key: '9A' };
  // 6.6 s → 2 bars of the folded 4 s pulse = 8 s, in range: as it always was.
  assert.equal(crossSecondsFor(a, b, { maxSec: 10 }), 8);
  // A 7 s intro caps the range at 7: the 8 s snap no longer fits, and the
  // half bar at 6 s does (the cap used to leave 7.0, on no beat).
  assert.equal(crossSecondsFor(a, b, { maxSec: 10, nextIntroMs: 7000 }), 6);
  // An un-measured tempo has no bar: the tier's own length, clamped, as before.
  const keyOnly = { bpm: null, key: '8A' };
  assert.equal(crossSecondsFor(keyOnly, keyOnly, { maxSec: 10 }), 8);
  assert.equal(crossSecondsFor(keyOnly, keyOnly, { maxSec: 10, nextIntroMs: 7000 }), 7);
  // A ceiling under the floor still wins outright.
  assert.equal(crossSecondsFor(a, a, { maxSec: 4 }), 4);
});
