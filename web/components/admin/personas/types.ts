import type { TransitionEffect } from '../../../lib/schemas.generated';

import type { EngineAvailability } from '../tts/engineMeta';
export type { EngineAvailability };

export interface PersonaTts {
  engine: 'piper' | 'kokoro' | 'chatterbox' | 'pocket-tts' | 'cloud' | 'remote' | string;
  cloudProvider: string;
  voice: string;
  // −12..+12, 0 = no change. Stacks on the per-engine gain (settings.ts:clampTtsGain).
  gainDb: number;
  // 0.5..2.0×, 1.0 = no change. Composes with the per-engine speed and, on
  // air, programme pacing; Piper/Kokoro/Cloud/Remote only.
  speed: number;
}

// The persona's own rescue voice (#2029): what its lines take when its own
// engine fails, tried before the station Fallback voice. Engine + voice only —
// no level trims, credentials stay station-wide. Mirrors the controller's
// PersonaFallbackVoice (schemas/persona.ts).
export interface PersonaFallbackVoice {
  engine: string;
  cloudProvider: string;
  voice: string;
}

export interface Persona {
  id: string;
  name: string;
  tagline: string;
  frequency: string;
  scriptLength: string;
  identMode: 'improvise' | 'verbatim';
  identLines: string[];
  // Back-announces, teases what's next and runs callbacks across the session.
  djMode: boolean;
  // 'announce' limits the link to exactly "This is <artist>." / "Next up,
  // <artist>."; 'natural' (default) writes the ordinary between-track link.
  linkStyle: 'natural' | 'announce';
  // Tone dials, 0–10, default 5 (neutral). Map to prompt bands server-side.
  humour: number;
  localColour: number;
  warmth: number;
  soul: string;
  musicLean: string;
  // Free-text on-air language ("Turkish", "Türkçe"). Empty = English (no
  // directive injected server-side).
  language: string;
  voiceStyle?: string;
  // Comma-separated languages a multilingual DJ mixes into `language`
  // ("Japanese"). Empty = a one-language persona.
  alsoSpeaks: string;
  // Basename like `p_abc123.png`, empty when none. The image is served from
  // /api/persona-avatar/<id>; the basename is held only so a save round-trips it.
  avatar: string;
  tts: PersonaTts;
  // null = no rescue voice of its own; the station Fallback voice applies.
  fallbackVoice: PersonaFallbackVoice | null;
  skills: string[];
  /** Operator organisation tags: they filter and group the roster and nothing
   *  else. */
  tags: string[];
}

// Mirrors the controller's djPrompts entries (settings.ts:validateDjPromptsStrict).
export interface DjPromptPreset {
  id: string;
  name: string;
  text: string;
}

export interface FormState {
  personas: Persona[];
  activePersonaId: string;
  // '' selects the built-in default template.
  djPrompts: DjPromptPreset[];
  activeDjPromptId: string;
  // Appended to every spoken-output prompt, including the agent and cast paths
  // the template never reaches (#1182, #1420). '' = off.
  djHouseRules: string;
}

// The react-hook-form shape: the two field arrays.
// `activePersonaId`/`activeDjPromptId`/`djHouseRules` stay plain useState in
// PersonasPanel — they aren't array rows, and the patch registry validates them
// as their own top-level settings keys.
//
// Hand-written rather than derived from the schemas' z.input: every leaf of
// those is a `z.unknown().transform()` (they double as the server's load-repair
// target), so no nested path would type-check as a FieldPath. Persona and
// DjPromptPreset are what the transforms actually produce.
export interface PersonasFormValues {
  personas: Persona[];
  djPrompts: DjPromptPreset[];
}

export interface SkillCatalogEntry {
  name: string;
  label?: string;
  description?: string;
  // Station-wide toggle from the Skills page. Optional so the UI degrades
  // against older controllers that don't send it.
  enabled?: boolean;
  // Freeform organisation tags from the skill's SKILL.md frontmatter.
  tags?: string[];
}

export interface VoiceOption {
  id: string;
  label: string;
}

export interface SettingsResponse {
  // The persona actually on air: a live show's owner, else the admin-selected
  // default. `values.activePersonaId` is only the default. Optional so the UI
  // degrades against older controllers.
  onAir?: {
    personaId?: string;
    show?: { id: string; name: string } | null;
  };
  values?: {
    personas?: Array<Partial<Persona> & { avatar?: string }>;
    activePersonaId?: string;
    // Read only to say which DJ-mode moves the station has switched off.
    transitions?: { effects?: Partial<Record<TransitionEffect, boolean>> };
    djPrompt?: string;
    djPrompts?: Array<Partial<DjPromptPreset>>;
    activeDjPromptId?: string;
    djHouseRules?: string;
    // Read only to warn what removing a persona takes with it.
    shows?: Array<{ id?: string; name?: string; personaId?: string; guestPersonaIds?: string[] }>;
    // An 'inherit' persona takes its engine and station speed from this block;
    // when that engine is cloud it also takes the provider + voice. Kept in
    // step with the public /settings projection used by this editor.
    tts?: {
      defaultEngine?: string;
      speed?: Record<string, number>;
      cloud?: { provider?: string; voice?: string } | null;
      // The station Fallback voice, read only to name the last link of the
      // persona editor's rescue chain. Absent from an older controller.
      fallback?: { enabled?: boolean; engine?: string; voice?: string } | null;
    };
  };
  defaults?: { djPrompt?: string };
  skills?: { catalog?: SkillCatalogEntry[] };
  tts?: {
    kokoroVoices?: string[];
    kokoroVoiceLanguages?: Record<string, string>;
    kokoroLangs?: string[];
    piperVoices?: string[];
    chatterboxVoices?: string[];
    // `voiceDir` is the new shared name (issue #213). `chatterboxVoiceDir` is
    // kept as an alias so the UI keeps working against older controllers.
    voiceDir?: string;
    chatterboxVoiceDir?: string;
    pocketTtsVoices?: VoiceOption[];
    pocketTtsCustomVoices?: string[];
    available?: EngineAvailability;
    cloudProviders?: string[];
  };
  env?: Record<string, unknown>;
}

// GET /personas/community; mirrors the controller's CommunityPersona
// (personas/community.ts). "Already in the roster" is computed client-side by name
// match, since the panel holds the roster anyway.
export interface CommunityPersona {
  slug: string;
  displayName: string;
  tagline?: string;
  soul: string;
  frequency: 'silent' | 'quiet' | 'moderate' | 'chatty' | 'aggressive';
  scriptLength: 'one-liner' | 'concise' | 'extended' | 'storyteller';
  djMode: boolean;
  linkStyle?: 'natural' | 'announce';
  humour?: number;
  localColour?: number;
  warmth?: number;
  language?: string;
  submittedBy?: string;  // GitHub login of the contributor who submitted it
  dateAdded?: string;    // ISO date (YYYY-MM-DD) it first entered the catalog
  dateModified?: string; // ISO date (YYYY-MM-DD) of the last catalog change
}
