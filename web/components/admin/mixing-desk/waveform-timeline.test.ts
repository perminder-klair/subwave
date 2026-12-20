import assert from 'node:assert/strict';
import test from 'node:test';
import { segmentOffsets } from './waveform-timeline';

test('a trimmed track keeps both rendered waveforms visible across native playback', () => {
  assert.deepEqual(segmentOffsets(36, 'entry', 23.7), { fileStart: 0, gridStart: 12.3 });
  assert.deepEqual(segmentOffsets(36), { fileStart: 36, gridStart: 36 });
  assert.deepEqual(segmentOffsets(297, 'lead', 8), { fileStart: 0, gridStart: 297 });
});

test('crossfades keep the outgoing tail while the next track starts on time', async () => {
  const { finishedTrackSpan, trackLayoutSpan } = await import('./waveform-timeline');
  assert.equal(finishedTrackSpan(1000, 91000, 100, 10), 100);
  assert.equal(finishedTrackSpan(1000, 51000, 100, 5), 55);
  assert.equal(trackLayoutSpan(100, 10), 90);
  assert.equal(trackLayoutSpan(5, 10), 0);
});
