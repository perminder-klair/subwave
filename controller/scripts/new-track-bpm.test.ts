import test from 'node:test';
import assert from 'node:assert/strict';
import { newTrackBpm } from '../src/music/new-track-bpm.js';
import type { LibrosaTempos, PulseScore } from '../src/music/analyzer.js';

const result: LibrosaTempos = {
  source_sha256: 'a'.repeat(64),
  track: { bpm: 120, median: 120, support: .9, sections: [] },
  head: { raw: 118, candidate: 118 },
  tail: { raw: 90, candidate: 90 },
};
const score: PulseScore = { version: 'librosa-pulse-v1', bpm: 60, margin: .9, switched: true };

test('new Track scoring leaves independently measured edges intact', () => {
  assert.deepEqual(newTrackBpm(result, score), { track: 60, head: 118, tail: 90 });
});

test('missing measurements do not inherit a neighbouring pulse', () => {
  assert.deepEqual(newTrackBpm({ ...result, track: undefined, tail: undefined }, score),
    { track: null, head: 118, tail: null });
  assert.deepEqual(newTrackBpm({ ...result, stale_tail_window: true }, score),
    { track: 60, head: 118, tail: null });
  assert.deepEqual(newTrackBpm(result, null), { track: null, head: 118, tail: 90 });
});

test('unverified sources and invalid readings remain absent', () => {
  assert.deepEqual(newTrackBpm({ ...result, reason: 'source-not-complete' }, score),
    { track: null, head: null, tail: null });
  assert.deepEqual(newTrackBpm({ ...result, source_sha256: undefined }, score),
    { track: null, head: null, tail: null });
  assert.deepEqual(newTrackBpm({ ...result, head: { raw: 0, candidate: NaN },
    tail: { raw: 400, candidate: 400 } }, { ...score, bpm: 0 }),
    { track: null, head: null, tail: null });
});
