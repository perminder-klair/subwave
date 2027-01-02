import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTaps, tappedBpm } from './BpmTapper';

test('tap tempo needs four beats, ignores accidental double clicks and restarts after a pause', () => {
  const taps = [0, 500, 1000];
  assert.equal(tappedBpm(taps), null);
  assert.equal(nextTaps(taps, 1060), taps);
  assert.equal(tappedBpm(nextTaps(taps, 1500)), 120);
  assert.deepEqual(nextTaps(taps, 4000), [4000]);
});

test('tap tempo handles missed taps, bounded history and the BPM limits', () => {
  assert.equal(tappedBpm([0, 500, 1000, 2000, 2500]), 120);
  assert.equal(tappedBpm([0, 2000, 4000, 6000]), 30);
  assert.equal(tappedBpm([0, 200, 400, 600]), 300);
  assert.equal(tappedBpm([0, 180, 360, 540]), null);
  assert.equal(nextTaps(Array.from({ length: 16 }, (_, i) => i * 500), 8000).length, 16);
});
