// The line language the Moods → Speech "Test corrections" card starts on for
// the voice it speaks in (#2673 over #2675's voice picker).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { correctionTestLanguage } from './correctionTestLanguage';
import { STATION_DEFAULT_VOICE_ID } from './correctionTestVoices';

const personas = [
  { id: 'p_eleni', name: ' Eleni ', language: 'Ελληνικά' },
  { id: 'p_max', name: 'Max' },
  { id: 'p_nameless', name: '' },
  { id: 'p_zorg', name: 'Zorg', language: 'Klingonese' },
];
const onAir = [
  { code: 'en', personas: ['Max'] },
  { code: 'el', personas: ['Eleni'] },
];

test("a persona starts on its main language, as the controller's list places it", () => {
  assert.equal(correctionTestLanguage('p_eleni', personas, onAir), 'el');
  assert.equal(correctionTestLanguage('p_max', personas, onAir), 'en');
});

test("the station's own voices read English", () => {
  assert.equal(correctionTestLanguage(STATION_DEFAULT_VOICE_ID, personas, onAir), 'en');
});

test('a voice the list cannot place, or a list not loaded yet, gives no start', () => {
  assert.equal(correctionTestLanguage('p_zorg', personas, onAir), null);
  assert.equal(correctionTestLanguage('p_nameless', personas, onAir), null);
  assert.equal(correctionTestLanguage('p_gone', personas, onAir), null);
  assert.equal(correctionTestLanguage(undefined, personas, onAir), null);
  assert.equal(correctionTestLanguage('p_eleni', personas, []), null);
  assert.equal(correctionTestLanguage(STATION_DEFAULT_VOICE_ID, undefined, []), null);
});
