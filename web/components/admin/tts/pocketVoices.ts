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
}

export function pocketVoiceChoices(
  tts: PocketVoiceSource | null | undefined,
  selected: string,
  { cloningUnavailable = false }: { cloningUnavailable?: boolean } = {},
): PocketVoiceChoices {
  const voices = tts?.pocketTtsVoices || [];
  const custom = tts?.pocketTtsCustomVoices || [];
  const byVoice = tts?.pocketTtsVoiceLanguages || {};
  const labels = new Map((tts?.pocketTtsLanguages || []).map(l => [l.id, l.label]));
  const language = byVoice[selected] || '';
  const isBuiltIn = voices.some(v => v.id === selected);
  const isCustom = custom.includes(selected);

  const groups: VoicePickerGroup[] = [{
    label: 'Built-in',
    // With no group to filter by, list them all rather than guessing one.
    voices: voices
      .filter(v => !language || byVoice[v.id] === language)
      .map(v => ({ id: v.id, label: v.label })),
  }];
  if (custom.length) {
    groups.push({
      label: `Custom (cloned)${cloningUnavailable ? ', cloning unavailable' : ''}`,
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
  };
}

/** The voice a change of language group selects. */
export function firstPocketVoice(tts: PocketVoiceSource | null | undefined, language: string): string | null {
  return (tts?.pocketTtsVoices || []).find(v => tts?.pocketTtsVoiceLanguages?.[v.id] === language)?.id ?? null;
}
