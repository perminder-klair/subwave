import type { DjPromptPreset, FormState, Persona, SettingsResponse } from './types';
import {
  AVATAR_TARGET_PX, DIAL_NEUTRAL, type WinkfoldPack,
  CHATTERBOX_VOICE_RE, POCKET_TTS_VOICE_RE,
} from './constants';
import { CLOUD_PROVIDER_ENV_KEY, cloudProviderLabel } from '../tts/cloudProviderMeta';
import { PERSONA_TTS_INHERIT, resolvePersonaVoiceSlot, takeoverShowId } from '../../../lib/schemas.generated';

/**
 * The slot a persona will actually be voiced by: the 'inherit' sentinel
 * resolved against the station's TTS block, via the controller's own resolver
 * (mirrored from schemas/persona.ts). Every admin surface answering "which
 * engine is this persona on?" goes through here rather than reading
 * `persona.tts.engine` raw, which reports stored intent and not the outcome.
 */
export function effectiveTts(
  persona: { tts?: Partial<Persona['tts']> } | undefined,
  data: SettingsResponse | null,
) {
  return resolvePersonaVoiceSlot(persona?.tts, data?.values?.tts ?? null);
}

// Client-minted opaque id ('p_' personas, 'dp_' prompt presets). The server
// re-mints anything that fails its ID_RE, so these only need to be unique
// within the form.
export function clientMintId(prefix: string = 'p_') {
  const b = crypto.getRandomValues(new Uint8Array(3));
  return prefix + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

// The single defaulting path: initial load, community install and Discard all
// come through here, so a second copy would let Discard revert to something
// the server never said. A persona with no stored `skills` runs them all.
export function personaFromSettings(p: Partial<Persona> | undefined, allSkills: string[]): Persona {
  return {
    id: p?.id ?? clientMintId(),
    name: p?.name ?? '',
    tagline: p?.tagline ?? '',
    frequency: p?.frequency ?? 'moderate',
    scriptLength: p?.scriptLength ?? 'concise',
    identMode: p?.identMode === 'verbatim' ? 'verbatim' : 'improvise',
    identLines: Array.isArray(p?.identLines) ? p.identLines : [],
    djMode: p?.djMode === true,
    linkStyle: p?.linkStyle === 'announce' ? 'announce' : 'natural',
    humour: typeof p?.humour === 'number' ? p.humour : DIAL_NEUTRAL,
    localColour: typeof p?.localColour === 'number' ? p.localColour : DIAL_NEUTRAL,
    warmth: typeof p?.warmth === 'number' ? p.warmth : DIAL_NEUTRAL,
    soul: p?.soul ?? '',
    musicLean: typeof p?.musicLean === 'string' ? p.musicLean : '',
    language: typeof p?.language === 'string' ? p.language : '',
    voiceStyle: typeof p?.voiceStyle === 'string' ? p.voiceStyle : '',
    alsoSpeaks: typeof p?.alsoSpeaks === 'string' ? p.alsoSpeaks : '',
    avatar: typeof p?.avatar === 'string' ? p.avatar : '',
    tts: {
      engine: p?.tts?.engine ?? 'piper',
      cloudProvider: p?.tts?.cloudProvider ?? 'openai',
      voice: p?.tts?.voice ?? 'bf_isabella',
      ...(p?.tts?.pocketTtsProfile !== undefined ? { pocketTtsProfile: p.tts.pocketTtsProfile } : {}),
      ...(p?.tts?.pocketTtsLang !== undefined ? { pocketTtsLang: p.tts.pocketTtsLang } : {}),
      gainDb: typeof p?.tts?.gainDb === 'number' ? p.tts.gainDb : 0,
      speed: typeof p?.tts?.speed === 'number' ? p.tts.speed : 1,
    },
    fallbackVoice: p?.fallbackVoice && typeof p.fallbackVoice === 'object' && typeof p.fallbackVoice.engine === 'string'
      ? {
          engine: p.fallbackVoice.engine,
          cloudProvider: typeof p.fallbackVoice.cloudProvider === 'string' ? p.fallbackVoice.cloudProvider : 'openai',
          voice: typeof p.fallbackVoice.voice === 'string' ? p.fallbackVoice.voice : '',
          ...(p.fallbackVoice.pocketTtsProfile !== undefined
            ? { pocketTtsProfile: p.fallbackVoice.pocketTtsProfile }
            : {}),
          ...(p.fallbackVoice.pocketTtsLang !== undefined
            ? { pocketTtsLang: p.fallbackVoice.pocketTtsLang }
            : {}),
        }
      : null,
    skills: Array.isArray(p?.skills) ? p.skills : allSkills,
    // Unlike `skills`, an absent value is not a stand-in for "everything":
    // no tags means no tags.
    tags: Array.isArray(p?.tags) ? p.tags.map(t => String(t).trim().toLowerCase()).filter(Boolean) : [],
  };
}

// The prompt-template library + house rules. An older controller (no
// djPrompts field) degrades to its single custom djPrompt as a lone library
// entry; one without djHouseRules (pre-#1182) degrades to no house rules.
export function promptLibraryFromSettings(
  j: SettingsResponse,
): Pick<FormState, 'djPrompts' | 'activeDjPromptId' | 'djHouseRules'> {
  const v = j.values || {};
  const defaultPrompt = j.defaults?.djPrompt || '';
  let djPrompts: DjPromptPreset[] = Array.isArray(v.djPrompts)
    ? v.djPrompts.map(p => ({
        id: typeof p.id === 'string' && p.id ? p.id : clientMintId('dp_'),
        name: typeof p.name === 'string' ? p.name : '',
        text: typeof p.text === 'string' ? p.text : '',
      }))
    : [];
  let activeDjPromptId = typeof v.activeDjPromptId === 'string' ? v.activeDjPromptId : '';
  if (!Array.isArray(v.djPrompts)) {
    const stored = v.djPrompt || '';
    if (stored !== '' && stored !== defaultPrompt) {
      djPrompts = [{ id: clientMintId('dp_'), name: 'Custom prompt', text: stored }];
      activeDjPromptId = djPrompts[0]!.id;
    }
  }
  if (activeDjPromptId && !djPrompts.some(p => p.id === activeDjPromptId)) {
    activeDjPromptId = '';
  }
  const djHouseRules = typeof v.djHouseRules === 'string' ? v.djHouseRules : '';
  return { djPrompts, activeDjPromptId, djHouseRules };
}

// null when the controller returned no roster at all.
export function formFromSettings(j: SettingsResponse | null): FormState | null {
  if (!j?.values?.personas) return null;
  const allSkills = (j.skills?.catalog || []).map(s => s.name);
  return {
    personas: (j.values.personas || []).map(p => personaFromSettings(p, allSkills)),
    activePersonaId: j.values.activePersonaId ?? '',
    ...promptLibraryFromSettings(j),
  };
}

// Skills compare as a set, not a list (toggling one off and back on reorders
// the array without changing meaning); `avatar` is excluded because avatar
// mutations POST to their own endpoint and are already durable.
export function personasEqual(a: Persona | undefined, b: Persona | undefined): boolean {
  if (!a || !b) return a === b;
  const canonical = (p: Persona) =>
    JSON.stringify({ ...p, avatar: '', skills: [...p.skills].sort() });
  return canonical(a) === canonical(b);
}

// What deleting this persona takes with it. The controller never refuses the
// removal: the post-patch integrity sweep (`prepareUpdate` in
// controller/src/settings.ts) deletes every show the persona hosts, along with
// those shows' schedule hours and any takeover pinning one, and drops it from
// guest line-ups. Reads the SAVED shows, the same list the sweep will see.
//
// `live` is the takeover as GET /schedule reports it (already null once expired
// or dangling) plus the moment the operator asked; `now` re-checks expiry
// because that read can be up to a cache lifetime old. A Default-programming
// takeover pins no show, so it never ends with one.
export function personaRemovalImpact(
  personaId: string,
  data: SettingsResponse | null,
  live: { override: { showId?: string | null; expiresAt?: number } | null; now: number } | null = null,
): { hosts: string[]; guestOn: string[]; endsTakeoverOf: string | null } {
  const shows = Array.isArray(data?.values?.shows) ? data.values.shows : [];
  const label = (s: { name?: string }) => (typeof s.name === 'string' && s.name.trim()) || 'Untitled show';
  const hosted = shows.filter(s => s.personaId === personaId);
  const pinnedId = takeoverShowId(live?.override);
  const pinned = pinnedId && typeof live?.override?.expiresAt === 'number' && live.override.expiresAt > live.now
    ? hosted.find(s => s.id === pinnedId)
    : undefined;
  return {
    hosts: hosted.map(label),
    guestOn: shows
      .filter(s => s.personaId !== personaId && Array.isArray(s.guestPersonaIds) && s.guestPersonaIds.includes(personaId))
      .map(label),
    endsTakeoverOf: pinned ? label(pinned) : null,
  };
}

// Which persona the local "default" points at once a delete has landed. An
// unsaved "Set as default" survives unless it named the deleted persona;
// otherwise the default follows the controller's re-point (or the baseline's,
// for a persona that was never saved). Always lands on a surviving row.
export function activeAfterDelete(o: {
  current: string;
  deletedId: string;
  baselineActive: string | null;
  serverActive: string | null;
  remainingIds: string[];
}): string {
  const unsavedChoice = o.current !== o.deletedId && o.current !== o.baselineActive;
  const candidates = unsavedChoice ? [o.current] : [o.serverActive, o.baselineActive];
  return [...candidates, o.remainingIds[0]].find(id => !!id && o.remainingIds.includes(id)) ?? o.current;
}

export function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0] ?? '';
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  const last = parts[parts.length - 1] ?? '';
  return ((first[0] ?? '') + (last[0] ?? '')).toUpperCase() || '?';
}

// The seed for the persona's `roll`th Generate press: the name alone first, so a
// persona's first face is always the same one, then the name plus the roll for
// a different face on each further press.
export function winkfoldSeed(persona: { id: string; name: string }, roll: number): string {
  const base = persona.name.trim() || persona.id;
  return roll > 0 ? `${base} ${roll}` : base;
}

// Draws a Winkfold avatar as a still (motion off) and rasterises it to the same
// 512×512 WebP an upload becomes, so the controller, the app, lock-screen
// artwork and persona bundles see an ordinary image. The package is loaded on
// the first press only: it carries every pack's artwork.
//
// Each pack keeps its own framing (`shape: 'auto'`): `square` crops a Profiles
// head to a close-up. Pixels and Stamps leave transparent edges in every shape,
// which a JPEG fallback would turn black, so the square is filled first with a
// pale tint of the avatar's own colour.
export async function generateWinkfoldAvatar(pack: WinkfoldPack, seed: string): Promise<string> {
  const { renderAvatarSvg, resolveAvatar, tintColor } = await import('@winkfold/avatars/core');
  const options = { name: seed, variant: pack, shape: 'auto' } as const;
  const svg = renderAvatarSvg({
    ...options,
    size: AVATAR_TARGET_PX,
    motion: 'off',
    embedStyles: true,
  });
  const backdrop = tintColor(resolveAvatar(options).color, 0.7);
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_TARGET_PX;
    canvas.height = AVATAR_TARGET_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d context unavailable');
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, AVATAR_TARGET_PX, AVATAR_TARGET_PX);
    ctx.drawImage(img, 0, 0, AVATAR_TARGET_PX, AVATAR_TARGET_PX);
    // Same encoding as fileToAvatarDataUrl: a PNG data URL would pass the
    // controller's 600 KB JSON cap, and a canvas without WebP falls back to JPEG.
    const webp = canvas.toDataURL('image/webp', 0.9);
    return webp.startsWith('data:image/webp')
      ? webp
      : canvas.toDataURL('image/jpeg', 0.9);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Resize + center-crop to a square client-side, so no server-side image
// library is needed.
export async function fileToAvatarDataUrl(file: File): Promise<string> {
  if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) {
    throw new Error('please pick a PNG, JPEG, or WebP image');
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error('image is over 12 MB, pick something smaller');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const sx = (bitmap.width - side) / 2;
    const sy = (bitmap.height - side) / 2;
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_TARGET_PX;
    canvas.height = AVATAR_TARGET_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d context unavailable');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, AVATAR_TARGET_PX, AVATAR_TARGET_PX);
    // A 512×512 PNG is ~1.33 MB base64, past the controller's 600 KB JSON cap.
    // A canvas that can't emit WebP silently returns a data:image/png URL,
    // hence the JPEG fallback.
    const webp = canvas.toDataURL('image/webp', 0.85);
    return webp.startsWith('data:image/webp')
      ? webp
      : canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    bitmap.close?.();
  }
}

// `voice` is shared across engines, so a switch can leave an incompatible value
// behind. Runs regardless of UI state: the last check before the POST.
export function voiceForSave(engine: string, voice: string): string {
  if (engine === 'kokoro') return voice || 'bf_isabella';
  if (engine === 'chatterbox') return CHATTERBOX_VOICE_RE.test(voice) ? voice : '';
  // Built-in id or a .wav clone filename pass through; anything else defaults.
  if (engine === 'pocket-tts') return (POCKET_TTS_VOICE_RE.test(voice) || CHATTERBOX_VOICE_RE.test(voice)) ? voice : 'alba';
  if (engine === 'remote') return voice; // free text, forwarded as-is
  return voice; // piper ignores voice; cloud carries its own
}

// Why this persona's cloud voice won't play, or null when it will.
//
// The controller's readiness flag (`cloudByProvider`) folds two causes into one
// boolean: no credentials, and the station-wide `tts.cloud.enabled` switch being
// off. So credentials are checked first and the readiness flag only speaks for
// what's left, the station switch.
export function cloudIssue(persona: Persona | undefined, data: SettingsResponse | null): string | null {
  // Resolved, not raw: a persona following the station default is voiced by the
  // cloud whenever the station is.
  const tts = effectiveTts(persona, data);
  if (tts?.engine !== 'cloud') return null;
  const provider = tts.cloudProvider;
  // openai-compatible has no env-key convention: its URL, model and optional
  // bearer live in tts.cloud settings rather than state/secrets.env.
  if (provider === 'openai-compatible') return null;
  const readiness = data?.tts?.available?.cloudByProvider;
  const ready = readiness && provider in readiness ? readiness[provider] : undefined;
  if (ready === true) return null;

  const envKey = CLOUD_PROVIDER_ENV_KEY[provider];
  // `data.env` absent means the settings payload hasn't landed; stay quiet
  // rather than accusing a key of being missing before we can see it.
  if (envKey && data?.env && !data.env[envKey]) {
    return `${envKey} is not configured in Settings.`;
  }
  if (ready === false) {
    return `${cloudProviderLabel(provider)} has a key on file, but Cloud TTS is switched off for the station. Turn it on under Settings → Voice.`;
  }
  return null;
}

/**
 * "engine / voice" for the on-air strip and the roster chips. Pass `data` or an
 * inherit persona falls through to the piper branch and names an engine the
 * station may not be on.
 */
export function engineLabel(p: Persona, data: SettingsResponse | null = null): string {
  const inherits = p.tts.engine === PERSONA_TTS_INHERIT;
  const t = inherits ? effectiveTts(p, data) : p.tts;
  const voice = (t?.voice ?? '').trim();
  const suffix = inherits ? ' (station default)' : '';
  if (t?.engine === 'kokoro') return `kokoro / ${voice || '—'}${suffix}`;
  if (t?.engine === 'chatterbox') return `chatterbox / ${voice || 'built-in'}${suffix}`;
  if (t?.engine === 'pocket-tts') return `pocket-tts / ${voice || 'alba'}${suffix}`;
  if (t?.engine === 'cloud') return `cloud / ${t.cloudProvider} / ${voice || '—'}${suffix}`;
  if (t?.engine === 'remote') return `remote / ${voice || '—'}${suffix}`;
  // Gemini had no branch here, so a persona on it fell through to the piper
  // fallback and the hero banner reported "piper / Despina" — naming a local
  // engine that never rendered it. A wrong engine name on screen sends the
  // operator looking for a piper voice they never set.
  if (t?.engine === 'gemini') return `gemini / ${voice || 'station default'}${suffix}`;
  return `piper / ${voice || 'built-in'}${suffix}`;
}

/** A persona as the save posts it. The whole roster is replaced on every save, so
 *  a stored field missing here is erased by it. */
export function personaForSave(p: Persona) {
  return {
    id: p.id,
    name: p.name.trim(),
    tagline: p.tagline.trim(),
    frequency: p.frequency,
    scriptLength: p.scriptLength,
    identMode: p.identMode,
    identLines: p.identLines.map(line => line.trim()).filter(Boolean),
    djMode: p.djMode,
    linkStyle: p.linkStyle,
    humour: p.humour,
    localColour: p.localColour,
    warmth: p.warmth,
    soul: p.soul.trim(),
    musicLean: p.musicLean.trim(),
    language: p.language.trim(),
    voiceStyle: p.voiceStyle?.trim() || '',
    alsoSpeaks: p.alsoSpeaks.trim(),
    avatar: p.avatar || '',
    tts: {
      engine: p.tts.engine,
      cloudProvider: p.tts.cloudProvider,
      // `voice` is shared across engines; a leftover id from the
      // previous engine fails the server's validator.
      voice: voiceForSave(p.tts.engine, p.tts.voice.trim()),
      pocketTtsProfile: p.tts.pocketTtsProfile,
      pocketTtsLang: p.tts.pocketTtsLang,
      // dB trim; server clamps to ±12.
      gainDb: p.tts.gainDb ?? 0,
      // Rate multiplier; server clamps to 0.5–2.0×.
      speed: p.tts.speed ?? 1,
    },
    // Listed explicitly like every field here: leaving it out would
    // erase the persona's rescue voice on every save.
    fallbackVoice: p.fallbackVoice
      ? {
          engine: p.fallbackVoice.engine,
          cloudProvider: p.fallbackVoice.cloudProvider,
          voice: voiceForSave(p.fallbackVoice.engine, p.fallbackVoice.voice.trim()),
          pocketTtsProfile: p.fallbackVoice.pocketTtsProfile,
          pocketTtsLang: p.fallbackVoice.pocketTtsLang,
        }
      : null,
    skills: p.skills,
    tags: p.tags || [],
  };
}
