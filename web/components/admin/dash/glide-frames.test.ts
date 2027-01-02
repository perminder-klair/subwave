import assert from 'node:assert/strict';
import test from 'node:test';
import { glideFrames, onScreen } from './glide-frames';

const box = (left: number, top: number, width = 400, height = 170) => ({ left, top, width, height });

test('a move only travels', () => {
  assert.deepEqual(glideFrames(box(0, 0), box(416, 186)), [
    { transform: 'translate(-416px, -186px)' }, { transform: 'translate(0px, 0px)' },
  ]);
});

test('a widget that stayed where it was has nothing to play', () => {
  assert.equal(glideFrames(box(10, 10), box(10.2, 9.9)), null);
});

test('a new size takes its final room on the page at every step', () => {
  const to = box(0, 0, 1184, 206);
  for (const from of [box(0, 0, 384, 170), box(0, 0, 1600, 900)]) {
    for (const f of glideFrames(from, to)!) {
      assert.equal(parseFloat(String(f.width)) + parseFloat(String(f.marginRight)), to.width);
      assert.equal(parseFloat(String(f.height)) + parseFloat(String(f.marginBottom)), to.height);
      assert.ok(!String(f.transform).includes('scale'));
    }
  }
});

test('only what crosses the screen is played', () => {
  assert.ok(onScreen(box(0, 1200), box(0, 300), 900));
  assert.ok(onScreen(box(0, -500), box(0, 1200), 900));
  assert.ok(!onScreen(box(0, 1200), box(0, 1000), 900));
  assert.ok(!onScreen(box(0, -600), box(0, -300), 900));
});
