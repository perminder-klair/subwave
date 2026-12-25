import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PublicLyricsPayload } from '@/lib/schemas.generated';
import {
  DISC, LINE_SPAN, REST_RADIUS, SHAPE_POINTS, armAt, changeAt, cutShape, discFor, fullSharpness, grooveInks, linesNear, needleRadius, pose, seat, sharpen, turnSeen, wallLines,
} from './groove';

const VIEW = { width: 1440, height: 900, centre: [420, 460] as const, radius: 460 };

describe('the record', () => {
  it('runs the needle from the outermost groove to the innermost over the song', () => {
    for (const length of [20, 214, 3600]) {
      const disc = discFor(length);
      assert.ok(Math.abs(needleRadius(disc, 0) / disc.unit - DISC.out) < 1e-9);
      assert.ok(Math.abs(needleRadius(disc, length) / disc.unit - DISC.in) < 1e-9);
      assert.equal(needleRadius(disc, length + 60), needleRadius(disc, length));
    }
  });

  it('gives a song of no known length a record all the same', () => {
    for (const bad of [null, undefined, 0, -4, NaN, Infinity]) assert.deepEqual(discFor(bad), discFor(300));
  });
});

describe('cutShape', () => {
  const answer = (peaks: number[] | null, more = {}) => ({ peaks, durationMs: 100_000, cueInMs: null, cueOutMs: null, ...more });

  it('invents nothing for a song that was not measured', () => {
    assert.equal(cutShape(null), null);
    assert.equal(cutShape(answer(null)), null);
    assert.equal(cutShape(answer([0.4, 0.5], { durationMs: undefined })), null);
  });

  it('keeps the loud half louder than the quiet one', () => {
    const shape = cutShape(answer([...Array(50).fill(0.3), ...Array(50).fill(0.9)]));
    assert.ok(shape && shape.length === SHAPE_POINTS);
    assert.ok((shape[200] ?? 0) + 120 < (shape[800] ?? 0));
  });

  it('draws no dynamics in a song that has none', () => {
    const shape = cutShape(answer(Array.from({ length: 100 }, (_, i) => 0.9 + (i % 2) * 0.01)));
    assert.ok(shape);
    assert.ok(Math.max(...shape) - Math.min(...shape) < 20);
  });

  it('cuts only the part of the file that airs', () => {
    // Silence for the first and last fifth, both trimmed on air.
    const peaks = [...Array(20).fill(0), ...Array(60).fill(0.8), ...Array(20).fill(0)];
    const shape = cutShape(answer(peaks, { cueInMs: 20_000, cueOutMs: 80_000 }));
    assert.ok(shape);
    assert.ok(Math.min(...shape.slice(20, -20)) > 100);
  });
});

describe('the arm', () => {
  it('stays the same length from the needle to its pivot, wherever it is', () => {
    const at = (r: number) => {
      const a = armAt(r);
      const c = Math.cos(a.angle), s = Math.sin(a.angle);
      return [r * c + (a.dir[0] * c - a.dir[1] * s) * a.length, r * s + (a.dir[0] * s + a.dir[1] * c) * a.length] as const;
    };
    const pivot = at(DISC.out);
    for (const r of [DISC.in, 0.6, 0.8, REST_RADIUS]) {
      const p = at(r);
      assert.ok(Math.hypot(p[0] - pivot[0], p[1] - pivot[1]) < 1e-6);
      assert.ok(Math.abs(armAt(r).length - armAt(DISC.out).length) < 1e-6);
    }
  });
});

describe('the dive', () => {
  it('only ever gets closer, and never goes under the record', () => {
    const disc = discFor(214);
    const r = needleRadius(disc, 90);
    const { angle } = armAt(r / disc.unit);
    let last = Infinity;
    for (let k = 0; k <= 1.0001; k += 0.02) {
      const { eye, ahead, right, up } = pose(VIEW, disc, r, angle, k, [0, 0], 0);
      const far = Math.hypot(...eye);
      assert.ok(far < last + 0.2, `k ${k.toFixed(2)}`);
      assert.ok(eye[2] > 0.4, `k ${k.toFixed(2)}`);
      last = far;
      for (const v of [ahead, right, up]) assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-6);
    }
  });

  it('puts the record where the page left room for it', () => {
    const disc = discFor(214);
    const p = pose(VIEW, disc, needleRadius(disc, 0), 0, 0, [0, 0], 0);
    assert.ok(Math.abs(p.shift[0] - (420 / 720 - 1)) < 1e-9);
    assert.ok(Math.abs(p.shift[1] - (1 - 460 / 450)) < 1e-9);
  });

  it('slows the record as the camera shrinks', () => {
    const disc = discFor(214);
    const r = needleRadius(disc, 90);
    assert.ok(Math.abs(turnSeen(disc, r, 0) - disc.turn) < 1e-9);
    assert.ok(turnSeen(disc, r, 1) > turnSeen(disc, r, 0.5));
  });

  it('keeps the record inside a phone-shaped box', () => {
    const s = seat({ left: 0, top: 60, width: 390, height: 360 }, false);
    assert.ok(s.radius <= 390 * 0.5);
  });
});

describe('changeAt', () => {
  it('swaps the records only with the old one gone and the arm out of the way', () => {
    const before = changeAt(1.599, 0);
    const after = changeAt(1.6, 0);
    assert.equal(before.swapped, false);
    assert.ok(before.slide < -3.5);
    assert.equal(after.swapped, true);
    assert.ok(after.slide < -3.5);
    assert.ok(before.swing > 0.99 && after.swing > 0.99);
  });

  it('ends with the arm down on a record that is home', () => {
    assert.deepEqual(changeAt(3.6, 0), { slide: 0, drop: 0, lift: 0, swing: 0, swapped: true, done: true });
  });

  it('starts from a record at rest, and waits for the camera', () => {
    assert.deepEqual(changeAt(0, 2), { slide: 0, drop: 0, lift: 0, swing: 0, swapped: false, done: false });
    assert.equal(changeAt(3, 2).swapped, false);
  });
});

describe('wallLines', () => {
  const sheet = (lines: Array<[number | null, string]>, synced = true): PublicLyricsPayload => ({
    songId: 'a', synced, offsetMs: 0, lines: lines.map(([startMs, text]) => ({ startMs, text })), source: null,
  });

  it('writes nothing for lyrics that are not timed', () => {
    assert.deepEqual(wallLines(sheet([[null, 'la']], false), 0), []);
    assert.deepEqual(wallLines(null, 0), []);
  });

  it('starts each line where it is sung and never runs into the next', () => {
    const lines = wallLines(sheet([[1000, 'a line that is quite long for the time that it has'], [2000, ''], [5000, 'one more'], [40_000, 'and the last of them']]), 0);
    assert.deepEqual(lines.map(l => l.from), [1, 5, 40]);
    assert.ok((lines[0]?.to ?? 9) <= 1.86);
    for (const l of lines) assert.ok(l.to - l.from <= LINE_SPAN);
  });

  it('moves the lines against the clock correction, as the lyric clock does', () => {
    assert.equal(wallLines(sheet([[5000, 'here']]), 500)[0]?.from, 4.5);
  });

  it('finds the lines in the picture, four at most', () => {
    const lines = wallLines(sheet(Array.from({ length: 40 }, (_, i) => [i * 2000, 'words here'])), 0);
    const near = linesNear(lines, 30);
    assert.ok(near.length <= 4);
    assert.ok(near.some(({ line }) => line.from <= 30 && line.to > 30));
  });
});

describe('sharpen', () => {
  /** `rate` answers the frame rate a picture of this detail comes at. */
  const run = (rate: (detail: number) => number, measures: number, asked = 60, from = fullSharpness()) => {
    let s = from;
    for (let i = 0; i < measures; i++) s = sharpen(s, rate(s.detail), asked);
    return s;
  };
  const gpu = (full: number) => (detail: number) => Math.min(60, full / (detail * detail));

  it('cuts detail for a GPU that can’t keep up, until it can', () => {
    const s = run(gpu(20), 12);
    assert.ok(s.detail < 0.75 && gpu(20)(s.detail) >= 42);
    assert.equal(s.cap, null);
  });

  it('stays at its least for one that never will', () => {
    assert.equal(run(gpu(3), 40).detail, 0.4);
  });

  it('gives the detail back where the browser is what holds the rate', () => {
    for (const cap of [20, 30, 40]) {
      const s = run(() => cap, 4);
      assert.equal(s.detail, 1);
      assert.equal(run(() => cap, 60, 60, s).detail, 1);
    }
  });

  it('still cuts under such a limit when the GPU falls behind it', () => {
    const limited = run(() => 30, 4);
    assert.ok(run(d => Math.min(30, 12 / (d * d)), 8, 60, limited).detail < 1);
  });

  it('forgets the limit once frames come faster', () => {
    assert.equal(run(() => 60, 1, 60, run(() => 30, 4)).cap, null);
  });

  it('asks no more than the loop draws', () => {
    assert.equal(run(() => 30, 20, 30).detail, 1);
  });

  it('wins detail back when the frames are fast again', () => {
    assert.equal(run(() => 60, 80, 60, run(gpu(3), 40)).detail, 1);
  });
});

describe('grooveInks', () => {
  const theme = { accent: [217, 72, 40] as const, accent2: [40, 110, 160] as const };
  const apart = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - (b[i] ?? 0)));

  it('takes the sleeve’s colour, and the theme’s where the sleeve is grey', () => {
    const own = grooveInks({ vibrant: [30, 160, 90], average: null }, theme as never);
    assert.ok(own.loud[1] > own.loud[0]);
    const grey = grooveInks({ vibrant: [120, 120, 121], average: [90, 90, 90] }, theme as never);
    assert.ok(grey.loud[0] > grey.loud[1]);
  });

  it('keeps quiet and loud apart, even on a sleeve of one colour', () => {
    const one = grooveInks({ vibrant: [200, 40, 40], average: [190, 45, 42] }, { accent: [200, 40, 40], accent2: [200, 60, 40] } as never);
    assert.ok(apart(one.quiet, one.loud) > 70);
  });
});
