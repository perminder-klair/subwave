// Unfocus mode's numbers: what the canvas feeds the shader.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backingSize, ease, levelsFromBins, parseRgb, syntheticLevels } from './unfocus';

test('a cover colour parses to 0..1 channels', () => {
  assert.deepEqual(parseRgb('rgb(255, 0, 51)'), [1, 0, 0.2]);
  assert.deepEqual(parseRgb('rgba(0 255 0 / 0.5)'), [0, 1, 0]);
});

test('anything else is no colour, so the theme stands in', () => {
  assert.equal(parseRgb(null), null);
  assert.equal(parseRgb(''), null);
  assert.equal(parseRgb('var(--accent)'), null);
  assert.equal(parseRgb('#ff0033'), null);
});

test('an out-of-range channel is clamped', () => {
  assert.deepEqual(parseRgb('rgb(300, 0, 0)'), [1, 0, 0]);
});

test('easing closes on its target and never passes it', () => {
  const step = ease(0, 1, 5, 0.016);
  assert.ok(step > 0 && step < 1);
  assert.equal(ease(0, 1, 5, 0), 0);
  assert.ok(Math.abs(ease(0, 1, 5, 10) - 1) < 1e-9);
});

test('silence reads as nothing, a full spectrum as full', () => {
  assert.deepEqual(levelsFromBins(new Uint8Array(1024)), { bass: 0, level: 0 });
  assert.deepEqual(levelsFromBins(new Uint8Array(1024).fill(255)), { bass: 1, level: 1 });
  assert.deepEqual(levelsFromBins(new Uint8Array(0)), { bass: 0, level: 0 });
});

test('a kick alone moves the bass, not much else', () => {
  const bins = new Uint8Array(1024);
  bins.fill(255, 0, 32);
  const { bass, level } = levelsFromBins(bins);
  assert.equal(bass, 1);
  assert.ok(level < 0.2);
});

test('the stand-in pulse peaks on the beat and stays in range', () => {
  // 120 bpm: a beat every half second.
  const on = syntheticLevels(0.5, 120);
  const off = syntheticLevels(0.25, 120);
  assert.ok(on.bass > off.bass);
  for (let t = 0; t < 4; t += 0.05) {
    const l = syntheticLevels(t, 120);
    assert.ok(l.bass >= 0 && l.bass <= 1 && l.level >= 0 && l.level <= 1);
  }
});

test('an untrusted tempo falls back rather than strobing', () => {
  assert.deepEqual(syntheticLevels(1.3, 0), syntheticLevels(1.3, null));
  assert.deepEqual(syntheticLevels(1.3, 900), syntheticLevels(1.3, undefined));
});

test('the canvas is drawn small and keeps the box shape', () => {
  assert.deepEqual(backingSize(1920, 1080), [560, 315]);
  assert.deepEqual(backingSize(390, 844), [259, 560]);
  // Never upscaled, and nothing to draw before layout.
  assert.deepEqual(backingSize(300, 200), [300, 200]);
  assert.deepEqual(backingSize(0, 0), [0, 0]);
});
