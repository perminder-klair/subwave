import assert from 'node:assert/strict';
import test from 'node:test';
import { segmentOffsets } from './waveform-timeline';

test('a trimmed track keeps both rendered waveforms visible across native playback', () => {
  assert.deepEqual(segmentOffsets(36, 'entry', 23.7), { fileStart: 0, gridStart: 12.3 });
  assert.deepEqual(segmentOffsets(36), { fileStart: 36, gridStart: 36 });
  assert.deepEqual(segmentOffsets(297, 'lead', 8), { fileStart: 0, gridStart: 297 });
});
