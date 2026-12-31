// The wizard's spoken line (useWizard.ts) and the on-air screen's read of
// /now-playing (OnAir.tsx).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditionLine, connectedLine, kokoroVoiceOf, openingStep, spokenLine, HOSTED_STEP_ORDER, STEP_ORDER } from './useWizard';
import { planBody, planPrice } from './CloudSignIn';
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

test('a passed Navidrome test says how much music is behind it, when the server said', () => {
  assert.equal(connectedLine({ serverType: 'navidrome', serverVersion: '1.16.1', tracks: 12480 }), 'navidrome v1.16.1 · 12,480 tracks');
  assert.equal(connectedLine({ serverType: 'navidrome', serverVersion: '1.16.1', tracks: 1 }), 'navidrome v1.16.1 · 1 track');
  assert.equal(connectedLine({ serverType: 'navidrome', serverVersion: '1.16.1' }), 'navidrome v1.16.1');
});

test('the wizard opens on a named stage only when this station has it', () => {
  assert.equal(openingStep(STEP_ORDER, 'llm'), 2);
  assert.equal(openingStep(HOSTED_STEP_ORDER, 'llm'), 0);
  assert.equal(openingStep(STEP_ORDER, 'nope'), 0);
  assert.equal(openingStep(STEP_ORDER, null), 0);
});

test('a DJ Brain plan reads as its price and what it carries', () => {
  const studio = { tier: 'brain-voice' as const, name: 'Brain Studio', usd: { month: 12, year: 120 }, voiceHours: 10 };
  const brain = { tier: 'brain' as const, name: 'Brain', usd: { month: 6, year: 60 }, voiceHours: 0 };
  assert.equal(planPrice(studio, 'year'), '$120 a year');
  assert.equal(planBody(studio, 'month'), '$12 a month. The model and the studio voice, 10 voice hours a month.');
  assert.equal(planBody(brain, 'month'), "$6 a month. The model. The DJ speaks with this station's own voice.");
});

test('Kokoro is auditioned in the DJ\'s own voice only when the slot would use it on air', () => {
  assert.equal(kokoroVoiceOf({ engine: 'inherit', voice: 'bf_alice' }), 'bf_alice');
  assert.equal(kokoroVoiceOf({ engine: 'kokoro', voice: 'bm_george' }), 'bm_george');
  assert.equal(kokoroVoiceOf({ engine: 'cloud', voice: 'alloy' }), '');
  assert.equal(kokoroVoiceOf({ engine: 'inherit', voice: '' }), '');
  assert.equal(kokoroVoiceOf(undefined), '');
});
