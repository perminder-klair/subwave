'use client';

import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { m } from 'motion/react';
import { notify, errorMessage } from '../../../lib/notify';
import { adminResponse } from '../../../lib/admin-query';
import { cn } from '../../../lib/cn';
import type { StationLocale } from '../../../lib/format';
import type { EngineAvailability } from '../tts/engineMeta';
import { Play } from 'lucide-react';
import { Btn, Eyebrow, Metric } from '../ui';
import { useSectionChrome, useReportDirty } from './section-chrome';
import { ownsErrorPath } from './form-diff';
import { Button } from '../../ui/button';
import { FieldError } from '../../ui/field';
import type { TransitionEffect, JingleRotateOwner, JinglePlacement, GeminiSafety, TaggerAutoSettings } from '../../../lib/schemas.generated';
import { LLM_PROVIDER_CATALOG } from '../../../lib/schemas.generated';
export type { TransitionEffect } from '../../../lib/schemas.generated';

export const KEY_HINTS: Record<string, string> = {
  // The LLM providers' key fields, from the provider catalogue.
  ...Object.fromEntries(
    LLM_PROVIDER_CATALOG.flatMap(p => (p.envVar && p.keyPlaceholder ? [[p.envVar, p.keyPlaceholder]] : [])),
  ),
  ELEVENLABS_API_KEY: 'el_...',
  // Fish keys have no documented prefix — point at where to mint one instead.
  FISH_API_KEY: 'key from fish.audio/app/api-keys',
  EMBEDDING_API_KEY: 'optional — defaults to the same provider’s chat key',
};

export interface WeatherCfg {
  lat: string;
  lng: string;
  locationName: string;
  /** Broad place the DJ names on air, e.g. "the Peak District". Empty = fall
   *  back to locationName. Kept separate so the forecast can read an exact
   *  point without the station broadcasting it. */
  onAirLocation: string;
  units: 'metric' | 'imperial';
}

export interface CloudTtsCfg {
  enabled: boolean;
  provider: string;
  model: string;
  voice: string;
  baseUrl: string;
  // ElevenLabs voice_settings (issue #696). Read + saved regardless of provider so
  // switching preserves the tuning; only surfaced when provider === 'elevenlabs'.
  voiceStability: number;
  voiceStyle: number;
  voiceSimilarityBoost: number;
  voiceUseSpeakerBoost: boolean;
  // Fish Audio S2.1 controls. Persisted across provider switches, surfaced and
  // sent only when provider === 'fish-audio'.
  temperature: number;
  topP: number;
  latency: 'low' | 'normal' | 'balanced';
  // Free-form extra request-body fields for openai-compatible servers (issue
  // #1317) — Chatterbox's temperature/seed/exaggeration and friends. Kept as
  // text on both sides; the controller coerces each value to its JSON type at
  // send time (settings/compat-params.ts).
  compatParams: { key: string; value: string }[];
  // openai-compatible only: send each DJ's language as an ISO `language` field.
  // Absent reads as off, matching the controller's load().
  compatSendLanguage: boolean;
}

export interface TtsFallbackForm {
  enabled: boolean;
  engine: string;
  voice: string;
  cloudProvider: string;
  pocketTtsProfile?: string;
  pocketTtsLang?: string;
}

export interface TtsForm {
  // false = music only: no script is generated at all. Jingles are unaffected
  // (jingleRatio owns those) and manual segment triggers still fire.
  enabled: boolean;
  voiceLevelling: boolean;
  defaultEngine: string;
  // Operator-chosen rescue voice. When on, this engine AND voice speaks for a
  // persona whose own engine is unavailable or fails mid-render, ahead of the
  // hardcoded defaultEngine → piper → kokoro floor behind it.
  fallback: TtsFallbackForm;
  kokoro: { voice: string };
  chatterbox: { referenceVoice: string };
  pocketTts: { voice: string; lang: string; profile: string };
  // libraryLanguage is the voice-library BROWSER default, not a voice constraint
  // and never sent to the engine — see the Gemini panel's hint.
  gemini: { model: string; voice: string; pronunciation: string; libraryLanguage: string };
  cloud: CloudTtsCfg;
  remote: { url: string };
  // Keyed by engine id (note the hyphen in `pocket-tts`). Always carries all 6
  // known engines; 0 = unity.
  gainDb: Record<string, number>;
  // Always carries all 6 known engines; 1.0 = unity. Piper, Kokoro, Cloud and
  // Remote honour it; Chatterbox/PocketTTS leave it inert.
  speed: Record<string, number>;
  // find→replace pairs applied to every spoken line before any engine reads it.
  corrections: { from: string; to: string }[];
}

/**
 * One row of the custom-header editor (#1618). A LIST, not a map, because the
 * editor has to hold a half-typed row — a map keyed by name loses the row the
 * moment the name is blank or collides with another, which is every second
 * keystroke while the operator types one. It is collapsed to the map the
 * controller stores at save time.
 *
 * `value` may be the literal `'set'`: that is what GET /settings returns for a
 * header already on file, and posting it back keeps the stored value.
 */
export interface LlmHeaderRow {
  name: string;
  value: string;
}

/**
 * Editor rows -> the map the controller stores. A row with no name is a row
 * still being typed and is dropped rather than sent; a LATER row wins a name
 * collision, matching what the operator sees last in the list.
 */
export function headerMap(rows: LlmHeaderRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    const name = (r.name || '').trim();
    if (!name) continue;
    out[name] = (r.value || '').trim();
  }
  return out;
}

export interface LlmFallbackForm {
  enabled: boolean;
  provider: string;
  model: string;
  ollamaUrl: string;
  numCtx: number;
  repeatPenalty: number;
  providerBaseUrls: Record<string, string>;
  headers: LlmHeaderRow[];
  // Extra request-body fields (#2296), per leg like headers.
  bodyParams: { key: string; value: string }[];
  toolCallBodyParams: { key: string; value: string }[];
  compatibleMode: 'local' | 'hosted' | 'auto';
  reasoning: boolean;
  // The level On asks for, per leg (#2296); read only where the leg can express one.
  reasoningEffort: 'default' | 'low' | 'medium' | 'high';
  // Per-call models (CallModelsTable), read while callRouting is on; a
  // swap moves both between the legs.
  callRouting: boolean;
  callModels: Record<string, string>;
  // Per-leg, like the primary's: a swap moves it between the legs.
  toolChoice: string;
  discoverySteps: number;
  geminiSafety: GeminiSafety;
}

export interface CompatDetectionView {
  mode: 'local' | 'hosted' | null;
  server: string | null;
  evidence: string;
}

export interface LlmForm {
  provider: string;
  model: string;
  ollamaUrl: string;
  numCtx: number;
  repeatPenalty: number;
  providerBaseUrls: Record<string, string>;
  headers: LlmHeaderRow[];
  bodyParams: { key: string; value: string }[];
  toolCallBodyParams: { key: string; value: string }[];
  compatibleMode: 'local' | 'hosted' | 'auto';
  reasoning: boolean;
  // The level On asks for, per leg (#2296); read only where the leg can express one.
  reasoningEffort: 'default' | 'low' | 'medium' | 'high';
  // Per-call models, read while callRouting is on.
  callRouting: boolean;
  callModels: Record<string, string>;
  toolChoice: string;
  pickerAgent: boolean;
  trackSelection: 'agentic' | 'shortlist';
  shortlistPasses: number;
  shortlistSearchPreparation: boolean;
  guestMusicalLeanings: boolean;
  requestMatching: 'agentic' | 'direct';
  segmentRuntime: 'agentic' | 'direct';
  noRepeatWindow: string;
  artistVarietyWindow: string;
  genreVarietyWindow: string;
  requestWebResolve: boolean;
  agentTimeoutMs: number;
  pauseWhenEmpty: boolean;
  dailyTokenCap: number;
  budgetSoftPct: number;
  exemptRequests: boolean;
  maxOutputTokens: number;
  // 0 = auto (follow the provider capability table); 1-5 overrides it.
  discoverySteps: number;
  // HARM_CATEGORY thresholds for the native `google` leg. Checked = block.
  geminiSafety: GeminiSafety;
  fallback: LlmFallbackForm;
}

export interface SearchForm {
  provider: string;
  apiKey: string;
  baseUrl: string;
  /** Optional comma-separated SearXNG engine pin (#1353); '' = instance default. */
  searxngEngines: string;
}

export interface EmbeddingEnrichmentForm {
  /** null is auto: on when a Last.fm key is set (lastfm.lastfmEnrichEnabled). */
  lastfmTags: boolean | null;
  lastfmTrackTags: boolean;
  /** Discogs album genres and styles (opt-in, needs DISCOGS_TOKEN). */
  discogsTags: boolean;
  lyrics: boolean;
  /** Days before a not-found original year is asked again; '0' = never. */
  originalYearRetryDays: string;
}

/** Energy from the measured audio (music/propagated-energy.ts); fillEmpty is on by default, overruleLlm opt-in. */
export interface AudioEnergyForm {
  fillEmpty: boolean;
  overruleLlm: boolean;
}

export interface EmbeddingForm {
  enabled: boolean;
  provider: string;          // empty → follow llm.provider
  model: string;             // empty → sensible default per provider
  providerBaseUrls: Record<string, string>; // per-provider embedding server URLs; empty → inherit llm
  headers: LlmHeaderRow[];
  ollamaUrl: string;         // dedicated embedding server URL (ollama); empty → inherit llm
  seedCount: string;         // '0' = auto
  knnNeighbours: string;
  moodVoteThreshold: string;
  confidenceThreshold: string;
  maxActiveLearningRounds: string;
  audioFusionWeight: string; // '0' = text-only vote (fusion off)
  audioEnergy: AudioEnergyForm;
  batchSize: string;         // '5', '10', or '25'
  enrichment: EmbeddingEnrichmentForm;
}

export interface ScrobbleLastfmForm {
  enabled: boolean;
  apiKey: string;
  apiSecret: string;
  sessionKey: string;
  username: string;
}

export interface ScrobbleListenbrainzForm {
  enabled: boolean;
  userToken: string;
  username: string;
  baseUrl: string;
}

/** Navidrome play reporting (#1298). No credentials of its own — the station's
 *  existing Navidrome connection is what it scrobbles through. */
export interface ScrobbleNavidromeForm {
  enabled: boolean;
}

export interface ScrobbleForm {
  lastfm: ScrobbleLastfmForm;
  listenbrainz: ScrobbleListenbrainzForm;
  navidrome: ScrobbleNavidromeForm;
}

/** Listener likes (#991) — heart button + Navidrome star + DJ influence. */
// Track-selection windows read by BOTH pick paths. A separate top-level
// settings key from `llm` because the album cooldown is not LLM config — the
// stateless pool picker enforces it too.
export interface PickerForm {
  // Hours, as typed. 0/'' = off.
  albumHours: string;
  // Seconds, as typed. 0/'' = off (the shipped default). A show's own
  // minTrackLengthSeconds overrides this; listener requests are exempt.
  minTrackLengthSeconds: string;
}

export interface LikesForm {
  enabled: boolean;
  starInNavidrome: boolean;
  influenceDj: boolean;
  maxTracks: string;
  windowDays: string;
}

/** The listener Lyrics panel — `settings.lyrics`. */
export interface LyricsForm {
  enabled: boolean;
  /** Look up synced lyrics on LRCLIB for tracks the music server has untimed. */
  lrclib: boolean;
}

export interface ArchiveForm {
  enabled: boolean;
  bitrate: string;
  retentionDays: string;
}

export interface StreamForm {
  opusEnabled: boolean;
  opusBitrate: string;
  flacEnabled: boolean;
  aacEnabled: boolean;
  aacBitrate: string;
  bitrate: string;
  bufferSeconds: string;
  idleWhenEmpty: boolean;
  idleAfterMinutes: string;
  maxListeners: string;
  countryHeader: string;
  geoipDbPath: string;
}

export type LoudnessSource = 'replaygain-then-measured' | 'replaygain' | 'measured';

export interface LoudnessForm {
  targetLufs: string;
  maxBoostDb: string;
  source: LoudnessSource;
}

export interface TransitionsForm {
  stemsEnabled: boolean;
  pairDrain: boolean;   // hold picks until the successor is known (#749 fix); every stem transition needs it
  stemsStyle: 'legacy' | 'new-style';
  cacheNewStyleStems: boolean;
  newStyleStemBlends: boolean;
  newStyleTempoMatch: boolean;  // stretch a Stem Blend's outgoing side onto the incoming tempo
  newStyleStemBeats: boolean;
  stemBlends: boolean;  // pre-rendered Legacy stem-blend seams (uses the stem cache)
  pickTimeStems: boolean;  // separate a held pick's missing stems while it waits (#2197)
  equalPowerCrossfade: boolean;  // plain crossfade curve: false = linear, true = equal-power (mixer restart)
  fadeAudibleEnd: boolean;  // cut a fade ending at its audible end (controller cue point, no restart)
  fadeAudibleEndDb: string; // dB under the track's loudness where a fade stops being audible (15..35)
  tailFromCurve: boolean;   // read the ending's levels off the whole-file loudness curve (no restart)
  stemCache: boolean;   // settings.audio.stemCache — persist Demucs stems during analysis
  beatGridPickTimeDevice: 'cpu' | 'gpu';
  stemCacheGb: string;  // settings.audio.stemCacheGb — byte budget the LRU sweep enforces
  /** settings.transitions.effects — which gestures the DJ may reach for. Always
   *  fully populated in the form; an absent stored field loads as `true`. */
  effects: Record<TransitionEffect, boolean>;
}

export interface PrivacyForm {
  privatePlayer: boolean;
  listenerAuth: boolean;
  /** Round-trips the 'set' redaction sentinel when saved and untouched.
   *  One shared secret behind both locks above. */
  password: string;
  /** Disclosure, not a lock: publish every persona's soul on the roster-wide
   *  public reads (/schedule, /personas). Takes no part in the password rule. */
  publishPersonaSouls: boolean;
}

export interface AlexaForm {
  enabled: boolean;
  skillId: string;
}

/** Every field applies live and the controller clamps on save, so the UI doesn't
 *  need to. Numbers are held as strings and parsed on save (the weather lat/lng
 *  idiom). */
export interface RequestsForm {
  enabled: boolean;
  maxPending: string;
  cooldownSec: string;
  perIpHourlyCap: string;
  globalHourlyCap: string;
  repeatCooldownMin: string;
  onePendingPerIp: boolean;
}

export interface SilenceTrimForm {
  enabled: boolean;
  minGapMs: string;
}

// settings.ducking — the two smooth_add depths radio.liq reads at mixer
// startup. Strings like every other number box: a blank input must reach
// saveBlock as a field error, not as 0 (which is a full mute under the DJ).
export interface DuckingForm {
  voice: string;
  intro: string;
}

export interface DjBehaviourForm {
  showWelcome: boolean;
  previewNextShow: boolean;
  sameHostAcknowledgement: boolean;
  /** Keep the music ducked for the whole multi-voice exchange instead of
   *  letting it lift between speakers. */
  holdDuckBetweenSpeakers: boolean;
  extendedSleeveNotes: boolean;
  releaseYearMentions: 'regular' | 'occasional' | 'rare';
  recapLimit: string;
  recapMinutes: string;
  recapChars: string;
}

/** The controller returns persisted numeric values; the editor keeps them as
 *  strings so a temporarily blank number input survives until Save. */
export interface DjBehaviourValues {
  showWelcome?: boolean;
  previewNextShow?: boolean;
  sameHostAcknowledgement?: boolean;
  holdDuckBetweenSpeakers?: boolean;
  extendedSleeveNotes?: boolean;
  releaseYearMentions?: 'regular' | 'occasional' | 'rare';
  recapLimit?: number;
  recapMinutes?: number;
  recapChars?: number;
}

export interface FormState {
  crossfadeDuration: string;
  ducking: DuckingForm;
  maxTrackSeconds: string;
  maxTrackLengthMode: 'cut' | 'exclude';
  /** Station default for the show-boundary fade (#1574). A show's own
   *  tri-state overrides it; this level is only ever on or off. */
  fadeAtShowEnd: boolean;
  silenceTrim: SilenceTrimForm;
  transitions: TransitionsForm;
  archive: ArchiveForm;
  stream: StreamForm;
  loudness: LoudnessForm;
  station: string;
  stationDescription: string;
  timezone: string;
  locale: StationLocale;
  kokoroLang: string;
  /** Talk placement switch — every scheduled segment waits for the next track
   *  boundary. Flat, like djSpeakClock, and owned by DJ behaviour. */
  djTalkOnlyBetweenTracks: boolean;
  /** Station-wide minimum length before a show may use pause-and-talk. */
  pauseTalkMinSeconds: string;
  /** Minutes a Manual station may sit with no DJ track queued before it goes
   *  back to Auto (S19). Never off: 1 to 120. */
  autoReturn: { minutes: string };
  /** The live mic (S20): a paired console's DJ on air between tracks. Off by
   *  default; turning it on restarts the mixer. The limit is never off. */
  mic: { enabled: boolean; maxSeconds: string };
  djBehaviour: DjBehaviourForm;
  weather: WeatherCfg;
  tts: TtsForm;
  llm: LlmForm;
  picker: PickerForm;
  search: SearchForm;
  embedding: EmbeddingForm;
  scrobble: ScrobbleForm;
  privacy: PrivacyForm;
  alexa: AlexaForm;
  likes: LikesForm;
  lyrics: LyricsForm;
  requests: RequestsForm;
}

export interface JingleEntry {
  filename: string;
  text?: string;
  size?: number;
  createdAt?: string;
  builtin?: boolean;
  source?: string;
}

export interface SettingsData {
  values?: {
    jingleRatio?: number;
    jinglePlacement?: JinglePlacement;
    /** Who counts the tracks between jingles (#1619). Absent on an older
     *  controller, which is the same thing as 'mixer'. The union comes from the
     *  mirrored schema rather than being respelled here, so a value added to it
     *  reaches this form. */
    jingleRotate?: JingleRotateOwner;
    crossfadeDuration?: number;
    ducking?: { voice?: number; intro?: number };
    maxTrackSeconds?: number;
    maxTrackLengthMode?: 'cut' | 'exclude';
    minTrackSeconds?: number;
    archive?: { enabled?: boolean; bitrate?: number; retentionDays?: number };
    /** Scheduled backups (#1570). No FormState entry and no settings section —
     *  the schedule is edited from the Backup panel, beside Export/Restore, and
     *  posts `{ backups }` through the same POST /settings chokepoint. */
    backups?: { cadence?: string; keep?: number };
    /** Scheduled tagging (#2282), edited on the Library Tagger's Run tab and
     *  posted as `{ tagger: { auto } }`. Absent on an older controller. */
    tagger?: { auto?: TaggerAutoSettings };
    transitions?: {
      stemsEnabled?: boolean;
      pairDrain?: boolean;
      stemsStyle?: 'legacy' | 'new-style';
      cacheNewStyleStems?: boolean;
      newStyleStemBlends?: boolean;
      newStyleTempoMatch?: boolean;
      newStyleStemBeats?: boolean;
      stemBlends?: boolean;
      pickTimeStems?: boolean;
      equalPowerCrossfade?: boolean;
      fadeAudibleEnd?: boolean;
      fadeAudibleEndDb?: number;
      tailFromCurve?: boolean;
      effects?: Partial<Record<TransitionEffect, boolean>>;
    };
    audio?: {
      wholeTrackBeatGrids?: boolean;
      embeddings?: boolean;
      vocalActivity?: boolean;
      stemCache?: boolean;
      stemCacheGb?: number;
      beatGridPickTimeDevice?: 'cpu' | 'gpu';
      analyzeQuietOnly?: boolean;
    };
    stream?: {
      opusEnabled?: boolean;
      opusBitrate?: number;
      flacEnabled?: boolean;
      aacEnabled?: boolean;
      aacBitrate?: number;
      bitrate?: number;
      bufferSeconds?: number;
      idleWhenEmpty?: boolean;
      idleAfterMinutes?: number;
      maxListeners?: number;
      countryHeader?: string;
      geoipDbPath?: string;
    };
    loudness?: { targetLufs?: number; maxBoostDb?: number; source?: LoudnessSource };
    silenceTrim?: { enabled?: boolean; minGapMs?: number };
    /** Absent on a settings.json predating the key — false, like the
     *  controller's own coercion. */
    fadeAtShowEnd?: boolean;
    /** Shortest playable track a boundary cut can arm on (seconds), served by
     *  the controller so the hint cannot drift from the drain's own floors. */
    boundaryFadeMinTrackSeconds?: number;
    station?: string;
    stationDescription?: string;
    timezone?: string;
    locale?: StationLocale;
    /** Absent on a settings.json predating the key — read it as false, which is
     *  what the controller's own coercion does. */
    djTalkOnlyBetweenTracks?: boolean;
    pauseTalkMinSeconds?: number;
    djBehaviour?: DjBehaviourValues;
    /** Absent on a settings.json predating the key — the controller's own
     *  coercion reads it as the 5-minute default. */
    handover?: { offsetMinutes?: number };
    /** Absent from a controller older than S19: the form reads it as 10. */
    autoReturn?: { minutes?: number };
    /** Absent from a controller older than S20: the form reads it as off. */
    mic?: { enabled?: boolean; maxSeconds?: number };
    theme?: { active?: string };
    weather?: {
      lat?: number;
      lng?: number;
      locationName?: string;
      onAirLocation?: string;
      units?: 'metric' | 'imperial';
    };
    tts?: {
      enabled?: boolean;
      voiceLevelling?: boolean;
      defaultEngine?: string;
      fallback?: Partial<TtsFallbackForm>;
      kokoro?: { voice?: string; lang?: string };
      chatterbox?: { referenceVoice?: string };
      pocketTts?: { voice?: string; lang?: string; profile?: string };
      gemini?: { model?: string; voice?: string; pronunciation?: string; libraryLanguage?: string };
      // The saved shape also carries the redacted key sentinels ('set' when a
      // key is on file, '' otherwise) — GET /settings never returns raw keys.
      cloud?: Partial<CloudTtsCfg> & { apiKey?: string; compatApiKey?: string };
      remote?: { url?: string };
      gainDb?: Record<string, number>;
      speed?: Record<string, number>;
      corrections?: { from?: string; to?: string }[];
    };
    // The wire shape diverges from the form in one place: the controller stores
    // and returns `headers` as a MAP (values redacted to 'set'), while the
    // editor holds an ordered row list so a half-typed row survives.
    llm?: Omit<Partial<LlmForm>, 'headers' | 'fallback'> & {
      headers?: Record<string, string>;
      fallback?: Omit<Partial<LlmFallbackForm>, 'headers'> & {
        headers?: Record<string, string>;
      };
    };
    search?: Partial<SearchForm>;
    embedding?: {
      enabled?: boolean;
      provider?: string;
      model?: string;
      headers?: Record<string, string>;
      baseUrl?: string;
      ollamaUrl?: string;
      seedCount?: number;
      knnNeighbours?: number;
      moodVoteThreshold?: number;
      confidenceThreshold?: number;
      maxActiveLearningRounds?: number;
      audioFusionWeight?: number;
      audioEnergy?: Partial<AudioEnergyForm>;
      batchSize?: number;
      enrichment?: Partial<Omit<EmbeddingEnrichmentForm, 'originalYearRetryDays'>> & { originalYearRetryDays?: number };
    };
    sfx?: { enabled?: boolean };
    beds?: { enabled?: boolean; requestIntros?: boolean; thresholdSec?: number; crossSec?: number; tailSec?: number };
    ui?: { boothBuddy?: boolean; skin?: string; tuneInOverlay?: boolean };
    privacy?: {
      privatePlayer?: boolean;
      listenerAuth?: boolean;
      password?: string;
      publishPersonaSouls?: boolean;
    };
    alexa?: {
      enabled?: boolean;
      skillId?: string;
    };
    requests?: {
      enabled?: boolean;
      maxPending?: number;
      globalHourlyCap?: number;
      repeatCooldownMin?: number;
      cooldownSec?: number;
      perIpHourlyCap?: number;
      onePendingPerIp?: boolean;
    };
    scrobble?: {
      lastfm?: Partial<ScrobbleLastfmForm>;
      listenbrainz?: Partial<ScrobbleListenbrainzForm>;
      navidrome?: Partial<ScrobbleNavidromeForm>;
    };
    picker?: {
      albumHours?: number;
      minTrackLengthSeconds?: number;
    };
    likes?: {
      enabled?: boolean;
      starInNavidrome?: boolean;
      influenceDj?: boolean;
      maxTracks?: number;
      windowDays?: number;
    };
    lyrics?: {
      enabled?: boolean;
      lrclib?: boolean;
    };
  };
  tts?: {
    engines?: string[];
    available?: EngineAvailability;
    kokoroVoices?: string[];
    kokoroVoiceLanguages?: Record<string, string>;
    kokoroLangs?: string[];
    chatterboxVoices?: string[];
    // `voiceDir` is the new shared name (issue #213). `chatterboxVoiceDir` is
    // kept as an alias so the UI keeps working against older controllers.
    voiceDir?: string;
    chatterboxVoiceDir?: string;
    pocketTtsVoices?: Array<{ id: string; label: string }>;
    pocketTtsLanguages?: Array<{ id: string; label: string }>;
    pocketTtsCommunityLanguages?: Array<{ id: string; label: string }>;
    pocketTtsVoiceLanguages?: Record<string, string>;
    pocketTtsCustomVoices?: string[];
    pocketTtsMultilingualEnabled?: boolean;
    pocketTtsProfile?: string;
    pocketTtsGatedSourceVoices?: string[];
    cloudProviders?: string[];
  };
  llm?: {
    providers?: string[];
    active?: string;
    // What an `auto` connection mode resolved to, per leg; null until probed.
    compatDetection?: {
      primary?: CompatDetectionView | null;
      fallback?: CompatDetectionView | null;
    };
  };
  embedding?: {
    providers?: string[];
  };
  search?: {
    providers?: string[];
    // Where the key a Keenable search sends comes from; null when it runs keyless.
    keenableKeySource?: 'settings' | 'env' | null;
    // Where the key a Firecrawl search sends comes from; null when the slot holds
    // none, or holds another provider's, which searches refuse.
    firecrawlKeySource?: 'settings' | 'env' | null;
    // The keyed providers (Tavily, Brave, Firecrawl, Outcrawl, SpecStream) whose searches would refuse
    // the key on file, because it is another provider's. Empty with no key.
    keyRefusedBy?: string[];
  };
  defaults?: {
    search?: Partial<SearchForm>;
    locale?: StationLocale;
  };
  jingles?: JingleEntry[];
  libraryStats?: {
    total?: number;
    withEmbedding?: number;
    // The model the text index was built with ("provider:model") + its dim; null
    // when never embedded. Drives the chat-provider-switch warning in LlmSection.
    embeddingMeta?: { model: string; dim: number } | null;
  };
  tagger?: { running?: boolean };
  /** The scheduled run's own record (#2282); null when it could not be read. */
  taggerSchedule?: TaggerScheduleView | null;
  env?: Record<string, unknown>;
  // passSet only — the password value never reaches the browser. Env flags are
  // per-field: url can be env-managed while user/pass come from the wizard.
  navidrome?: {
    url?: string;
    user?: string;
    passSet?: boolean;
    env?: { url?: boolean; user?: boolean; pass?: boolean };
  };
  // Which backend the station plays from (#692); chosen in Admin → Music source.
  musicMode?: 'navidrome' | 'router';
  streamOnAir?: boolean;
  // What timezone '' (Auto) resolves to — the controller's own zone.
  serverTimezone?: string;
}

/** GET /settings `taggerSchedule`: controller/src/broadcast/tag-schedule.ts
 *  TagScheduleView. `waiting` is a hold standing today (quiet times, a run
 *  already going, a Navidrome scan). */
export interface TaggerScheduleView {
  lastDay: string | null;
  startedAt: string | null;
  outcome: 'running' | 'ok' | 'failed' | 'stopped' | 'held' | 'skipped' | 'missed' | 'interrupted' | null;
  detail: string | null;
  at: string | null;
  runLogId: string | null;
  /** The baseline the running run's clean finish raises to. */
  raiseTo: number | null;
  /** The new-music baseline the schedule compares Navidrome's count with. */
  walkedCount: number | null;
  /** When a save last turned the schedule on or moved its time. */
  armedAt: string | null;
  waiting: string | null;
}

export type Patch = Record<string, unknown>;
export type SaveSettings = (patch: Patch) => Promise<boolean>;

export type FormUpdater = (updater: (f: FormState) => FormState) => void;

/**
 * Server-side validation errors from the last `/settings` save, keyed by the
 * controller's dotted path ('beds.crossSec', 'personas.0.name').
 *
 * There is deliberately NO client-side pre-flight for these: the registry that
 * maps a settings key to its schema is not a schema module, so it isn't in the
 * mirror, and rebuilding that map in the browser would be exactly the drift the
 * mirror exists to prevent.
 */
export type SettingsFieldErrors = Record<string, string>;

/**
 * The red "… now" block that opens a section's main card: what the station is
 * running right now, from the SAVED config, so an unsaved edit below it never
 * reads as live. LLM provider, TTS voice and Music selection all lead with one.
 */
export function NowBanner({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 border border-[var(--accent)] bg-[var(--ink-softer)] p-3">
      <span className="mt-1 size-1.5 flex-none rounded-full bg-vermilion" />
      <div className="grid min-w-0 gap-0.5">
        <span className="text-[11px] font-bold tracking-[0.12em] text-vermilion uppercase">{label}</span>
        <span className="text-[14px] leading-[1.5] text-muted">{children}</span>
      </div>
    </div>
  );
}

export interface SectionProps {
  data: SettingsData;
  form: FormState;
  setForm: FormUpdater;
  busy: boolean;
  saveSettings: SaveSettings;
  fieldErrors: SettingsFieldErrors;
}

/**
 * One settings input's server error, or nothing. Wraps the same vendored
 * `FieldError` the react-hook-form-bound panels use, so a message looks and
 * announces identically whichever admin form the operator is on. `path` is the
 * controller's dotted key, named at the call site so a rename on either side is
 * visible.
 */
export function SettingsFieldError({
  path,
  errors,
  id,
}: {
  path: string;
  errors: SettingsFieldErrors;
  id?: string;
}) {
  const message = errors[path];
  if (!message) return null;
  return <FieldError id={id} errors={[{ message }]} />;
}

/**
 * ARIA for one settings input, following the same id conventions as
 * lib/form.ts's `fieldAria`. These sections can't use that directly: each
 * control owns its own save button posting a one-key patch, so there is no
 * single submit to bind a form to.
 */
export function settingsFieldAria(baseId: string, message?: string) {
  const invalid = !!message;
  return {
    invalid,
    message,
    labelProps: { htmlFor: baseId },
    controlProps: {
      id: baseId,
      // Absent rather than aria-invalid="false" — the attribute only carries
      // meaning when set.
      'aria-invalid': invalid || undefined,
      // Reference the id only when it is really in the DOM: a dangling
      // aria-describedby is handled inconsistently across screen readers.
      'aria-describedby': invalid ? `${baseId}-error` : undefined,
    },
    errorProps: { id: `${baseId}-error` },
  } as const;
}

interface MetricSpec {
  n: ReactNode;
  l: ReactNode;
  accent?: boolean;
}

interface SectionHeaderProps {
  eyebrow: ReactNode;
  title: ReactNode;
  sub: ReactNode;
  metrics?: MetricSpec[];
  manualHref?: string;
  manualLabel?: ReactNode;
  actions?: ReactNode;
}

export function SectionHeader({ eyebrow, title, sub, metrics, manualHref, manualLabel, actions }: SectionHeaderProps) {
  const hasMetrics = !!(metrics && metrics.length > 0);
  const hasBar = hasMetrics || !!manualHref || !!actions;
  return (
    <section className="card">
      <div className={cn('p-4', hasBar && 'border-b border-ink')}>
        <Eyebrow className="text-vermilion">{eyebrow}</Eyebrow>
        <div className="mt-1.5 text-[22px] font-extrabold tracking-[-0.02em]">
          {title}
        </div>
        <div className="mt-1.5 max-w-[600px] text-[14px] leading-[1.55] text-muted">
          {sub}
        </div>
        {manualHref && !hasBar && (
          <a
            href={manualHref}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-block text-[12px] font-bold text-vermilion underline decoration-[1.5px] underline-offset-2"
          >
            {manualLabel || 'Read this in the manual'} ↗
          </a>
        )}
      </div>
      {hasBar && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 bg-bar p-3.5">
          {metrics?.map((met, i) => <Metric key={i} n={met.n} l={met.l} accent={met.accent} />)}
          {(manualHref || actions) && (
            <div className="ml-auto flex items-center gap-3">
              {manualHref && (
                <a
                  href={manualHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[12px] font-bold text-vermilion underline decoration-[1.5px] underline-offset-2"
                >
                  {manualLabel || 'Read this in the manual'} ↗
                </a>
              )}
              {actions}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

interface SaveBarProps {
  note: ReactNode;
  busy: boolean;
  onSave: () => void;
  saveLabel: ReactNode;
  /** Server errors from the last save, keyed by dotted path. */
  errors?: SettingsFieldErrors;
  /** The top-level settings keys this bar's save owns, e.g. ['search']. */
  ownedKeys?: readonly string[];
  /**
   * Whether this save has anything to commit — ONLY for a section whose
   * editable state does not live in FormState (see `SectionSpec.formKeys`).
   * Everyone else leaves it undefined and the panel diffs the form itself.
   */
  dirty?: boolean;
}

export function ownedFieldErrors(
  errors: SettingsFieldErrors | undefined,
  ownedKeys: readonly string[] | undefined,
): Array<[string, string]> {
  if (!errors || !ownedKeys?.length) return [];
  // Through the aliases: a form key can save under another name (the stem
  // cache lives under `transitions` and saves to `audio.*`).
  return Object.entries(errors).filter(([path]) => ownsErrorPath(ownedKeys, path));
}

/** Portal section-owned saves into the sticky bar to retain their closures and field-error scope.
 * Clean sections have no portal target, so keep Test and other non-save actions in their cards. */
export function SaveBar({ note, busy, onSave, saveLabel, errors, ownedKeys, dirty }: SaveBarProps) {
  const { saveSlot } = useSectionChrome();
  // Only a section whose state does not ride FormState passes `dirty`; for the
  // rest the panel already diffs the form against its saved baseline.
  useReportDirty(dirty);
  const owned = ownedFieldErrors(errors, ownedKeys);
  if (!saveSlot) return null;
  return createPortal(
    <div className="flex flex-wrap items-center gap-3 border-t border-[var(--separator-soft)] pt-2.5 first:border-0 first:pt-0">
      {owned.length > 0 && (
        // Full width so it sits on its own row above the note/button cluster,
        // which is where a wrapped flex child lands anyway.
        <div className="order-first w-full">
          {owned.map(([path, message]) => (
            <FieldError key={path} errors={[{ message }]} />
          ))}
        </div>
      )}
      <span className="min-w-0 flex-1 text-[12px] leading-[1.5] break-words text-muted">{note}</span>
      <span className="ml-auto flex w-full gap-2 sm:w-auto">
        {/* whileTap makes motion give the span tabIndex 0 unless one is set,
            which would put a dead Tab stop before Save. */}
        <m.span whileTap={{ scale: 0.97 }} tabIndex={-1} className="inline-flex flex-1 sm:flex-none">
          <Btn tone="accent" onClick={onSave} disabled={busy} className="w-full sm:w-auto">{saveLabel}</Btn>
        </m.span>
      </span>
    </div>,
    saveSlot,
  );
}

interface KeyStatusProps {
  envVar: string;
  present: boolean;
  /** Replaces the stock sentence, for a provider where neither "ready to use" nor "not set" fits. */
  detail?: ReactNode;
}

export function KeyStatus({ envVar, present, detail }: KeyStatusProps) {
  const toneClass = present
    ? 'border-[var(--accent)] text-[color:var(--accent)]'
    : 'border-[var(--danger)] text-[var(--danger)]';
  return (
    <div
      className={cn(
        'field mt-3.5 flex items-start gap-2.5 border bg-[var(--ink-softer)] p-3',
        toneClass,
      )}
    >
      <span
        className={cn(
          'mt-1 size-1.5 flex-none rounded-full',
          present ? 'bg-[var(--accent)]' : 'bg-[var(--danger)]',
        )}
      />
      <div className="grid gap-0.5">
        <span className={cn('text-[11px] font-bold tracking-[0.12em] uppercase', toneClass)}>
          {present ? 'API key found in environment' : 'API key missing'}
        </span>
        <span className="text-[14px] leading-[1.5] text-muted">
          {detail ?? (present ? (
            <>The controller has <code>{envVar}</code> set, so this provider is ready to use.</>
          ) : (
            <>
              <code>{envVar}</code> is not set. Paste the key in the field above and save,
              or set it in <code>.env</code> and restart.
            </>
          ))}
        </span>
      </div>
    </div>
  );
}

interface KeyTestResultProps {
  result: { ok: boolean; message: string; latencyMs: number };
}

export function KeyTestResult({ result }: KeyTestResultProps) {
  return (
    <div
      className={cn(
        // break-words: provider errors carry raw URLs / long ids.
        'mt-2 max-w-[560px] rounded border bg-[var(--ink-softer)] px-3 py-2 text-[11px] leading-[1.6] break-words',
        result.ok
          ? 'border-[var(--accent)] text-[color:var(--accent)]'
          : 'border-[var(--danger)] text-[var(--danger)]',
      )}
    >
      {result.ok
        ? `${result.message}${result.latencyMs > 0 ? ` · ${result.latencyMs}ms` : ''}`
        : result.message}
    </div>
  );
}

// Module-level "now previewing" handle so a second press anywhere on the
// admin page stops the first clip — no overlapping audio.
let currentPreview: { audio: HTMLAudioElement; url: string; stop: () => void } | null = null;

interface PreviewButtonProps {
  path: string;
  adminFetch: (path: string, init?: RequestInit) => Promise<Response>;
  label?: string;
}

// The audio behind /api/jingles/.../audio and /api/sfx/.../audio is admin-gated
// (HTTP Basic) and a plain <audio src> can't send the header — hence the
// adminFetch + Blob URL, revoked when playback ends.
export function PreviewButton({ path, adminFetch, label = 'Play' }: PreviewButtonProps) {
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle');

  useEffect(() => {
    return () => {
      // Unmounting mid-preview must not leak the audio element or the object URL.
      if (currentPreview && currentPreview.audio.dataset.owner === path) {
        currentPreview.stop();
      }
    };
  }, [path]);

  const onClick = async () => {
    if (state === 'playing') {
      currentPreview?.stop();
      return;
    }
    if (state === 'loading') return;
    setState('loading');
    try {
      // admin-query-imperative: protected-audio-preview
      const r = await adminResponse(adminFetch, path);
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.dataset.owner = path;
      const stop = () => {
        audio.pause();
        URL.revokeObjectURL(url);
        if (currentPreview?.audio === audio) currentPreview = null;
        setState('idle');
      };
      audio.addEventListener('ended', stop);
      audio.addEventListener('error', stop);
      currentPreview?.stop();
      currentPreview = { audio, url, stop };
      await audio.play();
      setState('playing');
    } catch (err) {
      notify.err(`Preview failed: ${errorMessage(err)}`);
      setState('idle');
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onClick}
      aria-label={state === 'playing' ? 'Stop preview' : label}
      title={state === 'playing' ? 'Stop preview' : 'Preview audio'}
    >
      {state === 'playing' ? (
        <span className="flex h-3.5 items-center gap-[2px]" aria-hidden>
          <span className="h-3 w-[2px] origin-bottom animate-[skin-eq_.7s_ease-in-out_infinite] bg-[var(--accent)]" />
          <span className="h-3 w-[2px] origin-bottom animate-[skin-eq_.7s_ease-in-out_.15s_infinite] bg-[var(--accent)]" />
          <span className="h-3 w-[2px] origin-bottom animate-[skin-eq_.7s_ease-in-out_.3s_infinite] bg-[var(--accent)]" />
        </span>
      ) : state === 'loading' ? (
        <span className="font-mono text-[13px] leading-none" aria-hidden>…</span>
      ) : (
        <Play className="fill-current" aria-hidden />
      )}
    </Button>
  );
}
