import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STEM_NAMES } from '../admin/mixing-desk/stem-preview';
import { DEMO_LEAD_SEC, DEMO_SEC, type DemoMode } from '../admin/stems/stem-demo';
import { DEMO_SWAPS, demoDial, demoDialLine } from '../admin/stems/demo-dial';
import { CAMERA, GIVE, PUSH, RINGS, giveUnder, ringAt, ringName, seenFlat, swapPose, swapTimes } from './geometry';

const all = new Set(STEM_NAMES);
const MODES: DemoMode[] = ['crossfade', 'stem-blend', 'stem-beats'];

test('a swap lifts the old ring and seats the new one exactly on its moment', () => {
  assert.deepEqual(swapPose(-PUSH - 0.01), { from: { z: 0, opacity: 1 }, to: { z: 0, opacity: 0 } });
  assert.ok(Math.abs(swapPose(-1e-9).to.z) < 1e-6);
  assert.ok(Math.abs(swapPose(0).to.z) < 1e-6);
  assert.deepEqual(swapPose(0.28).from, { z: 0, opacity: 0 });
  assert.deepEqual(swapPose(60).from, { z: 0, opacity: 0 });
});

test('two rings never go together, on the beat or off it', () => {
  // Every fader crosses at the same moment.
  const level = (_: string, t: number) => ({ outgoing: t < 4 ? 1 : 0, incoming: t < 4 ? 0 : 1 });
  for (const beat of [0.5, null]) {
    const times = Object.values(swapTimes(level, { duration: 8, handover: 4, beat })).sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++) assert.ok(times[i]! - times[i - 1]! >= 0.499, `${beat}: ${times}`);
  }
});

test('each stem demo swaps all four rings inside the change, and a crossfade none', () => {
  assert.equal(DEMO_SWAPS.crossfade, null);
  assert.equal(STEM_NAMES.reduce((last, s) => (DEMO_SWAPS['stem-blend']![s] > DEMO_SWAPS['stem-blend']![last] ? s : last)), 'vocals');
  for (const s of STEM_NAMES) assert.equal(DEMO_SWAPS['stem-beats']![s] % 0.5, 0);
  for (const mode of MODES) {
    const end = demoDial(mode, DEMO_SEC, all);
    for (const s of STEM_NAMES) {
      assert.ok(demoDial(mode, 0, all).rings[s].since < -PUSH);
      assert.ok(end.rings[s].since >= 0);
      assert.equal(end.rings[s].share, 1);
    }
    assert.equal(demoDialLine(mode, 0), 'All on song A');
    assert.equal(demoDialLine(mode, DEMO_SEC), 'All on song B');
  }
});

test('Stem Beats says nothing of the next singer until its ring goes', () => {
  const swap = DEMO_LEAD_SEC + DEMO_SWAPS['stem-beats']!.vocals;
  assert.equal(demoDial('stem-beats', swap - 0.1, all).rings.vocals.share, 0);
  assert.ok(demoDial('stem-beats', swap + 0.1, all).rings.vocals.share > 0);
});

test('a press finds the ring under it, flat or leaning', () => {
  for (const ring of RINGS) {
    const mid = (ring.inner + ring.outer) / 2;
    assert.equal(ringAt(mid, 0), ring.stem);
    assert.equal(ringAt(0, mid * Math.cos(50 * Math.PI / 180), 50), ring.stem);
  }
  assert.equal(ringAt(0, 0), null);
  assert.equal(ringAt(103, 0), null);
});

test('a short name goes round as often as it can, and a long one is cut to fit', () => {
  for (const ring of RINGS) {
    assert.deepEqual(ringName(ring, 'SONG A'), { text: `SONG A · ${ring.label}`, copies: ring.copies });
    for (const song of ['BOHEMIAN RHAPSODY', 'X'.repeat(200), '夜に駆ける夜に駆ける夜に駆ける夜に駆ける夜に駆ける夜に駆ける夜に駆ける']) {
      const { text, copies } = ringName(ring, song);
      assert.ok(text.endsWith(` · ${ring.label}`));
      assert.ok(copies >= 2);
      assert.ok([...text].length * (ring.size * 0.6 + 0.6) < (Math.PI * 2 * ring.name) / copies, `${ring.stem}: ${text}`);
    }
  }
  assert.match(ringName(RINGS[0]!, 'BOHEMIAN RHAPSODY').text, /^BOHEMIAN.*… · VOCALS$/);
});

test('the record gives under the mouse: not in the middle, most at the rim, and never more', () => {
  assert.ok(Math.hypot(giveUnder(0, 0).rx, giveUnder(0, 0).ry) === 0);
  assert.equal(giveUnder(100, 0).ry, GIVE);
  assert.equal(giveUnder(0, -100).rx, GIVE);
  const corner = giveUnder(104, 104);
  assert.ok(Math.hypot(corner.rx, corner.ry) <= GIVE + 1e-9);
});

test('a lifted ring drawn flat lands where the camera would see it', () => {
  /** A point of the leaning record, `z` above it, as `perspective` draws it. */
  const seen = (x: number, y: number, z: number, tilt: number) => {
    const a = (tilt * Math.PI) / 180;
    const near = CAMERA / (CAMERA - (y * Math.sin(a) + z * Math.cos(a)));
    return [x * near, (y * Math.cos(a) - z * Math.sin(a)) * near];
  };
  for (const tilt of [0, 50]) {
    for (const z of [-7.5, 0, 1.75, 8, 60]) {
      const flat = seenFlat(z, tilt);
      for (const [x, y] of [[0, 0], [100, 0], [-30, 80], [0, -100]] as const) {
        const [ax, ay] = seen(x, y, z, tilt);
        const [bx, by] = seen(flat.k * x, flat.k * y + flat.y, 0, tilt);
        assert.ok(Math.hypot(ax! - bx!, ay! - by!) < 1e-6, `${tilt} ${z}`);
      }
    }
  }
});
