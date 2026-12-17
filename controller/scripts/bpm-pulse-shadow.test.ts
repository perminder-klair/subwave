import test from 'node:test';
import assert from 'node:assert/strict';
import { shadowReadings } from '../src/music/bpm-pulse-shadow.js';

test('shadow edge rescaling keeps local drift and preserves unrelated tempos', () => {
  const result = {
    head: { raw: 120, previous: 120, candidate: 120 },
    tail: { raw: 180, previous: 180, candidate: 180 },
  };
  const score = { version: 'librosa-pulse-shadow-v1', bpm: 90, margin: .8, switched: true } as const;
  assert.deepEqual(shadowReadings(120, { track: 120, head: 120, tail: 180 }, result, score).after,
    { track: 90, head: 90, tail: 90 });
  assert.deepEqual(shadowReadings(120, { track: 120, head: 105, tail: null }, result, score).after,
    { track: 90, head: 105, tail: null });
});

test('no switch leaves the proposed edges intact', () => {
  const score = { version: 'librosa-pulse-shadow-v1', bpm: 120, margin: 0, switched: false } as const;
  assert.deepEqual(shadowReadings(120, { track: 120, head: 118, tail: 124 }, {}, score).after,
    { track: 120, head: 118, tail: 124 });
});
