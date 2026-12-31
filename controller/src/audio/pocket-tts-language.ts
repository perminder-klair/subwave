// Which PocketTTS language model speaks a line, decided here for air and for
// the admin preview alike.
//
// Order: the station's override (`tts.pocketTts.lang`), then the speaking
// persona's language, then English. The VOICE never picks it. All 27 built-in
// voices ship a speaker state for every language model, so Estelle or Lola on
// the English model reads an English script clearly, while the same script on
// "her own" French or Spanish model comes out garbled (measured on #2667:
// 0-5% word errors against 24-71%). The model has to match the words.
//
// A persona language PocketTTS has no model for, or free text that names no
// single language, speaks with English, which is what every station did before
// the setting existed.

import { POCKET_TTS_LANGUAGES } from '../settings/vocab.js';
import { languageName } from './preview-text.js';

export type PocketTtsLanguage = (typeof POCKET_TTS_LANGUAGES)[number];

const asModel = (value: unknown): PocketTtsLanguage | null => {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return POCKET_TTS_LANGUAGES.find(l => l === id) ?? null;
};

/** The override in force. A preview sends its UNSAVED choice, where '' means
 *  "no override"; anything that is not a PocketTTS language (another engine's
 *  code, say) is not a choice at all, so the saved setting stands. */
export function pocketTtsOverride(requested: unknown, saved: unknown): PocketTtsLanguage | null {
  if (typeof requested === 'string' && !requested.trim()) return null;
  return asModel(requested) ?? asModel(saved);
}

export function resolvePocketTtsLanguage(override: unknown, personaLanguage: unknown): PocketTtsLanguage {
  return asModel(override) ?? asModel(languageName(personaLanguage)) ?? 'english';
}
