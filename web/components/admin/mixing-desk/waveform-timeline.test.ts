import assert from 'node:assert/strict';
import test from 'node:test';
import { segmentOffsets } from './waveform-timeline';

test('a trimmed track keeps both rendered waveforms visible across native playback', () => {
  assert.deepEqual(segmentOffsets(36, 'entry', 23.7), { fileStart: 0, gridStart: 12.3 });
  assert.deepEqual(segmentOffsets(36), { fileStart: 36, gridStart: 36 });
  assert.deepEqual(segmentOffsets(297, 'lead', 8), { fileStart: 0, gridStart: 297 });
});

test('crossfades keep the outgoing tail while the next track starts on time', async () => {
  const { finishedTrackSpan, trackLayoutSpan } = await import('./waveform-timeline');
  assert.equal(finishedTrackSpan(1000, 91000, 100, 10), 100);
  assert.equal(finishedTrackSpan(1000, 51000, 100, 5), 55);
  assert.equal(trackLayoutSpan(100, 10), 90);
  assert.equal(trackLayoutSpan(5, 10), 0);
});

test('stored loudness bins fill the desk bar spacing as the timeline grows', async () => {
  const { displayWaveformPeaks } = await import('./waveform-timeline');
  const peaks = displayWaveformPeaks([0, 1], 0.4, 5);
  assert.equal(peaks.length, 4);
  assert.deepEqual(Array.from(peaks), [0, 0.25, 0.75, 1]);
  assert.deepEqual(Array.from(displayWaveformPeaks([0.5], 10, 5)), [0.5]);
  assert.deepEqual(Array.from(displayWaveformPeaks([0, 1], 0.1, 5)), [0, 1]);
});

test('stored curves cover the decoded track at both desk widths', async () => {
  const { displayWaveformPeaks } = await import('./waveform-timeline');
  for (const duration of [201.561, 227.973, 268.408]) {
    for (const width of [738, 980, 3840]) {
      const peaks = displayWaveformPeaks(new Float32Array(200).fill(0.5), duration, width / 60);
      assert.ok(peaks.length >= Math.ceil(duration * width / 300));
      assert.ok(peaks.every(peak => peak === 0.5));
    }
  }
});

test('reduced motion steps the deck once a second; otherwise it glides', async () => {
  const { deckElapsedSeconds, waveformSnapPosition } = await import('./waveform-timeline');
  assert.equal(deckElapsedSeconds(12.7, true), 12);
  assert.equal(deckElapsedSeconds(12.7, false), 12.7);
  // Within one second the reduced playhead does not move.
  assert.equal(waveformSnapPosition(deckElapsedSeconds(12.1, true)).playheadPercent,
    waveformSnapPosition(deckElapsedSeconds(12.9, true)).playheadPercent);
});

test('the 25 ms levels fill the desk bar spacing like the loudness curve; decoded peaks pass through', async () => {
  const { storedWaveformScale } = await import('./waveform-timeline');
  assert.equal(storedWaveformScale('rms'), true);
  assert.equal(storedWaveformScale('loudness'), true);
  assert.equal(storedWaveformScale('sample-peak'), false);
  assert.equal(storedWaveformScale(undefined), false);
});

test('a held playhead keeps its view past the page turn, and lets go once it runs off', async () => {
  const { waveformSnapPosition } = await import('./waveform-timeline');
  // Grabbed at 29 s and dragged 3 s later: free it turns the page, held it follows the hand.
  assert.deepEqual(waveformSnapPosition(32), { snappedSeconds: 30, playheadPercent: 25 + 2 / 30 * 50 });
  assert.deepEqual(waveformSnapPosition(32, 0), { snappedSeconds: 0, playheadPercent: 25 + 32 / 30 * 50 });
  // Dragged back over the start of its view.
  assert.deepEqual(waveformSnapPosition(54, 60), { snappedSeconds: 60, playheadPercent: 15 });
  // Off either end, or on another track, the view turns as usual.
  assert.equal(waveformSnapPosition(43, 0).snappedSeconds, 30);
  assert.equal(waveformSnapPosition(47, 60).snappedSeconds, 30);
  assert.equal(waveformSnapPosition(2, 180).snappedSeconds, 0);
});
