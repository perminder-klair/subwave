import assert from 'node:assert/strict';
import test from 'node:test';
import { stemSourceSeconds, type StemTransition } from './stem-preview';

const blend = (stretch?: [number, number][]): StemTransition => ({
  kind: 'stem-blend', durationSec: 16, incomingAtSec: 0, outgoingUntilSec: 16,
  regular: { id: 'x', gainsDb: [0, 0], style: 'drums-late', outgoingStartSec: 100, incomingStartSec: 5, ...(stretch ? { stretch } : {}) },
});

test('a tempo-matched blend draws the outgoing waveform where the clip really plays it', () => {
  const matched = blend([[0.35, 0.35], [1.95, 2], [15.6, 16]]);
  assert.equal(stemSourceSeconds(matched, 'outgoing', 0.2), 100.2);
  assert.ok(Math.abs(stemSourceSeconds(matched, 'outgoing', 2)! - 101.95) < 1e-9);
  assert.ok(Math.abs(stemSourceSeconds(matched, 'outgoing', 9)! - 108.775) < 1e-9);
  assert.equal(stemSourceSeconds(matched, 'incoming', 9), 14);
});

test('a blend without a tempo match draws both sides at their own speed', () => {
  assert.equal(stemSourceSeconds(blend(), 'outgoing', 9), 109);
  assert.equal(stemSourceSeconds(blend(), 'incoming', 9), 14);
});
