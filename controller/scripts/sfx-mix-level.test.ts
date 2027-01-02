// Pins the SFX layer's mix level in radio.liq (#1689).
//
// `smooth_add_track` holds `normal` at `p` while the special source has
// signal and plays the special at `1 - p`. The sound-effects layer ducks
// lightly (p = 0.7), so a stinger left alone airs at 0.3: 10.5 dB under its
// own file and 7.4 dB under the music it sits on. An explicit
// POST /sfx/:name/play answered {"ok":true} and was not heard, first with a
// 0.7 pre-gain and still with the 1.0 that #1689 replaced it with. The layer's
// pre-gain is `1 / (1 - sfx_duck)`, which makes the `1 - p` up, so the two
// are pinned together here. `scripts/fx-render-test.sh sfxlevel` renders the
// same lines in Docker and measures the level; this is the check that runs
// without it. The SFX level is a literal by design (see
// docs/internals/broadcast.md), not a setting, so the only place a regression
// can land is this text.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const RADIO_LIQ = join(here, '..', '..', 'liquidsoap', 'radio.liq');
const liq = readFileSync(RADIO_LIQ, 'utf8');

test('the stinger airs at its own level: the pre-gain makes up the 1 - p', () => {
  assert.ok(
    /^sfx_bed = amplify\(override=null, 1\. \/ \(1\. - sfx_duck\), sfx_queue\)$/m.test(liq),
    'radio.liq must define sfx_bed = amplify(override=null, 1. / (1. - sfx_duck), sfx_queue)',
  );
});

test('no fixed pre-gain on the sfx_queue survives', () => {
  assert.ok(
    !/amplify\(\s*(?:override=null,\s*)?[0-9.]+\s*,\s*sfx_queue\s*\)/.test(liq),
    'a fixed gain on sfx_queue leaves the stinger at 1 - p, buried under the music (#1689)',
  );
});

test('the SFX smooth_add keeps its light 0.7 duck, the one the pre-gain reads', () => {
  assert.match(liq, /^sfx_duck = 0\.7$/m);
  // Scope to the one smooth_add whose special is sfx_bed, so edits to the
  // voice/intro layers or the dissolve wash cannot trip this. The ducks are
  // `smooth_add_track`, the stdlib smooth_add with `normal` on tracks.
  const calls = [...liq.matchAll(/smooth_add(?:_track)?\(([^)]*)\)/g)].map((m) => m[1]);
  const sfx = calls.filter((args) => /special\s*=\s*sfx_bed\b/.test(args));
  assert.equal(sfx.length, 1, 'exactly one smooth_add mixes sfx_bed');
  assert.match(sfx[0], /\bp\s*=\s*\{\s*sfx_duck\s*\}/);
  assert.match(sfx[0], /\bnormal\s*=\s*radio\b/);
});
