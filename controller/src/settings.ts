// Durable settings — overrides for values that have static defaults in code.
// Stored at <stateDir>/settings.json. Some apply live (weather location,
// DJ personas, shows); others require a Liquidsoap restart (jingle frequency,
// crossfade duration).
//
// This module is the public barrel for the settings layer. It owns the two
// operations that touch the settings file — load() (lenient, never throws, so a
// hand-edited settings.json can't wedge boot) and update() (strict, throws so
// the admin UI can show a real error) — and re-exports everything else from
// ./settings/:
//
//   vocab.ts       fixed value sets, bounds, seed data, pure coercers
//   defaults.ts    DEFAULTS + BOUNDS
//   store.ts       the loaded-settings cache and its accessors
//   normalize.ts   lenient load-path normalizers
//   validate.ts    strict update() validators
//   persona.ts     persona / show resolution and the prompt fragments
//   liquidsoap.ts  the liquidsoap_*.txt writers
//
// Import from './settings.js' — never from './settings/*' directly outside
// this directory, so the public surface stays one file.

import { readFile, unlink, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { STATE_DIR } from './config.js';
import { writeFileAtomic } from './util/atomic-file.js';
import { DEFAULT_THEME_ID, isValidThemeId, listThemes } from './themes.js';
import { isValidTimezone, setStationTimezone } from './time.js';
// The bitrate vocabularies are no longer read here — the archive/stream
// schemas own them (#1348). They stay in the re-export block below, which
// forwards straight from vocab.js, so the public surface is unchanged.
import {
  CHATTERBOX_VOICE_RE,
  GEMINI_TTS_MODELS,
  GEMINI_TTS_VOICES,
  DEFAULT_DJ_PROMPT_TEMPLATE,
  DJ_HOUSE_RULES_MAX,
  DJ_PROMPT_LIMIT,
  DjPromptEntry,
  EMBEDDING_API_KEY_MAX,
  FESTIVAL_DEFAULTS,
  KOKORO_LANGS,
  KOKORO_LANG_RE,
  KOKORO_VOICE_RE,
  LLM_PROVIDERS,
  LOUDNESS_SOURCES,
  LoudnessSource,
  MOOD_PERIODS,
  PERIOD_MOOD_DEFAULTS,
  POCKET_TTS_LANGUAGES,
  POCKET_TTS_LANGUAGE_RE,
  POCKET_TTS_VOICE_RE,
  SEARCH_PROVIDERS,
  TTS_CLOUD_PROVIDERS,
  TTS_ENGINES,
  WEATHER_CONDITIONS,
  WEATHER_MOOD_DEFAULTS,
  applyInlineKey,
  applyCustomHeadersPatch,
  applyLlmLegPatch,
  canonicalKokoroLang,
  clamp01,
  clampAgentTimeout,
  clampRequestTimeout,
  clampBudgetSoftPct,
  clampDailyTokenCap,
  clampMaxOutputTokens,
  clampDiscoverySteps,
  clampNoRepeatWindow,
  clampVarietyWindow,
  clampNumCtx,
  clampRepeatPenalty,
  clampTtsGain,
  clampTtsSpeed,
  coerceGuestPersonaIds,
  isDefaultTakeover,
  mintId,
  normalizeLlmHeaders,
  normalizeGeminiSafety,
  normalizeLlmKeys,
  normalizeLlmProviderBaseUrls,
  normalizeMoodMap,
  normalizeMoods,
  normalizeTtsCorrections,
  normalizeTtsGainMap,
  normalizeTtsSpeedMap,
  takeoverShowId,
  TRANSITION_EFFECTS,
  validateTtsCorrectionsStrict,
} from './settings/vocab.js';
import {
  AAC_BITRATE_SET,
  BOUNDS,
  DEFAULTS,
  MP3_BITRATE_SET,
  OPUS_BITRATE_SET,
  coerceMaxTrackSeconds,
  coerceMinTrackLengthSeconds,
  rawMaxTrackSec,
} from './settings/defaults.js';
import { validateCompatParams, normalizeLlmBodyParams } from './settings/compat-params.js';
import {
  applyTurnOn,
  DEFAULTS_REVISION,
  defaultsUpgradeLine,
  pendingTurnOn,
  storedDefaultsRevision,
  toSaveAtBoot,
  voiceLevellingUnset,
  type SettingPath,
} from './settings/defaults-upgrade.js';
import { storedStemMixes } from './settings/stem-mixes.js';
import { normalizeReasoningEffort } from './schemas/reasoning.js';
import { MODEL_ID_MAX, normalizeCallModels } from './schemas/llm-call-models.js';
import { FISH_AUDIO_ID_MAX } from './schemas/onboarding.js';
import { alexaMountCutByCeiling, effectiveAlexaStreamMount, isAlexaStreamMountEnabled } from './alexa/stream.js';
import { normalizeAlexaIntentPolicy } from './alexa/intent-policy.js';
// A bound on the engine's composed prompt, not a validated vocabulary — it lives
// beside the engine that enforces it (web/lib/geminiLimits.ts mirrors it for the
// admin field, pinned by scripts/gemini-tts-settings.test.ts).
import { GEMINI_PRONUNCIATION_MAX } from './audio/gemini.js';
import { isLibraryVoice, looksLikeLibraryId } from './audio/gemini-library.js';
import { parseSettingsPatchKey } from './settings/patch-registry.js';
import {
  DJ_RECAP_CHARS_BOUNDS,
  DJ_RECAP_LIMIT_BOUNDS,
  DJ_RECAP_MINUTES_BOUNDS,
  PAUSE_TALK_MIN_SECONDS_BOUNDS,
  PICKER_ALBUM_HOURS_BOUNDS,
  SHORTLIST_PASSES_BOUNDS,
  STREAM_BUFFER_SECONDS_BOUNDS,
  STREAM_COUNTRY_HEADER_RE,
  STREAM_GEOIP_DB_PATH_MAX,
  STREAM_MAX_LISTENERS_BOUNDS,
  maxTrackSecondsValueSchema,
  isGeminiLibraryLanguage,
  normalizeGeminiLibraryLanguage,
  ttsVoiceLevellingSchema,
  type ScheduledBackupSettings,
  type TaggerAutoSettings,
  type JingleRotateOwner,
  type TtsPatch,
  stripSecretControlChars,
  ORIGINAL_YEAR_RETRY_DAYS_BOUNDS,
} from './schemas/settings.js';
import { jinglePlacement, jingleRotateOwner, setJingleRotateOwner } from './broadcast/jingle-rotate.js';
import { scheduleArmChanged } from './music/tag-schedule-policy.js';
import { minTrackSeconds, peek, setCache } from './settings/store.js';
import {
  SKILL_RENAMES,
  normalizeArchiveRetentionDays,
  normalizeBackups,
  normalizeTaggerAuto,
  normalizeDjPrompts,
  normalizeDuckDepth,
  normalizeHandoverOffsetMinutes,
  normalizeAutoReturnMinutes,
  normalizeMicMaxSeconds,
  normalizeYearRetryDays,
  normalizePersonaArray,
  normalizeTtsFallback,
  normalizeSchedule,
  normalizeScheduleOverride,
  normalizeShows,
  normalizeSubShowsSettings,
  normalizeSteer,
  normalizeWebhooks,
} from './settings/normalize.js';
import {
  assertNoOrphanMoods,
  validateDjPromptsStrict,
  validatePersonasStrict,
  validateScheduleOverrideStrict,
  validateScheduleStrict,
  validateShowsStrict,
  validateSteerStrict,
  validateTtsBlock,
  validateWebhooksStrict,
} from './settings/validate.js';
import {
  ICECAST_LISTENER_AUTH_PATH,
  LIQ_ARCHIVE_BITRATE_PATH,
  LIQ_ARCHIVE_ENABLED_PATH,
  LIQ_CROSSFADE_PATH,
  LIQ_JINGLE_RATIO_PATH,
  LIQ_OPUS_ENABLED_PATH,
  LIQ_STREAM_BITRATE_PATH,
  LIQ_STREAM_BUFFER_SECONDS_PATH,
  reconcileStreamMountFiles,
  writeLiquidsoapSettings,
} from './settings/liquidsoap.js';

// ── public surface ─────────────────────────────────────────────────────────
// Re-exported so every existing `from './settings.js'` import keeps working.
export {
  DEFAULT_DJ_PROMPT_TEMPLATE,
  EMBEDDING_PROVIDERS,
  FREQUENCIES,
  KOKORO_LANGS,
  KOKORO_VOICES,
  KOKORO_VOICE_LANGUAGES,
  LINK_STYLES,
  LLM_PROVIDERS,
  MAX_OUTPUT_TOKENS_MAX,
  MAX_OUTPUT_TOKENS_MIN,
  MOOD_DEFAULTS,
  MOOD_PERIODS,
  PERIOD_MOOD_DEFAULTS,
  PERSONA_LIMIT,
  POCKET_TTS_VOICES,
  POCKET_TTS_LANGUAGES,
  POCKET_TTS_LANGUAGE_LABELS,
  POCKET_TTS_VOICE_LANGUAGES,
  SCRIPT_LENGTHS,
  SEARCH_PROVIDERS,
  SHOWS_LIMIT,
  SHOW_ENERGY,
  SHOW_FILTER_VALUES_MAX,
  SHOW_MOODS,
  SHOW_TOPIC_MAX,
  SOUL_MAX,
  TTS_CLOUD_PROVIDERS,
  TTS_SPEED_DEFAULT,
  WEATHER_CONDITIONS,
  WEATHER_MOOD_DEFAULTS,
  clampMaxOutputTokens,
  clampEffectiveTtsSpeed,
  clampTtsGain,
  clampTtsSpeed,
  coerceShowVocals,
  normalizeTtsCorrections,
  personaToneDirectives,
} from './settings/vocab.js';
export { cloudVoiceSettingsAreDefault } from './settings/defaults.js';
export {
  get,
  getDefaults,
  getRedacted,
  llmKeyFor,
  minTrackSeconds,
  onCacheChange,
  moodEntries,
  moodPromptFor,
  moodScheduleFor,
  moodVocab,
  resolveMaxOutputTokens,
  weatherMoodFor,
} from './settings/store.js';
export {
  assertNoOrphanMoods,
  validatePersonasStrict,
} from './settings/validate.js';
export {
  agentLanguageReminder,
  agentPersonaPreamble,
  announceLinks,
  castHouseRulesBlock,
  castSpeakerIdRule,
  effectiveFadeAtShowEnd,
  effectiveFrequency,
  effectiveMaxTrackSec,
  effectiveTrackLengthLimits,
  effectiveMinTrackSec,
  effectsActive,
  getEffectivePersona,
  getOnAirRoster,
  activeSteer,
  getScheduleOverride,
  guestEditorialNudge,
  guestEditorialNudgeFromGuests,
  languageDirective,
  onAirRosterClause,
  personaLanguages,
  personaMusicLeanings,
  pickEffectsActive,
  pickOnAirSpeaker,
  renderDjPrompt,
  resolveActiveShow,
  resolvePickShow,
  resolveOnAirLocation,
  resolvePersonaById,
  resolveShowById,
  spokenContext,
  spokenOnAirLocation,
  spokenProperNounDirective,
  subShowSkillAllowlist,
} from './settings/persona.js';
export { effectEnabled, enabledEffects } from './settings/transition-effects.js';
export type {
  EraWindow,
} from './settings/vocab.js';

// Where uploaded persona avatars live. One file per persona, basename =
// `<personaId>.<ext>`. The dedicated upload route is the only writer; the
// post-update orphan sweep below is the only place that deletes by id.
export const PERSONA_AVATAR_DIR = `${STATE_DIR}/persona-avatars`;

const SETTINGS_PATH = `${STATE_DIR}/settings.json`;
// `shows` (reusable show definitions) and `schedule` (the 7×24 grid) live in
// their own file so settings.json stays readable — a fresh schedule is 168
// null cells. They're conceptually one feature (the show planner) and are
// always loaded/saved together, so they share one file. On first load after
// upgrade, load() migrates them out of settings.json into here.
const SCHEDULE_PATH = `${STATE_DIR}/schedule.json`;

// Integer clamp shared by the settings.requests load()/update() coercions
// below — round, then clamp into [min, max]; a non-finite input (missing,
// non-numeric, hand-edited junk) falls back to `def` rather than NaN.
const intIn = (v: unknown, def: number, min: number, max: number) => {
  // A CLEARED field is absent, not zero. `Number(null)`, `Number('')`,
  // `Number('  ')`, `Number(false)` and `Number([])` are ALL 0 — finite — so
  // without this guard an emptied admin input (parseInt('') → NaN → JSON null
  // on the wire) clamped to `min` and silently committed that field's FLOOR:
  // clearing the station hourly cap set it to 5/hour and closed the request
  // line for everyone, with the form redisplaying 5 as though the operator had
  // typed it. Only a string that actually contains a number, or a real number,
  // is a value — anything else (including the CLI/API patch surface's own
  // spellings of "unset") falls back to `def`.
  if (typeof v === 'string') {
    if (!v.trim()) return def;
  } else if (typeof v !== 'number' && typeof v !== 'bigint') {
    return def;
  }
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

// `settingsIntLike` is parseInt-based on the strict save path. Keep the cold
// load in the same numeric family, but repair a hand-edited out-of-range value
// to the nearest bound instead of ever wedging controller startup.
const parsedIntIn = (
  v: unknown,
  def: number,
  bounds: { min: number; max: number },
) => {
  const n = parseInt(v as string, 10);
  return Number.isFinite(n) ? Math.min(bounds.max, Math.max(bounds.min, n)) : def;
};

// Unlike Agentic discoverySteps, zero has no useful meaning for controller-led
// shortlist construction: one pass is the smallest real shortlist.
const clampShortlistPasses = (v: unknown, def: number) => intIn(v, def, SHORTLIST_PASSES_BOUNDS.min, SHORTLIST_PASSES_BOUNDS.max);

// The three route choices that replaced the single legacy `pickerAgent`
// toggle. Anything else stored under these keys is treated as ABSENT rather
// than as a choice, so a hand-edited or truncated value falls back to the
// legacy toggle exactly as a missing one does.
// compatibleMode as loaded. A valid stored value wins; a stored block that
// lacks the key was written before 'auto' existed, so it keeps 'local' and an
// upgraded station is driven exactly as before; no block at all is a new
// station, which takes the default.
const storedCompatibleMode = (v: unknown, blockStored: boolean, fallback: 'local' | 'hosted' | 'auto'): 'local' | 'hosted' | 'auto' =>
  v === 'local' || v === 'hosted' || v === 'auto' ? v : blockStored ? 'local' : fallback;

const storedTrackSelection = (v: unknown): 'agentic' | 'shortlist' | undefined =>
  v === 'agentic' || v === 'shortlist' ? v : undefined;
const storedRuntime = (v: unknown): 'agentic' | 'direct' | undefined =>
  v === 'agentic' || v === 'direct' ? v : undefined;

// The one upgrade that is not byte-identical (#1687): a station still carrying
// the retired Candidate Pool toggle and no route of its own is moved to Track
// Shortlist by load(). Remembered so the operator is TOLD — in the booth at boot
// and in DJ Doc — until a save writes the route down and the note retires.
let candidatePoolMigrated = false;
export function migratedFromCandidatePool(): boolean {
  return candidatePoolMigrated;
}

// What load() switched on for this station that no save has written yet
// (settings/defaults-upgrade.ts); boot saves it once.
let defaultsUpgradePending: SettingPath[] = [];

/**
 * Saves the recommended defaults load() switched on, once, through update(),
 * so settings.json and the mixer's files hold them and an operator's later
 * "off" sticks. Returns the booth line to write, or null when there was
 * nothing to save. Boot calls it before the mixer files are checked.
 */
export async function applyPendingDefaultsUpgrade(): Promise<string | null> {
  const paths = defaultsUpgradePending;
  if (paths.length === 0) return null;
  await update({});
  defaultsUpgradePending = [];
  return defaultsUpgradeLine(paths);
}

export async function load() {
  const cached = peek();
  if (cached) return cached;
  let stored: any = {};
  if (existsSync(SETTINGS_PATH)) {
    try {
      stored = JSON.parse(await readFile(SETTINGS_PATH, 'utf8'));
    } catch {}
  }

  // shows + schedule live in schedule.json. Migration: if schedule.json
  // exists, its contents win (and any leftover keys on settings.json are
  // ignored, to be stripped on the next write). If it doesn't exist, fall
  // back to whatever's on `stored` (legacy in-line copy from a pre-split
  // install) so normalizers below can promote it forward. update() always
  // writes settings.json without these keys, so the next save completes the
  // migration on disk.
  if (existsSync(SCHEDULE_PATH)) {
    try {
      const sched = JSON.parse(await readFile(SCHEDULE_PATH, 'utf8'));
      if (sched && typeof sched === 'object') {
        stored.shows = sched.shows;
        stored.schedule = sched.schedule;
        stored.scheduleOverride = sched.override;
      }
    } catch {}
  }

  candidatePoolMigrated = stored.llm?.pickerAgent === false
    && storedTrackSelection(stored.llm?.trackSelection) === undefined;

  // ── personas ──────────────────────────────────────────────────────────────
  // No valid persona roster in settings.json (fresh install) → ship the seed
  // roster of three distinct DJs.
  const personas =
    normalizePersonaArray(stored.personas) ||
    DEFAULTS.personas.map(p => ({ ...p, tts: { ...p.tts } }));
  const personaIds = personas.map(p => p.id);

  const activePersonaId = personaIds.includes(stored.activePersonaId)
    ? stored.activePersonaId
    : personaIds[0];

  // djPrompt — prefer the new field, else migrate the legacy dj.systemPrompt.
  let djPrompt =
    typeof stored.djPrompt === 'string'
      ? stored.djPrompt
      : typeof stored.dj?.systemPrompt === 'string'
        ? stored.dj.systemPrompt
        : '';
  if (djPrompt.trim() === DEFAULT_DJ_PROMPT_TEMPLATE.trim()) djPrompt = '';

  // Prompt-template library. A pre-library settings.json (single custom
  // djPrompt, no djPrompts array) migrates that custom text into a lone
  // library entry so the operator finds their prompt where the UI now lives.
  let djPrompts = normalizeDjPrompts(stored.djPrompts);
  let activeDjPromptId =
    typeof stored.activeDjPromptId === 'string' ? stored.activeDjPromptId : '';
  if (!djPrompts.length && djPrompt.trim()) {
    djPrompts = [{ id: mintId('dp_'), name: 'Custom prompt', text: djPrompt.trim() }];
    activeDjPromptId = djPrompts[0].id;
  }
  // Dangling active id (hand-edited file) falls back to the built-in default.
  if (activeDjPromptId && !djPrompts.some(p => p.id === activeDjPromptId)) {
    activeDjPromptId = '';
  }
  // djPrompt is always the resolved active text — see DEFAULTS.
  djPrompt = djPrompts.find(p => p.id === activeDjPromptId)?.text ?? '';

  const shows = normalizeShows(stored.shows, personaIds);
  const subShows = normalizeSubShowsSettings(stored.subShows, personaIds);
  const schedule = normalizeSchedule(
    stored.schedule,
    shows.map(s => s.id),
  );
  const scheduleOverride = normalizeScheduleOverride(
    stored.scheduleOverride,
    shows.map(s => s.id),
  );

  const archiveBitrate =
    typeof stored.archive?.bitrate === 'number' && MP3_BITRATE_SET.has(stored.archive.bitrate)
      ? stored.archive.bitrate
      : DEFAULTS.archive.bitrate;

  // Per-provider base-URL maps (issue #1082) — computed once per leg. The flat
  // legacy `baseUrl` on each leg is derived from its map; the stored flat value
  // only survives as a fallback for blobs that predate the map.
  const llmProvider = LLM_PROVIDERS.includes(stored.llm?.provider)
    ? stored.llm.provider
    : DEFAULTS.llm.provider;
  const llmBaseUrls = normalizeLlmProviderBaseUrls(stored.llm, LLM_PROVIDERS);
  const fbStored = stored.llm?.fallback || {};
  const fbProvider = LLM_PROVIDERS.includes(fbStored.provider)
    ? fbStored.provider
    : DEFAULTS.llm.fallback.provider;
  const fbBaseUrls = normalizeLlmProviderBaseUrls(
    { ...fbStored, provider: fbProvider },
    LLM_PROVIDERS,
  );
  // The embedding leg inherits the chat provider when its own is empty, so the
  // legacy dedicated embedding URL (issue #405) must migrate under the
  // EFFECTIVE provider — that's the key the admin UI reads and writes.
  const embedProvider =
    (typeof stored.embedding?.provider === 'string' && stored.embedding.provider.trim()) ||
    llmProvider;
  const embedBaseUrls = normalizeLlmProviderBaseUrls(
    { ...stored.embedding, provider: embedProvider },
    LLM_PROVIDERS,
  );

  const stemMixes = storedStemMixes(stored.transitions);
  const loaded: any = {
    jingleRatio: stored.jingleRatio ?? DEFAULTS.jingleRatio,
    // Repaired, never trusted: a hand-edited settings.json is load()'s input
    // and an unrecognised owner here would decide whether TWO rotates run.
    // Anything but the explicit opt-in reads as the mixer (#1619).
    jingleRotate: jingleRotateOwner({ jingleRotate: stored.jingleRotate }),
    jinglePlacement: jinglePlacement(stored),
    crossfadeDuration: stored.crossfadeDuration ?? DEFAULTS.crossfadeDuration,
    // Bounded here as well as at the save path: a hand-edited settings.json is
    // load()'s input, so it repairs rather than throws — and an out-of-range `p`
    // reaches radio.liq as a handoff file, where 3.0 is a music BOOST under the
    // DJ. Both bounds come from the shared schema's constant, never a copy.
    ducking: {
      voice: normalizeDuckDepth(stored.ducking?.voice, DEFAULTS.ducking.voice),
      intro: normalizeDuckDepth(stored.ducking?.intro, DEFAULTS.ducking.intro),
    },
    maxTrackLengthMode: stored.maxTrackLengthMode === 'exclude' ? 'exclude' : 'cut',
    maxTrackSeconds: coerceMaxTrackSeconds(rawMaxTrackSec(stored), false) ?? DEFAULTS.maxTrackSeconds,
    // Station default for the show-boundary fade (#1574). Anything but an
    // explicit boolean reads as the shipped default (off), which is what makes
    // an install that predates the key sound byte-identical.
    fadeAtShowEnd:
      typeof stored.fadeAtShowEnd === 'boolean'
        ? stored.fadeAtShowEnd
        : DEFAULTS.fadeAtShowEnd,
    archive: {
      enabled:
        typeof stored.archive?.enabled === 'boolean'
          ? stored.archive.enabled
          : DEFAULTS.archive.enabled,
      bitrate: archiveBitrate,
      // Bounded default with the keep-forever upgrade guard — a pre-existing
      // enabled archive without a stored value stays at 0, never pruned.
      retentionDays: normalizeArchiveRetentionDays(stored.archive),
    },
    // Scheduled backups (#1570). An absent block reads as `{ cadence: 'off' }`,
    // which is the pre-existing station exactly. This block does NOT spread
    // DEFAULTS — a field missing from here saves, works for the rest of the
    // process and then vanishes on the next cold load (controller/CLAUDE.md's
    // THREE edits), which for a cadence means backups silently stopping.
    // Pinned by a cold-load round trip in scripts/backup-schedule.test.ts.
    backups: normalizeBackups(stored.backups),
    // Scheduled tagging (#2282): absent reads as `{ mode: 'off' }`, the
    // pre-existing station. Composed explicitly like every block here; pinned
    // by the cold-load round trip in scripts/tag-schedule.test.ts.
    tagger: { auto: normalizeTaggerAuto(stored.tagger?.auto) },
    stream: {
      opusEnabled:
        typeof stored.stream?.opusEnabled === 'boolean'
          ? stored.stream.opusEnabled
          : DEFAULTS.stream.opusEnabled,
      opusBitrate:
        typeof stored.stream?.opusBitrate === 'number' &&
        OPUS_BITRATE_SET.has(stored.stream.opusBitrate)
          ? stored.stream.opusBitrate
          : DEFAULTS.stream.opusBitrate,
      flacEnabled:
        typeof stored.stream?.flacEnabled === 'boolean'
          ? stored.stream.flacEnabled
          : DEFAULTS.stream.flacEnabled,
      flacTitles:
        typeof stored.stream?.flacTitles === 'boolean'
          ? stored.stream.flacTitles
          : DEFAULTS.stream.flacTitles,
      aacEnabled:
        typeof stored.stream?.aacEnabled === 'boolean'
          ? stored.stream.aacEnabled
          : DEFAULTS.stream.aacEnabled,
      aacBitrate:
        typeof stored.stream?.aacBitrate === 'number' &&
        AAC_BITRATE_SET.has(stored.stream.aacBitrate)
          ? stored.stream.aacBitrate
          : DEFAULTS.stream.aacBitrate,
      bitrate:
        typeof stored.stream?.bitrate === 'number' && MP3_BITRATE_SET.has(stored.stream.bitrate)
          ? stored.stream.bitrate
          : DEFAULTS.stream.bitrate,
      // Bounded against the SAME constant the save path checks
      // (schemas/settings.ts streamPatchSchema), so a value update() accepted always
      // survives a restart. Omitting this line is what made the setting revert
      // to 22 on every cold load — the mixer handoff file got the string
      // "undefined" and the entrypoint fell back, while /now-playing advertised
      // the default to every player.
      bufferSeconds:
        typeof stored.stream?.bufferSeconds === 'number' &&
        Number.isFinite(stored.stream.bufferSeconds) &&
        stored.stream.bufferSeconds >= STREAM_BUFFER_SECONDS_BOUNDS.min &&
        stored.stream.bufferSeconds <= STREAM_BUFFER_SECONDS_BOUNDS.max
          ? Math.round(stored.stream.bufferSeconds)
          : DEFAULTS.stream.bufferSeconds,
      idleWhenEmpty:
        typeof stored.stream?.idleWhenEmpty === 'boolean'
          ? stored.stream.idleWhenEmpty
          : DEFAULTS.stream.idleWhenEmpty,
      idleAfterMinutes:
        Number.isInteger(stored.stream?.idleAfterMinutes) &&
        stored.stream.idleAfterMinutes >= 1 &&
        stored.stream.idleAfterMinutes <= 1440
          ? stored.stream.idleAfterMinutes
          : DEFAULTS.stream.idleAfterMinutes,
      // Same shape and the same shared constant as bufferSeconds above: the
      // load path must bound against exactly what streamPatchSchema accepts, or a
      // saved value silently reverts on the next cold start and the handoff
      // file hands the entrypoint a figure the operator never chose.
      maxListeners:
        Number.isInteger(stored.stream?.maxListeners) &&
        stored.stream.maxListeners >= STREAM_MAX_LISTENERS_BOUNDS.min &&
        stored.stream.maxListeners <= STREAM_MAX_LISTENERS_BOUNDS.max
          ? stored.stream.maxListeners
          : DEFAULTS.stream.maxListeners,
      // Listener-country fallbacks (#1485). Bounded here against exactly what
      // streamPatchSchema accepts, for the reason the two lines above it
      // document: a field composed on the save path but missing from THIS
      // block survives until the next cold load and then vanishes, with the
      // feature reverting to its downstream default and nothing in the logs.
      // A hand-edited settings.json is repaired rather than refused — a bad
      // header name here costs the header link, never a boot.
      countryHeader:
        typeof stored.stream?.countryHeader === 'string' &&
        (stored.stream.countryHeader.trim() === '' ||
          STREAM_COUNTRY_HEADER_RE.test(stored.stream.countryHeader.trim()))
          ? stored.stream.countryHeader.trim()
          : DEFAULTS.stream.countryHeader,
      geoipDbPath:
        typeof stored.stream?.geoipDbPath === 'string' &&
        stored.stream.geoipDbPath.trim().length <= STREAM_GEOIP_DB_PATH_MAX
          ? stored.stream.geoipDbPath.trim()
          : DEFAULTS.stream.geoipDbPath,
    },
    loudness: {
      targetLufs:
        typeof stored.loudness?.targetLufs === 'number' &&
        stored.loudness.targetLufs >= BOUNDS.loudnessTargetLufs.min &&
        stored.loudness.targetLufs <= BOUNDS.loudnessTargetLufs.max
          ? stored.loudness.targetLufs
          : DEFAULTS.loudness.targetLufs,
      maxBoostDb:
        typeof stored.loudness?.maxBoostDb === 'number' &&
        stored.loudness.maxBoostDb >= BOUNDS.loudnessMaxBoostDb.min &&
        stored.loudness.maxBoostDb <= BOUNDS.loudnessMaxBoostDb.max
          ? stored.loudness.maxBoostDb
          : DEFAULTS.loudness.maxBoostDb,
      source: LOUDNESS_SOURCES.includes(stored.loudness?.source)
        ? (stored.loudness.source as LoudnessSource)
        : DEFAULTS.loudness.source,
    },
    weather: {
      lat: stored.weather?.lat ?? DEFAULTS.weather.lat,
      lng: stored.weather?.lng ?? DEFAULTS.weather.lng,
      locationName: stored.weather?.locationName ?? DEFAULTS.weather.locationName,
      // Absent key → '' → falls back to locationName at read time, so an
      // install predating this field behaves exactly as it did before.
      onAirLocation: stored.weather?.onAirLocation ?? DEFAULTS.weather.onAirLocation,
      units:
        stored.weather?.units === 'imperial' || stored.weather?.units === 'metric'
          ? stored.weather.units
          : DEFAULTS.weather.units,
    },
    djPrompt,
    djPrompts,
    activeDjPromptId,
    // House rules — trimmed + capped on load so a hand-edited settings.json
    // can't bloat every prompt. '' (or a pre-#1182 file with no key) = off.
    djHouseRules:
      typeof stored.djHouseRules === 'string'
        ? stored.djHouseRules.trim().slice(0, DJ_HOUSE_RULES_MAX)
        : '',
    // Station clock switch. Coerce missing/non-boolean (every settings.json
    // written before this key existed) to the default `true`, so an upgrade is
    // byte-identical. See DEFAULTS.djSpeakClock.
    djSpeakClock:
      typeof stored.djSpeakClock === 'boolean'
        ? stored.djSpeakClock
        : DEFAULTS.djSpeakClock,
    // Talk placement switch. Same coercion as djSpeakClock above: a
    // settings.json written before this key existed reads as the default
    // `false`, so an upgrade keeps the pre-existing placement byte for byte.
    djTalkOnlyBetweenTracks:
      typeof stored.djTalkOnlyBetweenTracks === 'boolean'
        ? stored.djTalkOnlyBetweenTracks
        : DEFAULTS.djTalkOnlyBetweenTracks,
    // parseInt + clamp, matching pauseTalkMinSecondsSchema's posture on the save
    // path: a read that repaired differently from the writer would refuse a
    // value it had just stored.
    pauseTalkMinSeconds: Number.isFinite(parseInt(stored.pauseTalkMinSeconds, 10))
      ? Math.min(
          PAUSE_TALK_MIN_SECONDS_BOUNDS.max,
          Math.max(PAUSE_TALK_MIN_SECONDS_BOUNDS.min, parseInt(stored.pauseTalkMinSeconds, 10)),
        )
      : DEFAULTS.pauseTalkMinSeconds,
    djBehaviour: {
      showWelcome: typeof stored.djBehaviour?.showWelcome === 'boolean'
        ? stored.djBehaviour.showWelcome
        : DEFAULTS.djBehaviour.showWelcome,
      previewNextShow: typeof stored.djBehaviour?.previewNextShow === 'boolean'
        ? stored.djBehaviour.previewNextShow
        : DEFAULTS.djBehaviour.previewNextShow,
      sameHostAcknowledgement: typeof stored.djBehaviour?.sameHostAcknowledgement === 'boolean'
        ? stored.djBehaviour.sameHostAcknowledgement
        : DEFAULTS.djBehaviour.sameHostAcknowledgement,
      holdDuckBetweenSpeakers: typeof stored.djBehaviour?.holdDuckBetweenSpeakers === 'boolean'
        ? stored.djBehaviour.holdDuckBetweenSpeakers : DEFAULTS.djBehaviour.holdDuckBetweenSpeakers,
      extendedSleeveNotes: typeof stored.djBehaviour?.extendedSleeveNotes === 'boolean'
        ? stored.djBehaviour.extendedSleeveNotes : DEFAULTS.djBehaviour.extendedSleeveNotes,
      releaseYearMentions: ['regular', 'occasional', 'rare'].includes(stored.djBehaviour?.releaseYearMentions)
        ? stored.djBehaviour.releaseYearMentions : DEFAULTS.djBehaviour.releaseYearMentions,
      recapLimit: parsedIntIn(
        stored.djBehaviour?.recapLimit,
        DEFAULTS.djBehaviour.recapLimit,
        DJ_RECAP_LIMIT_BOUNDS,
      ),
      recapMinutes: parsedIntIn(
        stored.djBehaviour?.recapMinutes,
        DEFAULTS.djBehaviour.recapMinutes,
        DJ_RECAP_MINUTES_BOUNDS,
      ),
      recapChars: parsedIntIn(
        stored.djBehaviour?.recapChars,
        DEFAULTS.djBehaviour.recapChars,
        DJ_RECAP_CHARS_BOUNDS,
      ),
    },
    // Repaired rather than refused, like ducking above: an offset the talk
    // table's programme row cannot sample is a sign-off that never airs, and a
    // hand-edited settings.json is this path's input.
    handover: {
      offsetMinutes: normalizeHandoverOffsetMinutes(
        stored.handover?.offsetMinutes, DEFAULTS.handover.offsetMinutes,
      ),
    },
    // Repaired like the handover offset: a hand-edited 0 must not read as off.
    autoReturn: {
      minutes: normalizeAutoReturnMinutes(stored.autoReturn?.minutes, DEFAULTS.autoReturn.minutes),
    },
    // Only a literal true turns the live mic on: a hand edit must not open it.
    mic: {
      enabled: stored.mic?.enabled === true,
      maxSeconds: normalizeMicMaxSeconds(stored.mic?.maxSeconds, DEFAULTS.mic.maxSeconds),
    },
    station:
      typeof stored.station === 'string' && stored.station.trim()
        ? stored.station.trim().slice(0, 80)
        : DEFAULTS.station,
    stationDescription:
      typeof stored.stationDescription === 'string'
        ? stored.stationDescription.trim().slice(0, 200)
        : DEFAULTS.stationDescription,
    // Invalid stored zone (hand-edited file) falls back to Auto — the
    // station must never crash on a bad zone.
    timezone:
      typeof stored.timezone === 'string' && isValidTimezone(stored.timezone.trim())
        ? stored.timezone.trim()
        : DEFAULTS.timezone,
    locale:
      stored.locale === 'en-US' || stored.locale === 'en-GB'
        ? stored.locale
        : DEFAULTS.locale,
    theme: {
      // We only validate the *shape* here. The active id might reference a
      // theme file that's since been removed; the public /themes endpoint
      // falls back to the default id when that happens, so a stale id doesn't
      // break the UI.
      active:
        typeof stored.theme?.active === 'string' && stored.theme.active.trim()
          ? stored.theme.active.trim()
          : DEFAULTS.theme.active,
    },
    // Festivals loaded from settings.json. Seeded from FESTIVAL_DEFAULTS only
    // when the key is absent/invalid — a persisted empty array means the
    // operator deleted every entry and must stay empty (calendar off).
    festivals: Array.isArray(stored.festivals) ? stored.festivals : FESTIVAL_DEFAULTS,
    // Mood system loaded from settings.json (lenient normalise — never wedges
    // boot). An empty/absent vocabulary reseeds MOOD_DEFAULTS (unusable when
    // empty); the two maps fill missing keys from their seed defaults.
    moods: normalizeMoods(stored.moods),
    moodSchedule: normalizeMoodMap(stored.moodSchedule, MOOD_PERIODS, PERIOD_MOOD_DEFAULTS),
    weatherMoods: normalizeMoodMap(stored.weatherMoods, WEATHER_CONDITIONS, WEATHER_MOOD_DEFAULTS),
    ui: {
      boothBuddy:
        typeof stored.ui?.boothBuddy === 'boolean'
          ? stored.ui.boothBuddy
          : DEFAULTS.ui.boothBuddy,
      skin:
        typeof stored.ui?.skin === 'string' && stored.ui.skin.trim()
          ? stored.ui.skin.trim()
          : DEFAULTS.ui.skin,
      tuneInOverlay:
        typeof stored.ui?.tuneInOverlay === 'boolean'
          ? stored.ui.tuneInOverlay
          : DEFAULTS.ui.tuneInOverlay,
    },
    privacy: {
      privatePlayer:
        typeof stored.privacy?.privatePlayer === 'boolean'
          ? stored.privacy.privatePlayer
          : DEFAULTS.privacy.privatePlayer,
      listenerAuth:
        typeof stored.privacy?.listenerAuth === 'boolean'
          ? stored.privacy.listenerAuth
          : DEFAULTS.privacy.listenerAuth,
      password:
        typeof stored.privacy?.password === 'string'
          ? stored.privacy.password
          : DEFAULTS.privacy.password,
      // Absent/non-boolean coerces to the default (false), so every settings.json
      // written before this key existed keeps its public reads byte-identical.
      publishPersonaSouls:
        typeof stored.privacy?.publishPersonaSouls === 'boolean'
          ? stored.privacy.publishPersonaSouls
          : DEFAULTS.privacy.publishPersonaSouls,
    },
    alexa: {
      enabled:
        typeof stored.alexa?.enabled === 'boolean'
          ? stored.alexa.enabled
          : DEFAULTS.alexa.enabled,
      skillId:
        typeof stored.alexa?.skillId === 'string'
          ? stored.alexa.skillId.trim().slice(0, 200)
          : DEFAULTS.alexa.skillId,
      streamMount: effectiveAlexaStreamMount(
        stored.alexa?.streamMount,
        stored.stream,
      ),
      tokenTtlHours:
        typeof stored.alexa?.tokenTtlHours === 'number'
          && Number.isInteger(stored.alexa.tokenTtlHours)
          && stored.alexa.tokenTtlHours >= 1
          && stored.alexa.tokenTtlHours <= 168
          ? stored.alexa.tokenTtlHours
          : DEFAULTS.alexa.tokenTtlHours,
      intentPolicy: normalizeAlexaIntentPolicy(stored.alexa?.intentPolicy),
    },
    // Listener-request pipeline gates. Absent/malformed settings.json (every
    // install predating this key) coerces field-by-field to DEFAULTS.requests,
    // never undefined/NaN — later tasks gate on settings.get()?.requests.
    requests: {
      enabled:
        typeof stored.requests?.enabled === 'boolean'
          ? stored.requests.enabled
          : DEFAULTS.requests.enabled,
      maxPending: intIn(stored.requests?.maxPending, DEFAULTS.requests.maxPending, 1, 50),
      globalHourlyCap: intIn(
        stored.requests?.globalHourlyCap,
        DEFAULTS.requests.globalHourlyCap,
        5,
        500,
      ),
      repeatCooldownMin: intIn(
        stored.requests?.repeatCooldownMin,
        DEFAULTS.requests.repeatCooldownMin,
        0,
        1440,
      ),
      cooldownSec: intIn(stored.requests?.cooldownSec, DEFAULTS.requests.cooldownSec, 5, 600),
      perIpHourlyCap: intIn(
        stored.requests?.perIpHourlyCap,
        DEFAULTS.requests.perIpHourlyCap,
        1,
        100,
      ),
      onePendingPerIp:
        typeof stored.requests?.onePendingPerIp === 'boolean'
          ? stored.requests.onePendingPerIp
          : DEFAULTS.requests.onePendingPerIp,
    },
    personas,
    subShows,
    activePersonaId,
    shows,
    schedule,
    scheduleOverride,
    steer: normalizeSteer(stored.steer),
    tts: {
      voiceLevelling: ttsVoiceLevellingSchema.catch(voiceLevellingUnset(stored)).parse(stored.tts?.voiceLevelling),
      // Station-wide voice switch. Coerce missing/non-boolean (every settings.json
      // written before this key existed) to the default `true`, so an upgrade is
      // byte-identical. See DEFAULTS.tts.enabled.
      enabled:
        typeof stored.tts?.enabled === 'boolean'
          ? stored.tts.enabled
          : DEFAULTS.tts.enabled,
      defaultEngine: TTS_ENGINES.includes(stored.tts?.defaultEngine)
        ? stored.tts.defaultEngine
        : DEFAULTS.tts.defaultEngine,
      // Operator-chosen rescue slot. Reuses the persona voice-slot normaliser
      // so the per-engine voice rules can't drift between the two; only the
      // `enabled` flag is extra. Absent/non-boolean coerces to the default
      // (off), so an upgrade from a settings.json written before this key
      // existed keeps today's chain byte-for-byte.
      fallback: normalizeTtsFallback(stored.tts?.fallback),
      // Stored as a plain boolean; coerce missing/non-boolean (older saves) to
      // the default. See DEFAULTS.tts.heavyEnabled for the semantics.
      heavyEnabled:
        typeof stored.tts?.heavyEnabled === 'boolean'
          ? stored.tts.heavyEnabled
          : DEFAULTS.tts.heavyEnabled,
      kokoro: {
        voice:
          typeof stored.tts?.kokoro?.voice === 'string' &&
          KOKORO_VOICE_RE.test(stored.tts.kokoro.voice)
            ? stored.tts.kokoro.voice
            : DEFAULTS.tts.kokoro.voice,
        // Legacy codes are canonicalised first (`fr` → `fr-fr`, #1213), so an
        // operator who chose French before the fix keeps French rather than
        // dropping back to the auto-detect default.
        lang:
          typeof stored.tts?.kokoro?.lang === 'string' &&
          KOKORO_LANG_RE.test(canonicalKokoroLang(stored.tts.kokoro.lang))
            ? canonicalKokoroLang(stored.tts.kokoro.lang)
            : DEFAULTS.tts.kokoro.lang,
      },
      chatterbox: {
        referenceVoice:
          typeof stored.tts?.chatterbox?.referenceVoice === 'string' &&
          (stored.tts.chatterbox.referenceVoice === '' ||
            CHATTERBOX_VOICE_RE.test(stored.tts.chatterbox.referenceVoice))
            ? stored.tts.chatterbox.referenceVoice
            : DEFAULTS.tts.chatterbox.referenceVoice,
      },
      pocketTts: {
        voice:
          typeof stored.tts?.pocketTts?.voice === 'string'
          && (POCKET_TTS_VOICE_RE.test(stored.tts.pocketTts.voice)
            || CHATTERBOX_VOICE_RE.test(stored.tts.pocketTts.voice))
            ? stored.tts.pocketTts.voice
            : DEFAULTS.tts.pocketTts.voice,
        // Empty = no override: the speaking persona's language picks the model
        // (audio/pocket-tts-language.ts).
        lang:
          typeof stored.tts?.pocketTts?.lang === 'string' &&
          (!stored.tts.pocketTts.lang.trim() ||
            POCKET_TTS_LANGUAGE_RE.test(stored.tts.pocketTts.lang.trim().toLowerCase()))
            ? stored.tts.pocketTts.lang.trim().toLowerCase()
            : DEFAULTS.tts.pocketTts.lang,
      },
      gemini: {
        model:
          typeof stored.tts?.gemini?.model === 'string'
          && (GEMINI_TTS_MODELS as readonly string[]).includes(stored.tts.gemini.model.trim())
            ? stored.tts.gemini.model.trim()
            : DEFAULTS.tts.gemini.model,
        voice:
          typeof stored.tts?.gemini?.voice === 'string' && stored.tts.gemini.voice.trim()
            ? stored.tts.gemini.voice.trim()
            : DEFAULTS.tts.gemini.voice,
        pronunciation:
          typeof stored.tts?.gemini?.pronunciation === 'string'
            ? stored.tts.gemini.pronunciation.trim().slice(0, GEMINI_PRONUNCIATION_MAX)
            : DEFAULTS.tts.gemini.pronunciation,
        // Lenient load: a value that is not a language tag reads as "no filter"
        // rather than throwing, so a hand-edited or truncated settings.json
        // cannot wedge boot. Same posture as every other lenient branch here.
        libraryLanguage: isGeminiLibraryLanguage(stored.tts?.gemini?.libraryLanguage)
          ? normalizeGeminiLibraryLanguage(stored.tts?.gemini?.libraryLanguage)
          : DEFAULTS.tts.gemini.libraryLanguage,
      },
      cloud: {
        // Explicit boolean wins; otherwise an install that already had a saved
        // cloud key keeps cloud on so the upgrade doesn't silently disable it.
        enabled:
          typeof stored.tts?.cloud?.enabled === 'boolean'
            ? stored.tts.cloud.enabled
            : !!(stored.tts?.cloud?.apiKey || stored.tts?.cloud?.compatApiKey),
        provider: TTS_CLOUD_PROVIDERS.includes(stored.tts?.cloud?.provider)
          ? stored.tts.cloud.provider
          : DEFAULTS.tts.cloud.provider,
        model:
          typeof stored.tts?.cloud?.model === 'string' && stored.tts.cloud.model.trim()
            ? stored.tts.cloud.model.trim()
            : DEFAULTS.tts.cloud.model,
        voice:
          typeof stored.tts?.cloud?.voice === 'string' && stored.tts.cloud.voice.trim()
            ? stored.tts.cloud.voice.trim()
            : DEFAULTS.tts.cloud.voice,
        // Migrate the old shared slot into the dedicated compatibility slot
        // only when it was saved under the compatibility provider. Managed
        // provider keys remain legacy-readable but can no longer cross over.
        apiKey:
          stored.tts?.cloud?.provider !== 'openai-compatible'
          && typeof stored.tts?.cloud?.apiKey === 'string'
            ? stored.tts.cloud.apiKey
            : '',
        compatApiKey:
          typeof stored.tts?.cloud?.compatApiKey === 'string'
            ? stored.tts.cloud.compatApiKey
            : stored.tts?.cloud?.provider === 'openai-compatible'
              && typeof stored.tts?.cloud?.apiKey === 'string'
              ? stored.tts.cloud.apiKey
              : '',
        baseUrl:
          typeof stored.tts?.cloud?.baseUrl === 'string'
            ? stored.tts.cloud.baseUrl.trim()
            : DEFAULTS.tts.cloud.baseUrl,
        // ElevenLabs voice_settings — clamped to [0,1] on load so a hand-edited
        // settings.json can't ship an out-of-range value to the provider (which
        // would 400 the whole speak call, silently dropping the voice).
        voiceStability:
          typeof stored.tts?.cloud?.voiceStability === 'number'
            ? clamp01(stored.tts.cloud.voiceStability)
            : DEFAULTS.tts.cloud.voiceStability,
        voiceStyle:
          typeof stored.tts?.cloud?.voiceStyle === 'number'
            ? clamp01(stored.tts.cloud.voiceStyle)
            : DEFAULTS.tts.cloud.voiceStyle,
        voiceSimilarityBoost:
          typeof stored.tts?.cloud?.voiceSimilarityBoost === 'number'
            ? clamp01(stored.tts.cloud.voiceSimilarityBoost)
            : DEFAULTS.tts.cloud.voiceSimilarityBoost,
        voiceUseSpeakerBoost:
          typeof stored.tts?.cloud?.voiceUseSpeakerBoost === 'boolean'
            ? stored.tts.cloud.voiceUseSpeakerBoost
            : DEFAULTS.tts.cloud.voiceUseSpeakerBoost,
        sendSpeed:
          typeof stored.tts?.cloud?.sendSpeed === 'boolean'
            ? stored.tts.cloud.sendSpeed
            : DEFAULTS.tts.cloud.sendSpeed,
        // Fish Audio controls — lenient load for hand-edited/older settings.
        // Only the Fish provider sends these fields on the wire.
        temperature:
          typeof stored.tts?.cloud?.temperature === 'number' && Number.isFinite(stored.tts.cloud.temperature)
            ? clamp01(stored.tts.cloud.temperature)
            : DEFAULTS.tts.cloud.temperature,
        topP:
          typeof stored.tts?.cloud?.topP === 'number' && Number.isFinite(stored.tts.cloud.topP)
            ? clamp01(stored.tts.cloud.topP)
            : DEFAULTS.tts.cloud.topP,
        latency:
          ['low', 'normal', 'balanced'].includes(stored.tts?.cloud?.latency)
            ? stored.tts.cloud.latency
            : DEFAULTS.tts.cloud.latency,
        // Extra openai-compatible body fields. This block composes tts.cloud
        // field by field rather than spreading DEFAULTS, so a key missing here
        // is a key that survives a save but vanishes on the next restart —
        // params would quietly stop applying and nothing would say why.
        // Lenient like the Fish knobs above: an invalid hand-edited list drops
        // to none rather than throwing, because settings.load() failing means
        // the controller doesn't boot at all.
        compatParams: (() => {
          try {
            return validateCompatParams(stored.tts?.cloud?.compatParams);
          } catch {
            return [];
          }
        })(),
        // Same explicit composition rule as compatParams: missing here, the
        // switch would save and then vanish on the next restart.
        compatSendLanguage:
          typeof stored.tts?.cloud?.compatSendLanguage === 'boolean'
            ? stored.tts.cloud.compatSendLanguage
            : DEFAULTS.tts.cloud.compatSendLanguage,
      },
      remote: {
        url:
          typeof stored.tts?.remote?.url === 'string'
            ? stored.tts.remote.url.trim()
            : DEFAULTS.tts.remote.url,
      },
      // Per-engine gain map — one clean gain per known engine, missing keys → 0,
      // unknown keys dropped. So an older save (no gainDb) loads at unity.
      gainDb: normalizeTtsGainMap(stored.tts?.gainDb),
      // Per-engine speed map — one clean multiplier per known engine, missing
      // keys → 1.0, unknown keys dropped. An older save (no speed) loads at unity.
      speed: normalizeTtsSpeedMap(stored.tts?.speed),
      // Operator speech corrections — malformed entries dropped, list capped.
      // An older save (no corrections) loads as [].
      corrections: normalizeTtsCorrections(stored.tts?.corrections),
    },
    llm: {
      provider: LLM_PROVIDERS.includes(stored.llm?.provider)
        ? stored.llm.provider
        : DEFAULTS.llm.provider,
      model: typeof stored.llm?.model === 'string' ? stored.llm.model.trim() : DEFAULTS.llm.model,
      // Legacy single slot is migrated into `keys` below, then cleared — there
      // is exactly one source of truth for inline keys (issue #657).
      apiKey: '',
      keys: normalizeLlmKeys(stored.llm),
      ollamaUrl:
        typeof stored.llm?.ollamaUrl === 'string'
          ? stored.llm.ollamaUrl.trim()
          : DEFAULTS.llm.ollamaUrl,
      providerBaseUrls: llmBaseUrls,
      baseUrl: llmBaseUrls[llmProvider]
        ?? (typeof stored.llm?.baseUrl === 'string' ? stored.llm.baseUrl.trim() : DEFAULTS.llm.baseUrl),
      // Extra openai-compatible request headers (#1618). Malformed entries are
      // dropped rather than throwing — this block does NOT spread DEFAULTS, so
      // a field missing HERE saves fine and then vanishes on the next cold
      // load; see repeatPenalty below for what that failure looks like. A
      // settings.json written before the field existed loads as {}, which sends
      // no extra headers at all.
      headers: normalizeLlmHeaders(stored.llm?.headers),
      // Extra request-body fields (#2296); same cold-load trap as headers.
      bodyParams: normalizeLlmBodyParams(stored.llm?.bodyParams, 'llm.bodyParams'),
      toolCallBodyParams: normalizeLlmBodyParams(stored.llm?.toolCallBodyParams, 'llm.toolCallBodyParams'),
      // A stored llm block without the key predates 'auto' and keeps the
      // historical 'local'; only a station with no llm block yet gets the
      // 'auto' default. Same rule for the fallback leg below.
      compatibleMode: storedCompatibleMode(stored.llm?.compatibleMode, !!stored.llm, DEFAULTS.llm.compatibleMode),
      reasoning:
        typeof stored.llm?.reasoning === 'boolean' ? stored.llm.reasoning : DEFAULTS.llm.reasoning,
      // Absent or unknown → 'default', today's "On" (#2296).
      reasoningEffort: normalizeReasoningEffort(stored.llm?.reasoningEffort),
      // Per-call models; malformed reads as none.
      callRouting: stored.llm?.callRouting === true,
      callModels: normalizeCallModels(stored.llm?.callModels),
      // Only 'auto' downgrades the forced tool_choice; anything else (incl. a
      // pre-field settings.json) lands on the 'required' default. See issue #570.
      toolChoice: stored.llm?.toolChoice === 'auto' ? 'auto' : DEFAULTS.llm.toolChoice,
      // Clamp to a sane band: 0 disables (Ollama default), else [2048, 131072].
      // Non-numeric/NaN falls back to the default. Floored to an integer.
      numCtx: clampNumCtx(stored.llm?.numCtx, DEFAULTS.llm.numCtx),
      // Clamped to [1.0, 2.0]; 1.0 = off. This block does NOT spread DEFAULTS,
      // so a field missing HERE is written to settings.json by update() and then
      // silently dropped on the next cold load — which is exactly what happened
      // to repeat_penalty between #918 and #1327: the operator's configured
      // value survived in memory for that process, vanished on restart, and
      // llama.cpp fell back to its own 1.0 default with nothing in the logs.
      repeatPenalty: clampRepeatPenalty(stored.llm?.repeatPenalty, DEFAULTS.llm.repeatPenalty),
      geminiSafety: normalizeGeminiSafety(stored.llm?.geminiSafety),
      // `pickerAgent` is now derived, kept only so older API clients and the
      // settings file still read a coherent value. Nothing on the pick path
      // reads it: `trackSelection` is the route.
      pickerAgent:
        (storedTrackSelection(stored.llm?.trackSelection)
          ?? (stored.llm?.pickerAgent === false ? 'shortlist' : DEFAULTS.llm.trackSelection)) === 'agentic',
      // The one deliberate exception to "absent settings keep the pre-existing
      // behaviour" (#1687, signed off by the maintainer): `pickerAgent: false`
      // was the retired Candidate Pool setting, a controller-led pool plus one
      // final model choice, so those stations move to its named replacement
      // rather than presenting Agentic Tools while silently using the old
      // fallback. An explicit stored `trackSelection` always wins.
      trackSelection:
        storedTrackSelection(stored.llm?.trackSelection)
          ?? (stored.llm?.pickerAgent === false ? 'shortlist' : DEFAULTS.llm.trackSelection),
      shortlistPasses: clampShortlistPasses(stored.llm?.shortlistPasses, DEFAULTS.llm.shortlistPasses),
      shortlistSearchPreparation: stored.llm?.shortlistSearchPreparation === true,
      // A new explicit opt-in. Older settings files and malformed values remain
      // off, so guests never become an invisible source of editorial influence.
      guestMusicalLeanings:
        typeof stored.llm?.guestMusicalLeanings === 'boolean'
          ? stored.llm.guestMusicalLeanings
          : DEFAULTS.llm.guestMusicalLeanings,
      // Before #1687 the legacy toggle also switched requests and segments, so a
      // `pickerAgent: false` station without its own choice keeps both direct.
      requestMatching:
        storedRuntime(stored.llm?.requestMatching)
          ?? (stored.llm?.pickerAgent === false ? 'direct' : DEFAULTS.llm.requestMatching),
      segmentRuntime:
        storedRuntime(stored.llm?.segmentRuntime)
          ?? (stored.llm?.pickerAgent === false ? 'direct' : DEFAULTS.llm.segmentRuntime),
      // Clamped to [0, 1000] (≤ the 2500-entry sidecar cap); pre-field
      // settings.json picks up the config/env-seeded default.
      noRepeatWindow: clampNoRepeatWindow(stored.llm?.noRepeatWindow, DEFAULTS.llm.noRepeatWindow),
      // Clamped to [0, 25]; a settings.json written before the field existed
      // picks up the shipped default, so an upgrade turns spacing on rather
      // than silently keeping the on-air-only guard it was filed against.
      artistVarietyWindow: clampVarietyWindow(
        stored.llm?.artistVarietyWindow,
        DEFAULTS.llm.artistVarietyWindow,
      ),
      genreVarietyWindow: clampVarietyWindow(stored.llm?.genreVarietyWindow, DEFAULTS.llm.genreVarietyWindow),
      requestWebResolve:
        typeof stored.llm?.requestWebResolve === 'boolean'
          ? stored.llm.requestWebResolve
          : DEFAULTS.llm.requestWebResolve,
      // Per-generation ceiling [5s, 30min], distinct from the agent cascade.
      requestTimeoutMs: clampRequestTimeout(stored.llm?.requestTimeoutMs, DEFAULTS.llm.requestTimeoutMs),
      // Clamped to [5s, 300s]; settings.json files from before the field
      // existed pick up the default.
      agentTimeoutMs: clampAgentTimeout(stored.llm?.agentTimeoutMs, DEFAULTS.llm.agentTimeoutMs),
      pauseWhenEmpty:
        typeof stored.llm?.pauseWhenEmpty === 'boolean'
          ? stored.llm.pauseWhenEmpty
          : DEFAULTS.llm.pauseWhenEmpty,
      // Budget cap — settings.json files from before these fields existed pick
      // up the defaults (0 = disabled, so they behave exactly as before).
      dailyTokenCap: clampDailyTokenCap(stored.llm?.dailyTokenCap, DEFAULTS.llm.dailyTokenCap),
      budgetSoftPct: clampBudgetSoftPct(stored.llm?.budgetSoftPct, DEFAULTS.llm.budgetSoftPct),
      // Per-call output cap (issue #712) — pre-existing settings.json lacks the
      // field and picks up the 0 default (= built-in per-strategy defaults).
      maxOutputTokens: clampMaxOutputTokens(stored.llm?.maxOutputTokens, DEFAULTS.llm.maxOutputTokens),
      // Discovery-round override — pre-existing settings.json lacks the field
      // and picks up the 0 default (= follow the provider capability table), so
      // an upgraded install behaves exactly as it did before the setting existed.
      discoverySteps: clampDiscoverySteps(stored.llm?.discoverySteps, DEFAULTS.llm.discoverySteps),
      exemptRequests:
        typeof stored.llm?.exemptRequests === 'boolean'
          ? stored.llm.exemptRequests
          : DEFAULTS.llm.exemptRequests,
      debugRawRequests:
        typeof stored.llm?.debugRawRequests === 'boolean'
          ? stored.llm.debugRawRequests
          : DEFAULTS.llm.debugRawRequests,
      // Backup leg — same connection fields as the primary, coerced identically.
      fallback: (() => {
        const fb = stored.llm?.fallback || {};
        return {
          enabled: typeof fb.enabled === 'boolean' ? fb.enabled : DEFAULTS.llm.fallback.enabled,
          shareTagging:
            typeof fb.shareTagging === 'boolean' ? fb.shareTagging : DEFAULTS.llm.fallback.shareTagging,
          provider: LLM_PROVIDERS.includes(fb.provider)
            ? fb.provider
            : DEFAULTS.llm.fallback.provider,
          model: typeof fb.model === 'string' ? fb.model.trim() : DEFAULTS.llm.fallback.model,
          // Legacy fallback slot migrated into settings.llm.keys above, then
          // cleared. The fallback resolves its key from `keys[fb.provider]`.
          apiKey: '',
          ollamaUrl:
            typeof fb.ollamaUrl === 'string' ? fb.ollamaUrl.trim() : DEFAULTS.llm.fallback.ollamaUrl,
          providerBaseUrls: fbBaseUrls,
          baseUrl: fbBaseUrls[fbProvider]
            ?? (typeof fb.baseUrl === 'string' ? fb.baseUrl.trim() : DEFAULTS.llm.fallback.baseUrl),
          headers: normalizeLlmHeaders(fb.headers),
          bodyParams: normalizeLlmBodyParams(fb.bodyParams, 'llm.fallback.bodyParams'),
          toolCallBodyParams: normalizeLlmBodyParams(fb.toolCallBodyParams, 'llm.fallback.toolCallBodyParams'),
          compatibleMode: storedCompatibleMode(fb.compatibleMode, !!stored.llm?.fallback, DEFAULTS.llm.fallback.compatibleMode),
          reasoning:
            typeof fb.reasoning === 'boolean' ? fb.reasoning : DEFAULTS.llm.fallback.reasoning,
          reasoningEffort: normalizeReasoningEffort(fb.reasoningEffort),
          callRouting: fb.callRouting === true,
          callModels: normalizeCallModels(fb.callModels),
          toolChoice: fb.toolChoice === 'auto' ? 'auto' : DEFAULTS.llm.fallback.toolChoice,
          numCtx: clampNumCtx(fb.numCtx, DEFAULTS.llm.fallback.numCtx),
          repeatPenalty: clampRepeatPenalty(fb.repeatPenalty, DEFAULTS.llm.fallback.repeatPenalty),
          geminiSafety: normalizeGeminiSafety(fb.geminiSafety),
          discoverySteps: clampDiscoverySteps(fb.discoverySteps, DEFAULTS.llm.fallback.discoverySteps),
        };
      })(),
    },
    search: {
      provider: SEARCH_PROVIDERS.includes(stored.search?.provider)
        ? stored.search.provider
        : DEFAULTS.search.provider,
      apiKey: typeof stored.search?.apiKey === 'string' ? stored.search.apiKey : '',
      baseUrl: typeof stored.search?.baseUrl === 'string' ? stored.search.baseUrl : DEFAULTS.search.baseUrl,
      searxngEngines:
        typeof stored.search?.searxngEngines === 'string'
          ? stored.search.searxngEngines
          : DEFAULTS.search.searxngEngines,
    },
    embedding: {
      enabled:
        typeof stored.embedding?.enabled === 'boolean'
          ? stored.embedding.enabled
          : DEFAULTS.embedding.enabled,
      provider:
        typeof stored.embedding?.provider === 'string'
          ? stored.embedding.provider.trim()
          : DEFAULTS.embedding.provider,
      model:
        typeof stored.embedding?.model === 'string'
          ? stored.embedding.model.trim()
          : DEFAULTS.embedding.model,
      providerBaseUrls: embedBaseUrls,
      // Derived with the effective provider (own, else the chat provider) so a
      // dedicated embedding URL keeps working when the provider is inherited.
      baseUrl: embedBaseUrls[embedProvider]
        ?? (typeof stored.embedding?.baseUrl === 'string' ? stored.embedding.baseUrl.trim() : DEFAULTS.embedding.baseUrl),
      ollamaUrl:
        typeof stored.embedding?.ollamaUrl === 'string'
          ? stored.embedding.ollamaUrl.trim()
          : DEFAULTS.embedding.ollamaUrl,
      apiKey:
        typeof stored.embedding?.apiKey === 'string'
          ? stored.embedding.apiKey.trim()
          : DEFAULTS.embedding.apiKey,
      headers: normalizeLlmHeaders(stored.embedding?.headers),
      seedCount:
        Number.isFinite(stored.embedding?.seedCount) && stored.embedding.seedCount >= 0
          ? Math.floor(stored.embedding.seedCount)
          : DEFAULTS.embedding.seedCount,
      knnNeighbours:
        Number.isFinite(stored.embedding?.knnNeighbours) && stored.embedding.knnNeighbours >= 1
          ? Math.floor(stored.embedding.knnNeighbours)
          : DEFAULTS.embedding.knnNeighbours,
      moodVoteThreshold:
        Number.isFinite(stored.embedding?.moodVoteThreshold)
          ? clamp01(stored.embedding.moodVoteThreshold)
          : DEFAULTS.embedding.moodVoteThreshold,
      confidenceThreshold:
        Number.isFinite(stored.embedding?.confidenceThreshold)
          ? clamp01(stored.embedding.confidenceThreshold)
          : DEFAULTS.embedding.confidenceThreshold,
      maxActiveLearningRounds:
        Number.isFinite(stored.embedding?.maxActiveLearningRounds)
        && stored.embedding.maxActiveLearningRounds >= 0
          ? Math.floor(stored.embedding.maxActiveLearningRounds)
          : DEFAULTS.embedding.maxActiveLearningRounds,
      audioFusionWeight:
        Number.isFinite(stored.embedding?.audioFusionWeight)
          ? clamp01(stored.embedding.audioFusionWeight)
          : DEFAULTS.embedding.audioFusionWeight,
      audioEnergy: {
        fillEmpty:
          typeof stored.embedding?.audioEnergy?.fillEmpty === 'boolean'
            ? stored.embedding.audioEnergy.fillEmpty
            : DEFAULTS.embedding.audioEnergy.fillEmpty,
        overruleLlm:
          typeof stored.embedding?.audioEnergy?.overruleLlm === 'boolean'
            ? stored.embedding.audioEnergy.overruleLlm
            : DEFAULTS.embedding.audioEnergy.overruleLlm,
      },
      batchSize:
        Number.isFinite(stored.embedding?.batchSize) && stored.embedding.batchSize >= 1
          ? Math.max(1, Math.min(50, Math.floor(stored.embedding.batchSize)))
          : DEFAULTS.embedding.batchSize,
      enrichment: {
        lastfmTags:
          typeof stored.embedding?.enrichment?.lastfmTags === 'boolean'
            ? stored.embedding.enrichment.lastfmTags
            : DEFAULTS.embedding.enrichment.lastfmTags,
        lastfmTrackTags:
          typeof stored.embedding?.enrichment?.lastfmTrackTags === 'boolean'
            ? stored.embedding.enrichment.lastfmTrackTags
            : DEFAULTS.embedding.enrichment.lastfmTrackTags,
        discogsTags:
          typeof stored.embedding?.enrichment?.discogsTags === 'boolean'
            ? stored.embedding.enrichment.discogsTags
            : DEFAULTS.embedding.enrichment.discogsTags,
        lyrics:
          typeof stored.embedding?.enrichment?.lyrics === 'boolean'
            ? stored.embedding.enrichment.lyrics
            : DEFAULTS.embedding.enrichment.lyrics,
        originalYear:
          typeof stored.embedding?.enrichment?.originalYear === 'boolean'
            ? stored.embedding.enrichment.originalYear
            : DEFAULTS.embedding.enrichment.originalYear,
        originalYearRetryDays:
          normalizeYearRetryDays(stored.embedding?.enrichment?.originalYearRetryDays),
      },
    },
    skills: {
      enabled: {
        ...DEFAULTS.skills.enabled,
        ...Object.fromEntries(
          Object.entries(stored.skills?.enabled || {})
            .filter(([, v]) => typeof v === 'boolean')
            // Same rename applied to the operator's enable toggle map so an
            // existing `random-facts: false` carries forward as `curiosity: false`.
            .map(([k, v]) => [SKILL_RENAMES[k] || k, v]),
        ),
      },
    },
    audio: {
      embeddings: typeof stored.audio?.embeddings === 'boolean' ? stored.audio.embeddings : DEFAULTS.audio.embeddings,
      pickTimeHybrid: stored.audio?.pickTimeHybrid === true,
      beatGridBackgroundPaused: stored.audio?.beatGridBackgroundPaused === true,
      beatGridPickTimeDevice: stored.audio?.beatGridPickTimeDevice === 'gpu' ? 'gpu' : 'cpu',
      wholeTrackBeatGrids: stored.audio?.wholeTrackBeatGrids === true || stemMixes.movedFromLegacy,
      vocalActivity: typeof stored.audio?.vocalActivity === 'boolean' ? stored.audio.vocalActivity : DEFAULTS.audio.vocalActivity,
      wholeFile: typeof stored.audio?.wholeFile === 'boolean' ? stored.audio.wholeFile : DEFAULTS.audio.wholeFile,
      stemCacheGb: Number.isFinite(stored.audio?.stemCacheGb) && stored.audio.stemCacheGb > 0
        ? stored.audio.stemCacheGb
        : DEFAULTS.audio.stemCacheGb,
      stemOrphanPurgeEnabled:
        typeof stored.audio?.stemOrphanPurgeEnabled === 'boolean'
          ? stored.audio.stemOrphanPurgeEnabled
          : DEFAULTS.audio.stemOrphanPurgeEnabled,
      analyzeQuietOnly:
        typeof stored.audio?.analyzeQuietOnly === 'boolean'
          ? stored.audio.analyzeQuietOnly
          : DEFAULTS.audio.analyzeQuietOnly,
      analyzeQuietMinutes: Number.isFinite(stored.audio?.analyzeQuietMinutes)
        ? Math.max(1, Math.min(120, Math.floor(stored.audio.analyzeQuietMinutes)))
        : DEFAULTS.audio.analyzeQuietMinutes,
    },
    transitions: {
      stemMixes: stemMixes.on,
      stemMixFirst: stored.transitions?.stemMixFirst === 'beats' ? 'beats' : 'blend',
      stemMixesNotice: stemMixes.movedFromLegacy || (stemMixes.on && stored.transitions?.stemMixesNotice === true),
      cacheNewStyleStems: stored.transitions?.cacheNewStyleStems === true,
      pairDrain: typeof stored.transitions?.pairDrain === 'boolean' ? stored.transitions.pairDrain : DEFAULTS.transitions.pairDrain,
      equalPowerCrossfade: typeof stored.transitions?.equalPowerCrossfade === 'boolean' ? stored.transitions.equalPowerCrossfade : DEFAULTS.transitions.equalPowerCrossfade,
      fadeAudibleEnd: typeof stored.transitions?.fadeAudibleEnd === 'boolean' ? stored.transitions.fadeAudibleEnd : DEFAULTS.transitions.fadeAudibleEnd,
      // A hand edit out of range (or not a number) repairs to the default.
      fadeAudibleEndDb:
        typeof stored.transitions?.fadeAudibleEndDb === 'number' &&
        stored.transitions.fadeAudibleEndDb >= BOUNDS.fadeAudibleEndDb.min &&
        stored.transitions.fadeAudibleEndDb <= BOUNDS.fadeAudibleEndDb.max
          ? stored.transitions.fadeAudibleEndDb
          : DEFAULTS.transitions.fadeAudibleEndDb,
      tailFromCurve: typeof stored.transitions?.tailFromCurve === 'boolean' ? stored.transitions.tailFromCurve : DEFAULTS.transitions.tailFromCurve,
      // Per-effect kill switches (#1565) — same absent-means-default repair as
      // every sibling, and the default is `true`, so a stored block missing a
      // field (or missing entirely) normalises to the whole kit on.
      effects: Object.fromEntries(TRANSITION_EFFECTS.map(k => [
        k,
        typeof stored.transitions?.effects?.[k] === 'boolean'
          ? stored.transitions.effects[k]
          : DEFAULTS.transitions.effects[k],
      ])) as typeof DEFAULTS.transitions.effects,
    },
    sfx: {
      enabled: typeof stored.sfx?.enabled === 'boolean' ? stored.sfx.enabled : DEFAULTS.sfx.enabled,
    },
    beds: {
      enabled: typeof stored.beds?.enabled === 'boolean' ? stored.beds.enabled : DEFAULTS.beds.enabled,
      requestIntros: typeof stored.beds?.requestIntros === 'boolean' ? stored.beds.requestIntros : DEFAULTS.beds.requestIntros,
      thresholdSec: Number.isFinite(stored.beds?.thresholdSec) ? stored.beds.thresholdSec : DEFAULTS.beds.thresholdSec,
      crossSec: Number.isFinite(stored.beds?.crossSec) ? stored.beds.crossSec : DEFAULTS.beds.crossSec,
      tailSec: Number.isFinite(stored.beds?.tailSec) ? stored.beds.tailSec : DEFAULTS.beds.tailSec,
    },
    silenceTrim: {
      enabled:
        typeof stored.silenceTrim?.enabled === 'boolean'
          ? stored.silenceTrim.enabled
          : DEFAULTS.silenceTrim.enabled,
      minGapMs: Number.isInteger(stored.silenceTrim?.minGapMs) &&
        stored.silenceTrim.minGapMs >= BOUNDS.silenceTrimMinGapMs.min &&
        stored.silenceTrim.minGapMs <= BOUNDS.silenceTrimMinGapMs.max
        ? stored.silenceTrim.minGapMs
        : DEFAULTS.silenceTrim.minGapMs,
    },
    webhooks: normalizeWebhooks(stored.webhooks),
    webhooksPolicy: {
      trackPlayListenerGated:
        typeof stored.webhooksPolicy?.trackPlayListenerGated === 'boolean'
          ? stored.webhooksPolicy.trackPlayListenerGated
          : DEFAULTS.webhooksPolicy.trackPlayListenerGated,
    },
    scrobble: {
      lastfm: {
        enabled:
          typeof stored.scrobble?.lastfm?.enabled === 'boolean'
            ? stored.scrobble.lastfm.enabled
            : DEFAULTS.scrobble.lastfm.enabled,
        apiKey:
          typeof stored.scrobble?.lastfm?.apiKey === 'string'
            ? stored.scrobble.lastfm.apiKey
            : '',
        apiSecret:
          typeof stored.scrobble?.lastfm?.apiSecret === 'string'
            ? stored.scrobble.lastfm.apiSecret
            : '',
        sessionKey:
          typeof stored.scrobble?.lastfm?.sessionKey === 'string'
            ? stored.scrobble.lastfm.sessionKey
            : '',
        username:
          typeof stored.scrobble?.lastfm?.username === 'string'
            ? stored.scrobble.lastfm.username.trim().slice(0, 40)
            : '',
      },
      listenbrainz: {
        enabled:
          typeof stored.scrobble?.listenbrainz?.enabled === 'boolean'
            ? stored.scrobble.listenbrainz.enabled
            : DEFAULTS.scrobble.listenbrainz.enabled,
        userToken:
          typeof stored.scrobble?.listenbrainz?.userToken === 'string'
            ? stored.scrobble.listenbrainz.userToken
            : '',
        username:
          typeof stored.scrobble?.listenbrainz?.username === 'string'
            ? stored.scrobble.listenbrainz.username.trim().slice(0, 40)
            : '',
        baseUrl:
          typeof stored.scrobble?.listenbrainz?.baseUrl === 'string'
            ? stored.scrobble.listenbrainz.baseUrl.trim().slice(0, 500)
            : '',
      },
      navidrome: {
        enabled:
          typeof stored.scrobble?.navidrome?.enabled === 'boolean'
            ? stored.scrobble.navidrome.enabled
            : DEFAULTS.scrobble.navidrome.enabled,
      },
    },
    // Album cooldown (#1485 FR 3). Bounds-clamped rather than validated: load()
    // is lenient by contract, and this block does NOT spread DEFAULTS — a field
    // missing here saves, works for the process, then vanishes on the next cold
    // load (see controller/CLAUDE.md's THREE edits). Pinned by a cold-load round
    // trip in scripts/picker-album-hours.test.ts.
    picker: {
      albumHours: Number.isFinite(Number(stored.picker?.albumHours))
        ? Math.min(
            PICKER_ALBUM_HOURS_BOUNDS.max,
            Math.max(PICKER_ALBUM_HOURS_BOUNDS.min, Number(stored.picker.albumHours)),
          )
        : DEFAULTS.picker.albumHours,
      // Minimum-track-length floor (#1573). Same lenient clamp, and the same
      // reason it has to be listed HERE and not just in DEFAULTS: this block
      // composes explicitly. The crossfade floor is NOT re-applied on load —
      // load is lenient by contract, and a crossfade lowered after the fact
      // must not delete a floor the operator set deliberately.
      minTrackLengthSeconds:
        coerceMinTrackLengthSeconds(stored.picker?.minTrackLengthSeconds, false)
        ?? DEFAULTS.picker.minTrackLengthSeconds,
    },
    likes: {
      enabled:
        typeof stored.likes?.enabled === 'boolean'
          ? stored.likes.enabled
          : DEFAULTS.likes.enabled,
      starInNavidrome:
        typeof stored.likes?.starInNavidrome === 'boolean'
          ? stored.likes.starInNavidrome
          : DEFAULTS.likes.starInNavidrome,
      influenceDj:
        typeof stored.likes?.influenceDj === 'boolean'
          ? stored.likes.influenceDj
          : DEFAULTS.likes.influenceDj,
      maxTracks: Number.isFinite(Number(stored.likes?.maxTracks))
        ? Math.min(25, Math.max(1, Math.round(Number(stored.likes.maxTracks))))
        : DEFAULTS.likes.maxTracks,
      windowDays: Number.isFinite(Number(stored.likes?.windowDays))
        ? Math.min(365, Math.max(0, Math.round(Number(stored.likes.windowDays))))
        : DEFAULTS.likes.windowDays,
    },
    lyrics: {
      enabled:
        typeof stored.lyrics?.enabled === 'boolean'
          ? stored.lyrics.enabled
          : DEFAULTS.lyrics.enabled,
      lrclib:
        typeof stored.lyrics?.lrclib === 'boolean'
          ? stored.lyrics.lrclib
          : DEFAULTS.lyrics.lrclib,
    },
    musicSource: {
      reportRealPath:
        typeof stored.musicSource?.reportRealPath === 'boolean'
          ? stored.musicSource.reportRealPath
          : DEFAULTS.musicSource.reportRealPath,
    },
  };
  // Recommended defaults an upgrade turns on once for a station already
  // running (settings/defaults-upgrade.ts). A station that never saved holds
  // DEFAULTS, which already say on, so only one that saved has anything to
  // write; boot saves it (applyPendingDefaultsUpgrade).
  const turnOn = pendingTurnOn(storedDefaultsRevision(stored));
  applyTurnOn(loaded, turnOn);
  loaded.defaultsRevision = DEFAULTS_REVISION;
  defaultsUpgradePending = toSaveAtBoot(stored, turnOn);
  setCache(loaded);
  if (typeof stored.timezone === 'string' && stored.timezone.trim() && !loaded.timezone) {
    console.warn(`[settings] ignoring invalid timezone "${stored.timezone.trim()}" — using Auto (container TZ)`);
  }
  setStationTimezone(loaded.timezone);
  // Same shape, same reason (#1619): the queue subscribes to a real ownership
  // change so it can restart the rotate's boundary count, and it cannot be
  // called from here directly without closing a settings ↔ queue cycle.
  setJingleRotateOwner(jingleRotateOwner(loaded), loaded.jinglePlacement);
  return loaded;
}

// Lenient normalizer — used by load(). Drops invalid entries silently rather
// than failing the whole boot.

/** Validate and compose a patch without persisting it or publishing its effective settings.
 *  `alexaCeilingFallback` is a backup restore's alone (routes/backup.ts): an
 *  Alexa mount the restored flags turn on but this station's bitrate ceiling
 *  switches off falls back to MP3, with a line in `notes`, rather than refusing
 *  the whole backup. Every other save refuses it. */
export async function prepareUpdate(
  patch,
  { themeIds, alexaCeilingFallback = false }: { themeIds?: ReadonlySet<string>; alexaCeilingFallback?: boolean } = {},
) {
  const cur = await load();
  const next = JSON.parse(JSON.stringify(cur));
  let restart = false;
  const notes: string[] = [];

  // On the shared schema (#1348) — see settings/patch-registry.ts. The schema
  // says what the value may BE; whether applying it costs a mixer restart stays
  // here, because that is a property of the transition, not of the value.
  if ('jingleRatio' in patch) {
    const v = parseSettingsPatchKey<number>('jingleRatio', patch.jingleRatio);
    if (v !== cur.jingleRatio) {
      next.jingleRatio = v;
      restart = true;
    }
  }
  // Who counts the tracks (#1619). Same restart flag as the ratio itself and
  // for the same reason: this key's whole effect on the mixer is the value
  // written into liquidsoap_jingle_ratio.txt, which is read once at startup.
  // Until that restart the mixer is still rotating on its old ratio, so an
  // operator who flips this and walks away hears both — which is what the
  // control's "needs restart" wording is for.
  if ('jingleRotate' in patch) {
    const v = parseSettingsPatchKey<JingleRotateOwner>('jingleRotate', patch.jingleRotate);
    if (v !== cur.jingleRotate) {
      next.jingleRotate = v;
      restart = true;
    }
  }
  if ('jinglePlacement' in patch) {
    const v = parseSettingsPatchKey<typeof cur.jinglePlacement>('jinglePlacement', patch.jinglePlacement);
    if (v !== cur.jinglePlacement) {
      next.jinglePlacement = v;
      restart = true;
    }
  }
  if ('crossfadeDuration' in patch) {
    const v = parseSettingsPatchKey<number>('crossfadeDuration', patch.crossfadeDuration);
    if (v !== cur.crossfadeDuration) {
      next.crossfadeDuration = v;
      restart = true;
    }
  }
  if ('ducking' in patch) {
    const dk = parseSettingsPatchKey<{ voice?: number; intro?: number }>('ducking', patch.ducking);
    // Per-field change gating, like every other liquidsoap_*.txt key: the panel
    // posts the whole block, and a restart banner on an untouched pair is how a
    // save of something else drags the mixer down with it.
    if (dk.voice !== undefined && dk.voice !== cur.ducking.voice) {
      next.ducking.voice = dk.voice;
      restart = true;
    }
    if (dk.intro !== undefined && dk.intro !== cur.ducking.intro) {
      next.ducking.intro = dk.intro;
      restart = true;
    }
  }
  if ('maxTrackLengthMode' in patch) {
    next.maxTrackLengthMode = parseSettingsPatchKey('maxTrackLengthMode', patch.maxTrackLengthMode);
  }
  if ('maxTrackSeconds' in patch || 'maxTrackMinutes' in patch) {
    // The bound lives once, in the shared schema — this applies it to the
    // RESOLVED value (seconds, or the legacy minutes alias × 60), which is the
    // figure the precedence rule actually selected.
    const parsedCap = maxTrackSecondsValueSchema(BOUNDS.maxTrackSeconds).safeParse(
      rawMaxTrackSec(patch),
    );
    if (!parsedCap.success) throw new Error(parsedCap.error.issues[0].message);
    const v = parsedCap.data;
    // Non-zero caps must clear the crossfade-relative floor (0 = unlimited stays
    // allowed): the track crossfades out starting crossfadeDuration before the
    // cap, so a shorter cap is degenerate / leaves no solo airtime. Uses next's
    // crossfade, already applied above if this same patch changed it.
    const floor = minTrackSeconds(next);
    if (v !== 0 && v < floor) {
      throw new Error(
        `maxTrackSeconds must be 0 (no limit) or at least ${floor}s`,
      );
    }
    // Read live by queue.drainToLiquidsoap + the auto-playlist refresh to stamp
    // liq_cue_out; no Liquidsoap file is written, so no restart.
    next.maxTrackSeconds = v;
  }
  if ('archive' in patch) {
    const a = parseSettingsPatchKey<{
      enabled?: boolean;
      bitrate?: number;
      retentionDays?: number;
    }>('archive', patch.archive);
    if (a.enabled !== undefined && a.enabled !== cur.archive.enabled) {
      next.archive.enabled = a.enabled;
      restart = true;
    }
    if (a.bitrate !== undefined && a.bitrate !== cur.archive.bitrate) {
      next.archive.bitrate = a.bitrate;
      restart = true;
    }
    if (a.retentionDays !== undefined) {
      // Enforced controller-side (scheduler cleanup), no Liquidsoap file or
      // restart involved.
      next.archive.retentionDays = a.retentionDays;
    }
  }
  if ('backups' in patch) {
    const b = parseSettingsPatchKey<Partial<ScheduledBackupSettings>>(
      'backups',
      patch.backups,
    );
    // Read live by the scheduler's hourly tick — nothing is handed to
    // Liquidsoap, so no restart, and a cadence change takes effect on the next
    // tick rather than needing one.
    if (b.cadence !== undefined) next.backups.cadence = b.cadence;
    if (b.keep !== undefined) next.backups.keep = b.keep;
  }
  if ('tagger' in patch) {
    const t = parseSettingsPatchKey<{
      auto?: Partial<Omit<TaggerAutoSettings, 'steps'>> & { steps?: Partial<TaggerAutoSettings['steps']> };
    }>('tagger', patch.tagger);
    // Read live by the scheduler's tick: no Liquidsoap file, no restart.
    const a = t.auto;
    if (a) {
      const auto = { ...next.tagger.auto, steps: { ...next.tagger.auto.steps } };
      if (a.mode !== undefined) auto.mode = a.mode;
      if (a.time !== undefined) auto.time = a.time;
      if (a.limit !== undefined) auto.limit = a.limit;
      if (a.steps) {
        for (const [k, v] of Object.entries(a.steps)) {
          if (v !== undefined) auto.steps[k as keyof TaggerAutoSettings['steps']] = v;
        }
      }
      next.tagger = { ...next.tagger, auto };
    }
  }
  if ('stream' in patch) {
    const st = parseSettingsPatchKey<Record<string, number | boolean | undefined>>(
      'stream',
      patch.stream,
    );
    // Every encoder field restarts the mixer, and only on a real change against
    // `cur` — the schema validated the value, this decides the transition cost.
    for (const k of [
      'opusEnabled',
      'opusBitrate',
      'flacEnabled',
      'flacTitles',
      'aacEnabled',
      'aacBitrate',
      'bitrate',
    ] as const) {
      if (st[k] !== undefined && st[k] !== (cur.stream as Record<string, unknown>)[k]) {
        (next.stream as Record<string, unknown>)[k] = st[k];
        restart = true;
      }
    }
    // Listener-side buffer depth (Icecast <burst-size>, seconds). Deep survives
    // a dead zone but sits further behind the live edge; shallow syncs tighter
    // and stalls more. 0 disables burst-on-connect. Capped at 60s: past that a
    // listener is a full minute behind and <queue-size> (which must comfortably
    // exceed the burst) gets unreasonable.
    //
    // restart=true is not just a mixer concern — burst lives in icecast.xml,
    // rendered once by the broadcast entrypoint at container boot. It applies
    // anyway because liquidsoap and icecast share a container the entrypoint
    // `wait -n`s on: the telnet restart shuts liquidsoap down, the container
    // bounces, and the template re-renders on the way back up.
    //
    // Change-gated against `cur` like the encoder fields above, which needs
    // load() to actually compose bufferSeconds — while it didn't, `cur` read
    // `undefined` on every cold-loaded process, so this fired unconditionally
    // AND the operator's value was lost on restart. Kept out of the loop above
    // because it is not an encoder field and restarts for a different reason.
    if (st.bufferSeconds !== undefined && st.bufferSeconds !== cur.stream.bufferSeconds) {
      next.stream.bufferSeconds = st.bufferSeconds as number;
      restart = true;
    }
    // Concurrent-listener ceiling (Icecast <limits><clients>). Same lifecycle
    // as bufferSeconds above — icecast.xml, rendered once at container boot —
    // so the same change-gate and the same restart=true. What differs is that
    // an ICECAST_MAX_CLIENTS in the broadcast container's environment WINS at
    // render time, so this save can legitimately be a no-op on air; the
    // entrypoint logs which source it took and the admin hint says so.
    if (st.maxListeners !== undefined && st.maxListeners !== cur.stream.maxListeners) {
      next.stream.maxListeners = st.maxListeners as number;
      restart = true;
    }
    // Idle pause is enforced controller-side over telnet (broadcast/
    // stream-idle.ts) — no Liquidsoap boot file, no mixer restart. Turning it
    // off mid-idle is handled by the monitor's next tick, which resumes the
    // programme.
    if (st.idleWhenEmpty !== undefined) {
      next.stream.idleWhenEmpty = st.idleWhenEmpty as boolean;
    }
    if (st.idleAfterMinutes !== undefined) {
      next.stream.idleAfterMinutes = st.idleAfterMinutes as number;
    }
    // Listener-country fallbacks. Read live per beacon (routes/audience.ts,
    // broadcast/geoip.ts), so neither needs a Liquidsoap file nor a restart —
    // they touch analytics, not the encoder chain. Clearing either to '' is a
    // legitimate save, which is why there is no truthiness guard.
    for (const k of ['countryHeader', 'geoipDbPath'] as const) {
      if (st[k] !== undefined) (next.stream as Record<string, unknown>)[k] = st[k];
    }
  }
  if ('loudness' in patch) {
    // Read live by queue.applyLoudnessGain when each track is annotated — no
    // Liquidsoap file, no restart. Applies from the next queued track.
    const lo = parseSettingsPatchKey<Record<string, unknown>>('loudness', patch.loudness);
    for (const k of ['targetLufs', 'maxBoostDb', 'source'] as const) {
      if (lo[k] !== undefined) (next.loudness as Record<string, unknown>)[k] = lo[k];
    }
  }
  if ('weather' in patch) {
    const w = parseSettingsPatchKey<Record<string, unknown>>('weather', patch.weather);
    // locationName / onAirLocation come back `undefined` when the schema
    // decided to IGNORE the value (non-string, or blank for locationName) —
    // the same silent drop the typeof guards did here.
    for (const k of ['lat', 'lng', 'locationName', 'onAirLocation', 'units'] as const) {
      if (w[k] !== undefined) (next.weather as Record<string, unknown>)[k] = w[k];
    }
  }
  if ('station' in patch) {
    // The schema resolves '' to the product default; the restart decision is
    // still a comparison against `cur` and stays here.
    const resolved = parseSettingsPatchKey<string>('station', patch.station);
    if (resolved !== cur.station) {
      restart = true;
    }
    next.station = resolved;
  }
  if ('stationDescription' in patch) {
    // No `restart` — this never reaches the DJ prompt or a liquidsoap_*.txt
    // file; it is read per-request by the web app's generateMetadata().
    next.stationDescription = parseSettingsPatchKey<string>(
      'stationDescription',
      patch.stationDescription,
    );
  }
  if ('timezone' in patch) {
    // '' = back to Auto (container TZ). setStationTimezone() below pushes the
    // accepted value into time.ts's module state — that stays here.
    next.timezone = parseSettingsPatchKey<string>('timezone', patch.timezone);
  }
  if ('locale' in patch) {
    next.locale = parseSettingsPatchKey<string>('locale', patch.locale);
  }
  if ('theme' in patch) {
    const t = parseSettingsPatchKey<{ active?: string }>('theme', patch.theme);
    if (t.active !== undefined) {
      const v = t.active;
      // A stale active theme (a retired built-in renamed in 58c3782b, or a
      // custom theme that isn't on disk) falls back to the built-in default
      // rather than failing the save — same tolerance as shows[].themeId above
      // and the serve-time fallback in GET /themes, and the same precedent as the
      // activeDjPromptId reset. Throwing here aborted the whole restore for any
      // install whose active theme id had since been retired (issue #917).
      const valid = themeIds ? themeIds.has(v) : await isValidThemeId(v);
      next.theme.active = valid ? v : DEFAULT_THEME_ID;
      if (next.theme.active !== v) {
        console.warn(`[theme] active theme "${v}" is not a known theme id — falling back to "${DEFAULT_THEME_ID}"`);
      }
    }
  }
  // Mood system (context-only — no Liquidsoap restart). Validate the vocabulary
  // first so the maps + festivals in the same patch can reference a newly-added
  // mood. The in-use removal guard (assertNoOrphanMoods) runs after shows are
  // validated below, so a same-patch show edit is seen.
  if ('moods' in patch) {
    next.moods = parseSettingsPatchKey('moods', patch.moods);
  }
  // The EFFECTIVE vocabulary — the same-patch one when `moods` rides along.
  // Captured ONCE so the maps, festivals and shows below all judge against the
  // same list; re-deriving per branch is a latent divergence.
  const moodNames = (next.moods || []).map((m: any) => m.name);
  // The mood family needs only the vocabulary; `showIds: null` says this branch
  // is not in a position to check roster membership — shows are validated below.
  const moodCtx = { moodNames, showIds: null, personaIds: null };
  if ('moodSchedule' in patch) {
    next.moodSchedule = parseSettingsPatchKey('moodSchedule', patch.moodSchedule, moodCtx);
  }
  if ('weatherMoods' in patch) {
    next.weatherMoods = parseSettingsPatchKey('weatherMoods', patch.weatherMoods, moodCtx);
  }
  if ('festivals' in patch) {
    next.festivals = parseSettingsPatchKey('festivals', patch.festivals, moodCtx);
  }
  // Prompt-template library. `djPrompts` replaces the whole library;
  // `activeDjPromptId` switches which entry renders ('' = built-in default).
  // The legacy single-field `djPrompt` (onboarding wizard, older clients)
  // still works by mapping onto the library: '' selects the default, custom
  // text reuses the entry with identical text or appends a "Custom prompt".
  if ('djPrompts' in patch) {
    next.djPrompts = validateDjPromptsStrict(patch.djPrompts);
  }
  if ('activeDjPromptId' in patch) {
    next.activeDjPromptId = parseSettingsPatchKey<string>(
      'activeDjPromptId',
      patch.activeDjPromptId,
    );
  }
  if ('djPrompt' in patch) {
    // The length + placeholder rules come from the shared schema; what stays
    // here is the MAPPING onto the library, which reads and writes next.djPrompts.
    const v = parseSettingsPatchKey<string>('djPrompt', patch.djPrompt);
    if (v === '') {
      next.activeDjPromptId = '';
    } else {
      let entry = next.djPrompts.find((p: DjPromptEntry) => p.text === v);
      if (!entry) {
        if (next.djPrompts.length >= DJ_PROMPT_LIMIT) {
          throw new Error(`the prompt library is full (${DJ_PROMPT_LIMIT} entries)`);
        }
        entry = { id: mintId('dp_'), name: 'Custom prompt', text: v };
        next.djPrompts.push(entry);
      }
      next.activeDjPromptId = entry.id;
    }
  }
  if ('djPrompts' in patch || 'activeDjPromptId' in patch || 'djPrompt' in patch) {
    if (
      next.activeDjPromptId &&
      !next.djPrompts.some((p: DjPromptEntry) => p.id === next.activeDjPromptId)
    ) {
      if ('activeDjPromptId' in patch || 'djPrompt' in patch) {
        throw new Error('activeDjPromptId must be "" or the id of a djPrompts entry');
      }
      // A library-only patch removed the entry that was active — fall back to
      // the built-in default rather than failing the save.
      next.activeDjPromptId = '';
    }
    // djPrompt stays the resolved active text — the single field readers use.
    next.djPrompt =
      next.djPrompts.find((p: DjPromptEntry) => p.id === next.activeDjPromptId)?.text ?? '';
  }
  // Station house rules — appended to BOTH prompt paths (scripted talk AND the
  // pick/request/segment agents), which the djPrompt template never reaches
  // (issue #1182). Empty = off, so there's no minimum length.
  if ('djHouseRules' in patch) {
    next.djHouseRules = parseSettingsPatchKey<string>('djHouseRules', patch.djHouseRules);
  }
  // Station clock switch. Applies live — the policy module reads it on every
  // call, so there is no restart and nothing to re-render.
  if ('djSpeakClock' in patch) {
    next.djSpeakClock = parseSettingsPatchKey<boolean>('djSpeakClock', patch.djSpeakClock);
  }
  // Talk placement switch. Applies live for the same reason — broadcast/
  // talk-air.ts reads it on every talk tick, so there is nothing to re-render
  // and no mixer restart.
  if ('djTalkOnlyBetweenTracks' in patch) {
    next.djTalkOnlyBetweenTracks =
      parseSettingsPatchKey<boolean>('djTalkOnlyBetweenTracks', patch.djTalkOnlyBetweenTracks);
  }
  if ('pauseTalkMinSeconds' in patch) {
    next.pauseTalkMinSeconds = parseSettingsPatchKey<number>('pauseTalkMinSeconds', patch.pauseTalkMinSeconds);
  }
  if ('djBehaviour' in patch) {
    const behaviour = parseSettingsPatchKey<{
      showWelcome?: boolean;
      previewNextShow?: boolean;
      sameHostAcknowledgement?: boolean;
      holdDuckBetweenSpeakers?: boolean;
      extendedSleeveNotes?: boolean;
      releaseYearMentions?: string;
      recapLimit?: number;
      recapMinutes?: number;
      recapChars?: number;
    }>(
      'djBehaviour', patch.djBehaviour,
    );
    for (const key of ['showWelcome', 'previewNextShow', 'sameHostAcknowledgement', 'holdDuckBetweenSpeakers', 'extendedSleeveNotes'] as const) {
      if (behaviour[key] !== undefined) next.djBehaviour[key] = behaviour[key];
    }
    if (behaviour.releaseYearMentions !== undefined) {
      next.djBehaviour.releaseYearMentions = behaviour.releaseYearMentions as typeof next.djBehaviour.releaseYearMentions;
    }
    for (const key of ['recapLimit', 'recapMinutes', 'recapChars'] as const) {
      if (behaviour[key] !== undefined) next.djBehaviour[key] = behaviour[key];
    }
  }
  if ('handover' in patch) {
    // No mixer restart: the offset is read live by broadcast/handover-policy.ts
    // at each programme tick, not handed to liquidsoap as a startup file.
    const hv = parseSettingsPatchKey<{ offsetMinutes?: number }>('handover', patch.handover);
    if (hv.offsetMinutes !== undefined) next.handover.offsetMinutes = hv.offsetMinutes;
  }
  if ('mic' in patch) {
    // `enabled` is a liquidsoap_mic_enabled.txt handoff, read at the mixer's
    // next start; `maxSeconds` is read live by routes/mic.ts.
    const mc = parseSettingsPatchKey<{ enabled?: boolean; maxSeconds?: number }>('mic', patch.mic);
    next.mic = { ...next.mic };
    if (mc.enabled !== undefined && mc.enabled !== cur.mic.enabled) {
      next.mic.enabled = mc.enabled;
      restart = true;
    }
    if (mc.maxSeconds !== undefined) next.mic.maxSeconds = mc.maxSeconds;
  }
  if ('autoReturn' in patch) {
    // No restart: broadcast/auto-return-policy.ts reads it on every tick.
    const ar = parseSettingsPatchKey<{ minutes?: number }>('autoReturn', patch.autoReturn);
    if (ar.minutes !== undefined) next.autoReturn = { ...next.autoReturn, minutes: ar.minutes };
  }
  // Show-boundary fade (#1574). Read live by the drain (it stamps liq_cue_out
  // on the next pick that would cross a show change), so no restart and no
  // Liquidsoap handoff file.
  if ('fadeAtShowEnd' in patch) {
    next.fadeAtShowEnd = parseSettingsPatchKey<boolean>('fadeAtShowEnd', patch.fadeAtShowEnd);
  }
  if ('personas' in patch) {
    next.personas = validatePersonasStrict(patch.personas);
    next.subShows = normalizeSubShowsSettings(
      next.subShows,
      next.personas.map((persona: { id: string }) => persona.id),
    );
  }
  if ('subShows' in patch) {
    const subShowsPatch = parseSettingsPatchKey<Partial<ReturnType<typeof normalizeSubShowsSettings>>>('subShows', patch.subShows, {
      ...moodCtx,
      personaIds: (next.personas || []).map((persona: { id: string }) => persona.id),
    });
    const rawSubShowsPatch = patch.subShows as Record<string, unknown>;
    next.subShows = {
      ...next.subShows,
      ...(Object.hasOwn(rawSubShowsPatch, 'eligibleHostPersonaIds') ? { eligibleHostPersonaIds: subShowsPatch.eligibleHostPersonaIds } : {}),
      ...(Object.hasOwn(rawSubShowsPatch, 'eligibleGuestPersonaIds') ? { eligibleGuestPersonaIds: subShowsPatch.eligibleGuestPersonaIds } : {}),
      ...(Object.hasOwn(rawSubShowsPatch, 'eligibleSkillNames') ? { eligibleSkillNames: subShowsPatch.eligibleSkillNames } : {}),
    };
  }
  if ('shows' in patch) {
    // Snapshot the theme registry once so the validator can stay sync.
    // listThemes() returns built-ins + cached user themes (30 s TTL) — same
    // source the picker reads.
    const allowedThemeIds = themeIds ? new Set(themeIds) : new Set((await listThemes()).map(t => t.id));
    next.shows = validateShowsStrict(patch.shows, next.personas, allowedThemeIds, moodNames);
  }
  if ('schedule' in patch) {
    next.schedule = validateScheduleStrict(patch.schedule, next.shows);
  }
  if ('scheduleOverride' in patch) {
    next.scheduleOverride = validateScheduleOverrideStrict(patch.scheduleOverride, next.shows);
  }
  if ('steer' in patch) {
    next.steer = validateSteerStrict(patch.steer);
  }
  // In-use removal guard: run once the vocabulary AND any same-patch shows are
  // validated, so a mood dropped from the vocab is rejected only if something
  // still references it.
  if ('moods' in patch) {
    assertNoOrphanMoods(next);
  }
  if ('activePersonaId' in patch) {
    if (!next.personas.some(p => p.id === patch.activePersonaId)) {
      throw new Error('activePersonaId must reference an existing persona');
    }
    next.activePersonaId = patch.activePersonaId;
  }
  if ('tts' in patch) {
    const t = patch.tts || {};
    const levelling = parseSettingsPatchKey<TtsPatch>('tts', t);
    if (levelling.voiceLevelling !== undefined) next.tts.voiceLevelling = levelling.voiceLevelling;
    if (t.defaultEngine !== undefined) {
      if (!TTS_ENGINES.includes(t.defaultEngine)) {
        throw new Error(`tts.defaultEngine must be one of: ${TTS_ENGINES.join(', ')}`);
      }
      next.tts.defaultEngine = t.defaultEngine;
    }
    if (t.enabled !== undefined) {
      if (typeof t.enabled !== 'boolean') {
        throw new Error('tts.enabled must be a boolean');
      }
      next.tts.enabled = t.enabled;
    }
    if (t.fallback !== undefined) {
      const fb = t.fallback || {};
      if (fb.enabled !== undefined && typeof fb.enabled !== 'boolean') {
        throw new Error('tts.fallback.enabled must be a boolean');
      }
      // Same strict validator every persona voice slot goes through, so the
      // per-engine voice rules are enforced identically — `where` names the
      // full path, so a bad value reads `tts.fallback.voice must ...`.
      // Deliberately NO cross-field rule of the llm.fallback
      // "openai-compatible needs baseUrl" kind: a cloud fallback whose provider
      // has no key simply fails engineUsable() and is skipped at rescue time,
      // which degrades to the local floor rather than blocking the save.
      const slot = validateTtsBlock(
        { ...next.tts.fallback, ...fb },
        'tts.fallback',
      );
      next.tts.fallback = {
        enabled: fb.enabled !== undefined ? fb.enabled : next.tts.fallback.enabled,
        engine: slot.engine,
        voice: slot.voice,
        cloudProvider: slot.cloudProvider,
      };
    }
    if (t.heavyEnabled !== undefined) {
      if (typeof t.heavyEnabled !== 'boolean') {
        throw new Error('tts.heavyEnabled must be a boolean');
      }
      next.tts.heavyEnabled = t.heavyEnabled;
    }
    if (t.kokoro !== undefined) {
      const k = t.kokoro || {};
      if (k.voice !== undefined) {
        const v = String(k.voice).trim();
        if (!KOKORO_VOICE_RE.test(v)) {
          throw new Error('tts.kokoro.voice must match <lang><gender>_<name>, e.g. bf_isabella');
        }
        next.tts.kokoro.voice = v;
      }
      if (k.lang !== undefined) {
        // Canonicalise before validating so a pre-#1213 client still posting
        // `fr` lands on `fr-fr` rather than being rejected outright.
        const v = canonicalKokoroLang(String(k.lang).trim());
        if (v && !KOKORO_LANG_RE.test(v)) {
          throw new Error(`tts.kokoro.lang must be one of: ${KOKORO_LANGS.join(', ')}`);
        }
        next.tts.kokoro.lang = v;
      }
    }
    if (t.chatterbox !== undefined) {
      const cb = t.chatterbox || {};
      if (cb.referenceVoice !== undefined) {
        const v = String(cb.referenceVoice).trim();
        if (v && !CHATTERBOX_VOICE_RE.test(v)) {
          throw new Error(
            'tts.chatterbox.referenceVoice must be a .wav filename (no path), or empty for the default voice',
          );
        }
        next.tts.chatterbox.referenceVoice = v;
      }
    }
    if (t.pocketTts !== undefined) {
      const pt = t.pocketTts || {};
      if (pt.voice !== undefined) {
        const v = String(pt.voice).trim();
        // Built-in id OR shared-folder .wav filename (issue #213).
        if (!POCKET_TTS_VOICE_RE.test(v) && !CHATTERBOX_VOICE_RE.test(v)) {
          throw new Error(
            'tts.pocketTts.voice must be a built-in voice id (e.g. alba) or a .wav filename',
          );
        }
        next.tts.pocketTts.voice = v;
      }
      if (pt.lang !== undefined) {
        const v = String(pt.lang).trim().toLowerCase();
        if (v && !POCKET_TTS_LANGUAGE_RE.test(v)) {
          throw new Error(`tts.pocketTts.lang must be empty or one of: ${POCKET_TTS_LANGUAGES.join(', ')}`);
        }
        next.tts.pocketTts.lang = v;
      }
    }
    if (t.gemini !== undefined) {
      const gm = t.gemini || {};
      if (gm.model !== undefined) {
        // '' is meaningful and allowed: it means "use the engine's fallback
        // chain", which is how a station that never chose a model should read.
        const v = String(gm.model).trim();
        if (v && !(GEMINI_TTS_MODELS as readonly string[]).includes(v)) {
          throw new Error(`tts.gemini.model must be one of: ${GEMINI_TTS_MODELS.join(', ')}`);
        }
        next.tts.gemini.model = v;
      }
      if (gm.voice !== undefined) {
        const v = String(gm.voice).trim();
        // A voice must be one Google accepts. Left to speak time it becomes a
        // 400 from deep inside the request and the operator reads a stack trace
        // instead of a form error. A DESIGNED or REPLICATED id (`voice_…`,
        // `voicekey_…`) is deliberately NOT in this list: it is an opaque
        // per-project handle this code cannot validate, and refusing it would
        // break custom voices outright.
        //
        // The Extended Voice Library adds a third accepted form, and this check
        // is LOOSER than the runtime gate on purpose: the membership index can
        // be cold (no key, or Google unreachable at boot), and refusing to save
        // a real voice the operator just browsed to would be the worse failure.
        // `looksLikeLibraryId` catches obvious garbage; anything that slips
        // through degrades at speak time to the station voice, which is the
        // graceful path that already exists.
        if (v
          && !/^(voice|voicekey)_/i.test(v)
          && !(GEMINI_TTS_VOICES as readonly string[]).includes(v)
          && !isLibraryVoice(v)
          && !looksLikeLibraryId(v)) {
          throw new Error(`tts.gemini.voice must be one of: ${GEMINI_TTS_VOICES.join(', ')}, a voice_… / voicekey_… id, or a voice from the Extended Voice Library`);
        }
        if (!v) throw new Error('tts.gemini.voice must not be blank');
        next.tts.gemini.voice = v;
      }
      if (gm.pronunciation !== undefined) {
        // Free text, deliberately NOT validated against a list — it is a natural
        // language instruction ("Sook rhymes with look"), so any grammar is
        // legitimate. Capped because it rides EVERY render inside the engine's
        // style budget alongside the persona's voiceStyle and soul excerpt.
        const v = String(gm.pronunciation).trim();
        if (v.length > GEMINI_PRONUNCIATION_MAX) {
          throw new Error(`tts.gemini.pronunciation must be at most ${GEMINI_PRONUNCIATION_MAX} characters`);
        }
        next.tts.gemini.pronunciation = v;
      }
      if (gm.libraryLanguage !== undefined) {
        // A BCP-47 tag or empty ("every language"). Validated SHAPE-only: the
        // set of languages Google serves is a moving target and a static enum
        // here would refuse a tag the operator can plainly see in AI Studio.
        // Canonicalised so the admin dropdown cannot hold three spellings of one
        // language. Saving this is never required to make a voice work — it only
        // chooses which page of the catalogue the browser opens on.
        const v = normalizeGeminiLibraryLanguage(gm.libraryLanguage);
        if (!isGeminiLibraryLanguage(v)) {
          throw new Error(
            `tts.gemini.libraryLanguage must be a BCP-47 language tag such as en-AU, or blank for every language`,
          );
        }
        next.tts.gemini.libraryLanguage = v;
      }
    }
    if (t.cloud !== undefined) {
      const c = t.cloud || {};
      const savedCloudProvider = next.tts.cloud.provider;
      if (c.enabled !== undefined) {
        next.tts.cloud.enabled = !!c.enabled;
      }
      if (c.provider !== undefined) {
        if (!TTS_CLOUD_PROVIDERS.includes(c.provider)) {
          throw new Error(`tts.cloud.provider must be one of: ${TTS_CLOUD_PROVIDERS.join(', ')}`);
        }
        next.tts.cloud.provider = c.provider;
      }
      // A patch that names Fish Audio without a model keeps the saved one, which
      // may be longer than its client sends, so that is judged too.
      const isFish = next.tts.cloud.provider === 'fish-audio';
      if (c.model !== undefined || (isFish && c.provider !== undefined)) {
        const v = String(c.model !== undefined ? c.model : next.tts.cloud.model).trim();
        const max = isFish ? FISH_AUDIO_ID_MAX : MODEL_ID_MAX;
        if (v.length < 1 || v.length > max || /[\r\n]/.test(v)) {
          throw new Error(`tts.cloud.model must be 1-${max} chars with no line breaks`);
        }
        next.tts.cloud.model = v;
      }
      if (c.voice !== undefined) {
        const v = String(c.voice).trim();
        // openai-compatible voices are server-specific (often arbitrary
        // cloning ref names) and may legitimately be blank — let the server
        // pick its own default. openai/elevenlabs require a voice id.
        const provider = c.provider !== undefined ? c.provider : next.tts.cloud.provider;
        const allowEmpty = provider === 'openai-compatible';
        if (v.length > 100 || (!allowEmpty && v.length < 1)) {
          throw new Error(
            allowEmpty
              ? 'tts.cloud.voice must be 0-100 chars'
              : 'tts.cloud.voice must be 1-100 chars',
          );
        }
        next.tts.cloud.voice = v;
      }
      // 'set' is the redaction sentinel from getRedacted() — ignore it so a
      // round-tripped settings form doesn't overwrite the real key.
      if (c.apiKey !== undefined && c.apiKey !== 'set') {
        next.tts.cloud.apiKey = stripSecretControlChars(String(c.apiKey));
      } else if (c.provider !== undefined && c.provider !== savedCloudProvider) {
        // The shared inline slot belongs to the provider that created it. A
        // provider transition without an explicit replacement must clear it,
        // otherwise a managed key can be forwarded to an arbitrary compatible
        // URL (or a compatibility bearer can be reinterpreted as managed).
        next.tts.cloud.apiKey = '';
      }
      // Dedicated compatibility bearer. Unlike the legacy shared slot, this
      // may safely persist while another managed provider is selected globally.
      if (c.compatApiKey !== undefined && c.compatApiKey !== 'set') {
        next.tts.cloud.compatApiKey = stripSecretControlChars(String(c.compatApiKey));
      }
      if (c.baseUrl !== undefined) {
        const v = String(c.baseUrl).trim();
        if (v.length > 200) throw new Error('tts.cloud.baseUrl must be 0-200 chars');
        if (v && !/^https?:\/\//i.test(v)) {
          throw new Error('tts.cloud.baseUrl must start with http:// or https://');
        }
        next.tts.cloud.baseUrl = v.replace(/\/+$/, ''); // strip trailing slashes
      }
      // ElevenLabs voice_settings — clamped, not rejected. The UI sliders can't
      // produce out-of-range values, so a strict throw would only fire for a
      // hand-crafted payload; clamp so the DJ never goes silent on a typo.
      // Applied for every provider on save so switching provider later
      // preserves the operator's tuning, but only spread into providerOptions
      // in cloud-speech.ts when provider === 'elevenlabs' (see there).
      if (c.voiceStability !== undefined) {
        const n = Number(c.voiceStability);
        next.tts.cloud.voiceStability = Number.isFinite(n) ? clamp01(n) : DEFAULTS.tts.cloud.voiceStability;
      }
      if (c.voiceStyle !== undefined) {
        const n = Number(c.voiceStyle);
        next.tts.cloud.voiceStyle = Number.isFinite(n) ? clamp01(n) : DEFAULTS.tts.cloud.voiceStyle;
      }
      if (c.voiceSimilarityBoost !== undefined) {
        const n = Number(c.voiceSimilarityBoost);
        next.tts.cloud.voiceSimilarityBoost = Number.isFinite(n) ? clamp01(n) : DEFAULTS.tts.cloud.voiceSimilarityBoost;
      }
      if (c.voiceUseSpeakerBoost !== undefined) {
        next.tts.cloud.voiceUseSpeakerBoost = !!c.voiceUseSpeakerBoost;
      }
      // openai-compatible: send `speed` upstream vs. stretch locally (see
      // speedDirective / issue #942). Plain boolean coercion — only consulted on
      // the compat path, inert elsewhere.
      if (c.sendSpeed !== undefined) {
        next.tts.cloud.sendSpeed = !!c.sendSpeed;
      }
      // Fish Audio synthesis controls. Clamp numeric knobs like the existing
      // ElevenLabs sliders; reject an unknown enum so a typo cannot silently
      // turn into a provider-side 422 and a different fallback voice.
      if (c.temperature !== undefined) {
        const n = Number(c.temperature);
        next.tts.cloud.temperature = Number.isFinite(n) ? clamp01(n) : DEFAULTS.tts.cloud.temperature;
      }
      if (c.topP !== undefined) {
        const n = Number(c.topP);
        next.tts.cloud.topP = Number.isFinite(n) ? clamp01(n) : DEFAULTS.tts.cloud.topP;
      }
      if (c.latency !== undefined) {
        if (!['low', 'normal', 'balanced'].includes(c.latency)) {
          throw new Error('tts.cloud.latency must be one of: low, normal, balanced');
        }
        next.tts.cloud.latency = c.latency;
      }
      // Extra openai-compatible body fields (issue #1317). Rejected rather than
      // clamped: unlike a slider, a bad param name or type is a request the
      // server 4xxs, which mid-show means a silent drop to a local fallback
      // voice. The rule is shared with the send path — see
      // settings/compat-params.ts.
      if (c.compatParams !== undefined) {
        next.tts.cloud.compatParams = validateCompatParams(c.compatParams);
      }
      // openai-compatible: send the persona's ISO language code (see
      // deliveryHint). A new field, so strict: a non-boolean is refused rather
      // than coerced. load() still repairs a hand-edited value to off.
      if (c.compatSendLanguage !== undefined) {
        if (typeof c.compatSendLanguage !== 'boolean') {
          throw new Error('tts.cloud.compatSendLanguage must be a boolean');
        }
        next.tts.cloud.compatSendLanguage = c.compatSendLanguage;
      }
      // Fish credentials live only in process env/state/secrets.env. Clear the
      // legacy inline compatibility slot on every Fish save so a later provider
      // switch cannot reinterpret a stale bearer as OpenAI/ElevenLabs.
      if (next.tts.cloud.provider === 'fish-audio') {
        next.tts.cloud.apiKey = '';
      }
      // An OpenAI-compatible TTS server has no canonical endpoint — refuse to
      // save the provider without one. Mirrors the LLM-side check below.
      if (next.tts.cloud.provider === 'openai-compatible' && !next.tts.cloud.baseUrl) {
        throw new Error('tts.cloud.baseUrl is required when provider is "openai-compatible"');
      }
    }
    if (t.remote !== undefined) {
      const r = t.remote || {};
      if (r.url !== undefined) {
        const v = String(r.url).trim();
        if (v.length > 200) throw new Error('tts.remote.url must be 0-200 chars');
        if (v) {
          // Full parse (not just a prefix test) so a malformed host/port —
          // e.g. http://host:notaport or http://host:99999 — is rejected at
          // save time instead of silently failing the /health probe later.
          let parsed: URL;
          try {
            parsed = new URL(v);
          } catch {
            throw new Error('tts.remote.url must be a valid http:// or https:// URL');
          }
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('tts.remote.url must start with http:// or https://');
          }
        }
        next.tts.remote.url = v.replace(/\/+$/, ''); // strip trailing slashes
      }
    }
    if (t.gainDb !== undefined) {
      if (typeof t.gainDb !== 'object' || t.gainDb === null || Array.isArray(t.gainDb)) {
        throw new Error('tts.gainDb must be an object keyed by engine');
      }
      for (const key of Object.keys(t.gainDb)) {
        if (!TTS_ENGINES.includes(key)) {
          throw new Error(`tts.gainDb has unknown engine "${key}"; must be one of: ${TTS_ENGINES.join(', ')}`);
        }
        next.tts.gainDb[key] = clampTtsGain(t.gainDb[key]);
      }
    }
    if (t.speed !== undefined) {
      if (typeof t.speed !== 'object' || t.speed === null || Array.isArray(t.speed)) {
        throw new Error('tts.speed must be an object keyed by engine');
      }
      for (const key of Object.keys(t.speed)) {
        if (!TTS_ENGINES.includes(key)) {
          throw new Error(`tts.speed has unknown engine "${key}"; must be one of: ${TTS_ENGINES.join(', ')}`);
        }
        next.tts.speed[key] = clampTtsSpeed(t.speed[key]);
      }
    }
    // Whole-array replace, like festivals — the admin UI always sends the
    // full edited list. No restart: read live on every speak() call.
    if (t.corrections !== undefined) {
      next.tts.corrections = validateTtsCorrectionsStrict(t.corrections);
    }
  }
  if ('llm' in patch) {
    const l = patch.llm || {};
    applyLlmLegPatch(next.llm, l, 'llm');
    // Route the primary inline key into keys[provider] AFTER the provider is
    // resolved, so it's stored under the identity it belongs to (issue #657).
    applyInlineKey(next.llm, next.llm.provider, l.apiKey);
    if (l.pickerAgent !== undefined && l.trackSelection === undefined) {
      next.llm.pickerAgent = !!l.pickerAgent;
      next.llm.trackSelection = next.llm.pickerAgent ? 'agentic' : 'shortlist';
      // Preserve the legacy single-toggle behaviour for API callers and older
      // admin builds that do not yet send the three independent choices. The
      // toggle moved all three together, in BOTH directions: switching it back
      // on must restore agentic requests and segments too.
      const legacyRuntime = next.llm.pickerAgent ? 'agentic' : 'direct';
      if (l.requestMatching === undefined) next.llm.requestMatching = legacyRuntime;
      if (l.segmentRuntime === undefined) next.llm.segmentRuntime = legacyRuntime;
    }
    if (l.trackSelection !== undefined) {
      next.llm.trackSelection = l.trackSelection === 'shortlist' ? 'shortlist' : 'agentic';
      next.llm.pickerAgent = next.llm.trackSelection === 'agentic';
    }
    if (typeof l.shortlistSearchPreparation === 'boolean') {
      next.llm.shortlistSearchPreparation = l.shortlistSearchPreparation;
    }
    if (l.shortlistPasses !== undefined) {
      next.llm.shortlistPasses = clampShortlistPasses(Number(l.shortlistPasses), next.llm.shortlistPasses);
    }
    if (l.guestMusicalLeanings !== undefined) {
      next.llm.guestMusicalLeanings = !!l.guestMusicalLeanings;
    }
    if (l.requestMatching !== undefined) {
      next.llm.requestMatching = l.requestMatching === 'direct' ? 'direct' : 'agentic';
    }
    if (l.segmentRuntime !== undefined) {
      next.llm.segmentRuntime = l.segmentRuntime === 'direct' ? 'direct' : 'agentic';
    }
    if (l.noRepeatWindow !== undefined) {
      next.llm.noRepeatWindow = clampNoRepeatWindow(Number(l.noRepeatWindow), next.llm.noRepeatWindow);
    }
    if (l.artistVarietyWindow !== undefined) {
      next.llm.artistVarietyWindow = clampVarietyWindow(
        Number(l.artistVarietyWindow), next.llm.artistVarietyWindow,
      );
    }
    if (l.genreVarietyWindow !== undefined) {
      next.llm.genreVarietyWindow = clampVarietyWindow(Number(l.genreVarietyWindow), next.llm.genreVarietyWindow);
    }
    if (l.requestWebResolve !== undefined) {
      next.llm.requestWebResolve = !!l.requestWebResolve;
    }
    if (l.requestTimeoutMs !== undefined) {
      const raw: unknown = l.requestTimeoutMs;
      const numeric = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '') ? Number(raw) : NaN;
      next.llm.requestTimeoutMs = clampRequestTimeout(numeric, next.llm.requestTimeoutMs);
    }
    if (l.agentTimeoutMs !== undefined) {
      next.llm.agentTimeoutMs = clampAgentTimeout(Number(l.agentTimeoutMs), next.llm.agentTimeoutMs);
    }
    if (l.pauseWhenEmpty !== undefined) {
      next.llm.pauseWhenEmpty = !!l.pauseWhenEmpty;
    }
    if (l.dailyTokenCap !== undefined) {
      next.llm.dailyTokenCap = clampDailyTokenCap(Number(l.dailyTokenCap), next.llm.dailyTokenCap);
    }
    if (l.budgetSoftPct !== undefined) {
      next.llm.budgetSoftPct = clampBudgetSoftPct(Number(l.budgetSoftPct), next.llm.budgetSoftPct);
    }
    if (l.maxOutputTokens !== undefined) {
      next.llm.maxOutputTokens = clampMaxOutputTokens(Number(l.maxOutputTokens), next.llm.maxOutputTokens);
    }
    if (l.exemptRequests !== undefined) {
      next.llm.exemptRequests = !!l.exemptRequests;
    }
    if (l.debugRawRequests !== undefined) {
      next.llm.debugRawRequests = !!l.debugRawRequests;
    }
    // An OpenAI-compatible provider is useless without a server to talk to.
    if (next.llm.provider === 'openai-compatible' && !next.llm.baseUrl) {
      throw new Error('llm.baseUrl is required when provider is "openai-compatible"');
    }
    // Backup leg — same connection fields, validated identically. The
    // openai-compatible-needs-baseUrl rule is enforced only when the fallback
    // is enabled, so a half-filled, disabled backup never blocks a save.
    if (l.fallback !== undefined) {
      const fb = l.fallback || {};
      if (fb.enabled !== undefined) {
        next.llm.fallback.enabled = !!fb.enabled;
      }
      if (fb.shareTagging !== undefined) {
        next.llm.fallback.shareTagging = !!fb.shareTagging;
      }
      applyLlmLegPatch(next.llm.fallback, fb, 'llm.fallback');
      // Fallback inline key shares the same per-provider map (keys live at
      // next.llm.keys, not under the fallback) — routed by the fallback's
      // resolved provider.
      applyInlineKey(next.llm, next.llm.fallback.provider, fb.apiKey);
      if (
        next.llm.fallback.enabled &&
        next.llm.fallback.provider === 'openai-compatible' &&
        !next.llm.fallback.baseUrl
      ) {
        throw new Error(
          'llm.fallback.baseUrl is required when its provider is "openai-compatible"',
        );
      }
    }
  }
  if ('picker' in patch) {
    const pk = parseSettingsPatchKey<Record<string, unknown>>('picker', patch.picker);
    if (pk.albumHours !== undefined) next.picker.albumHours = pk.albumHours as number;
    if (pk.minTrackLengthSeconds !== undefined) {
      // Whole seconds — the schema's bounds check is deliberately number-like
      // (it also serves albumHours, where a fraction is a real answer), so the
      // rounding lands here rather than widening that shared helper.
      const v = Math.round(pk.minTrackLengthSeconds as number);
      // A positive FLOOR must clear the crossfade-derived minimum, the same
      // figure maxTrackSeconds is bounded by above and for the same reason: a
      // track shorter than 2x the crossfade never gets solo airtime, so the
      // smallest floor worth expressing is the one the mixer already imposes.
      // 0 (= off) always stays allowed, which is what keeps an untouched
      // station byte-identical. Uses next's crossfade, already applied above if
      // this same patch changed it.
      const floor = minTrackSeconds(next);
      if (v !== 0 && v < floor) {
        throw new Error(
          `picker.minTrackLengthSeconds must be 0 (no floor) or at least ${floor}s`,
        );
      }
      // Read live by both pick paths and the auto-playlist refresh; no
      // Liquidsoap file is written, so no mixer restart.
      next.picker.minTrackLengthSeconds = v;
    }
  }
  if ('search' in patch) {
    const sr = parseSettingsPatchKey<Record<string, unknown>>('search', patch.search);
    if (sr.provider !== undefined) next.search.provider = sr.provider as string;
    if (sr.baseUrl !== undefined) next.search.baseUrl = sr.baseUrl as string;
    if (sr.searxngEngines !== undefined) next.search.searxngEngines = sr.searxngEngines as string;
    // 'set' is the redaction sentinel from getRedacted() — ignore it so a
    // round-tripped form doesn't overwrite the real key. Tested against the RAW
    // patch value, not the parsed one: the sentinel means "leave the stored
    // value alone", which is an instruction to the applier rather than a value
    // a schema could return.
    if (sr.apiKey !== undefined && (patch.search as Record<string, unknown>)?.apiKey !== 'set') {
      next.search.apiKey = sr.apiKey as string;
    }
  }
  if ('embedding' in patch) {
    const e = patch.embedding || {};
    if (e.enabled !== undefined) next.embedding.enabled = !!e.enabled;
    if (e.provider !== undefined) {
      const v = String(e.provider).trim();
      // Empty string is meaningful — it means "follow settings.llm.provider".
      if (v && !LLM_PROVIDERS.includes(v)) {
        throw new Error(
          `embedding.provider must be empty or one of: ${LLM_PROVIDERS.join(', ')}`,
        );
      }
      next.embedding.provider = v;
    }
    if (e.model !== undefined) {
      const v = String(e.model).trim();
      if (v.length > MODEL_ID_MAX) throw new Error(`embedding.model must be 0-${MODEL_ID_MAX} chars`);
      next.embedding.model = v;
    }
    // Dedicated embedding endpoint (issue #405). Empty → inherit settings.llm.
    // New path: providerBaseUrls map keyed by provider id (issue #1082).
    if (e.providerBaseUrls !== undefined) {
      if (!e.providerBaseUrls || typeof e.providerBaseUrls !== 'object' || Array.isArray(e.providerBaseUrls)) {
        throw new Error('embedding.providerBaseUrls must be an object map of provider → URL');
      }
      const incoming = e.providerBaseUrls as Record<string, unknown>;
      const existing = (next.embedding.providerBaseUrls as Record<string, string> | undefined) ?? {};
      const merged: Record<string, string> = { ...existing };
      for (const p of Object.keys(incoming)) {
        if (!LLM_PROVIDERS.includes(p)) continue;
        const v = String(incoming[p] ?? '').trim();
        if (v.length > 200) throw new Error(`embedding.providerBaseUrls.${p} must be 0-200 chars`);
        if (v && !/^https?:\/\//i.test(v)) {
          throw new Error(`embedding.providerBaseUrls.${p} must start with http:// or https://`);
        }
        const clean = v.replace(/\/+$/, '');
        if (clean) merged[p] = clean; else delete merged[p];
      }
      next.embedding.providerBaseUrls = merged;
    }
    // Legacy single baseUrl — seed the map under the EFFECTIVE provider (own,
    // else the chat provider) — the same key the admin UI reads and writes.
    // The flat field itself is re-derived after the patch blocks below.
    if (e.baseUrl !== undefined) {
      const v = String(e.baseUrl).trim();
      if (v.length > 200) throw new Error('embedding.baseUrl must be 0-200 chars');
      if (v && !/^https?:\/\//i.test(v)) {
        throw new Error('embedding.baseUrl must start with http:// or https://');
      }
      const clean = v.replace(/\/+$/, '');
      const prov = next.embedding.provider || next.llm.provider || '';
      if (prov && LLM_PROVIDERS.includes(prov)) {
        const urls = (next.embedding.providerBaseUrls as Record<string, string> | undefined) ?? {};
        if (clean) urls[prov] = clean; else delete urls[prov];
        next.embedding.providerBaseUrls = urls;
      }
    }
    if (e.ollamaUrl !== undefined) {
      const v = String(e.ollamaUrl).trim();
      if (v.length > 200) throw new Error('embedding.ollamaUrl must be 0-200 chars');
      if (v && !/^https?:\/\//i.test(v)) {
        throw new Error('embedding.ollamaUrl must start with http:// or https://');
      }
      next.embedding.ollamaUrl = v.replace(/\/+$/, '');
    }
    if (e.apiKey !== undefined && e.apiKey !== 'set') {
      const v = stripSecretControlChars(String(e.apiKey).trim());
      if (v.length > EMBEDDING_API_KEY_MAX) throw new Error(`embedding.apiKey must be 0-${EMBEDDING_API_KEY_MAX} chars`);
      next.embedding.apiKey = v;
    }
    if (e.headers !== undefined) {
      next.embedding.headers = applyCustomHeadersPatch(next.embedding.headers, e.headers, 'embedding');
    }
    if (e.seedCount !== undefined) {
      const v = parseInt(e.seedCount, 10);
      if (!Number.isFinite(v) || v < 0 || v > 50_000) {
        throw new Error('embedding.seedCount must be an integer 0-50000 (0 = auto)');
      }
      next.embedding.seedCount = v;
    }
    if (e.knnNeighbours !== undefined) {
      const v = parseInt(e.knnNeighbours, 10);
      if (!Number.isFinite(v) || v < 1 || v > 50) {
        throw new Error('embedding.knnNeighbours must be an integer 1-50');
      }
      next.embedding.knnNeighbours = v;
    }
    if (e.moodVoteThreshold !== undefined) {
      const v = parseFloat(e.moodVoteThreshold);
      if (!Number.isFinite(v) || v < 0 || v > 1) {
        throw new Error('embedding.moodVoteThreshold must be between 0 and 1');
      }
      next.embedding.moodVoteThreshold = v;
    }
    if (e.confidenceThreshold !== undefined) {
      const v = parseFloat(e.confidenceThreshold);
      if (!Number.isFinite(v) || v < 0 || v > 1) {
        throw new Error('embedding.confidenceThreshold must be between 0 and 1');
      }
      next.embedding.confidenceThreshold = v;
    }
    if (e.maxActiveLearningRounds !== undefined) {
      const v = parseInt(e.maxActiveLearningRounds, 10);
      if (!Number.isFinite(v) || v < 0 || v > 10) {
        throw new Error('embedding.maxActiveLearningRounds must be an integer 0-10');
      }
      next.embedding.maxActiveLearningRounds = v;
    }
    if (e.audioFusionWeight !== undefined) {
      const v = parseFloat(e.audioFusionWeight);
      if (!Number.isFinite(v) || v < 0 || v > 1) {
        throw new Error('embedding.audioFusionWeight must be between 0 and 1');
      }
      next.embedding.audioFusionWeight = v;
    }
    if (e.audioEnergy !== undefined) {
      const ae = e.audioEnergy;
      if (!ae || typeof ae !== 'object' || Array.isArray(ae)) {
        throw new Error('embedding.audioEnergy must be an object');
      }
      for (const key of ['fillEmpty', 'overruleLlm'] as const) {
        if (ae[key] === undefined) continue;
        if (typeof ae[key] !== 'boolean') throw new Error(`embedding.audioEnergy.${key} must be true or false`);
        next.embedding.audioEnergy = { ...next.embedding.audioEnergy, [key]: ae[key] };
      }
    }
    // LLM tag batch size — how many tracks per tagging call. Weaker models
    // truncate/error on large batches, so operators can drop this. Clamp kept in
    // sync with the CLI --batch flag + load() normalisation (music/tag-library.ts).
    if (e.batchSize !== undefined) {
      const v = parseInt(e.batchSize, 10);
      if (!Number.isFinite(v) || v < 1 || v > 50) {
        throw new Error('embedding.batchSize must be an integer 1-50');
      }
      next.embedding.batchSize = v;
    }
    if (e.enrichment !== undefined) {
      const en = e.enrichment || {};
      // Tri-state, like the default: null is auto (on when a Last.fm key is set)
      // and stays null. Coercing it with !! stored false, so a save that kept
      // auto switched enrichment off (#2233).
      if (en.lastfmTags !== undefined) {
        next.embedding.enrichment.lastfmTags = en.lastfmTags === null ? null : !!en.lastfmTags;
      }
      if (en.lastfmTrackTags !== undefined) {
        next.embedding.enrichment.lastfmTrackTags = !!en.lastfmTrackTags;
      }
      if (en.discogsTags !== undefined) {
        next.embedding.enrichment.discogsTags = !!en.discogsTags;
      }
      if (en.lyrics !== undefined) {
        next.embedding.enrichment.lyrics = !!en.lyrics;
      }
      if (en.originalYear !== undefined) {
        next.embedding.enrichment.originalYear = !!en.originalYear;
      }
      if (en.originalYearRetryDays !== undefined) {
        const { min, max } = ORIGINAL_YEAR_RETRY_DAYS_BOUNDS;
        const v = Number(en.originalYearRetryDays);
        if (en.originalYearRetryDays === null || en.originalYearRetryDays === '' || !Number.isInteger(v) || v < min || v > max) {
          throw new Error(`embedding.enrichment.originalYearRetryDays must be an integer ${min}-${max} (0 = never)`);
        }
        next.embedding.enrichment.originalYearRetryDays = v;
      }
    }
  }
  // Re-derive the embedding leg's flat baseUrl on EVERY update, not just when
  // the embedding block was patched: the leg inherits the chat provider when
  // its own is empty, so an llm.provider-only change also moves which map slot
  // is live. Runtime (embeddingCfg) reads the flat field — issues #405/#1082.
  {
    const embedProv = (next.embedding.provider || next.llm.provider || '') as string;
    const embedUrls = (next.embedding.providerBaseUrls as Record<string, string> | undefined) ?? {};
    next.embedding.baseUrl = (embedProv && embedUrls[embedProv]) ? embedUrls[embedProv] : '';
  }
  if ('skills' in patch) {
    const sk = patch.skills || {};
    if (sk.enabled !== undefined) {
      if (sk.enabled === null || typeof sk.enabled !== 'object') {
        throw new Error('skills.enabled must be an object of name → boolean');
      }
      for (const [name, on] of Object.entries(sk.enabled)) {
        if (typeof on !== 'boolean') {
          throw new Error(`skills.enabled.${name} must be a boolean`);
        }
        next.skills.enabled[name] = on;
        // Disabling a skill station-wide also revokes it from every persona
        // that explicitly carries it, so a later re-enable is a fresh
        // per-persona opt-in rather than a silent return. The `null` "all
        // skills" sentinel stays untouched — it means "whatever the station
        // enables", not a list to edit.
        if (!on) {
          for (const p of next.personas) {
            if (Array.isArray(p.skills) && p.skills.includes(name)) {
              p.skills = p.skills.filter((slug: string) => slug !== name);
            }
          }
        }
      }
    }
  }
  if ('audio' in patch) {
    // stemCacheGb throws rather than silently ignoring, matching
    // analyzeQuietMinutes: swallowing an out-of-range value meant the admin UI
    // showed a saved budget the sweep was never using. Ceiling raised
    // 500 → 1000 (#1257) — at the measured ~13 MB/track a 500 GB budget stops
    // short of a ~50k-track library.
    const au = parseSettingsPatchKey<Record<string, unknown>>('audio', patch.audio);
    for (const k of [
      'embeddings',
      'vocalActivity',
      'wholeFile',
      'pickTimeHybrid',
      'beatGridBackgroundPaused',
      'beatGridPickTimeDevice',
      'wholeTrackBeatGrids',
      'stemCacheGb',
      'analyzeQuietOnly',
      'analyzeQuietMinutes',
      'stemOrphanPurgeEnabled',
    ] as const) {
      if (au[k] !== undefined) (next.audio as Record<string, unknown>)[k] = au[k];
    }
  }
  if ('transitions' in patch) {
    const tr = parseSettingsPatchKey<Record<string, unknown>>('transitions', patch.transitions);
    // fadeAudibleEnd(Db) are controller-side cue points read per queued track
    // (music/silence-trim.ts), and tailFromCurve picks which measurement the
    // queue reads (music/tail-levels.ts), so they need no mixer restart.
    for (const k of ['stemMixes', 'stemMixFirst', 'stemMixesNotice', 'cacheNewStyleStems', 'pairDrain', 'fadeAudibleEnd', 'fadeAudibleEndDb', 'tailFromCurve'] as const) {
      if (tr[k] !== undefined) (next.transitions as Record<string, unknown>)[k] = tr[k];
    }
    // Turning stem mixes on turns on what they cannot run without, unless the
    // same save says otherwise.
    if (next.transitions.stemMixes && !cur.transitions.stemMixes) {
      if (tr.pairDrain === undefined) next.transitions.pairDrain = true;
      if ((patch.audio as Record<string, unknown> | undefined)?.wholeTrackBeatGrids === undefined) next.audio.wholeTrackBeatGrids = true;
    }
    if (!next.transitions.stemMixes) next.transitions.stemMixesNotice = false;
    // Read once by the mixer at startup (liquidsoap_equal_power_crossfade.txt),
    // so only an actual change costs a restart, as with crossfadeDuration: the
    // admin form posts the whole block on every save.
    if (tr.equalPowerCrossfade !== undefined && tr.equalPowerCrossfade !== cur.transitions.equalPowerCrossfade) {
      next.transitions.equalPowerCrossfade = tr.equalPowerCrossfade as boolean;
      restart = true;
    }
    // Nested block, so it needs its own per-field loop like scrobble.* does: the
    // flat copy above would replace the whole `effects` object, and a patch that
    // sends only `{ dissolve: false }` would silently reset the other five to
    // whatever the applier happened to write.
    const fx = tr.effects as Record<string, unknown> | undefined;
    if (fx !== undefined) {
      for (const k of TRANSITION_EFFECTS) {
        if (fx[k] !== undefined) (next.transitions.effects as Record<string, unknown>)[k] = fx[k];
      }
    }
  }
  // On the shared schema (#1348). The block schemas keep the branches' own
  // leniency — a non-object block is an empty patch, an absent field is left
  // alone — so this stays a plain "apply what was sent".
  if ('sfx' in patch) {
    const sx = parseSettingsPatchKey<{ enabled?: boolean }>('sfx', patch.sfx);
    if (sx.enabled !== undefined) {
      next.sfx.enabled = sx.enabled;
    }
  }
  if ('beds' in patch) {
    const bd = parseSettingsPatchKey<{
      enabled?: boolean;
      requestIntros?: boolean;
      thresholdSec?: number;
      crossSec?: number;
      tailSec?: number;
    }>('beds', patch.beds);
    if (bd.enabled !== undefined) {
      next.beds.enabled = bd.enabled;
    }
    if (bd.requestIntros !== undefined) {
      next.beds.requestIntros = bd.requestIntros;
    }
    if (bd.thresholdSec !== undefined) {
      next.beds.thresholdSec = bd.thresholdSec;
    }
    if (bd.crossSec !== undefined) {
      next.beds.crossSec = bd.crossSec;
    }
    if (bd.tailSec !== undefined) {
      next.beds.tailSec = bd.tailSec;
    }
  }
  if ('silenceTrim' in patch) {
    const st = parseSettingsPatchKey<{
      enabled?: boolean;
      minGapMs?: number;
    }>('silenceTrim', patch.silenceTrim);
    if (st.enabled !== undefined) {
      next.silenceTrim.enabled = st.enabled;
    }
    if (st.minGapMs !== undefined) {
      next.silenceTrim.minGapMs = st.minGapMs;
    }
  }
  if ('ui' in patch) {
    // `skin` is slug-only — the web registry resolves it and falls back on
    // unknowns, so an invalid value is DROPPED rather than erroring the whole
    // patch. The schema returns undefined for that case, which this skips.
    const ui = parseSettingsPatchKey<Record<string, unknown>>('ui', patch.ui);
    for (const k of ['boothBuddy', 'skin', 'tuneInOverlay'] as const) {
      if (ui[k] !== undefined) (next.ui as Record<string, unknown>)[k] = ui[k];
    }
  }
  if ('alexa' in patch) {
    const ax = parseSettingsPatchKey<Record<string, unknown>>('alexa', patch.alexa);
    if (ax.enabled !== undefined) next.alexa.enabled = ax.enabled as boolean;
    if (ax.skillId !== undefined) next.alexa.skillId = ax.skillId as string;
    if (ax.streamMount !== undefined) next.alexa.streamMount = ax.streamMount as string;
    if (ax.tokenTtlHours !== undefined) next.alexa.tokenTtlHours = ax.tokenTtlHours as number;
    if (ax.intentPolicy !== undefined) next.alexa.intentPolicy = normalizeAlexaIntentPolicy(ax.intentPolicy);
    if (next.alexa.enabled && !next.alexa.skillId) {
      throw new Error('Alexa integration requires a Skill ID before it can be enabled');
    }
  }
  if ('privacy' in patch) {
    // Field rules on the shared schema; the lock-needs-a-password invariant
    // below is NOT one of them — it reads the MERGED state, so a lock turned on
    // by this patch can be satisfied by a password that was already stored.
    const pv = parseSettingsPatchKey<Record<string, unknown>>('privacy', patch.privacy);
    const rawPv = (patch.privacy || {}) as Record<string, unknown>;
    if (pv.privatePlayer !== undefined) {
      next.privacy.privatePlayer = pv.privatePlayer as boolean;
    }
    // Disclosure toggle, not a lock: it is deliberately outside the
    // "a lock needs a password" invariant below, needs no mixer restart, and
    // applies live on the next public read.
    if (pv.publishPersonaSouls !== undefined) {
      next.privacy.publishPersonaSouls = pv.publishPersonaSouls as boolean;
    }
    // 'set' is the redaction sentinel from getRedacted() — ignore it so a
    // round-tripped form doesn't overwrite the stored secret. Compared against
    // the RAW value: ' set ' is NOT the sentinel and is stored as a password.
    if (pv.password !== undefined && rawPv.password !== 'set') {
      next.privacy.password = pv.password as string;
    }
    if (pv.listenerAuth !== undefined) {
      const v = pv.listenerAuth as boolean;
      if (v !== cur.privacy.listenerAuth) {
        // Flipping the toggle adds/removes the <mount> auth blocks in
        // icecast.xml, which only re-render on a broadcast restart. Password
        // changes don't need this — URL auth validates live.
        next.privacy.listenerAuth = v;
        restart = true;
      }
    }
    // Whatever combination the patch produced, never persist a lock that is on
    // with no password behind it. For the stream that would fail every
    // listener closed at /listener-auth; for the player it would render a
    // prompt nobody can satisfy, locking the operator out of their own station
    // with no in-band way back in.
    if (
      (next.privacy.privatePlayer || next.privacy.listenerAuth) &&
      !next.privacy.password
    ) {
      throw new Error('set a station password before turning on a privacy lock');
    }
  }
  // Judged on the merged state, so a restore is judged against the stream it
  // leaves, whichever of the two blocks its backup carries.
  if (next.alexa.enabled && !isAlexaStreamMountEnabled(next.alexa.streamMount, next.stream)) {
    if (!alexaCeilingFallback || !alexaMountCutByCeiling(next.alexa.streamMount, next.stream)) {
      throw new Error('enable the selected Alexa stream mount before using it');
    }
    notes.push(`alexa.streamMount "${next.alexa.streamMount}" is switched off by this station's bitrate ceiling, so Alexa plays /stream.mp3`);
    next.alexa.streamMount = '/stream.mp3';
  }
  if ('requests' in patch) {
    // The schema decides "usable or absent" per field; the fallback to the
    // CURRENT value is this spread. Same result as the old per-field ternaries,
    // including the load-bearing part: an emptied admin input arrives as JSON
    // null, which is UNUSABLE rather than 0, so it leaves the stored value
    // alone instead of clamping to the field's floor and closing the request
    // line. The rebuild keeps exactly the seven known keys.
    const rq = parseSettingsPatchKey<Record<string, unknown>>('requests', patch.requests);
    const curReq = next.requests || DEFAULTS.requests;
    const pick = <K extends keyof typeof curReq>(k: K) =>
      (rq[k as string] !== undefined ? rq[k as string] : curReq[k]) as (typeof curReq)[K];
    next.requests = {
      enabled: pick('enabled'),
      maxPending: pick('maxPending'),
      globalHourlyCap: pick('globalHourlyCap'),
      repeatCooldownMin: pick('repeatCooldownMin'),
      cooldownSec: pick('cooldownSec'),
      perIpHourlyCap: pick('perIpHourlyCap'),
      onePendingPerIp: pick('onePendingPerIp'),
    };
  }
  if ('webhooks' in patch) {
    next.webhooks = validateWebhooksStrict(patch.webhooks, next.webhooks || []);
  }
  if ('webhooksPolicy' in patch) {
    const wp = parseSettingsPatchKey<Record<string, unknown>>(
      'webhooksPolicy',
      patch.webhooksPolicy,
    );
    if (wp.trackPlayListenerGated !== undefined) {
      next.webhooksPolicy.trackPlayListenerGated = wp.trackPlayListenerGated as boolean;
    }
  }
  if ('scrobble' in patch) {
    const sb = parseSettingsPatchKey<{
      lastfm?: Record<string, unknown>;
      listenbrainz?: Record<string, unknown>;
      navidrome?: Record<string, unknown>;
    }>('scrobble', patch.scrobble);
    const rawSb = (patch.scrobble || {}) as Record<string, Record<string, unknown> | undefined>;
    // 'set' is the redaction sentinel from getRedacted() — ignore it so a
    // round-tripped form doesn't overwrite the stored secret. Tested against
    // the RAW patch value: "keep what is stored" is an instruction to the
    // applier, not a value any schema could return. It guards ONLY the secret
    // fields — a username of literally 'set' has always been stored as such.
    const LASTFM_SECRETS = ['apiKey', 'apiSecret', 'sessionKey'];
    if (sb.lastfm !== undefined) {
      const lf = sb.lastfm;
      for (const k of ['enabled', 'username', 'apiKey', 'apiSecret', 'sessionKey'] as const) {
        if (lf[k] === undefined) continue;
        if (LASTFM_SECRETS.includes(k) && rawSb.lastfm?.[k] === 'set') continue;
        (next.scrobble.lastfm as Record<string, unknown>)[k] = lf[k];
      }
    }
    if (sb.listenbrainz !== undefined) {
      const lb = sb.listenbrainz;
      for (const k of ['enabled', 'username', 'userToken', 'baseUrl'] as const) {
        if (lb[k] === undefined) continue;
        if (k === 'userToken' && rawSb.listenbrainz?.[k] === 'set') continue;
        (next.scrobble.listenbrainz as Record<string, unknown>)[k] = lb[k];
      }
    }
    // No secret sentinel here: Navidrome reuses config.navidrome's credentials,
    // so the block is one flag and nothing is ever redacted out of it (#1298).
    if (sb.navidrome !== undefined) {
      const nd = sb.navidrome;
      if (nd.enabled !== undefined) next.scrobble.navidrome.enabled = nd.enabled as boolean;
    }
  }
  if ('likes' in patch) {
    const lk = parseSettingsPatchKey<Record<string, unknown>>('likes', patch.likes);
    for (const k of [
      'enabled',
      'starInNavidrome',
      'influenceDj',
      'maxTracks',
      'windowDays',
    ] as const) {
      if (lk[k] !== undefined) (next.likes as Record<string, unknown>)[k] = lk[k];
    }
  }
  if ('lyrics' in patch) {
    const ly = parseSettingsPatchKey<Record<string, unknown>>('lyrics', patch.lyrics);
    if (ly.enabled !== undefined) next.lyrics.enabled = ly.enabled as boolean;
    if (ly.lrclib !== undefined) next.lyrics.lrclib = ly.lrclib as boolean;
  }

  if ('musicSource' in patch) {
    const ms = parseSettingsPatchKey<Record<string, unknown>>('musicSource', patch.musicSource);
    if (ms.reportRealPath !== undefined) next.musicSource.reportRealPath = ms.reportRealPath as boolean;
  }

  // Post-patch integrity sweep — a personas/shows change in this patch may
  // have orphaned a show owner, a schedule slot, or the active persona.
  {
    const personaIds = next.personas.map(p => p.id);
    next.shows = next.shows.filter(s => personaIds.includes(s.personaId));
    // A deleted persona also vanishes from every guest roster (the show itself
    // survives — losing a guest is not losing the show).
    for (const s of next.shows) {
      s.guestPersonaIds = coerceGuestPersonaIds(s.guestPersonaIds, s.personaId, personaIds);
    }
    const showIds = next.shows.map(s => s.id);
    for (let d = 0; d < 7; d++) {
      for (let h = 0; h < 24; h++) {
        if (next.schedule[d][h] && !showIds.includes(next.schedule[d][h])) {
          next.schedule[d][h] = null;
        }
      }
    }
    // A takeover pinning a show that no longer exists dies with the show. A
    // null target is Default programming, not an orphan, so it survives.
    if (next.scheduleOverride && !isDefaultTakeover(next.scheduleOverride)) {
      const pinnedId = takeoverShowId(next.scheduleOverride);
      if (!pinnedId || !showIds.includes(pinnedId)) next.scheduleOverride = null;
    }
    if (!personaIds.includes(next.activePersonaId)) next.activePersonaId = personaIds[0];

  }

  return { saved: next, requiresRestart: restart, ...(notes.length ? { notes } : {}) };
}

// Saves run one at a time, each against the settings the previous one published,
// so two overlapping patches can't drop each other's fields.
let settingsWrites: Promise<unknown> = Promise.resolve();
interface UpdateOptions {
  /** A backup restore's alone: see prepareUpdate. */
  alexaCeilingFallback?: boolean;
  /** Refuse the save by throwing, once the patch is applied but before any write. */
  validate?: (previous: any, next: any) => void;
  /** Runs after the files are written and before the new settings are readable.
   *  A throw rolls the files back and fails the save. It must never call
   *  update(): that save would wait for this one. */
  beforePublish?: () => Promise<void>;
}
export function update(patch, options: UpdateOptions = {}) {
  const operation = settingsWrites.catch(() => {}).then(() => updateNow(patch, options));
  settingsWrites = operation;
  return operation;
}

async function updateNow(patch, { alexaCeilingFallback = false, validate, beforePublish }: UpdateOptions) {
  const cur = await load();
  const { saved: next, requiresRestart: restart, notes } = await prepareUpdate(patch, { alexaCeilingFallback });
  validate?.(cur, next);

  const savedAt = new Date();
  // shows + schedule are persisted to their own file (schedule.json); strip
  // them from the settings.json payload so legacy installs migrate forward
  // on the first write. The in-memory `cache` keeps the full shape so
  // resolveActiveShow / getEffectivePersona / the integrity sweep all
  // continue to work against one merged view.
  const { shows: _shows, schedule: _schedule, scheduleOverride: _override, ...settingsPersist } = next;
  // Atomic replace — a crash mid-write must not take the operator's whole
  // config (or show schedule) with it. Owner-only: settings.json carries every
  // inline credential getRedacted() masks, in a state dir other accounts can
  // list. schedule.json holds none and keeps whatever mode it has.
  const previousFile = async (path: string) => {
    try { return await readFile(path); } catch (err: any) { if (err.code === 'ENOENT') return null; throw err; }
  };
  const oldSettings = await previousFile(SETTINGS_PATH);
  const oldSchedule = await previousFile(SCHEDULE_PATH);
  let mixerWriteStarted = false;
  try {
    await writeFileAtomic(SETTINGS_PATH, JSON.stringify(settingsPersist, null, 2), { mode: 0o600 });
    await writeFileAtomic(
      SCHEDULE_PATH,
      JSON.stringify(
        { shows: next.shows, schedule: next.schedule, override: next.scheduleOverride ?? null },
        null,
        2,
      ),
    );
    mixerWriteStarted = true;
    await writeLiquidsoapSettings(next);
    await beforePublish?.();
  } catch (error) {
    if (mixerWriteStarted) {
      try { await writeLiquidsoapSettings(cur); }
      catch (restoreError) { console.error('[settings] could not restore mixer settings:', restoreError); }
    }
    for (const [path, contents] of [[SETTINGS_PATH, oldSettings], [SCHEDULE_PATH, oldSchedule]] as const) {
      try {
        if (contents === null) await unlink(path).catch((err: any) => { if (err.code !== 'ENOENT') throw err; });
        else await writeFileAtomic(path, contents, path === SETTINGS_PATH ? { mode: 0o600 } : {});
      } catch (restoreError) { console.error('[settings] could not restore previous file:', path, restoreError); }
    }
    throw error;
  }
  // Applied-on-save, same pattern as the liquidsoap_*.txt files above —
  // minus the restart: the next zonedParts() call picks it up.
  setStationTimezone(next.timezone);
  // Applied-on-save too, and unlike the zone this one DOES also need the mixer
  // restart the flag above raises — the counter reset is only the controller's
  // half (#1619).
  setJingleRotateOwner(jingleRotateOwner(next), next.jinglePlacement);
  setCache(next);
  // Every save writes the whole llm block, the derived trackSelection with it,
  // so the Candidate Pool migration is now on disk as an ordinary choice.
  candidatePoolMigrated = false;
  {
    const personaIds = next.personas.map(p => p.id);
    // Garbage-collect avatar files for personas that no longer exist. Best
    // effort — a missing directory or a vanished file is fine, this just
    // keeps the on-disk state from accumulating dead images.
    const removedIds = (cur.personas || [])
      .map((p: { id: string }) => p.id)
      .filter((id: string) => !personaIds.includes(id));
    if (removedIds.length) {
      try {
        const entries = await readdir(PERSONA_AVATAR_DIR);
        await Promise.all(
          entries
            .filter(e => removedIds.some(id => e.startsWith(`${id}.`)))
            .map(e => unlink(`${PERSONA_AVATAR_DIR}/${e}`).catch(() => {})),
        );
      } catch {
        // Directory doesn't exist yet — nothing to clean.
      }
    }
  }

  // Scheduled tagging (#2282): a save that turns the schedule on or moves its
  // time stamps the moment, so a time already past today waits for tomorrow
  // instead of starting within minutes. The schedule keeps it in its own
  // record; a failed stamp only loses that, never the save.
  if (scheduleArmChanged(cur.tagger?.auto, next.tagger?.auto)) {
    try {
      await (await import('./broadcast/tag-schedule.js')).scheduleArmed(savedAt);
    } catch (err) {
      console.warn(`[settings] could not note the tagging schedule change: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { saved: next, requiresRestart: restart, ...(notes ? { notes } : {}) };
}

// Called from server.js startup so the files exist before Liquidsoap reads
// them on its next start. Idempotent. A missing file writes them all; files
// already there keep what they say (the jingle ratio's reason is in
// broadcast/jingle-rotate.ts), except the six listener-mount files, which are
// reconciled with the saved stream settings under a hosted station's ceiling
// (settings/liquidsoap.ts reconcileStreamMountFiles). Returns the mount files
// that boot rewrote, so the caller can say the mixer needs a restart.
export async function ensureLiquidsoapSettingsFile(): Promise<{ rewroteMountFiles: string[] }> {
  const s = await load();
  if (
    !existsSync(LIQ_JINGLE_RATIO_PATH) ||
    !existsSync(LIQ_CROSSFADE_PATH) ||
    !existsSync(LIQ_ARCHIVE_ENABLED_PATH) ||
    !existsSync(LIQ_ARCHIVE_BITRATE_PATH) ||
    !existsSync(LIQ_OPUS_ENABLED_PATH) ||
    !existsSync(LIQ_STREAM_BITRATE_PATH) ||
    !existsSync(LIQ_STREAM_BUFFER_SECONDS_PATH) ||
    !existsSync(ICECAST_LISTENER_AUTH_PATH)
  ) {
    await writeLiquidsoapSettings(s);
    return { rewroteMountFiles: [] };
  }
  return { rewroteMountFiles: await reconcileStreamMountFiles(s) };
}
