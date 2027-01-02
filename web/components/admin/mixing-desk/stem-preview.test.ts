import assert from 'node:assert/strict';
import test from 'node:test';
import { stemHandoverMarkers, stemMoments, stemSourceSeconds, stemStages, stemStyle, stemVolumes, type StemTransition } from './stem-preview';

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

test('a Stem Beats singer swap draws one vocal at a time and leaves the other stems alone', () => {
  const plain: StemTransition = {
    kind: 'stem-beats', durationSec: 16, incomingAtSec: 4, outgoingUntilSec: 13, mixStyle: 'long-blend',
    timing: { sampleRate: 1000, outgoingStartSample: 0, incomingEntryFrame: 4000, handoverFrame: 12_000, outgoingEndFrame: 13_000,
      clipFrames: 16_000, incomingRate: 1, releaseStartFrame: 13_000, releaseEndFrame: 13_000, tempoPeriodSeconds: 0.5 },
  };
  assert.deepEqual(stemVolumes(plain, 'vocals', 8), { outgoing: 1, incoming: 1 });
  const swapped: StemTransition = { ...plain, vocalSwapSec: 9 };
  for (let at = 0.1; at < 16; at += 0.05) {
    const { outgoing, incoming } = stemVolumes(swapped, 'vocals', at);
    assert.ok(outgoing === 0 || incoming === 0, `at ${at}`);
    assert.deepEqual(stemVolumes(swapped, 'other', at), stemVolumes(plain, 'other', at));
  }
  assert.deepEqual([stemVolumes(swapped, 'vocals', 8), stemVolumes(swapped, 'vocals', 10)],
    [{ outgoing: 1, incoming: 0 }, { outgoing: 0, incoming: 1 }]);
  assert.ok(stemHandoverMarkers(swapped).some(m => m.at === 9 && m.label === 'Singers swap'));
  assert.ok(stemStages(swapped).some(m => m.at === 9 && m.label === 'Singers swap'));
});

test('the moments of a change read in the order they happen, each once', () => {
  const plain = blend();
  const swapped: StemTransition = { ...plain, durationSec: 20, outgoingUntilSec: 20,
    regular: { ...plain.regular!, style: 'rhythm-late', vocalSwapSec: 4.6 } };
  assert.deepEqual(stemMoments(swapped), [
    { at: 0, label: 'Incoming opening enters', handover: false },
    { at: 4.6, label: 'Singers swap', handover: true },
    { at: 10, label: 'Rhythm enters', handover: true },
    { at: 20, label: 'Mix complete', handover: false },
  ]);
});

test('a handover draws one singer, then none, then the next with the bass', () => {
  const plain = blend();
  const made: StemTransition = { ...plain, durationSec: 18, incomingAtSec: 8, outgoingUntilSec: 16,
    regular: { ...plain.regular!, handover: { beats: 16, lineEndsSec: 8, voiceInSec: 15.5, arrivesSec: 16, outgoingRate: 0.98,
      outgoingFrom: [[0, 100], [8, 107.84], [10, 103.92], [12, 105.88], [14, 103.92]], incomingFrom: [[8, 20], [16, 6]] } } };
  assert.equal(stemStyle(made), '16-beat handover');
  assert.deepEqual(stemMoments(made).map(({ at, label }) => [at, label]),
    [[8, 'Last line ends'], [16, 'Next singer and bass'], [18, 'Mix complete']]);
  assert.deepEqual(stemVolumes(made, 'vocals', 4), { outgoing: 1, incoming: 0 });
  assert.deepEqual(stemVolumes(made, 'vocals', 12), { outgoing: 0, incoming: 0 });
  assert.deepEqual(stemVolumes(made, 'vocals', 17), { outgoing: 0, incoming: 1 });
  assert.equal(stemVolumes(made, 'bass', 12).incoming, 0);
  assert.ok(stemVolumes(made, 'bass', 16).outgoing < 1e-9);
  assert.deepEqual(stemVolumes(made, 'drums', 7), { outgoing: 1, incoming: 0 });
  // Two bars played again are drawn again, and the next singer only where they sing.
  assert.ok(Math.abs(stemSourceSeconds(made, 'outgoing', 11)! - 104.9) < 1e-9);
  assert.equal(stemSourceSeconds(made, 'outgoing', 16.5), null);
  assert.equal(stemSourceSeconds(made, 'incoming', 10), 22);
  assert.equal(stemSourceSeconds(made, 'incoming', 15.5, 'vocals'), 5.5);
  assert.equal(stemSourceSeconds(made, 'incoming', 17), 7);
  assert.equal(stemSourceSeconds(made, 'incoming', 2), null);
});
