import test from 'node:test';
import assert from 'node:assert/strict';
import { freshTrackEstimate, newTrackBpm } from '../src/music/new-track-bpm.js';
import type { LibrosaTempos, PulseScore } from '../src/music/analyzer.js';

const result: LibrosaTempos = {
  source_sha256: 'a'.repeat(64),
  track: { bpm: 120, median: 120, support: .9, sections: [] },
  head: { raw: 118, candidate: 118 },
  tail: { raw: 90, candidate: 90 },
};
const score: PulseScore = { version: 'librosa-pulse-v1', bpm: 60, margin: .9, switched: true };

test('fresh estimates prefer available audio evidence and label the nominal fallback', () => {
  assert.deepEqual(freshTrackEstimate({ ...result, legacy_head: 112 }, 99),
    { bpm: 112, source: 'legacy-head' });
  assert.deepEqual(freshTrackEstimate({ ...result, legacy_head: 0 }, 99),
    { bpm: 118, source: 'head' });
  assert.deepEqual(freshTrackEstimate(result, 99), { bpm: 118, source: 'head' });
  assert.deepEqual(freshTrackEstimate({ ...result, head: undefined, track: undefined }, 99),
    { bpm: 90, source: 'tail' });
  assert.deepEqual(freshTrackEstimate({ ...result, head: undefined, track: undefined, stale_tail_window: true }, 99),
    { bpm: 99, source: 'analysis' });
  assert.deepEqual(freshTrackEstimate({ ...result, head: undefined, track: undefined, tail: undefined }, NaN),
    { bpm: 120, source: 'nominal' });
});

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

test('corroborated subdivisions are corrected while a matching exit preserves the Tail', () => {
  const steady: LibrosaTempos = { ...result,
    track: { bpm: 120, median: 120, support: .95, sections: [] },
    head: { raw: 119, candidate: 119 }, tail: { raw: 60, candidate: 60 },
  };
  const pulse: PulseScore = { ...score, bpm: 120, switched: false };
  assert.deepEqual(newTrackBpm(steady, pulse), { track: 120, head: 119, tail: 120 });
  assert.deepEqual(newTrackBpm({ ...steady, exit_pulse: { fit: 60, peak: 30 } }, pulse),
    { track: 120, head: 119, tail: 60 });
  assert.deepEqual(newTrackBpm({ ...steady, stale_tail_window: true }, pulse),
    { track: 120, head: 119, tail: null });
});

test('a different qualified edge stays independent without a matching subdivision', () => {
  const pulse: PulseScore = { ...score, bpm: 120, switched: false };
  assert.deepEqual(newTrackBpm({ ...result, head: { raw: 119, candidate: 119 },
    tail: { raw: 97, candidate: 97 } }, pulse), { track: 120, head: 119, tail: 97 });
});
