// The Moods → Speech "Test corrections" voice list (#2675): each persona as it
// would speak on air, then the station default, starting on the persona on air.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  correctionTestVoices,
  defaultCorrectionTestVoiceId,
  STATION_DEFAULT_VOICE_ID,
  type CorrectionTestSettings,
} from './correctionTestVoices';

const station: CorrectionTestSettings = {
  onAir: { personaId: 'p_gigi' },
  values: {
    tts: {
      defaultEngine: 'piper',
      kokoro: { voice: 'af_heart', lang: 'en-us' },
      speed: { piper: 1.1, kokoro: 0.9 },
    },
    personas: [
      {
        id: 'p_gigi', name: 'Gigi', language: 'Italian', voiceStyle: 'warm',
        tts: { engine: 'kokoro', cloudProvider: 'openai', voice: 'if_sara', gainDb: 0, speed: 1.2 },
      },
      {
        id: 'p_max', name: 'Max',
        tts: { engine: 'inherit', cloudProvider: 'openai', voice: '', gainDb: 0, speed: 1 },
      },
    ],
  },
};

test('personas come first, each in its own engine and voice, then the station default', () => {
  const voices = correctionTestVoices(station);
  assert.deepEqual(voices.map(v => v.id), ['p_gigi', 'p_max', STATION_DEFAULT_VOICE_ID]);

  const gigi = voices[0]!;
  assert.equal(gigi.label, 'Gigi (Kokoro)');
  assert.equal(gigi.preview.engine, 'kokoro');
  assert.equal(gigi.preview.voice, 'if_sara');
  // Station Kokoro speed times the persona's own, as the persona card previews it.
  assert.ok(Math.abs((gigi.preview.speed ?? 0) - 0.9 * 1.2) < 1e-9);
  assert.equal(gigi.preview.language, 'Italian');
  assert.equal(gigi.preview.voiceStyle, 'warm');
  // Left to the server's saved value, as on air.
  assert.equal(gigi.preview.lang, undefined);
});

test('a persona following the station speaks with the station engine', () => {
  const max = correctionTestVoices(station)[1]!;
  assert.equal(max.preview.engine, 'piper');
  assert.equal(max.label, 'Max (Piper)');
  assert.equal(max.preview.language, undefined);
});

test('the station default is what the card used to play', () => {
  const def = correctionTestVoices(station).at(-1)!;
  assert.equal(def.label, 'Station default (Piper)');
  assert.deepEqual(def.preview, {
    engine: 'piper', voice: '', cloudProvider: undefined, cloudModel: undefined, speed: 1.1, lang: 'en-us',
  });
});

test('the list starts on the persona on air, else the station default', () => {
  const voices = correctionTestVoices(station);
  assert.equal(defaultCorrectionTestVoiceId(station, voices), 'p_gigi');
  assert.equal(defaultCorrectionTestVoiceId({ ...station, onAir: { personaId: 'p_gone' } }, voices), STATION_DEFAULT_VOICE_ID);
  assert.equal(defaultCorrectionTestVoiceId({ ...station, onAir: undefined }, voices), STATION_DEFAULT_VOICE_ID);
});

test('malformed personas are skipped and empty settings still give the station default', () => {
  const voices = correctionTestVoices({
    values: { personas: [null, { name: 'No id', tts: {} }, { id: 'p_x', name: 'No voice' }] },
  });
  assert.deepEqual(voices.map(v => v.id), [STATION_DEFAULT_VOICE_ID]);
  assert.deepEqual(correctionTestVoices(null).map(v => v.id), [STATION_DEFAULT_VOICE_ID]);
});
