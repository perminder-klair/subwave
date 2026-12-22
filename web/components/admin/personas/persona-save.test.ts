// What the Personas page posts, saved by the server's own schema and read back
// into the form. Every save replaces the whole roster, so a field the payload
// leaves out is erased (#2674: a persona's PocketTTS model and language were).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { personasSchema } from '../../../lib/schemas.generated';
import { personaForSave, personaFromSettings, personasEqual } from './helpers';
import type { Persona } from './types';

test('a persona saved and read back is the persona that was edited, voices included', () => {
  const edited = personaFromSettings({
    id: 'p_asha',
    name: 'Asha',
    language: 'Hindi',
    soul: 'Warm and unhurried.',
    tts: {
      engine: 'pocket-tts', cloudProvider: 'openai', voice: 'alba',
      pocketTtsProfile: 'community-multilingual', pocketTtsLang: 'hindi', gainDb: 2, speed: 1.1,
    },
    fallbackVoice: {
      engine: 'pocket-tts', cloudProvider: 'openai', voice: 'estelle',
      pocketTtsProfile: 'official', pocketTtsLang: 'french',
    },
  } as unknown as Partial<Persona>, []);
  const stored = personasSchema.parse(JSON.parse(JSON.stringify([personaForSave(edited)])))[0];
  const back = personaFromSettings(stored as unknown as Partial<Persona>, []);
  assert.deepEqual([back.tts.pocketTtsProfile, back.tts.pocketTtsLang], ['community-multilingual', 'hindi']);
  assert.deepEqual([back.fallbackVoice?.pocketTtsProfile, back.fallbackVoice?.pocketTtsLang], ['official', 'french']);
  assert.ok(personasEqual(back, edited), 'the form is not left dirty after a save');
});
