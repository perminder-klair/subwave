import test from 'node:test';
import assert from 'node:assert/strict';
import { outputStartedAt, outputTrackStartedAt } from '../src/broadcast/output-timeline.js';

test('the final mix clock matches the request and preserves the song start across a stem handoff', () => {
  const track = { subsonic_id: 'song', filename: '/entry.wav', requestId: '42', timestamp: 100 };
  const output = { subsonic_id: 'song', filename: '/entry.wav', requestId: '42',
    startedAtMs: 101_000, trackStartedAtMs: 98_000 };
  assert.equal(outputStartedAt(track, output), 101_000);
  assert.equal(outputTrackStartedAt(output, 101_000), 98_000);
  assert.equal(outputStartedAt(track, { ...output, requestId: '43' }), undefined);
  assert.equal(outputStartedAt(track, { ...output, filename: '/other.wav' }), undefined);
  assert.equal(outputStartedAt(track, { ...output, startedAtMs: 500_000 }), undefined);
  assert.equal(outputTrackStartedAt({ ...output, trackStartedAtMs: 102_000 }, 101_000), undefined);
});
