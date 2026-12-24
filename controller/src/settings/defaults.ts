// Shipped defaults, the numeric bounds update() checks patches against, and the
// pure helpers that read them. Part of the settings/ split — see ../settings.ts.

import { config } from '../config.js';
// Pure policy constant — artist-guard.ts imports only music/recency.ts, which
// imports nothing, so this stays a leaf and can't cycle back through settings.
import { ARTIST_VARIETY_WINDOW } from '../broadcast/dj-agent/artist-guard.js';
import {
  BEDS_CROSS_SEC_BOUNDS,
  BEDS_TAIL_SEC_BOUNDS,
  SILENCE_TRIM_MIN_GAP_MS_BOUNDS,
  BACKUP_KEEP_BOUNDS,
  BACKUP_KEEP_DEFAULT,
  ORIGINAL_YEAR_RETRY_DAYS_DEFAULT,
  TAGGER_AUTO_DEFAULTS,
  type TaggerAutoSettings,
  BEDS_THRESHOLD_SEC_BOUNDS,
  ALEXA_INTENT_POLICY_DEFAULT_ALLOWED,
  SHORTLIST_PASSES_DEFAULT,
  CROSSFADE_DURATION_BOUNDS,
  DUCK_DEPTH_BOUNDS,
  HANDOVER_OFFSET_BOUNDS,
  AUTO_RETURN_MINUTES_BOUNDS,
  AUTO_RETURN_MINUTES_DEFAULT,
  MIC_MAX_SECONDS_BOUNDS,
  MIC_MAX_SECONDS_DEFAULT,
  JINGLE_RATIO_BOUNDS,
  LOUDNESS_MAX_BOOST_DB_BOUNDS,
  LOUDNESS_TARGET_LUFS_BOUNDS,
  FADE_AUDIBLE_END_DB_BOUNDS,
  normalizeGeminiSafety,
  type JingleRotateOwner,
  type JinglePlacement,
} from '../schemas/settings.js';
import { SHOW_MAX_TRACK_SECONDS, SHOW_MIN_TRACK_LENGTH_MAX } from '../schemas/show.js';
import type { ReasoningEffort } from '../schemas/reasoning.js';
import { DEFAULT_THEME_ID } from '../themes.js';
import {
  AAC_BITRATES,
  FESTIVAL_DEFAULTS,
  LoudnessSource,
  MOOD_DEFAULTS,
  MP3_BITRATES,
  OPUS_BITRATES,
  PERIOD_MOOD_DEFAULTS,
  SEED_PERSONAS,
  WEATHER_MOOD_DEFAULTS,
  Webhook,
  emptyWeek,
} from './vocab.js';

export const DEFAULTS = {
  jinglePlacement: 'between' as JinglePlacement,
  jingleRatio: 30, // 1 jingle per N music tracks
  // WHO counts those tracks (#1619). 'mixer' is the pre-existing station —
  // radio.liq's own rotate draws the stinger and the controller finds out
  // afterwards. 'controller' moves the count into the talk-slot planner and
  // writes the mixer's ratio handoff as 0. Default 'mixer' so an upgrade is
  // byte-identical; see broadcast/jingle-rotate.ts for why this is opt-in
  // rather than the only mode. Needs a mixer restart either way — the ratio
  // file is read once at startup.
  jingleRotate: 'mixer' as JingleRotateOwner,
  crossfadeDuration: 10.0, // seconds
  // How far the music drops under each spoken layer — `smooth_add`'s `p`, so
  // the number is what is LEFT UP, not the cut: 0.22 is ~-13 dB, 0.30 is ~-10.
  // These are exactly the literals radio.liq carried before they were settings,
  // so an upgrade is byte-identical. Read once at mixer startup out of
  // liquidsoap_duck_voice.txt / liquidsoap_duck_intro.txt — a change needs a
  // mixer restart. `voice` is the heavy solo-DJ duck (say.txt: idents, hourly
  // time, weather, request intros); `intro` is the light talk-over duck
  // (intro.txt: between-track links) that leaves the song audible underneath.
  ducking: { voice: 0.22, intro: 0.30 },
  // Station-wide maximum on autonomously-picked track length; 0 = no cap (#447). A
  // show's own maxTrackSeconds overrides it (0 there = unlimited). Listener
  // requests always bypass it.
  maxTrackSeconds: 0,
  maxTrackLengthMode: 'cut',
  // Fade a long track out at the next show change instead of letting it spill
  // into the following show (#1574). Off by default, and a show's own
  // `fadeAtShowEnd` (null = inherit) overrides it — absent at both levels is
  // the pre-existing behaviour, so an upgrade sounds byte-identical. The cut
  // rides the #447 liq_cue_out stamp; the policy is broadcast/show-boundary.ts.
  fadeAtShowEnd: false,
  // Hourly archive output. Off by default — the second MP3 encoder is the
  // largest constant CPU cost in the broadcast container (#137). retentionDays
  // bounds disk growth (~1.4 GB/day at 128 kbps); normalizeArchiveRetentionDays
  // keeps pre-existing keep-forever installs at 0 so upgrades never delete tapes.
  archive: { enabled: false, bitrate: 128, retentionDays: 30 },
  // Scheduled, rotating config backups (#1570). OFF by default and that is
  // load-bearing: this is the only scheduled job that DELETES operator files,
  // so an upgrade that changes nothing must produce byte-identical behaviour —
  // no zips written, no zips pruned. `keep` is inert until a cadence is picked.
  backups: { cadence: 'off' as const, keep: BACKUP_KEEP_DEFAULT },
  // Scheduled tagging (#2282). OFF by default: an upgrade that changes nothing
  // never starts a tagger run on its own. When on, one run a station day at
  // `time` (station clock), with the Run tab's steps and `limit` (0 = all
  // untagged). Policy: music/tag-schedule-policy.ts.
  tagger: {
    // Copies: the frozen shared constant must never be the live settings object.
    auto: { ...TAGGER_AUTO_DEFAULTS, steps: { ...TAGGER_AUTO_DEFAULTS.steps } } as TaggerAutoSettings,
  },
  stream: {
    // Secondary Ogg-Opus mount (/stream.opus). Off by default — only Blink
    // selects it (web/hooks/usePlayer.ts), and it costs a continuous encoder
    // plus a 44.1→48k resample. /stream.mp3 always serves everyone.
    opusEnabled: false,
    opusBitrate: 96,
    flacEnabled: false,
    aacEnabled: false,
    aacBitrate: 192,
    bitrate: 192,
    // Icecast <burst-size> expressed in SECONDS, not bytes: a fixed byte count
    // stretches at low bitrates (512 KB is ~22s at 192k but ~66s at 64k), so the
    // entrypoint converts per mount (#993).
    //
    // This is also how far behind the live edge every listener sits for their
    // whole connection, so /now-playing publishes the burst last rendered
    // (stream-mounts.json, #2142; this setting when there is no usable one) as
    // stream.bufferSeconds, and players subtract that to line titles up with the
    // audio in someone's ears (#1114).
    bufferSeconds: 22,
    // Idle pause (broadcast/stream-idle.ts): after idleAfterMinutes with zero
    // listeners the mounts keep serving silence but the music chain stops being
    // pulled — no decode, no Navidrome downloads — resuming mid-track on connect.
    idleWhenEmpty: false,
    idleAfterMinutes: 10,
    // Icecast's <limits><clients> ceiling, applied at broadcast boot. 100 is
    // the figure the entrypoint has always defaulted to, so an upgrade renders
    // a byte-identical icecast.xml. An ICECAST_MAX_CLIENTS in the environment
    // still WINS over this — the var predates the setting and is wired into
    // every compose file — which is why the entrypoint logs which source it
    // took. The setting exists for AIO/Unraid, where there is no .env to put
    // the var in at all.
    maxListeners: 100,
    // Listener-country fallbacks for the audience rollup (#1485). Both empty by
    // default, which is byte-identical to the pre-existing behaviour: only
    // `cf-ipcountry` is read and a station behind a plain reverse proxy records
    // a blank country. `countryHeader` names whatever header that proxy sets
    // instead (`x-country-code`, `x-geoip-country`, …); `geoipDbPath` points at
    // an operator-supplied MaxMind-format database for an offline IP lookup
    // when no header carries the answer. GEOIP_DB_PATH in the environment wins
    // over the setting, like every other config path.
    countryHeader: '',
    geoipDbPath: '',
  },
  // Per-track loudness normalisation (music/mix.ts gainForLoudness), read live at
  // annotate time. maxBoostDb caps the upward direction only, and the boost is
  // further limited by the track's own measured peak headroom. `source` picks the
  // figure: embedded ReplayGain tags (whole-file R128) vs the analyzer's measured
  // LUFS (leading window only) (#998).
  loudness: {
    targetLufs: -14,
    maxBoostDb: 6,
    source: 'replaygain-then-measured' as LoudnessSource,
  },
  weather: {
    // The ONLY location data Open-Meteo sees, and the only kind that never
    // reaches a prompt, a listener, or a public response.
    lat: 30.7333,
    lng: 76.7794,
    // Operator-facing label for those coordinates. Never spoken, never published.
    locationName: 'Punjab',
    // Where the station CLAIMS to broadcast from: the prompt's {location}, and
    // `location` in GET /dj + /now-playing. Blank falls back to locationName.
    // Lets an operator name a broad area while the weather reads exact
    // coordinates — a public station URL shouldn't be able to dox its operator.
    onAirLocation: '',
    units: 'metric' as 'metric' | 'imperial',
  },
  // The operator's station name (the product is still SUB/WAVE). Substituted into
  // the prompt's {station} and returned by GET /dj.
  station: 'SUB/WAVE',
  // Blurb for link previews (og:description et al). Deliberately NOT the on-air
  // persona's tagline — that changes with the hour, so a shared link would
  // describe itself differently depending on when it was opened (#1086). Empty =
  // unset, and the web app falls back to the tagline. Never enters the DJ prompt.
  stationDescription: '',
  // IANA zone driving everything with local-time semantics (time-of-day moods,
  // schedule slots, hourly checks, festival dates). Empty = the container's TZ.
  // Applied live via time.ts setStationTimezone().
  timezone: '',
  // Display copy / time formatting only; en-US switches visible clocks to AM/PM
  // without changing schedule or time-of-day semantics.
  locale: 'en-GB' as 'en-GB' | 'en-US',
  // Station-wide palette. Stored as an id only — the token map lives with the
  // theme registry (controller/src/themes.ts + ${STATE_DIR}/themes/) so it stays
  // in sync with the file on disk.
  theme: { active: DEFAULT_THEME_ID },
  // Mood-forming dates the DJ leans into. Falls back to FESTIVAL_DEFAULTS when
  // empty/absent.
  festivals: FESTIVAL_DEFAULTS,
  // Operator-editable mood system (/admin/moods): the vocabulary + per-mood CLAP
  // prompt, the day-period → mood map, and the weather-condition → mood map
  // ('' = no steer). Read live via moodVocab()/moodScheduleFor()/weatherMoodFor().
  moods: MOOD_DEFAULTS,
  moodSchedule: PERIOD_MOOD_DEFAULTS,
  weatherMoods: WEATHER_MOOD_DEFAULTS,
  // Presentational player toggles, read via GET /state and applied live.
  // `boothBuddy` gates the DJ-line mascot. `skin` is a slug only — the web app
  // owns the registry and falls back on an unknown id, so nothing validates it
  // here. `tuneInOverlay` gates the full-bleed tune-in gate; off drops the
  // takeover and listeners start via the skin's own play button.
  ui: { boothBuddy: false, skin: 'classic', tuneInOverlay: true },
  // Two independent locks over ONE shared password (#478). `privatePlayer` gates
  // the public web pages — UI-level, applies live. `listenerAuth` puts Icecast
  // listener auth on every mount via URL auth calling back into
  // POST /listener-auth, so toggling it re-renders icecast.xml and needs a mixer
  // restart; password changes apply live. Either lock on requires a password —
  // see update().
  //
  // `publishPersonaSouls` is NOT a lock and takes no part in that password rule.
  // It governs disclosure on the roster-wide public reads (/schedule's persona
  // index, GET /personas). A soul is the persona's system prompt, not a bio, so
  // handing over every one at once is opt-in. GET /dj is deliberately unaffected:
  // it has always published the ON-AIR soul, one at a time.
  privacy: { privatePlayer: false, listenerAuth: false, password: '', publishPersonaSouls: false },
  // Optional direct Alexa Custom Skill integration. Disabled until the operator
  // supplies the one Skill ID created in the Alexa Developer Console. When
  // listener auth is on, Alexa receives a short-lived signed URL whose lifetime
  // is controlled by tokenTtlHours.
  alexa: {
    enabled: false,
    skillId: '',
    streamMount: '/stream.mp3',
    tokenTtlHours: 24,
    intentPolicy: {
      version: 1,
      mode: 'allowlist' as const,
      allowed: [...ALEXA_INTENT_POLICY_DEFAULT_ALLOWED],
    },
  },
  // Listener-request gates, all applied live. They bound the rate from several
  // angles at once: queue depth, requests/hour station-wide, per-track repeat
  // cooldown (0 = off), minimum gap between any two, and a single IP's share.
  requests: {
    enabled: true,
    maxPending: 6,
    globalHourlyCap: 30,
    repeatCooldownMin: 120,
    cooldownSec: 60,
    perIpHourlyCap: 8,
    onePendingPerIp: true,
  },
  // Global DJ prompt template; '' = DEFAULT_DJ_PROMPT_TEMPLATE. Always the
  // RESOLVED text of the active djPrompts entry, so renderDjPrompt (and an older
  // controller sharing the same settings.json) never has to chase the library.
  djPrompt: '',
  djPrompts: [],
  activeDjPromptId: '',
  // Per-station rules (TTS control tags, "spell out numbers", orthography)
  // appended to EVERY spoken-output prompt — renderDjPrompt, agentPersonaPreamble
  // and the multi-voice cast prompts (castHouseRulesBlock), none of which the
  // djPrompt template reaches (#1182, #1420).
  djHouseRules: '',
  // Station clock switch. false = the wall clock stays off air: no time of day
  // in links, idents, hand-overs, ad-libs, banter or programme beats, and the
  // automatic top-of-the-hour time check stands down. Daypart colour survives
  // ("after dark", "weekend", "late night", and the Period line) because that
  // is atmosphere rather than a clock reading. Manual /dj/segment triggers stay
  // exempt, so the operator's "Time check" pad still fires and still speaks the
  // time: off means "stop doing this unprompted". Policy lives in exactly one
  // place — broadcast/clock-policy.ts. Applies live; no restart.
  djSpeakClock: true,
  // Talk placement switch (#1485 FR 5b). false = the pre-existing behaviour:
  // every scheduled segment except the station ident airs the minute it is
  // written, ducking whatever song is mid-play. true = every SCHEDULED spoken
  // segment — hourly check, programme beats, banter, idents and the segment
  // director's spots — is rendered now and held for the next track boundary,
  // so the station only talks between songs. Manual /dj triggers stay exempt
  // (an explicit press always fires, the same exemption djSpeakClock carries).
  // The trade is stated where the operator can read it: a held segment may air
  // a track later than the minute it was written for, so a time check can read
  // the clock late — the daypart stamp and PENDING_VOICE_MAX_AGE_MS are what
  // bound it. Policy lives in exactly one place — broadcast/talk-air.ts.
  // Applies live; no restart.
  djTalkOnlyBetweenTracks: false,
  // Show opt-in only; clips shorter than this remain ordinary ducked speech.
  pauseTalkMinSeconds: 20,
  // Optional programme-opening line folded into the first hourly check after a
  // scheduled show change. Off preserves the established terse time check.
  djBehaviour: {
    showWelcome: false,
    // The optional final-quarter-hour programme preview is independent of the
    // presenter handoff. Keep the established preview on for existing stations;
    // operators who prefer the handoff to be the only acknowledgement can turn
    // it off in DJ Behaviour → Show changes.
    previewNextShow: true,
    sameHostAcknowledgement: false,
    // Keep the music ducked for the whole multi-voice exchange instead of
    // letting it lift between speakers. On, the lines are handed to the mixer
    // as one batch so its voice queue never drains; off is the established
    // per-line delivery, where the duck releases and returns between speakers.
    // Off by default: an upgrade must sound byte-identical, and the release
    // between lines is what every station has always heard.
    holdDuckBetweenSpeakers: false,
    extendedSleeveNotes: false,
    releaseYearMentions: 'regular',
    // Compact anti-repeat material carried into every DJ script prompt. These
    // are deliberately ordinary live settings rather than boot environment:
    // operators tune editorial behaviour from Admin → DJ behaviour.
    recapLimit: 10,
    recapMinutes: 120,
    recapChars: 140,
  },
  // Show handover timing (#1576). How many station-clock minutes BEFORE a show
  // boundary the outgoing host signs off — the programme outro beat's window.
  // 5 is exactly where the beat has always fired (:55 of the final hour), so an
  // upgrade is byte-identical; raise it to give the sign-off more room to
  // breathe before the incoming host opens.
  //
  // Must be a multiple of HANDOVER_OFFSET_STEP_MINUTES: the talk table's
  // programme row samples the station clock on that stride, and a window it
  // cannot land on is a sign-off that never airs. Enforced at the save path and
  // repaired at load.
  //
  // The ORDERING half of the handover carries no dial: the final outgoing track
  // owns the complete sign-off/greeting pair, while between-tracks placement
  // holds that pair for the first eligible seam at the boundary.
  handover: { offsetMinutes: 5 },
  // Auto-return (S19): minutes a station in Manual may sit with no DJ track
  // queued before it goes back to Auto (broadcast/auto-return-policy.ts). Only
  // a mode outside Auto runs the clock, so a station that never leaves Auto
  // behaves exactly as before whatever this holds.
  autoReturn: { minutes: AUTO_RETURN_MINUTES_DEFAULT },
  // Live mic (S20, routes/mic.ts): off until the operator turns it on,
  // which builds the mixer's harbor input at its next restart.
  mic: { enabled: false, maxSeconds: MIC_MAX_SECONDS_DEFAULT },
  // One persona is active at a time; a scheduled show can override who is on air.
  personas: SEED_PERSONAS,
  activePersonaId: SEED_PERSONAS[0].id,
  shows: [],
  // 7-day x 24-hour grid of showId|null. An empty hour = run autonomously.
  schedule: emptyWeek(),
  // Timed takeover (#930): an epoch-ms window that outranks the weekly grid in
  // resolveActiveShow while live. Persisted in schedule.json.
  scheduleOverride: null,
  // Operator steer: a bounded lean on the music and the talk that leaves the
  // schedule alone (schemas/steer.ts). Read through persona.ts:activeSteer().
  steer: null,
  tts: {
    // Station-wide voice switch. false = music only: no links, idents, hourly
    // checks, segments, banter, mic-passes, programme beats or request intros —
    // and the scripts are never GENERATED, so an off station spends no tokens on
    // talk. Picks keep running and jingles keep playing (silence those with
    // jingleRatio: 0). Manual /dj/segment triggers stay exempt. Policy lives in
    // exactly one place: broadcast/voice-policy.ts.
    enabled: true,
    // On for a station that has never saved. One that has saved keeps the value
    // it stored, and reads off where its save predates the key, so a
    // hand-calibrated voice mix is kept on upgrade (settings/defaults-upgrade.ts
    // voiceLevellingUnset; not in the upgrade's switch-on list).
    voiceLevelling: true,
    defaultEngine: 'piper',
    // Operator-chosen rescue voice — the TTS analogue of settings.llm.fallback.
    // Speaks when a persona's engine is known-unavailable up front or throws
    // mid-render. Unlike the hardcoded chain behind it (defaultEngine → piper →
    // kokoro) it carries a VOICE, not just an engine. Same {engine, voice,
    // cloudProvider} shape as a persona's tts block — audio/tts.ts hands it to
    // speakWith() as a synthetic persona.
    fallback: { enabled: false, engine: 'piper', voice: '', cloudProvider: 'openai' },
    // Advisory only: does the operator intend to run the tts-heavy sidecar?
    // Nothing branches on it — availability is read from isAvailable() at call
    // time. Both wizards write it so each surface knows the other's choice, and
    // the CLI uses it to decide whether to write COMPOSE_PROFILES.
    heavyEnabled: false,
    kokoro: { voice: 'bf_isabella', lang: '' },
    // Reference voice used when the engine resolves to chatterbox with no
    // persona-level voice. Empty = the model's built-in default.
    chatterbox: { referenceVoice: '' },
    // Built-in voice id used when the engine resolves to pocket-tts with no
    // persona-level voice.
    // `lang: ''` = no override: the speaking persona's language picks the model,
    // English when it has none. A value forces one model for every line.
    // `profile`: Kyutai's models, or the opt-in community checkpoint.
    pocketTts: { voice: 'alba', lang: '', profile: 'official' },
    // Station-level Gemini choice, used when a persona leaves its own voice (or
    // follows the station default). `model: ''` means "walk the engine's own
    // fallback chain", which is what an install that never picked one wants —
    // pinning a model at install time would freeze the chain at whatever was
    // newest today. `pronunciation` is free text and empty by default: it is for
    // ONE station's place names, and nothing ships enabled for anyone else.
    // `libraryLanguage` is the DEFAULT language filter for the Extended Voice
    // Library browser — NOT a constraint on what a persona may use, and NOT a
    // hint handed to the engine. Gemini takes its accent from the voice you
    // pick (Google: "do not try to change immutable speaker traits in style …
    // pick a regional voice"), so this only decides which page of the ~2,000
    // voice catalogue the admin UI opens on. Empty means "no filter", so a
    // station that does not care is not narrowed, and nothing is hardcoded:
    // the dropdown is populated from what Google currently serves.
    gemini: { model: '', voice: 'Puck', pronunciation: '', libraryLanguage: '' },
    // Used when an engine resolves to 'cloud'. A persona chooses provider+voice;
    // `model` stays shared. `enabled: false` makes the engine report unavailable
    // regardless of key, so the pickers grey it out.
    cloud: {
      enabled: false,
      provider: 'openai',
      model: 'gpt-4o-mini-tts',
      voice: 'alloy',
      // Legacy managed-provider inline key; new credentials live in secrets.env.
      apiKey: '',
      // Bearer for authenticated openai-compatible servers. Stays
      // provider-scoped even when personas use compat alongside a different
      // station-wide cloud provider.
      compatApiKey: '',
      // Includes the /v1 suffix. Required — and only used — when provider is
      // 'openai-compatible'.
      baseUrl: '',
      // ElevenLabs voice_settings, sent only for that provider. Ranges match
      // ElevenLabs' native ones; defaults mirror its UI so an unconfigured
      // install renders like the SDK's baseline (#696).
      voiceStability: 0.5,
      voiceStyle: 0,
      voiceSimilarityBoost: 0.75,
      voiceUseSpeakerBoost: true,
      // openai-compatible only: send the computed speech `speed` upstream in the
      // request body instead of applying it locally via ffmpeg atempo. Off by
      // default because compat servers are uneven with the field (issue #942:
      // some shims produced comb-filtered audio when `speed` was present), so we
      // stretch locally when unsure. Turn it on when the server honours `speed`
      // natively — e.g. the hosted DJ Brain voice — since native speed beats
      // time-stretch artifacts. Inert for openai / elevenlabs (they always send
      // speed). See speedDirective() in llm/internal/speech/cloud-speech.ts.
      sendSpeed: false,
      // Fish Audio S2.1 controls. Persisted alongside the shared cloud config so
      // switching providers preserves the tuning, but sent only for fish-audio.
      temperature: 0.7,
      topP: 0.7,
      latency: 'normal' as 'low' | 'normal' | 'balanced',
      // Free-form extra body fields for openai-compatible servers (#1317) —
      // Chatterbox's temperature/seed/exaggeration and whatever the next engine
      // invents. Stored as text and coerced to JSON types at send time. Rules
      // live in settings/compat-params.ts.
      compatParams: [] as { key: string; value: string }[],
      // openai-compatible only: add the speaking persona's language as an ISO
      // 639-1 `language` body field (deliveryHint in cloud-speech.ts), for
      // multilingual servers such as Chatterbox that otherwise read every
      // language with their own default accent. Off by default, so an untouched
      // station's requests stay byte-identical; an operator `language` row in
      // compatParams wins over it.
      compatSendLanguage: false,
    },
    // Self-hosted TTS endpoint over HTTP (POST /speak → audio body, gated on a
    // /health probe) — the TTS equivalent of the LLM's custom base URL.
    remote: { url: '' },
    // Per-engine trim (dB) applied via liq_amplify on every spoken segment.
    // With voiceLevelling on, stacks on each clip's automatic trim at the
    // handoff (audio/clip-level.ts). Stacks with each persona's own tts.gainDb.
    // See TTS_GAIN_CLAMP_DB and audio/tts.ts:voiceGainDb().
    gainDb: { piper: 0, kokoro: 0, chatterbox: 0, 'pocket-tts': 0, cloud: 0, remote: 0 },
    // Per-engine speech-rate multiplier (0.5–2.0x), composed with each
    // persona's tts.speed and, on air, programme pacing. Piper, Kokoro, Cloud
    // and Remote honour it; Chatterbox/PocketTTS leave it inert.
    speed: { piper: 1, kokoro: 1, chatterbox: 1, 'pocket-tts': 1, cloud: 1, remote: 1 },
    // Find→replace pairs applied to every booth-bound line before any engine sees
    // it (audio/speech-text.ts), e.g. { from: 'GHz', to: 'gigahertz' }.
    corrections: [],
  },
  llm: {
    provider: 'ollama',
    model: '',
    // Legacy single inline-key slot, superseded by `keys`. Always '' after
    // load(); resolution reads `keys`, never this.
    apiKey: '',
    // Per-provider inline API keys (#657). Only the inline-key providers
    // (openai-compatible, locca) populate this from the UI; env-var providers
    // keep their key in state/secrets.env. Namespacing by provider means
    // switching providers can never leave one provider's key where another reads.
    keys: {},
    // Empty → config.ollama.url. Only used when provider === 'ollama'.
    ollamaUrl: '',
    // Per-provider base URLs, so switching providers never overwrites another
    // provider's saved URL (#1082). `baseUrl` below is derived from this in
    // load()/applyLlmLegPatch() and kept only as a migration source.
    providerBaseUrls: {} as Record<string, string>,
    baseUrl: '',
    // Extra request headers sent on every openai-compatible / locca call (#1618).
    // Empty by default, so an untouched station sends exactly what it did before
    // the field existed. For gateways that route on a header rather than the
    // bearer token alone (OpenCode Zen Go's `x-opencode-session` is the case
    // this was filed for). Ignored by every other provider.
    headers: {} as Record<string, string>,
    // Extra request-body fields for an openai-compatible / locca leg (#2296),
    // `{ key, value }` rows like tts.cloud.compatParams. `bodyParams` go on
    // every call; `toolCallBodyParams` are laid over them on forced-tool and
    // structured calls only, where a `null` value removes a key. Empty by
    // default, so an untouched station sends exactly what it did before.
    bodyParams: [] as { key: string; value: string }[],
    toolCallBodyParams: [] as { key: string; value: string }[],
    // How an openai-compatible connection is driven: 'local' for a self-hosted
    // server (llama.cpp, LM Studio, vLLM, Ollama /v1), 'hosted' for a cloud API
    // or proxy, 'auto' to detect it (llm/internal/provider/compat-detect.ts).
    // 'auto' is the default for a NEW station only: load() keeps 'local' for a
    // stored llm block written before 'auto' existed, so an upgrade is unchanged.
    compatibleMode: 'auto' as 'local' | 'hosted' | 'auto',
    // Let reasoning models emit a chain-of-thought. Off by default: the DJ writes
    // short scripts and structured picks that don't benefit from it, and an
    // uncapped <think> block on a small model balloons every call.
    reasoning: false,
    // The level "On" asks for, where the leg can express one
    // (schemas/reasoning.ts). 'default' is the provider's own "on", exactly as
    // before the field existed (#2296).
    reasoningEffort: 'default' as ReasoningEffort,
    // Per-call models (schemas/llm-call-models.ts), read only while
    // callRouting is on; off, every call runs on the leg's model.
    callRouting: false,
    callModels: {} as Record<string, string>,
    // How the structured-output paths force a tool call. 'required' is the
    // reliable path for local models that ignore JSON mode. Switch to 'auto' ONLY
    // if your server crashes on tool_choice:"required" — recent vLLM implements it
    // via a guided-decoding backend some images mishandle (#570). On 'auto' the
    // done-tool path keeps its activeTools pinning, so a capable model still calls
    // the tool and misses fall back to the pool picker.
    toolChoice: 'required',
    // DISCOVERY rounds the DJ agent gets before it must commit (`done`).
    // 0 = follow the provider capability table (discoveryStepsFor()); 1–5 overrides.
    //
    // The override exists because the descriptor keys off the PROVIDER and can't
    // know which model it serves, and the two failure directions are opposite.
    // RAISE it when a capable model sits behind a forced-tool provider — one
    // cornered round plus an empty seed tool leaves it nothing to commit. LOWER it
    // when a cloud model wanders, or to cut tokens: every round is a separate
    // billable call against dailyTokenCap, and all rounds share one agentTimeoutMs.
    //
    // Raising it never buys extra attempts at `done` — the step cap is budget + 1,
    // so the run still commits once before handing off to recovery. The picker
    // prompt follows this number, so the model is told how many rounds it has.
    discoverySteps: 0,
    // Ollama num_ctx, local Ollama only. Ollama's own 4096 default silently
    // truncates the front of a ~8k+ picker prompt — dropping the system
    // instructions and tool defs — so the model never calls `done` (#291). 16384
    // holds a full turn on a 7–9B model / 12GB GPU; reasoning models need more.
    // 0 → don't send num_ctx. Ignored for Ollama cloud legs (a `:cloud` or
    // `-cloud` tag, or ollama.com as the server: capabilities.ts
    // isOllamaCloudLeg) and for other providers.
    numCtx: 16384,
    // Repetition penalty for local openai-compatible / locca servers. llama.cpp
    // defaults to 1.0 = OFF, which lets the tool-loop picker repeat a token block
    // until it hits the output cap and never calls `done`. Raise toward 1.25 if a
    // model still loops; 1.0 disables (e.g. a vLLM server that rejects the body
    // field). Injected into the request body — the AI SDK has no field for it —
    // and ignored by every other provider, Ollama included.
    repeatPenalty: 1.15,
    // HARM_CATEGORY thresholds for the native `google` provider leg. Checked =
    // block that category; unchecked/absent = allow (BLOCK_NONE). Only the
    // google leg reads them — every other provider ignores the field.
    geminiSafety: normalizeGeminiSafety(undefined),
    // Compatibility flag for older clients, derived from trackSelection on
    // load. A legacy-only update also moves request/segment runtimes; modern
    // selection paths use their independent settings.
    pickerAgent: true,
    // Agentic Tools remains the default route; shared discovery upgrades are
    // declared in the operator manual. Track Shortlist performs
    // controller-led discovery followed by one bounded structured selection.
    trackSelection: 'agentic',
    // Native discovery passes. Kept separate from agent discoverySteps: the
    // latter is a tool-loop budget, while this is a controller source budget.
    shortlistPasses: SHORTLIST_PASSES_DEFAULT,
    // An extra bounded model call for explicit show search requests is opt-in.
    shortlistSearchPreparation: false,
    // Guest preferences are a deliberately optional, secondary programming
    // input. Keep them off for upgrades and new stations: a blank host field
    // must mean no Musical Leanings are sent to either picker.
    guestMusicalLeanings: false,
    // Kept independent from Track selection: requests are the one place an
    // operator may deliberately retain tool use beside a tool-free shortlist.
    requestMatching: 'agentic',
    // Segment and Skill delivery is independently selectable for the same
    // reason: a station may use a bounded picker yet retain agentic research.
    segmentRuntime: 'agentic',
    // The picker never re-airs any of the last N DISTINCT plays. Non-relaxable
    // (survives the filterPickerCandidates starvation cascade), which closes the
    // hole where a thin mood cluster let the cascade re-serve a just-played song.
    // Clamped to library size at use so a small catalogue never fully blocks; 0
    // disables. Listener requests are exempt. See music/recency.ts.
    noRepeatWindow: config.queue.noRepeatWindow,
    // Artist spacing, in slots: the agent path re-picks when its choice repeats
    // an artist from the last N slots, not just the one on air. Soft by design —
    // if the run surfaced nothing fresher the original pick stands, so this
    // never costs the station a slot. 0 leaves only the back-to-back guard,
    // which is always on. See broadcast/dj-agent/artist-guard.ts.
    artistVarietyWindow: ARTIST_VARIETY_WINDOW,
    // Maximum consecutive same-genre airings (a shared label, or labels in the
    // same small built-in family) before an agent re-pick. 0 is off and makes
    // no extra reads or calls; unknown tags and unavailable alternatives never
    // cost a slot.
    genreVarietyWindow: 0,
    // Gives the listener-request agent (never the per-track picker) the
    // `identifyRequestedTrack` tool, which resolves described tracks and pasted
    // lyrics via web search, then verifies the result against this library.
    // Opt-in for existing installations: it needs a search provider and costs
    // a web round-trip plus a small extraction call per described request.
    requestWebResolve: false,
    // Hard wall-clock ceiling on a single DJ-agent generation, enforced by
    // withDeadline. Main, recovery and terminal runs share one budget per
    // provider leg; tool work is included. Reasoning-heavy cloud models
    // routinely need 20-40s. With a backup leg, a primary silent for half of
    // it, or one that runs out of it, hands the call to the backup, which gets
    // a fresh budget (core/failover-policy.ts).
    agentTimeoutMs: 45000,
    // Per provider generation, independent of the whole agent/tool cascade.
    requestTimeoutMs: 300000,
    // Pause autonomous DJ LLM work and listener requests whenever Icecast reports
    // zero listeners — the stream coasts on the auto playlist.
    pauseWhenEmpty: false,
    // Daily token budget against bill-shock on a metered provider (the DJ calls
    // the model on essentially every transition, 24/7). 0 = unlimited. When set,
    // the day's UTC usage drives two tiers: at budgetSoftPct the DJ drops to the
    // cheap pool picker and mutes optional segments; at the cap it stops calling
    // the model entirely and coasts on the LLM-free auto playlist — music never
    // stops. Enforced in broadcast/dj-budget.ts.
    dailyTokenCap: 0,
    // Percent of dailyTokenCap that enters the soft tier. 0 or 100 disables it and
    // goes straight from normal to hard at the cap.
    budgetSoftPct: 80,
    // On: listener requests are still answered by the agent over the hard cap — a
    // human asked. Off: they fall through to the stateless matcher cascade. No
    // effect until dailyTokenCap is set.
    exemptRequests: true,
    // Per-call max OUTPUT tokens, distinct from the cumulative dailyTokenCap.
    // 0 = the strategy primitives' built-ins (4000 text / 8000 object / 8000
    // agent); a value (clamped 500–8000) overrides all three. The lever for a
    // local model on a small context window, where an 8000-token allowance can
    // crowd out the system prompt and risk truncation (#712).
    maxOutputTokens: 0,
    // Capture every outbound request body to ${STATE_DIR}/logs/llm-debug.log (last
    // 10, newest first) and stderr. LLM_DEBUG_RAW forces it on. The admin toggle
    // exists so no-CLI operators can flip it without editing env.
    debugRawRequests: false,
    // Optional backup LLM. When enabled, a call whose primary host is UNREACHABLE
    // (connection refused / DNS / timeout — not a 429/5xx from a host that's up)
    // retries once here, then routes straight back to the primary next call
    // (stateless fail-back). Built for "primary is a GPU box that's sometimes
    // powered off" (discussion #320). Station-level toggles (pickerAgent,
    // pauseWhenEmpty) are not per-leg, and heavy work (library tagging via
    // embeddings) does NOT fail over.
    fallback: {
      enabled: false,
      provider: 'ollama',
      model: '',
      apiKey: '',
      ollamaUrl: '',
      providerBaseUrls: {} as Record<string, string>,
      baseUrl: '',
      // Per-leg like providerBaseUrls: the backup may be a different gateway
      // with its own routing header.
      headers: {} as Record<string, string>,
      // Per-leg too: the backup's server has its own dialect (#2296).
      bodyParams: [] as { key: string; value: string }[],
      toolCallBodyParams: [] as { key: string; value: string }[],
      compatibleMode: 'auto' as 'local' | 'hosted' | 'auto',
      reasoning: false,
      reasoningEffort: 'default' as ReasoningEffort,
      callRouting: false,
      callModels: {} as Record<string, string>,
      toolChoice: 'required',
      numCtx: 16384,
      repeatPenalty: 1.15,
      // Independent of the primary: only this leg's Google calls read it.
      geminiSafety: normalizeGeminiSafety(undefined),
      // Per-leg like toolChoice/numCtx: the backup may be a different provider
      // running a different model, so it resolves its own budget.
      discoverySteps: 0,
    },
  },
  // Embedding-propagated library tagger (music/tag-library.ts): embed every
  // track's metadata text once, LLM-tag a small representative seed set, then
  // KNN-propagate moods/energy to the rest — ~10x fewer LLM calls than
  // brute-force batched tagging.
  //
  // `provider`/`model` default to following settings.llm. Anthropic has no
  // first-party embedding API, so Anthropic users need a different embedding
  // provider or an OPENAI_API_KEY for this leg.
  embedding: {
    enabled: true,
    provider: '',         // empty → follow settings.llm.provider
    model: '',            // empty → sensible default per provider
    // Embeddings often need a DIFFERENT endpoint than chat — one llama.cpp/locca
    // server can't serve both, so a dedicated embedding server runs on its own
    // port. Empty → inherit settings.llm's URL, which is only correct when the
    // chat server also does embeddings (e.g. Ollama). See #405, #1082.
    providerBaseUrls: {} as Record<string, string>,
    baseUrl: '',          // deprecated single slot — migration source only
    ollamaUrl: '',        // Ollama embedding server URL (ollama provider)
    apiKey: '',           // empty → inherit settings.llm.apiKey
    headers: {} as Record<string, string>, // embedding-only headers; empty → inherit matching chat leg
    seedCount: 0,         // 0 → auto (autoSeedCount: ~4% of the library, 200–2500)
    // Confidence is topSim x coverage — a product of two sub-1 terms (see
    // tag-propagator.ts) — so the original 0.6 gates rejected even strong matches
    // and dumped the library into expensive active-learning. These only affect new
    // installs: load() prefers a stored value, so operators are never
    // silently overridden.
    knnNeighbours: 10,
    moodVoteThreshold: 0.4,
    confidenceThreshold: 0.35,
    maxActiveLearningRounds: 3,
    // CLAP audio fusion in mood propagation: tracks with a "sounds-like" vector
    // also pull neighbours from the audio-KNN space, scaled by this weight, before
    // the mood vote (tag-propagator.ts fuseNeighbours). Sound is the stronger mood
    // signal for instrumentals and thin-metadata tracks, and CLAP neighbours don't
    // cluster by album. 0 = text-only; 1 = trust audio as much as text.
    audioFusionWeight: 0.5,
    // Energy from the audio the analyzer heard (music/propagated-energy.ts),
    // beyond the always-on correction of a propagated guess. fillEmpty is on
    // (an upgrade turns it on once, settings/defaults-upgrade.ts); overruleLlm
    // is opt-in.
    // fillEmpty: a tagged track the LLM gave moods and no energy gets one from
    //   its audio (the middle band is medium), so strict shows stop dropping it.
    // overruleLlm: an LLM energy is replaced where the audio is strongly
    //   decisive (ENERGY_OVERRULE_Z) and says otherwise. Never an operator's.
    audioEnergy: {
      fillEmpty: true,
      overruleLlm: false,
    },
    batchSize: 25,
    enrichment: {
      // Last.fm crowd tags. Tri-state: true = always fetch, false = never, null =
      // auto (only when a Last.fm api_key is configured).
      //
      // Tags come from the Last.fm REST API (artist.getTopTags), reusing the
      // scrobbling api_key. The older path went through Navidrome's
      // getArtistInfo2, where vanilla Navidrome's agent only surfaces bio +
      // images and tags always came back empty; it stays as the fallback when
      // forced on with no api_key, for custom Navidromes that DO expose tag[].
      lastfmTags: null as boolean | null,
      // Add each song's own tags (track.getTopTags) ahead of its artist's, in the
      // same lastfm_tags list. Off by default, unlike the rest of this block:
      // it costs one call per track plus a re-embed of whatever changes, about 50
      // minutes on a 10k library. Needs an api_key and lastfmTags not forced off.
      lastfmTrackTags: false,
      // Discogs genres and styles, asked once per album (music/discogs-tags.ts)
      // and read beside the Last.fm tags (crowd-tags-policy.ts). Off by default:
      // it needs a Discogs token, and a library pass costs one or two requests
      // per album at Discogs' 60 a minute. No vector is rebuilt: the embed
      // text leaves Discogs tags out (embeddings.formatTrackText).
      discogsTags: false,
      lyrics: true,       // fetch + include lyric excerpt in embed text
      // Resolve original release years for compilation tracks via MusicBrainz
      // (#842) — a compilation's `year` tag is the compilation's release date, so
      // era-bounded shows both mis-include and miss its tracks until each song's
      // true year is known. Keyless API (throttled to 1 req/s), so default-on.
      originalYear: true,
      // Days before a not-found year is asked again (#2681): MusicBrainz and
      // Discogs gain releases daily. 0 = never on its own.
      originalYearRetryDays: ORIGINAL_YEAR_RETRY_DAYS_DEFAULT,
    },
  },
  // Web-search backend for the segment director's web-search capability.
  // `duckduckgo` needs no key; `tavily` and `brave` read SEARCH_API_KEY (or the
  // override here); `keenable` needs no key but uses a `keen_` one if set;
  // `parallel` needs no key and never sends one;
  // `firecrawl`, `outcrawl` and `specstream` read SEARCH_API_KEY like Tavily and Brave.
  search: {
    provider: 'duckduckgo',
    apiKey: '',
    baseUrl: '',
    // Optional comma-separated SearXNG engine pin (#1353). Empty means "send no
    // engines= param", i.e. the instance's own default engine set.
    searxngEngines: '',
  },
  skills: {
    enabled: {},
  },
  audio: {
    // CLAP "sounds-like" embeddings — drive the audio-similar picker source, the
    // tracksThatSoundLikeThis tool and sonic journeys. Needs the CLAP stack in the
    // analysis backend; without it the request is a clean no-op and the pass still
    // fills bpm/key. ANALYZE_AUDIO_EMBEDDING=1 also enables it (env wins on,
    // never off) — as do the env flags on the two toggles below.
    embeddings: false,
    // Demucs vocal-activity ranges — drive content-aware talk timing and the
    // vocal-absence intro detector. Needs the demucs stack; expensive, so opt-in.
    // ANALYZE_VOCAL_ACTIVITY=1 also enables it.
    vocalActivity: false,
    // The whole-file analysis lane (music/whole-file-switch.ts): loudness v2
    // with its curve (the waveform bars) and edges, on every analysis run. On
    // by default (#2585); ANALYZE_WHOLE_FILE, when set, wins either way.
    wholeFile: true,
    beatGridBackgroundPaused: false,
    beatGridPickTimeDevice: 'cpu' as 'cpu' | 'gpu',
    wholeTrackBeatGrids: false,
    // Keep the Demucs stems the analysis pass already computes (head + tail
    // windows) as FLAC under state/stems/<id>/, so a transition render is a fast
    // mix instead of a fresh separation. Needs the demucs stack like
    // vocalActivity; ~13-25 MB per track (#1257), swept to stemCacheGb by the
    // music/stem-priority.ts ranking (lowest value out first, mtime to break
    // ties) — the same order the backfill scans in.
    stemCache: false,
    stemCacheGb: 15,
    // Daily orphan stem-dir purge (quarantine, then delete after a week).
    // Off by default — deleting operator files is opt-in (#1570 discipline).
    stemOrphanPurgeEnabled: false,
    // Pause the analysis pass while anyone is listening, resuming once the stream
    // has been listener-free for analyzeQuietMinutes (#1099). Checked between
    // tracks inside runAnalysisPass, so it covers the tagger child, `npm run
    // analyze` and manual "Analyse now" runs alike — a pass outlives the click, so
    // the bypass is turning this off. ANALYZE_QUIET_ONLY=1 also enables it.
    analyzeQuietOnly: false,
    analyzeQuietMinutes: 10,
  },
  // Transition scheduling + stem-blend rendering (docs/stem-transitions-research.md).
  transitions: {
    // Umbrella switch and path selector. Existing installs stay on the
    // upstream path; the defaults preserve existing stem settings behavior.
    stemsEnabled: true,
    stemsStyle: 'legacy' as 'legacy' | 'new-style',
    newStyleStemBlends: false,
    // Stretch the outgoing side of a New Style Stem Blend onto the incoming
    // tempo, and blend no pair it cannot lock (broadcast/stem-tempo-match.ts).
    // Off until it has been heard on real music.
    newStyleTempoMatch: false,
    cacheNewStyleStems: false,
    // Hold each queued pick unsent until its successor is known (or the on-air
    // track nears its end), so its exit stamps — adaptive crossfade length, and
    // stem-blend clips — can be sized for the actual pair (#749). Kill-switch: off
    // reverts to the eager drain.
    pairDrain: true, // retained for older settings clients
    // Needs the heavy analyzer with a warmed legacy stem cache.
    stemBlends: false,
    newStyleStemBeats: false,
    // Separate a picked track's missing stem windows while it is held behind
    // the on-air one (broadcast/pick-stems.ts, #2197), so the cache fills with
    // what the station plays instead of waiting for the bulk backfill. Off
    // until its load on the mixer has been measured: it runs Demucs during
    // the broadcast, on the same worker as the blend render.
    pickTimeStems: false,
    // Fade curve for PLAIN song-to-song crossfades: false = linear (two
    // different songs dip ~3 dB mid-fade), true = equal-power (cos out, sin^1.5
    // in, level held within 0.7 dB). Effects, stem-blend clip seams, jingles
    // and beds keep their own curves. Read once by the mixer at startup, so a
    // change needs a restart. On by default; an upgrade turns it on once
    // (settings/defaults-upgrade.ts) and the mixer hears it at its next start.
    equalPowerCrossfade: true,
    // Cut a FADE ending where it stops being audible instead of at the silence
    // trim's absolute floor (-50 dBFS), which on a fade lands seconds after the
    // music did: the tail's loudness curve (tail v3) is read for the last point
    // within fadeAudibleEndDb of the track's own loudness (music/silence-trim.ts).
    // Off = the floor's cut. A controller-side cue point, so no mixer restart:
    // it applies from the next queued track; tracks without a curve keep the
    // floor's cut. Opt-in, and not in the recommended-defaults upgrade
    // (settings/defaults-upgrade.ts): it can cut a quiet coda, which is music.
    fadeAudibleEnd: false,
    fadeAudibleEndDb: 20,
    // Read the tail's level readings (fade or cold, wind-down start, tail
    // loudness, the audible-end curve) off the whole-file loudness curve
    // instead of the librosa tail facet (music/tail-levels.ts). Off = the
    // facet's readings. Controller-side, so no mixer restart. On by default
    // (settings/defaults-upgrade.ts); a track without a curve keeps the facet's.
    tailFromCurve: true,
    // Per-effect kill switches (#1565). All on: the kit is what DJ mode IS, and
    // before this block the only way to drop one gesture was to turn djMode off
    // and lose all six. Resolved through settings/transition-effects.ts, which
    // reads an absent or malformed block as "all on" — so this default and a
    // station that has never written the block are the same station.
    effects: {
      sweep: true,
      washout: true,
      blend: true,
      dissolve: true,
      chop: true,
      loop: true,
    },
  },
  // When disabled, the segment-director agent is never shown the effect
  // catalogue, so it stops garnishing spoken breaks with stingers. The files stay
  // on disk either way.
  sfx: {
    enabled: true,
  },
  // Beds — an instrumental between two songs for the DJ to talk over, so a long
  // link isn't talked over the song it's introducing (broadcast/beds.ts +
  // bed-policy.ts). Off by default: it needs a bed the operator is happy to hear
  // regularly, and a bed on EVERY link is morning-zoo radio. Controller-side only,
  // so toggling costs no mixer restart (unlike jingleRatio).
  beds: {
    enabled: false,
    // Front-pad a LISTENER REQUEST's intro with a bed instead of talking over
    // the song's opening, regardless of how short the intro is (#1465). Someone
    // asked for this track, so its first bars belong to them. On by default
    // WITHIN beds.enabled, which is itself off by default — so a fresh station
    // is unchanged, and a station already running beds gains this at upgrade.
    // That second half is a deliberate behaviour change, not an oversight.
    requestIntros: true,
    // Bed when the DJ's clip runs longer than this. Consulted ONLY where the
    // incoming track's vocal onset is unknown; a measured onset wins. See
    // bed-policy.rampBudgetMs. Requests ignore it — see requestIntros.
    thresholdSec: 12,
    // The bed's own exit crossfade — how long the next song takes to ramp in
    // after the tail below.
    crossSec: 6,
    // Solo bed between the DJ's last word and the start of that ramp (#1485
    // FR 5c). Sized INTO the bed rather than taken out of it, so this is the
    // quiet an operator hears at any crossSec — see bed-policy.bedLengthFor.
    tailSec: 3,
  },
  // Dead-air trim — cut near-silent runs off the head/tail of a track so a bad
  // rip's leading blank or a long mastering gap doesn't air as silence
  // (music/silence-trim.ts stamps liq_cue_in / liq_cue_out; Liquidsoap cuts
  // at request resolution). On by default, an announced upgrade change that
  // turns it on once for running stations too (settings/defaults-upgrade.ts):
  // the whole-file lane measures every track's edges by default (#2585), so
  // the measurement it acts on is there. Controller-side only — no mixer restart.
  silenceTrim: {
    enabled: true,
    // Gaps shorter than this are left alone. A track legitimately opens a beat
    // after zero, and a segued album's inter-track space is deliberate; only a
    // gap the listener would call dead air is worth a cue point.
    minGapMs: 1500,
  },
  // Fire-and-forget station-event POSTs (event list in broadcast/webhooks.ts).
  webhooks: [] as Webhook[],
  webhooksPolicy: {
    // When true, track.play POSTs only when listener count > 0 (fail-closed on
    // null/unknown/non-finite, like scrobble).
    trackPlayListenerGated: false,
  },
  // Each backend is independent, paste-only (no OAuth), and gated on listener
  // count > 0 at scrobble time — a null/unknown count is treated as zero, i.e.
  // fail closed. Keys live here OR in state/secrets.env (env wins). `username` is
  // display-only.
  scrobble: {
    lastfm: {
      enabled: false,
      apiKey: '',
      apiSecret: '',
      sessionKey: '',
      username: '',
    },
    listenbrainz: {
      enabled: false,
      userToken: '',
      username: '',
      // For self-hosted LB-compatible scrobblers (e.g. Koito). Submit URL is
      // `${baseUrl}/submit-listens`. Env LISTENBRAINZ_API_URL wins.
      baseUrl: '',
    },
    // Navidrome play reporting (#1298) — Subsonic `scrobble`, so playCount and
    // lastPlayed move and `.nsp` smart playlists rotate. No credentials of its
    // own (it reuses config.navidrome) and, unlike the two above, no listener
    // gate: see broadcast/scrobble-pure.ts. Off by default.
    navidrome: {
      enabled: false,
    },
  },

  // Track-selection windows read by BOTH pick paths — the pool picker's
  // candidate filter and the agent path's point-of-choice guard.
  //
  // `albumHours`: how long a record stays on cooldown after one of its tracks
  // airs (#1485 FR 3). 0 = OFF, and that is deliberate rather than timid: the
  // artist window already blocks everything an album window shorter than it
  // would, so an album cooldown is only ever worth setting ABOVE the artist
  // window — a number this code cannot pick for an operator, because it depends
  // on how album-heavy their catalogue is. Off means an upgrade is
  // byte-identical. See music/recency.ts albumKey.
  picker: {
    albumHours: 0,
    // Minimum track length in SECONDS below which a track is never PICKED
    // (#1573) — the floor operators with libraries full of 40-second skits,
    // interludes and album intros want. 0 = OFF, and off is the shipped
    // default so an upgrade picks byte-identically; a show's own
    // `minTrackLengthSeconds` (when set) overrides it. Named apart from
    // settings.minTrackSeconds(), which is the crossfade-derived floor and a
    // different number entirely — that one is this key's LOWER BOUND.
    //
    // Listener requests are exempt: an explicit ask is not a pick.
    minTrackLengthSeconds: 0,
  },

  // The player heart button (#991). `starInNavidrome` mirrors each first like
  // into Navidrome via Subsonic star. `influenceDj` feeds the most-liked tracks
  // back to BOTH pick paths as a weighted preference — never a lock.
  likes: {
    enabled: true,
    starInNavidrome: true,
    influenceDj: false,
    maxTracks: 10,
    windowDays: 30, // 0 = all time
  },

  // The listener Lyrics panel (`GET /lyrics/current`). On out of the box, and
  // an upgrade turns it on too: it republishes lyric text publicly and costs a
  // music-server call per track, which an operator can switch off. Per-track
  // timing fixes live in library.db, not here.
  lyrics: {
    enabled: true,
    // Look up synced lyrics on LRCLIB for a queued or on-air track the music
    // server has no timed lyrics for (music/lyrics-sources.ts). On by default
    // with the panel: it sends each such track's artist, title, album and
    // length to lrclib.net (or LRCLIB_URL), and acts only while the panel is on.
    lrclib: true,
  },
  // The Navidrome connection itself is in setup-config.json; this block is the
  // station's behaviour toward it. `reportRealPath`: keep Navidrome's "Report
  // Real Path" ticked on SUB/WAVE's own player rows (hourly + at boot), so
  // `path` is the file on disk rather than one built from tags. Off by default:
  // it writes to the operator's Navidrome. See music/navidrome-players-policy.ts.
  musicSource: {
    reportRealPath: false,
  },
};

export const BOUNDS = {
  // The keys converted to the shared schema (#1348) take their numbers from
  // schemas/settings.ts and re-export here: a mirrored module may not import a
  // non-mirrored one, so the schema has to own the constant.
  jingleRatio: { ...JINGLE_RATIO_BOUNDS, type: 'int' },
  crossfadeDuration: { ...CROSSFADE_DURATION_BOUNDS, type: 'float' },
  duckingVoice: { ...DUCK_DEPTH_BOUNDS, type: 'float' },
  duckingIntro: { ...DUCK_DEPTH_BOUNDS, type: 'float' },
  handoverOffsetMinutes: { ...HANDOVER_OFFSET_BOUNDS, type: 'int' },
  autoReturnMinutes: { ...AUTO_RETURN_MINUTES_BOUNDS, type: 'int' },
  micMaxSeconds: { ...MIC_MAX_SECONDS_BOUNDS, type: 'int' },
  bedsThresholdSec: { ...BEDS_THRESHOLD_SEC_BOUNDS, type: 'float' },
  bedsCrossSec: { ...BEDS_CROSS_SEC_BOUNDS, type: 'float' },
  bedsTailSec: { ...BEDS_TAIL_SEC_BOUNDS, type: 'float' },
  // Ceiling from the shared show schema: the strict show validator bounds-checks
  // a show's override against this station figure, so two copies would drift.
  maxTrackSeconds: { min: 0, max: SHOW_MAX_TRACK_SECONDS, type: 'int' },
  // The FLOOR's ceiling (#1573), from the same schema module for the same
  // reason. Far lower than the cap's — see SHOW_MIN_TRACK_LENGTH_MAX.
  minTrackLengthSeconds: { min: 0, max: SHOW_MIN_TRACK_LENGTH_MAX, type: 'int' },
  silenceTrimMinGapMs: { ...SILENCE_TRIM_MIN_GAP_MS_BOUNDS, type: 'int' },
  fadeAudibleEndDb: { ...FADE_AUDIBLE_END_DB_BOUNDS, type: 'float' },
  backupsKeep: { ...BACKUP_KEEP_BOUNDS, type: 'int' },
  loudnessTargetLufs: { ...LOUDNESS_TARGET_LUFS_BOUNDS, type: 'float' },
  loudnessMaxBoostDb: { ...LOUDNESS_MAX_BOOST_DB_BOUNDS, type: 'float' },
};

export const MP3_BITRATE_SET = new Set<number>(MP3_BITRATES);
export const OPUS_BITRATE_SET = new Set<number>(OPUS_BITRATES);
export const AAC_BITRATE_SET = new Set<number>(AAC_BITRATES);

// True when the four ElevenLabs voice_settings knobs all sit at their shipped
// defaults, i.e. the operator never tuned them. cloud-speech then OMITS the
// voice_settings block so ElevenLabs defers to the voice's own VoiceLab-saved
// settings instead of having these literals forced onto every call (#915).
export function cloudVoiceSettingsAreDefault(c: unknown): boolean {
  const d = DEFAULTS.tts.cloud;
  const cc = c as {
    voiceStability?: unknown;
    voiceStyle?: unknown;
    voiceSimilarityBoost?: unknown;
    voiceUseSpeakerBoost?: unknown;
  } | null | undefined;
  return cc?.voiceStability === d.voiceStability
    && cc?.voiceStyle === d.voiceStyle
    && cc?.voiceSimilarityBoost === d.voiceSimilarityBoost
    && cc?.voiceUseSpeakerBoost === d.voiceUseSpeakerBoost;
}

// Coerce a stored/per-show max-track-length to a clean integer SECOND count.
// `allowNull` distinguishes the two callers: the station default has no "unset"
// state (missing → 0 = off), whereas a per-show value uses null for "inherit the
// station default" (vs 0 = "unlimited override"). Clamps rather than throws —
// load() stays lenient.
export function coerceMaxTrackSeconds(raw: unknown, allowNull: boolean): number | null {
  if (raw == null || raw === '') return allowNull ? null : 0;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return allowNull ? null : 0;
  return Math.min(BOUNDS.maxTrackSeconds.max, Math.max(0, n));
}

// Coerce a stored/per-show minimum-track-length FLOOR to a clean integer SECOND
// count (#1573). Same two callers and the same allowNull split as
// coerceMaxTrackSeconds above — station default has no "unset" state (missing →
// 0 = no floor), a per-show value uses null for "inherit". Clamps rather than
// throws, so a hand-edited file bounds the show instead of deleting it.
export function coerceMinTrackLengthSeconds(raw: unknown, allowNull: boolean): number | null {
  if (raw == null || raw === '') return allowNull ? null : 0;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return allowNull ? null : 0;
  return Math.min(BOUNDS.minTrackLengthSeconds.max, Math.max(0, n));
}

// Back-compat: this cap was stored in MINUTES (`maxTrackMinutes`) before it moved
// to seconds. Returns the raw seconds value (leaving null/''/undefined untouched)
// for coerceMaxTrackSeconds to clamp.
export function rawMaxTrackSec(o: unknown): unknown {
  if (o == null) return o;
  const rec = o as Record<string, unknown>;
  if (rec.maxTrackSeconds != null && rec.maxTrackSeconds !== '') return rec.maxTrackSeconds;
  if (rec.maxTrackMinutes != null && rec.maxTrackMinutes !== '') return Number(rec.maxTrackMinutes) * 60;
  return rec.maxTrackSeconds;
}
