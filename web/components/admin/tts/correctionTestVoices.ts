// The voices the Moods → Speech "Test corrections" card can speak its sample in
// (#2675): each persona as it would speak on air, then the station's default
// voice. A respelling that fixes one engine may not fix another, so the test is
// only useful in the voice that will say the word.
//
// A persona's choice sends what its own "Play sample" button sends
// (personas/PersonaVoiceCard.tsx): the resolved slot, the station engine speed
// times the persona's own, and the persona's language and voice style. Kokoro's
// `lang` and the cloud model are left out, so the server uses the saved station
// values, as it does on air.
import { composeTtsControlSpeeds, resolvePersonaVoiceSlot } from '../../../lib/schemas.generated';
import { defaultEngineVoice, type DefaultVoiceSource } from './defaultVoice';
import { ENGINE_META } from './engineMeta';
import { pocketPreview } from './pocketVoices';

export const STATION_DEFAULT_VOICE_ID = '__station__';

export interface CorrectionTestPreview {
  engine: string;
  voice: string;
  cloudProvider?: string;
  cloudModel?: string;
  speed?: number;
  lang?: string;
  modelProfile?: string;
  language?: string;
  voiceStyle?: string;
}

export interface CorrectionTestVoice {
  id: string;
  label: string;
  preview: CorrectionTestPreview;
}

export interface CorrectionTestSettings {
  onAir?: { personaId?: string };
  values?: {
    personas?: unknown;
    tts?: DefaultVoiceSource & {
      defaultEngine?: string;
      kokoro?: { voice?: string; lang?: string };
      cloud?: { provider?: string; model?: string; voice?: string };
      speed?: Record<string, number>;
    };
  };
}

interface PersonaLike {
  id?: unknown;
  name?: unknown;
  language?: unknown;
  voiceStyle?: unknown;
  tts?: unknown;
}

const engineName = (engine: string) => ENGINE_META[engine]?.label || engine;

function stationPreview(tts: NonNullable<CorrectionTestSettings['values']>['tts']): CorrectionTestPreview {
  const t = tts || {};
  const engine = t.defaultEngine || 'piper';
  return {
    engine,
    voice: defaultEngineVoice(engine, t),
    cloudProvider: t.cloud?.provider,
    cloudModel: engine === 'cloud' ? t.cloud?.model : undefined,
    speed: t.speed?.[engine],
    // Kokoro's phonemizer code. PocketTTS reads the same field as its model
    // language, so it is left out there and the server uses the saved override.
    lang: engine === 'pocket-tts' ? undefined : t.kokoro?.lang || undefined,
  };
}

export function correctionTestVoices(data: CorrectionTestSettings | null | undefined): CorrectionTestVoice[] {
  const tts = data?.values?.tts || {};
  const personas = Array.isArray(data?.values?.personas) ? (data!.values!.personas as PersonaLike[]) : [];
  const out: CorrectionTestVoice[] = [];
  for (const p of personas) {
    if (!p || typeof p.id !== 'string' || !p.id) continue;
    if (!p.tts || typeof p.tts !== 'object') continue;
    const slot = resolvePersonaVoiceSlot(p.tts as Parameters<typeof resolvePersonaVoiceSlot>[0], tts);
    if (!slot) continue;
    const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : p.id;
    out.push({
      id: p.id,
      label: `${name} (${engineName(slot.engine)})`,
      preview: {
        engine: slot.engine,
        voice: slot.voice,
        cloudProvider: slot.cloudProvider,
        speed: composeTtsControlSpeeds(tts.speed?.[slot.engine], slot.speed),
        language: typeof p.language === 'string' && p.language ? p.language : undefined,
        voiceStyle: typeof p.voiceStyle === 'string' && p.voiceStyle ? p.voiceStyle : undefined,
        // The persona's own PocketTTS model; following the station sends none.
        ...(slot.engine === 'pocket-tts' ? pocketPreview(slot) : {}),
      },
    });
  }
  const station = stationPreview(tts);
  out.push({
    id: STATION_DEFAULT_VOICE_ID,
    label: `Station default (${engineName(station.engine)})`,
    preview: station,
  });
  return out;
}

// The persona on air now (the schedule's answer, which the settings read
// carries), else the station default. Only the card's starting choice.
export function defaultCorrectionTestVoiceId(
  data: CorrectionTestSettings | null | undefined,
  voices: CorrectionTestVoice[],
): string {
  const onAir = data?.onAir?.personaId;
  return onAir && voices.some(v => v.id === onAir) ? onAir : STATION_DEFAULT_VOICE_ID;
}
