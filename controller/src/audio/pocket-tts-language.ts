// Which PocketTTS model and language speak a line, decided here for air and for
// the admin preview alike.
//
// Order for the language: an override (the voice slot's, else the station's),
// then the speaking persona's language, then English. The VOICE never picks it.
// All 27 built-in voices ship a speaker state for every official language model,
// so Estelle or Lola on the English model reads an English script clearly, while
// the same script on "her own" French or Spanish model comes out garbled
// (measured on #2667: 0-5% word errors against 24-71%). The model has to match
// the words.
//
// A persona language the model does not speak, or free text that names no single
// language, speaks with English, which is what every station did before the
// setting existed.
//
// The model ("profile") is Kyutai's official one, with a checkpoint per
// language, or the opt-in community one (#2671), a single checkpoint that
// follows the script it is given. There the language only picks the preview
// sentence, over the community model's own list.

import { POCKET_TTS_COMMUNITY_LANGUAGES, POCKET_TTS_COMMUNITY_PROFILE, POCKET_TTS_LANGUAGES, POCKET_TTS_PROFILES } from '../settings/vocab.js';
import { languageName } from './preview-text.js';

export type PocketTtsProfile = (typeof POCKET_TTS_PROFILES)[number];

export interface PocketTtsChoice {
  profile?: unknown;
  lang?: unknown;
}

const asProfile = (value: unknown): PocketTtsProfile | null =>
  POCKET_TTS_PROFILES.find(p => p === value) ?? null;

function asLanguage(profile: PocketTtsProfile, value: unknown): string | null {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const known: readonly string[] = profile === POCKET_TTS_COMMUNITY_PROFILE
    ? POCKET_TTS_COMMUNITY_LANGUAGES
    : POCKET_TTS_LANGUAGES;
  return known.find(l => l === id) ?? null;
}

/**
 * `choices` are the places a model and language can be set, nearest first: a
 * preview's unsaved controls, the voice slot, the station.
 *
 * A language belongs to the model it was chosen with, so a choice naming its own
 * model never falls through to the next one's language. In a choice, '' means
 * "no override"; anything that is not a language of the model (another engine's
 * code, say) is not a choice at all, so the next one stands.
 */
export function resolvePocketTtsSelection(
  choices: ReadonlyArray<PocketTtsChoice | null | undefined>,
  personaLanguage: unknown,
): { profile: PocketTtsProfile; language: string } {
  const profile = choices.map(c => asProfile(c?.profile)).find(Boolean) ?? 'official';
  let override: string | null = null;
  for (const choice of choices) {
    override = asLanguage(profile, choice?.lang);
    if (override || asProfile(choice?.profile)) break;
    if (typeof choice?.lang === 'string' && !choice.lang.trim()) break;
  }
  return {
    profile,
    language: override ?? asLanguage(profile, languageName(personaLanguage)) ?? 'english',
  };
}
