// The transition gestures and the ducks are built on TRACKS — a source-shape
// pin, not an audio test, because what regresses here never shows in the
// rendered output.
//
// Every source asks its own `remaining` once per frame, and that call walks its
// whole subgraph, uncached. A source-level `amplify`/`comb` (and the stdlib's
// `fade.scale`, `smooth_add`'s gain) is a muxer over the effect AND its input,
// so each one walks its input twice and doubles the cost of everything below
// it (savonet/liquidsoap#5733). Measured on the live 2.4.6 mixer (mp3 only,
// --cpus 2, every seam forced to the gesture), before -> after, the ducks on
// tracks too:
//   steady   5.7% ->  4.2% of a core (no seam in the window)
//   plain    7.7% ->  6.3%
//   loop    12.9% ->  6.3%   (32 walks of the outgoing track -> 2)
//   sweep   12.7% ->  7.9%   (8 walks of the faded track -> 3)
//   washout 10.1% ->  6.8%   (4 -> 2; the one-tap washout of the time)
//   dissolve 23.9% -> 8.1%
// The three source-level duck layers multiplied every one of those walks by 8
// (the limiter's muxer makes it 16; with the ducks on tracks, 4).
// Each rewrite renders bit-identical.
//
// So the shape is the fix, and a "clearer" rewrite back to source-level
// operators would silently restore the cost. The gestures are checked in both
// copies: `scripts/fx-render-test.sh` mirrors them so they can be rendered
// offline, and a mirror that has drifted from the mixer proves nothing.
// The dissolve has its own pin (dissolve-wash-shape.test.ts).

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');

// Code only: both files quote the old shapes in comments.
function code(path: string): string {
  return readFileSync(path, 'utf8').split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n');
}

// The body of one gesture: from its anchor line to the branch's `else`.
function gesture(body: string, anchor: string): string {
  const lines = body.split('\n');
  const from = lines.findIndex(l => l.trim() === anchor);
  assert.ok(from >= 0, `the gesture starts at ${anchor}`);
  const to = lines.findIndex((l, i) => i > from && /^ {4}else\b/.test(l));
  assert.ok(to > from, `${anchor} ends at its branch's else`);
  return lines.slice(from, to).join('\n');
}

// A source-level amplify/comb call (not `track.audio.…`).
const SOURCE_LEVEL = /(^|[^.\w])(amplify|comb)\(/m;

const SOURCES = [
  { name: 'liquidsoap/radio.liq', path: join(repo, 'liquidsoap', 'radio.liq'), src: 'a_source' },
  { name: 'scripts/fx-render-test.sh', path: join(repo, 'scripts', 'fx-render-test.sh'), src: 'a_src' },
];

for (const { name, path, src } of SOURCES) {
  const body = code(path);

  test(`${name}: the loop's gate and cascade are track operators`, () => {
    const loop = gesture(body, `loop_src = ${src}`);
    assert.ok(loop.includes(`loop_in = source.tracks(${src})`), 'takes the outgoing tracks once');
    assert.ok(loop.includes('gated  = track.audio.amplify(override=null, loop_dry, loop_in.audio)'), 'gates on the track');
    assert.equal((loop.match(/track\.audio\.comb\(delay=/g) ?? []).length, 4, 'four track-level combs in the cascade');
    assert.ok(loop.includes('looped = source({audio = looped})'), 'one metadata-free source for filter.rc');
    assert.ok(loop.includes('source(loop_in.{audio = track.audio.amplify(override=null, loop_gain, source.tracks(looped).audio)})'),
      'the ride on the track, one muxer for the metadata');
    assert.doesNotMatch(loop, SOURCE_LEVEL, 'no source-level amplify/comb left in the loop');
  });

  test(`${name}: the outgoing sweep's mix is built on tracks`, () => {
    const sweep = gesture(body, `sweep_src = ${src}`);
    assert.ok(sweep.includes(`sweep_in = source.tracks(${src})`), 'takes the outgoing tracks once');
    assert.ok(sweep.includes('sweep_mix = track.audio.add(normalize=false,'), 'sums on tracks');
    assert.ok(sweep.includes('source(sweep_in.{audio = track.audio.amplify(override=null, sweep_gain, sweep_mix)})'),
      'the makeup on the track, one muxer for the metadata');
    assert.doesNotMatch(sweep, SOURCE_LEVEL, 'no source-level amplify left in the outgoing sweep');
  });

  test(`${name}: the washout's echo tail is built on tracks`, () => {
    const wash = gesture(body, `wash_src = ${src}`);
    assert.ok(wash.includes(`wash_in = source.tracks(${src})`), 'takes the outgoing tracks once');
    // The throw: the UN-FADED track into the cascade, never the exp-faded one,
    // whose copies were gone with the dry.
    assert.ok(wash.includes('sent = track.audio.amplify(override=null, wash_send, source.tracks(a.source).audio)'),
      'the send reads the raw outgoing track, on the track');
    // Four doubling stages, the level doubling in dB with the delay: fifteen
    // repeats, one per tap, each one step under the last.
    assert.ok(wash.includes('tail = track.audio.comb(delay=wd, feedback=wash_fb(1.), sent)'), 'stage 1');
    assert.ok(wash.includes('tail = track.audio.comb(delay=2.0 * wd, feedback=wash_fb(2.), tail)'), 'stage 2');
    assert.ok(wash.includes('tail = track.audio.comb(delay=4.0 * wd, feedback=wash_fb(4.), tail)'), 'stage 3');
    assert.ok(wash.includes('tail = track.audio.comb(delay=8.0 * wd, feedback=wash_fb(8.), tail)'), 'stage 4');
    assert.equal((wash.match(/track\.audio\.comb\(delay=/g) ?? []).length, 4, 'and no fifth');
    // ONE subtraction of the send: only the repeats reach the mix.
    assert.ok(wash.includes('tail = track.audio.add(normalize=false, [tail, track.audio.amplify(override=null, -1., sent)])'),
      'the pass-through is subtracted once');
    assert.ok(wash.includes('washed = source({audio = tail})'), 'one metadata-free source for filter.rc');
    assert.ok(wash.includes('source(wash_in.{audio = track.audio.add(normalize=false, [wash_in.audio, source.tracks(washed).audio])})'),
      'dry plus tail on the track, one muxer for the metadata');
    assert.doesNotMatch(wash, SOURCE_LEVEL, 'no source-level amplify/comb left in the washout');
  });

  test(`${name}: the washout's tail is sized and released as the mixer's`, () => {
    const wash = gesture(body, `wash_src = ${src}`);
    for (const line of [
      't_ring = if 15. * wd < 0.5 * d then 15. * wd else 0.5 * d end',
      'tap_db = 0. - 24. * wd / t_ring',
      'tap_db = if tap_db < -6. then -6. else tap_db end',
      'taps_pow = tap_pow * (1. - pow(tap_pow, 15.)) / (1. - tap_pow)',
      'send_peak = pow(10., -4. / 20.) / sqrt(taps_pow)',
      't_swell = 0.07 * d',
      't_close = 0.35 * d',
      'fb_on = stage * tap_db',
      't_hold = 0.85 * d',
      't_rel  = 0.97 * d',
    ]) assert.ok(wash.includes(line), `the washout holds: ${line}`);
  });

  test(`${name}: the blend's subtraction and the chop's gate are track operators`, () => {
    const blend = gesture(body, `ha_src = ${src}`);
    assert.ok(blend.includes(`blend_low = filter.rc(frequency=blend_hp, mode="low", wetness=1., ${src})`), 'the lowpass reads the source');
    assert.ok(blend.includes(`blend_in = source.tracks(${src})`), 'takes the outgoing tracks once');
    assert.ok(blend.includes('[blend_in.audio, track.audio.amplify(override=null, -1., source.tracks(blend_low).audio)])})'),
      'the subtraction on the track, one muxer for the metadata');
    assert.doesNotMatch(blend, SOURCE_LEVEL, 'no source-level amplify left in the blend');
    assert.doesNotMatch(blend, /(^|[^.\w])add\(/m, 'no source-level add left in the blend');

    const chop = gesture(body, `chop_src = ${src}`);
    assert.ok(chop.includes(`chop_in = source.tracks(${src})`), 'takes the outgoing tracks once');
    assert.ok(chop.includes('source(chop_in.{audio = track.audio.amplify(override=null, chop_gain, chop_in.audio)})'),
      'the gate on the track, one muxer for the metadata');
    assert.doesNotMatch(chop, SOURCE_LEVEL, 'no source-level amplify left in the chop');
  });

  test(`${name}: the incoming sweep's bass swap is built on tracks`, () => {
    const lines = body.split('\n');
    const from = lines.findIndex(l => l.trim().startsWith('def bass_amt() ='));
    assert.ok(from >= 0, 'the bass swap is there');
    const to = lines.findIndex((l, i) => i > from && /^ {4}else\b/.test(l));
    const swap = lines.slice(from, to).join('\n');
    assert.match(swap, /bs_in = source\.tracks\(bsf?\)/, 'takes the incoming tracks once');
    assert.match(swap, /\[bs_in\.audio, track\.audio\.amplify\(override=null, bass_amt, source\.tracks\(bsf?_low\)\.audio\)\]\)\}\)/,
      'the subtraction on the track, one muxer for the metadata');
    assert.doesNotMatch(swap, SOURCE_LEVEL, 'no source-level amplify left in the incoming sweep');
    assert.doesNotMatch(swap, /(^|[^.\w])add\(/m, 'no source-level add left in the incoming sweep');
  });

  test(`${name}: the blend and the loop ride the plain seam's equal-power curve`, () => {
    assert.ok(body.includes('equal_power_fade(span=d, rising=false, a.source)'), 'the blend\'s outgoing side');
    assert.ok(body.includes('equal_power_fade(span=b_fade, rising=true, b.source)'), 'the incoming side');
    assert.match(body, /if e >= d then 0\.0 (?:elsif eq_loop then|else) cos\(half_pi \* e \/ d\)/, 'the loop\'s ride-out is the cos half');
  });
}

test('liquidsoap/radio.liq: the three ducks run on the bus track, under one muxer', () => {
  const radio = code(join(repo, 'liquidsoap', 'radio.liq'));
  const def = radio.slice(radio.indexOf('def smooth_add_track('), radio.indexOf('bus_tracks = source.tracks(music_bus)'));
  assert.ok(def.includes('normal = track.audio.amplify(override=null, c(normal_volume), normal)'), 'the duck gain is on the track');
  assert.ok(def.includes('track.audio.add(normalize=false, [normal, source.tracks(special).audio])'), 'and so is the sum');
  // The special side stays the stdlib's: a source-level gain under a fallback
  // that falls through to blank(), whose transitions run the ramps. This is
  // the Liquidsoap 2.4.6 stdlib form (the image the broadcast Dockerfile
  // pins). The 2.5 stdlib's `on_select`/`to_special({starting})` form passes
  // 2.4.6's --check but is not what 2.4.6 runs, so it must not creep in
  // until the image moves to 2.5.
  // `special_gain` (Stop speech) is multiplied into that one gain: a source-level
  // amplify of its own around each speech layer would double the walk below it.
  assert.ok(def.includes('special_level = c(special_volume)\n  special = fade.scale(fun () -> special_level() * special_gain(), special)'), 'the special gain is the stdlib fade.scale');
  assert.ok(def.includes('transitions=[to_special, to_blank],'), 'the ramps run as the fallback transitions');
  assert.ok(def.includes('[special, blank()]'), 'the blank() fallthrough keeps the special leg ready');
  assert.ok(!def.includes('on_select'), 'not the 2.5 stdlib on_select form');
  assert.equal((radio.match(/= smooth_add_track\(/g) ?? []).length, 3, 'three duck layers');
  assert.ok(!/(^|[^.\w])smooth_add\(/m.test(radio), 'no source-level stdlib smooth_add left on the bus');
  assert.ok(radio.includes('radio = source(bus_tracks.{audio = radio})'), 'one muxer puts back the bus metadata');
});

test('liquidsoap/radio.liq: the gesture curve follows the equal-power switch and never a delayed clip seam', () => {
  const radio = code(join(repo, 'liquidsoap', 'radio.liq'));
  assert.ok(radio.includes('  eq_gesture = equal_power_crossfade() and b_delay == 0. and a.metadata["subwave_kind"] == "" and b.metadata["subwave_kind"] == ""\n'),
    'one switch, only where both fades span d, and never a bed or pause seam (the plain seam\'s own exclusion)');
  assert.ok(radio.includes('  eq_blend = eq_gesture and blending and not washing and not sweeping and not chopping and not dissolving'),
    'a blend stacked with another gesture keeps that gesture\'s fader');
  assert.ok(radio.includes('  eq_loop = eq_gesture and looping'));
  assert.match(radio, /elsif equal_power_seam or eq_blend then\s+equal_power_fade\(span=d, rising=false, a\.source\)/, 'outgoing blend');
  assert.ok(radio.includes('if e >= d then 0.0 elsif eq_loop then cos(half_pi * e / d) else 1.0 - e / d end'),
    'the loop falls back to the linear ride with the switch off');
  // Decided after the delay and the arming lines it reads.
  assert.ok(radio.indexOf('  eq_gesture =') > radio.indexOf('  b_delay ='));
  assert.ok(radio.indexOf('  eq_blend =') > radio.indexOf('  blending = b.metadata["liq_blend"]'));
});

test('liquidsoap/radio.liq: the DESK BASS POT is built on tracks', () => {
  const radio = code(join(repo, 'liquidsoap', 'radio.liq'));
  const pot = radio.slice(radio.indexOf('def bass_pot_stage_t('), radio.indexOf('def dj_transition('));
  assert.ok(pot.includes('def bass_pot(~level, s) ='), 'the four defs sit together, before dj_transition');
  assert.ok(pot.includes('source.tracks(filter.iir.butterworth.low(frequency=bass_pot_corner_hz, order=1, source({audio = x}))).audio'),
    'one metadata-free source per low-pass');
  for (const def of ['bass_pot_min', 'bass_pot_lows', 'bass_pot']) {
    const at = pot.indexOf(`def ${def}(`);
    const body = pot.slice(at, pot.indexOf('\nend', at));
    assert.ok(body.includes('t = source.tracks(s)'), `${def} takes the tracks once`);
    assert.ok(body.includes('source(t.{audio = '), `${def}: one muxer for the metadata`);
  }
  assert.doesNotMatch(pot, SOURCE_LEVEL, 'no source-level amplify left in the pot');
  assert.doesNotMatch(pot, /(^|[^.\w])add\(/m, 'no source-level add left in the pot');
});
