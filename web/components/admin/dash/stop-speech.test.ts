import assert from 'node:assert/strict';
import test from 'node:test';
import { showStopSpeech } from './stop-speech';

const read = { speechOnAir: false as boolean | undefined, answered: true, failed: false, noTrack: false };

test('Stop speech shows only while there is speech to stop', () => {
  assert.equal(showStopSpeech(read), false);
  assert.equal(showStopSpeech({ ...read, speechOnAir: true }), true);
});

test('it stays away until the first read lands', () => {
  assert.equal(showStopSpeech({ ...read, speechOnAir: undefined, answered: false }), false);
});

test('it shows whenever the station cannot say', () => {
  assert.equal(showStopSpeech({ ...read, speechOnAir: undefined }), true, 'an older controller');
  assert.equal(showStopSpeech({ ...read, failed: true }), true, 'a failed read');
  assert.equal(showStopSpeech({ ...read, noTrack: true }), true, 'no track to ask by');
});
