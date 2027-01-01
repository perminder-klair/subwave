// Expressive engines render square-bracket directions; fallback engines speak
// them literally. Keep the primary text untouched and sanitize only its rescue.
export function fallbackTextFor(requested: string, cloudCueFamily: string | null, text: string): string {
  const expressiveRequest = requested === 'chatterbox'
    || requested === 'gemini'
    || cloudCueFamily === 'fish-s21'
    || cloudCueFamily === 'elevenlabs-v3';
  if (!expressiveRequest || !text) return text;
  return text.replace(/\s*\[[^\]\r\n]{1,80}\]\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

const LATIN_RU: Record<string, string> = {
  a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х',
  i: 'и', j: 'дж', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п',
  q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс',
  y: 'и', z: 'з',
};

// A Russian Piper voice cannot phonemize every Latin/IPA token that a cloud
// model may produce. Rescues trade exact Latin spelling for a pronounceable
// display-preserving script rather than crashing on a missing phoneme.
export function piperSafeText(text: string, language?: unknown): string {
  const clean = String(text || '')
    .replace(/[ˈˌ]/g, '')
    .replace(/aɪ/giu, 'ай')
    .replace(/eɪ/giu, 'эй')
    .replace(/oʊ/giu, 'оу')
    .replace(/aʊ/giu, 'ау')
    .replace(/ɔɪ/giu, 'ой')
    .replace(/[ɪ]/g, 'и')
    .replace(/[ʊ]/g, 'у')
    .replace(/[əɐɑɒʌæ]/g, 'а')
    .replace(/[ʃ]/g, 'ш')
    .replace(/[ʒ]/g, 'ж')
    .replace(/[θð]/g, 'т')
    .replace(/[ŋ]/g, 'нг')
    .replace(/[ɹɾ]/g, 'р')
    .replace(/[ɡ]/g, 'г')
    .trim();
  if (!/^(?:russian|русск)/i.test(String(language || '').trim())) return clean;
  return clean.replace(/\b[A-Za-z][A-Za-z'-]*\b/g, word => word
    .split('')
    .map(ch => {
      if (ch === '-' || ch === "'") return ch;
      const translated = LATIN_RU[ch.toLowerCase()];
      return translated && ch === ch.toUpperCase()
        ? translated.charAt(0).toUpperCase() + translated.slice(1)
        : translated || ch;
    })
    .join(''))
    .replace(/\s+/g, ' ')
    .trim();
}

// A voice slot the dispatcher can speak with: an engine plus an optional
// persona-shaped override carrying the voice (and cloud provider).
// `personaTts: null` on the hardcoded rungs is load-bearing: a cloud persona
// rerouted off an unconfigured provider and rescued onto `cloud` would
// otherwise re-apply the dead provider instead of the credentials the
// availability probe just validated. Only an explicitly configured slot
// carries an override — the persona's own rescue voice or the operator's
// station fallback — where it is an explicit instruction.
export interface RescueSlot {
  engine: string;
  personaTts: { engine: string; voice: string; cloudProvider: string } | null;
  /**
   * The caller must NOT substitute the persona's own override for this slot's
   * `null`. Set by `stationSlot()` only — `plainSlot()` deliberately leaves it
   * unset, because there `null` means "nothing configured" and the persona's own
   * voice is the right one.
   *
   * Without it the two meanings of `null` are indistinguishable at the one place
   * that resolves it: `speak()` does `primarySlot.personaTts ?? personaTts`, so
   * a persona on an unconfigured cloud provider whose same-engine hop resolved
   * to `stationSlot('cloud')` got its OWN dead provider reattached and the render
   * went back to the provider the availability probe had just rejected (#1793).
   */
  stationDefault?: boolean;
}

export interface TtsTarget {
  engine: string;
  cloudProvider?: string | null;
}

function slotTarget(slot: RescueSlot): TtsTarget {
  return {
    engine: slot.engine,
    cloudProvider: slot.personaTts?.cloudProvider ?? null,
  };
}

// Cloud is the one engine that does not identify a render target on its own:
// its providers share a dispatcher but are independent failure domains, so a
// failed provider must not blacklist a healthy one used as the rescue.
export function sameTtsTarget(
  left: TtsTarget,
  right: TtsTarget,
  defaultCloudProvider: string | null | undefined = null,
): boolean {
  if (left.engine !== right.engine) return false;
  if (left.engine !== 'cloud') return true;
  const provider = (target: TtsTarget) => target.cloudProvider || defaultCloudProvider || null;
  return provider(left) === provider(right);
}

export interface TtsFallbackConfig {
  enabled?: boolean;
  engine?: string;
  voice?: string;
  cloudProvider?: string;
}

// An explicit rescue voice ({engine, voice, cloudProvider}) as a slot, or null
// when absent or naming an engine this build doesn't know. The one builder for
// both explicit rungs, so their shape and the `openai` provider default (unused
// by every engine but cloud) live in one place.
function explicitSlot(
  voice: { engine?: string; voice?: string; cloudProvider?: string } | null | undefined,
  engines: readonly string[],
): RescueSlot | null {
  if (!voice || typeof voice !== 'object') return null;
  const engine = voice.engine || '';
  if (!engines.includes(engine)) return null;
  return {
    engine,
    personaTts: {
      engine,
      voice: voice.voice || '',
      cloudProvider: voice.cloudProvider || 'openai',
    },
  };
}

// The operator's configured fallback (settings.tts.fallback) as a slot, or null
// when absent, disabled, or naming an engine this build doesn't know. One
// answer shared by the pre-flight reroute and the mid-render rescue.
export function configuredSlot(
  fallback: TtsFallbackConfig | null | undefined,
  engines: readonly string[],
): RescueSlot | null {
  return fallback?.enabled ? explicitSlot(fallback, engines) : null;
}

export interface PersonaFallbackVoiceConfig {
  engine?: string;
  voice?: string;
  cloudProvider?: string;
}

// A persona's own rescue voice (persona.fallbackVoice, #2029) as a slot, or null
// when absent or naming an engine this build doesn't know. Same shape as
// configuredSlot(): engine + provider + voice, never the persona's own `tts`
// (#1793) — voice identity, with the station's credentials.
export function personaRescueSlot(
  fallbackVoice: PersonaFallbackVoiceConfig | null | undefined,
  engines: readonly string[],
): RescueSlot | null {
  return explicitSlot(fallbackVoice, engines);
}

// Pure ordering for speak()'s runtime rescue chain, kept out of tts.ts so
// scripts/tts-fallback.test.ts can pin it without the engine modules.
//
// Order: the configured slots in the order given — speak() passes the
// persona's own rescue voice, then the operator's station fallback (each engine
// AND voice) — then the configured default engine, Piper (universal local
// floor), Kokoro (for when Piper was the failed primary). The primary,
// duplicates and anything `usable` rejects are dropped. No configured slot
// reproduces the pre-fallback order exactly.
//
// Dedup is by ENGINE, first-wins, so a configured slot's voice survives when
// it and a later rung name the same engine. Dedup stays engine-keyed even though
// EXCLUSION is provider-keyed for cloud (sameTtsTarget): one cloud attempt per
// rescue, since a second buys another round-trip while the local floor waits.
// So a persona `cloud` rescue displaces the station fallback's or default's
// `cloud` rung; if it fails, the chain goes on to the local floor.
//
// `usable` gets each configured slot's own cloud provider and null for the
// hardcoded ones, so the probe agrees with the call.
export function orderedFallbacks(
  primary: string | TtsTarget,
  configured: RescueSlot | null | ReadonlyArray<RescueSlot | null>,
  defaultEngine: string | null | undefined,
  usable: (engine: string, cloudProvider?: string | null) => boolean,
  defaultCloudProvider: string | null | undefined = null,
): RescueSlot[] {
  const primaryTarget: TtsTarget = typeof primary === 'string'
    ? { engine: primary }
    : primary;
  const configuredSlots = (Array.isArray(configured) ? configured : [configured])
    .filter((slot): slot is RescueSlot => !!slot);
  const candidates: RescueSlot[] = [
    ...configuredSlots,
    // `stationDefault` for the same reason `stationSlot()` sets it: these are
    // hardcoded rungs, so their `null` means "engine's own credentials" and a
    // caller must not backfill it with the persona's override.
    ...[defaultEngine, 'piper', 'kokoro'].map((engine) => ({
      engine: engine || '',
      personaTts: null,
      stationDefault: true,
    })),
  ];
  const out: RescueSlot[] = [];
  for (const slot of candidates) {
    const { engine } = slot;
    const target = slotTarget(slot);
    if (
      !engine
      || sameTtsTarget(target, primaryTarget, defaultCloudProvider)
      || out.some((s) => s.engine === engine)
    ) continue;
    if (!usable(engine, slot.personaTts?.cloudProvider ?? null)) continue;
    out.push(slot);
  }
  return out;
}
