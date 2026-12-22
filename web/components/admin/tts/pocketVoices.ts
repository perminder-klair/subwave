// What the PocketTTS voice picker lists, for every place that offers one
// (Settings → Voice, persona, rescue, fallback, jingle and skill slots). Pure,
// so the grouping has one copy: the settings page once kept its own and lost
// the cloned voices from it.
import type { VoicePickerGroup } from './VoicePicker';

export interface PocketVoiceSource {
  pocketTtsVoices?: Array<{ id: string; label: string }>;
  pocketTtsLanguages?: Array<{ id: string; label: string }>;
  pocketTtsVoiceLanguages?: Record<string, string>;
  pocketTtsCustomVoices?: string[];
  // The opt-in community model (#2671): its languages, whether the station has it
  // switched on, and the voices whose recording needs HF_TOKEN there.
  pocketTtsCommunityLanguages?: Array<{ id: string; label: string }>;
  pocketTtsMultilingualEnabled?: boolean;
  pocketTtsGatedSourceVoices?: readonly string[];
  // The station's saved model, which a slot with none of its own follows.
  pocketTtsProfile?: string;
}

export const POCKET_COMMUNITY = 'community-multilingual';

/** A model and the language chosen with it. They are always written together: a
 *  language only means something to the model it was picked for. '' for both is
 *  "follow the station", which also clears a stored choice. */
export interface PocketModelChoice {
  pocketTtsProfile?: string;
  pocketTtsLang?: string;
}

/** The model that will speak: the slot's own, else the station's. */
export function pocketProfile(slot: PocketModelChoice, station?: PocketModelChoice | null): string {
  return slot.pocketTtsProfile || station?.pocketTtsProfile || 'official';
}

/** What a sample has to send to sound like the controls on screen. Nothing where
 *  the slot follows the station and the page holds no unsaved station choice:
 *  the server then uses the saved one. */
export function pocketPreview(
  slot: PocketModelChoice,
  station?: PocketModelChoice | null,
): { modelProfile?: string; lang?: string } {
  const from = slot.pocketTtsProfile ? slot : station;
  if (!from) return { lang: slot.pocketTtsLang || undefined };
  return { modelProfile: from.pocketTtsProfile || 'official', lang: slot.pocketTtsLang || from.pocketTtsLang || '' };
}

export const POCKET_DEFAULT_VOICE = 'alba';

export interface PocketVoiceChoices {
  // The language group the selected voice belongs to. '' for a cloned or
  // unknown voice, which belongs to none.
  language: string;
  // Languages with a built-in voice, in catalogue order. Empty on a controller
  // that predates the map, where the filter is not offered.
  languages: Array<{ id: string; label: string }>;
  groups: VoicePickerGroup[];
  // The selected voice is a cloned reference WAV.
  isClone: boolean;
  // The selected voice can't play on the community model without HF_TOKEN.
  needsToken: boolean;
}

export function pocketVoiceChoices(
  tts: PocketVoiceSource | null | undefined,
  selected: string,
  { cloningUnavailable = false, community = false }: { cloningUnavailable?: boolean; community?: boolean } = {},
): PocketVoiceChoices {
  const voices = tts?.pocketTtsVoices || [];
  const custom = tts?.pocketTtsCustomVoices || [];
  // The community model speaks its languages in every voice, so there is no
  // language group to filter by.
  const byVoice = community ? {} : tts?.pocketTtsVoiceLanguages || {};
  // It clones each built-in voice from its recording, and some recordings sit in
  // the gated repo whose access `cloningUnavailable` reports. The official model
  // has ready-made states and needs no token for any of them.
  const gated = community && cloningUnavailable ? tts?.pocketTtsGatedSourceVoices || [] : [];
  const labels = new Map((tts?.pocketTtsLanguages || []).map(l => [l.id, l.label]));
  const language = byVoice[selected] || '';
  const isBuiltIn = voices.some(v => v.id === selected);
  const isCustom = custom.includes(selected);

  const groups: VoicePickerGroup[] = [{
    label: 'Built-in',
    // With no group to filter by, list them all rather than guessing one.
    voices: voices
      .filter(v => !language || byVoice[v.id] === language)
      .map(v => (gated.includes(v.id)
        ? { id: v.id, label: v.label, hint: 'needs HF_TOKEN', previewVoice: null }
        : { id: v.id, label: v.label })),
  }];
  if (custom.length) {
    groups.push({
      label: `Custom (cloned)${cloningUnavailable && !community ? ', cloning unavailable' : ''}`,
      voices: custom.map(v => ({ id: v, label: v })),
    });
  }
  // Not listed any more: keep it visible so a save round-trips without
  // rewriting it, but flag it.
  if (selected && !isBuiltIn && !isCustom) {
    groups.push({ label: 'Unknown', voices: [{ id: selected, label: selected, hint: 'missing' }] });
  }

  return {
    language,
    languages: [...new Set(voices.map(v => byVoice[v.id]).filter((l): l is string => !!l))]
      .map(id => ({ id, label: labels.get(id) || id })),
    groups,
    isClone: isCustom || /\.wav$/i.test(selected),
    needsToken: gated.includes(selected),
  };
}

/** The voice a change of language group selects. */
export function firstPocketVoice(tts: PocketVoiceSource | null | undefined, language: string): string | null {
  return (tts?.pocketTtsVoices || []).find(v => tts?.pocketTtsVoiceLanguages?.[v.id] === language)?.id ?? null;
}
