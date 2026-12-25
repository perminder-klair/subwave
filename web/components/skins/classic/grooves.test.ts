// Focus mode's page of grooves: the ink its rings take, and that the page lies in the record's own plane.
//
// Run: npm test -- grooves

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lightness, type Rgb } from '@/lib/theme-rgb';
import { FLAT, FRAGMENT, UNIFORM_NAMES, grooveSize, onRecord, onScreen, ringInk, type Triple } from './grooves';

test('the page lies in the record\'s plane: a point goes to the screen and back, flat or tipped', () => {
  // The dial's own matrix: rotateX(a) rotateY(b), its columns.
  const tip = (a: number, b: number): { x: Triple; y: Triple } => ({
    x: [Math.cos(b), Math.sin(a) * Math.sin(b), -Math.cos(a) * Math.sin(b)],
    y: [0, Math.cos(a), Math.sin(a)],
  });
  for (const m of [FLAT, tip(0.6, 0), tip(-0.9, 0.7), tip(1.1, -1)]) {
    for (const [x, y] of [[1, 0], [-1.5, 0.4], [0.3, 2]] as const) {
      const seen = onScreen(m, x, y);
      assert.ok(seen);
      const back = onRecord(m, seen[0], seen[1]);
      assert.ok(back);
      assert.ok(Math.hypot(back[0] - x, back[1] - y) < 1e-6);
    }
  }
  assert.deepEqual(onScreen(FLAT, 2, -1), [2, -1]);
});

test('a ring takes the cover\'s colour, clear of the page, and a grey cover borrows from the theme', () => {
  const light = { bg: [240, 235, 222] as Rgb, ink: [20, 18, 16] as Rgb, accent2: [30, 90, 160] as Rgb };
  assert.deepEqual(ringInk([20, 110, 60], light), [20, 110, 60]);
  assert.deepEqual(ringInk([120, 118, 119], light), light.accent2);
  assert.deepEqual(ringInk(null, light), light.accent2);
  const dark = { bg: [16, 14, 12] as Rgb, ink: [236, 230, 220] as Rgb, accent2: [217, 75, 42] as Rgb };
  for (const [cover, theme] of [[[255, 240, 150], light], [[40, 5, 5], dark]] as const) {
    assert.ok(Math.abs(lightness(ringInk(cover, theme)) - lightness(theme.bg)) >= 0.3);
  }
});

test('the canvas is sharp up to what a GPU can fill, and nothing for no box', () => {
  assert.equal(grooveSize(0, 100, 2, 1e6), 0);
  assert.equal(grooveSize(400, 800, 3, 3e6), 2);
  const scale = grooveSize(2560, 1440, 2, 3e6);
  assert.ok(2560 * 1440 * scale * scale <= 3e6 * 1.0001);
});

test('every uniform the canvas sets is one the shader has', () => {
  for (const name of UNIFORM_NAMES) assert.match(FRAGMENT, new RegExp(`uniform [^;]*\\b${name}\\b`));
});
