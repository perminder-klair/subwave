// The wizard's spoken line (useWizard.ts) and the on-air screen's read of
// /now-playing (OnAir.tsx).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditionLine, spokenLine, HOSTED_STEP_ORDER, STEP_ORDER } from './useWizard';
import { trackOnAir } from './OnAir';

test('a model answer becomes a line to speak with its wrapping quotes off', () => {
  assert.equal(spokenLine('"Good evening, this is Night Drive."'), 'Good evening, this is Night Drive.');
  assert.equal(spokenLine('  “Welcome to Night Drive”  '), 'Welcome to Night Drive');
});

test('an answer too short to be a sentence is no line', () => {
  assert.equal(spokenLine('OK'), '');
  assert.equal(spokenLine(''), '');
  assert.equal(spokenLine(undefined), '');
});

test('the audition speaks the model\'s line, or a plain ident without one', () => {
  assert.equal(auditionLine('Welcome to Night Drive.', 'Night Drive'), 'Welcome to Night Drive.');
  assert.equal(auditionLine('', 'Night Drive'), "You're listening to Night Drive.");
  assert.equal(auditionLine('', '  '), "You're listening to SUB/WAVE.");
});

test('the station is named first, and a hosted station skips brain and voice', () => {
  assert.deepEqual(STEP_ORDER, ['dj', 'navidrome', 'llm', 'tts', 'review']);
  assert.deepEqual(HOSTED_STEP_ORDER, ['dj', 'navidrome', 'review']);
});

test('the track on air is read from either shape, and nothing is nothing', () => {
  assert.deepEqual(trackOnAir({ title: 'Teardrop', artist: 'Massive Attack' }), { title: 'Teardrop', artist: 'Massive Attack' });
  assert.deepEqual(trackOnAir({ track: { title: 'Teardrop' } }), { title: 'Teardrop', artist: '' });
  assert.equal(trackOnAir({ title: '  ' }), null);
  assert.equal(trackOnAir(null), null);
});
