// The line language the Moods → Speech "Test corrections" card starts on for
// the voice it speaks in: the language that voice's lines are read as on air,
// so the rules that would reach it are the ones the sample applies. A persona
// reads its main language, as the controller's correction-language list places
// it (GET /settings/tts/correction-languages names each language's personas);
// the station's own voices read English. Null when the list cannot place it:
// the card then keeps the operator's last pick.
import { STATION_DEFAULT_VOICE_ID } from './correctionTestVoices';

export interface OnAirCorrectionLanguage {
  code: string;
  personas: string[];
}

export function correctionTestLanguage(
  voiceId: string | undefined,
  personas: unknown,
  onAir: readonly OnAirCorrectionLanguage[],
): string | null {
  if (!voiceId) return null;
  if (voiceId === STATION_DEFAULT_VOICE_ID) return onAir.some(l => l.code === 'en') ? 'en' : null;
  const list = Array.isArray(personas) ? (personas as { id?: unknown; name?: unknown }[]) : [];
  const persona = list.find(p => p && p.id === voiceId);
  // The list names personas as the controller trims them; a nameless one is in no entry.
  const name = typeof persona?.name === 'string' ? persona.name.trim() : '';
  if (!name) return null;
  return onAir.find(l => l.personas.includes(name))?.code ?? null;
}
