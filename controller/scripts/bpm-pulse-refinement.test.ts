import test from 'node:test';
import assert from 'node:assert/strict';
import { refinedPulseReadings } from '../src/music/bpm-pulse-refinement.js';

test('edge rescaling keeps local drift and preserves unrelated tempos', () => {
  const result = {
    head: { raw: 120, previous: 120, candidate: 120 },
    tail: { raw: 180, previous: 180, candidate: 180 },
  };
  const score = { version: 'librosa-pulse-v1', bpm: 90, margin: .8, switched: true } as const;
  assert.deepEqual(refinedPulseReadings(120, { track: 120, head: 120, tail: 180 }, result, score),
    { track: 90, head: 90, tail: 90 });
  assert.deepEqual(refinedPulseReadings(120, { track: 120, head: 105, tail: null }, result, score),
    { track: 90, head: 105, tail: null });
});

test('no switch leaves the proposed edges intact', () => {
  const score = { version: 'librosa-pulse-v1', bpm: 120, margin: 0, switched: false } as const;
  assert.deepEqual(refinedPulseReadings(120, { track: 120, head: 118, tail: 124 }, {}, score),
    { track: 120, head: 118, tail: 124 });
});
