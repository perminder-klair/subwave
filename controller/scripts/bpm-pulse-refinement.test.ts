import test from 'node:test';
import assert from 'node:assert/strict';
import { exitTail, fallbackHead, refinedPulseReadings, reviewTrack } from '../src/music/bpm-pulse-refinement.js';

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

test('review requires ranked evidence and protects ambiguous double tempo', () => {
  const score = { version: 'librosa-pulse-v1', bpm: 128, margin: 0, switched: false } as const;
  assert.equal(reviewTrack(86, 128, {}, score), null);
  assert.equal(reviewTrack(86, 128, {}, { ...score, scores: [[128, .95], [64, .01]] }), null);
  assert.equal(reviewTrack(86, 128, {}, { ...score, scores: [[128, .95], [96, .01]] })?.track, 128);
  assert.equal(reviewTrack(86, 86, {}, { ...score, scores: [[172, .79], [86, .01]] }), null);
});

test('fallback Head separates distinct openings from subdivisions', () => {
  assert.equal(fallbackHead(135, 83.1), 83.1);
  assert.equal(fallbackHead(103, 137.2), null);
  assert.equal(fallbackHead(86, 172), null);
});

test('exit fit respects strongest onset and stale placement', () => {
  const result = { exit_pulse: { fit: 138.04, peak: 68.9 } };
  assert.equal(exitTail(92, result), 138);
  assert.equal(exitTail(92, { ...result, stale_tail_window: true }), null);
  assert.equal(exitTail(92, { exit_pulse: { fit: 138, peak: 46 } }), null);
  assert.equal(exitTail(92, { exit_pulse: { fit: 138, peak: 92 } }), null);
});
