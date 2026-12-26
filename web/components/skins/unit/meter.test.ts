import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bandLevel, bandRanges, columnBox, follow, gridFor, levelColumn, settled, syntheticLevel, syntheticWave, triggerAt,
  waveColumn, waveSampler, type Follower,
} from './meter';

test('the columns span the canvas exactly, at any width and density', () => {
  for (const picture of ['levels', 'wave'] as const) {
    for (const [w, h, dpr] of [[696, 480, 1], [318, 74, 1], [954, 222, 3], [1393, 961, 2]] as const) {
      const grid = gridFor(picture, w, h, dpr);
      assert.equal(columnBox(grid, w, 0).x, 0);
      const last = columnBox(grid, w, grid.cols - 1);
      assert.equal(last.x + last.width, w, `${picture} ${w}`);
      assert.ok(grid.rows * grid.pitchY <= h);
    }
  }
});

test('every band has a bin of its own to read, low to high', () => {
  const ranges = bandRanges(32, 2048, 48_000);
  assert.equal(ranges.length, 32);
  let from = 0;
  for (const [b0, b1] of ranges) {
    assert.ok(b1 > b0);
    assert.ok(b0 >= from);
    from = b0;
  }
  assert.ok((ranges.at(-1)?.[1] ?? 0) <= 2048);
});

test('silence reads zero and full scale reads full', () => {
  assert.equal(bandLevel(new Uint8Array(64), [0, 8], 0), 0);
  assert.equal(bandLevel(new Uint8Array(64).fill(255), [0, 8], 1), 1);
});

test('a peak dot hangs, falls, and lands on its column', () => {
  let f: Follower = { level: 0, peak: 0, since: 0 };
  for (let i = 0; i < 20; i++) f = follow(f, 1, 1 / 30);
  assert.ok(f.peak > 0.95);
  const top = f.peak;
  for (let i = 0; i < 15; i++) f = follow(f, 0, 1 / 30);
  assert.equal(f.peak, top, 'still hanging half a second on');
  assert.ok(f.level < 0.2);
  assert.ok(levelColumn(f, 30).peak > levelColumn(f, 30).hi);
  for (let i = 0; i < 90; i++) f = follow(f, 0, 1 / 30);
  assert.ok(settled(f));
});

test('a column at rest keeps its bottom cell and shows no peak', () => {
  assert.deepEqual(levelColumn({ level: 0, peak: 0, since: 9 }, 30), { lo: 0, hi: 1, peak: -1 });
});

test('the stand-ins stay on the screen', () => {
  for (let s = 0; s < 20; s += 0.13) {
    for (let i = 0; i < 24; i++) {
      const v = syntheticLevel(s, 120, i, 24);
      assert.ok(v >= 0 && v <= 1);
    }
    const c = waveColumn(syntheticWave(s, 120), 5, 60, 20);
    assert.ok(c.lo >= 0 && c.hi <= 20 && c.hi > c.lo);
  }
});

test('the wave starts on a rise, and silence is a flat line through the middle', () => {
  const sine = Uint8Array.from({ length: 4096 }, (_, i) => 128 + Math.round(100 * Math.sin((i - 300) / 40)));
  const at = triggerAt(sine);
  assert.ok((sine[at - 1] ?? 0) < 128 && (sine[at] ?? 0) >= 128);
  const flat = waveSampler(new Uint8Array(4096).fill(128));
  assert.deepEqual(waveColumn(flat, 0, 60, 20), { lo: 10, hi: 11, peak: -1 });
});
