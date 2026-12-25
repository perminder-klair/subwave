import assert from 'node:assert/strict';
import test from 'node:test';
import { stemHandoverMarkers, stemSourceSeconds, stemStages, stemVolumes, type StemTransition } from './stem-preview';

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

test('a singer swap draws one vocal at a time, whatever the style, and leaves the other stems alone', () => {
  const plain = blend();
  for (const style of ['drums-late', 'vocals-late'] as const) {
    const swapped: StemTransition = { ...plain, regular: { ...plain.regular!, style, vocalSwapSec: 6 } };
    for (let at = 0.1; at < 16; at += 0.05) {
      const { outgoing, incoming } = stemVolumes(swapped, 'vocals', at);
      assert.ok(outgoing === 0 || incoming === 0, `${style} at ${at}`);
    }
    assert.equal(stemVolumes(swapped, 'vocals', 5).outgoing, 1);
    assert.equal(stemVolumes(swapped, 'vocals', 7).incoming, 1);
    assert.deepEqual(stemVolumes(swapped, 'other', 7), stemVolumes(plain, 'other', 7));
    assert.deepEqual(stemHandoverMarkers(swapped).filter(m => /inger|ocals/.test(m.label)), [{ at: 6, label: 'Singers swap' }]);
    assert.equal(stemStages(swapped).filter(s => s.label === 'Incoming vocals enter').length, 0);
  }
});

test('a bass swap draws one bassline either side of the bar line, and leaves the other stems alone', () => {
  const plain = blend();
  const swapped: StemTransition = { ...plain, regular: { ...plain.regular!, style: 'rhythm-late', bassSwapSec: 8 } };
  assert.deepEqual(stemVolumes(swapped, 'bass', 7.8), { outgoing: 1, incoming: 0 });
  const after = stemVolumes(swapped, 'bass', 8);
  assert.ok(after.outgoing < 1e-9 && after.incoming === 1);
  assert.deepEqual(stemVolumes(swapped, 'other', 7), stemVolumes(plain, 'other', 7));
  assert.ok(stemHandoverMarkers(swapped).some(m => m.at === 8 && m.label === 'Bass swaps'));
  assert.ok(stemStages(swapped).some(s => s.at === 8 && s.label === 'Bass swaps'));
});
