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
//   washout 10.1% ->  6.8%   (4 -> 2)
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

  test(`${name}: the washout's tap is built on tracks`, () => {
    const wash = gesture(body, `wash_src = ${src}`);
    assert.ok(wash.includes(`wash_in = source.tracks(${src})`), 'takes the outgoing tracks once');
    assert.match(wash, /washed = source\(\{audio = track\.audio\.comb\(delay=[^,]+, feedback=wash_fb, wash_in\.audio\)\}\)/,
      'the tap on the track, one metadata-free source for filter.rc');
    assert.ok(wash.includes('source(wash_in.{audio = track.audio.amplify(override=null, wash_gain, source.tracks(washed).audio)})'),
      'the makeup on the track, one muxer for the metadata');
    assert.doesNotMatch(wash, SOURCE_LEVEL, 'no source-level amplify/comb left in the washout');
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
  assert.ok(def.includes('special = fade.scale(c(special_volume), special)'), 'the special gain is the stdlib fade.scale');
  assert.ok(def.includes('transitions=[to_special, to_blank],'), 'the ramps run as the fallback transitions');
  assert.ok(def.includes('[special, blank()]'), 'the blank() fallthrough keeps the special leg ready');
  assert.ok(!def.includes('on_select'), 'not the 2.5 stdlib on_select form');
  assert.equal((radio.match(/= smooth_add_track\(/g) ?? []).length, 3, 'three duck layers');
  assert.ok(!/(^|[^.\w])smooth_add\(/m.test(radio), 'no source-level stdlib smooth_add left on the bus');
  assert.ok(radio.includes('radio = source(bus_tracks.{audio = radio})'), 'one muxer puts back the bus metadata');
});
