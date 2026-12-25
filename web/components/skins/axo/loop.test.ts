// The AXO loop repaints only what it writes, so what it skips is pinned here:
// a repeated value is never written twice, on touch WebKit it runs every other
// frame, and nowhere faster than about 60 a second, whatever the display's rate.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESK_FRAME_MS, TOUCH_FRAME_MS, createWriter, frameGate, midFromBins, type LoopNode } from './loop';

function node() {
  const calls: string[] = [];
  const el: LoopNode = {
    setAttribute: (n, v) => { calls.push(`set ${n}=${v}`); },
    removeAttribute: n => { calls.push(`remove ${n}`); },
    style: {
      setProperty: (p, v) => { calls.push(`style ${p}=${v}`); },
      removeProperty: p => { calls.push(`unstyle ${p}`); return ''; },
    },
  };
  return { el, calls };
}

test('a value is written once, then only when it changes', () => {
  const w = createWriter();
  const { el, calls } = node();
  w.attr(el, 'transform', 'rotate(1.0)');
  w.attr(el, 'transform', 'rotate(1.0)');
  w.attr(el, 'transform', 'rotate(2.0)');
  w.attr(el, 'transform', null);
  w.attr(el, 'transform', null);
  w.attr(el, 'transform', 'rotate(2.0)');
  assert.deepEqual(calls, ['set transform=rotate(1.0)', 'set transform=rotate(2.0)', 'remove transform', 'set transform=rotate(2.0)']);
});

test('the first write always lands, even a removal', () => {
  // The loop can't know what React printed, so a fresh run writes once.
  const { el, calls } = node();
  createWriter().attr(el, 'transform', null);
  createWriter().style(el, 'opacity', null);
  assert.deepEqual(calls, ['remove transform', 'unstyle opacity']);
});

test('attributes, styles and nodes are remembered apart', () => {
  const w = createWriter();
  const a = node();
  const b = node();
  w.attr(a.el, 'opacity', '0');
  w.style(a.el, 'opacity', '0');
  w.style(a.el, 'opacity', '0');
  w.style(b.el, 'opacity', '0');
  assert.deepEqual(a.calls, ['set opacity=0', 'style opacity=0']);
  assert.deepEqual(b.calls, ['style opacity=0']);
});

/** How many of `seconds` worth of rAF timestamps at `hz` a gate lets through,
 *  with each timestamp jittered by up to a millisecond either way. */
function framesThrough(gate: (now: number) => boolean, hz: number, seconds = 2): number {
  let through = 0;
  for (let i = 0; i < hz * seconds; i++) {
    const jitter = ((i * 7919) % 200) / 100 - 1;
    if (gate((i * 1000) / hz + jitter)) through++;
  }
  return through;
}

test('the touch gate runs about 30 frames a second at 60 and 120 Hz', () => {
  for (const hz of [60, 120]) {
    const n = framesThrough(frameGate(TOUCH_FRAME_MS), hz);
    assert.ok(n >= 58 && n <= 62, `${n} frames in 2 s at ${hz} Hz`);
  }
});

test('the desktop gate keeps every 60 Hz frame and thins a faster display', () => {
  assert.equal(framesThrough(frameGate(DESK_FRAME_MS), 60), 120);
  for (const hz of [120, 144, 165, 240]) {
    const n = framesThrough(frameGate(DESK_FRAME_MS), hz) / 2;
    assert.ok(n >= 50 && n <= 80, `${n} frames a second at ${hz} Hz`);
  }
});

test('the mid drivers hear the midrange and not the kick', () => {
  const band = (from: number, to: number) => new Uint8Array(2048).map((_, i) => (i >= from && i < to ? 255 : 0));
  assert.equal(midFromBins(band(0, 64)), 0);
  assert.equal(midFromBins(band(64, 256)), 1);
  assert.equal(midFromBins(band(256, 2048)), 0);
  assert.equal(midFromBins(new Uint8Array(0)), 0);
});
