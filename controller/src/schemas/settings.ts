// Shared schemas for individual `POST /settings` patch keys — the first slice
// of the mega-endpoint conversion (#1348, split out of #1337).
//
// HARD RULE: this file may import ONLY from 'zod'. It is copied verbatim into
// the web bundle, so a project import or a node builtin here breaks the mirror.
// Enforced by controller/eslint.config.mjs and by gen-schemas.ts.
//
// WHY A KEY AT A TIME, AND NOT ONE SCHEMA FOR THE SETTINGS OBJECT
// ---------------------------------------------------------------
// The `/settings` body is a partial PATCH: every admin panel posts only the keys
// it owns. `z.object` strips unknown keys, so a schema over the whole settings
// object would silently delete whatever a form learns to send next. Instead each
// top-level key owns its own schema here and patch-registry.ts runs only the
// keys a patch actually carries, keeping the stripping scoped to blocks whose
// shape is fully known.
//
// FIDELITY IS THE POINT
// ---------------------
// No conversion may introduce a silent repair where the operator previously got
// a refusal, or vice versa (#1337's rule). The hand-rolled branches these
// replace carry a lot of ACCIDENTAL leniency, and reproducing it is most of the
// work:
//
//   * `parseInt`/`parseFloat` stringify first, so '5' and even '5abc' parse, and
//     a float on an int key TRUNCATES rather than failing (jingleRatio: 5.7
//     saves as 5). `z.number().int()` refuses all three — hence
//     settingsIntLike / settingsFloatLike.
//   * `!!value` accepts anything, so `enabled: 1` is `true`. See settingsBoolLike.
//   * `patch.beds || {}` makes a non-object block a silent no-op, not an error.
//     See settingsBlockOf.
//
// Tightening any of these is defensible — webhooks did exactly that — but it is
// a behaviour change and belongs in a PR that says so, so the frame itself can't
// be what hides a regression.
//
// The bounds live HERE rather than in defaults.ts's BOUNDS because a mirrored
// module may not import a non-mirrored one and the browser needs the same
// numbers to pre-flight the form; BOUNDS re-exports them. The web side must read
// from the mirror rather than hand-copying — which is what BedsSection did with
// a bare `60` and `15`.
import { z } from 'zod';

// Every top-level name in schemas/*.ts shares ONE scope in the flat mirror
// (module-private ones included), hence the SETTINGS_/settings prefixes.
export interface SettingsNumericBound {
  min: number;
  max: number;
}

// 0 = jingles off entirely — radio.liq skips the jingle rotate when the ratio
// file reads 0 (issue #997).
export const JINGLE_RATIO_BOUNDS: SettingsNumericBound = { min: 0, max: 1000 };

// 0 = bed every link whose incoming vocal onset is unknown. The ceiling is
// deliberately low: past ~60s the DJ has outlasted any script the generators
// produce, so a higher value is indistinguishable from beds being off.
export const BEDS_THRESHOLD_SEC_BOUNDS: SettingsNumericBound = { min: 0, max: 60 };

// The bed's ramp into the next song. bed-policy clamps this against the bed's
// own length too, so a long ramp on a short link can't invert the arithmetic.
export const BEDS_CROSS_SEC_BOUNDS: SettingsNumericBound = { min: 0, max: 15 };
export const BEDS_TAIL_SEC_BOUNDS: SettingsNumericBound = { min: 0, max: 15 };

// Dead-air trim: the smallest edge gap worth cutting. The FLOOR is what keeps
// the feature from eating deliberate silence — a segued album leaves a beat
// between tracks on purpose, and a mastering blank worth a cue point is
// measured in seconds, not frames. The ceiling bounds the same mistake from
// the other side: past 30s an operator is describing a different problem
// (a corrupt rip) than the one a cue point solves.
export const SILENCE_TRIM_MIN_GAP_MS_BOUNDS: SettingsNumericBound = { min: 250, max: 30000 };
// transitions.fadeAudibleEndDb: how far under the track's own loudness a fade
// ending stops being audible (music/silence-trim.ts).
export const FADE_AUDIBLE_END_DB_BOUNDS: SettingsNumericBound = { min: 15, max: 35 };

/**
 * `parseInt(raw, 10)` + a bounds check, exactly as the hand-rolled branch did.
 *
 * The parse is deliberately NOT `z.coerce.number().int()`. parseInt stringifies
 * its argument and reads a LEADING integer, so it accepts the string forms an
 * older admin build still posts and truncates a float instead of refusing it.
 * Swapping in a strict numeric schema turns three silent repairs into refusals
 * at once, which is the failure #1337 rules out.
 *
 * `message` names its own field because it is also the flat `error` string the
 * operator's toast shows, and those strings are unchanged from the branches
 * this replaces. patch-registry.ts is what supplies the dotted path for
 * `fieldErrors`, so the location is never lost.
 */
export function settingsIntLike(bounds: SettingsNumericBound, message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = parseInt(raw as string, 10);
      if (!Number.isFinite(v) || v < bounds.min || v > bounds.max) {
        ctx.addIssue({ code: 'custom', message });
      }
    })
    .transform((raw) => parseInt(raw as string, 10));
}

/** `parseFloat(raw)` + a bounds check. Same rationale as settingsIntLike. */
export function settingsFloatLike(bounds: SettingsNumericBound, message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = parseFloat(raw as string);
      if (!Number.isFinite(v) || v < bounds.min || v > bounds.max) {
        ctx.addIssue({ code: 'custom', message });
      }
    })
    .transform((raw) => parseFloat(raw as string));
}

/**
 * `!!value` — accepts anything, like the branches this replaces.
 *
 * Not `z.boolean()`. These keys are reached by backup restore, which posts a
 * whole (possibly hand-edited) settings.json straight to update(); a truthy
 * non-boolean that saves today would begin failing the entire restore.
 */
export function settingsBoolLike() {
  return z.unknown().transform((v) => !!v);
}

/**
 * A settings BLOCK — `{ enabled?, … }` — with the branches' own leniency:
 *
 *  - a non-object (or null) block is an empty patch, not an error, because
 *    `patch.beds || {}` followed by `bd.x !== undefined` no-ops on anything
 *    that isn't an object;
 *  - an explicitly-undefined field is absent, matching `!== undefined`;
 *  - unknown fields inside the block are dropped rather than refused. Only the
 *    TOP-level key inventory rejects unknowns (see patch-registry.ts), and for
 *    the same reason it is a route-only posture: a backup written by a newer
 *    version carries block fields this one has never heard of, and restore must
 *    not die on them.
 */
export function settingsBlockOf<T extends z.ZodRawShape>(shape: T) {
  return z.preprocess((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v !== undefined) out[k] = v;
    }
    return out;
  }, z.object(shape).partial());
}

/**
 * `Number(raw)` + a bounds check, with NO rounding.
 *
 * A THIRD numeric family, and the distinction is load-bearing. `Number('10abc')`
 * is NaN where `parseInt('10abc')` is 10, and `Number('')`/`Number(null)`/
 * `Number([])` are 0 where parseInt gives NaN. Branches using `Number()` refuse
 * junk strings and accept empty-ish values as zero — the exact opposite of the
 * parseInt family on both counts. Reusing settingsIntLike here would silently
 * start accepting '10abc' and start refusing null.
 */
export function settingsNumberLike(bounds: SettingsNumericBound, message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = Number(raw);
      if (!Number.isFinite(v) || v < bounds.min || v > bounds.max) {
        ctx.addIssue({ code: 'custom', message });
      }
    })
    .transform((raw) => Number(raw));
}

/** `Math.floor(Number(raw))` + bounds, checked on the FLOORED value. */
export function settingsNumberFloorLike(bounds: SettingsNumericBound, message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = Math.floor(Number(raw));
      if (!Number.isFinite(v) || v < bounds.min || v > bounds.max) {
        ctx.addIssue({ code: 'custom', message });
      }
    })
    .transform((raw) => Math.floor(Number(raw)));
}

/**
 * `Math.round(Number(raw))` + bounds, checked on the ROUNDED value.
 *
 * The rounding happens BEFORE the bounds test, so it can carry a value across
 * a bound in both directions: with [1, 25], `0.6` rounds to 1 and is accepted
 * while `0.4` rounds to 0 and is refused; `25.4` is accepted and `25.5` is
 * refused. A `z.number().int().min(1).max(25)` refuses all four. Preserved
 * deliberately — this is likes.maxTracks / likes.windowDays.
 */
export function settingsNumberRoundLike(bounds: SettingsNumericBound, message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = Math.round(Number(raw));
      if (!Number.isFinite(v) || v < bounds.min || v > bounds.max) {
        ctx.addIssue({ code: 'custom', message });
      }
    })
    .transform((raw) => Math.round(Number(raw)));
}

/**
 * `Number(raw)` bounds-checked BEFORE rounding, then rounded.
 *
 * stream.bufferSeconds only, and the order is the whole point: `59.6` passes
 * the `<= 60` test and stores as 60, while `60.4` fails it. Checking after the
 * round would accept 60.4; checking without rounding would store the fraction.
 */
export function settingsNumberPreRoundLike(bounds: SettingsNumericBound, message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = Number(raw);
      if (!Number.isFinite(v) || v < bounds.min || v > bounds.max) {
        ctx.addIssue({ code: 'custom', message });
      }
    })
    .transform((raw) => Math.round(Number(raw)));
}

/** `parseInt(raw, 10)` + membership of a fixed set (the encoder bitrates). */
export function settingsIntOneOf(allowed: readonly number[], message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = parseInt(raw as string, 10);
      if (!Number.isFinite(v) || !allowed.includes(v)) {
        ctx.addIssue({ code: 'custom', message });
      }
    })
    .transform((raw) => parseInt(raw as string, 10));
}

/**
 * Membership tested on the RAW value — no String(), no trim, no case folding.
 *
 * Deliberately not `z.enum`: zod's built-in message names the constraint in its
 * own words ('Invalid option: expected one of …'), and the registry carries the
 * message verbatim to the operator. These strings must not change.
 */
export function settingsStrictOneOf<T>(allowed: readonly T[], message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      if (!allowed.includes(raw as T)) ctx.addIssue({ code: 'custom', message });
    })
    .transform((raw) => raw as T);
}

/**
 * `String(raw ?? '').trim()` + a maximum length, measured AFTER the trim.
 *
 * Note `?? ''`: null becomes the empty string (clearing the field), NOT the
 * literal 'null'. Which of those a branch does varies by key and both are
 * reproduced — see settingsRawStringLike for the other posture.
 */
export function settingsTrimmedString(max: number, message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      if (String(raw ?? '').trim().length > max) ctx.addIssue({ code: 'custom', message });
    })
    .transform((raw) => String(raw ?? '').trim());
}

/**
 * A control character (C0 or DEL) in a saved secret. No real key holds one, and
 * fetch refuses a header value with a NUL, CR or LF in it, quoting the whole
 * value in its error. Every save path strips them, as the admin form's inputs
 * already do for line breaks, so a key pasted across a wrap through the API or
 * a restored backup is joined rather than refused; the key probes refuse one
 * instead (setup/secrets.ts secretValueIssue). The load path leaves a stored
 * value alone. Defined here because a mirrored module may import only zod.
 */
export const SECRET_CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;

export function stripSecretControlChars(value: string): string {
  return value.replace(new RegExp(SECRET_CONTROL_CHAR_RE.source, 'g'), '');
}

/**
 * `String(raw)` with NO trim and NO nullish default — search.apiKey's posture.
 *
 * `null` becomes the four-character string 'null' and is STORED. That is not a
 * good design, but it is the shipping one, and a secret field is the last place
 * to change storage behaviour by accident.
 */
export function settingsRawStringLike(max: number, message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      if (String(raw).length > max) ctx.addIssue({ code: 'custom', message });
    })
    .transform((raw) => String(raw));
}

/**
 * The header-name grammar `stream.countryHeader` accepts.
 *
 * RFC 7230 token characters minus the separators nobody puts in a proxy header,
 * capped at 64. It lives HERE rather than beside the resolver because a
 * mirrored module may import only `zod`, so the schema cannot import the
 * constant — the resolver (`broadcast/listener-country.ts`) imports it from
 * this file instead, keeping one declaration for the save path, the browser
 * pre-flight and the read path alike.
 */
export const STREAM_COUNTRY_HEADER_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;

/**
 * `llm.headers` / `llm.fallback.headers` — extra request headers the
 * openai-compatible transport sends on every call (#1618).
 *
 * The NAME grammar is `STREAM_COUNTRY_HEADER_RE`, not a second copy of it:
 * both fields are naming an HTTP header and the rule is the same RFC 7230
 * token, so this is an alias for the same reason `settings/vocab.ts`'s `ID_RE`
 * aliases `SHOW_ID_RE`. The VALUE grammar is printable ASCII on one line — a
 * header value is latin-1 on the wire, and a CR/LF in one is header injection
 * rather than a typo, so it is REFUSED rather than repaired.
 *
 * They live here for the same reason the country header's rule does: the admin
 * form runs the mirrored copy so a bad header name is caught before the save,
 * and the save path (`applyLlmLegPatch`) and the lenient load path
 * (`normalizeLlmHeaders`) import them rather than each restating the rule.
 */
export const LLM_HEADER_NAME_RE = STREAM_COUNTRY_HEADER_RE;
export const LLM_HEADER_VALUE_RE = /^[\x20-\x7E]+$/;

/** At most this many custom headers per leg, and this long a value. */
export const LLM_HEADERS_MAX = 10;
export const LLM_HEADER_VALUE_MAX = 500;

/**
 * Free-form request-body rows, `{ key, value }`: the openai-compatible cloud
 * TTS provider's `tts.cloud.compatParams` (#1317) and the chat legs'
 * `llm.bodyParams` / `llm.toolCallBodyParams` (#2296). One row grammar for
 * both, here so the admin form can pre-flight a row with the same rule the
 * save path (`settings/compat-params.ts` `validateCompatParams`) enforces.
 * A value that parses as a JSON literal is sent as one, anything else as a
 * string.
 */
export const BODY_PARAM_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
export const BODY_PARAM_MAX_ENTRIES = 20;
export const BODY_PARAM_KEY_MAX = 60;
export const BODY_PARAM_VALUE_MAX = 400;

/**
 * Chat body fields the station sets on every request, refused in both LLM
 * lists at save time and skipped at send time: overriding any of them could
 * break a forced tool call, the output cap or the hosted #1693 pairing.
 * `max_completion_tokens` is the output cap's other spelling: the SDK sends it
 * only for OpenAI reasoning ids, and vLLM reads it ahead of `max_tokens`.
 */
export const LLM_BODY_PARAM_RESERVED_KEYS = [
  'model', 'messages', 'tools', 'tool_choice', 'stream',
  'max_tokens', 'max_completion_tokens', 'response_format', 'stream_options',
];

// Native Google safety flags are independent per LLM leg. Only a literal true
// enables blocking; absent or malformed flags preserve the permissive default.
const geminiSafetyFlagSchema = z.unknown().transform((raw) => raw === true).default(false);
export const geminiSafetySchema = z.object({
  harassment: geminiSafetyFlagSchema,
  hateSpeech: geminiSafetyFlagSchema,
  sexuallyExplicit: geminiSafetyFlagSchema,
  dangerousContent: geminiSafetyFlagSchema,
});
export type GeminiSafety = z.output<typeof geminiSafetySchema>;

export function normalizeGeminiSafety(raw: unknown): GeminiSafety {
  return geminiSafetySchema.parse(
    raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {},
  );
}

/** Path length cap for `stream.geoipDbPath` — a generous PATH_MAX. */
export const STREAM_GEOIP_DB_PATH_MAX = 512;

/**
 * `String(raw ?? '').trim()` + the header-name grammar, empty allowed.
 *
 * Empty is the default and means "don't read a second header", so it must stay
 * accepted; anything else either matches the grammar or is REFUSED, because a
 * repaired header name would silently read a header the operator never named.
 */
export function settingsHeaderNameLike(message: string) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = String(raw ?? '').trim();
      if (v && !STREAM_COUNTRY_HEADER_RE.test(v)) ctx.addIssue({ code: 'custom', message });
    })
    .transform((raw) => String(raw ?? '').trim());
}

/**
 * A URL field: trim, length, then an http(s) scheme test on a non-empty value.
 *
 * `stripTrailingSlashes` is per-field and must be set from the branch being
 * replaced — embedding's URLs strip them, search.baseUrl and
 * scrobble.listenbrainz.baseUrl keep theirs (that consumer appends a path).
 */
export function settingsUrlLike(opts: {
  max: number;
  tooLong: string;
  badScheme: string;
  stripTrailingSlashes?: boolean;
}) {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = String(raw ?? '').trim();
      if (v.length > opts.max) {
        ctx.addIssue({ code: 'custom', message: opts.tooLong });
        return;
      }
      if (v && !/^https?:\/\//i.test(v)) {
        ctx.addIssue({ code: 'custom', message: opts.badScheme });
      }
    })
    .transform((raw) => {
      const v = String(raw ?? '').trim();
      return opts.stripTrailingSlashes ? v.replace(/\/+$/, '') : v;
    });
}

// --- vocabularies the converted keys need ----------------------------------
// Re-exported by settings/vocab.ts and settings/defaults.ts rather than
// duplicated: a mirrored module may not import a non-mirrored one, so whichever
// feature converts first owns the constant.

// Allowed MP3 bitrates — shared by the hourly archive and the live /stream.mp3
// mount. Matches the literal branches in radio.liq — %mp3(bitrate=…) needs a
// parse-time int, so the encoder is pre-baked for this small set. Add a branch
// in radio.liq if you add a value here.
export const SETTINGS_MP3_BITRATES = [64, 96, 128, 160, 192, 320] as const;
// Opus + AAC encoders share the same parse-time-literal constraint as %mp3.
export const SETTINGS_OPUS_BITRATES = [96, 128, 192, 256, 320] as const;
export const SETTINGS_AAC_BITRATES = [128, 192, 256] as const;

// Where per-track loudness comes from (queue.applyLoudnessGain, issue #998).
export const SETTINGS_LOUDNESS_SOURCES = [
  'replaygain-then-measured',
  'replaygain',
  'measured',
] as const;

// The search Select's groups, in display order.
export const SEARCH_PROVIDER_GROUPS = ['keyless', 'keyed', 'self-hosted'] as const;
export type SearchProviderGroup = (typeof SEARCH_PROVIDER_GROUPS)[number];

export interface SearchProviderEntry {
  id: string;
  group: SearchProviderGroup;
  // The Settings → Web search dropdown label, and the hint under it.
  label: string;
  hint: string;
  // How the backend takes the shared SEARCH_API_KEY: it needs one, it searches
  // without one and a key raises its limits, or it takes none.
  key: 'required' | 'optional' | 'none';
  // The key field: whose key it is, its placeholder, and where to get one.
  keyName?: string;
  keyPlaceholder?: string;
  keyUrl?: string;
  // An optional key is sent only when it starts with this, so a key left in the
  // shared slot by another provider is ignored rather than sent.
  keyPrefix?: string;
}

// The web-search backends, one record each and data only, in the order
// GET /settings serves them. Lives beside searchPatchSchema because a mirrored
// module may not import a sibling. The backends themselves are
// skills/web-search.ts and the key probes routes/settings/llm.ts.
export const SEARCH_PROVIDER_CATALOG = [
  {
    id: 'duckduckgo', group: 'keyless', label: 'DuckDuckGo (free, no key)', key: 'none',
    hint: 'DuckDuckGo Instant Answer, free and keyless. Useful for definitions and well-known entities; silent otherwise. The segment director treats silence as a valid outcome.',
  },
  {
    id: 'tavily', group: 'keyed', label: 'Tavily (paid web search)', key: 'required',
    keyName: 'Tavily', keyPlaceholder: 'tvly-…', keyUrl: 'https://app.tavily.com/home',
    hint: 'Tavily, paid web search with full results and an answer summary. Needs an API key.',
  },
  {
    id: 'brave', group: 'keyed', label: 'Brave Search (API key, free monthly credits)', key: 'required',
    keyName: 'Brave Search', keyPlaceholder: 'BSA…', keyUrl: 'https://api-dashboard.search.brave.com/app/keys',
    hint: 'Brave Search API: real web + news results for artist queries. Metered billing with $5/month in free credits (~1,000 queries; a card on file is required). SUB/WAVE caches every search for 30 minutes.',
  },
  {
    id: 'searxng', group: 'self-hosted', label: 'SearXNG (self-hosted)', key: 'none',
    hint: 'SearXNG, self-hosted meta-search aggregating Google, Brave, DDG and more. No API key needed, just a running SearXNG instance.',
  },
  {
    id: 'keenable', group: 'keyless', label: 'Keenable (free, no key needed)', key: 'optional',
    keyName: 'Keenable', keyPlaceholder: 'keen_…', keyUrl: 'https://keenable.ai/console', keyPrefix: 'keen_',
    hint: 'Keenable web search: real web results with no signup or API key, rate limited per IP. An optional Keenable key raises the limit. SUB/WAVE caches every search for 30 minutes.',
  },
  {
    id: 'parallel', group: 'keyless', label: 'Parallel (no key needed)', key: 'none',
    hint: 'Parallel web search via its anonymous MCP endpoint. No signup or key needed; free-tier rate limits apply. SUB/WAVE caches every search for 30 minutes.',
  },
  {
    id: 'firecrawl', group: 'keyed', label: 'Firecrawl (API key)', key: 'required',
    keyName: 'Firecrawl', keyPlaceholder: 'fc-…', keyUrl: 'https://www.firecrawl.dev/app/api-keys',
    hint: 'Firecrawl web search: real web results for artist queries. Needs an API key. SUB/WAVE caches every search for 30 minutes.',
  },
  {
    id: 'outcrawl', group: 'keyed', label: 'Outcrawl (API key, free monthly credits)', key: 'required',
    keyName: 'Outcrawl', keyPlaceholder: 'ock_…', keyUrl: 'https://outcrawl.ai/console',
    hint: 'Outcrawl web search: real web results for artist queries. Needs an API key; the free tier includes 1,000 credits a month. SUB/WAVE caches every search for 30 minutes.',
  },
  {
    id: 'specstream', group: 'keyed', label: 'SpecStream (API key)', key: 'required',
    keyName: 'SpecStream', keyPlaceholder: 'ss_live_…', keyUrl: 'https://specstream.ai/signup',
    hint: 'SpecStream web search: real web results for artist queries. Needs an API key; a paid API at $1 per 1,000 searches. SUB/WAVE caches every search for 30 minutes.',
  },
] as const satisfies readonly SearchProviderEntry[];

export const SETTINGS_SEARCH_PROVIDERS = SEARCH_PROVIDER_CATALOG.map((p) => p.id);

// One catalogue row by id, or undefined for an id the catalogue doesn't list.
export function searchProviderEntry(id: string | undefined): SearchProviderEntry | undefined {
  return SEARCH_PROVIDER_CATALOG.find((p) => p.id === id);
}

// A key name with its indefinite article: "a Tavily", "an Outcrawl". Every
// sentence that names a provider's key, in the controller and the admin UI,
// takes its article from here, so the two can't disagree.
export function withIndefiniteArticle(name: string): string {
  return /^[aeiou]/i.test(name) ? `an ${name}` : `a ${name}`;
}

/**
 * Cap for the optional SearXNG `engines=` pin. Generous on purpose — the value
 * is a comma-separated list of SearXNG `name:` fields, so a dozen engines with
 * multi-word names still fits well inside it.
 */
export const SETTINGS_SEARXNG_ENGINES_MAX = 500;

export const CROSSFADE_DURATION_BOUNDS: SettingsNumericBound = { min: 0, max: 30 };

// `smooth_add`'s `p` — the fraction of the music the mixer LEAVES UP while a
// voice channel has signal, so it reads backwards from a dB cut: SMALLER is a
// deeper duck. 1 is no duck at all (the DJ competes with the song) and 0 is a
// full mute under the voice, which is a legitimate operator taste and is NOT
// the music-paused interlude — the music keeps rolling underneath, silenced.
// Shared by both layers because they are the same knob at two depths.
export const DUCK_DEPTH_BOUNDS: SettingsNumericBound = { min: 0, max: 1 };

// How long BEFORE a show boundary the outgoing host signs off — the programme
// outro beat's placement, in station-clock minutes (`handover.offsetMinutes`).
//
// The step is not decoration. The outro is a window on the STATION clock that
// the talk table's programme row samples on a fixed PROCESS stride (see
// HANDOVER_OFFSET_STEP_MINUTES); the row gets exactly one sample inside a
// window only while that window is as wide as the stride and opens on a
// multiple of it. An offset the stride cannot land on is an outro that never
// airs at all, so the constraint is enforced at the save path rather than left
// to be discovered on air.
//
// The maximum keeps the moved window clear of the feature beat at :35–:39: at
// 20 the outro opens at :40, and anything larger would have the show sign off
// on top of its own feature.
export const HANDOVER_OFFSET_BOUNDS: SettingsNumericBound = { min: 5, max: 20 };

// The station-minute stride the talk table's programme row is sampled on, and
// therefore the width and alignment every station-clock beat
// window must have. Lives here — with the bound it constrains — rather than as
// a literal in the table, so the row and the operator's offset cannot drift
// apart: broadcast/talk-scheduler.ts imports it as the row's `stride`.
//
// Every real IANA zone's offset is a multiple of 15 minutes, so process and
// station minutes agree modulo 5 and the row lands on the same ticks either way.
export const HANDOVER_OFFSET_STEP_MINUTES = 5;
// −23 (EBU R128 broadcast) … −9 (very loud); −14 is the streaming standard.
export const LOUDNESS_TARGET_LUFS_BOUNDS: SettingsNumericBound = { min: -23, max: -9 };
// 0 disables boosting entirely (cut-only levelling); 12 dB is plenty.
export const LOUDNESS_MAX_BOOST_DB_BOUNDS: SettingsNumericBound = { min: 0, max: 12 };
// 0 disables burst-on-connect; past 60 a listener is a full minute behind the
// live edge and <queue-size> (which must exceed the burst) gets unreasonable.
// Named rather than inline because settings.load() bounds the stored value
// against the SAME figures — a hand-copied pair there is how the save path and
// the load path drift.
export const STREAM_BUFFER_SECONDS_BOUNDS: SettingsNumericBound = { min: 0, max: 60 };

// Icecast's <limits><clients> ceiling. 1 is the floor because 0 would render a
// station nobody can tune into; 10000 is far past what one homelab box serves
// and exists only to keep a typo out of the config. Licensing bodies in some
// countries calculate fees on simultaneous listener capacity, which is why this
// is a first-class setting rather than a convenience (#1300 FR 15).
export const STREAM_MAX_LISTENERS_BOUNDS: SettingsNumericBound = { min: 1, max: 10000 };

// Falling back to the product default is what an emptied station name does —
// see stationSchema.
// Album cooldown, in HOURS: how long after a track from a record airs before
// another track from that same record may be picked (#1485 FR 3). 0 = off, and
// off is the shipped default — the artist window already spaces everything an
// album window below it would catch, so a non-zero default would be a
// behaviour change on upgrade rather than a setting.
//
// Fractional hours are allowed (0.5 is a real answer on a small library) and
// the ceiling is 72: past three days this stops being a cooldown and becomes a
// second no-repeat window, which is what llm.noRepeatWindow is for, and on any
// catalogue small enough to notice the difference it would just walk the
// starvation cascade every pick.
export const PICKER_ALBUM_HOURS_BOUNDS: SettingsNumericBound = { min: 0, max: 72 };

// Station-wide minimum track length, in SECONDS: a track shorter than this is
// never PICKED (#1573). 0 = off, and off is the shipped default so an upgrade
// picks byte-identically.
//
// This is NOT settings.minTrackSeconds(), which is the crossfade-derived floor
// on the max-track-length CAP. That figure is this key's own lower bound (a
// positive value below it is refused in update(), where the crossfade is
// known), which is why the two must not share a name.
//
// The ceiling twins schemas/show.ts's SHOW_MIN_TRACK_LENGTH_MAX, which bounds
// the per-show override — a mirrored module may import only zod, so the two are
// separate declarations of one number and must move together.
export const PICKER_MIN_TRACK_LENGTH_BOUNDS: SettingsNumericBound = { min: 0, max: 3600 };

// Track Shortlist discovery passes (#1687): how many controller-run source
// calls build one shortlist. Unlike the agent's discoverySteps, 0 has no
// meaning here, because one pass is the smallest real shortlist.
export const SHORTLIST_PASSES_BOUNDS: SettingsNumericBound = { min: 1, max: 5 };
export const SHORTLIST_PASSES_DEFAULT = 3;

// Which of the three model routes run an agent tool loop (#1687): track
// selection, listener-request matching and segment delivery each choose
// independently. The agent deadline, the context-window floor and the
// output-cap warning apply to whichever of them are agentic, so every reader
// (DJ Doc, the Music selection form) asks here instead of re-deriving it.
// Absent values read as the shipped default, which is agentic for all three.
export function settingsAgentRoutes(llm: {
  trackSelection?: unknown;
  requestMatching?: unknown;
  segmentRuntime?: unknown;
} | null | undefined) {
  const picks = llm?.trackSelection !== 'shortlist';
  const requests = llm?.requestMatching !== 'direct';
  const segments = llm?.segmentRuntime !== 'direct';
  return { picks, requests, segments, any: picks || requests || segments };
}

export const SETTINGS_STATION_DEFAULT_NAME = 'SUB/WAVE';
export const SETTINGS_STATION_NAME_MAX = 80;
export const SETTINGS_STATION_DESCRIPTION_MAX = 200;
export const SETTINGS_DJ_HOUSE_RULES_MAX = 2000;

// The player skin is stored as a slug and never checked against a registry:
// the WEB side resolves it and falls back on unknowns, so an unrecognised value
// is DROPPED here rather than refused.
export const SETTINGS_SKIN_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

// --- the converted keys ----------------------------------------------------

// How many tracks play between jingles. Needs a mixer restart, which update()
// still decides — a schema says what a value may BE, never what applying it
// costs.
export const jingleRatioSchema = settingsIntLike(
  JINGLE_RATIO_BOUNDS,
  `jingleRatio must be int in [${JINGLE_RATIO_BOUNDS.min}, ${JINGLE_RATIO_BOUNDS.max}]`,
);

export const JINGLE_PLACEMENTS = ['between', 'over', 'both'] as const;
export type JinglePlacement = (typeof JINGLE_PLACEMENTS)[number];
export const jinglePlacementSchema = z.enum(JINGLE_PLACEMENTS, {
  error: `jinglePlacement must be one of ${JINGLE_PLACEMENTS.join(', ')}`,
});

/**
 * WHO counts the tracks between jingles (#1619).
 *
 * `'mixer'` is the pre-existing station: radio.liq's own
 * `rotate(weights=[1, jingle_ratio()])` draws a stinger every N tracks and the
 * controller only learns about it afterwards, through `jingle-playing.json`.
 * `'controller'` moves the count into the talk-slot planner, so a jingle is a
 * row like every other thing that takes the listener's ear — and the mixer's
 * ratio handoff file is written 0, which is already the documented way to
 * switch its rotate off (#997).
 *
 * Strict, like the two switches above and for the same reason: the key is new,
 * so there is no hand-rolled branch to inherit leniency from. `load()` still
 * coerces an unrecognised value in a hand-edited settings.json back to
 * `'mixer'`, so only a PATCH is refused.
 */
export const JINGLE_ROTATE_OWNERS = ['mixer', 'controller'] as const;
export type JingleRotateOwner = (typeof JINGLE_ROTATE_OWNERS)[number];
export const jingleRotateSchema = z.enum(JINGLE_ROTATE_OWNERS, {
  error: `jingleRotate must be one of ${JINGLE_ROTATE_OWNERS.join(', ')}`,
});

export const sfxPatchSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
});

export const bedsPatchSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
  requestIntros: settingsBoolLike(),
  thresholdSec: settingsFloatLike(
    BEDS_THRESHOLD_SEC_BOUNDS,
    `beds.thresholdSec must be number in [${BEDS_THRESHOLD_SEC_BOUNDS.min}, ${BEDS_THRESHOLD_SEC_BOUNDS.max}]`,
  ),
  crossSec: settingsFloatLike(
    BEDS_CROSS_SEC_BOUNDS,
    `beds.crossSec must be number in [${BEDS_CROSS_SEC_BOUNDS.min}, ${BEDS_CROSS_SEC_BOUNDS.max}]`,
  ),
  tailSec: settingsFloatLike(
    BEDS_TAIL_SEC_BOUNDS,
    `beds.tailSec must be number in [${BEDS_TAIL_SEC_BOUNDS.min}, ${BEDS_TAIL_SEC_BOUNDS.max}]`,
  ),
});

export const silenceTrimPatchSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
  minGapMs: settingsIntLike(
    SILENCE_TRIM_MIN_GAP_MS_BOUNDS,
    `silenceTrim.minGapMs must be int in [${SILENCE_TRIM_MIN_GAP_MS_BOUNDS.min}, ${SILENCE_TRIM_MIN_GAP_MS_BOUNDS.max}]`,
  ),
});

export const crossfadeDurationSchema = settingsFloatLike(
  CROSSFADE_DURATION_BOUNDS,
  `crossfadeDuration must be number in [${CROSSFADE_DURATION_BOUNDS.min}, ${CROSSFADE_DURATION_BOUNDS.max}]`,
);

// Both depths ride ONE block so the pair is edited and posted together — they
// are read once at mixer startup out of two liquidsoap_duck_*.txt files, and a
// half-applied pair would leave the light layer louder than the heavy one until
// the next save.
export const duckingPatchSchema = settingsBlockOf({
  voice: settingsFloatLike(
    DUCK_DEPTH_BOUNDS,
    `ducking.voice must be number in [${DUCK_DEPTH_BOUNDS.min}, ${DUCK_DEPTH_BOUNDS.max}]`,
  ),
  intro: settingsFloatLike(
    DUCK_DEPTH_BOUNDS,
    `ducking.intro must be number in [${DUCK_DEPTH_BOUNDS.min}, ${DUCK_DEPTH_BOUNDS.max}]`,
  ),
});

// Show handover timing (#1576). One field today, a block because the ordering
// half of the handover is a placement rule with no dial — a second timing knob
// belongs beside this one rather than as another flat top-level key.
export const handoverOffsetMinutesSchema = settingsIntLike(
  HANDOVER_OFFSET_BOUNDS,
  `handover.offsetMinutes must be int in [${HANDOVER_OFFSET_BOUNDS.min}, ${HANDOVER_OFFSET_BOUNDS.max}]`,
).refine(
  v => v % HANDOVER_OFFSET_STEP_MINUTES === 0,
  `handover.offsetMinutes must be a multiple of ${HANDOVER_OFFSET_STEP_MINUTES}`,
);

export const handoverPatchSchema = settingsBlockOf({
  offsetMinutes: handoverOffsetMinutesSchema,
});

// Auto-return (S19, getsubwave/desktop#20): how long a station in Manual (or
// Assist, which runs as Manual) may sit with no DJ track queued before it goes
// back to Auto by itself. The clock and its rules are broadcast/auto-return-
// policy.ts. The floor is 1, never 0: an operator may change the time but may
// never turn the return off (decided 2026-12-02), so there is no "off" value
// for this schema to accept. Two hours is the ceiling, long enough for a DJ who
// steps away mid-set and short enough that a forgotten desk still comes back.
export const AUTO_RETURN_MINUTES_BOUNDS: SettingsNumericBound = { min: 1, max: 120 };
export const AUTO_RETURN_MINUTES_DEFAULT = 10;

export const autoReturnMinutesSchema = settingsIntLike(
  AUTO_RETURN_MINUTES_BOUNDS,
  `autoReturn.minutes must be int in [${AUTO_RETURN_MINUTES_BOUNDS.min}, ${AUTO_RETURN_MINUTES_BOUNDS.max}]`,
);

export const autoReturnPatchSchema = settingsBlockOf({
  minutes: autoReturnMinutesSchema,
});

// The live mic (S20, routes/mic.ts). `enabled` builds the mixer's harbor
// input, so it takes a mixer restart and is off by default: a station that
// never turns it on runs exactly as before. `maxSeconds` is how long a DJ may
// hold the music for one break; the hold is that long, so the mixer ends a
// break nobody closes by itself. It can change, never turn off.
export const MIC_MAX_SECONDS_BOUNDS: SettingsNumericBound = { min: 30, max: 600 };
export const MIC_MAX_SECONDS_DEFAULT = 180;

export const micMaxSecondsSchema = settingsIntLike(
  MIC_MAX_SECONDS_BOUNDS,
  `mic.maxSeconds must be int in [${MIC_MAX_SECONDS_BOUNDS.min}, ${MIC_MAX_SECONDS_BOUNDS.max}]`,
);

export const micPatchSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
  maxSeconds: micMaxSecondsSchema,
});

// Per-effect kill switches for the DJ transition kit (#1565). A nested block
// rather than six flat keys beside pairDrain: that one is drain
// SCHEDULING, these are which gestures may air, and one operator turning off
// the dissolve should not read as a sibling of the pair-drain kill switch.
//
// Every field is absent-means-on, so a station that has never written this
// block keeps the whole kit — the resolver is settings/transition-effects.ts
// and it is the only place that rule is stated.
export const TRANSITION_EFFECTS = ['sweep', 'washout', 'blend', 'dissolve', 'chop', 'loop'] as const;
export type TransitionEffect = (typeof TRANSITION_EFFECTS)[number];

const transitionEffectsPatchSchema = settingsBlockOf({
  sweep: settingsBoolLike(),
  washout: settingsBoolLike(),
  blend: settingsBoolLike(),
  dissolve: settingsBoolLike(),
  chop: settingsBoolLike(),
  loop: settingsBoolLike(),
});

export const transitionsPatchSchema = settingsBlockOf({
  stemMixes: settingsStrictOneOf([true, false], 'transitions.stemMixes must be true or false'),
  // Which mix a pair that suits both gets; the other is its backup.
  stemMixFirst: settingsStrictOneOf(['blend', 'beats'], 'transitions.stemMixFirst must be "blend" or "beats"'),
  // Dismissing the note is the only thing a client may do to it.
  stemMixesNotice: settingsStrictOneOf([false], 'transitions.stemMixesNotice can only be dismissed (false)'),
  cacheNewStyleStems: settingsStrictOneOf([true, false], 'transitions.cacheNewStyleStems must be true or false'),
  pairDrain: settingsBoolLike(),
  equalPowerCrossfade: settingsBoolLike(),
  // New keys, so no stored leniency to preserve: refused unless a real
  // boolean / a real number in range (load() repairs a hand edit instead).
  fadeAudibleEnd: settingsStrictOneOf([true, false], 'transitions.fadeAudibleEnd must be true or false'),
  fadeAudibleEndDb: z
    .unknown()
    .superRefine((raw, ctx) => {
      if (
        typeof raw !== 'number' || !Number.isFinite(raw)
        || raw < FADE_AUDIBLE_END_DB_BOUNDS.min || raw > FADE_AUDIBLE_END_DB_BOUNDS.max
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `transitions.fadeAudibleEndDb must be number in [${FADE_AUDIBLE_END_DB_BOUNDS.min}, ${FADE_AUDIBLE_END_DB_BOUNDS.max}]`,
        });
      }
    })
    .transform((raw) => raw as number),
  tailFromCurve: settingsStrictOneOf([true, false], 'transitions.tailFromCurve must be true or false'),
  effects: transitionEffectsPatchSchema,
});

export const webhooksPolicyPatchSchema = settingsBlockOf({
  trackPlayListenerGated: settingsBoolLike(),
});

export const uiPatchSchema = settingsBlockOf({
  boothBuddy: settingsBoolLike(),
  tuneInOverlay: settingsBoolLike(),
  // Silently DROPPED when it doesn't match, never refused — and note there is
  // no `?? ''`, so String(null) is 'null' and String(7) is '7', both of which
  // match the slug pattern and are stored today. Returning undefined is how a
  // field opts out; the applier skips undefined.
  skin: z.unknown().transform((raw) => {
    const slug = String(raw).trim().toLowerCase();
    return SETTINGS_SKIN_RE.test(slug) ? slug : undefined;
  }),
});

export const loudnessPatchSchema = settingsBlockOf({
  targetLufs: settingsFloatLike(
    LOUDNESS_TARGET_LUFS_BOUNDS,
    `loudness.targetLufs must be number in [${LOUDNESS_TARGET_LUFS_BOUNDS.min}, ${LOUDNESS_TARGET_LUFS_BOUNDS.max}]`,
  ),
  maxBoostDb: settingsFloatLike(
    LOUDNESS_MAX_BOOST_DB_BOUNDS,
    `loudness.maxBoostDb must be number in [${LOUDNESS_MAX_BOOST_DB_BOUNDS.min}, ${LOUDNESS_MAX_BOOST_DB_BOUNDS.max}]`,
  ),
  source: settingsStrictOneOf(
    SETTINGS_LOUDNESS_SOURCES,
    `loudness.source must be one of: ${SETTINGS_LOUDNESS_SOURCES.join(', ')}`,
  ),
});

export const archivePatchSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
  bitrate: settingsIntOneOf(
    SETTINGS_MP3_BITRATES,
    `archive.bitrate must be one of: ${SETTINGS_MP3_BITRATES.join(', ')}`,
  ),
  // The dash below is an EN DASH (U+2013), carried over verbatim from the
  // branch this replaces. Retyping it as a hyphen changes the operator's toast.
  retentionDays: settingsIntLike(
    { min: 0, max: 3650 },
    'archive.retentionDays must be 0 (keep forever) or 1–3650 days',
  ),
});

// Scheduled, rotating backups (#1570). `off` is the default and MUST be first:
// a station that upgrades and changes nothing has no `backups` block at all,
// reads as `off`, and writes nothing — the absent-coerces-to-prior-behaviour
// rule, which for a feature that DELETES files is the whole safety story.
//
// Cadences are elapsed-time, not calendar (`monthly` is 30 days); the tick that
// applies them is hourly, so a station that is only up for part of the day
// still gets its backup. See backup/pure.ts.
export const SETTINGS_BACKUP_CADENCES = ['off', 'daily', 'weekly', 'monthly'] as const;

// The vocabulary and the block shape, named once. Every path that handles a
// schedule — the normaliser, `update()`, the runner, the admin card's labels —
// spells the same two names instead of restating `{ cadence: string; keep:
// number }`, so a cadence added here is a compile error everywhere it is not
// handled rather than a silent `?? id` fallback (#1585 review).
export type BackupCadence = (typeof SETTINGS_BACKUP_CADENCES)[number];
export interface ScheduledBackupSettings {
  cadence: BackupCadence;
  keep: number;
}

// Keep-last-N. The floor is 1, not 0: a retention that could delete the backup
// the run just wrote is a schedule that runs forever and leaves nothing behind.
// The ceiling is disk sympathy — a tag DB for a 30k-track library is >100 MB,
// so 100 kept dailies is already a hundred gigabytes.
export const BACKUP_KEEP_BOUNDS: SettingsNumericBound = { min: 1, max: 100 };

// The shipped retention, named rather than spelled `7` in three files. It is
// also the answer every lenient path gives for a `keep` it cannot read — see
// clampBackupKeep.
export const BACKUP_KEEP_DEFAULT = 7;

/**
 * The one lenient reading of `keep`, shared by every path that repairs rather
 * than refuses: `settings.load()`'s normaliser and the retention sweep itself.
 *
 * An unreadable value falls to BACKUP_KEEP_DEFAULT, never to the floor. The
 * floor is 1 — "keep only the newest" — which is the most destructive answer
 * available, and this is the only scheduled job in the station that deletes
 * operator files. Two copies of this clamp disagreeing about that direction is
 * exactly the drift the module boundary exists to stop, so there is one copy
 * and it lives beside the bound it enforces.
 *
 * The strict path (`backupsPatchSchema`) still REFUSES what this repairs — the
 * usual normalize-vs-validate split, neither restating the other's rule.
 */
export function clampBackupKeep(raw: unknown): number {
  return clampSettingsIntOr(raw, BACKUP_KEEP_BOUNDS, BACKUP_KEEP_DEFAULT);
}

/**
 * The lenient integer reading behind clampBackupKeep and the scheduled
 * tagger's `limit` (settings/normalize.ts): a number-like value floored and
 * clamped into `bounds`, anything unreadable the `fallback`. Absent and empty
 * are NO answer, not zero: `Number(null)` and `Number('')` are both 0, which
 * would clamp to the floor (for `keep`, 1: the most destructive reading
 * available) for a settings block that simply has no such field in it.
 */
export function clampSettingsIntOr(
  raw: unknown,
  bounds: { min: number; max: number },
  fallback: number,
): number {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(bounds.max, Math.max(bounds.min, Math.floor(n)));
}

export const backupsPatchSchema = settingsBlockOf({
  cadence: settingsStrictOneOf(
    SETTINGS_BACKUP_CADENCES,
    `backups.cadence must be one of: ${SETTINGS_BACKUP_CADENCES.join(', ')}`,
  ),
  // parseInt-family, like archive.retentionDays next door: the admin number
  // input posts a string on some paths and a float here is a typo worth
  // truncating rather than a body worth refusing.
  keep: settingsIntLike(
    BACKUP_KEEP_BOUNDS,
    `backups.keep must be int in [${BACKUP_KEEP_BOUNDS.min}, ${BACKUP_KEEP_BOUNDS.max}]`,
  ),
});

// Days before a "no source knows this year" answer (or a lookup that failed
// every retry) is asked again (#2681). 0 = never on its own.
export const ORIGINAL_YEAR_RETRY_DAYS_BOUNDS: SettingsNumericBound = { min: 0, max: 3650 };
export const ORIGINAL_YEAR_RETRY_DAYS_DEFAULT = 90;

// Scheduled tagging (#2282): a daily tagger run at a set station-clock time,
// so new music reaches the air without an operator pressing Start. `off` is
// the default and MUST be first: a station that upgrades and changes nothing
// has no `tagger` block, reads as `off` and never starts a run on its own.
// The decision lives in music/tag-schedule-policy.ts, the tick in
// broadcast/tag-schedule.ts.
export const SETTINGS_TAGGER_AUTO_MODES = ['off', 'daily'] as const;
export type TaggerAutoMode = (typeof SETTINGS_TAGGER_AUTO_MODES)[number];

// 24-hour `HH:MM` on the station clock.
export const TAGGER_AUTO_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// The run's `--limit`: 0 = every untagged track, the Run tab's "all". The
// ceiling only stops a typo; no library reaches it.
export const TAGGER_AUTO_LIMIT_BOUNDS: SettingsNumericBound = { min: 0, max: 1_000_000 };

// The Run tab's four step toggles, by the names POST /tag-library takes.
export interface TaggerAutoSteps {
  reconcile: boolean;
  enrich: boolean;
  tagMoods: boolean;
  analyze: boolean;
}
export const TAGGER_AUTO_STEP_KEYS = ['reconcile', 'enrich', 'tagMoods', 'analyze'] as const;

export interface TaggerAutoSettings {
  mode: TaggerAutoMode;
  time: string;
  limit: number;
  steps: TaggerAutoSteps;
}

// The shipped block: settings/defaults.ts DEFAULTS.tagger.auto, and the admin
// card's form before its first read. Off, so an upgrade changes nothing.
export const TAGGER_AUTO_DEFAULTS: Readonly<TaggerAutoSettings> = Object.freeze({
  mode: 'off',
  time: '02:30',
  limit: 0,
  steps: Object.freeze({ reconcile: true, enrich: true, tagMoods: true, analyze: true }),
});

export const taggerAutoTimeSchema = z
  .unknown()
  .superRefine((raw, ctx) => {
    if (typeof raw !== 'string' || !TAGGER_AUTO_TIME_RE.test(raw)) {
      ctx.addIssue({ code: 'custom', message: 'tagger.auto.time must be HH:MM (24-hour)' });
    }
  })
  .transform((raw) => raw as string);

// Each field schema is named once: the POST /settings patch (partial, with
// settingsBlockOf's leniency) and the Run tab's form (the whole block, through
// useZodForm) are both built from these, so neither restates a rule.
const taggerAutoStepsShape = {
  reconcile: settingsBoolLike(),
  enrich: settingsBoolLike(),
  tagMoods: settingsBoolLike(),
  analyze: settingsBoolLike(),
};
const taggerAutoFieldsShape = {
  mode: settingsStrictOneOf(
    SETTINGS_TAGGER_AUTO_MODES,
    `tagger.auto.mode must be one of: ${SETTINGS_TAGGER_AUTO_MODES.join(', ')}`,
  ),
  time: taggerAutoTimeSchema,
  limit: settingsIntLike(
    TAGGER_AUTO_LIMIT_BOUNDS,
    `tagger.auto.limit must be int in [${TAGGER_AUTO_LIMIT_BOUNDS.min}, ${TAGGER_AUTO_LIMIT_BOUNDS.max}] (0 = all untagged)`,
  ),
};

export const taggerPatchSchema = settingsBlockOf({
  auto: settingsBlockOf({ ...taggerAutoFieldsShape, steps: settingsBlockOf(taggerAutoStepsShape) }),
});

/** The whole `tagger.auto` block, as the admin card edits and posts it. */
export const taggerAutoFormSchema = z.object({
  ...taggerAutoFieldsShape,
  steps: z.object(taggerAutoStepsShape),
});

export const streamPatchSchema = settingsBlockOf({
  opusEnabled: settingsBoolLike(),
  flacEnabled: settingsBoolLike(),
  aacEnabled: settingsBoolLike(),
  idleWhenEmpty: settingsBoolLike(),
  opusBitrate: settingsIntOneOf(
    SETTINGS_OPUS_BITRATES,
    `stream.opusBitrate must be one of: ${SETTINGS_OPUS_BITRATES.join(', ')}`,
  ),
  aacBitrate: settingsIntOneOf(
    SETTINGS_AAC_BITRATES,
    `stream.aacBitrate must be one of: ${SETTINGS_AAC_BITRATES.join(', ')}`,
  ),
  bitrate: settingsIntOneOf(
    SETTINGS_MP3_BITRATES,
    `stream.bitrate must be one of: ${SETTINGS_MP3_BITRATES.join(', ')}`,
  ),
  // Number(), not parseInt — so '' / null / [] are 0 (a legal "no burst") and
  // '5abc' is refused. Bounds tested before the round; see the helper.
  bufferSeconds: settingsNumberPreRoundLike(
    STREAM_BUFFER_SECONDS_BOUNDS,
    `stream.bufferSeconds must be a number between ${STREAM_BUFFER_SECONDS_BOUNDS.min} and ${STREAM_BUFFER_SECONDS_BOUNDS.max}`,
  ),
  idleAfterMinutes: settingsIntLike(
    { min: 1, max: 1440 },
    'stream.idleAfterMinutes must be an integer between 1 and 1440',
  ),
  maxListeners: settingsIntLike(
    STREAM_MAX_LISTENERS_BOUNDS,
    `stream.maxListeners must be an integer between ${STREAM_MAX_LISTENERS_BOUNDS.min} and ${STREAM_MAX_LISTENERS_BOUNDS.max}`,
  ),
  // A header NAME, not a country. Refused rather than dropped when malformed:
  // this is typed by hand into a field whose only feedback is the Stats page
  // staying blank a day later, so a silent drop is the operator watching their
  // own input disappear — the same reasoning as the roster tag fields.
  countryHeader: settingsHeaderNameLike(
    'stream.countryHeader must be a header name (letters, digits and - _ . ~ ! # $ % & \' * + ^ ` |), or empty',
  ),
  // Absolute path to an operator-supplied MaxMind-format (.mmdb) database. Not
  // existence-checked here: a settings save must not depend on a bind mount the
  // broadcast container has and this process may not, and the reader already
  // fails open with a log line naming the path it could not read.
  geoipDbPath: settingsTrimmedString(
    STREAM_GEOIP_DB_PATH_MAX,
    `stream.geoipDbPath must be ${STREAM_GEOIP_DB_PATH_MAX} characters or fewer`,
  ),
});

export const weatherPatchSchema = settingsBlockOf({
  lat: settingsFloatLike({ min: -90, max: 90 }, 'weather.lat out of range'),
  lng: settingsFloatLike({ min: -180, max: 180 }, 'weather.lng out of range'),
  // Non-string or blank is IGNORED, not refused — the weather label can never
  // be blanked, and over-80 truncates rather than failing.
  locationName: z.unknown().transform((raw) => {
    if (typeof raw !== 'string' || !raw.trim()) return undefined;
    return raw.trim().slice(0, 80);
  }),
  // Same, except '' IS accepted here: it resets to the locationName fallback.
  onAirLocation: z.unknown().transform((raw) => {
    if (typeof raw !== 'string') return undefined;
    return raw.trim().slice(0, 80);
  }),
  units: settingsStrictOneOf(
    ['metric', 'imperial'] as const,
    "weather.units must be 'metric' or 'imperial'",
  ),
});

// Refuses over-length where load() truncates — the established strict/lenient
// split, not an oversight.
export const stationSchema = settingsTrimmedString(
  SETTINGS_STATION_NAME_MAX,
  `station name must be ${SETTINGS_STATION_NAME_MAX} chars or fewer`,
).transform((v) => (v === '' ? SETTINGS_STATION_DEFAULT_NAME : v));

export const stationDescriptionSchema = settingsTrimmedString(
  SETTINGS_STATION_DESCRIPTION_MAX,
  `station description must be ${SETTINGS_STATION_DESCRIPTION_MAX} chars or fewer`,
);

export const djHouseRulesSchema = settingsTrimmedString(
  SETTINGS_DJ_HOUSE_RULES_MAX,
  `djHouseRules must be at most ${SETTINGS_DJ_HOUSE_RULES_MAX} chars`,
);

/**
 * Deliberately NOT settingsBoolLike(): this key's branch has always been the
 * strict `typeof !== 'boolean'` refusal, the same posture `requests`' booleans
 * take, and loosening it to `!!value` here would be a behaviour change smuggled
 * in with a conversion. A hand-edited settings.json is unaffected either way —
 * load() coerces a non-boolean to the default, so only a PATCH is refused.
 */
export const djSpeakClockSchema = z.boolean({
  error: 'djSpeakClock must be a boolean',
});

/**
 * Talk placement switch (FR 5b of #1485). Same strict posture as
 * `djSpeakClockSchema` above and for the same reason: this key has never had a
 * hand-rolled branch to inherit leniency from, so it starts strict rather than
 * acquiring a coercion nobody asked for. load() still coerces a hand-edited
 * settings.json to the default, so only a PATCH is refused.
 */
export const djTalkOnlyBetweenTracksSchema = z.boolean({
  error: 'djTalkOnlyBetweenTracks must be a boolean',
});

export const ttsVoiceLevellingSchema = z.boolean({
  error: 'tts.voiceLevelling must be a boolean',
});

// Only this new flag is stateless; the other TTS fields retain their merged-state validation.
export const ttsPatchSchema = settingsBlockOf({
  voiceLevelling: ttsVoiceLevellingSchema,
});
export type TtsPatch = z.infer<typeof ttsPatchSchema>;

// The floor a rendered skill segment must clear before an opted-in show gives
// it a real gap instead of a duck. settingsIntLike, like every other numeric
// settings key: it accepts the admin form's string and truncates a float rather
// than refusing either, and its message names the field in house style instead
// of leaking zod's own wording.
export const PAUSE_TALK_MIN_SECONDS_BOUNDS: SettingsNumericBound = { min: 5, max: 90 };
export const pauseTalkMinSecondsSchema = settingsIntLike(
  PAUSE_TALK_MIN_SECONDS_BOUNDS,
  'pauseTalkMinSeconds must be a whole number of seconds between 5 and 90',
);

// The prompt-memory recap injected into every DJ script. The four-hour session
// roll is the hard ceiling on useful history, and the line/character caps keep
// an operator typo from consuming the model's whole context window.
export const DJ_RECAP_LIMIT_BOUNDS: SettingsNumericBound = { min: 1, max: 50 };
export const DJ_RECAP_MINUTES_BOUNDS: SettingsNumericBound = { min: 1, max: 240 };
export const DJ_RECAP_CHARS_BOUNDS: SettingsNumericBound = { min: 40, max: 1000 };

// DJ policy controls are grouped so future speaking/transition behaviour has
// one stable home in Settings. A missing block remains the pre-existing off.
export const djBehaviourPatchSchema = settingsBlockOf({
  showWelcome: z.boolean({ error: 'djBehaviour.showWelcome must be a boolean' }),
  previewNextShow: z.boolean({ error: 'djBehaviour.previewNextShow must be a boolean' }),
  sameHostAcknowledgement: z.boolean({ error: 'djBehaviour.sameHostAcknowledgement must be a boolean' }),
  holdDuckBetweenSpeakers: z.boolean({ error: 'djBehaviour.holdDuckBetweenSpeakers must be a boolean' }),
  extendedSleeveNotes: z.boolean({ error: 'djBehaviour.extendedSleeveNotes must be a boolean' }),
  releaseYearMentions: z.enum(['regular', 'occasional', 'rare'], {
    error: 'djBehaviour.releaseYearMentions must be regular, occasional or rare',
  }),
  recapLimit: settingsIntLike(
    DJ_RECAP_LIMIT_BOUNDS,
    'djBehaviour.recapLimit must be a whole number between 1 and 50',
  ),
  recapMinutes: settingsIntLike(
    DJ_RECAP_MINUTES_BOUNDS,
    'djBehaviour.recapMinutes must be a whole number of minutes between 1 and 240',
  ),
  recapChars: settingsIntLike(
    DJ_RECAP_CHARS_BOUNDS,
    'djBehaviour.recapChars must be a whole number between 40 and 1000',
  ),
});

/**
 * Station default for the show-boundary fade (#1574). Strict boolean, the same
 * posture as the two switches above and for the same reason — the key is new,
 * so there is no hand-rolled branch whose accidental leniency has to be
 * preserved. A show's own `fadeAtShowEnd` (schemas/show.ts) is the tri-state
 * that overrides it; this one is only ever true or false.
 */
export const fadeAtShowEndSchema = z.boolean({
  error: 'fadeAtShowEnd must be a boolean',
});

/**
 * Trim FIRST, then a strict pair — ' en-GB ' saves, 'en-gb' does not.
 *
 * Not settingsStrictOneOf: that tests the raw value, which is right for
 * weather.units / loudness.source / search.provider (all raw `includes` today)
 * and wrong here, where the branch coerces and trims before comparing.
 */
export const localeSchema = z
  .unknown()
  .superRefine((raw, ctx) => {
    const v = String(raw ?? '').trim();
    if (v !== 'en-GB' && v !== 'en-US') {
      ctx.addIssue({ code: 'custom', message: "locale must be 'en-GB' or 'en-US'" });
    }
  })
  .transform((raw) => String(raw ?? '').trim());

export const audioPatchSchema = settingsBlockOf({
  embeddings: settingsBoolLike(),
  vocalActivity: settingsBoolLike(),
  wholeFile: settingsBoolLike(),
  pickTimeHybrid: settingsBoolLike(),
  beatGridBackgroundPaused: settingsBoolLike(),
  beatGridPickTimeDevice: settingsStrictOneOf(['cpu', 'gpu'] as const, 'Pick-time device must be cpu or gpu'),
  wholeTrackBeatGrids: settingsBoolLike(),
  analyzeQuietOnly: settingsBoolLike(),
  // Number() with NO floor — a fractional GB budget is stored as a float today,
  // and load() doesn't floor it either.
  stemCacheGb: settingsNumberLike(
    { min: 1, max: 1000 },
    'audio.stemCacheGb must be between 1 and 1000',
  ),
  stemOrphanPurgeEnabled: settingsBoolLike(),
  analyzeQuietMinutes: settingsNumberFloorLike(
    { min: 1, max: 120 },
    'audio.analyzeQuietMinutes must be between 1 and 120',
  ),
});

// Track-selection windows that are neither LLM config nor stream config, and
// that BOTH pick paths read. A new key, so there is no hand-rolled branch to
// reproduce: `settingsNumberLike` is chosen on merit (Number() refuses '6abc'
// and keeps the fraction) rather than to preserve an accident.
export const pickerPatchSchema = settingsBlockOf({
  albumHours: settingsNumberLike(
    PICKER_ALBUM_HOURS_BOUNDS,
    `picker.albumHours must be between ${PICKER_ALBUM_HOURS_BOUNDS.min} and ${PICKER_ALBUM_HOURS_BOUNDS.max} (0 = off)`,
  ),
  // Bounds only. The crossfade-derived lower bound on a POSITIVE value is a
  // function of settings.crossfadeDuration, which a stateless schema does not
  // have — update() enforces it, exactly as it does for maxTrackSeconds.
  minTrackLengthSeconds: settingsNumberLike(
    PICKER_MIN_TRACK_LENGTH_BOUNDS,
    `picker.minTrackLengthSeconds must be between ${PICKER_MIN_TRACK_LENGTH_BOUNDS.min} and ${PICKER_MIN_TRACK_LENGTH_BOUNDS.max} (0 = off)`,
  ),
});

export const likesPatchSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
  starInNavidrome: settingsBoolLike(),
  influenceDj: settingsBoolLike(),
  maxTracks: settingsNumberRoundLike({ min: 1, max: 25 }, 'likes.maxTracks must be 1-25'),
  windowDays: settingsNumberRoundLike(
    { min: 0, max: 365 },
    'likes.windowDays must be 0-365 (0 = all time)',
  ),
});

// The listener Lyrics panel and its public read (`GET /lyrics/current`). On by
// default, and an operator can switch it off: it republishes third-party lyric
// text on an unauthenticated route and turns listener polling into calls
// against the music server.
export const lyricsPatchSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
  // The LRCLIB fallback for tracks with no timed lyrics on the music server.
  // Its own switch, also on by default: it sends what the station plays to a
  // third party.
  lrclib: settingsBoolLike(),
});

export const musicSourcePatchSchema = settingsBlockOf({
  reportRealPath: settingsBoolLike(),
});

export const searchPatchSchema = settingsBlockOf({
  provider: settingsStrictOneOf(
    SETTINGS_SEARCH_PROVIDERS,
    `search.provider must be one of: ${SETTINGS_SEARCH_PROVIDERS.join(', ')}`,
  ),
  // The one field here that TYPE-CHECKS instead of coercing. A number or null
  // is refused, where scrobble.listenbrainz.baseUrl (same shape, same message
  // tail) stringifies it. Do not unify them.
  baseUrl: z
    .unknown()
    .superRefine((raw, ctx) => {
      if (typeof raw !== 'string') {
        ctx.addIssue({ code: 'custom', message: 'search.baseUrl must be a string' });
        return;
      }
      const v = raw.trim();
      if (v.length > 500) {
        ctx.addIssue({ code: 'custom', message: 'search.baseUrl too long' });
        return;
      }
      if (v && !/^https?:\/\//i.test(v)) {
        ctx.addIssue({
          code: 'custom',
          message: 'search.baseUrl must start with http:// or https://',
        });
      }
    })
    .transform((raw) => String(raw).trim()),
  apiKey: settingsRawStringLike(200, 'search.apiKey must be 0-200 chars').transform(stripSecretControlChars),
  // Optional comma-separated SearXNG engine pin (#1353), appended as the
  // `engines=` query param when non-empty. New field, so it takes the trimmed
  // posture rather than search.apiKey's raw one — there is no stored behaviour
  // to preserve here, and a stray space around a name is a typo, not a value.
  searxngEngines: settingsTrimmedString(
    SETTINGS_SEARXNG_ENGINES_MAX,
    `search.searxngEngines must be 0-${SETTINGS_SEARXNG_ENGINES_MAX} chars`,
  ),
});

const scrobbleLastfmSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
  username: settingsTrimmedString(40, 'scrobble.lastfm.username must be 0-40 chars'),
  apiKey: settingsTrimmedString(200, 'scrobble.lastfm.apiKey must be 0-200 chars').transform(stripSecretControlChars),
  apiSecret: settingsTrimmedString(200, 'scrobble.lastfm.apiSecret must be 0-200 chars').transform(stripSecretControlChars),
  sessionKey: settingsTrimmedString(200, 'scrobble.lastfm.sessionKey must be 0-200 chars').transform(stripSecretControlChars),
});

const scrobbleListenbrainzSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
  username: settingsTrimmedString(40, 'scrobble.listenbrainz.username must be 0-40 chars'),
  userToken: settingsTrimmedString(200, 'scrobble.listenbrainz.userToken must be 0-200 chars').transform(stripSecretControlChars),
  // No trailing-slash strip: the consumer appends /submit-listens.
  baseUrl: settingsUrlLike({
    max: 500,
    tooLong: 'scrobble.listenbrainz.baseUrl too long',
    badScheme: 'scrobble.listenbrainz.baseUrl must start with http:// or https://',
  }),
});

// Navidrome (#1298) carries an enable flag and nothing else: the credentials
// are already the station's own `config.navidrome` (env / setup-config), so
// there is no key to paste here and no secret to redact.
const scrobbleNavidromeSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
});

export const scrobblePatchSchema = settingsBlockOf({
  lastfm: scrobbleLastfmSchema,
  listenbrainz: scrobbleListenbrainzSchema,
  navidrome: scrobbleNavidromeSchema,
});

/**
 * `''` = Auto (container TZ). Anything else must be a zone ICU knows.
 *
 * A try/catch probe rather than `Intl.supportedValuesOf`, so ALIASES validate
 * too (Europe/Kiev, US/Pacific, and numeric offsets like +05:30). It is also
 * case-insensitive, and the accepted string is stored verbatim rather than
 * canonicalised. `Intl` exists in the browser, so this mirrors cleanly;
 * time.ts re-exports it rather than keeping a second copy.
 */
export function settingsIsValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const timezoneSchema = z
  .unknown()
  .superRefine((raw, ctx) => {
    const v = String(raw ?? '').trim();
    if (v !== '' && !settingsIsValidTimezone(v)) {
      ctx.addIssue({
        code: 'custom',
        // The dash is an EM DASH (U+2014), carried over verbatim.
        message: `invalid timezone "${v}" — use an IANA name like Europe/Athens`,
      });
    }
  })
  .transform((raw) => String(raw ?? '').trim());

/**
 * The privacy block's FIELD rules. The lock-needs-a-password invariant is NOT
 * here and cannot be: it reads the MERGED state (a lock may be turned on by
 * this patch while the password comes from what is already stored), so it is a
 * property of the result rather than of the submitted value. It stays in
 * update(), which is also where the listenerAuth restart decision lives.
 *
 * `publishPersonaSouls` is deliberately outside that invariant — it is a
 * disclosure toggle, not a lock.
 */
export const privacyPatchSchema = settingsBlockOf({
  privatePlayer: settingsBoolLike(),
  publishPersonaSouls: settingsBoolLike(),
  listenerAuth: settingsBoolLike(),
  password: z
    .unknown()
    .superRefine((raw, ctx) => {
      const v = String(raw ?? '').trim();
      if (v.length > 128) {
        ctx.addIssue({ code: 'custom', message: 'privacy.password must be 0-128 chars' });
        return;
      }
      // The password travels in basic-auth userinfo and ?auth= query strings;
      // whitespace/control chars only cause client-side grief there. trim()
      // has already stripped the ends, so this only fires on INTERIOR space.
      if (/[\s]/.test(v)) {
        ctx.addIssue({
          code: 'custom',
          message: 'privacy.password must not contain whitespace',
        });
      }
    })
    .transform((raw) => String(raw ?? '').trim()),
});

// Alexa is a direct, station-owned integration. The merged-state check that
// requires a Skill ID lives in settings.update(), because enabled and skillId
// may arrive in the same patch. Protected listener streams use a temporary
// signed URL, so listener authentication is intentionally compatible with Alexa.
export const ALEXA_STREAM_MOUNTS = [
  '/stream.mp3',
  '/stream.opus',
  '/stream.aac',
] as const;
export type AlexaStreamMount = typeof ALEXA_STREAM_MOUNTS[number];

export const ALEXA_INTENT_POLICY_CAPABILITIES = [
  'playback.start',
  'request.status',
  'track.now',
  'track.previous',
  'track.upcoming',
  'queue.preview',
  'station.status',
  'track.recent',
  'track.details',
  'show.current',
  'request.song',
  'request.similar',
  'request.same-artist',
  'request.dedication',
  'request.replace',
  'request.cancel',
  'request.reminder',
] as const;
export type AlexaIntentPolicyCapabilityId = typeof ALEXA_INTENT_POLICY_CAPABILITIES[number];
export const ALEXA_INTENT_POLICY_DEFAULT_ALLOWED = [...ALEXA_INTENT_POLICY_CAPABILITIES] as const;

const alexaIntentPolicyCapabilitySchema = z.enum(ALEXA_INTENT_POLICY_CAPABILITIES);
export const alexaIntentPolicySchema = z.object({
  version: z.literal(1),
  mode: z.literal('allowlist'),
  allowed: z.array(alexaIntentPolicyCapabilitySchema)
    .max(ALEXA_INTENT_POLICY_CAPABILITIES.length)
    .refine(values => new Set(values).size === values.length, 'Alexa intent policy contains duplicate capabilities.'),
});

export const alexaPatchSchema = settingsBlockOf({
  enabled: settingsBoolLike(),
  skillId: settingsTrimmedString(200, 'alexa.skillId must be 200 chars or fewer'),
  streamMount: settingsStrictOneOf(
    ALEXA_STREAM_MOUNTS,
    `alexa.streamMount must be one of: ${ALEXA_STREAM_MOUNTS.join(', ')}`,
  ),
  tokenTtlHours: settingsIntLike(
    { min: 1, max: 168 },
    'alexa.tokenTtlHours must be an integer from 1 to 168',
  ),
  intentPolicy: alexaIntentPolicySchema,
});

/**
 * `requests` — every field falls back to the CURRENT stored value, so the
 * schema's job is to decide "usable or absent" and let update() spread the
 * result over what is stored.
 *
 * The usability rule is `intIn`'s and it is deliberately narrow: only a number,
 * a bigint or a NON-BLANK string counts. `null`, `''`, `false` and `[]` all
 * coerce to 0 under `Number()`, and without this guard an emptied admin input
 * (which arrives as JSON null) clamped to the field's FLOOR and silently
 * committed it — clearing the station hourly cap set it to 5/hour and closed
 * the request line. Anything unusable is dropped here, which update() reads as
 * "leave it alone".
 *
 * Note the booleans are `typeof === 'boolean'`, NOT `!!` — a truthy non-boolean
 * is IGNORED rather than coerced, the opposite posture to ui/privacy. Both are
 * shipping behaviour and neither may be unified onto the other.
 */
function settingsRequestsInt(bounds: SettingsNumericBound) {
  return z.unknown().transform((raw) => {
    if (typeof raw === 'string') {
      if (!raw.trim()) return undefined;
    } else if (typeof raw !== 'number' && typeof raw !== 'bigint') {
      return undefined;
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) return undefined;
    return Math.min(bounds.max, Math.max(bounds.min, Math.round(n)));
  });
}

function settingsRequestsBool() {
  return z.unknown().transform((raw) => (typeof raw === 'boolean' ? raw : undefined));
}

export const requestsPatchSchema = settingsBlockOf({
  enabled: settingsRequestsBool(),
  onePendingPerIp: settingsRequestsBool(),
  maxPending: settingsRequestsInt({ min: 1, max: 50 }),
  globalHourlyCap: settingsRequestsInt({ min: 5, max: 500 }),
  repeatCooldownMin: settingsRequestsInt({ min: 0, max: 1440 }),
  cooldownSec: settingsRequestsInt({ min: 5, max: 600 }),
  perIpHourlyCap: settingsRequestsInt({ min: 1, max: 100 }),
});

// --- the mood family -------------------------------------------------------

export const SETTINGS_MOODS_LIMIT = 40;
export const SETTINGS_MOOD_NAME_MAX = 40;
export const SETTINGS_MOOD_PROMPT_MAX = 200;
export const SETTINGS_FESTIVALS_LIMIT = 50;

// The 8 fixed time-of-day slots and the 6 fixed weather conditions. Both maps
// are REBUILT over these key sets, so an unknown key in the patch is dropped.
export const SETTINGS_MOOD_PERIODS = [
  'early-morning', 'morning', 'midday', 'afternoon',
  'drive-time', 'evening', 'late-evening', 'after-hours',
] as const;
export const SETTINGS_WEATHER_CONDITIONS = [
  'clear', 'cloudy', 'foggy', 'rainy', 'snowy', 'stormy',
] as const;

/** Canonical mood id form. The operator's typed string is silently rewritten. */
export function settingsNormalizeMoodName(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The context the three mood MAPS validate against.
 *
 * `moodNames` is nullable and null means "this caller cannot check that rule" —
 * the same convention ShowSchemaContext and ScheduleSchemaContext use. The
 * route passes null: the effective vocabulary depends on whether `moods` is in
 * the same patch and on what validating it produced, which is update()'s
 * ordering to know, not the middleware's. So the route checks SHAPE and
 * update() checks membership, one schema, two postures.
 */
export interface SettingsMoodContext {
  moodNames: string[] | null;
}

export const moodsSchema = z
  .unknown()
  .superRefine((raw, ctx) => {
    if (!Array.isArray(raw)) {
      ctx.addIssue({ code: 'custom', message: 'moods must be an array' });
      return;
    }
    if (raw.length < 1) {
      ctx.addIssue({ code: 'custom', message: 'moods must have at least one entry' });
      return;
    }
    if (raw.length > SETTINGS_MOODS_LIMIT) {
      ctx.addIssue({
        code: 'custom',
        message: `moods must be at most ${SETTINGS_MOODS_LIMIT} entries`,
      });
      return;
    }
    const seen = new Set<string>();
    raw.forEach((item, i) => {
      if (!item || typeof item !== 'object') {
        ctx.addIssue({ code: 'custom', message: `moods[${i}] must be an object`, path: [i] });
        return;
      }
      const name = settingsNormalizeMoodName((item as { name?: unknown }).name);
      if (name.length < 1 || name.length > SETTINGS_MOOD_NAME_MAX) {
        ctx.addIssue({
          code: 'custom',
          message: `moods[${i}].name must be 1-${SETTINGS_MOOD_NAME_MAX} chars (letters, digits, dashes)`,
          path: [i, 'name'],
        });
        return;
      }
      // Duplicate detection runs on the NORMALISED name, so 'Chill' + 'chill'
      // is a refusal rather than two rows.
      if (seen.has(name)) {
        ctx.addIssue({
          code: 'custom',
          message: `moods[${i}].name "${name}" is a duplicate`,
          path: [i, 'name'],
        });
        return;
      }
      seen.add(name);
    });
  })
  .transform((raw) =>
    (raw as Array<Record<string, unknown>>).map((item) => ({
      name: settingsNormalizeMoodName(item.name),
      clapPrompt:
        typeof item.clapPrompt === 'string'
          ? item.clapPrompt.trim().slice(0, SETTINGS_MOOD_PROMPT_MAX)
          : '',
    })),
  );

/**
 * A fixed-key mood map. Both maps are rebuilt over their own key set.
 *
 * `allowEmpty` is the one difference between the two and it is NOT cosmetic:
 * moodSchedule requires every one of its 8 periods (an omitted period coerces
 * to '' and refuses), while weatherMoods treats '' as "no mood steer" — so a
 * weatherMoods patch naming one condition silently BLANKS the other five and
 * answers 200. Both behaviours are preserved exactly as they are.
 */
function settingsMoodMap(
  keys: readonly string[],
  label: string,
  allowEmpty: boolean,
  ctx: SettingsMoodContext,
) {
  const names = ctx.moodNames ? new Set(ctx.moodNames) : null;
  const list = ctx.moodNames ? ctx.moodNames.join(', ') : '';
  return z
    .unknown()
    .superRefine((raw, issues) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        issues.addIssue({ code: 'custom', message: `${label} must be an object` });
        return;
      }
      if (!names) return; // shape-only posture — see SettingsMoodContext
      for (const key of keys) {
        const v = String((raw as Record<string, unknown>)[key] ?? '').trim();
        if (allowEmpty && !v) continue;
        if (!names.has(v)) {
          issues.addIssue({
            code: 'custom',
            message: allowEmpty
              ? `${label}.${key} must be a mood (${list}) or empty`
              : `${label}.${key} must be one of: ${list}`,
            path: [key],
          });
        }
      }
    })
    .transform((raw) => {
      const src = (raw || {}) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const key of keys) out[key] = String(src[key] ?? '').trim();
      return out;
    });
}

export function moodScheduleSchema(ctx: SettingsMoodContext) {
  return settingsMoodMap(SETTINGS_MOOD_PERIODS, 'moodSchedule', false, ctx);
}

export function weatherMoodsSchema(ctx: SettingsMoodContext) {
  return settingsMoodMap(SETTINGS_WEATHER_CONDITIONS, 'weatherMoods', true, ctx);
}

// Festival field bounds. Named rather than left as literals inside the schema
// because the admin editor needs the same numbers for its maxLength / min / max
// attributes, and it was hard-coding them — the drift that had already bitten
// the persona editor.
export const SETTINGS_FESTIVAL_NAME_MAX = 80;
export const SETTINGS_FESTIVAL_DESCRIPTION_MAX = 200;
// Days either side of the date on which the festival's mood applies. The
// ceiling is deliberately low: past a fortnight a "festival window" is just a
// season, which is what moodSchedule is for.
export const SETTINGS_FESTIVAL_WINDOW_DAYS_MAX = 14;
// A festival with an end date (#2112) runs month/day through endMonth/endDay
// inclusive, wrapping past New Year when the end falls earlier in the year,
// and windowDays does not apply to it. The cap is higher than the window's
// because operators asked for their own start and stop dates around a season
// (a family's Christmas from late November into January), but it still stops
// a festival from standing in for moodSchedule all year: while one is active
// its mood outranks weather and time of day in dominantMood.
export const SETTINGS_FESTIVAL_RANGE_DAYS_MAX = 60;
// A holiday that moves every year (#2443) carries a rule in place of its day:
// `week` + `weekday` for a weekday of its month, or `easterOffset` for a number
// of days from Easter Sunday. -1 is the month's last such weekday, as in an
// iCalendar BYDAY; there is no fifth, which most months don't have. The offset
// reaches Septuagesima (-63) and the Sacred Heart (+68), and never leaves the
// year Easter is in.
export const SETTINGS_FESTIVAL_WEEKS = [1, 2, 3, 4, -1] as const;
export const SETTINGS_FESTIVAL_EASTER_OFFSET_MAX = 70;

// Feb has 29 so a range is measured on the longest calendar it can span.
const FESTIVAL_DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function festivalDayOfYear(month: number, day: number): number {
  let n = day;
  for (let i = 0; i < month - 1; i++) n += FESTIVAL_DAYS_IN_MONTH[i] ?? 31;
  return n;
}

function festivalMonthDayOk(month: unknown, day: unknown): boolean {
  return Number.isInteger(month)
    && (month as number) >= 1 && (month as number) <= 12
    && Number.isInteger(day)
    && (day as number) >= 1
    && (day as number) <= (FESTIVAL_DAYS_IN_MONTH[(month as number) - 1] ?? 31);
}

/** What decides a festival's date; the rule fields are `unknown` because a hand-edited file can hold anything. */
export type SettingsFestivalDates = {
  month: number;
  day: number;
  windowDays?: number;
  endMonth?: unknown;
  endDay?: unknown;
  week?: unknown;
  weekday?: unknown;
  easterOffset?: unknown;
};

export type SettingsFestivalRule =
  | { kind: 'weekday'; month: number; week: number; weekday: number }
  | { kind: 'easter'; offset: number };

/**
 * The rule of a festival that moves every year, or null for a fixed date. Like
 * festivalEnd, the one read of its fields: a half-set or malformed rule reads
 * as absent, so that festival falls on its month and day.
 */
export function festivalRule(f: {
  month?: unknown; week?: unknown; weekday?: unknown; easterOffset?: unknown;
}): SettingsFestivalRule | null {
  if (f.easterOffset != null) {
    const offset = Number(f.easterOffset);
    if (!Number.isInteger(offset) || Math.abs(offset) > SETTINGS_FESTIVAL_EASTER_OFFSET_MAX) return null;
    return { kind: 'easter', offset };
  }
  if (f.week == null || f.weekday == null) return null;
  const month = Number(f.month);
  const week = Number(f.week);
  const weekday = Number(f.weekday);
  if (!festivalMonthDayOk(month, 1)) return null;
  if (!(SETTINGS_FESTIVAL_WEEKS as readonly number[]).includes(week)) return null;
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return null;
  return { kind: 'weekday', month, week, weekday };
}

/** Days a start/end pair covers, both ends counted. An end before the start wraps the year. */
export function festivalRangeDays(
  month: number, day: number, endMonth: number, endDay: number,
): number {
  const span = festivalDayOfYear(endMonth, endDay) - festivalDayOfYear(month, day);
  return (span < 0 ? span + 366 : span) + 1;
}

/**
 * A festival's end date, or null when it is a single day (± window). The one
 * read of endMonth/endDay for every caller: a half-set, malformed or
 * over-long end, which only a hand-edited settings.json can hold, reads as
 * absent, so that festival keeps today's single-day behaviour. So does an end
 * on a festival with a rule, whose start moves and an end date would not.
 */
export function festivalEnd(f: {
  month?: unknown; day?: unknown; endMonth?: unknown; endDay?: unknown;
  week?: unknown; weekday?: unknown; easterOffset?: unknown;
}): { month: number; day: number } | null {
  if (f.endMonth == null || f.endDay == null) return null;
  if (festivalRule(f)) return null;
  const month = Number(f.month);
  const day = Number(f.day);
  const endMonth = Number(f.endMonth);
  const endDay = Number(f.endDay);
  if (!festivalMonthDayOk(month, day) || !festivalMonthDayOk(endMonth, endDay)) return null;
  if (festivalRangeDays(month, day, endMonth, endDay) > SETTINGS_FESTIVAL_RANGE_DAYS_MAX) return null;
  return { month: endMonth, day: endDay };
}

const FESTIVAL_DAY_MS = 24 * 60 * 60 * 1000;

// Easter Sunday in the Gregorian calendar (the Western churches' date), by the
// Meeus/Jones/Butcher algorithm.
function easterSundayUtc(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1);
}

/** The festival's date in `year`, at midnight UTC: its rule's, else its month and day. */
export function festivalDateUtc(f: SettingsFestivalDates, year: number): number {
  const rule = festivalRule(f);
  if (!rule) return Date.UTC(year, f.month - 1, f.day);
  if (rule.kind === 'easter') return easterSundayUtc(year) + rule.offset * FESTIVAL_DAY_MS;
  if (rule.week === -1) {
    const last = Date.UTC(year, rule.month, 0);
    return last - ((new Date(last).getUTCDay() - rule.weekday + 7) % 7) * FESTIVAL_DAY_MS;
  }
  const first = Date.UTC(year, rule.month - 1, 1);
  const toWeekday = (rule.weekday - new Date(first).getUTCDay() + 7) % 7;
  return first + (toWeekday + (rule.week - 1) * 7) * FESTIVAL_DAY_MS;
}

// The month and day a festival with a rule is saved with. No clock here, so not
// this year's date: the earliest a weekday can fall, and the middle of Easter's
// five weeks. Nothing on this version reads them; they keep the entry valid for
// one without rules, which reads a fixed date.
function festivalNominalDate(rule: SettingsFestivalRule): { month: number; day: number } {
  if (rule.kind === 'easter') {
    const d = new Date(Date.UTC(2026, 3, 8 + rule.offset));
    return { month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  }
  const day = rule.week === -1
    ? (FESTIVAL_DAYS_IN_MONTH[rule.month - 1] ?? 31) - 6
    : (rule.week - 1) * 7 + 1;
  return { month: rule.month, day };
}

/**
 * Is the festival on, on this calendar date (the station's local date)? The
 * one rule for the controller (getFestivalContext) and the admin panel's
 * "now" badge.
 *
 * A single-day festival compares real dates, so its window spans month and
 * year boundaries, and a Feb 29 date rolls to Mar 1 in a common year
 * (Date.UTC). A ranged one compares month/day keys like the blocklist's
 * seasonal window: a Feb 29 start begins Mar 1 in a common year, and a Feb 29
 * end ends on Feb 28. A range of one day is that single day, window ignored.
 *
 * A festival with a rule is a single day whose date is worked out per year.
 */
export function festivalActiveOn(
  f: SettingsFestivalDates,
  today: { year: number; month: number; day: number },
): boolean {
  const end = festivalEnd(f);
  if (end) {
    const k = today.month * 100 + today.day;
    const from = f.month * 100 + f.day;
    const to = end.month * 100 + end.day;
    // A one-day range is that day with no window, judged below like any
    // single day: a Feb 29 → Feb 29 range would otherwise start Mar 1 and end
    // Feb 28, and never be on in a common year.
    if (from !== to) return from <= to ? k >= from && k <= to : k >= from || k <= to;
  }
  const window = end ? 0 : f.windowDays || 0;
  const t = Date.UTC(today.year, today.month - 1, today.day);
  // Adjacent years cover a window reaching across Dec 31 / Jan 1.
  for (const yy of [today.year - 1, today.year, today.year + 1]) {
    if (Math.abs(festivalDateUtc(f, yy) - t) <= window * FESTIVAL_DAY_MS) return true;
  }
  return false;
}

export type SettingsFestival = {
  month: number;
  day: number;
  name: string;
  mood: string;
  description: string;
  windowDays: number;
  endMonth?: number;
  endDay?: number;
  week?: number;
  weekday?: number;
  easterOffset?: number;
};

export function festivalsSchema(ctx: SettingsMoodContext) {
  const names = ctx.moodNames ? new Set(ctx.moodNames) : null;
  const list = ctx.moodNames ? ctx.moodNames.join(', ') : '';
  return z
    .unknown()
    .superRefine((raw, issues) => {
      if (!Array.isArray(raw)) {
        issues.addIssue({ code: 'custom', message: 'festivals must be an array' });
        return;
      }
      if (raw.length > SETTINGS_FESTIVALS_LIMIT) {
        issues.addIssue({
          code: 'custom',
          message: `festivals must be at most ${SETTINGS_FESTIVALS_LIMIT} entries`,
        });
        return;
      }
      raw.forEach((item, i) => {
        const add = (message: string, field?: string) =>
          issues.addIssue({
            code: 'custom',
            message,
            path: field ? [i, field] : [i],
          });
        if (!item || typeof item !== 'object') {
          add(`festivals[${i}] must be an object`);
          return;
        }
        const f = item as Record<string, unknown>;
        const name = String(f.name ?? '').trim();
        if (name.length < 1 || name.length > SETTINGS_FESTIVAL_NAME_MAX) {
          add(`festivals[${i}].name must be 1-${SETTINGS_FESTIVAL_NAME_MAX} chars`, 'name');
          return;
        }
        // Optional rule (#2443), in place of the day: week and weekday, or
        // easterOffset, which needs no month either.
        const hasWeek = f.week != null;
        const hasWeekday = f.weekday != null;
        const hasEaster = f.easterOffset != null;
        const moves = hasWeek || hasWeekday || hasEaster;
        if (hasEaster && (hasWeek || hasWeekday)) {
          add(`festivals[${i}] takes week and weekday, or easterOffset, not both`, 'easterOffset');
          return;
        }
        if (hasEaster) {
          const offset = Number(f.easterOffset);
          if (!Number.isInteger(offset) || Math.abs(offset) > SETTINGS_FESTIVAL_EASTER_OFFSET_MAX) {
            add(
              `festivals[${i}].easterOffset must be an integer from -${SETTINGS_FESTIVAL_EASTER_OFFSET_MAX} to ${SETTINGS_FESTIVAL_EASTER_OFFSET_MAX}`,
              'easterOffset',
            );
            return;
          }
        } else if (moves) {
          if (!hasWeek || !hasWeekday) {
            add(`festivals[${i}] needs both week and weekday, or neither`, hasWeek ? 'weekday' : 'week');
            return;
          }
          if (!(SETTINGS_FESTIVAL_WEEKS as readonly number[]).includes(Number(f.week))) {
            add(`festivals[${i}].week must be 1-4, or -1 for the last`, 'week');
            return;
          }
          const weekday = Number(f.weekday);
          if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
            add(`festivals[${i}].weekday must be an integer 0-6, Sunday to Saturday`, 'weekday');
            return;
          }
        }
        if (moves && (f.endMonth != null || f.endDay != null)) {
          add(`festivals[${i}] moves every year, so it can't have an end date`, 'endMonth');
          return;
        }
        const month = Number(f.month);
        if (!hasEaster && (!Number.isInteger(month) || month < 1 || month > 12)) {
          add(`festivals[${i}].month must be an integer 1-12`, 'month');
          return;
        }
        // Feb allows 29 — in a common year a leap-day festival fires Mar 1
        // (Date.UTC rolls the date over in getFestivalContext). The day bound
        // is indexed off the month, so it must stay downstream of a valid one.
        // The `?? 31` is unreachable (month is already 1-12) but the WEB build
        // typechecks the mirror under noUncheckedIndexedAccess, where a bare
        // index is `number | undefined`.
        const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 31;
        const day = Number(f.day);
        if (!moves && (!Number.isInteger(day) || day < 1 || day > daysInMonth)) {
          add(
            `festivals[${i}].day must be an integer 1-${daysInMonth} for month ${month}`,
            'day',
          );
          return;
        }
        const mood = String(f.mood ?? '').trim();
        // '' is NOT allowed — every festival must name a mood, so the empty
        // string simply fails the set membership.
        if (names && !names.has(mood)) {
          add(`festivals[${i}].mood must be one of: ${list}`, 'mood');
          return;
        }
        const windowDays = Number(f.windowDays ?? 0);
        if (
          !Number.isInteger(windowDays)
          || windowDays < 0
          || windowDays > SETTINGS_FESTIVAL_WINDOW_DAYS_MAX
        ) {
          add(
            `festivals[${i}].windowDays must be an integer 0-${SETTINGS_FESTIVAL_WINDOW_DAYS_MAX}`,
            'windowDays',
          );
          return;
        }
        // Optional end date (#2112): both or neither. null/undefined is
        // "no end", so a festival saved before this field is unchanged.
        const hasEndMonth = f.endMonth != null;
        const hasEndDay = f.endDay != null;
        if (!hasEndMonth && !hasEndDay) return;
        if (!hasEndMonth || !hasEndDay) {
          add(
            `festivals[${i}] needs both endMonth and endDay, or neither`,
            hasEndMonth ? 'endDay' : 'endMonth',
          );
          return;
        }
        const endMonth = Number(f.endMonth);
        if (!Number.isInteger(endMonth) || endMonth < 1 || endMonth > 12) {
          add(`festivals[${i}].endMonth must be an integer 1-12`, 'endMonth');
          return;
        }
        const endDaysInMonth = FESTIVAL_DAYS_IN_MONTH[endMonth - 1] ?? 31;
        const endDay = Number(f.endDay);
        if (!Number.isInteger(endDay) || endDay < 1 || endDay > endDaysInMonth) {
          add(
            `festivals[${i}].endDay must be an integer 1-${endDaysInMonth} for month ${endMonth}`,
            'endDay',
          );
          return;
        }
        if (festivalRangeDays(month, day, endMonth, endDay) > SETTINGS_FESTIVAL_RANGE_DAYS_MAX) {
          add(
            `festivals[${i}] may run at most ${SETTINGS_FESTIVAL_RANGE_DAYS_MAX} days, start and end included`,
            'endDay',
          );
        }
      });
    })
    .transform((raw) =>
      (raw as Array<Record<string, unknown>>).map((f): SettingsFestival => {
        const rule = festivalRule(f);
        return {
          ...(rule ? festivalNominalDate(rule) : { month: Number(f.month), day: Number(f.day) }),
          name: String(f.name ?? '').trim(),
          mood: String(f.mood ?? '').trim(),
          description:
            typeof f.description === 'string'
              ? f.description.trim().slice(0, SETTINGS_FESTIVAL_DESCRIPTION_MAX)
              : '',
          windowDays: Number(f.windowDays ?? 0),
          // Present only on a ranged festival or one with a rule, so a
          // single-day one saves exactly the shape it always has.
          ...(f.endMonth != null && f.endDay != null
            ? { endMonth: Number(f.endMonth), endDay: Number(f.endDay) }
            : {}),
          ...(rule?.kind === 'weekday' ? { week: rule.week, weekday: rule.weekday } : {}),
          ...(rule?.kind === 'easter' ? { easterOffset: rule.offset } : {}),
        };
      }),
    );
}


// ── theme ────────────────────────────────────────────────────────────────────

/**
 * `theme` — only `active` is a settings value; everything else in the block is
 * derived at serve time.
 *
 * A NON-OBJECT block is a silent no-op (`patch.theme || {}`), so it is coerced
 * rather than refused — the settingsBlockOf posture. And `active` is optional
 * BECAUSE the branch acts only `if (t.active !== undefined)`: a patch of
 * `{theme: {}}` has always been a legal no-op.
 *
 * What stays in update(): the "is this a theme id that actually exists" check.
 * It is async (the registry reads the themes dir) and it FALLS BACK to the
 * built-in default rather than refusing (#917 — throwing there aborted the whole
 * restore for any install whose active theme id had since been retired), which
 * is a repair only the server can make.
 */
export const themePatchSchema = z.preprocess(
  (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}),
  z.object({
    active: z
      .unknown()
      .optional()
      .transform((raw, ctx) => {
        if (raw === undefined) return undefined;
        const v = String(raw ?? '').trim();
        if (!v) {
          ctx.addIssue({ code: 'custom', message: 'theme.active must be a theme id' });
          return z.NEVER;
        }
        return v;
      }),
  }),
);

export const maxTrackLengthModeSchema = z.enum(['cut', 'exclude'], { error: 'maxTrackLengthMode must be cut or exclude' });

// ── maxTrackSeconds ──────────────────────────────────────────────────────────

/**
 * The station-wide track-length cap. 0 = unlimited.
 *
 * BOUNDS ONLY. The crossfade-derived FLOOR ("a non-zero cap must leave solo
 * airtime") stays in update(), for the reason ShowSchemaContext's
 * `minTrackSeconds: null` documents: the floor is a function of the crossfade,
 * which the SAME patch may be changing, so only update() — which applies the
 * crossfade first — can judge it.
 *
 * The legacy `maxTrackMinutes` alias is deliberately NOT registered beside this.
 * One branch serves both keys through `rawMaxTrackSec`, whose precedence rule is
 * "seconds wins whenever it is present and non-empty" — so when both ride along,
 * an unusable minutes value is IGNORED today, and a schema on that key would
 * refuse a body that currently saves. An empty/absent seconds value passes here
 * for the same reason: precedence hands off to minutes, and update() is still
 * the authoritative chokepoint for whatever it resolves.
 */
export function maxTrackSecondsValueSchema(bounds: SettingsNumericBound) {
  return settingsIntLike(
    bounds,
    `maxTrackSeconds must be int in [${bounds.min}, ${bounds.max}]`,
  );
}

/**
 * The REGISTRY entry — the same rule, one posture looser.
 *
 * `rawMaxTrackSec`'s precedence is "seconds wins whenever it is present and
 * non-empty", so an absent or empty `maxTrackSeconds` beside a `maxTrackMinutes`
 * is a legal body that hands off rather than a failure. update() validates the
 * RESOLVED value with maxTrackSecondsValueSchema above, which is why the bound
 * itself is written once.
 *
 * The legacy `maxTrackMinutes` alias is deliberately NOT registered: when both
 * ride along, an unusable minutes value is IGNORED today, and a schema on that
 * key would refuse a body that currently saves.
 */
export function maxTrackSecondsSchema(bounds: SettingsNumericBound) {
  const value = maxTrackSecondsValueSchema(bounds);
  return z.unknown().superRefine((raw, ctx) => {
    if (raw == null || raw === '') return;
    const r = value.safeParse(raw);
    if (!r.success) {
      for (const issue of r.error.issues) ctx.addIssue({ code: 'custom', message: issue.message });
    }
  });
}

// ── the DJ prompt selection ──────────────────────────────────────────────────

/**
 * `activeDjPromptId` — '' selects the built-in default, otherwise the id of a
 * djPrompts entry.
 *
 * Coercion ONLY: `String(x ?? '').trim()` is the whole of what the branch does
 * to this value. Whether the id resolves is a cross-key question answered after
 * `djPrompts` has been applied, and it stays in update() — the same patch may be
 * replacing the library the id has to name.
 */
export const activeDjPromptIdSchema = z
  .unknown()
  .optional()
  .transform((raw) => String(raw ?? '').trim());

/**
 * `djPrompt` — the legacy single-field prompt (onboarding, older clients).
 *
 * Its two rules are pure and convert; what stays in update() is the MAPPING onto
 * the library — '' selects the default, and custom text reuses the entry with
 * identical text or appends a new "Custom prompt" — which reads and writes
 * `next.djPrompts` and can hit the library cap.
 */
export function djPromptTextSchema(bounds: { min: number; max: number }) {
  return z
    .unknown()
    .optional()
    .transform((raw, ctx) => {
      const v = String(raw ?? '').trim();
      if (v === '') return v;
      if (v.length < bounds.min || v.length > bounds.max) {
        ctx.addIssue({
          code: 'custom',
          message: `djPrompt must be empty (use the default) or ${bounds.min}-${bounds.max} chars`,
        });
        return z.NEVER;
      }
      if (!v.includes('{name}')) {
        ctx.addIssue({ code: 'custom', message: 'djPrompt must contain the {name} placeholder' });
        return z.NEVER;
      }
      return v;
    });
}

// ── Gemini Extended Voice Library default filter ──────────────────────────────
// A BCP-47 language tag, used ONLY to decide which page of the voice catalogue
// the admin browser opens on. It is not a constraint on a persona's voice and it
// never reaches the engine — Gemini takes its accent from the voice itself.
//
// Deliberately NOT an enum of the languages Google currently serves. That
// vocabulary changes under us, and a list here would silently exclude a voice
// the operator can see in AI Studio (the failure being fixed). The shape is
// checked instead; the real values are discovered at browse time.
export const GEMINI_LIBRARY_LANGUAGE_MAX = 35;

// language[-Script][-REGION][-variant…]: a 2-3 letter (or 5-8 letter) primary
// subtag, then optional 4-letter script, 2-letter/3-digit region, and any number
// of 1-8 alphanumeric subtags. Structural only — it proves the string is a tag,
// never that Google serves it.
const BCP47 = /^[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|[0-9]{3}))?(-[a-z0-9]{1,8})*$/i;

/** Canonicalise a BCP-47 tag so `en-au`, `EN-AU` and `en-AU` cannot become three
 *  dropdown entries: primary subtag lowercase, script Titlecase, region
 *  UPPERCASE. Google's filter is a case-insensitive exact match, so this is
 *  safe, and an unrecognisable tag is returned trimmed rather than dropped. */
export function normalizeGeminiLibraryLanguage(raw: unknown): string {
  const v = String(raw ?? '').trim();
  if (!v) return '';
  // Index-safe rather than `parts[0]` / `p[0]`: this file is COPIED into the web
  // bundle, which compiles it with `noUncheckedIndexedAccess`, and a mirror that
  // does not typecheck is a mirror nobody can regenerate.
  const out: string[] = [];
  const parts = v.split('-');
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i] ?? '';
    // Empty segments are KEPT, not skipped. Skipping them turned the malformed
    // `en-AU-` into the valid `en-AU`, so a typo was silently repaired into a
    // setting the operator never typed — the exact silent-repair behaviour the
    // patch-path rules forbid. Preserved, the trailing hyphen fails BCP47 below
    // and the save is refused, which is the answer the operator needs.
    if (i > 0 && /^[a-z]{4}$/i.test(p)) {
      out.push(p.charAt(0).toUpperCase() + p.slice(1).toLowerCase());
    } else if (i > 0 && /^([a-z]{2}|[0-9]{3})$/i.test(p)) {
      out.push(p.toUpperCase());
    } else {
      out.push(p.toLowerCase());
    }
  }
  return out.join('-');
}

/** Whether a value is a usable `libraryLanguage`. Empty is valid and means
 *  "every language". Shared by the strict save path and the lenient load path
 *  so a hand-edited settings.json cannot wedge boot — and mirrored, so the
 *  admin form pre-flights with the same rule the route enforces. */
export function isGeminiLibraryLanguage(raw: unknown): boolean {
  const v = normalizeGeminiLibraryLanguage(raw);
  return v === '' || (v.length <= GEMINI_LIBRARY_LANGUAGE_MAX && BCP47.test(v));
}
