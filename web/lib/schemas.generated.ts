// GENERATED FILE — do not edit by hand.
// Mirror of controller/src/schemas/*.ts. Regenerate with:
//   cd controller && npm run gen:schemas
// CI fails if this drifts from the controller schemas.
//
// These are the SAME schemas the controller enforces. The form resolver and the
// route middleware therefore cannot disagree.

import { z } from 'zod';

// ─── from controller/src/schemas/access.ts ───────────────────────────────

// Operator tokens (S6, getsubwave/subwave-pro#80, perminder-klair/subwave#1901):
// a console pairs once with a code the admin makes in the web admin, then holds
// a named, revocable token instead of the admin password. Each token carries
// scopes, and every admin route needs one of them (access/scope-policy.ts).
//
// Zod only: this file is mirrored into the admin bundle.

/** What a token may do. `read`: every admin read but the sensitive ones.
 *  `air`: what goes on or comes off air (queue, say, drops, segments, skills,
 *  jingles, effects, skip, fade, the mode). `shows`: takeovers and the
 *  schedule. `stream`: the mixer and the streams. `mic`: the live mic,
 *  reserved. `admin`: everything, tokens included. */
export const TOKEN_SCOPES = ['read', 'air', 'shows', 'stream', 'mic', 'admin'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

/** A pairing code: six digits, once, for five minutes. */
export const PAIR_CODE_LENGTH = 6;

/** POST /tokens/pair: the admin makes a code for these scopes. */
export const pairCodeBodySchema = z.object({
  scopes: z.array(z.enum(TOKEN_SCOPES, { error: 'unknown scope' })).min(1, 'choose at least one scope').max(TOKEN_SCOPES.length),
});
export type PairCodeBody = z.infer<typeof pairCodeBodySchema>;

/** POST /pair: a console trades the code for its token, naming itself. */
export const pairBodySchema = z.object({
  code: z.string().trim().regex(new RegExp(`^\\d{${PAIR_CODE_LENGTH}}$`), `the code is ${PAIR_CODE_LENGTH} digits`),
  name: z.string().trim().min(1, 'name this device').max(60, 'at most 60 characters'),
});
export type PairBody = z.infer<typeof pairBodySchema>;

/** A token as every read shows it: never its secret or hash. */
export interface TokenView {
  id: string;
  name: string;
  scopes: TokenScope[];
  createdAt: string;
  lastUsedAt: string | null;
}

/** GET /tokens: the paired tokens and the live code's status (never the code). */
export interface TokensRead {
  tokens: TokenView[];
  pairCode: { scopes: TokenScope[]; expiresAt: string; triesLeft: number } | null;
}

// ─── from controller/src/schemas/beat-grid.ts ────────────────────────────

// Beat grid shapes: the optional evidence attached to a measured window, the
// whole-track grid the library stores, and the Beat This model register both
// are checked against. Neither the window metadata nor agreement with librosa
// qualifies a track for any kind of stem transition.
//
// THE MODEL REGISTER. A stored whole-track grid is timestamps measured from one
// exact recording by one exact ONNX file, and it records that file's sha256.
// The sha256 is checked at three places: the analyzer measures only with a
// file the register lets it use (analyze_worker.py, `model_may_measure`), the
// controller reads a stored grid only when its recorded model and
// preprocessing are readable here, and Stem Beats applies the same read rule
// (stem_beats_cues.py `cues_from_whole_grid`). The checksum stays: an unknown
// or home-made file never measures, and a grid it measured is never read.
//
// What the register adds is a state per file, because deleting a hash is not
// a way to retire a model. The read check runs on every grid the controller
// loads, so a release that dropped the previous model's hash would make every
// stored grid unreadable the moment the station restarted on it, mid-show if
// one is on air, and every feature reading grids would fall back to legacy
// timing until each was measured again: one by one at pick time, or by a
// Backfill, which counts a grid from an unregistered file as missing
// (beat-grid-coverage.ts) and would measure them all, days of GPU on a large
// library. A newer model does not make old timestamps wrong.
//
//   current  the analyzer may measure with it, and its grids are read;
//   older    superseded: the analyzer refuses to measure with it, and the
//            grids it measured are still read. A model upgrade moves the
//            previous model here, never out of the register;
//   revoked  found faulty: refused for measuring, and its stored grids are
//            refused too. The one deliberate way to drop grids. Coverage
//            counts a revoked file's grids as missing (by model_sha256), so
//            a normal Backfill measures them again; a revoked preprocessing
//            version has no column, so its grids need a refresh Backfill.
//
// Preprocessing versions follow the same states: the analyzer writes the
// current one, and a stored grid reads when its version is registered and not
// revoked. So neither a model nor a preprocessing change invalidates stored
// grids at a restart.
//
// controller/scripts/beat_this_grid.py carries the same register for the
// analyzer, and scripts/beat-this-model-register.test.ts reads that file and
// fails on any difference. Change both together (tools/beat-this/README.md,
// "Publishing a new model version").

// The model names the register files each export under.
export const beatThisModelSchema = z.enum(['small0', 'final0']);
export type BeatThisModelName = z.infer<typeof beatThisModelSchema>;
export type BeatThisRegisterState = 'current' | 'older' | 'revoked';
export interface BeatThisModelEntry {
  readonly model: BeatThisModelName;
  readonly sha256: string;
  readonly state: BeatThisRegisterState;
}
export interface BeatThisPreprocessingEntry {
  readonly version: number;
  readonly state: BeatThisRegisterState;
}

export const BEAT_THIS_MODEL_REGISTER: readonly BeatThisModelEntry[] = [
  { model: 'small0', sha256: '5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf', state: 'current' },
  { model: 'final0', sha256: '6ea0954f813f58cd945bd9215c0ed39330e811baa428ede6576bc32149eca965', state: 'current' },
  // The published release asset beat-this-final0-v1 (tools/beat-this/README.md):
  // the same checkpoint, exported on another machine, since an ONNX export is
  // not byte-identical across machines.
  { model: 'final0', sha256: '32530cda7a47f42876ee0b4f6adf33ce813be7584536f87ca069a9dff95279ed', state: 'current' },
];

export const BEAT_THIS_PREPROCESSING_REGISTER: readonly BeatThisPreprocessingEntry[] = [
  { version: 1, state: 'current' },
];

// A state whose stored grids are read: everything but revoked.
function readableState(state: BeatThisRegisterState | null): boolean {
  return state === 'current' || state === 'older';
}

/** The register's state for this model file, or null when it is not registered. */
export function beatThisModelState(
  model: string, sha256: string, register: readonly BeatThisModelEntry[] = BEAT_THIS_MODEL_REGISTER,
): BeatThisRegisterState | null {
  return register.find(entry => entry.model === model && entry.sha256 === sha256)?.state ?? null;
}

/** The register's state for this preprocessing version, or null when it is not registered. */
export function beatThisPreprocessingState(
  version: number, register: readonly BeatThisPreprocessingEntry[] = BEAT_THIS_PREPROCESSING_REGISTER,
): BeatThisRegisterState | null {
  return register.find(entry => entry.version === version)?.state ?? null;
}

/** A stored grid from this model file is read: registered and not revoked. */
export function wholeGridModelReadable(
  model: string, sha256: string, register: readonly BeatThisModelEntry[] = BEAT_THIS_MODEL_REGISTER,
): boolean {
  return readableState(beatThisModelState(model, sha256, register));
}

/**
 * A grid from this preprocessing version is read, whole-track or a window's
 * provenance: registered and not revoked.
 */
export function beatThisPreprocessingReadable(
  version: number, register: readonly BeatThisPreprocessingEntry[] = BEAT_THIS_PREPROCESSING_REGISTER,
): boolean {
  return readableState(beatThisPreprocessingState(version, register));
}

export const beatGridProvenanceSchema = z.object({
  version: z.literal(1),
  backend: z.literal('beat-this-onnx'),
  model: z.enum(['small0', 'final0', 'custom']),
  modelSha256: z.string().regex(/^[a-f0-9]{64}$/),
  preprocessingVersion: z.number().int().refine(version => beatThisPreprocessingReadable(version)),
  windowStartMs: z.number().int().nonnegative(),
  windowEndMs: z.number().int().positive(),
  evidence: z.object({
    medianBpm: z.number().positive().nullable(),
    intervalSupport: z.number().min(0).max(1).nullable(),
    librosaBeatSupport: z.number().min(0).max(1).nullable(),
  }),
  source: z.object({
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().nonnegative(),
    complete: z.boolean().nullable(),
  }).optional(),
}).refine(v => v.windowEndMs > v.windowStartMs);

export type BeatGridProvenance = z.infer<typeof beatGridProvenanceSchema>;

export function parseBeatGridProvenance(value: unknown): BeatGridProvenance | null {
  const result = beatGridProvenanceSchema.safeParse(value);
  return result.success ? result.data : null;
}

// The half-bar drop a whole-track grid may carry: where the track's biggest
// low-end change lands (ms, null when none was found) and its jump in dB,
// measured by the analyzer on the grid line music/grid-fit.ts fitted
// (halfBarDropLine), only for a grid in the half-bar case. Absent: none
// measured (outside the case, or not yet), and the bars stay held.
export const halfBarDropSchema = z.object({
  beatMs: z.number().int().nonnegative().nullable(),
  jumpDb: z.number().finite().nullable(),
});

// The kicks a whole-track grid may carry, measured by the analyzer on the
// grid line music/grid-fit.ts fitted (the main segment: its anchor in ms and
// period in µs, rounded as the fitted grid rounds them), one "1" (a kick) or
// "0" per beat of that line, for a grid whose bars are held only for their
// downbeat phase (music/fitted-grid-policy.ts, the kick case). Absent: none
// measured.
export const kickBeatsSchema = z.object({
  anchorMs: z.number().int(),
  periodUs: z.number().int().positive(),
  hits: z.string().regex(/^[01]+$/).max(100_000),
});

// The per-bar structure of a track (analyze_worker.py measure_structure):
// one value per bar, the levels in dB against the track's own loud bars, and
// `runs` ([startMs, barUs, count]: `count` equal bars from startMs) mapping the
// bars to seconds. The version is part of the stamp a stored one is read by
// (music/bar-structure.ts), so a new one makes every stored row due again.
export const BAR_STRUCTURE_VERSION = 1;
const barLevelsSchema = z.array(z.number().min(-200).max(200));
export const barStructureSchema = z.object({
  structure_version: z.literal(BAR_STRUCTURE_VERSION),
  runs: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().positive(), z.number().int().positive()])).min(1),
  kick: barLevelsSchema,
  kicks: z.array(z.number().int().min(0).max(4)),
  // Which beats have the hit, as bits. No rule reads it, so bars without it are
  // as good as any.
  beatKicks: z.array(z.number().int().min(0).max(15)).optional(),
  bass: barLevelsSchema,
  mid: barLevelsSchema,
  high: barLevelsSchema,
  level: barLevelsSchema,
  melody: barLevelsSchema,
}).refine(({ structure_version: _, runs, ...arrays }) => {
  const bars = runs.reduce((n, [, , count]) => n + count, 0);
  return Object.values(arrays).every(a => a === undefined || a.length === bars);
});
export type BarStructure = z.infer<typeof barStructureSchema>;

export const beatGridSourceSchema = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
  complete: z.literal(true),
});

export type BeatGridSource = z.infer<typeof beatGridSourceSchema>;

// Each model's current files: the files the analyzer may measure with today.
// Reading goes by the whole register (wholeGridModelReadable).
export const beatThisModelSha256: Readonly<Record<BeatThisModelName, readonly string[]>> = {
  small0: BEAT_THIS_MODEL_REGISTER.filter(e => e.model === 'small0' && e.state === 'current').map(e => e.sha256),
  final0: BEAT_THIS_MODEL_REGISTER.filter(e => e.model === 'final0' && e.state === 'current').map(e => e.sha256),
};

/**
 * The whole-track grid schema read against the given registers. Production
 * reads through `wholeTrackBeatGridSchema` (the shipped registers); tests pass
 * another register to stand for an upgrade without touching the shipped one.
 */
export function wholeTrackBeatGridSchemaFor(
  models: readonly BeatThisModelEntry[] = BEAT_THIS_MODEL_REGISTER,
  preprocessing: readonly BeatThisPreprocessingEntry[] = BEAT_THIS_PREPROCESSING_REGISTER,
) {
  return z.object({
    status: z.enum(['ready', 'sparse']),
    version: z.literal(1),
    backend: z.literal('beat-this-onnx'),
    model: beatThisModelSchema,
    modelSha256: z.string().regex(/^[a-f0-9]{64}$/),
    preprocessingVersion: z.number().int(),
    durationMs: z.number().int().positive(),
    beatsMs: z.array(z.number().int().nonnegative()),
    downbeatsMs: z.array(z.number().int().nonnegative()),
    source: beatGridSourceSchema,
    halfBarDrop: halfBarDropSchema.optional(),
    kickBeats: kickBeatsSchema.optional(),
  }).refine(grid => {
    const beats = new Set(grid.beatsMs);
    const ready = grid.beatsMs.length >= 4 && grid.downbeatsMs.length >= 2;
    return wholeGridModelReadable(grid.model, grid.modelSha256, models)
      && beatThisPreprocessingReadable(grid.preprocessingVersion, preprocessing)
      && ready === (grid.status === 'ready')
      && [grid.beatsMs, grid.downbeatsMs].every(times =>
        times.every((time, i) => time <= grid.durationMs && time > (times[i - 1] ?? -1)))
      && grid.downbeatsMs.every(time => beats.has(time));
  });
}

export const wholeTrackBeatGridSchema = wholeTrackBeatGridSchemaFor();

export type WholeTrackBeatGrid = z.infer<typeof wholeTrackBeatGridSchema>;

// Admin bodies for the Beat Grids panel (routes/library/maintenance.ts). An
// absent body reads as {}, as the hand checks these replace did; the messages
// are those checks' own, sent verbatim.
const BEAT_GRID_SETTING_ERROR = 'Invalid Beat grids setting.';
const BEAT_GRID_BACKFILL_ERROR = 'Invalid beat grid backfill limit or mode.';

/** PATCH /library/beat-grids: at least one setting. */
export const beatGridSettingsBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    paused: z.boolean({ error: BEAT_GRID_SETTING_ERROR }).optional(),
    pickTimeHybrid: z.boolean({ error: BEAT_GRID_SETTING_ERROR }).optional(),
    enabled: z.boolean({ error: BEAT_GRID_SETTING_ERROR }).optional(),
    pickTimeDevice: z.enum(['cpu', 'gpu'], { error: BEAT_GRID_SETTING_ERROR }).optional(),
  }, { error: BEAT_GRID_SETTING_ERROR }).refine(
    body => body.pickTimeHybrid !== undefined || body.paused !== undefined || body.enabled !== undefined || body.pickTimeDevice !== undefined,
    { error: BEAT_GRID_SETTING_ERROR },
  ),
);
export type BeatGridSettingsBody = z.infer<typeof beatGridSettingsBodySchema>;

/** POST /library/beat-grids/backfill: `limit` 0 means the whole library. */
export const beatGridBackfillBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    limit: z.number({ error: BEAT_GRID_BACKFILL_ERROR }).int({ error: BEAT_GRID_BACKFILL_ERROR })
      .min(0, { error: BEAT_GRID_BACKFILL_ERROR }).default(100),
    refresh: z.boolean({ error: BEAT_GRID_BACKFILL_ERROR }).default(false),
    trackIds: z.array(z.string().min(1, { error: BEAT_GRID_BACKFILL_ERROR }), { error: BEAT_GRID_BACKFILL_ERROR })
      .min(1, { error: BEAT_GRID_BACKFILL_ERROR }).max(5000, { error: BEAT_GRID_BACKFILL_ERROR }).optional(),
    refreshCues: z.boolean({ error: BEAT_GRID_BACKFILL_ERROR }).optional(),
    cuesOnly: z.boolean({ error: BEAT_GRID_BACKFILL_ERROR }).optional(),
    retaggedOnly: z.boolean({ error: BEAT_GRID_BACKFILL_ERROR }).optional(),
    // Only the half-bar drop of grids already stored (whole-beat-grid.ts
    // prepareHalfBarDrop): no grid is measured again. Takes `limit` or `trackIds`.
    halfBarDropsOnly: z.boolean({ error: BEAT_GRID_BACKFILL_ERROR }).optional(),
  }, { error: BEAT_GRID_BACKFILL_ERROR }),
);
export type BeatGridBackfillBody = z.infer<typeof beatGridBackfillBodySchema>;

/** PATCH /library/beat-grids/backfill. */
export const beatGridBackfillPauseBodySchema = z.preprocess(
  body => body ?? {},
  z.object({ paused: z.boolean({ error: 'paused must be a boolean' }) }, { error: 'paused must be a boolean' }),
);

// ─── from controller/src/schemas/blocklist.ts ────────────────────────────

// Shared never-play blocklist schema (#1300 FR 1): the rule-entry shape
// (attribute predicate + optional seasonal allow-window + optional show scope)
// and the id-entry create body. Run by music/blocklist-rules.ts's
// validateRulePatch, at the route boundary, and by the mirrored browser copy.
// Rule ids and `addedAt` are minted by the store, so they are absent from the
// schema entirely and z.object strips a submitted one.

export const RULE_FIELDS = [
  'genre',
  'tag',
  'mood',
  'artist',
  'album',
  'title',
  'playlist',
] as const;

export type RuleField = (typeof RULE_FIELDS)[number];

export const RULES_MAX = 50;
export const RULE_VALUES_MAX = 12;
export const RULE_TEXT_MAX = 64;

/** Id-entry granularity — a blocked track, its album, or its artist. */
export const BLOCK_TYPES = ['track', 'album', 'artist'] as const;

export interface SeasonWindow {
  from: { month: number; day: number };
  to: { month: number; day: number };
}

// The name fold used for DEDUPE only; the stored value keeps its casing.
// Must stay identical to `recency.nameKey` (restated, not imported — zod-only
// module); pinned by scripts/blocklist-name-fold.test.ts. Punctuation beyond
// the apostrophe is deliberately not folded (`trip-hop` != `trip hop`).
export const normText = (s: unknown) =>
  String(s ?? '').normalize('NFC').toLowerCase().replace(/[‘’ʼ´`]/g, "'").replace(/\s+/g, ' ').trim();

// Number(x) + range test rather than z.number().int(): a numeric STRING from
// <input type=number> has always been accepted.
function blocklistMonthDay(where: string) {
  return z.unknown().optional().transform((raw, ctx) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const month = Number(o.month);
    const day = Number(o.day);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      ctx.addIssue({ code: 'custom', message: `${where}.month must be 1-12` });
      return z.NEVER;
    }
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      ctx.addIssue({ code: 'custom', message: `${where}.day must be 1-31` });
      return z.NEVER;
    }
    return { month, day };
  });
}

// Seasonal ALLOW-window: inclusive month/day bounds, `from > to` wraps the year
// end (Dec 1 → Jan 6); while in season the rule does NOT block. Deliberately not
// range-checked across the pair — a wrapping window is the feature.
export const blockSeasonSchema = z.object({
  from: blocklistMonthDay('rule.season.from'),
  to: blocklistMonthDay('rule.season.to'),
});

// One rule's add/update payload. Every message names `rule.<field>` because the
// route surfaces it verbatim.
export const blockRuleSchema = z.object({
  label: z
    .unknown()
    .optional()
    .transform((raw, ctx) => {
      const v = String(raw ?? '').trim();
      if (!v) {
        ctx.addIssue({ code: 'custom', message: 'rule.label is required' });
        return z.NEVER;
      }
      if (v.length > RULE_TEXT_MAX) {
        ctx.addIssue({
          code: 'custom',
          message: `rule.label must be at most ${RULE_TEXT_MAX} chars`,
        });
        return z.NEVER;
      }
      return v;
    }),
  field: z.enum(RULE_FIELDS, {
    error: `rule.field must be one of: ${RULE_FIELDS.join(', ')}`,
  }),
  values: z
    .array(z.unknown(), { error: 'rule.values must be an array' })
    .transform((items, ctx) => {
      // Blanks dropped and duplicates collapsed, but a non-string or over-long
      // entry is refused: dropping it would block less than the card shows.
      const out: string[] = [];
      const seen = new Set<string>();
      for (const v of items) {
        if (typeof v !== 'string') {
          ctx.addIssue({ code: 'custom', message: 'rule.values entries must be strings' });
          return z.NEVER;
        }
        const t = v.trim();
        if (!t) continue;
        if (t.length > RULE_TEXT_MAX) {
          ctx.addIssue({
            code: 'custom',
            message: `rule.values entries must be at most ${RULE_TEXT_MAX} chars`,
          });
          return z.NEVER;
        }
        const key = normText(t);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(t);
      }
      if (!out.length) {
        ctx.addIssue({ code: 'custom', message: 'rule.values must have at least one entry' });
        return z.NEVER;
      }
      if (out.length > RULE_VALUES_MAX) {
        ctx.addIssue({
          code: 'custom',
          message: `rule.values must have at most ${RULE_VALUES_MAX} entries`,
        });
        return z.NEVER;
      }
      return out;
    }),
  // Absent or null = no season, i.e. the rule always blocks.
  season: z.preprocess((v) => (v == null ? undefined : v), blockSeasonSchema.nullable().default(null)),
  // Empty = station-wide. Stale ids are inert (resolved at evaluation time), so
  // a non-string entry is DROPPED rather than refused.
  showIds: z.preprocess(
    (v) => (v == null ? undefined : v),
    z
      .array(z.unknown(), { error: 'rule.showIds must be an array of strings' })
      .transform((items) => [
        ...new Set(
          items.filter((v): v is string => typeof v === 'string' && !!v.trim()),
        ),
      ])
      .default([]),
  ),
});

// `POST /library/blocklist` — the id-entry create body. Two accepted forms, so
// only `type` is required: `{type, trackId}` (server resolves the rest) or a
// pre-resolved `{type, id, …}`. The route decides which arrived.
export const blockEntrySchema = z.object({
  type: z.enum(BLOCK_TYPES, { error: "type must be 'track', 'album' or 'artist'" }),
  trackId: z.preprocess(
    (v) => (v == null || v === '' ? undefined : v),
    z.string({ error: 'trackId must be a string' }).optional(),
  ),
  id: z.preprocess(
    (v) => (v == null || v === '' ? undefined : v),
    z.string({ error: 'id must be a string' }).optional(),
  ),
  // Display snapshots captured at block time. Null is meaningful ("unknown"),
  // so it is preserved rather than folded to undefined.
  name: z.string().nullable().optional(),
  artist: z.string().nullable().optional(),
  album: z.string().nullable().optional(),
});

// ─── from controller/src/schemas/bpm-review.ts ───────────────────────────

// Request bodies of the Library's Suspect BPM routes (routes/library/maintenance.ts).
// Each error names the request as a whole, the strings the tab has always shown.

const BPM_SCOPE_ERROR = 'Invalid BPM scan scope.';
const BPM_SCAN_ERROR = 'Invalid BPM scan scope or mode.';
const BPM_DECISION_ERROR = 'Invalid BPM decision.';

// int() also bounds it to a safe integer.
const bpmScanLimit = (error: string) => z.number({ error }).int({ error }).min(0, { error });
// Track ids to scan; absent or null means the whole library up to `limit`.
const bpmScanIds = (error: string) => z.array(z.string({ error }).min(1, { error }), { error })
  .min(1, { error }).max(10000, { error }).nullish();

/** POST /library/suspect-bpm/availability. */
export const bpmAvailabilityBodySchema = z.preprocess(
  body => body ?? {},
  z.object({ limit: bpmScanLimit(BPM_SCOPE_ERROR), ids: bpmScanIds(BPM_SCOPE_ERROR) }, { error: BPM_SCOPE_ERROR }),
);
export type BpmAvailabilityBody = z.infer<typeof bpmAvailabilityBodySchema>;

/** POST /library/suspect-bpm/scan: a preview measures, an apply saves eligible previews. */
export const bpmScanBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    mode: z.enum(['upgrade', 'remeasure', 'preview', 'apply'], { error: BPM_SCAN_ERROR }),
    guardedIncreases: z.boolean().optional(),
    approvalToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    limit: bpmScanLimit(BPM_SCAN_ERROR),
    ids: bpmScanIds(BPM_SCAN_ERROR),
  }, { error: BPM_SCAN_ERROR }),
);
export type BpmScanBody = z.infer<typeof bpmScanBodySchema>;

const bpmPositive = z.number({ error: BPM_DECISION_ERROR }).positive({ error: BPM_DECISION_ERROR });
const bpmTrackId = z.string({ error: BPM_DECISION_ERROR }).min(1, { error: BPM_DECISION_ERROR });
// The preview token the tab was shown; null for a row without a preview.
const bpmPreviewToken = z.string({ error: BPM_DECISION_ERROR }).nullish();

/** Track also accepts an explicit BPM for an individual review. */
export const bpmTempoChoiceSchema = z.enum(['stored', 'proposed', 'half', 'double'], { error: BPM_DECISION_ERROR });
export const bpmTempoChoicesSchema = z.object({
  track: z.union([bpmTempoChoiceSchema, z.number().min(30).max(300)], { error: BPM_DECISION_ERROR }), head: bpmTempoChoiceSchema, tail: bpmTempoChoiceSchema,
}, { error: BPM_DECISION_ERROR });
export type BpmTempoChoices = z.infer<typeof bpmTempoChoicesSchema>;

/** POST /library/suspect-bpm/decision. `bpm` is the stored BPM the tab saw. */
export const bpmDecisionBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    id: bpmTrackId,
    accept: z.boolean({ error: BPM_DECISION_ERROR }),
    bpm: bpmPositive,
    proposed: bpmPositive,
    token: bpmPreviewToken,
    choices: bpmTempoChoicesSchema.optional(),
  }, { error: BPM_DECISION_ERROR }),
);
export type BpmDecisionBody = z.infer<typeof bpmDecisionBodySchema>;

/** POST /library/suspect-bpm/undo. `releaseOnly` clears a stale decision without rewriting tempos. */
export const bpmUndoBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    id: bpmTrackId,
    bpm: bpmPositive,
    token: bpmPreviewToken,
    releaseOnly: z.boolean({ error: BPM_DECISION_ERROR }).optional(),
  }, { error: BPM_DECISION_ERROR }),
);
export type BpmUndoBody = z.infer<typeof bpmUndoBodySchema>;

/** POST /library/suspect-bpm/hybrid: save one Hybrid suggestion as listed, or undo a saved one. */
export const bpmHybridBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    id: bpmTrackId,
    action: z.enum(['accept', 'undo'], { error: BPM_DECISION_ERROR }),
    basic: bpmPositive,
    proposed: bpmPositive,
  }, { error: BPM_DECISION_ERROR }),
);
export type BpmHybridBody = z.infer<typeof bpmHybridBodySchema>;

export const bpmUndoScanSchema = z.object({ batch: z.string().uuid() });
export type BpmUndoScan = z.infer<typeof bpmUndoScanSchema>;

// ─── from controller/src/schemas/dash-layout.ts ──────────────────────────

// The admin Dash's layout: which widgets are on the page, in what order, and
// how wide. One per station, so every device the operator signs in on shows the
// same page. The phone, one column wide, may keep an order of its own.
//
// The station stores the ids without judging them. Which widgets exist is the
// console's business (web: admin/dash/widgets/registry.tsx), and one it doesn't
// know, from a newer release or a widget since removed, is skipped when the page
// is drawn and kept in the file.
//
// Zod only: this file is mirrored into the admin bundle.

/** Shares of a row: three small fill one, so do a large and a medium. */
export const DASH_WIDGET_SIZES = ['small', 'medium', 'large', 'full'] as const;
export type DashWidgetSize = (typeof DASH_WIDGET_SIZES)[number];

export const DASH_LAYOUT_MAX_WIDGETS = 100;

const dashWidgetIdSchema = z.string().regex(/^[a-z0-9][a-z0-9:._-]{0,63}$/, 'is not a widget id');

export const dashPlacementSchema = z.object({
  id: dashWidgetIdSchema,
  size: z.enum(DASH_WIDGET_SIZES),
});
export type DashPlacement = z.infer<typeof dashPlacementSchema>;

const allDifferent = (ids: string[]) => new Set(ids).size === ids.length;

export const dashLayoutSchema = z.object({
  widgets: z.array(dashPlacementSchema).max(DASH_LAYOUT_MAX_WIDGETS)
    .refine(rows => allDifferent(rows.map(r => r.id)), 'names a widget twice'),
  /** The phone's order. Null follows `widgets`. */
  phone: z.array(dashWidgetIdSchema).max(DASH_LAYOUT_MAX_WIDGETS)
    .refine(allDifferent, 'names a widget twice')
    .nullable(),
});
export type DashLayout = z.infer<typeof dashLayoutSchema>;

/** PUT /dash/layout. Null is a station that never changed its Dash, which keeps
 *  following the console's default. `base` is the layout the edit started from:
 *  a save is refused when the station's has changed since. Without it the save
 *  lands whatever is stored. */
export const dashLayoutBodySchema = z.object({
  layout: dashLayoutSchema.nullable(),
  base: dashLayoutSchema.nullable().optional(),
});
export type DashLayoutBody = z.infer<typeof dashLayoutBodySchema>;

// ─── from controller/src/schemas/db-maintenance.ts ───────────────────────

// Settings → Backup → "Database maintenance": the library database's
// report, the "vacuum on next restart" flag, the last boot run and the
// rollback copies. The report and the run come from the same code as
// `npm run db-maintenance` (music/db-maintenance-cli.ts); the files, the
// background refresh and the boot hook live in music/db-maintenance-state.ts,
// the routes in routes/library/db-maintenance.ts.

// How many tables and indexes the stored report keeps, biggest first.
export const DB_MAINTENANCE_TOP_BTREES = 8;

const bytes = z.number().min(0);

export const dbMaintenanceBtreeSchema = z.object({
  name: z.string(),
  kind: z.enum(['table', 'index']),
  table: z.string(),
  withoutRowid: z.boolean(),
  diskBytes: bytes,
  payloadBytes: bytes,
  unusedBytes: bytes,
  // payload / disk, 0–100, rounded; null for an empty b-tree.
  fillPct: z.number().min(0).max(100).nullable(),
  overflowPages: z.number().int().min(0),
});

export const dbMaintenanceFlaggedSchema = z.object({
  table: z.string(),
  diskBytes: bytes,
  avgRowPayload: bytes,
  reason: z.string(),
  estimatedSavingBytes: bytes,
});

export const dbMaintenanceReportSchema = z.object({
  // The database file's name in the state dir (never a host path).
  db: z.string(),
  takenAt: z.string(),
  durationMs: z.number().int().min(0),
  fileBytes: bytes,
  pageSize: z.number().int().min(0),
  pageCount: z.number().int().min(0),
  freelistBytes: bytes,
  journalMode: z.string(),
  unusedBytes: bytes,
  vacuumEstimateBytes: bytes,
  btreeCount: z.number().int().min(0),
  top: z.array(dbMaintenanceBtreeSchema),
  flagged: z.array(dbMaintenanceFlaggedSchema),
  // WITHOUT ROWID tables with small rows: fine, listed so the card can say so.
  withoutRowidFine: z.array(z.string()),
});
export type DbMaintenanceReport = z.infer<typeof dbMaintenanceReportSchema>;

// The flag file the boot hook runs (state dir db-maintenance-pending.json).
export const dbMaintenancePendingSchema = z.object({
  requestedAt: z.string(),
  db: z.string(),
  // `rebuild --auto` before the VACUUM: set when the report flagged a table,
  // or when no report had been taken (--auto then finds out by itself).
  rebuild: z.boolean(),
  vacuum: z.literal(true),
  backup: z.boolean(),
});
export type DbMaintenancePending = z.infer<typeof dbMaintenancePendingSchema>;

// What the last boot run did (state dir db-maintenance-last-run.json). Written
// once when the run starts (`endedAt` null, `ok` null) and again at its end,
// so a run the process never finished reads as interrupted.
export const dbMaintenanceRunResultSchema = z.object({
  db: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  ok: z.boolean().nullable(),
  // Refused before anything was written (disk space, the file in use…).
  refused: z.boolean(),
  error: z.string().nullable(),
  rebuild: z.boolean(),
  rebuiltTables: z.array(z.string()),
  beforeBytes: bytes.nullable(),
  afterBytes: bytes.nullable(),
  // The rollback copy's file name in the state dir.
  rollbackCopy: z.string().nullable(),
  integrity: z.string().nullable(),
  log: z.array(z.string()),
});
export type DbMaintenanceRunResult = z.infer<typeof dbMaintenanceRunResultSchema>;

export const dbMaintenanceRollbackCopySchema = z.object({
  name: z.string(),
  bytes,
  modifiedAt: z.string(),
});
export type DbMaintenanceRollbackCopy = z.infer<typeof dbMaintenanceRollbackCopySchema>;

// GET /library/db-maintenance: stored figures only, never a scan.
export const dbMaintenanceStateSchema = z.object({
  db: z.string(),
  report: dbMaintenanceReportSchema.nullable(),
  refreshing: z.boolean(),
  refreshError: z.string().nullable(),
  pending: dbMaintenancePendingSchema.nullable(),
  lastRun: dbMaintenanceRunResultSchema.nullable(),
  rollbackCopies: z.array(dbMaintenanceRollbackCopySchema),
  // Free bytes on the state dir's disk now (statfs, no scan); null unknown.
  diskFreeBytes: bytes.nullable(),
  // The database (+ WAL) on disk now (stat, no scan), and what a boot run with
  // its rollback copy needs free on the state dir's disk (the policy's
  // vacuumBytesNeeded: the copy, the VACUUM's journal, and its scratch copy
  // when SQLite's temp dir shares that disk); null when there is no database.
  dbBytes: bytes.nullable(),
  runNeedsBytes: bytes.nullable(),
});
export type DbMaintenanceState = z.infer<typeof dbMaintenanceStateSchema>;

export const dbMaintenanceVacuumBodySchema = z.object({
  restartNow: z.boolean(),
}).strict();
export type DbMaintenanceVacuumBody = z.infer<typeof dbMaintenanceVacuumBodySchema>;

// ─── from controller/src/schemas/dj.ts ───────────────────────────────────

// Shared shapes for the studio's own queue actions (#1622 FR 4) — the block
// queue, `POST /dj/queue-block` — and the targeted skip, `POST /dj/skip`.
//
// HARD RULE: this file may import ONLY from 'zod'. It is copied verbatim into
// the web bundle by `npm run gen:schemas`, so a project import or a node
// builtin here breaks the mirror. Everything impure — resolving an album id
// from a track, reading the blocklist, ordering the songs, reading what is on
// air — lives in broadcast/block-queue.ts, broadcast/skip-policy.ts and
// routes/dj/.

/** What a block is a block OF. `playlist` (S2) is a Navidrome playlist by
 *  id, queued in its own order or shuffled, up to the same cap. */
export const QUEUE_BLOCK_KINDS = ['album', 'artist', 'playlist'] as const;
export type QueueBlockKind = (typeof QUEUE_BLOCK_KINDS)[number];

/**
 * How many tracks one press may queue.
 *
 * A double album is ~25 tracks, so 30 covers the case the feature exists for
 * with room over. A longer record is TRUNCATED and the truncation is reported,
 * never refused and never silently dropped: refusing "queue this album" over
 * its length is the wrong answer to an explicit operator action, and dropping
 * six tracks without saying so is worse than either.
 */
export const QUEUE_BLOCK_MAX_TRACKS = 30;

/** Tracks an artist block takes when the caller names no `limit`. */
export const QUEUE_BLOCK_ARTIST_LIMIT_DEFAULT = 10;

/**
 * Ordering.
 *
 * `'natural'` is the source's own order — for an album that is disc-then-track
 * (imposed by `orderAlbumTracks`, because a music server's return order is
 * conventional rather than contractual), for an artist it is whatever ranking
 * the lookup returned.
 */
export const QUEUE_BLOCK_ORDERS = ['natural', 'shuffle'] as const;
export type QueueBlockOrder = (typeof QUEUE_BLOCK_ORDERS)[number];

const idField = z.string().trim().min(1).max(200);

/**
 * Body for `POST /dj/queue-block`.
 *
 * Two accepted ways to say which block, mirroring `POST /library/blocklist`'s
 * precedent: a `trackId` from any admin track row (the server resolves the
 * album/artist from it, because the row UI never sees those ids), or a
 * pre-resolved `id`. An artist may also be named outright, since
 * `subsonic.getTopSongs` is keyed by NAME.
 *
 * Two fields are REFUSED rather than ignored where they cannot mean anything,
 * which is the same both-halves-of-one-rule posture `schemas/schedule.ts` takes
 * with `until`/`minutes`: silently discarding a field the caller sent is how
 * two fields come to disagree about what was asked for, with nothing telling
 * the caller its value went nowhere.
 *
 *   * `order: 'shuffle'` on an album. An album IS its running order — that is
 *     the whole of what distinguishes this from queueing twelve tracks — so a
 *     shuffled album is not a smaller version of the request, it is a different
 *     one.
 *   * `limit` on an album. A record is a whole; a count would cut it at an
 *     arbitrary track. The length bound is QUEUE_BLOCK_MAX_TRACKS, which
 *     truncates and says so.
 *
 * Messages name their own field, so the route validates with
 * `{ messages: 'verbatim' }` — see middleware/validate.ts for why that
 * exception exists.
 */
export const queueBlockSchema = z
  .object({
    kind: z.enum(QUEUE_BLOCK_KINDS, { message: "kind must be 'album', 'artist' or 'playlist'" }),
    /** Any admin track row's id — the server resolves the album/artist off it. */
    trackId: idField.optional(),
    /** A pre-resolved album or artist id. */
    id: idField.optional(),
    /** An artist by name (getTopSongs is name-keyed). Artist blocks only. */
    artist: idField.optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(QUEUE_BLOCK_MAX_TRACKS, { message: `limit must be between 1 and ${QUEUE_BLOCK_MAX_TRACKS}` })
      .optional(),
    order: z.enum(QUEUE_BLOCK_ORDERS, { message: "order must be 'natural' or 'shuffle'" }).default('natural'),
  })
  .refine((b) => !!(b.trackId || b.id || b.artist), {
    message: 'trackId, id or artist is required',
  })
  .refine((b) => !(b.kind === 'album' && b.artist), {
    message: 'artist names an artist block — an album block takes trackId or id',
  })
  .refine((b) => !(b.kind === 'album' && b.order === 'shuffle'), {
    message: "order 'shuffle' is not valid for an album — a record plays in its own order",
  })
  .refine((b) => !(b.kind === 'album' && b.limit != null), {
    message: 'limit is not valid for an album — a record is queued whole',
  })
  .refine((b) => !(b.kind === 'playlist' && !b.id), {
    message: 'a playlist block takes id, the playlist\'s id',
  })
  .refine((b) => !(b.kind === 'playlist' && (b.trackId || b.artist)), {
    message: 'trackId and artist are not valid for a playlist — a playlist block takes id',
  });

export type QueueBlockBody = z.infer<typeof queueBlockSchema>;

/**
 * Why a skip skipped nothing (#2017), the `reason` of its 409.
 *
 *   * `track-changed` — now-playing no longer names the track the caller
 *     meant: it ended, during the commit wait or before the request arrived.
 *   * `jingle-on-air` — a jingle is on air, or waiting in the crossfade
 *     buffer behind the outgoing track's tail. Now-playing names the song
 *     before it, or (from that song's closing seam) the song after it, and a
 *     skip would cut the jingle or the tail, not the song. The window that
 *     decides it also covers the first seconds of the song after the jingle,
 *     so that song is about to play, or has just started: try again once it
 *     is playing.
 *   * `bed-on-air` / `break-on-air` — now-playing still names it, but the
 *     mixer has since placed a bed or a pause-and-talk break after it.
 *     Neither rewrites now-playing, so the name is stale and a skip would cut
 *     the item, not the song.
 *
 * And why any skip, targeted or not, skipped nothing:
 *
 *   * `programme-paused` — the programme is frozen, idle-paused with nobody
 *     listening or off air. The mixer would skip the silence it is serving, and
 *     the track would still be there when the programme resumes.
 */
export const SKIP_REFUSAL_REASONS = ['track-changed', 'jingle-on-air', 'bed-on-air', 'break-on-air', 'programme-paused'] as const;
export type SkipRefusalReason = (typeof SKIP_REFUSAL_REASONS)[number];

/**
 * The scripted segments `POST /dj/segment` fires on demand, defined once.
 * Each one needs a runner (routes/dj/on-air.ts `SEGMENTS`), a public booth label
 * (broadcast/operator-lines.ts) and a place in MCP's `subwave_dj_segment`
 * enum, and all three are typed from this list, so a type added here without
 * one of them does not compile (#2485).
 */
export const DJ_SEGMENT_TYPES = [
  'station-id',
  'hourly',
  'link',
  'banter',
  'programme-intro',
  'programme-feature',
  'programme-outro',
] as const;
export type DjSegmentType = (typeof DJ_SEGMENT_TYPES)[number];

export function isDjSegmentType(value: unknown): value is DjSegmentType {
  return typeof value === 'string' && (DJ_SEGMENT_TYPES as readonly string[]).includes(value);
}

/**
 * Why a press placed before a queued track was refused: `before` on
 * `POST /dj/drop`, `/dj/say`, `/dj/segment` and `/dj/skill`, and the take-back
 * `DELETE /dj/drop/:id` (broadcast/placed-line.ts). Sent as `reason`:
 *   * `not-queued` (409) — no queued row has that qid (or, on a take-back, the
 *     press is no longer in the queue);
 *   * `airing` (409) — the change into that track has started;
 *   * `break-armed` (409) — a pause-and-talk break is in the mixer behind the
 *     row, so the bed ahead of it can't be resized;
 *   * `mixer-busy` (503) — the mixer did not answer in time; try again;
 *   * `not-placeable` (400) — a segment about the moment it is written in (a
 *     time check, a link, banter, a programme intro or outro).
 */
export const PLACE_REFUSAL_REASONS = ['not-queued', 'airing', 'break-armed', 'mixer-busy', 'not-placeable'] as const;
export type PlaceRefusalReason = (typeof PLACE_REFUSAL_REASONS)[number];

/**
 * Body for `POST /dj/skip`.
 *
 * `expectId` is the on-air track's `subsonic_id` as the caller saw it on
 * `/now-playing`. With it, the skip lands only if that track is still what is
 * on air; without it (absent or null) the skip is the bare one it always was.
 * The route took no body before this, so anything that is not a JSON object
 * — no body, a text body, an array — still reads as no target, and other keys
 * are dropped rather than refused. The shape is exported on its own for the
 * MCP tool's input, which takes a raw shape rather than a schema.
 */
export const skipBodyShape = { expectId: idField.nullish() };

export const skipBodySchema = z.preprocess(
  (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {}),
  z.object(skipBodyShape),
);

export type SkipBody = z.infer<typeof skipBodySchema>;

/**
 * Fade out now (S7), `POST /dj/fade`: the skip's body, so `expectId` makes it
 * a targeted fade refused once that track has gone. No length: the station
 * decides it (broadcast/fade-policy.ts) and the answer reports it.
 */
export const fadeBodySchema = skipBodySchema;
export type FadeBody = SkipBody;

/**
 * Why a fade faded nothing (the `reason` of its 409/503): the skip's own, and
 *   * `ending`: the track ends on its own sooner than a fade would (it is
 *     inside the fade plus its own crossfade);
 *   * `already-fading`: a fade is running;
 *   * `nothing-on-air`: the station has no track on air it knows of;
 *   * `blend-queued`: a rendered stem-blend clip waits behind the track, and
 *     it carries the track's own tail, so a fade would end in it at full level;
 *   * `mixer-too-old`: the mixer has no `fade_out` (an older broadcast image).
 */
export const FADE_REFUSAL_REASONS = [...SKIP_REFUSAL_REASONS, 'ending', 'already-fading', 'nothing-on-air', 'blend-queued', 'mixer-too-old'] as const;
export type FadeRefusalReason = (typeof FADE_REFUSAL_REASONS)[number];

/**
 * Why `POST /dj/speech/stop` stopped nothing (the `reason` of its 409/503):
 *   * `no-speech`: nothing is being said;
 *   * `programme-paused`: nobody is listening, or the station is off air;
 *   * `mixer-too-old`: the mixer has no `speech_stop` (an older broadcast image).
 */
export const STOP_SPEECH_REFUSAL_REASONS = ['no-speech', 'programme-paused', 'mixer-too-old'] as const;
export type StopSpeechRefusalReason = (typeof STOP_SPEECH_REFUSAL_REASONS)[number];

// ─── from controller/src/schemas/file-format.ts ──────────────────────────

// The playing file's own format on the Dash (GET /now-playing/file).
//
// Constants only. The controller backs a failed Navidrome lookup off for this
// long, and the Dash waits the same minute before it asks again, so the one
// number lives here and reaches the web through the schema mirror rather than
// as a copy that can drift.

/** A failed lookup is not retried before this: a Dash polling a down
 *  Navidrome must cost one call a minute, not twenty. */
export const FILE_FORMAT_RETRY_MS = 60_000;

// ─── from controller/src/schemas/hosted.ts ───────────────────────────────

// Hosted mode (SUBWAVE_HOSTED): the rules a SUB/WAVE Cloud station shares
// between the controller and the web admin. The controller reads the env
// through util/env.ts with these parsers and enforces the rules on every save
// (setup/hosted.ts); the web's server pages read the same env through the
// generated mirror (web/lib/hosted.ts) to decide what to show. One parser per
// variable, so the two sides can never read one value two ways.
//
// Each parser takes the raw, non-empty env string; an unset or empty variable
// never reaches it (util/env.ts and web/lib/hosted.ts treat that as "unset").


const HOSTED_FLAG_ON = ['1', 'true', 'yes', 'on'] as const;
const HOSTED_FLAG_OFF = ['0', 'false', 'no', 'off'] as const;

/** SUBWAVE_HOSTED: on or off. Any other word is malformed, never "on". */
export const hostedFlagSchema = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.enum([...HOSTED_FLAG_ON, ...HOSTED_FLAG_OFF], { error: 'is not one of 1/true/yes/on or 0/false/no/off' }))
  .transform((v) => (HOSTED_FLAG_ON as readonly string[]).includes(v));

/**
 * The lowest stream ceiling a station can have. MP3 is always served and its
 * lowest bitrate is 64 (SETTINGS_MP3_BITRATES, pinned by hosted-mode.test.ts),
 * so a ceiling under it could not be honoured: the MP3 mount would air above it.
 */
export const HOSTED_MIN_BITRATE = 64;
const HOSTED_MAX_BITRATE_LIMIT = 10_000;

/**
 * SUBWAVE_MAX_BITRATE: this station's stream ceiling, whole kbps. An
 * unpublished hosting ceiling the box agent sets to guard the box's shared
 * port, not a plan limit (plans sell listening hours).
 *
 * The box's listener ceiling (SUBWAVE_LISTENER_CAP) has no parser here on
 * purpose: Icecast enforces it through the ICECAST_MAX_CLIENTS the box agent
 * sets, and nothing in the controller or the admin reads or shows it.
 */
export const hostedMaxBitrateSchema = z
  .string()
  .transform((v) => v.trim())
  .pipe(z.string().regex(/^\d+$/, 'is not a whole number of kbps'))
  .transform(Number)
  .pipe(z
    .number()
    .int()
    .min(HOSTED_MIN_BITRATE, `must be at least ${HOSTED_MIN_BITRATE} kbps, MP3's lowest bitrate`)
    .max(HOSTED_MAX_BITRATE_LIMIT, `must be at most ${HOSTED_MAX_BITRATE_LIMIT} kbps`));

/**
 * SUBWAVE_MUSIC_UPLOAD_URL / SUBWAVE_MUSIC_LIBRARY_URL: https only, so a stray
 * value can't become a javascript: link on the music source page.
 */
export const hostedHttpsUrlSchema = z
  .string()
  .transform((v) => v.trim())
  .pipe(z.string().regex(/^https:\/\/[^\s"'<>]+$/, 'is not an https URL'));

/**
 * The engines a persona or jingle voice slot may pin on a hosted station: the
 * station default (`inherit`) and the two local engines the box runs, plus the
 * brain's cloud voice when the station itself speaks through it (premium).
 * Heavy engines aren't on hosted boxes, and a cloud pin on a base station would
 * need a key of the owner's own, which hosted mode doesn't store.
 */
export function hostedPersonaEngines(defaultEngine: unknown): string[] {
  return ['inherit', 'kokoro', 'piper', ...(defaultEngine === 'cloud' ? ['cloud'] : [])];
}

// ─── from controller/src/schemas/imaging.ts ──────────────────────────────

// Shared imaging schemas — sfx, beds, jingles and clone voices, one contract in
// four hats (name, description, prompt or jingle text, duration). Run at the
// route boundary and by the mirrored browser copy. Only the duration BANDS
// differ per kind; broadcast/sfx.ts, broadcast/beds.ts and audio/bed-gen.ts
// re-export them rather than declaring their own.

export const IMAGING_NAME_MAX = 60;
export const IMAGING_DESCRIPTION_MAX = 200;
export const IMAGING_PROMPT_MAX = 500;
export const JINGLE_TEXT_MAX = 500;

// Sfx sit under a spoken line, so they cap below the generator's 22s ceiling;
// 0.5 is the ElevenLabs sound-gen minimum. sfx.ts re-exports the max as
// MAX_DURATION_SEC.
export const SFX_MIN_SEC = 0.5;
export const SFX_MAX_SEC = 10;
// A bed must outlast the script read over it; the ElevenLabs Music API caps at
// 2 minutes. beds.ts re-exports the min as MIN_DURATION_SEC, bed-gen.ts the max
// as BED_GEN_MAX_SEC.
export const BED_MIN_SEC = 30;
export const BED_GEN_MAX_SEC = 120;

// Explicit null reads as absent. (Named per-module: the mirror is one flat file.)
const imagingNullToUndefined = (v: unknown) => (v == null ? undefined : v);

const imagingName = z.preprocess(
  imagingNullToUndefined,
  z
    .string({ error: 'name is required' })
    .trim()
    .min(1, 'name is required')
    .max(IMAGING_NAME_MAX, `name must be 1-${IMAGING_NAME_MAX} chars`),
);

// No `.catch()`: it cannot tell a wrong type from a too-long value, so it would
// silently blank an over-long description. Refusing is the point.
const imagingDescription = z.preprocess(
  imagingNullToUndefined,
  z
    .string({ error: 'must be text' })
    .trim()
    .max(IMAGING_DESCRIPTION_MAX, `must be 0-${IMAGING_DESCRIPTION_MAX} chars`)
    .default(''),
);

// A duration knob: absent / '' means "let the generator decide"; a numeric
// string is what an <input type="number"> posts. The band is per kind.
function imagingDuration(band: { min: number; max: number }) {
  return z.preprocess(
    imagingNullToUndefined,
    z
      .union([z.literal(''), z.number(), z.string()])
      .optional()
      .transform((v) => (v === undefined || v === '' ? undefined : Number(v)))
      .refine((d) => d === undefined || (Number.isFinite(d) && d > 0), 'must be a positive number')
      .refine(
        (d) => d === undefined || d >= band.min,
        `must be at least ${band.min}s`,
      )
      .refine(
        (d) => d === undefined || d <= band.max,
        `is capped at ${band.max}s`,
      ),
  );
}

// POST /sfx — generate a stinger from a prompt.
export const sfxCreateSchema = z.object({
  name: imagingName,
  description: imagingDescription,
  prompt: z
    .string({ error: 'prompt is required' })
    .trim()
    .min(1, 'prompt is required')
    .max(IMAGING_PROMPT_MAX, `prompt too long (max ${IMAGING_PROMPT_MAX})`),
  durationSec: imagingDuration({ min: SFX_MIN_SEC, max: SFX_MAX_SEC }),
});

// POST /beds — generate an instrumental bed from a prompt.
export const bedCreateSchema = z.object({
  name: imagingName,
  description: imagingDescription,
  prompt: z
    .string({ error: 'prompt is required' })
    .trim()
    .min(1, 'prompt is required')
    .max(IMAGING_PROMPT_MAX, `prompt too long (max ${IMAGING_PROMPT_MAX})`),
  durationSec: imagingDuration({ min: BED_MIN_SEC, max: BED_GEN_MAX_SEC }),
});

// POST /jingles — render a TTS stinger from text.
export const jingleCreateSchema = z.object({
  text: z
    .string({ error: 'text is required' })
    .trim()
    .min(1, 'text is required')
    .max(JINGLE_TEXT_MAX, `text too long (max ${JINGLE_TEXT_MAX})`),
});

// The multipart import bodies. Must sit AFTER audioUpload in the route chain:
// multer parses the multipart body into req.body, and validateBody replaces
// req.body only — req.file rides through untouched.
export const imagingImportSchema = z.object({
  name: imagingName,
  description: imagingDescription,
});

// A jingle import's label is optional — an absent label falls back to the
// filename server-side.
export const jingleImportSchema = z.object({
  label: z.preprocess(
    imagingNullToUndefined,
    z
      .string({ error: 'must be text' })
      .trim()
      .max(IMAGING_DESCRIPTION_MAX, `must be 0-${IMAGING_DESCRIPTION_MAX} chars`)
      .optional()
      .transform((v) => v || undefined),
  ),
});

// A clone-voice import has no description: the folder keeps no JSON sidecar (it
// stays operator-writable by hand), so there is nowhere for one to live.
export const voiceImportSchema = z.object({
  name: imagingName,
});

// ─── from controller/src/schemas/library.ts ──────────────────────────────

// Shared library-maintenance schemas — POST /library/manual-tag,
// /library/original-year and /library/scenes/merge, plus the referenced-by
// warning a merge response carries (#1593).
//
// A FACTORY because moods are operator-editable: `moodNames: null` means "this
// caller cannot check that rule", so the browser can pre-flight the shape while
// the route enforces membership.

/** At most three moods per track — the tagger's own ceiling. */
export const MANUAL_TAG_MOODS_MAX = 3;

export const MANUAL_TAG_ENERGIES = ['low', 'medium', 'high'] as const;

export interface ManualTagContext {
  /** The live mood vocabulary, or null when the caller cannot know it. */
  moodNames: string[] | null;
}

export function manualTagSchema(ctx: ManualTagContext) {
  return z.object({
    // A blank string is refused too, with the same message.
    id: z.unknown().optional().transform((raw, c) => {
      if (typeof raw !== 'string' || !raw) {
        c.addIssue({ code: 'custom', message: 'id is required' });
        return z.NEVER;
      }
      return raw;
    }),
    // An EMPTY array clears the track's tags, so this is required-but-may-be-
    // empty, never defaulted: a missing key and an explicit [] differ.
    moods: z
      .array(z.unknown(), { error: 'moods must be an array of strings' })
      .transform((items, c) => {
        if (items.some((m) => typeof m !== 'string')) {
          c.addIssue({ code: 'custom', message: 'moods must be an array of strings' });
          return z.NEVER;
        }
        const values = items as string[];
        if (values.length > MANUAL_TAG_MOODS_MAX) {
          c.addIssue({
            code: 'custom',
            message: `at most ${MANUAL_TAG_MOODS_MAX} moods per track`,
          });
          return z.NEVER;
        }
        if (ctx.moodNames) {
          const unknown = values.filter((m) => !ctx.moodNames!.includes(m));
          if (unknown.length) {
            c.addIssue({ code: 'custom', message: `unknown mood(s): ${unknown.join(', ')}` });
            return z.NEVER;
          }
        }
        return values;
      }),
    // null is the explicit "no energy"; an omission lands on null too.
    energy: z.preprocess(
      (v) => (v === undefined ? null : v),
      z
        .enum(MANUAL_TAG_ENERGIES, {
          error: "energy must be 'low', 'medium', 'high' or null",
        })
        .nullable(),
    ),
    // `=== true`, so anything else reads as off.
    applyToAlbum: z.unknown().optional().transform((v) => v === true),
  });
}

// POST /library/original-year — the operator's manual era override (#1418), the
// escape hatch for reissue anthologies the automatic pipeline gets wrong.

/** Floor for a plausible recording year. Mirrors musicbrainz.ts MIN_YEAR. */
export const ORIGINAL_YEAR_MIN = 1900;

/** The latest plausible recording year: next year (a pre-release), in UTC.
 *  Read per call, not at module load, so it moves with the calendar. One window
 *  for every year an operator types: the per-track override below, the Era
 *  tab's one-year decision (eraOverrideSchema) and its web inputs. */
export function originalYearMax(now: Date = new Date()): number {
  return now.getUTCFullYear() + 1;
}

/** A whole year inside [ORIGINAL_YEAR_MIN, originalYearMax()]. */
export function isValidOriginalYear(n: unknown, now: Date = new Date()): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= ORIGINAL_YEAR_MIN && n <= originalYearMax(now);
}

export function originalYearSchema() {
  // Per request, not at module load: a schema frozen at boot starts refusing
  // next January.
  const max = originalYearMax();
  return z.object({
    // Same wording and blank-string refusal as manualTagSchema: one editor
    // posts to both routes.
    id: z.unknown().optional().transform((raw, c) => {
      if (typeof raw !== 'string' || !raw) {
        c.addIssue({ code: 'custom', message: 'id is required' });
        return z.NEVER;
      }
      return raw;
    }),
    // null CLEARS the override; a missing key is a malformed request, not
    // "clear it". Numeric strings accepted (<input>), but a non-integer or
    // out-of-window year is refused rather than rounded.
    originalYear: z.unknown().transform((raw, c) => {
      if (raw === null) return null;
      const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
      if (typeof n !== 'number' || !Number.isInteger(n)) {
        c.addIssue({ code: 'custom', message: 'originalYear must be a whole year or null' });
        return z.NEVER;
      }
      if (n < ORIGINAL_YEAR_MIN || n > max) {
        c.addIssue({
          code: 'custom',
          message: `originalYear must be between ${ORIGINAL_YEAR_MIN} and ${max}, or null`,
        });
        return z.NEVER;
      }
      return n;
    }),
    // `=== true`, matching manualTagSchema.
    applyToAlbum: z.unknown().optional().transform((v) => v === true),
  });
}

// POST /library/scenes/merge — scene-vocabulary consolidation (#1577). "Scene"
// is the operator word for a genre tag. A wrong `to` is not recoverable from the
// UI: rows are rewritten in place and the retired spellings are gone until the
// next Navidrome walk.

/** How many values one merge may retire at once; bounds the SQL parameter list. */
export const SCENE_MERGE_SOURCES_MAX = 100;

/** Longest scene value accepted as a merge target. */
export const SCENE_VALUE_MAX = 120;

export function sceneMergeSchema() {
  return z.object({
    // Matched against the EXACT stored value, so blanks and non-strings are
    // refused rather than trimmed into something matching a different row.
    from: z
      .array(z.unknown(), { error: 'from must be an array of scene values' })
      .transform((items, c) => {
        if (items.some((v) => typeof v !== 'string' || !(v as string).trim())) {
          c.addIssue({ code: 'custom', message: 'from must be an array of scene values' });
          return z.NEVER;
        }
        const values = [...new Set(items as string[])];
        if (values.length < 1) {
          c.addIssue({ code: 'custom', message: 'pick at least one scene to merge' });
          return z.NEVER;
        }
        if (values.length > SCENE_MERGE_SOURCES_MAX) {
          c.addIssue({
            code: 'custom',
            message: `at most ${SCENE_MERGE_SOURCES_MAX} scenes per merge`,
          });
          return z.NEVER;
        }
        return values;
      }),
    // Trimmed: the target is TYPED (it may be a new spelling), and a trailing
    // space would file a second scene beside the one meant.
    to: z.unknown().transform((raw, c) => {
      const value = typeof raw === 'string' ? raw.trim() : '';
      if (!value) {
        c.addIssue({ code: 'custom', message: 'to (the surviving scene) is required' });
        return z.NEVER;
      }
      if (value.length > SCENE_VALUE_MAX) {
        c.addIssue({ code: 'custom', message: `to must be at most ${SCENE_VALUE_MAX} characters` });
        return z.NEVER;
      }
      return value;
    }),
  });
}

// The referenced-by warning on a scene merge (#1593). A semantic rename
// ("trip-hop" → "downtempo") leaves every show, rule and playlist filter naming
// the retired value selecting nothing, with no error. The scan lives in
// music/scene-references.ts (it needs show-filter's matcher); only the SHAPE is
// here, because it crosses to the browser.

/** Where a retired scene can still be named. A bare union: nothing validates
 *  against it at a boundary, so there is no runtime list. */
export type SceneReferenceKind = 'show' | 'rule' | 'playlist';

/** One filter that names a value this merge retires and would stop catching it. */
export interface SceneReference {
  kind: SceneReferenceKind;
  /** Show id, blocklist rule id, or Navidrome playlist id. */
  id: string;
  /** What the operator calls it: show name, rule label, playlist name. */
  name: string;
  /** Its values that NAME a retired scene (not something broader that also
   *  caught it) and do not catch the survivor. */
  orphaned: string[];
  /** The REST of this filter's own list. Empty means the orphaned values were
   *  all it had — NOT a claim that the filter now matches no tracks. */
  remaining: string[];
}

// POST /library/era/override: the Era tab's decision for one album. The album
// is named as { album, albumArtist? } and checked by the route (which keys it
// and refuses an unscanned album); this owns the decision and its year.
export const ERA_VERDICTS = ['trusted', 'year', 'suspect'] as const;
/** The three ways out of the Era list (era_override.verdict). */
export type EraVerdict = (typeof ERA_VERDICTS)[number];

export function eraOverrideSchema() {
  return z.object({
    album: z.unknown(),
    albumArtist: z.unknown().optional(),
    verdict: z.unknown().transform((raw, c) => {
      if (raw === null || (typeof raw === 'string' && (ERA_VERDICTS as readonly string[]).includes(raw))) {
        return raw as EraVerdict | null;
      }
      c.addIssue({ code: 'custom', message: "verdict must be 'trusted', 'year', 'suspect' or null" });
      return z.NEVER;
    }),
    year: z.unknown().optional(),
  }).transform((b, c) => {
    if (b.verdict !== 'year') return { ...b, year: null };
    if (!isValidOriginalYear(b.year)) {
      c.addIssue({
        code: 'custom',
        path: ['year'],
        message: `year must be a whole year between ${ORIGINAL_YEAR_MIN} and ${originalYearMax()}`,
      });
      return z.NEVER;
    }
    return { ...b, year: b.year };
  });
}

// ─── from controller/src/schemas/likes.ts ────────────────────────────────

// The public `GET /like` query (routes/likes.ts). Mirrored into the web bundle.

// A Subsonic id is opaque; the bound only keeps a query from carrying a novel.
export const LIKE_SONG_ID_MAX = 200;

// `songId` names the song the player is showing: the one on air, or one of the
// plays just before it. Absent means the song on air.
export const likeStatusQuerySchema = z.object({
  songId: z.string().trim().min(1).max(LIKE_SONG_ID_MAX).optional(),
});

// ─── from controller/src/schemas/llm-call-models.ts ──────────────────────

// A per-call model on an LLM leg. Each kind of call the station makes
// (the `kind` every djText / djObject / djAgent call carries, shown in the
// telemetry as `[djAgentPick] provider:model`) can name its own model on the
// primary and on the backup leg, served by that leg's provider, while that
// leg's `callRouting` switch is on: a tool-capable
// model for the picks, a stronger writer for the DJ's speech. A kind with no
// entry, and any kind not in the catalogue, uses the leg's own model, so an
// empty map is the station as before. Mirrored to the web by
// `npm run gen:schemas`, so it imports nothing.

// `aliases`: other telemetry kinds that ride this row's model (they must run
// on one model, e.g. tagging's batch and one-track calls share row stamps).
export interface LlmCallKind { id: string; label: string; group: LlmCallGroup; description: string; aliases?: readonly string[] }
export type LlmCallGroup = 'picks' | 'speech' | 'programme' | 'library' | 'builders';

// The areas, in the order the Settings table shows them: a bold heading each.
export const LLM_CALL_GROUPS: ReadonlyArray<{ id: LlmCallGroup; label: string; hint: string }> = [
  { id: 'picks', label: 'Track selection', hint: 'tool calls and structured answers: a model good at tools' },
  { id: 'speech', label: 'DJ speech', hint: 'free text read on air: a model good at language' },
  { id: 'programme', label: 'Programmes and skills', hint: 'segments, features and their plans' },
  { id: 'library', label: 'Library', hint: 'tagging and playlists' },
  { id: 'builders', label: 'Admin helpers', hint: 'operator tools: builders, suggestions, the Doctor review' },
];

const K = (id: string, group: LlmCallGroup, label: string, description: string, aliases?: string[]): LlmCallKind => ({ id, label, group, description, ...(aliases ? { aliases } : {}) });

export const LLM_CALL_KINDS: readonly LlmCallKind[] = [
  K('djAgentPick', 'picks', 'Agentic pick', 'The DJ agent searches the library with its tools and commits the next track.'),
  K('djAgentRepick', 'picks', 'Agentic re-pick', 'Picks again when the first answer named an unknown track, or the artist guard wants a different artist.'),
  K('djAgentLeaningsReview', 'picks', 'Agentic leanings review', 'Weighs the pick against the host\'s Musical Leanings and may swap it for a close, verified challenger.'),
  K('djAgentRequest', 'picks', 'Request agent', 'Searches the library with its tools for the track a listener asked for.'),
  K('djAgentRequestRepick', 'picks', 'Request re-pick', 'Finds another track when a listener\'s request cannot air as asked.'),
  K('djShortlistPick', 'picks', 'Shortlist pick', 'Chooses the next track from a prepared shortlist (Track Shortlist mode).'),
  K('djShortlistRepick', 'picks', 'Shortlist re-pick', 'Chooses again from the shortlist after a refused pick.'),
  K('djShortlistLeaningsReview', 'picks', 'Shortlist leanings review', 'The Musical Leanings review for Track Shortlist mode.'),
  K('djShortlistSearchPreparation', 'picks', 'Shortlist search preparation', 'Writes the library searches a show\'s shortlists are built from, ahead of its airing.'),
  K('djShortlistSearchVerification', 'picks', 'Shortlist search verification', 'Independently checks those prepared searches before they are used.'),
  K('pickNextTrack', 'picks', 'Pool pick', 'One-shot pick from a candidate pool: the fallback when the agent route fails.'),
  K('matchRequest', 'picks', 'Request match', 'Matches a listener\'s request text to tracks in the library.'),
  K('identifyRequest', 'picks', 'Request identification', 'Works out which song, artist or album a listener means.'),
  K('generateLink', 'speech', 'Link between tracks', 'The DJ\'s talk over the seam between two tracks.'),
  K('generateIntro', 'speech', 'Track intro', 'Introduces the next track over its opening.'),
  K('generateStationId', 'speech', 'Station ID', 'A short spoken station identification.'),
  K('generateHourlyTime', 'speech', 'Hourly time check', 'The top-of-the-hour time and context line.'),
  K('generateBanter', 'speech', 'Co-host banter', 'An exchange between two hosts on a co-hosted show.'),
  K('generateAdLib', 'speech', 'Ad-lib', 'Performs the operator\'s Say instruction in character (styled mode).'),
  K('generateSignoff', 'speech', 'Show sign-off', 'The outgoing host\'s goodbye at a show change.'),
  K('generateHandoffGreeting', 'speech', 'Show greeting', 'The incoming host\'s hello at a show change.'),
  K('generateAnnounceLinkFallback', 'speech', 'Announce-only link', '"This is / Next up, <artist>" in the host\'s language, when announce-only links cannot compose it.'),
  K('djAgentRequestSpeech', 'speech', 'Request reply', 'What the DJ says on air about a listener\'s request.'),
  K('generateSegment', 'programme', 'Skill segment', 'A skill\'s spoken segment (news, weather, …) from its data.'),
  K('djAgentSegment', 'programme', 'Skill segment (agent)', 'A skill segment the agent writes using the skill\'s tools.'),
  K('generateCohostedSkill', 'programme', 'Co-hosted skill', 'A skill segment shared between two hosts.'),
  K('generateProgrammePlan', 'programme', 'Programme plan', 'Plans a programme episode\'s beats before it airs.'),
  K('generateProgrammeIntro', 'programme', 'Programme intro', 'Opens a programme episode.'),
  K('generateProgrammeIntroExchange', 'programme', 'Programme intro (co-hosted)', 'Opens a programme episode as an exchange between hosts.'),
  K('generateProgrammeFeature', 'programme', 'Programme feature', 'A feature beat inside a programme episode.'),
  K('generateProgrammeOutro', 'programme', 'Programme outro', 'Closes a programme episode.'),
  K('generateProgrammeOutroExchange', 'programme', 'Programme outro (co-hosted)', 'Closes a programme episode as an exchange between hosts.'),
  K('tag-library', 'library', 'Mood tagging', 'Tags moods and energy: the library run\'s batches and a one-track Retag (one model, as rows are stamped with it).', ['tag-library-batch']),
  K('playlistCurate', 'library', 'Playlist curation', 'Selects and orders the tracks of a generated playlist.'),
  K('generateShow', 'builders', 'Show builder', 'Drafts a show from a description in the Shows editor.'),
  K('generatePersona', 'builders', 'Persona builder', 'Drafts a DJ persona from a description.'),
  K('generateTheme', 'builders', 'Theme builder', 'Drafts a player theme from a description.'),
  K('generateSaySuggestions', 'builders', 'Say suggestions', 'Suggests six ideas for the operator\'s Say box.'),
  K('doctor:review', 'builders', 'Doctor review', 'The Doctor page\'s AI reading of the station health report.'),
];

const KIND_IDS: ReadonlySet<string> = new Set(LLM_CALL_KINDS.map((k) => k.id));
const ROUTE_OF: ReadonlyMap<string, string> = new Map(
  LLM_CALL_KINDS.flatMap((k) => [[k.id, k.id] as [string, string], ...(k.aliases ?? []).map((a) => [a, k.id] as [string, string])]),
);

/** The catalogue row a telemetry kind is routed by (itself, or the row that
 *  lists it as an alias); undefined for a kind outside the catalogue. */
export function callRouteOf(kind: string | undefined): string | undefined {
  return kind ? ROUTE_OF.get(kind) : undefined;
}

/** The call kind a track pick runs as on a Music selection route: what the
 *  status surfaces (Doctor, /stats) read to name the model picks run on. */
export function pickCallKind(trackSelection: unknown): string {
  return trackSelection === 'shortlist' ? 'djShortlistPick' : 'djAgentPick';
}

/** The tagging row: the tagger's probes and row stamps read its model. */
export const TAG_CALL_KIND = 'tag-library';

/** The longest model id any model field stores: both LLM legs, the per-call map
 *  below, embeddings and cloud TTS. One limit, so an id that saves in one saves
 *  in all of them. Sized for a full Hugging Face GGUF path,
 *  `hf:<owner>/<repo>/<file>.gguf` (#2738). */
export const MODEL_ID_MAX = 256;

export function isLlmCallKind(v: unknown): v is string {
  return typeof v === 'string' && KIND_IDS.has(v);
}

// One row of a map: its model id, trimmed ('' clears the row), or the
// problem with it. The one rule both readers below apply: the normaliser drops
// a row with a problem, the validator refuses it with the problem's message.
type CallModelRow = { model: string; problem?: undefined } | { model?: undefined; problem: (label: string) => string };

function callModelRow(kind: string, model: unknown): CallModelRow {
  if (!isLlmCallKind(kind)) return { problem: (label) => `${label}: unknown call kind "${kind}"` };
  if (typeof model !== 'string') return { problem: (label) => `${label}.${kind} must be a model id` };
  const id = model.trim();
  if (id.length > MODEL_ID_MAX) return { problem: (label) => `${label}.${kind} is longer than ${MODEL_ID_MAX} characters` };
  return { model: id };
}

function isCallModelMap(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Stored value → the map: known kinds with a non-empty model id, trimmed.
 *  Anything else is dropped, so a malformed file reads as "no overrides". */
export function normalizeCallModels(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isCallModelMap(v)) return out;
  for (const [k, m] of Object.entries(v)) {
    const row = callModelRow(k, m);
    if (row.model) out[k] = row.model;
  }
  return out;
}

/** A PATCH value → the map, or the first problem as a message. An empty
 *  string clears that kind; the editor always sends the whole map. */
export function validateCallModels(v: unknown, label: string): Record<string, string> {
  if (!isCallModelMap(v)) throw new Error(`${label} must be an object of call kind → model id`);
  const out: Record<string, string> = {};
  for (const [k, m] of Object.entries(v)) {
    const row = callModelRow(k, m);
    if (row.problem) throw new Error(row.problem(label));
    if (row.model) out[k] = row.model;
  }
  return out;
}

/** The model the leg's map names for a call of `kind`, or undefined when
 *  the call keeps the leg's own model. */
export function callModelFor(callModels: Record<string, string> | undefined, kind: string | undefined): string | undefined {
  const route = callRouteOf(kind);
  const m = route ? callModels?.[route] : undefined;
  return m && m.trim() ? m.trim() : undefined;
}

// ─── from controller/src/schemas/lyrics.ts ───────────────────────────────

// Shared lyrics shapes: the public `GET /lyrics/current` payload, its query,
// and the operator's per-track timing offset (`PUT /lyrics/offsets/:trackId`).
// Mirrored into the web bundle, so the player and the controller read one
// definition of each and one set of offset bounds.

// The offset is a correction for a lyric file that is out of step with its
// audio. Thirty seconds either way covers a mistimed LRC; anything past that is
// a wrong file, not a timing fault.
export const LYRIC_OFFSET_MIN_MS = -30_000;
export const LYRIC_OFFSET_MAX_MS = 30_000;

// Positive advances the highlighting (lines appear sooner), negative delays it.
export const lyricOffsetMsSchema = z
  .number({ error: 'offsetMs must be a number' })
  .int('offsetMs must be a whole number of milliseconds')
  .min(LYRIC_OFFSET_MIN_MS, `offsetMs must be ${LYRIC_OFFSET_MIN_MS} to ${LYRIC_OFFSET_MAX_MS}`)
  .max(LYRIC_OFFSET_MAX_MS, `offsetMs must be ${LYRIC_OFFSET_MIN_MS} to ${LYRIC_OFFSET_MAX_MS}`);

export const lyricOffsetBodySchema = z.strictObject({ offsetMs: lyricOffsetMsSchema });

// A Subsonic id is opaque; the bound only keeps a query from carrying a novel.
export const LYRICS_TRACK_ID_MAX = 200;

export const lyricsTrackIdSchema = z.string().trim().min(1).max(LYRICS_TRACK_ID_MAX);

// `songId` names the track the LISTENER is hearing, which sits a stream buffer
// behind the live edge. Absent means the on-air track.
export const lyricsQuerySchema = z.object({
  songId: lyricsTrackIdSchema.optional(),
});

export const publicLyricLineSchema = z.object({
  // Milliseconds on the PLAYED timeline (a trimmed head already taken off), so
  // a player compares it with elapsed time since the track started. Null on a
  // plain, untimed line.
  startMs: z.number().nullable(),
  text: z.string(),
});

// Where the lines came from: the station's music server, or LRCLIB for a
// track the music server has no timed lyrics for (music/lyrics-sources.ts).
export const LYRICS_SOURCES = ['music-server', 'lrclib'] as const;

export const publicLyricsPayloadSchema = z.object({
  songId: z.string().nullable(),
  synced: z.boolean(),
  // The station's correction for this track: add it to elapsed time before
  // choosing the active line. Kept out of `startMs` so the operator can see and
  // adjust the value that is in force.
  offsetMs: z.number(),
  lines: z.array(publicLyricLineSchema),
  // Both optional, so a player reads a station from before the fallback and a
  // station answers a player that ignores them. null when there are no lines,
  // and a source this player does not know reads as null rather than failing
  // the whole payload, so a newer station's third source still shows its lines.
  source: z.enum(LYRICS_SOURCES).nullable().optional().catch(null),
  // True while the station is still looking this track up on LRCLIB: the
  // answer may improve, so ask again shortly.
  pending: z.boolean().optional(),
});

export type PublicLyricsPayload = z.infer<typeof publicLyricsPayloadSchema>;

// ─── from controller/src/schemas/music-source.ts ─────────────────────────

// Music-source selection (#692): which backend the station's Subsonic client
// talks to. `navidrome` is the direct connection (setup-config.json's
// `navidrome` block, unchanged); `router` sends every Subsonic call through the
// SUB/WAVE music router, which answers from music-source plugins.
//
// Lives in setup-config.json beside the Navidrome password (per station, 0600),
// because plugin config carries secrets too. Absent → `navidrome`, so an
// upgrade is byte-identical.
//
// The router-status shapes mirror router/src/internal/routes.ts; change both
// together. They are parsed leniently (.catch) because the router is a separate
// process that may be a different version from this controller.

export const MUSIC_MODES = ['navidrome', 'router'] as const;
export type MusicMode = (typeof MUSIC_MODES)[number];

/** Plugin names, as router/src/host/manifest.ts validates them. */
export const MUSIC_PLUGIN_NAME_RE = /^[a-z][a-z0-9-]{1,31}$/;

/** Most sources a merged set may hold. */
export const MUSIC_SOURCES_MAX = 8;

export const musicConfigValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const musicSourceEntrySchema = z.object({
  plugin: z.string().regex(MUSIC_PLUGIN_NAME_RE, 'unknown plugin name'),
  config: z.record(z.string(), musicConfigValueSchema).default({}),
  /** Publish this source's native ids unprefixed (a Navidrome library keeping its ids). */
  rawIds: z.boolean().optional(),
});

export type MusicSourceEntry = z.infer<typeof musicSourceEntrySchema>;

/** Most deselected sources whose settings are kept on file. */
export const MUSIC_REMEMBERED_MAX = 16;

/**
 * What the station played from before its current selection: enough to offer
 * "switch back" (the sources' settings are in `sources` or `remembered`).
 */
export const musicPreviousSelectionSchema = z.object({
  mode: z.enum(MUSIC_MODES),
  merge: z.boolean().catch(false),
  plugins: z.array(z.string().regex(MUSIC_PLUGIN_NAME_RE)).max(MUSIC_SOURCES_MAX).catch([]),
});

export type MusicPreviousSelection = z.infer<typeof musicPreviousSelectionSchema>;

/** The saved selection, read leniently: a damaged block degrades to direct Navidrome. */
export const musicSelectionSchema = z
  .object({
    mode: z.enum(MUSIC_MODES).catch('navidrome'),
    merge: z.boolean().catch(false),
    sources: z.array(musicSourceEntrySchema).max(MUSIC_SOURCES_MAX).catch([]),
    // Settings of sources the operator switched away from, so coming back to
    // one needs nothing typed again. Never sent to the router: only `sources`
    // is. Absent on a station that has not switched since this was added.
    remembered: z.array(musicSourceEntrySchema).max(MUSIC_REMEMBERED_MAX).optional().catch(undefined),
    previous: musicPreviousSelectionSchema.optional().catch(undefined),
  })
  .catch({ mode: 'navidrome', merge: false, sources: [] });

export type MusicSelection = z.infer<typeof musicSelectionSchema>;

export const DEFAULT_MUSIC_SELECTION: MusicSelection = { mode: 'navidrome', merge: false, sources: [] };

/**
 * POST /settings/music-source and the onboarding `music` block. A secret left
 * blank keeps the stored value, so the browser never needs the secret back.
 * Strict: a body that would save something unusable is refused.
 */
export const musicSelectionPatchSchema = z
  .object({
    mode: z.enum(MUSIC_MODES),
    merge: z.boolean().default(false),
    sources: z.array(musicSourceEntrySchema).max(MUSIC_SOURCES_MAX).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.mode === 'router' && v.sources.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'choose a music source' });
    }
    if (!v.merge && v.sources.length > 1) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'turn on merging to serve more than one source' });
    }
    if (v.sources.filter((s) => s.rawIds).length > 1) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'only one source can keep its own ids' });
    }
    const names = v.sources.map((s) => s.plugin);
    if (new Set(names).size !== names.length) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'each source can only be added once' });
    }
  });


/** POST /settings/music-source/test — one draft source. */
export const musicSourceTestSchema = musicSourceEntrySchema;

// --- router status (GET /internal/status on the router) -------------------------

export const musicConfigFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(['url', 'string', 'secret', 'number', 'boolean', 'select']).catch('string'),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  help: z.string().optional(),
  placeholder: z.string().optional(),
  env: z.string().optional(),
  // Whether a change re-keys the source's track ids (router sdk/types.ts ConfigField).
  affectsIds: z.boolean().optional(),
});

export type MusicConfigField = z.infer<typeof musicConfigFieldSchema>;

export const musicCapabilitiesSchema = z.object({
  sonicSimilarity: z.boolean().catch(false),
  artists: z.boolean().catch(false),
  artistInfo: z.boolean().catch(false),
  similarSongs: z.boolean().catch(false),
  topSongs: z.boolean().catch(false),
  lyrics: z.boolean().catch(false),
  stars: z.boolean().catch(false),
  playlists: z.boolean().catch(false),
  scrobble: z.boolean().catch(false),
  scanStatus: z.boolean().catch(false),
  stats: z.boolean().catch(false),
});

export type MusicCapabilities = z.infer<typeof musicCapabilitiesSchema>;

export const musicHealthSchema = z.object({
  state: z.enum(['healthy', 'unreachable', 'not-configured', 'error']).catch('error'),
  error: z.string().optional(),
  stats: z.object({ artists: z.number(), albums: z.number(), songs: z.number(), genres: z.number() }).optional(),
  ms: z.number().optional(),
  // The probe timed out while the source says it is scanning (router host/health.ts).
  reading: z.boolean().optional(),
  readCount: z.number().optional(),
});

export const musicPluginInfoSchema = z.object({
  name: z.string(),
  label: z.string(),
  description: z.string().catch(''),
  version: z.string().catch(''),
  apiVersion: z.number().catch(0),
  idPrefix: z.string().catch(''),
  builtin: z.boolean().catch(false),
  homepage: z.string().nullable().catch(null),
  config: z.array(musicConfigFieldSchema).catch([]),
  envLocked: z.array(z.string()).catch([]),
  error: z.string().nullable().catch(null),
  // What the plugin supported the last time the router built it (active or
  // tested); null when it has not been built since the router started.
  capabilities: musicCapabilitiesSchema.nullable().catch(null),
});

export type MusicPluginInfo = z.infer<typeof musicPluginInfoSchema>;

export const musicActiveSourceSchema = z.object({
  plugin: z.string(),
  label: z.string(),
  idPrefix: z.string().catch(''),
  rawIds: z.boolean().catch(false),
  envLocked: z.array(z.string()).catch([]),
  capabilities: musicCapabilitiesSchema,
  health: musicHealthSchema,
});

// Which optional op each Subsonic endpoint leans on (router subsonic/coverage.ts),
// for the admin service matrix.
export const musicEndpointCoverageSchema = z.object({
  endpoint: z.string(),
  group: z.string().catch('Other'),
  needs: musicCapabilitiesSchema.keyof().nullable().catch(null),
  whenMissing: z.enum(['degraded', 'unsupported']).nullable().catch(null),
  feature: z.string().optional(),
});

export type MusicEndpointCoverage = z.infer<typeof musicEndpointCoverageSchema>;

export const routerStatusSchema = z.object({
  router: z.object({ version: z.string(), apiVersion: z.number() }),
  configured: z.boolean().catch(false),
  merge: z.boolean().catch(false),
  configError: z.string().nullable().catch(null),
  plugins: z.array(musicPluginInfoSchema).catch([]),
  active: z.array(musicActiveSourceSchema).catch([]),
  // What the handlers see: the one active source, or the merged set (union of capabilities).
  serving: z.object({ name: z.string(), label: z.string(), capabilities: musicCapabilitiesSchema }).nullable().catch(null),
  endpoints: z.array(musicEndpointCoverageSchema).catch([]),
});

export type RouterStatus = z.infer<typeof routerStatusSchema>;

/** GET /internal/serving: what the router serves now, with no health probe. */
export const routerServingSchema = z.object({
  /** How many sources the served library is made of. */
  sources: z.number(),
  playlists: z.boolean(),
});

export type RouterServing = z.infer<typeof routerServingSchema>;

export const routerTestResultSchema = z.object({
  ok: z.boolean().catch(false),
  state: z.enum(['healthy', 'unreachable', 'not-configured', 'error']).catch('error'),
  error: z.string().optional(),
  missing: z.array(z.string()).optional(),
  stats: z.object({ artists: z.number(), albums: z.number(), songs: z.number(), genres: z.number() }).optional(),
  capabilities: musicCapabilitiesSchema.optional(),
  envLocked: z.array(z.string()).optional(),
  // Still reading its library for the first time: not a failure, ask again.
  reading: z.boolean().optional(),
  readCount: z.number().optional(),
});

export type RouterTestResult = z.infer<typeof routerTestResultSchema>;

// --- installing a plugin from the admin page (setup/plugin-install.ts) -----------

/** POST /settings/music-source/plugins/fetch — a GitHub repository or folder link. */
export const musicPluginFetchSchema = z.object({ url: z.string().trim().min(1, 'paste a GitHub link to the plugin').max(500) });

/** POST /settings/music-source/plugins/:name/install — the digest the operator reviewed. */
export const musicPluginInstallSchema = z.object({ sha256: z.string().trim().toLowerCase().regex(/^[0-9a-f]{64}$/, 'the digest of the reviewed plugin is required') });

/** A plugin fetched into quarantine, as the operator reviews it. */
export const pendingMusicPluginSchema = z.object({
  name: z.string().regex(MUSIC_PLUGIN_NAME_RE),
  label: z.string(),
  version: z.string(),
  apiVersion: z.number(),
  description: z.string(),
  source: z.object({
    owner: z.string(),
    repo: z.string(),
    ref: z.string().nullable(),
    subdir: z.string().nullable(),
    /** The commit that was fetched; null when GitHub would not say. */
    commit: z.string().nullable(),
    /** The page on GitHub to read it at. */
    url: z.string(),
  }),
  files: z.array(z.object({ rel: z.string(), size: z.number() })),
  bytes: z.number(),
  /** One digest of every file's path and bytes; an install repeats it. */
  sha256: z.string(),
  fetchedAt: z.string(),
  /** The installed version this would replace; null for a new plugin. */
  replaces: z.string().nullable(),
});

export type PendingMusicPlugin = z.infer<typeof pendingMusicPluginSchema>;

/** GET /settings/music-source/plugins. */
export const musicPluginInstallViewSchema = z.object({
  enabled: z.boolean(),
  /** Why installs are not offered here, when they are not. */
  reason: z.string().nullable(),
  pending: z.array(pendingMusicPluginSchema),
  installed: z.array(z.object({ name: z.string(), label: z.string(), version: z.string(), error: z.string().nullable(), onAir: z.boolean() })),
});

export type MusicPluginInstallView = z.infer<typeof musicPluginInstallViewSchema>;

// --- router activity (GET /internal/activity on the router) -----------------------
// The admin Music source page's Signal path monitor: recent Subsonic requests
// and the source calls each made. Mirrors router/src/host/activity.ts, which
// never records a query string, id or credential.

export const routerActivityCallSchema = z.object({
  source: z.string(),
  op: z.string(),
  ms: z.number().nullable().catch(null),
  // `unsupported`: the source lacks the op and the handler degraded around it.
  state: z.enum(['pending', 'ok', 'error', 'unsupported']).catch('error'),
});


export const routerActivityRequestSchema = z.object({
  id: z.string(),
  endpoint: z.string(),
  /** controller | liquidsoap | analyzer, or the caller's user-agent product name. */
  client: z.string().catch('unknown'),
  at: z.number(),
  ms: z.number().nullable().catch(null),
  state: z.enum(['pending', 'ok', 'error']).catch('error'),
  error: z.string().optional(),
  calls: z.array(routerActivityCallSchema).catch([]),
});

export type RouterActivityRequest = z.infer<typeof routerActivityRequestSchema>;

export const routerActivitySchema = z.object({
  /** Changes when the router restarts. */
  session: z.string(),
  now: z.number(),
  since: z.number().catch(0),
  capacity: z.number().catch(60),
  totals: z.object({ requests: z.number(), failed: z.number() }).catch({ requests: 0, failed: 0 }),
  requests: z.array(routerActivityRequestSchema).catch([]),
});

export type RouterActivity = z.infer<typeof routerActivitySchema>;

/**
 * Required fields a draft source still lacks, given its plugin's manifest.
 * `keptSecrets` are secret keys with a stored value the draft left blank;
 * env-locked keys are satisfied by the environment.
 */
export function missingMusicFields(
  entry: MusicSourceEntry,
  plugin: Pick<MusicPluginInfo, 'config' | 'envLocked'>,
  keptSecrets: readonly string[] = [],
): string[] {
  return plugin.config
    .filter((f) => f.required)
    .filter((f) => {
      if (plugin.envLocked.includes(f.key) || keptSecrets.includes(f.key)) return false;
      const v = entry.config[f.key];
      return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    })
    .map((f) => f.key);
}

// --- what decides a station's track ids ------------------------------------------
// Shared by the controller's save (a changed identity writes the switch marker
// and starts the re-link walk) and the admin form's "this changes every track
// id" warning, so the two cannot disagree.

export interface MusicIdentitySource {
  plugin: string;
  config: Record<string, unknown>;
  rawIds?: boolean;
}

/**
 * Whether a source publishes its server's own ids. A Navidrome library moving
 * behind the router keeps the ids the station already stores unless the
 * operator chose otherwise; every other source is prefixed unless told. The
 * save applies it and the identity reads it, so the admin form's draft (which
 * never sets the flag) cannot warn of a re-link the save will not run.
 */
export function musicSourceRawIds(source: Pick<MusicIdentitySource, 'plugin' | 'rawIds'>): boolean | undefined {
  return source.rawIds ?? (source.plugin === 'navidrome' ? true : undefined);
}

/** Keys a plugin's manifest marks as secret. */
export function musicSecretKeys(plugin: Pick<MusicPluginInfo, 'config'> | undefined): string[] {
  return (plugin?.config ?? []).filter((f) => f.type === 'secret').map((f) => f.key);
}

// The settings that decide a source's ids. A manifest marks them with
// `affectsIds` (a server address or library section does; a display toggle
// does not); one that marks no field either way is read as "every non-secret
// field", which is what any plugin got before the mark existed. Without the
// manifest every key counts, so an unknown plugin errs towards re-linking.
function musicIdentityKeys(source: MusicIdentitySource, plugin: Pick<MusicPluginInfo, 'config'> | undefined): string[] {
  if (!plugin) return Object.keys(source.config);
  const secrets = musicSecretKeys(plugin);
  if (!plugin.config.some((f) => f.affectsIds !== undefined)) return Object.keys(source.config).filter((k) => !secrets.includes(k));
  return plugin.config.filter((f) => f.affectsIds === true && !secrets.includes(f.key)).map((f) => f.key);
}

/**
 * What decides the station's track ids: the mode and, in router mode, which
 * sources answer, how their ids are published, and the settings that say
 * where they point. Secrets never count — a new password reaches the same
 * library — and a blank value is the same as an absent one.
 *
 * Direct Navidrome serves the same ids as the router's Navidrome plugin on the
 * same server keeping its ids, so when the stored Navidrome URL is known the
 * two read as one identity and moving between them re-links nothing. Without
 * it, direct mode is just 'navidrome'.
 */
export function musicSelectionIdentity(
  sel: { mode: MusicMode; merge?: boolean; sources: readonly MusicIdentitySource[] },
  plugins: readonly Pick<MusicPluginInfo, 'name' | 'config'>[] = [],
  directNavidromeUrl?: string | null,
): string {
  const sources: readonly MusicIdentitySource[] | null =
    sel.mode === 'router' ? sel.sources
    : directNavidromeUrl ? [{ plugin: 'navidrome', rawIds: true, config: { url: directNavidromeUrl } }]
    : null;
  if (!sources) return 'navidrome';
  return JSON.stringify(
    sources.map((s) => {
      const keys = musicIdentityKeys(s, plugins.find((p) => p.name === s.plugin))
        .filter((k) => s.config[k] !== undefined && s.config[k] !== null && s.config[k] !== '')
        .sort((a, b) => a.localeCompare(b));
      const value = (k: string) => {
        const v = s.config[k];
        // http://nd:4533/ and http://nd:4533 are one server.
        return k === 'url' && typeof v === 'string' ? v.trim().replace(/\/+$/, '') : v;
      };
      return { plugin: s.plugin, rawIds: musicSourceRawIds(s) === true, config: Object.fromEntries(keys.map((k) => [k, value(k)])) };
    }),
  );
}

// ─── from controller/src/schemas/onboarding.ts ───────────────────────────

// Shared onboarding schemas — the two PROBE bodies and the rules the save
// handler hand-rolls because settings.update() does not own them. Run at the
// route boundary, inside /onboarding/save, and by web/components/onboarding.
//
// Deliberately NOT here: the settings pass-through. Most of /onboarding/save
// forwards partial patches to settings.update(), and z.object would strip
// whatever the wizard learns to send next.

// Persisted connection reads drop malformed fields so setup stays recoverable.
export const savedNavidromeCredentialsSchema = z.object({
  url: z.string().catch(''),
  user: z.string().catch(''),
  pass: z.string().catch(''),
}).catch({ url: '', user: '', pass: '' });

/**
 * One normalisation for Navidrome credentials: trim, and strip trailing slashes
 * off the url (`${url}/rest/ping` against a stored `…:4533/` double-slashes and
 * some proxies 404 it). The PROBE requires all three fields; save must not —
 * skipping Navidrome is a supported way through the wizard.
 */
export function normalizeNavidromeCredentials(raw: unknown): {
  url: string;
  user: string;
  pass: string;
} {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    url: String(r.url ?? '').trim().replace(/\/+$/, ''),
    user: String(r.user ?? '').trim(),
    pass: String(r.pass ?? ''),
  };
}

// POST /onboarding/test-navidrome — the probe needs something to probe.
export const navidromeProbeSchema = z
  .unknown()
  .transform(normalizeNavidromeCredentials)
  .refine(
    (c) => Boolean(c.url && c.user && c.pass),
    'url, user, and pass are required',
  );

// The station name the wizard's LLM test may carry, as it goes into the test
// prompt: one line, no quotes, bounded.
export const LLM_PROBE_STATION_MAX = 80;
export function probeStationName(raw: unknown): string {
  return String(raw ?? '').replace(/["\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LLM_PROBE_STATION_MAX);
}

// POST /onboarding/test-llm. The openai-compatible rule lives here rather than
// in the probe so it also holds the wizard's button shut. `station` is
// optional: with it the test asks for the DJ's first line on that station
// instead of the single word OK, so the wizard can show (and speak) it.
export const llmProbeSchema = z
  .unknown()
  .transform((raw) => {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return {
      provider: String(r.provider ?? '').trim(),
      model: String(r.model ?? '').trim(),
      apiKey: String(r.apiKey ?? '').trim(),
      baseUrl: String(r.baseUrl ?? '').trim(),
      ollamaUrl: String(r.ollamaUrl ?? '').trim(),
      station: probeStationName(r.station),
    };
  })
  .refine((c) => Boolean(c.provider && c.model), 'provider and model are required')
  .refine(
    (c) => c.provider !== 'openai-compatible' || Boolean(c.baseUrl),
    'baseUrl is required for openai-compatible',
  );
export type LlmProbeInput = z.output<typeof llmProbeSchema>;

/** The longest model id and voice reference Fish Audio's client sends: shorter
 *  than MODEL_ID_MAX, so every save path and the client read this one. */
export const FISH_AUDIO_ID_MAX = 100;

/**
 * Fish Audio's provider-specific save rule: a message, or null when fine. Not a
 * schema, because the tts patch belongs to settings.update() — this inspects one
 * nested block without owning the object around it. Keep it the ONE copy.
 */
export function fishAudioIssue(cloud: unknown): string | null {
  const c = (cloud && typeof cloud === 'object' ? cloud : {}) as Record<string, unknown>;
  if (c.enabled !== true || c.provider !== 'fish-audio') return null;
  const bad = (v: unknown) => {
    const s = String(v ?? '').trim();
    return !s || s.length > FISH_AUDIO_ID_MAX || /[\r\n]/.test(s);
  };
  if (bad(c.model)) return `Fish Audio model id must be 1-${FISH_AUDIO_ID_MAX} characters with no line breaks`;
  if (bad(c.voice)) return `Fish Audio voice reference id must be 1-${FISH_AUDIO_ID_MAX} characters with no line breaks`;
  return null;
}

// The wizard's SUB/WAVE account relay (setup/cloud-account.ts). The session is
// the control plane's own token, passed through: bounded and one line, since
// it goes into an Authorization header.
const cloudSessionSchema = z.string().trim().min(8).max(256).regex(/^[\x21-\x7e]+$/, 'session is malformed');
const cloudEmailSchema = z.string().trim().toLowerCase().min(3).max(254).regex(/^\S+@\S+\.\S+$/, 'a valid email is required');

export const cloudCodeRequestSchema = z.object({ email: cloudEmailSchema });
export const cloudCodeVerifySchema = z.object({
  email: cloudEmailSchema,
  code: z.string().trim().regex(/^\d{6}$/, 'the code is 6 digits'),
});
export const cloudBrainSchema = z.object({ session: cloudSessionSchema });
export const cloudCheckoutSchema = z.object({
  session: cloudSessionSchema,
  tier: z.enum(['brain', 'brain-voice']),
  interval: z.enum(['month', 'year']),
});

// ─── from controller/src/schemas/peaks.ts ────────────────────────────────

// The public `GET /now-playing/peaks` read (routes/now-playing-peaks.ts): its
// query and its answer. Mirrored into the web bundle, so a player and the
// controller read one definition of each. The admin read's range
// (routes/library/peaks.ts) is here too.

// A Subsonic id is opaque; the bound only keeps a query from carrying a novel.
export const PEAKS_SONG_ID_MAX = 200;

// `songId` names the track the player is showing: the on-air track, one of the
// plays just before it, or the one up next. Absent means the on-air track.
// `n` is left to the route's barCount(), which reads a value that is not a
// number as the default, as the admin read does: never an error.
export const nowPlayingPeaksQuerySchema = z.object({
  songId: z.string().trim().min(1).max(PEAKS_SONG_ID_MAX).optional(),
});

// Whole milliseconds into the file, as a query string carries them; an empty
// value reads as absent. Unlike `n`, a bad one is refused: guessing at a range
// would draw the wrong part of the track.
const PEAKS_MS_MESSAGE = 'must be a whole number of milliseconds';
const peaksMsQuery = z.preprocess(
  v => (v === '' ? undefined : v),
  z.string(PEAKS_MS_MESSAGE)
    .regex(/^\d{1,9}$/, PEAKS_MS_MESSAGE)
    .transform(Number)
    .optional(),
);

// The admin's `GET /library/track/:id/peaks` range: `from` absent is the
// start, `to` absent is the end, and with both absent there is no range: only
// a request that names one can answer on the `rms` scale. `n` is left to the route, as above.
export const trackPeaksQuerySchema = z.object({
  from: peaksMsQuery,
  to: peaksMsQuery,
}).refine(q => q.to === undefined || q.to > (q.from ?? 0), { message: 'must be after from', path: ['to'] });

// Why a track has no bars (music/track-peaks.ts PeaksUnavailable). A reason
// this client does not know still reads as "no bars".
export const PEAKS_UNAVAILABLE_REASONS = ['not-measured', 'no-curve', 'too-short'] as const;

// Which of the plays a listener may ask about this one is. `next` has not aired:
// its cues are the queue's forecast until it does, so ask again once it is on air.
// A value this client does not know reads as `next`, the one that asks again,
// never as a final answer.
export const PEAKS_PLAYS = ['on-air', 'recent', 'next'] as const;

export const nowPlayingPeaksSchema = z.object({
  id: z.string(),
  play: z.enum(PEAKS_PLAYS).catch('next'),
  // n bars from 0 to 1 across the WHOLE file, 0 to durationMs; null when the
  // track has none (`reason` says why), so the player keeps its stand-in.
  peaks: z.array(z.number()).nullable(),
  reason: z.enum(PEAKS_UNAVAILABLE_REASONS).optional().catch(undefined),
  durationMs: z.number().optional(),
  // What a bar measures. Draw only the scales you know.
  scale: z.string().optional(),
  // The span of the file this play airs, in file time. The listener's clock
  // (elapsed since now-playing's start) is file time less cueInMs; null means
  // the file's own start or end.
  cueInMs: z.number().nullable().optional(),
  cueOutMs: z.number().nullable().optional(),
});

export type NowPlayingPeaks = z.infer<typeof nowPlayingPeaksSchema>;

// ─── from controller/src/schemas/persona.ts ──────────────────────────────

// Shared persona + prompt-library schema — a DJ persona's shape and the
// `{engine, voice, cloudProvider}` voice slot. Run by validatePersonasStrict
// (the update() chokepoint), normalizePersona (the lenient load path) and the
// mirrored browser copy.
//
// PERSONA_ID_RE and PERSONA_SKILL_SLUG_RE are re-declarations of show.ts's
// SHOW_ID_RE and skill.ts's SKILL_SLUG_RE: a mirrored module may import only
// zod, and the flat mirror forbids reusing the names. Pinned in step by
// scripts/persona-schema.test.ts. Impure rules (id minting, cross-row dedupe)
// live in persona-server.ts, which is not mirrored. settings/vocab.ts
// re-exports every constant below.

/** Entity id. Same pattern as SHOW_ID_RE — see the header. */
export const PERSONA_ID_RE = /^[a-z0-9_]{3,32}$/;

/** Same pattern as schemas/skill.ts's SKILL_SLUG_RE — see the header. */
export const PERSONA_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,48}$/;

// A BARE BASENAME, never a path: the id half reuses PERSONA_ID_RE's character
// class so the field cannot reference a file outside the avatar dir.
export const PERSONA_AVATAR_FILENAME_RE = /^[a-z0-9_]{3,32}\.(png|jpe?g|webp)$/;

export const PERSONA_LIMIT = 48;
export const PERSONA_NAME_MAX = 40;
export const PERSONA_TAGLINE_MAX = 80;
export const PERSONA_LANGUAGE_MAX = 60;
// HALF the composed-style budget, and that is the whole derivation.
//
// The 300 this replaces equalled `VOICE_STYLE_MAX` — the entire budget
// `geminiStyle()` composes for one render — so a directive at the cap consumed
// all of it and `budget = max(0, 300 - operator - station)` left the persona's
// character excerpt at zero. Every station with a pronunciation note lost the
// character on every segment, silently, with no error anywhere.
//
// It is NOT a provider limit. `speech_metadata.style` has no documented
// per-field cap, and rendering with 300 / 1000 / 3000 / 6000-character styles all
// returned 200 against both models in MODELS. The ceiling that matters is local:
// operator directive first, station note second, character excerpt with whatever
// is left. 300 therefore could never be right, because it is the total.
//
// Half the budget leaves the other half to the two things this must not crowd
// out. With a typical station note that is a ~130-character character excerpt —
// enough to read as character — and the note is still honoured in full, because
// only the excerpt is budget-limited.
export const PERSONA_VOICE_STYLE_MAX = 150;
// A soul rides in the system prompt on every call: a per-call token cost.
export const PERSONA_SOUL_MAX = 2000;
// Unlike Soul, musical leanings are a compact backstage selection cue. Keeping
// this deliberately shorter prevents a second persona prompt from growing into
// an unbounded editorial brief on every pick.
export const PERSONA_MUSIC_LEAN_MAX = 500;
export const PERSONA_SKILLS_LIMIT = 64;

// Freeform organisation tags. Third copy of one pattern (skill.ts, show.ts) —
// see the header.
export const PERSONA_TAG_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const PERSONA_TAG_MAX = 24;
export const TAGS_PER_PERSONA_LIMIT = 8;

export const PERSONA_FREQUENCIES = [
  'silent',
  'quiet',
  'moderate',
  'chatty',
  'aggressive',
] as const;

export const PERSONA_SCRIPT_LENGTHS = [
  'one-liner',
  'concise',
  'extended',
  'storyteller',
] as const;

// Station IDs can use operator-written lines instead of improvising.
export const PERSONA_IDENT_MODES = ['improvise', 'verbatim'] as const;
export const PERSONA_IDENT_LINES_LIMIT = 20;
export const PERSONA_IDENT_LINE_MAX = 300;

// 'natural' (default) is the ordinary between-track link; 'announce' is exactly
// "This is <artist>." Absent/invalid → 'natural', so an upgrade is unchanged.
export const PERSONA_LINK_STYLES = [
  'natural',
  'announce',
] as const;

// Per-persona tone dials — 0-10 with 5 the neutral default.
export const PERSONA_DIAL_MIN = 0;
export const PERSONA_DIAL_MAX = 10;
export const PERSONA_DIAL_NEUTRAL = 5;

/** Clamp to an integer dial, neutral when unparseable. Never throws, on either
 *  path: a garbage dial cannot fail a persona save. */
export function clampPersonaDial(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n)
    ? Math.min(PERSONA_DIAL_MAX, Math.max(PERSONA_DIAL_MIN, n))
    : PERSONA_DIAL_NEUTRAL;
}

// The `{engine, voice, cloudProvider, gainDb, speed}` block, shared by every
// persona's `tts` and by the station rescue slot (`settings.tts.fallback`) — a
// fallback slot is handed to speakWith() as a synthetic persona.

export const TTS_ENGINES = [
  'piper',
  'kokoro',
  'chatterbox',
  'pocket-tts',
  'cloud',
  'remote',
  'gemini',
] as const;

/**
 * "Use whatever the station is set to" — a PERSONA-only engine value, and
 * deliberately NOT a member of TTS_ENGINES: that list is also the vocabulary for
 * `tts.defaultEngine`, the per-engine gainDb/speed maps and the rescue slot,
 * none of which can inherit. Admitted only behind `allowInherit`.
 */
export const PERSONA_TTS_INHERIT = 'inherit';

/** The engine vocabulary a PERSONA slot accepts: inherit, then the real ones. */
export const PERSONA_TTS_ENGINES = [PERSONA_TTS_INHERIT, ...TTS_ENGINES] as const;

/**
 * The engines sharing ONE voice id-space, so the only ones a voice on an INHERIT
 * slot may carry to (#454). Every other engine reads the field as something else
 * — a reference .wav, a built-in id, a provider-specific name — so a voice
 * chosen without knowing the engine fails the synth or 400s there.
 */
export const TTS_INHERITABLE_VOICE_ENGINES = ['piper', 'kokoro'] as const;

// ── Gemini TTS vocabularies ──────────────────────────────────────────────────
//
// MODELS — verified through the EXACT request gemini.ts builds (`/interactions`
// with a `speech_metadata` annotation AND a `speech_config` voice), because a
// model that synthesises audio through generateContent can still 400 on every
// render through this engine. The engine always sends a speech annotation,
// because per-persona voiceStyle is sent on every turn:
//
//   gemini-3.1-flash-tts-preview  -> "Speech metadata is not supported for this model."
//   gemini-2.5-flash-preview-tts -> "Speech annotations are not supported for model"
//   gemini-2.5-pro-preview-tts   -> "Speech annotations are not supported for model"
//
// They are deliberately ABSENT rather than offered-and-broken. Unlocking them
// means the engine has to omit an empty annotation, which it cannot do while a
// persona's voiceStyle may be set — a separate decision, not a dropdown entry.
//
// VOICES — the 30 prebuilt studio voices, verified by rendering through each.
// `GET /v1beta/voices` is NOT the source: it is the Live/native-audio catalogue
// (1000 rows, 198 unique), which omits Puck/Zephyr/Kore entirely.
export const GEMINI_TTS_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
] as const;

export const GEMINI_TTS_VOICES = [
  'Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede',
  'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba',
  'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar',
  'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi',
  'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat',
] as const;

export const TTS_CLOUD_PROVIDERS = [
  'openai',
  'elevenlabs',
  'fish-audio',
  'openai-compatible',
] as const;

// Kokoro voice ids are `<lang><gender>_<name>`, e.g. bf_isabella.
export const TTS_KOKORO_VOICE_RE = /^[a-z]{2}_[a-z0-9]+$/;
// Chatterbox (and pocket-tts zero-shot cloning) voices are reference-WAV
// filenames in the shared voice folder — no path separators.
export const TTS_CHATTERBOX_VOICE_RE = /^[A-Za-z0-9_.-]{1,80}\.wav$/;
// PocketTTS built-in voice ids (alba, anna, charles, …).
export const TTS_POCKET_VOICE_RE = /^[a-z][a-z0-9_-]{0,39}$/;
// Piper voices are `.onnx` filenames in the shared voice folder.
export const TTS_PIPER_VOICE_RE = /^[A-Za-z0-9_.-]{1,100}\.onnx$/;

export const TTS_VOICE_MAX = 100;

export const TTS_GAIN_CLAMP_DB = 12;
export const TTS_SPEED_MIN = 0.5;
export const TTS_SPEED_MAX = 2.0;
export const TTS_SPEED_DEFAULT = 1.0;

/** Finite, clamped to ±TTS_GAIN_CLAMP_DB, rounded to 0.1 dB; non-finite → 0. */
export function clampTtsGain(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const c = Math.max(-TTS_GAIN_CLAMP_DB, Math.min(TTS_GAIN_CLAMP_DB, n));
  return Math.round(c * 10) / 10;
}

/** Speech-rate multiplier. Unset is unity, NOT 0 — 0 would clamp to the 0.5
 *  floor instead of meaning no change. */
export function clampTtsSpeed(v: unknown): number {
  if (v === null || v === undefined || v === '') return TTS_SPEED_DEFAULT;
  const n = Number(v);
  if (!Number.isFinite(n)) return TTS_SPEED_DEFAULT;
  const c = Math.max(TTS_SPEED_MIN, Math.min(TTS_SPEED_MAX, n));
  return Math.round(c * 20) / 20;
}

/** Bounds-clamp an effective speech rate without snapping it back to the saved
 *  controls' 0.05 grid. Products such as 0.90 engine x 1.15 persona are real
 *  1.035x rates, as are the non-grid daypart/show factors applied on air. */
export function clampEffectiveTtsSpeed(v: unknown): number {
  if (v === null || v === undefined || v === '') return TTS_SPEED_DEFAULT;
  const n = Number(v);
  if (!Number.isFinite(n)) return TTS_SPEED_DEFAULT;
  return Math.max(TTS_SPEED_MIN, Math.min(TTS_SPEED_MAX, n));
}

/** Compose the two saved speed controls for a deterministic persona preview.
 *  Live programme pacing is deliberately a separate, on-air-only factor. */
export function composeTtsControlSpeeds(engineSpeed: unknown, personaSpeed: unknown): number {
  return clampEffectiveTtsSpeed(clampTtsSpeed(engineSpeed) * clampTtsSpeed(personaSpeed));
}

export interface TtsVoiceSlot {
  engine: string;
  cloudProvider: string;
  voice: string;
  gainDb: number;
  speed: number;
}

/**
 * The strict voice slot, as a factory over the settings path prefix. `where` is
 * a parameter because the messages embed the location in their text and both
 * call sites read them as a flat toast string.
 *
 * One transform rather than a z.object because the rules are SEQUENTIAL: engine
 * decides which voice rule applies, so a voice issue must not be reported before
 * an engine issue.
 */
export function ttsVoiceSlotSchema(where: string, opts?: { allowInherit?: boolean }) {
  const allowInherit = opts?.allowInherit === true;
  const engines: readonly string[] = allowInherit ? PERSONA_TTS_ENGINES : TTS_ENGINES;
  // `.optional()` so an ABSENT block reaches the transform and is refused by the
  // engine rule below rather than by zod's generic 'expected nonoptional'.
  return z.unknown().optional().transform((raw, ctx): TtsVoiceSlot => {
    // An absent or non-object block reads as "all defaults", so a persona
    // written before this block existed still validates.
    const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

    const engine = t.engine as string;
    if (!engines.includes(engine)) {
      ctx.addIssue({
        code: 'custom',
        message: `${where}.engine must be one of: ${engines.join(', ')}`,
      });
      return z.NEVER;
    }
    const cloudProvider = t.cloudProvider as string;
    if (!(TTS_CLOUD_PROVIDERS as readonly string[]).includes(cloudProvider)) {
      ctx.addIssue({
        code: 'custom',
        message: `${where}.cloudProvider must be one of: ${TTS_CLOUD_PROVIDERS.join(', ')}`,
      });
      return z.NEVER;
    }

    // String(x ?? '') and not z.string(): a numeric voice id from an older admin
    // build has always coerced.
    let voice = String(t.voice ?? '').trim();
    const fail = (message: string) => {
      ctx.addIssue({ code: 'custom', message });
      return z.NEVER;
    };

    if (engine === 'kokoro') {
      if (!TTS_KOKORO_VOICE_RE.test(voice)) {
        return fail(
          `${where}.voice must match <lang><gender>_<name> for kokoro, e.g. bf_isabella`,
        );
      }
    } else if (engine === 'chatterbox') {
      // Empty = built-in default voice.
      if (voice && !TTS_CHATTERBOX_VOICE_RE.test(voice)) {
        return fail(
          `${where}.voice for chatterbox must be a .wav filename (no path), or empty for the default voice`,
        );
      }
    } else if (engine === 'pocket-tts') {
      // A built-in voice id OR a .wav filename for zero-shot cloning (#213).
      if (!voice) voice = 'alba';
      if (!TTS_POCKET_VOICE_RE.test(voice) && !TTS_CHATTERBOX_VOICE_RE.test(voice)) {
        return fail(
          `${where}.voice for pocket-tts must be a built-in voice id (e.g. alba) or a .wav filename`,
        );
      }
    } else if (engine === 'cloud') {
      // openai-compatible voices are server-specific; empty lets the server use
      // its own default. openai/elevenlabs both require a voice id.
      if (cloudProvider === 'openai-compatible') {
        if (voice.length > TTS_VOICE_MAX) {
          return fail(`${where}.voice must be 0-${TTS_VOICE_MAX} chars`);
        }
      } else if (voice.length < 1 || voice.length > TTS_VOICE_MAX) {
        return fail(`${where}.voice must be 1-${TTS_VOICE_MAX} chars`);
      }
    } else if (engine === 'remote' || engine === 'gemini' || engine === PERSONA_TTS_INHERIT) {
      // remote: sidecar-interpreted ids. gemini: a Google voice name, or a
      // designed/replicated `voice_…`/`voicekey_…` handle, or empty for the
      // station floor. inherit: no engine is known yet, so no per-engine rule
      // can apply (resolvePersonaVoiceSlot decides at speak time). All three
      // leave only the length cap, and empty is valid.
      if (voice.length > TTS_VOICE_MAX) {
        return fail(`${where}.voice must be 0-${TTS_VOICE_MAX} chars`);
      }
    } else {
      // piper: empty = the baked-in default; a Kokoro-shaped id is also accepted
      // (the seed roster carries one per persona, #454).
      if (
        voice &&
        !TTS_PIPER_VOICE_RE.test(voice) &&
        !TTS_KOKORO_VOICE_RE.test(voice)
      ) {
        return fail(
          `${where}.voice for piper must be an .onnx filename (no path), or empty for the default voice`,
        );
      }
    }

    return {
      engine,
      cloudProvider,
      voice,
      gainDb: clampTtsGain(t.gainDb),
      speed: clampTtsSpeed(t.speed),
    };
  });
}

/** The lenient LOAD-path twin of ttsVoiceSlotSchema: where the schema refuses,
 *  this resets to a value it accepts, so the output is always schema-valid. */
export function repairTtsVoiceSlot(raw: unknown, opts?: { allowInherit?: boolean }): TtsVoiceSlot {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const engines: readonly string[] = opts?.allowInherit === true ? PERSONA_TTS_ENGINES : TTS_ENGINES;
  // 'piper' and not PERSONA_TTS_INHERIT: an unreadable engine must land on the
  // piper floor, never on a value that re-points the persona at the station.
  const engine = engines.includes(r.engine as string)
    ? (r.engine as string)
    : 'piper';
  const cloudProvider = (TTS_CLOUD_PROVIDERS as readonly string[]).includes(
    r.cloudProvider as string,
  )
    ? (r.cloudProvider as string)
    : 'openai';
  let voice =
    typeof r.voice === 'string' && r.voice.trim()
      ? r.voice.trim().slice(0, TTS_VOICE_MAX)
      : '';

  if (engine === 'kokoro' && !TTS_KOKORO_VOICE_RE.test(voice)) voice = 'bf_isabella';
  // Invalid chatterbox filenames reset to empty, not to a Kokoro id.
  if (engine === 'chatterbox' && voice && !TTS_CHATTERBOX_VOICE_RE.test(voice)) voice = '';
  if (
    engine === 'pocket-tts' &&
    (!voice ||
      (!TTS_POCKET_VOICE_RE.test(voice) && !TTS_CHATTERBOX_VOICE_RE.test(voice)))
  ) {
    voice = 'alba';
  }
  // A Kokoro-shaped id under piper is PRESERVED, not wiped — see the schema.
  if (
    engine === 'piper' &&
    voice &&
    !TTS_PIPER_VOICE_RE.test(voice) &&
    !TTS_KOKORO_VOICE_RE.test(voice)
  ) {
    voice = '';
  }
  if (!voice && engine === 'cloud' && cloudProvider !== 'openai-compatible') voice = 'alloy';
  // The kokoro floor. PERSONA_TTS_INHERIT is excluded alongside the engines that
  // read empty as "your own default": an inherit slot has no engine yet, so
  // there is no id-space to pick a floor from.
  if (
    !voice &&
    engine !== 'cloud' &&
    engine !== 'chatterbox' &&
    engine !== 'piper' &&
    engine !== 'remote' &&
    // gemini reads a Google voice id (or empty = the station floor), so a
    // Kokoro id here would be spoken as gibberish rather than merely unused.
    engine !== 'gemini' &&
    engine !== PERSONA_TTS_INHERIT
  ) {
    voice = 'bf_isabella';
  }
  return {
    engine,
    cloudProvider,
    voice,
    gainDb: clampTtsGain(r.gainDb),
    speed: clampTtsSpeed(r.speed),
  };
}

/**
 * A persona's own RESCUE voice (#2029): the engine + voice its lines take when
 * its own engine fails, tried before the station-wide `settings.tts.fallback`.
 * Voice identity only. Credentials always come from the station's `tts.*`
 * blocks, and the persona's own `tts` is never forwarded to a rescue (#1793).
 *
 * Same shape as the station slot: no gainDb/speed (a third trim on a rescue
 * would be a level surprise nobody configured) and no `enabled` flag — null is
 * "none".
 */
export interface PersonaFallbackVoice {
  engine: string;
  cloudProvider: string;
  voice: string;
}

/** Strict `fallbackVoice`: absent/null → null, else the shared voice-slot rules
 *  WITHOUT `inherit` (a rescue cannot follow the station, the same rule as
 *  `tts.fallback`), projected to engine + provider + voice. */
const personaFallbackVoice = z
  .unknown()
  .optional()
  .transform((raw, ctx): PersonaFallbackVoice | null => {
    if (raw == null) return null;
    // An absent provider reads as 'openai' only where it is unused (every
    // engine but cloud), so `{engine: 'gemini', voice: 'Kore'}` saves. A cloud
    // rescue must name its provider: defaulting it would quietly point an
    // ElevenLabs station's rescue at OpenAI.
    const r = (typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const parsed = ttsVoiceSlotSchema('fallbackVoice').safeParse(
      r.engine === 'cloud' ? r : { ...r, cloudProvider: r.cloudProvider ?? 'openai' },
    );
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: 'custom', message: issue.message });
      }
      return z.NEVER;
    }
    const { engine, cloudProvider, voice } = parsed.data;
    return { engine, cloudProvider, voice };
  });

/** The lenient LOAD-path twin: anything the strict field refuses becomes null.
 *  Deliberately NOT repaired onto a piper/kokoro floor — inventing a rescue
 *  voice the operator never chose is worse than having none. */
export function repairPersonaFallbackVoice(raw: unknown): PersonaFallbackVoice | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = personaFallbackVoice.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

// Explicit null reads as "absent" on every OPTIONAL field; zod's `.default()`
// fires only on undefined.
const personaNullToUndefined = (v: unknown) => (v == null ? undefined : v);

// `String(x ?? '').trim()` + a length check, NOT z.string(): a numeric or
// boolean value stringifies (a persona named `123` saves). The message names its
// own field because it is also the flat `error` a 400 carries.
//
// The `.optional()` is load-bearing on every z.unknown() field here: zod 4 reads
// a bare z.unknown() inside z.object as a REQUIRED key and refuses an absent one
// before the transform runs, so an omitted tagline or dial would fail.
function personaCoercedText(field: string, min: number, max: number) {
  return z.unknown().optional().transform((raw, ctx) => {
    const v = String(raw ?? '').trim();
    if (v.length < min || v.length > max) {
      ctx.addIssue({ code: 'custom', message: `${field} must be ${min}-${max} chars` });
      return z.NEVER;
    }
    return v;
  });
}

export interface PersonaParsed {
  id?: string;
  name: string;
  tagline: string;
  frequency: string;
  scriptLength: string;
  identMode: 'improvise' | 'verbatim';
  identLines: string[];
  djMode: boolean;
  linkStyle: string;
  humour: number;
  localColour: number;
  warmth: number;
  soul: string;
  musicLean: string;
  language: string;
  voiceStyle: string;
  alsoSpeaks: string;
  avatar: string;
  tts: TtsVoiceSlot;
  fallbackVoice: PersonaFallbackVoice | null;
  skills: string[] | null;
  tags: string[];
}

// Array or comma string, trimmed + lowercased, empties dropped — the same two
// wire shapes the skill and show tag fields accept.
function personaTagList(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  return list.map((s) => String(s ?? '').trim().toLowerCase()).filter(Boolean);
}

/**
 * Organisation only — tags steer nothing on air and are not published publicly.
 * A bad tag is REFUSED, unlike the sibling `skills` list: a tag is typed by hand
 * in the editor, so losing one silently is the operator's input vanishing.
 * repairPersonaTags below is the lenient load-path twin.
 */
const personaTags = z
  .union([z.null(), z.array(z.unknown()), z.string()])
  .optional()
  .transform((v) => (v == null ? [] : personaTagList(v)))
  .check((c) => {
    for (const tag of c.value) {
      if (!PERSONA_TAG_RE.test(tag)) {
        c.issues.push({
          code: 'custom',
          input: c.value,
          message: `invalid tag "${tag}" — lowercase slugs (a-z, 0-9, hyphens), max ${PERSONA_TAG_MAX} chars`,
        });
      }
    }
    if (new Set(c.value).size > TAGS_PER_PERSONA_LIMIT) {
      c.issues.push({
        code: 'custom',
        input: c.value,
        message: `tags must be at most ${TAGS_PER_PERSONA_LIMIT} entries`,
      });
    }
  })
  .transform((toks) => [...new Set(toks)]);

// `id` is optional and a malformed one is DROPPED, not refused: it is what every
// show's personaId, guest list and activePersonaId point at, so refusing one bad
// id in a backup would refuse the whole roster. resolvePersonaIds mints a
// replacement. Field ORDER matters — zod reports issues in declaration order.
export const personaSchema = z
  .object({
    name: personaCoercedText('name', 1, PERSONA_NAME_MAX),
    soul: personaCoercedText('soul', 1, PERSONA_SOUL_MAX),
    // A private, music-specific editorial preference. It never changes the
    // presenter's voice and never overrides show filters or safety policy.
    musicLean: personaCoercedText('musicLean', 0, PERSONA_MUSIC_LEAN_MAX),
    tagline: personaCoercedText('tagline', 0, PERSONA_TAGLINE_MAX),
    // Optional free text. Absent/empty → '' (English, no directive injected).
    // Unlike name/soul this REFUSES a non-string instead of coercing.
    language: z.preprocess(
      personaNullToUndefined,
      z
        .string({ error: 'language must be a string' })
        .trim()
        .max(PERSONA_LANGUAGE_MAX, `language must be 0-${PERSONA_LANGUAGE_MAX} chars`)
        .default(''),
    ),
    voiceStyle: z.preprocess(
      personaNullToUndefined,
      z.string({ error: 'voiceStyle must be a string' }).trim()
        .max(PERSONA_VOICE_STYLE_MAX, `voiceStyle must be 0-${PERSONA_VOICE_STYLE_MAX} chars`)
        .default(''),
    ),
    // Languages a multilingual DJ mixes INTO `language`, comma-separated.
    // '' = one language. Read only by settings/persona.ts personaLanguages.
    alsoSpeaks: z.preprocess(
      personaNullToUndefined,
      z
        .string({ error: 'alsoSpeaks must be a string' })
        .trim()
        .max(PERSONA_LANGUAGE_MAX, `alsoSpeaks must be 0-${PERSONA_LANGUAGE_MAX} chars`)
        .default(''),
    ),
    frequency: z.enum(PERSONA_FREQUENCIES, {
      error: `frequency must be one of: ${PERSONA_FREQUENCIES.join(', ')}`,
    }),
    scriptLength: z.preprocess(
      personaNullToUndefined,
      z
        .enum(PERSONA_SCRIPT_LENGTHS, {
          error: `scriptLength must be one of: ${PERSONA_SCRIPT_LENGTHS.join(', ')}`,
        })
        .default('concise'),
    ),
    identMode: z.preprocess(
      personaNullToUndefined,
      z.enum(PERSONA_IDENT_MODES, {
        error: `identMode must be one of: ${PERSONA_IDENT_MODES.join(', ')}`,
      }).default('improvise'),
    ),
    identLines: z.preprocess(
      personaNullToUndefined,
      z.array(z.string({ error: 'identLines must contain strings' }), {
        error: 'identLines must be an array of strings',
      })
        .transform(items => items.map(line => line.trim()).filter(Boolean))
        .refine(items => items.length <= PERSONA_IDENT_LINES_LIMIT,
          `identLines must be at most ${PERSONA_IDENT_LINES_LIMIT} lines`)
        .refine(items => items.every(line => line.length <= PERSONA_IDENT_LINE_MAX),
          `identLines must be at most ${PERSONA_IDENT_LINE_MAX} chars per line`)
        .default([]),
    ),
    // Absent → false. Present must be a real boolean (unlike a show's `=== true`
    // booleans): the strict path has always refused a non-boolean here.
    djMode: z.preprocess(
      personaNullToUndefined,
      z.boolean({ error: 'djMode must be a boolean' }).default(false),
    ),
    linkStyle: z.preprocess(
      personaNullToUndefined,
      z
        .enum(PERSONA_LINK_STYLES, {
          error: `linkStyle must be one of: ${PERSONA_LINK_STYLES.join(', ')}`,
        })
        .default('natural'),
    ),
    // An absent dial reads as neutral (clampPersonaDial of undefined).
    humour: z.unknown().optional().transform(clampPersonaDial),
    localColour: z.unknown().optional().transform(clampPersonaDial),
    warmth: z.unknown().optional().transform(clampPersonaDial),
    // A bare basename, never a path; the upload route is the only file writer.
    avatar: z.preprocess(
      (v) => (v == null || v === '' ? undefined : v),
      z
        .unknown()
        .transform((raw, ctx) => {
          const a = String(raw).trim();
          if (!PERSONA_AVATAR_FILENAME_RE.test(a)) {
            ctx.addIssue({
              code: 'custom',
              message: 'avatar must be a basename like <id>.png|jpg|jpeg|webp',
            });
            return z.NEVER;
          }
          return a;
        })
        .optional()
        .transform((v) => v ?? ''),
    ),
    tts: ttsVoiceSlotSchema('tts', { allowInherit: true }),
    fallbackVoice: personaFallbackVoice,
    // Absent → null ("all skills", the legacy default).
    skills: z.preprocess(
      personaNullToUndefined,
      z
        .array(z.unknown(), { error: 'skills must be an array of skill names' })
        .max(PERSONA_SKILLS_LIMIT, `skills must be at most ${PERSONA_SKILLS_LIMIT} entries`)
        .transform((items) => {
          // A malformed entry is DROPPED, not refused: skills is a subscription
          // resolved against the live catalogue, so a bad entry is inert, and a
          // backup can legitimately carry one (#917).
          const seen = new Set<string>();
          const out: string[] = [];
          for (const s of items) {
            const v = String(s ?? '').trim();
            if (!PERSONA_SKILL_SLUG_RE.test(v)) continue;
            if (seen.has(v)) continue;
            seen.add(v);
            out.push(v);
          }
          return out;
        })
        .nullable()
        .default(null),
    ),
    // Declared after skills and emitted last below, so issue order and persisted
    // key order are unchanged.
    tags: personaTags,
    id: z.preprocess(
      // A malformed id reads as absent so resolvePersonaIds mints one.
      (v) => (typeof v === 'string' && PERSONA_ID_RE.test(v) ? v : undefined),
      z.string().optional(),
    ),
  })
  // The persisted key order, which fixtures and the backup diff rely on.
  .transform(
    (p): PersonaParsed => ({
      id: p.id,
      name: p.name,
      tagline: p.tagline,
      frequency: p.frequency,
      scriptLength: p.scriptLength,
      identMode: p.identMode,
      identLines: p.identLines,
      djMode: p.djMode,
      linkStyle: p.linkStyle,
      humour: p.humour,
      localColour: p.localColour,
      warmth: p.warmth,
      soul: p.soul,
      musicLean: p.musicLean,
      language: p.language,
      voiceStyle: p.voiceStyle,
      alsoSpeaks: p.alsoSpeaks,
      avatar: p.avatar,
      tts: p.tts,
      fallbackVoice: p.fallbackVoice,
      skills: p.skills,
      tags: p.tags,
    }),
  );

/** The whole roster. The floor is 1, not 0 — a station with no persona has no
 *  one to speak, and settings.load() falls back to the seeded roster. */
export const personasSchema = z
  .array(personaSchema, { error: `personas must be an array of 1-${PERSONA_LIMIT} entries` })
  .min(1, `personas must be an array of 1-${PERSONA_LIMIT} entries`)
  .max(PERSONA_LIMIT, `personas must be an array of 1-${PERSONA_LIMIT} entries`);

/**
 * Every per-field repair the LOAD path applies before parsing. `undefined` lets
 * the schema's own default apply; each repair lands on a value the strict path
 * accepts, and the schema is still run on the result. A row that cannot be
 * repaired (no name, no soul) fails the parse and the caller drops it.
 *
 * `skillRenames` travels as plain data (zod-only module); the browser passes {}.
 */
export function repairPersonaForLoad(
  raw: Record<string, unknown>,
  skillRenames: Record<string, string> = {},
): Record<string, unknown> {
  return {
    ...raw,
    id: typeof raw.id === 'string' && PERSONA_ID_RE.test(raw.id) ? raw.id : undefined,
    name: typeof raw.name === 'string' ? raw.name.trim().slice(0, PERSONA_NAME_MAX) : undefined,
    soul: typeof raw.soul === 'string' ? raw.soul.trim().slice(0, PERSONA_SOUL_MAX) : undefined,
    musicLean: typeof raw.musicLean === 'string'
      ? raw.musicLean.trim().slice(0, PERSONA_MUSIC_LEAN_MAX)
      : '',
    tagline:
      typeof raw.tagline === 'string' ? raw.tagline.trim().slice(0, PERSONA_TAGLINE_MAX) : '',
    language:
      typeof raw.language === 'string'
        ? raw.language.trim().slice(0, PERSONA_LANGUAGE_MAX)
        : undefined,
    voiceStyle: typeof raw.voiceStyle === 'string'
      ? raw.voiceStyle.trim().slice(0, PERSONA_VOICE_STYLE_MAX)
      : undefined,
    alsoSpeaks:
      typeof raw.alsoSpeaks === 'string'
        ? raw.alsoSpeaks.trim().slice(0, PERSONA_LANGUAGE_MAX)
        : undefined,
    frequency: (PERSONA_FREQUENCIES as readonly string[]).includes(raw.frequency as string)
      ? raw.frequency
      : 'moderate',
    scriptLength: (PERSONA_SCRIPT_LENGTHS as readonly string[]).includes(
      raw.scriptLength as string,
    )
      ? raw.scriptLength
      : undefined,
    identMode: (PERSONA_IDENT_MODES as readonly string[]).includes(raw.identMode as string)
      ? raw.identMode
      : undefined,
    identLines: Array.isArray(raw.identLines)
      ? raw.identLines.filter((line): line is string => typeof line === 'string')
          .map(line => line.trim().slice(0, PERSONA_IDENT_LINE_MAX)).filter(Boolean)
          .slice(0, PERSONA_IDENT_LINES_LIMIT)
      : undefined,
    djMode: raw.djMode === true ? true : undefined,
    linkStyle: (PERSONA_LINK_STYLES as readonly string[]).includes(raw.linkStyle as string)
      ? raw.linkStyle
      : undefined,
    avatar:
      typeof raw.avatar === 'string' && PERSONA_AVATAR_FILENAME_RE.test(raw.avatar.trim())
        ? raw.avatar.trim()
        : undefined,
    tts: repairTtsVoiceSlot(raw.tts, { allowInherit: true }),
    fallbackVoice: repairPersonaFallbackVoice(raw.fallbackVoice),
    // Non-array → undefined → the schema's null default ("all skills"). Renames
    // are applied here, not in the schema: a rename migrates stored data rather
    // than stating a rule a submitted value must satisfy.
    skills: Array.isArray(raw.skills)
      ? raw.skills
          .filter((s): s is string => typeof s === 'string')
          .map((s) => skillRenames[s.trim()] || s.trim())
          .filter((s) => PERSONA_SKILL_SLUG_RE.test(s))
          .slice(0, PERSONA_SKILLS_LIMIT)
      : undefined,
    tags: repairPersonaTags(raw.tags),
  };
}

/** Tags, repaired: lowercased, invalid dropped, deduped, capped. The cap applies
 *  AFTER the validity filter so junk does not spend the real tags' budget. */
export function repairPersonaTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().toLowerCase();
    if (!PERSONA_TAG_RE.test(tag) || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= TAGS_PER_PERSONA_LIMIT) break;
  }
  return out;
}

export const DJ_PROMPT_LIMIT = 20;
export const DJ_PROMPT_NAME_MAX = 60;
export const DJ_PROMPT_TEXT_MIN = 50;
export const DJ_PROMPT_TEXT_MAX = 4000;
/** Every prompt template must address the persona by name. */
export const DJ_PROMPT_PLACEHOLDER = '{name}';

export interface DjPromptParsed {
  id?: string;
  name: string;
  text: string;
}

export const djPromptSchema = z
  .object({
    name: personaCoercedText('name', 1, DJ_PROMPT_NAME_MAX),
    text: z.unknown().optional().transform((raw, ctx) => {
      const v = String(raw ?? '').trim();
      if (v.length < DJ_PROMPT_TEXT_MIN || v.length > DJ_PROMPT_TEXT_MAX) {
        ctx.addIssue({
          code: 'custom',
          message: `text must be ${DJ_PROMPT_TEXT_MIN}-${DJ_PROMPT_TEXT_MAX} chars`,
        });
        return z.NEVER;
      }
      if (!v.includes(DJ_PROMPT_PLACEHOLDER)) {
        ctx.addIssue({
          code: 'custom',
          message: `text must contain the ${DJ_PROMPT_PLACEHOLDER} placeholder`,
        });
        return z.NEVER;
      }
      return v;
    }),
    id: z.preprocess(
      (v) => (typeof v === 'string' && PERSONA_ID_RE.test(v) ? v : undefined),
      z.string().optional(),
    ),
  })
  .transform((p): DjPromptParsed => ({ id: p.id, name: p.name, text: p.text }));

export const djPromptsSchema = z
  .array(djPromptSchema, {
    error: `djPrompts must be an array of 0-${DJ_PROMPT_LIMIT} entries`,
  })
  .max(DJ_PROMPT_LIMIT, `djPrompts must be an array of 0-${DJ_PROMPT_LIMIT} entries`);

/**
 * The LOAD path's repair for one prompt entry. Only `name` is repairable — the
 * text IS the entry, so an unrenderable one drops the row. `fallbackName` comes
 * from the caller: it numbers by SURVIVING row, which this module cannot know.
 */
export function repairDjPromptForLoad(
  raw: Record<string, unknown>,
  fallbackName: string,
): Record<string, unknown> {
  const name =
    (typeof raw.name === 'string' ? raw.name.trim().slice(0, DJ_PROMPT_NAME_MAX) : '') ||
    fallbackName;
  return {
    ...raw,
    id: typeof raw.id === 'string' && PERSONA_ID_RE.test(raw.id) ? raw.id : undefined,
    name,
  };
}

/**
 * Personas that will NOT speak through the station voice `{engine, provider}` —
 * what the admin TTS voice page warns about under a DJ Brain studio voice, and
 * its one-click fix patches to 'inherit'. A persona already on `inherit` is
 * never listed.
 *
 * `provider` matters: the four cloud providers share one dispatcher but are
 * independent targets, so cloud/openai does not follow an openai-compatible
 * station voice. Omit it to compare on engine alone.
 */
export function personasPinningOtherEngine(
  personas:
    | Array<{
        id?: unknown;
        name?: unknown;
        tts?: { engine?: unknown; cloudProvider?: unknown } | null;
      }>
    | null
    | undefined,
  engine: string,
  provider?: string,
): Array<{ id: string; name: string; engine: string }> {
  if (!Array.isArray(personas)) return [];
  return personas
    .filter((p) => {
      const e = p?.tts?.engine;
      if (typeof e !== 'string' || e === PERSONA_TTS_INHERIT) return false;
      if (e !== engine) return true;
      // Same engine: only a cloud slot can still miss, and only when the caller
      // named the provider it means.
      if (e !== 'cloud' || !provider) return false;
      return p?.tts?.cloudProvider !== provider;
    })
    .map((p) => {
      const e = String(p.tts?.engine ?? '');
      const cp = p.tts?.cloudProvider;
      return {
        id: String(p.id ?? ''),
        name: String(p.name ?? p.id ?? ''),
        // A cloud pin is only meaningful with its provider.
        engine: e === 'cloud' && typeof cp === 'string' && cp ? `${e} / ${cp}` : e,
      };
    });
}

/** The slice of `settings.tts` the resolution depends on. */
export interface StationVoiceDefaults {
  /** settings.tts.defaultEngine — the engine an inherit slot resolves to. */
  defaultEngine?: unknown;
  /** settings.tts.cloud — provider + voice used when that engine is 'cloud'. */
  cloud?: { provider?: unknown; voice?: unknown } | null;
}

const CARRIES_VOICE: readonly string[] = TTS_INHERITABLE_VOICE_ENGINES;

/** Resolve a persona voice slot against the station defaults. Unchanged unless
 *  the engine is the inherit sentinel; null in is null out, so callers can pass
 *  whatever djPersonaTts() gave them. */
export function resolvePersonaVoiceSlot(
  slot: Partial<TtsVoiceSlot> | null | undefined,
  station: StationVoiceDefaults | null | undefined,
): TtsVoiceSlot | null | undefined {
  if (!slot) return slot as null | undefined;
  if (slot.engine !== PERSONA_TTS_INHERIT) return slot as TtsVoiceSlot;

  // 'piper' is the same floor settings.load() coerces an unreadable
  // defaultEngine to, so a broken settings file still resolves to an engine.
  const engine =
    typeof station?.defaultEngine === 'string' && station.defaultEngine
      ? station.defaultEngine
      : 'piper';

  // Per-persona dials, not per-engine: they survive resolution untouched.
  const gainDb = typeof slot.gainDb === 'number' ? slot.gainDb : 0;
  const speed = typeof slot.speed === 'number' ? slot.speed : 1;

  if (engine === 'cloud') {
    const cloud = station?.cloud || {};
    return {
      engine,
      // The station's provider AND voice: an inherit slot never named a cloud
      // provider, and its own voice belongs to another id-space.
      cloudProvider: typeof cloud.provider === 'string' && cloud.provider ? cloud.provider : 'openai',
      voice: typeof cloud.voice === 'string' ? cloud.voice : '',
      gainDb,
      speed,
    };
  }

  return {
    engine,
    // Carried through so a later reroute onto `cloud` still has a provider to
    // check keys against; only read while the engine IS cloud.
    cloudProvider:
      typeof slot.cloudProvider === 'string' && slot.cloudProvider ? slot.cloudProvider : 'openai',
    // Only piper/kokoro share the seed roster's id-space; elsewhere '' is the
    // engine's own default.
    voice: CARRIES_VOICE.includes(engine) && typeof slot.voice === 'string' ? slot.voice : '',
    gainDb,
    speed,
  };
}

// ─── from controller/src/schemas/playback-failures.ts ────────────────────

// Preserve the historical reader's repair rules for missing or unsafe metadata.
// Never retain URLs, annotated URIs, absolute paths or unrecognised fields.
const playbackFailureScalarSchema = z.unknown().optional().transform((value): string | null => {
  if (typeof value !== 'string' || /(?:\w+:\/\/|^\/|^[A-Za-z]:\\|^annotate:)/.test(value)) return null;
  return value.slice(0, 500);
});

export const playbackFailureIdentitySchema = z.object({
  attemptId: playbackFailureScalarSchema.pipe(z.string().min(1)),
  sourceTrackId: playbackFailureScalarSchema,
  title: playbackFailureScalarSchema,
  artist: playbackFailureScalarSchema,
  album: playbackFailureScalarSchema,
  source: z.enum(['ai', 'request', 'operator']),
});

export const playbackFailureSchema = playbackFailureIdentitySchema.extend({
  t: z.string().refine(value => Number.isFinite(Date.parse(value)))
    .transform(value => new Date(value).toISOString()),
  stage: z.literal('fetch'),
  reason: z.literal('source-resolution-failed'),
});

export const playbackFailureEventSchema = playbackFailureSchema.extend({
  type: z.literal('track.failed'),
});

export const playbackFailureHistorySchema = z.object({
  failures: z.array(playbackFailureSchema),
  retentionDays: z.number(),
  truncated: z.boolean(),
  warnings: z.array(z.string()),
});

export type PlaybackFailure = z.output<typeof playbackFailureSchema>;
export type PlaybackFailureInput = Pick<PlaybackFailure, 'attemptId' | 'source'>
  & Partial<Pick<PlaybackFailure, 'sourceTrackId' | 'title' | 'artist' | 'album'>>;
export type PlaybackFailureHistory = z.output<typeof playbackFailureHistorySchema>;

// ─── from controller/src/schemas/playlist-cursor.ts ──────────────────────

// Play in order (show.playlistInOrder): where each show's walk through its
// anchor playlist has got to. Persisted to state/playlist-cursors.json by
// music/playlist-cursors.ts; the walk itself is music/playlist-order.ts.
//
// The cursor names the LAST PICKED anchor track, never the next one, so an edit
// to the playlist between airings resolves against what actually went out: the
// walk finds that track again and steps past it.
export const playlistCursorSchema = z.object({
  // The anchor this position belongs to (playlistIds, in order). A different
  // anchor restarts the walk at the top.
  sig: z.string().max(2000),
  // Slot of the last pick in the merged anchor list.
  index: z.number().int().min(0),
  lastId: z.string().max(256),
  // title|artist — what finds the last pick again after a Navidrome id
  // rotation, which no remap hook reaches.
  lastKey: z.string().max(1000),
  // ISO time of the pick. Diagnostics only.
  at: z.string().max(64),
});

// Keyed by show id. Bounded because a show deletion has no cleanup hook — the
// store prunes unknown ids on write, and the cap is the backstop.
export const PLAYLIST_CURSOR_STORE_MAX = 500;

export const playlistCursorStoreSchema = z.object({
  version: z.literal(1),
  cursors: z.record(z.string().min(1).max(64), playlistCursorSchema)
    .refine(c => Object.keys(c).length <= PLAYLIST_CURSOR_STORE_MAX, `at most ${PLAYLIST_CURSOR_STORE_MAX} cursors`),
});

export type PlaylistCursor = z.output<typeof playlistCursorSchema>;

// ─── from controller/src/schemas/playlist.ts ─────────────────────────────

// Shared playlist schemas — the request bodies of the /playlists routes and
// the recipe shape behind sync-enabled playlists, executed on BOTH sides. The
// controller runs them at the route boundary (middleware/validate.ts) and in
// the recipe store's lenient read; the browser runs the mirrored copy
// (web/lib/schemas.generated.ts) for the builder's Generate/Save gates.
//
// HARD RULE: this file may import ONLY from 'zod'. It is copied verbatim into
// the web bundle. Enforced by controller/eslint.config.mjs and gen-schemas.ts.
//
// THE STRICT/LENIENT SPLIT LIVES INSIDE THIS MODULE. Playlists have no
// settings.update() chokepoint and no validate*Strict/normalize* pair, so the
// two postures are expressed here directly: **the knobs never throw, the
// request wrappers do.** A knob is a preference the engine has always clamped
// (targetCount) or ignored (a garbage mood), so failing a body over one would
// be a regression for anyone driving the API — and the same knob/recipe shape
// is run by the recipe-store read, where a throw wedges sync on boot. What
// rejects is the operator's input being WRONG: a save with no name, an append
// with no ids, a patch that changes nothing, a generate with nothing to
// generate from.

// A playlist the station keeps itself (controller music/station-playlists.ts),
// told from the music server's by its id alone. Longer than any router plugin's
// id prefix may be (router host/ids.ts), so no source can publish one.
export const STATION_PLAYLIST_PREFIX = 'station_';
export function isStationPlaylistId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(STATION_PLAYLIST_PREFIX);
}
/** Where a new playlist is kept. */
export const PLAYLIST_STORES = ['station', 'server'] as const;
export type PlaylistStore = (typeof PLAYLIST_STORES)[number];

export const playlistGenerationResultSchema = z.object({
  tracks: z.array(z.object({
    id: z.string(),
    title: z.string(),
    artist: z.string(),
    album: z.string(),
    durationSec: z.number(),
    year: z.number().nullable(),
    genre: z.string().nullable(),
    energy: z.string().nullable(),
    moods: z.array(z.string()),
    instrumental: z.boolean().nullable(),
    // Optional: a controller from before the deck showed tempo and key sends
    // neither, and the web must still read its answer mid-upgrade.
    bpm: z.number().nullable().optional(),
    key: z.string().nullable().optional(),
  })),
  name: z.string().optional(),
  description: z.string().optional(),
  degraded: z.boolean(),
  reasons: z.array(z.string()),
  poolSize: z.number(),
  usedFallback: z.boolean(),
});

export const playlistGenerationStartSchema = z.object({ jobId: z.string().min(1) });

export const playlistGenerationPollSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('running') }),
  z.object({ status: z.literal('error'), error: z.string().optional() }),
  z.object({ status: z.literal('done'), result: playlistGenerationResultSchema }),
]);

export type PlaylistGenerationResult = z.infer<typeof playlistGenerationResultSchema>;

// The one cap a playlist name gets. It exists so an API caller can't store a
// name the library list then has to render; the save modal's input runs the
// same rule as an inline error rather than a silent maxLength truncation.
export const PLAYLIST_NAME_MAX = 120;

// The description saved as the Navidrome playlist's comment. Lenient like the
// knobs: the curator writes it, so a long one is cut, never refused.
export const PLAYLIST_COMMENT_MAX = 500;

// How many new tracks one sync may append, and how many past syncs a recipe
// remembers. A cap outside the range reads as absent (the stored one stands).
export const PLAYLIST_SYNC_CAP_MAX = 100;
export const PLAYLIST_SYNC_HISTORY_MAX = 12;

// The most tracks one flow read scores or arranges. A longer deck is read up
// to here: the arrange walk is n², on the controller's only thread.
export const PLAYLIST_FLOW_MAX = 1000;

// Explicit null reads as absent — the hand-rolled readers these replace used
// `typeof v === 'string' ? v : undefined`, so null has always meant "not set".
// (Named per-module: the mirror is one flat file.)
const playlistText = z.unknown().optional().transform((v) => (typeof v === 'string' ? v : undefined));

// A trimmed id list. NEVER throws: a non-array reads as empty (the old
// parseIds behaviour), non-string entries are dropped. Deliberately UNCAPPED —
// the builder's deck can hold a playlist LOADED from Navidrome, and refusing
// to re-save what the server already holds would be a new failure the
// hand-rolled reader never had.
const playlistIdList = z.unknown().optional().transform((v): string[] => {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is string => typeof x === 'string' && Boolean(x.trim()))
    .map((x) => x.trim());
});

// Knobs and sources pass through as-is (object → itself, anything else → {}).
// Two deliberate non-rules:
//   - No `.default()` on targetCount (or any knob): playlist-gen reads
//     `targetCount ?? (targetMinutes ? … : DEFAULT)`, so a schema default here
//     would silently retire targetMinutes.
//   - `energies` is NOT validated against SHOW_ENERGY: a mirrored module may
//     not import another mirrored module, and re-declaring the tuple would be
//     the exact drift this conversion removes — so the values stay free text
//     here (the engine ignores unknown ones) and the WEB reads SHOW_ENERGY out
//     of the flat mirror for its chips.
const playlistLooseRecord = z.unknown().optional().transform((v): Record<string, unknown> =>
  (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}));

// Non-object bodies read as {} so the wrappers' own refusals (not a type
// error) answer an empty POST.
const playlistBody = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/**
 * "Is there anything to generate FROM?" — the ONE intent rule, shared by the
 * generate schema's refinement below AND the builder's Generate button (which
 * needs the answer before a request exists, so a refinement alone could not
 * retire the hand copy). The two copies it replaces had already diverged: the
 * route counted `knobs.eras?.length`, so an era window with both ends open was
 * intent server-side and not client-side. The unified rule: a window counts
 * only when it carries at least one real bound.
 */
export function playlistHasIntent(input: {
  prompt?: unknown;
  seedTrackIds?: unknown;
  seedArtist?: unknown;
  knobs?: unknown;
  sources?: unknown;
}): boolean {
  const knobs = (input?.knobs && typeof input.knobs === 'object'
    ? input.knobs
    : {}) as Record<string, unknown>;
  const sources = (input?.sources && typeof input.sources === 'object'
    ? input.sources
    : {}) as Record<string, unknown>;
  const filled = (v: unknown) => Array.isArray(v) && v.length > 0;
  const erasWithBounds = Array.isArray(knobs.eras)
    && knobs.eras.some((w) => {
      const win = w as { fromYear?: unknown; toYear?: unknown } | null;
      return win && typeof win === 'object' && (win.fromYear != null || win.toYear != null);
    });
  return Boolean(
    (typeof input?.prompt === 'string' && input.prompt.trim())
    || filled(input?.seedTrackIds)
    || (typeof input?.seedArtist === 'string' && input.seedArtist.trim())
    || sources.recentlyAdded
    || filled(knobs.moods)
    || filled(knobs.genres)
    || filled(knobs.artists)
    || filled(knobs.energies)
    || erasWithBounds
    || knobs.minBpm
    || knobs.maxBpm
    || knobs.instrumentalOnly,
  );
}

// The recipe behind a sync-enabled playlist — the same shape /generate takes,
// minus excludeTrackIds. Every field is lenient (see the header): this schema
// is also what the recipe-store read runs, and it must never throw.
export const playlistRecipeSchema = z.preprocess(
  playlistBody,
  z.object({
    prompt: playlistText,
    seedTrackIds: playlistIdList,
    seedArtist: playlistText,
    knobs: playlistLooseRecord,
    sources: playlistLooseRecord,
  }),
);
export type PlaylistRecipeParsed = z.output<typeof playlistRecipeSchema>;

// POST /playlists/generate and .../generate/jobs — an unsaved candidate list.
export const playlistGenerateSchema = z.preprocess(
  playlistBody,
  z
    .object({
      prompt: playlistText,
      seedTrackIds: playlistIdList,
      seedArtist: playlistText,
      knobs: playlistLooseRecord,
      sources: playlistLooseRecord,
      excludeTrackIds: playlistIdList,
    })
    .refine(playlistHasIntent, 'give a prompt, seeds, a source, or at least one knob to generate from'),
);

// POST /playlists — create, or overwrite when playlistId is present.
export const playlistSaveSchema = z.preprocess(
  playlistBody,
  z.object({
    name: z
      .string({ error: 'name is required' })
      .trim()
      .min(1, 'name is required')
      .max(PLAYLIST_NAME_MAX, `name must be 1-${PLAYLIST_NAME_MAX} chars`),
    songIds: playlistIdList,
    playlistId: z.unknown().optional().transform((v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)),
    // Read on a create only: an existing playlist stays where it is. Absent (or
    // anything else) leaves the choice to the station.
    store: z.unknown().optional().transform((v): PlaylistStore | undefined =>
      PLAYLIST_STORES.find((s) => s === v)),
    keepInSync: z.unknown().optional().transform((v) => v === true),
    recipe: playlistRecipeSchema,
    // All three are optional and lenient: a caller from before they existed
    // sends none, and saves exactly as it did.
    comment: z.unknown().optional().transform((v) =>
      (typeof v === 'string' ? v.trim().slice(0, PLAYLIST_COMMENT_MAX) : undefined)),
    public: z.unknown().optional().transform((v) => (typeof v === 'boolean' ? v : undefined)),
    perSyncCap: z.unknown().optional().transform((v) =>
      (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= PLAYLIST_SYNC_CAP_MAX ? (v as number) : undefined)),
  }),
);

// POST /playlists/flow — the seams of a deck in the order given, or in a
// better-flowing one when `arrange` is set. The ids are the deck's, duplicates
// included, so the answer speaks in positions.
export const playlistFlowSchema = z.preprocess(
  playlistBody,
  z.object({
    songIds: playlistIdList.refine((ids) => ids.length > 0, 'songIds is required'),
    arrange: z.unknown().optional().transform((v) => v === true),
    arc: playlistText,
  }),
);

// POST /playlists/similar — stand-ins for one deck track.
export const playlistSimilarSchema = z.preprocess(
  playlistBody,
  z.object({
    trackId: z.string({ error: 'trackId is required' }).trim().min(1, 'trackId is required').max(200),
    // The track the stand-in would follow, so each one says how it mixes in.
    afterId: z.unknown().optional().transform((v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)),
    excludeTrackIds: playlistIdList,
  }),
);

// POST /playlists/match — how many library tracks the recipe's own filters
// leave. Knobs only, lenient as everywhere.
export const playlistMatchSchema = z.preprocess(
  playlistBody,
  z.object({ knobs: playlistLooseRecord }),
);

// POST /playlists/:id/tracks — append.
export const playlistAppendSchema = z.preprocess(
  playlistBody,
  z.object({
    songIds: playlistIdList.refine((ids) => ids.length > 0, 'songIds is required'),
  }),
);

// PATCH /playlists/:id — rename / visibility. A patch that changes nothing is
// the operator's input being wrong, so it rejects.
//
// A non-string `name` reads as ABSENT rather than as a type error, which is
// what the hand-rolled reader did and is deliberately preserved: `{name: 42,
// public: true}` flips the visibility and drops the rename silently. Worth
// knowing before relying on the opposite — the only caller is the admin row
// editor, which cannot produce a non-string, so tightening it would buy a rule
// nothing can trip while changing an API answer somebody may depend on.
export const playlistPatchSchema = z.preprocess(
  playlistBody,
  z
    .object({
      name: z
        .unknown()
        .optional()
        .transform((v) => (typeof v === 'string' ? v.trim() : undefined))
        .refine((v) => v === undefined || v.length > 0, 'name cannot be empty')
        .refine(
          (v) => v === undefined || v.length <= PLAYLIST_NAME_MAX,
          `name must be 1-${PLAYLIST_NAME_MAX} chars`,
        ),
      public: z.unknown().optional().transform((v) => (typeof v === 'boolean' ? v : undefined)),
    })
    .check((c) => {
      if (c.value.name === undefined && c.value.public === undefined) {
        c.issues.push({
          code: 'custom',
          input: c.value,
          message: 'nothing to update — send name and/or public',
        });
      }
    }),
);

// DELETE /playlists/:id/tracks — remove by position.
export const playlistRemoveTracksSchema = z.preprocess(
  playlistBody,
  z.object({
    indexes: z
      .unknown()
      .optional()
      .transform((v): number[] =>
        (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && (n as number) >= 0) : []))
      .refine((xs) => xs.length > 0, 'indexes is required'),
  }),
);

/**
 * Lenient repair for one stored recipe-store row (state/playlist-recipes.json,
 * read at boot and by every sync). A row is DROPPED when it has no identity
 * (no playlistId) or no recipe at all; every other field is REPAIRED — the
 * store read used to keep any row carrying a string playlistId and nothing
 * else, so a hand-edited entry missing its `recipe` reached syncRecipe and
 * threw on `entry.recipe.prompt`, turning "Sync now" into a 500.
 *
 * WHY A MISSING RECIPE DROPS RATHER THAN REPAIRS. An empty recipe is not a
 * neutral value for this shape: buildCandidatePool reads an absent knob as NO
 * FILTER, not as "match nothing", so `{seedTrackIds: [], knobs: {}, sources:
 * {}}` is a recipe that matches the whole library. Repairing to it would turn
 * a loud 500 into a quiet wrong result — syncRecipe would append perSyncCap
 * arbitrary tracks added since createdAt, answer `{added: 25}` as success, and
 * recordSync would persist the invented recipe. That also runs unattended via
 * syncAllAfterTag() after every tagging pass. Dropping keeps the never-throws
 * property without inventing intent the operator never expressed.
 */
export function normalizeRecipeRow(raw: unknown): {
  playlistId: string;
  name: string;
  recipe: PlaylistRecipeParsed;
  perSyncCap: number;
  createdAt: string;
  lastSyncedAt: string | null;
  lastResult: { added: number; at: string } | null;
  history: Array<{ added: number; at: string }>;
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.playlistId !== 'string' || !r.playlistId.trim()) return null;
  if (!r.recipe || typeof r.recipe !== 'object' || Array.isArray(r.recipe)) return null;
  const lastResult = r.lastResult && typeof r.lastResult === 'object'
    && Number.isInteger((r.lastResult as Record<string, unknown>).added)
    && typeof (r.lastResult as Record<string, unknown>).at === 'string'
    ? { added: (r.lastResult as { added: number }).added, at: (r.lastResult as { at: string }).at }
    : null;
  return {
    playlistId: r.playlistId,
    name: typeof r.name === 'string' ? r.name : '',
    // Never throws: every field of the recipe schema is a lenient coercer.
    recipe: playlistRecipeSchema.parse(r.recipe),
    perSyncCap: Number.isInteger(r.perSyncCap) && (r.perSyncCap as number) > 0 ? (r.perSyncCap as number) : 25,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date().toISOString(),
    lastSyncedAt: typeof r.lastSyncedAt === 'string' ? r.lastSyncedAt : null,
    lastResult,
    // Past syncs, newest first. A row from before the history reads as none.
    history: (Array.isArray(r.history) ? r.history : [])
      .filter((h): h is { added: number; at: string } =>
        !!h && typeof h === 'object' && Number.isInteger((h as { added?: unknown }).added)
        && typeof (h as { at?: unknown }).at === 'string')
      .map((h) => ({ added: h.added, at: h.at }))
      .slice(0, PLAYLIST_SYNC_HISTORY_MAX),
  };
}

// ─── from controller/src/schemas/providers.ts ────────────────────────────

// The LLM provider catalogue: one record per provider, data only. Everything
// that lists providers derives from it: the controller's LLM_PROVIDERS and
// EMBEDDING_PROVIDERS (so GET /settings, the pickers and every "must be one of"
// error keep this order), the secrets allowlist and its env flags, a
// fixed-endpoint gateway's apiKeyEnv, the web's labels, key hints and
// embedding suggestions, and the CLI wizard's options (embedded at build time
// by cli/scripts/embed-assets.ts, because the wizard runs before any controller
// exists). Behaviour does NOT live here: a provider's quirks are a capability
// descriptor in llm/internal/provider/capabilities.ts, and a fixed-endpoint
// gateway names one of its shared reasoning rules rather than carrying code.
//
// Mirrored to web/lib/schemas.generated.ts by `npm run gen:schemas`, so it
// imports nothing. Pinned by scripts/provider-catalogue.test.ts.

// The picker's three groups, in display order.
export const PROVIDER_GROUPS = ['network', 'vendor', 'gateway'] as const;
export type ProviderGroup = (typeof PROVIDER_GROUPS)[number];

// The reasoning rules in capabilities.ts a fixed-endpoint gateway can pick.
export type GatewayReasoningRule = 'openaiModels' | 'noneWhenOff' | 'vendorRouted' | 'openaiModelsElseNone';

export interface LlmProviderEntry {
  id: string;
  // Short card name, and the longer descriptor for dropdowns and banners.
  label: string;
  longLabel: string;
  // One line under the card name: what the operator is choosing.
  blurb: string;
  // network: runs on a box the operator owns. vendor: one model maker's own
  // API. gateway: one key in front of many vendors.
  group: ProviderGroup;
  // The key-status badge: local needs no key, self-hosted takes an optional
  // bearer, cloud needs envVar.
  kind: 'local' | 'self-hosted' | 'cloud';
  // Env var the key lives in (state/secrets.env); cloud providers only.
  envVar?: string;
  // Key-field placeholder in the admin UI.
  keyPlaceholder?: string;
  // A model id the CLI shows as a placeholder; never a default.
  exampleModel?: string;
  // The CLI wizard's option; a cloud option's hint is `needs <envVar>`.
  cliLabel: string;
  cliHint?: string;
  // An OpenAI-compatible service at a fixed base URL, reached through
  // createOpenAI like a self-hosted server. Such a gateway takes the one
  // generic path through the registry, the embedding builder, the model
  // lister, the onboarding test and the admin key probe, and its key is read at
  // construction (capabilities apiKeyEnv), so envVar is required.
  openaiCompatible?: { baseUrl: string; reasoning: GatewayReasoningRule };
  // Present when the provider serves text embeddings. defaultModel is what an
  // empty model field resolves to; suggestions fill the admin model picker.
  embedding?: { defaultModel: string; suggestions?: readonly { id: string; dim: number }[] };
  // The provider's key in models.dev's price catalogue, for the Stats cost
  // estimate (stats.ts), where it differs from `id`.
  modelsDevId?: string;
}

const OPENAI_EMBEDDING_MODELS = [
  { id: 'text-embedding-3-small', dim: 1536 },
  { id: 'text-embedding-3-large', dim: 3072 },
] as const;

const VENDOR_PREFIXED_OPENAI_EMBEDDING_MODELS = [
  { id: 'openai/text-embedding-3-small', dim: 1536 },
  { id: 'openai/text-embedding-3-large', dim: 3072 },
] as const;

export const LLM_PROVIDER_CATALOG: readonly LlmProviderEntry[] = [
  {
    id: 'ollama', label: 'Ollama', longLabel: 'Ollama (local/cloud)', blurb: 'Homelab box · no key',
    group: 'network', kind: 'local',
    cliLabel: 'Ollama — local homelab', cliHint: 'no API key — point at your homelab box',
    // Ollama wants the short tag, not an HF/locca repo id (those 404). dim is
    // shown so an already-tagged library can be matched.
    embedding: {
      defaultModel: 'nomic-embed-text',
      suggestions: [
        { id: 'nomic-embed-text', dim: 768 },
        { id: 'mxbai-embed-large', dim: 1024 },
        { id: 'bge-m3', dim: 1024 },
        { id: 'all-minilm', dim: 384 },
      ],
    },
  },
  {
    id: 'openai-compatible', label: 'OpenAI-compatible', longLabel: 'OpenAI-compatible (llama.cpp, vLLM, LM Studio)',
    blurb: 'llama.cpp · vLLM · LM Studio', group: 'network', kind: 'self-hosted',
    exampleModel: 'qwen3',
    cliLabel: 'OpenAI-compatible — self-hosted', cliHint: 'llama.cpp, vLLM, LM Studio — your own server URL',
    embedding: { defaultModel: 'text-embedding-3-small' },
  },
  {
    id: 'locca', label: 'locca', longLabel: 'locca (local llama.cpp, host)', blurb: 'Local llama.cpp · no key',
    group: 'network', kind: 'local',
    exampleModel: 'qwen3',
    cliLabel: 'locca — local llama.cpp', cliHint: 'no API key — defaults to the host locca server',
    embedding: { defaultModel: 'nomic-embed-text' },
  },
  {
    id: 'openrouter', label: 'OpenRouter', longLabel: 'OpenRouter (multi-vendor aggregator)', blurb: 'Multi-vendor aggregator',
    group: 'gateway', kind: 'cloud', envVar: 'OPENROUTER_API_KEY', keyPlaceholder: 'sk-or-v1-...',
    exampleModel: 'anthropic/claude-sonnet-4-5', cliLabel: 'OpenRouter — multi-vendor',
    embedding: { defaultModel: 'openai/text-embedding-3-small', suggestions: VENDOR_PREFIXED_OPENAI_EMBEDDING_MODELS },
  },
  {
    id: 'requesty', label: 'Requesty', longLabel: 'Requesty (multi-vendor aggregator)', blurb: 'Multi-vendor aggregator',
    group: 'gateway', kind: 'cloud', envVar: 'REQUESTY_API_KEY', keyPlaceholder: 'Requesty API key',
    exampleModel: 'openai/gpt-4o-mini', cliLabel: 'Requesty — multi-vendor',
    openaiCompatible: { baseUrl: 'https://router.requesty.ai/v1', reasoning: 'noneWhenOff' },
    embedding: { defaultModel: 'openai/text-embedding-3-small', suggestions: VENDOR_PREFIXED_OPENAI_EMBEDDING_MODELS },
  },
  {
    // Bare ids from many vendors (gpt-5.4-mini, claude-haiku-5.5,
    // deepseek-v4.1-flash), not `vendor/model`: OpenAI's own rule for OpenAI
    // ids (dotted GPT-5s reject 'minimal', #2097), 'none' when off for the
    // rest, or a thinking-by-default model (DeepSeek) thinks with reasoning off.
    // GET /models answers a bad or missing bearer with 401 invalid_api_key.
    id: 'cheaperinference', label: 'Cheaper Inference', longLabel: 'Cheaper Inference (multi-vendor aggregator)',
    blurb: 'Multi-vendor aggregator',
    group: 'gateway', kind: 'cloud', envVar: 'CHEAPER_INFERENCE_API_KEY', keyPlaceholder: 'Cheaper Inference API key',
    exampleModel: 'gpt-5.4-mini', cliLabel: 'Cheaper Inference — multi-vendor',
    openaiCompatible: { baseUrl: 'https://api.cheaperinference.com/v1', reasoning: 'openaiModelsElseNone' },
    embedding: { defaultModel: 'text-embedding-3-small', suggestions: OPENAI_EMBEDDING_MODELS },
  },
  {
    id: 'anthropic', label: 'Anthropic', longLabel: 'Anthropic (Claude)', blurb: 'Claude · cloud',
    group: 'vendor', kind: 'cloud', envVar: 'ANTHROPIC_API_KEY', keyPlaceholder: 'sk-ant-...',
    exampleModel: 'claude-sonnet-4-5', cliLabel: 'Anthropic — Claude',
  },
  {
    id: 'openai', label: 'OpenAI', longLabel: 'OpenAI (GPT)', blurb: 'GPT · cloud',
    group: 'vendor', kind: 'cloud', envVar: 'OPENAI_API_KEY', keyPlaceholder: 'sk-...',
    exampleModel: 'gpt-4o-mini', cliLabel: 'OpenAI — GPT',
    embedding: { defaultModel: 'text-embedding-3-small', suggestions: OPENAI_EMBEDDING_MODELS },
  },
  {
    id: 'google', label: 'Google', longLabel: 'Google (Gemini)', blurb: 'Gemini · cloud',
    group: 'vendor', kind: 'cloud', envVar: 'GOOGLE_GENERATIVE_AI_API_KEY', keyPlaceholder: 'AIza...',
    exampleModel: 'gemini-2.5-flash', cliLabel: 'Google — Gemini',
    embedding: { defaultModel: 'text-embedding-004', suggestions: [{ id: 'text-embedding-004', dim: 768 }] },
  },
  {
    id: 'deepseek', label: 'DeepSeek', longLabel: 'DeepSeek', blurb: 'Chat & reasoner · cloud',
    group: 'vendor', kind: 'cloud', envVar: 'DEEPSEEK_API_KEY', keyPlaceholder: 'sk-...',
    exampleModel: 'deepseek-chat', cliLabel: 'DeepSeek',
  },
  {
    id: 'gateway', label: 'AI Gateway', longLabel: 'Vercel AI Gateway (multi-vendor aggregator)', blurb: 'Vercel · multi-vendor',
    group: 'gateway', kind: 'cloud', envVar: 'AI_GATEWAY_API_KEY', keyPlaceholder: 'gateway API key',
    exampleModel: 'anthropic/claude-sonnet-4-5', cliLabel: 'Vercel AI Gateway — multi-vendor',
    modelsDevId: 'vercel',
  },
];

export const LLM_PROVIDER_IDS: readonly string[] = LLM_PROVIDER_CATALOG.map((p) => p.id);

// The embedding-capable subset, in catalogue order.
export const EMBEDDING_PROVIDER_IDS: readonly string[] = LLM_PROVIDER_CATALOG
  .filter((p) => p.embedding)
  .map((p) => p.id);

// Every LLM provider key the secrets file may hold, in catalogue order.
export const LLM_KEY_ENV_VARS: readonly string[] = LLM_PROVIDER_CATALOG
  .flatMap((p) => (p.envVar ? [p.envVar] : []));

export function llmProviderEntry(id: string | undefined): LlmProviderEntry | undefined {
  return LLM_PROVIDER_CATALOG.find((p) => p.id === id);
}

export type OpenAICompatibleGateway = LlmProviderEntry & {
  envVar: string;
  openaiCompatible: NonNullable<LlmProviderEntry['openaiCompatible']>;
};

// The catalogue entry when `id` is a fixed-endpoint OpenAI-compatible gateway.
export function openaiCompatibleGateway(id: string | undefined): OpenAICompatibleGateway | undefined {
  const p = llmProviderEntry(id);
  return p?.openaiCompatible && p.envVar ? (p as OpenAICompatibleGateway) : undefined;
}

export const OPENAI_COMPATIBLE_GATEWAYS: readonly OpenAICompatibleGateway[] = LLM_PROVIDER_CATALOG
  .flatMap((p) => {
    const gw = openaiCompatibleGateway(p.id);
    return gw ? [gw] : [];
  });

// ─── from controller/src/schemas/queue-edit.ts ───────────────────────────

// Queue editing (S2, subwave-pro#26): play next, move, clear upcoming. Every
// edit names the queue revision it was read at (`expectRev`), and the station
// refuses a stale one with 409 `queue-changed` and the order as it is now, so
// a console never moves the wrong row. The rules are broadcast/queue-edit-
// policy.ts; this file is only the shapes.
//
// Zod only: mirrored into the web bundle.

/** Where a row goes. `next`: to the front (after the one row already on its
 *  way to air, if there is one). `up`/`down`: one place. A number: that index
 *  in the upcoming list, 0 first. */
export const QUEUE_MOVE_STEPS = ['next', 'up', 'down'] as const;
export type QueueMoveStep = (typeof QUEUE_MOVE_STEPS)[number];

const qidField = z.string({ error: 'qid is required' }).trim().min(1, 'qid is required').max(64, 'qid is too long');
const revField = z.string({ error: 'expectRev is required' }).trim().min(1, 'expectRev is required').max(64, 'expectRev is too long');

/** POST /dj/queue/move. */
export const queueMoveBodySchema = z.object({
  qid: qidField,
  to: z.union([
    z.enum(QUEUE_MOVE_STEPS),
    z.number().int().min(0, 'to must be 0 or more'),
  ], { error: "to must be 'next', 'up', 'down' or an index" }),
  expectRev: revField,
});
export type QueueMoveBody = z.infer<typeof queueMoveBodySchema>;

/** POST /dj/queue/clear. */
export const queueClearBodySchema = z.object({
  expectRev: revField,
});
export type QueueClearBody = z.infer<typeof queueClearBodySchema>;

/** Why an edit changed nothing (the `reason` of its refusal).
 *
 *   * `queue-changed`: the queue is not the one `expectRev` was read from.
 *     The answer carries the order now.
 *   * `not-queued`: no upcoming row has that qid (it aired or was removed).
 *   * `committed`: the row the mixer takes next has left its queue on its
 *     way to air, and this edit would move it or put a row ahead of it.
 *     Only ever that one row: nothing goes ahead of it until it airs.
 *   * `break-armed`: a pause-and-talk break is queued in the mixer ahead of the
 *     row, and the break cannot be taken back with it.
 *   * `ai-pick`: in Auto, the AI's own picks keep their places; the operator's
 *     rows and listener requests move around them.
 *   * `out-of-range`: up from the top, down from the bottom, or an index past
 *     the end.
 *   * `mixer-busy`: the station was handing a track to the mixer for longer
 *     than an edit waits, or the mixer would not give back a row behind the
 *     one it takes next just then. Nothing moved; try again in a moment.
 */
export const QUEUE_EDIT_REFUSALS = [
  'queue-changed', 'not-queued', 'committed', 'break-armed', 'ai-pick', 'out-of-range', 'mixer-busy',
] as const;
export type QueueEditRefusal = (typeof QUEUE_EDIT_REFUSALS)[number];

/** Why Clear upcoming left a row in place. `committed`: the row the mixer
 *  takes next, already on its way to air. `mixer-refused`: a row behind it
 *  the mixer would not give back just then. `break-armed`: a pause-and-talk
 *  break is in the mixer ahead of it, and its silence cannot be taken back. */
export const QUEUE_CLEAR_KEPT_REASONS = ['committed', 'listener-request', 'mixer-refused', 'break-armed'] as const;
export type QueueClearKeptReason = (typeof QUEUE_CLEAR_KEPT_REASONS)[number];

// ─── from controller/src/schemas/reasoning.ts ────────────────────────────

// The reasoning level an LLM leg can ask for while `llm.reasoning` is on
// (#2296), and the one predicate that says which legs can express a level.
// Both sides read this: the controller's capability descriptors
// (llm/internal/provider/capabilities.ts) and the admin form's picker, through
// the web/lib/schemas.generated.ts mirror, so the picker is shown exactly where
// the controller would send the level. Mirrored by `npm run gen:schemas`, so it
// imports nothing.
//
// 'default' is today's "On": what the call sends is decided by the descriptor
// alone, as before the field existed, on every provider but one. The
// announced exception (#2357) is a native-Anthropic, manual-thinking Claude
// model, whose Default is a fixed MANUAL_THINKING_DEFAULT_BUDGET rather than
// the SDK's medium. A second announced upgrade change (#2450) is to reasoning
// off, not Default: a Gemini id behind a hosted OpenAI-compatible proxy now
// sends 'none' ('low' on the generations that cannot stop thinking) where it
// sent nothing, unless the leg's Request parameters set the thinking.
// A third announced change (#2555) is to reasoning off and forced calls on
// Requesty: they send 'none' where they sent 'minimal', which Requesty's
// router refused with a 400 for every model id. A fourth (#2564) is also to
// reasoning off: a non-OpenAI id on Cheaper Inference now sends 'none' where
// it sent nothing (still nothing for Gemini 3+ and Gemma). A level is only
// ever read while reasoning is on, and only on a leg reasoningEffortOffered()
// accepts; anywhere else it is kept in settings but sends nothing, so a saved
// level survives a provider switch and back.

export const REASONING_EFFORTS = ['default', 'low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export function isReasoningEffort(v: unknown): v is ReasoningEffort {
  return typeof v === 'string' && (REASONING_EFFORTS as readonly string[]).includes(v);
}

/** Stored value → a level. Absent or unknown is 'default' (today's "On"). */
export function normalizeReasoningEffort(v: unknown): ReasoningEffort {
  return isReasoningEffort(v) ? v : 'default';
}

// Fixed thinking budgets for a manual-thinking Claude model (below), per level.
// The SDK's own levels are a share of the model's max output (medium is 19,200
// tokens on a 64k model, 9,600 on Opus 4/4.1) — far beyond a ~150-token DJ
// line — so a level the operator picks is a small fixed budget instead
// (LiteLLM uses the same scale).
export const MANUAL_THINKING_BUDGETS = { low: 1024, medium: 2048, high: 4096 } as const;

// What 'default' sends on a manual-thinking Claude model: Low's budget, the
// API minimum. Until #2357 Default kept the SDK's medium (above); lowering it
// is an announced exception to "an upgrade is byte-identical" (root
// CLAUDE.md), applying to a stored "On" from before the field too.
export const MANUAL_THINKING_DEFAULT_BUDGET = MANUAL_THINKING_BUDGETS.low;

// A Claude model id, served only by Anthropic or a proxy/gateway in front of it.
const CLAUDE_MODEL_RE = /(?:^|\/)claude-/i;
export function claudeModelId(modelId: unknown): boolean {
  return CLAUDE_MODEL_RE.test(String(modelId || ''));
}

// A Gemini model id (never Gemma), served by Google or a proxy/gateway in front of it.
const GEMINI_MODEL_RE = /(?:^|\/)gemini-/i;
export function geminiModelId(modelId: unknown): boolean {
  return GEMINI_MODEL_RE.test(String(modelId || ''));
}

// Gemma has no thinking mode; any reasoning field 400s it (#1044).
const GEMMA_MODEL_RE = /(^|\/)gemma-/i;
export function gemmaModelId(modelId: unknown): boolean {
  return GEMMA_MODEL_RE.test(String(modelId || ''));
}

// Any OpenAI model id, bare (gpt-4o, gpt-5.4-mini, o3, chatgpt-4o-latest,
// codex-mini-latest), on a gateway that serves several vendors' bare ids.
const OPENAI_MODEL_RE = /^(?:gpt-|o\d|chatgpt-|codex-)/i;
export function openaiModelId(modelId: unknown): boolean {
  return OPENAI_MODEL_RE.test(String(modelId || ''));
}

// OpenAI ids that take reasoning_effort; gpt-4-class models 400 on any effort.
const OPENAI_REASONING_MODEL_RE = /^(o\d|gpt-5)/i;
export function openaiReasoningModelId(modelId: unknown): boolean {
  return OPENAI_REASONING_MODEL_RE.test(String(modelId || ''));
}

/**
 * The SDK's max output for a Claude id that thinks on a manual budget
 * (`supportsAdaptiveThinking: false` in @ai-sdk/anthropic's
 * getModelCapabilities), or null for an adaptive id. Mirrors the SDK's checks
 * in its order, so an id it treats as adaptive is never sent a budget (4.7+
 * answer one with a 400), and any unknown `claude-*` id counts as adaptive, as
 * the SDK does. A non-Claude id is null.
 */
export function manualThinkingClaudeMaxOutput(modelId: unknown): number | null {
  const id = String(modelId || '');
  if (!id.includes('claude-')) return null;
  if (/claude-(?:sonnet-5|opus-5|fable-5|opus-4-8|opus-4-7|sonnet-4-6|opus-4-6)/.test(id)) return null;
  if (/claude-(?:sonnet-4-5|opus-4-5|haiku-4-5)/.test(id)) return 64000;
  if (id.includes('claude-opus-4-1')) return 32000;
  if (/claude-sonnet-4(?:-|@)/.test(id)) return 64000;
  if (/claude-opus-4(?:-|@)/.test(id)) return 32000;
  if (id.includes('claude-3-haiku')) return 4096;
  if (/claude-(?:instant(?:-|$)|v?2(?=$|[-.:])|3(?=$|[-.]))/.test(id)) return 4096;
  return null;
}

export function manualThinkingClaudeModel(modelId: unknown): boolean {
  return manualThinkingClaudeMaxOutput(modelId) != null;
}

/**
 * The thinking budget 'default' sends on a manual-thinking Claude model
 * (MANUAL_THINKING_DEFAULT_BUDGET), for the picker's hint. null for any other
 * id, where Default sends no budget of SUB/WAVE's own.
 */
export function manualThinkingDefaultBudget(modelId: unknown): number | null {
  return manualThinkingClaudeModel(modelId) ? MANUAL_THINKING_DEFAULT_BUDGET : null;
}

export interface ReasoningEffortLeg {
  provider?: unknown;
  model?: unknown;
  compatibleMode?: unknown;
}

/**
 * True when this leg can send a reasoning level, so the picker is shown and
 * the descriptor reads it. `gatewayRule` is the catalogue's reasoning rule for
 * a fixed-endpoint OpenAI-compatible gateway (Requesty and the like), looked up
 * by the caller, since this module imports nothing.
 *
 * Not offered, where there is no portable level: Ollama (a level string 400s
 * boolean-only models), local OpenAI-compatible and locca (llama.cpp/vLLM read
 * chat_template_kwargs), a hosted OpenAI-compatible server that isn't a Claude
 * or Gemini proxy (its own thinking fields go in Request parameters, #2355), Gemma, and
 * gpt-4-class OpenAI ids.
 */
export function reasoningEffortOffered(leg: ReasoningEffortLeg | null | undefined, gatewayRule?: string): boolean {
  const provider = String(leg?.provider || '');
  const model = leg?.model;
  switch (provider) {
    case 'anthropic':
    case 'deepseek':
    case 'openrouter':
      return true;
    case 'openai':
      return openaiReasoningModelId(model);
    case 'google':
    case 'gateway':
      return !gemmaModelId(model);
    case 'openai-compatible':
      return leg?.compatibleMode === 'hosted' && (claudeModelId(model) || geminiModelId(model));
    case 'ollama':
    case 'locca':
      return false;
    default:
      if (gatewayRule === 'openaiModels') return openaiReasoningModelId(model);
      if (gatewayRule === 'noneWhenOff') return true;
      if (gatewayRule === 'openaiModelsElseNone') return openaiModelId(model) ? openaiReasoningModelId(model) : !gemmaModelId(model);
      if (gatewayRule === 'vendorRouted') return !gemmaModelId(model);
      return false;
  }
}

// ─── from controller/src/schemas/replaced-answer.ts ──────────────────────

// The operator's answer to a replaced-file hold (music/replaced-file-policy.ts),
// as POST /library/reconcile and POST /tag-library take it in `confirmReplaced`
// and `acceptReplaced` (#2549): `true` answers every candidate, and 'size' or
// 'time' names the signal that found them. A named answer is about both signals:
// `confirmReplaced: 'size'` clears the size candidates and accepts the
// change-time ones, which is the same answer as `acceptReplaced: 'time'`. The
// policy turns it into one verdict per signal (replacedSignalVerdicts).
//
// Lenient on purpose, like the `=== true` it replaces: a value that is not one of
// these is no answer, never a 400, so a typo leaves the walk held (the safe
// side: nothing is cleared or accepted that the operator did not name).

/** The two signals that find a file replaced at the same path: its size, and Navidrome's change time. */
export const REPLACED_SIGNALS = ['size', 'time'] as const;
export type ReplacedSignal = (typeof REPLACED_SIGNALS)[number];

export const replacedAnswerSchema = z.union([z.literal(true), z.enum(REPLACED_SIGNALS)]);
export type ReplacedAnswerValue = z.infer<typeof replacedAnswerSchema>;

/** A request body's value, or undefined for anything that is not an answer. */
export function parseReplacedAnswer(raw: unknown): ReplacedAnswerValue | undefined {
  const parsed = replacedAnswerSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

// ─── from controller/src/schemas/request.ts ──────────────────────────────

// Shared listener-request schema — POST /request's `{ text, name }`. Run at the
// route boundary and once in PlayerCore's submitRequest, the chokepoint every
// skin's box goes through. The on-air safety pipeline (injection stripping,
// opener cuts, reserved-name screening, 'anon' fallback) is NOT here: that is
// util/request-guard.ts, which repairs rather than refuses.

// One figure for the route, the guard and the browser; request-guard's NAME_MAX
// is an alias of this.
export const REQUEST_TEXT_MAX = 280;
export const REQUEST_NAME_MAX = 40;
export const DEDICATION_TARGET_MAX = 60;

// Explicit null reads as absent. (Named per-module: the mirror is one flat file.)
const requestNullToUndefined = (v: unknown) => (v == null ? undefined : v);

// Messages are listener-facing and stand alone without a field prefix, so this
// schema MUST be mounted through middleware/validate.ts's validatePublicBody —
// the ordinary validateBody prefixes the dotted path onto every one of them.
export const listenerRequestSchema = z.object({
  text: z
    .string({ error: 'Empty request' })
    .trim()
    .min(1, 'Empty request')
    .max(REQUEST_TEXT_MAX, `Keep it under ${REQUEST_TEXT_MAX} characters.`)
    .refine(
      text => text.normalize('NFKC').length <= REQUEST_TEXT_MAX,
      `Keep it under ${REQUEST_TEXT_MAX} characters.`,
    ),
  // Optional, but refused rather than sliced; no `.catch()` (it cannot tell a
  // wrong type from a too-long value). Reserved names are the guard's business.
  name: z.preprocess(
    requestNullToUndefined,
    z
      .string({ error: 'Names must be plain text.' })
      .trim()
      .max(REQUEST_NAME_MAX, `Keep the name under ${REQUEST_NAME_MAX} characters.`)
      .default(''),
  ),
});

export const listenerDedicationSchema = z.object({
  target: z
    .string({ error: 'Tell me who the dedication is for.' })
    .trim()
    .min(1, 'Tell me who the dedication is for.')
    .max(DEDICATION_TARGET_MAX, `Keep the dedication under ${DEDICATION_TARGET_MAX} characters.`),
  locale: z.enum(['en-US', 'en-IN', 'hi-IN']).default('en-IN'),
});

// ─── from controller/src/schemas/schedule.ts ─────────────────────────────

// Shared schedule schema — the weekly grid and the timed takeover (#930). Run
// by validateScheduleStrict / validateScheduleOverrideStrict, the lenient load
// path, the PUT /schedule + POST /schedule/override middleware, and the
// mirrored browser copy.
//
// A FACTORY, like shows: a slot either names a real show or names nothing, and
// `showIds: null` means "this caller cannot check that rule". Three postures:
//
//   strict  (update())      showIds = live roster → unknown id THROWS
//   lenient (load)          showIds = live roster → repaired away before parsing
//   route   (PUT /schedule) showIds = null        → shape only; ids resolved
//                                                   afterwards by
//                                                   resolveScheduleSlots, which
//                                                   DROPS and COUNTS
//
// The third posture must not become a schema rule: the panel can hold a
// locally-added show the operator has not saved yet, so the route answers 200
// with a `dropped` count.

// 0 (Sunday) .. 6 (Saturday), matching JS Date.getDay(); 24 hours per day.
export const SCHEDULE_DAYS = 7;
export const SCHEDULE_HOURS = 24;

// Bounds for POST /schedule/override's `minutes`: long enough for an all-day
// takeover, short enough that a forgotten pin cannot shadow the grid for days.
export const OVERRIDE_MIN_MINUTES = 15;
export const OVERRIDE_MAX_MINUTES = 720;

/** A blank 7-day x 24-hour grid. Each value is an array[24] of showId|null. */
export function emptyWeek(): ScheduleWeek {
  const week: ScheduleWeek = {};
  for (let d = 0; d < SCHEDULE_DAYS; d++) week[d] = Array(SCHEDULE_HOURS).fill(null);
  return week;
}

export type ScheduleWeek = Record<number, Array<string | null>>;

export interface ScheduleSchemaContext {
  /** The show ids a slot may name, or null when this caller cannot check (the
   *  shape is still checked and ids are taken on trust). */
  showIds: string[] | null;
}

// A show id, or any of the three ways "nothing" has been written to
// settings.json (null, undefined, empty string).
const scheduleSlotSchema = z
  .union([z.string(), z.null()], { error: 'must be a show id or null' })
  .optional();

// Exactly 24 entries when the day is present at all. An absent or null day is a
// blank day, not an error, so a partial grid still loads.
const scheduleDaySchema = z
  .array(scheduleSlotSchema)
  .length(SCHEDULE_HOURS, `must be an array of exactly ${SCHEDULE_HOURS} entries`)
  .nullish();

// The grid is persisted as an object keyed "0".."6". An ARRAY of seven days is
// still accepted because it always loaded; z.object rejects arrays outright.
function toScheduleWeekRecord(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  const out: Record<string, unknown> = {};
  raw.slice(0, SCHEDULE_DAYS).forEach((day, i) => {
    out[i] = day;
  });
  return out;
}

type ParsedWeek = Record<number, Array<string | null | undefined> | null | undefined>;

function toScheduleWeek(parsed: unknown): ScheduleWeek {
  const src = parsed as ParsedWeek;
  const week = emptyWeek();
  for (let d = 0; d < SCHEDULE_DAYS; d++) {
    const day = src[d];
    if (!day) continue;
    for (let h = 0; h < SCHEDULE_HOURS; h++) {
      const v = day[h];
      week[d]![h] = typeof v === 'string' && v !== '' ? v : null;
    }
  }
  return week;
}

export function scheduleSchema(ctx: ScheduleSchemaContext) {
  return z
    .preprocess(
      toScheduleWeekRecord,
      z.object(
        {
          0: scheduleDaySchema,
          1: scheduleDaySchema,
          2: scheduleDaySchema,
          3: scheduleDaySchema,
          4: scheduleDaySchema,
          5: scheduleDaySchema,
          6: scheduleDaySchema,
        },
        { error: 'must be an object keyed 0-6' },
      ),
    )
    // Cross-slot rather than per-slot so the issue path is the real coordinate
    // (`schedule.3.14`) an operator needs to find the cell.
    .check((c) => {
      if (!ctx.showIds) return;
      const ids = new Set(ctx.showIds);
      const week = c.value as ParsedWeek;
      for (let d = 0; d < SCHEDULE_DAYS; d++) {
        const day = week[d];
        if (!day) continue;
        for (let h = 0; h < SCHEDULE_HOURS; h++) {
          const v = day[h];
          if (typeof v === 'string' && v !== '' && !ids.has(v)) {
            c.issues.push({
              code: 'custom',
              input: v,
              path: [d, h],
              message: 'references an unknown show',
            });
          }
        }
      }
    })
    .transform(toScheduleWeek);
}

/**
 * PUT /schedule's body — the bare grid, or one wrapped in `{ schedule }`; both
 * spellings are accepted. Ids are NOT checked here (see the header): the route
 * resolves them with resolveScheduleSlots and reports a count. A day present but
 * not exactly 24 entries is rejected rather than padded.
 */
export const scheduleSaveSchema = z.preprocess((raw) => {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'schedule' in raw) {
    return (raw as { schedule: unknown }).schedule;
  }
  return raw;
}, scheduleSchema({ showIds: null }));

/**
 * Resolve a shape-valid grid against the live roster, dropping and COUNTING
 * slots naming a show that is not persisted. Deliberately not a schema rule:
 * the editor can hold a locally-added show, so PUT /schedule answers 200.
 */
export function resolveScheduleSlots(
  week: ScheduleWeek,
  showIds: string[],
): { schedule: ScheduleWeek; dropped: number } {
  const ids = new Set(showIds);
  const schedule = emptyWeek();
  let dropped = 0;
  for (let d = 0; d < SCHEDULE_DAYS; d++) {
    for (let h = 0; h < SCHEDULE_HOURS; h++) {
      const v = week[d]?.[h] ?? null;
      if (!v) continue;
      if (ids.has(v)) schedule[d]![h] = v;
      else dropped++;
    }
  }
  return { schedule, dropped };
}

/** The load path's repair: everything unrecognised becomes an empty slot. Lives
 *  beside the rule it repairs against, and lands on a value the strict path
 *  accepts (the schema is still run on the result). */
export function repairScheduleForLoad(raw: unknown, showIds: string[]): ScheduleWeek {
  const week = emptyWeek();
  const src = toScheduleWeekRecord(raw);
  if (!src || typeof src !== 'object') return week;
  const ids = new Set(showIds);
  const days = src as Record<number, unknown>;
  for (let d = 0; d < SCHEDULE_DAYS; d++) {
    const day = days[d];
    if (!Array.isArray(day)) continue;
    for (let h = 0; h < SCHEDULE_HOURS; h++) {
      const v = day[h];
      if (typeof v === 'string' && ids.has(v)) week[d]![h] = v;
    }
  }
  return week;
}

/**
 * A bounded takeover target. `showId: null` means Default programming; an
 * outer `scheduleOverride: null` means there is no takeover at all.
 */
export interface ScheduleOverride {
  showId: string | null;
  startedAt: number;
  expiresAt: number;
}

/**
 * The takeover target, read in ONE place — never inline a `showId` test. It is
 * three-way: a show, explicit `null` for Default programming (#1507), or
 * neither, and a target naming nothing real VOIDS the takeover. Both obvious
 * inline spellings get that third case wrong.
 *
 * Deliberately loose in their parameter, so a request body and an admin form's
 * submitted values can ask the same way a stored override does.
 */
export function takeoverShowId(ov: { showId?: unknown } | null | undefined): string | null {
  const id = ov?.showId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/** True while `ov` is an explicit Default programming takeover (#1507). */
export function isDefaultTakeover(ov: { showId?: unknown } | null | undefined): boolean {
  return !!ov && ov.showId === null;
}

export interface ScheduleOverrideContext {
  /** Show ids a string target may name, or null when this caller cannot check. */
  showIds: string[] | null;
  /** Epoch-ms "now", or null to not judge expiry. Only the LOAD path passes a
   *  clock: a window that merely ran out is not update()'s input being wrong,
   *  and throwing there would fail an unrelated settings save. */
  now: number | null;
}

export function scheduleOverrideSchema(ctx: ScheduleOverrideContext) {
  return z
    .object(
      {
        // `.nullable()` rather than a union: null is the Default programming
        // target, and the string's own message is the actionable one.
        showId: z.string({ error: 'must be a show id' }).min(1, 'must be a show id').nullable(),
        startedAt: z.number({ error: 'must be an epoch-ms number' }).finite('must be an epoch-ms number'),
        expiresAt: z.number({ error: 'must be an epoch-ms number' }).finite('must be an epoch-ms number'),
      },
      // Explicit, and phrased WITHOUT the key: every caller roots this schema at
      // 'scheduleOverride', so self-naming would double it.
      { error: 'must be an object' },
    )
    .check((c) => {
      const { startedAt, expiresAt } = c.value;
      const showId = takeoverShowId(c.value);
      if (showId && ctx.showIds && !ctx.showIds.includes(showId)) {
        c.issues.push({
          code: 'custom',
          input: showId,
          path: ['showId'],
          message: 'references an unknown show',
        });
      }
      if (startedAt >= expiresAt) {
        c.issues.push({
          code: 'custom',
          input: expiresAt,
          path: ['expiresAt'],
          message: 'must be after startedAt',
        });
      } else if (expiresAt - startedAt > OVERRIDE_MAX_MINUTES * 60_000) {
        c.issues.push({
          code: 'custom',
          input: expiresAt,
          path: ['expiresAt'],
          message: `window must be at most ${OVERRIDE_MAX_MINUTES} minutes`,
        });
      }
      if (ctx.now !== null && expiresAt <= ctx.now) {
        c.issues.push({
          code: 'custom',
          input: expiresAt,
          path: ['expiresAt'],
          message: 'window has already expired',
        });
      }
    });
}

/**
 * How a takeover's end is chosen (#1601). `'fixed'` is `minutes` from now and is
 * the DEFAULT; `'schedule-change'` asks the server to end the pin at the next
 * weekly-grid boundary. It rides on the REQUEST and never on `ScheduleOverride`
 * — `expiresAt` stays an absolute instant, so the resolved pin is an ordinary
 * window every reader already understands.
 */
export const TAKEOVER_UNTIL = ['fixed', 'schedule-change'] as const;

// One string for four constraints, naming both ends whichever one a value missed.
const OVERRIDE_MINUTES_MESSAGE =
  `must be an integer between ${OVERRIDE_MIN_MINUTES} and ${OVERRIDE_MAX_MINUTES}`;

/**
 * POST /schedule/override's body. `showId: null` requests Default programming;
 * an empty showId 400s rather than 404ing from the roster lookup. `minutes` is
 * coerced, so the string "60" is accepted.
 *
 * `minutes` is REQUIRED under `until: 'fixed'` and REFUSED under
 * `'schedule-change'`: the two fields must not be able to disagree about what
 * the caller asked for.
 */
export const scheduleOverrideRequestSchema = z
  .object({
    showId: z
      .string({ error: 'pick a show or Default programming' })
      .min(1, 'pick a show or Default programming')
      .nullable(),
    until: z.enum(TAKEOVER_UNTIL, { error: "must be 'fixed' or 'schedule-change'" }).default('fixed'),
    minutes: z.coerce
      .number({ error: OVERRIDE_MINUTES_MESSAGE })
      .int(OVERRIDE_MINUTES_MESSAGE)
      .min(OVERRIDE_MIN_MINUTES, OVERRIDE_MINUTES_MESSAGE)
      .max(OVERRIDE_MAX_MINUTES, OVERRIDE_MINUTES_MESSAGE)
      .optional(),
  })
  .check((c) => {
    if (c.value.until === 'fixed' && c.value.minutes == null) {
      c.issues.push({
        code: 'custom',
        input: c.value.minutes,
        path: ['minutes'],
        message: OVERRIDE_MINUTES_MESSAGE,
      });
    }
    if (c.value.until === 'schedule-change' && c.value.minutes != null) {
      c.issues.push({
        code: 'custom',
        input: c.value.minutes,
        path: ['minutes'],
        message: 'must be omitted when the window ends at the schedule change',
      });
    }
  });

// ─── from controller/src/schemas/session-archives.ts ─────────────────────

// Read only the fields needed by the archive list; old sessions may omit them.
export const sessionArchiveSummaryInput = z.object({
  id: z.string().optional(),
  kind: z.string().optional(),
  key: z.string().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string().nullable().optional(),
  show: z.object({ name: z.string().optional() }).nullable().optional(),
  persona: z.object({ name: z.string().optional() }).nullable().optional(),
  messages: z.unknown().optional(),
});

export const sessionArchivePageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
});

// ─── from controller/src/schemas/settings.ts ─────────────────────────────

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
  flacTitles: settingsBoolLike(),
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
 * absent, so that festival keeps today's single-day behaviour.
 */
export function festivalEnd(f: {
  month?: unknown; day?: unknown; endMonth?: unknown; endDay?: unknown;
}): { month: number; day: number } | null {
  if (f.endMonth == null || f.endDay == null) return null;
  const month = Number(f.month);
  const day = Number(f.day);
  const endMonth = Number(f.endMonth);
  const endDay = Number(f.endDay);
  if (!festivalMonthDayOk(month, day) || !festivalMonthDayOk(endMonth, endDay)) return null;
  if (festivalRangeDays(month, day, endMonth, endDay) > SETTINGS_FESTIVAL_RANGE_DAYS_MAX) return null;
  return { month: endMonth, day: endDay };
}

const FESTIVAL_DAY_MS = 24 * 60 * 60 * 1000;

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
 */
export function festivalActiveOn(
  f: { month: number; day: number; windowDays?: number; endMonth?: unknown; endDay?: unknown },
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
    if (Math.abs(Date.UTC(yy, f.month - 1, f.day) - t) <= window * FESTIVAL_DAY_MS) return true;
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
        const month = Number(f.month);
        if (!Number.isInteger(month) || month < 1 || month > 12) {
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
        if (!Number.isInteger(day) || day < 1 || day > daysInMonth) {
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
      (raw as Array<Record<string, unknown>>).map((f): SettingsFestival => ({
        month: Number(f.month),
        day: Number(f.day),
        name: String(f.name ?? '').trim(),
        mood: String(f.mood ?? '').trim(),
        description:
          typeof f.description === 'string'
            ? f.description.trim().slice(0, SETTINGS_FESTIVAL_DESCRIPTION_MAX)
            : '',
        windowDays: Number(f.windowDays ?? 0),
        // Present only on a ranged festival, so a single-day one saves
        // exactly the shape it always has.
        ...(f.endMonth != null && f.endDay != null
          ? { endMonth: Number(f.endMonth), endDay: Number(f.endDay) }
          : {}),
      })),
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

// ─── from controller/src/schemas/show-preparation.ts ─────────────────────

// 30 days of a densely programmed 168-slot week plus a small takeover buffer.
export const GENERATED_SHOW_RECORDS_MAX = 1024;

export const preparationResultSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(false), reason: z.string().max(500).optional() }),
  z.object({
    available: z.literal(true),
    subject: z.string().trim().min(1).max(160),
    data: z.json().default(null).refine(value => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 32768, 'preparation data must be at most 32 KB'),
    music: z.object({ type: z.literal('artist'), artistId: z.string().trim().min(1).max(256) }).optional(),
  }),
]);

export const preparationOccurrenceSchema = z.object({
  id: z.string().min(1), showId: z.string().min(1),
  source: z.enum(['scheduled', 'takeover']),
  startsAt: z.number().finite(), endsAt: z.number().finite(),
});

// Keep these limits aligned with schemas/show.ts (name/topic, filter-list,
// genre and year bounds). This store schema remains zod-only so the browser
// mirror can recover the persisted episode shape too.
export const generatedShowPlanSchema = z.object({
  name: z.string().trim().min(1).max(60),
  topic: z.string().trim().min(1).max(2000),
  moods: z.array(z.string().trim().min(1).max(64)).max(15),
  genres: z.array(z.string().trim().min(1).max(64)).max(15),
  eras: z.array(z.object({
    fromYear: z.number().int().min(1900).max(2100).nullable(),
    toYear: z.number().int().min(1900).max(2100).nullable(),
  }).refine(era => era.fromYear != null || era.toYear != null)
    .refine(era => era.fromYear == null || era.toYear == null || era.fromYear <= era.toYear)).max(15),
  energies: z.array(z.enum(['low', 'medium', 'high'])).max(15),
  filtersStrict: z.boolean(),
  rationale: z.string().trim().max(500),
});

export const generatedShowRecordSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ready'), occurrence: preparationOccurrenceSchema, configuration: z.string(),
    castSeed: z.string().max(100).optional(),
    castOrigin: z.string().max(200).optional(),
    sourceSettings: z.object({
      playlistIds: z.array(z.string()), playlistStrict: z.boolean(),
      excludedPlaylistIds: z.array(z.string()), maxTrackSeconds: z.number().nullable(),
      minTrackLengthSeconds: z.number().nullable(), vocals: z.enum(['', 'instrumental', 'vocal']),
    }).optional(),
    template: z.string(), hostPersonaId: z.string().min(1), guestPersonaIds: z.array(z.string()).max(3),
    plan: generatedShowPlanSchema, generatedAt: z.number().finite(),
  }),
  z.object({
    kind: z.literal('failed'), occurrence: preparationOccurrenceSchema, configuration: z.string(),
    castSeed: z.string().max(100).optional(),
    castOrigin: z.string().max(200).optional(),
    template: z.string(), hostPersonaId: z.string().min(1), guestPersonaIds: z.array(z.string()).max(3),
    reason: z.string().max(500), attempts: z.number().int().min(1), retryAt: z.number().nullable(),
  }),
]);

const preparationRecordBase = z.object({
  occurrence: preparationOccurrenceSchema,
  skill: z.string(), configuration: z.string(),
});
export const preparationRecordSchema = z.discriminatedUnion('kind', [
  preparationRecordBase.extend({
    kind: z.literal('failed'), reason: z.string(), attempts: z.number().int(), retryAt: z.number().nullable(),
  }),
  preparationRecordBase.extend({
    kind: z.literal('selected'),
    result: preparationResultSchema.options[1],
    attempts: z.number().int(), retryAt: z.number(), reason: z.string().nullable(),
  }),
  preparationRecordBase.extend({
    kind: z.literal('ready'), result: preparationResultSchema.options[1], preparedAt: z.number(),
  }),
]);
const preparationStoreV2Schema = z.object({
  version: z.literal(2),
  records: z.array(preparationRecordSchema).max(256),
  generated: z.array(generatedShowRecordSchema).max(GENERATED_SHOW_RECORDS_MAX).default([]),
});

export const preparationStoreSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object') return raw;
  const value = raw as Record<string, unknown>;
  return value.version === 1 ? { ...value, version: 2, generated: [] } : value;
}, preparationStoreV2Schema);
export type PreparationResult = z.output<typeof preparationResultSchema>;
export type AcceptedPreparation = Extract<PreparationResult, { available: true }>;
export type PreparationOccurrence = z.output<typeof preparationOccurrenceSchema>;
export type PreparationRecord = z.output<typeof preparationRecordSchema>;
export type GeneratedShowPlan = z.output<typeof generatedShowPlanSchema>;
export type GeneratedShowRecord = z.output<typeof generatedShowRecordSchema>;

export const preparationStatusSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unconfigured') }),
  z.object({ kind: z.enum(['selected', 'ready', 'failed', 'degraded']), occurrence: preparationOccurrenceSchema,
    skill: z.string(), subject: z.string().nullable(), reason: z.string().nullable() }),
]);
export type PreparationStatus = z.output<typeof preparationStatusSchema>;

export const preparationArtistSchema = z.object({ id: z.string().min(1), name: z.string().min(1), album: z.array(z.object({ id: z.string(), songCount: z.number().optional(), artistId: z.string().nullish().catch(null) })).default([]) });
export const preparationArtistCreditSchema = z.object({ id: z.string().min(1), name: z.string().optional() });
export const preparationTrackSchema = z.object({
  id: z.string().min(1), artistId: z.string().nullable().optional(),
  artists: z.array(preparationArtistCreditSchema).optional(),
  albumArtists: z.array(preparationArtistCreditSchema).optional(),
  title: z.string().default(''), artist: z.string().default(''),
  album: z.string().nullish().transform(value => value ?? undefined), albumId: z.string().nullish().transform(value => value ?? undefined),
  duration: z.number().nullable().optional(), durationSec: z.number().nullable().optional(),
  year: z.number().nullable().optional(),
}).passthrough();
export type PreparationTrack = z.output<typeof preparationTrackSchema>;

// ─── from controller/src/schemas/show.ts ─────────────────────────────────

// Shared show schema — run by validateShowsStrict (the update() chokepoint),
// normalizeShows (the lenient load path), the POST /shows route middleware and
// the mirrored browser copy.
//
// A FACTORY because a show cannot be validated against itself: personaId must
// name a real persona, moods a live mood, themeId an installed theme, and the
// two track-length fields clear a crossfade-derived floor. Those four travel as
// ONE ShowSchemaContext, never unpacked into separate arguments.
//
// Impure rules (id minting, cross-row dedupe) live in show-server.ts, which is
// not mirrored.

// Entity id: shows, personas and skills share this pattern, re-declared per
// module (zod-only imports). settings/vocab.ts re-exports it as ID_RE.
export const SHOW_ID_RE = /^[a-z0-9_]{3,32}$/;

export const SHOWS_LIMIT = 64;
export const SHOW_NAME_MAX = 60;
export const SHOW_TOPIC_MAX = 2000;
// Listener-facing blurb (#2358): plain text, the show's twin of a persona's
// tagline. `topic` stays the DJ's brief; this one never reaches a prompt.
export const SHOW_DESCRIPTION_MAX = 300;
export const GUESTS_PER_SHOW = 3;
// Keep this in step with schemas/persona.ts's PERSONA_LIMIT. A show may choose
// from the full roster, but the stored candidate list still needs a hard cap.
export const SHOW_GENERATION_CANDIDATES_MAX = 48;
export const SUB_SHOW_SKILLS_MAX = 128;
export const SHOW_GENERATION_PROMPT_MAX = SHOW_TOPIC_MAX;
export const SHOW_GENERATION_TEMPLATES = ['dj-choice', 'common-ground', 'deep-discovery', 'outside-comfort-zone', 'time-capsule'] as const;
export const SHOW_GENERATION_MODES = ['fixed', 'generated'] as const;
export const PLAYLISTS_PER_SHOW = 10;
export const EXCLUDED_PLAYLISTS_PER_SHOW = 10;
// Per-show jingle filenames / bed names the automatic draws may use (#1875, #1188).
export const SHOW_IMAGING_ALLOWLIST_MAX = 64;
const SHOW_IMAGING_ITEM_MAX = 128;
// Per-attribute ceiling on the multi-value music filters (#929).
export const SHOW_FILTER_VALUES_MAX = 15;
export const SHOW_GENRE_MAX = 64;
export const SHOW_SEGMENT_SKILL_MAX = 64;
export const SHOW_THEME_ID_MAX = 64;

// Freeform organisation tags, the twin of skill.ts's SKILL_TAG_RE (re-declared
// for the same zod-only reason).
export const SHOW_TAG_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const SHOW_TAG_MAX = 24;
export const TAGS_PER_SHOW_LIMIT = 8;
export const SHOW_YEAR_MIN = 1900;
export const SHOW_YEAR_MAX = 2100;
// Also the STATION-wide cap's ceiling; settings/defaults.ts BOUNDS reads it
// from here so the two cannot drift.
export const SHOW_MAX_TRACK_SECONDS = 36000;
// Ceiling on the per-show minimum-track-length FLOOR (#1573). Far below
// SHOW_MAX_TRACK_SECONDS on purpose: a ten-hour cap is a harmless "no cap", a
// ten-hour floor is a show that can never pick anything. Twinned with
// schemas/settings.ts's PICKER_MIN_TRACK_LENGTH_BOUNDS.max — separate
// declarations of one number, so they must move together.
export const SHOW_MIN_TRACK_LENGTH_MAX = 3600;

export const SHOW_ENERGY = ['low', 'medium', 'high'] as const;
export const SHOW_VOCALS = ['instrumental', 'vocal'] as const;

// DJ Hot Mix (music/hot-mix-policy.ts owns what the switch does): the show's
// seams are beat-matched by the controller's planner (music/hot-mix-seam.ts)
// on a mixer that built its tempo stretch, and the safe transition airs where
// they cannot be. The step is the widest tempo gap, in %, the planner syncs
// by moving the incoming track alone; up to twice it the gap is split between
// the two tracks, past that the seam takes the safe transition. The default
// is the gap a DJ closes by syncing the incoming track alone. The same step
// bounds the picks: each track the DJ picks for the show sits at most this far
// (octave-safe) from its anchor, the curve's tempo where it airs, or the track
// before it when the show has no curve.
export const HOT_MIX_STEP_PCT_DEFAULT = 3;
export const HOT_MIX_STEP_PCT_MIN = 1;
export const HOT_MIX_STEP_PCT_MAX = 20;
// The curve: a few (position % of the show's running time, BPM) points.
export const HOT_MIX_CURVE_POINTS_MAX = 8;
export const HOT_MIX_BPM_MIN = 40;
export const HOT_MIX_BPM_MAX = 220;
export type HotMixCurvePoint = { at: number; bpm: number };
// `closeRequests` is the block's own toggle, on by default: a listener's ask is
// a tempo jump or an unmixable pair by nature, so a mixed show starts closed
// and the operator may open it (util/requests-open.ts).
// `phraseBars` is how many bars two tracks overlap at a beat mix. `phraseMix`
// places that overlap on the tracks' measured hard kicks instead of searching
// for a window (music/phrase-mix-policy.ts), and `preferPhraseReady`
// (meaningful only with it) offers the DJ the tracks it can place first
// (music/phrase-ready-policy.ts). A show that turns Hot Mix on gets the whole
// feature: both are on, and an absent key reads as on. A transition whose
// tracks have no usable structure is searched for instead.
// `stemMixes` lets a stem mix join a pair the show can't beat-match, instead of
// its safe transition (broadcast/regular-stem-mode.ts stemMixesAllowedIn). Off
// by default and stored only when on, so an earlier block keeps its bytes.
export const HOT_MIX_PHRASE_BARS = [8, 16, 24, 32] as const;
export const HOT_MIX_PHRASE_BARS_DEFAULT = 16;
export type HotMixConfig = {
  enabled: boolean; maxStepPct: number; curve: HotMixCurvePoint[]; closeRequests: boolean;
  phraseBars: number; phraseMix: boolean; preferPhraseReady: boolean;
  stemMixes?: true;
};

// What an era-suspect album IS, set (or confirmed) by the operator in Library →
// Era and pre-filled from the title (music/album-kind.ts). Declared here, not
// there, because a show can leave out whole kinds (`excludedAlbumKinds`) and
// schema modules import only zod. Order is the admin dropdown's.
export const ALBUM_KINDS = [
  'best-of', 'themed', 'label', 'dj-mix', 'dj-choice', 'original-album', 'reissue',
  'soundtrack', 'tribute', 'chart', 'live', 'box-set', 'sampler',
] as const;
export type AlbumKind = (typeof ALBUM_KINDS)[number];
export const ALBUM_KIND_LABELS: Record<AlbumKind, string> = {
  'best-of': 'Best Of',
  themed: 'Themed Compilation',
  label: 'Label Compilation',
  'dj-mix': 'DJ Mix',
  'dj-choice': 'DJ Choice',
  'original-album': 'Original Album',
  reissue: 'Reissue or Remaster',
  soundtrack: 'Soundtrack',
  tribute: 'Tribute or Covers',
  chart: 'Chart or Dated Hits',
  live: 'Live or Festival',
  'box-set': 'Box Set',
  sampler: 'Sampler or Promo',
};

export type EraWindow = { fromYear: number | null; toYear: number | null };

/**
 * Everything a show can only be judged against from outside itself. Four fields
 * are NULLABLE and null always means "this caller cannot check that rule", which
 * is how the lenient load path and the strict save path share one schema:
 *
 *   - `moodNames: null` — load runs before the mood cache exists.
 *   - `themeIds: null` — load has no theme registry; a stale id is harmless.
 *   - `minTrackSeconds: null` — the crossfade-derived floor under BOTH
 *     maxTrackSeconds and minTrackLengthSeconds; load clamps to hard bounds.
 *   - `personaIds: null` — a shape-only caller cannot know the effective roster
 *     when the same patch may replace it. The strict save path supplies the
 *     resolved roster and remains the membership chokepoint.
 */
export interface ShowSchemaContext {
  personaIds: string[] | null;
  moodNames: string[] | null;
  themeIds: string[] | null;
  minTrackSeconds: number | null;
}

// `=== true` rather than z.boolean(): both paths read these that way, so
// tightening only the schema would make load and save disagree.
const showBool = () => z.unknown().optional().transform((v) => v === true);

// Explicit null reads as "absent" on every OPTIONAL field. zod's `.default()`
// fires only on undefined, and update() re-validates the whole array, so one
// null field on one show would otherwise fail the entire shows/schedule save.
const nullToUndefined = (v: unknown) => (v == null ? undefined : v);

// Trimmed, non-empty, capped, de-duplicated, in first-seen order — the shape
// every one of a show's list filters takes. `key` is what dedup compares, so
// genres can be case-insensitive while ids are exact.
function showStringList(opts: {
  max: number;
  itemMax?: number;
  itemError?: string;
  values?: readonly string[];
  key?: (v: string) => string;
  overflowError: string;
}) {
  let item = z.string({ error: opts.itemError ?? 'must be a string' }).trim();
  if (opts.itemMax) item = item.max(opts.itemMax, opts.itemError ?? `must be ${opts.itemMax} characters or fewer`);
  const base = opts.values
    ? z.enum(opts.values as [string, ...string[]], {
        error: `must be one of: ${(opts.values as readonly string[]).join(', ')}`,
      })
    : item;
  return z.preprocess(
    nullToUndefined,
    z
      .array(base)
      .max(opts.max, opts.overflowError)
      .default([])
      .transform((xs) => {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const v of xs) {
          if (!v) continue;
          const k = opts.key ? opts.key(v) : v;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push(v);
        }
        return out;
      }),
  );
}

// Per-show jingle filenames / bed names: same shape on save and on load.
const IMAGING_ALLOWLIST_REPAIR = { max: SHOW_IMAGING_ALLOWLIST_MAX, itemMax: SHOW_IMAGING_ITEM_MAX };
const imagingAllowlist = () => showStringList({
  ...IMAGING_ALLOWLIST_REPAIR,
  overflowError: `must have at most ${SHOW_IMAGING_ALLOWLIST_MAX} entries`,
});

// One era-window year bound, shared by showYear and the load path's
// repairEraWindow. null / '' means "open end"; a numeric string is accepted
// (<input type=number>). `validEraYear` is exported for the admin editor (#1599)
// and owns only the integer-and-range test — eraYearOf deliberately does not
// trim, so the editor keeps its own.
const eraYearOf = (v: unknown): number | null => (v == null || v === '' ? null : Number(v));
export const validEraYear = (n: number | null): boolean =>
  n == null || (Number.isInteger(n) && n >= SHOW_YEAR_MIN && n <= SHOW_YEAR_MAX);

const showYear = z
  .union([z.null(), z.literal(''), z.number(), z.string()])
  .optional()
  .transform((v) => eraYearOf(v))
  .refine(validEraYear, `must be an integer between ${SHOW_YEAR_MIN} and ${SHOW_YEAR_MAX}`);

const showEra = z
  .object({ fromYear: showYear, toYear: showYear })
  .refine(
    (w) => w.fromYear == null || w.toYear == null || w.fromYear <= w.toYear,
    'fromYear must be less than or equal to toYear',
  );

/**
 * The legacy singular fields #929 replaced with plural lists. BOTH paths migrate
 * them, and the migration runs INSIDE the schema (the preprocess in showSchema)
 * because z.object strips unknown keys: parsing the object directly would drop a
 * legacy `mood` and report success.
 */
export const LEGACY_SHOW_FIELDS = [
  'mood',
  'genre',
  'energy',
  'fromYear',
  'toYear',
  'maxTrackMinutes',
] as const;

/** Fill the plural fields from any legacy singular ones. `genre` splits on
 *  commas — operators crammed several into the one free-text field. */
export function migrateLegacyShowFields(raw: unknown): Record<string, unknown> {
  const rec = { ...(raw as Record<string, unknown>) };
  if (!Array.isArray(rec.moods) && rec.mood != null && rec.mood !== '') rec.moods = [rec.mood];
  if (!Array.isArray(rec.genres) && typeof rec.genre === 'string' && rec.genre.trim()) {
    rec.genres = rec.genre.split(',');
  }
  if (!Array.isArray(rec.energies) && rec.energy != null && rec.energy !== '') {
    rec.energies = [rec.energy];
  }
  if (!Array.isArray(rec.eras) && (rec.fromYear != null || rec.toYear != null)) {
    rec.eras = [{ fromYear: rec.fromYear ?? null, toYear: rec.toYear ?? null }];
  }
  if ((rec.maxTrackSeconds == null || rec.maxTrackSeconds === '') &&
      rec.maxTrackMinutes != null && rec.maxTrackMinutes !== '') {
    rec.maxTrackSeconds = Number(rec.maxTrackMinutes) * 60;
  }
  for (const k of LEGACY_SHOW_FIELDS) delete rec[k];
  return rec;
}

// Array or comma string — the two wire shapes every tag surface takes. Trimmed,
// lowercased, empties dropped, deduped in first-seen order.
function showTagList(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  return list.map((s) => String(s ?? '').trim().toLowerCase()).filter(Boolean);
}

const showTags = z
  .union([z.null(), z.array(z.unknown()), z.string()])
  .optional()
  .transform((v) => (v == null ? [] : showTagList(v)))
  .check((c) => {
    for (const tag of c.value) {
      if (!SHOW_TAG_RE.test(tag)) {
        c.issues.push({
          code: 'custom',
          input: c.value,
          message: `invalid tag "${tag}" — lowercase slugs (a-z, 0-9, hyphens), max ${SHOW_TAG_MAX} chars`,
        });
      }
    }
    if (new Set(c.value).size > TAGS_PER_SHOW_LIMIT) {
      c.issues.push({
        code: 'custom',
        input: c.value,
        message: `must have at most ${TAGS_PER_SHOW_LIMIT} entries`,
      });
    }
  })
  .transform((toks) => [...new Set(toks)]);

export function showSchema(ctx: ShowSchemaContext) {
  // Migration must run BEFORE the object parse: z.object strips unknown keys, so
  // by the time a field schema sees the value the legacy keys are gone.
  return z.preprocess(
    (raw) => (raw && typeof raw === 'object' ? migrateLegacyShowFields(raw) : raw),
    showObjectSchema(ctx),
  );
}

function showObjectSchema(ctx: ShowSchemaContext) {
  return z
    .object({
      // Optional (a new show has no id yet) and a MALFORMED one is re-minted
      // rather than rejected, unlike a webhook id: a show id is what every
      // weekly-grid slot points at, so rejecting one would refuse the restore.
      id: z
        .string()
        .regex(SHOW_ID_RE, 'id must be 3-32 characters: lowercase letters, digits or underscores')
        .optional()
        .catch(undefined),
      name: z
        .string({ error: 'name must be 1-60 chars' })
        .trim()
        .min(1, 'name must be 1-60 chars')
        .max(SHOW_NAME_MAX, `name must be 1-${SHOW_NAME_MAX} chars`),
      topic: z.preprocess(
        nullToUndefined,
        z
          .string()
          .trim()
          .max(SHOW_TOPIC_MAX, `topic must be 0-${SHOW_TOPIC_MAX} chars`)
          .default(''),
      ),
      personaId: z
        .string({ error: 'Pick a host persona' })
        .refine((v) => ctx.personaIds == null || ctx.personaIds.includes(v), 'must reference an existing persona'),
      // Host exclusion and dedupe happen in the object transform below.
      guestPersonaIds: z.preprocess(
        nullToUndefined,
        z
          .array(
            z
              .string()
              .refine(
                (v) => ctx.personaIds == null || ctx.personaIds.includes(v),
                'must reference existing personas',
              ),
          )
          .max(GUESTS_PER_SHOW, `must have at most ${GUESTS_PER_SHOW} entries`)
          .default([]),
      ),
      banter: showBool(),
      // Long skill segments may take a genuine music-free break. This is a
      // show-level opt-in: unscheduled/autonomous programming keeps ducking.
      pauseTalk: showBool(),
      programme: showBool(),
      // Free text, resolved against the live skill catalog at air time.
      segmentSkill: z.preprocess(
        nullToUndefined,
        z
          .string()
          .trim()
          .max(SHOW_SEGMENT_SKILL_MAX, `must be ${SHOW_SEGMENT_SKILL_MAX} characters or fewer`)
          .default(''),
      ),
      preparationSkill: z.preprocess(nullToUndefined, z.string().trim().max(SHOW_SEGMENT_SKILL_MAX).default('')),
      generation: showGenerationSchema().optional(),
      // Empty means "Any": the autonomous dominantMood chain applies on air.
      moods: showStringList({
        max: SHOW_FILTER_VALUES_MAX,
        values: ctx.moodNames ?? undefined,
        overflowError: `must have at most ${SHOW_FILTER_VALUES_MAX} entries`,
      }),
      // A stale id is DROPPED to '' rather than rejected (#917): update()
      // re-validates the whole array, so throwing would brick every shows and
      // schedule save. The caller reports the drop; this module stays pure.
      themeId: z.preprocess(
        nullToUndefined,
        z
          .string()
          .trim()
          .max(SHOW_THEME_ID_MAX)
          .default('')
          .transform((v) => (!v || !ctx.themeIds || ctx.themeIds.includes(v) ? v : '')),
      ),
      // Resolved fuzzily against the live library at pick time. Case-insensitive
      // dedupe.
      genres: showStringList({
        max: SHOW_FILTER_VALUES_MAX,
        itemMax: SHOW_GENRE_MAX,
        itemError: `genres entries must be ${SHOW_GENRE_MAX} characters or fewer`,
        key: (v) => v.toLowerCase(),
        overflowError: `must have at most ${SHOW_FILTER_VALUES_MAX} entries`,
      }),
      energies: showStringList({
        max: SHOW_FILTER_VALUES_MAX,
        values: SHOW_ENERGY,
        overflowError: `must have at most ${SHOW_FILTER_VALUES_MAX} entries`,
      }),
      // Windows with no bound are dropped; the rest dedupe on the pair.
      eras: z.preprocess(
        nullToUndefined,
        z
          .array(showEra)
          .max(SHOW_FILTER_VALUES_MAX, `must have at most ${SHOW_FILTER_VALUES_MAX} entries`)
          .default([])
          .transform((xs) => {
            const seen = new Set<string>();
            const out: EraWindow[] = [];
            for (const w of xs) {
              if (w.fromYear == null && w.toYear == null) continue;
              const k = `${w.fromYear ?? ''}:${w.toYear ?? ''}`;
              if (seen.has(k)) continue;
              seen.add(k);
              out.push({ fromYear: w.fromYear, toYear: w.toYear });
            }
            return out;
          }),
      ),
      // One value, not a list: wanting both is wanting neither. '' is no
      // constraint, so a show predating the field round-trips unchanged.
      vocals: z
        .union([z.null(), z.literal(''), z.enum(SHOW_VOCALS)])
        .optional()
        .transform((v) => v ?? ''),
      // Opt-in hard filter across every set music constraint. The legacy
      // genre-only `genreStrict` is NOT migrated: this toggle now spans
      // mood/genre/era/energy and would harden filters a show never opted into.
      filtersStrict: showBool(),
      // null = inherit the station default, 0 = unlimited, >0 = this show's cap.
      maxTrackSeconds: z
        .union([z.null(), z.literal(''), z.number(), z.string()])
        .optional()
        .transform((v) => (v == null || v === '' ? null : Number(v)))
        .refine(
          (n) =>
            n == null ||
            (Number.isInteger(n) && n >= 0 && n <= SHOW_MAX_TRACK_SECONDS),
          `must be an integer between 0 and ${SHOW_MAX_TRACK_SECONDS}`,
        )
        // Shows have no crossfade of their own, so the floor is the station's;
        // 0 (inherit/unlimited) stays allowed.
        .refine(
          (n) => n == null || n === 0 || ctx.minTrackSeconds == null || n >= ctx.minTrackSeconds,
          `must be 0 (inherit/unlimited) or at least the station's minimum track length`,
        ),
      // Minimum track length (#1573): null = inherit picker.minTrackLengthSeconds,
      // 0 = no floor, >0 = this show's floor. Unlike the cap this is a SELECTION
      // filter — a short interlude cannot be lengthened on air — and it carries
      // the same crossfade-derived lower bound. 0 always stays allowed.
      minTrackLengthSeconds: z
        .union([z.null(), z.literal(''), z.number(), z.string()])
        .optional()
        .transform((v) => (v == null || v === '' ? null : Number(v)))
        .refine(
          (n) =>
            n == null ||
            (Number.isInteger(n) && n >= 0 && n <= SHOW_MIN_TRACK_LENGTH_MAX),
          `must be an integer between 0 and ${SHOW_MIN_TRACK_LENGTH_MAX}`,
        )
        .refine(
          (n) => n == null || n === 0 || ctx.minTrackSeconds == null || n >= ctx.minTrackSeconds,
          `must be 0 (inherit/no floor) or at least the station's minimum track length`,
        ),
      // Show-boundary fade (#1574). TRI-STATE like maxTrackSeconds: null =
      // inherit. A plain showBool() would read an untouched show as an explicit
      // false and opt it out of a station default just turned on.
      fadeAtShowEnd: z
        .union([z.null(), z.literal(''), z.boolean()])
        .optional()
        .transform((v) => (v == null || v === '' ? null : v)),
      // Shape-checked only: ids resolve against live Navidrome at pick time.
      playlistIds: showStringList({
        max: PLAYLISTS_PER_SHOW,
        overflowError: `must have at most ${PLAYLISTS_PER_SHOW} entries`,
      }),
      playlistStrict: showBool(),
      // Full rotation (#1612): every track in the anchor playlist airs once
      // before any repeats, the no-repeat window becoming the resolved
      // playlist's size (recomputed per pick). A NO-OP without `playlistStrict`
      // rather than a validation error, so a half-configured show still saves.
      // The window is counted AFTER strict locks and excluded playlists, in
      // music/show-recency.ts.
      playlistExhaust: showBool(),
      // Play in order: picks walk the anchor top to bottom (several playlists
      // back to back, in playlistIds order), resume where the last airing left
      // off and wrap at the end. A NO-OP without `playlistStrict`, for the same
      // reason as playlistExhaust: a soft anchor mixes other tracks in, so a
      // running order has nothing to be true of. Supersedes playlistExhaust
      // when on. The walk and its position live in music/playlist-order.ts.
      playlistInOrder: showBool(),
      excludedPlaylistIds: showStringList({
        max: EXCLUDED_PLAYLISTS_PER_SHOW,
        overflowError: `must have at most ${EXCLUDED_PLAYLISTS_PER_SHOW} entries`,
      }),
      // A clean show: tracks tagged explicit stay off air (music/explicit-policy.ts).
      // Stands alone, not one of the filters filtersStrict governs.
      excludeExplicit: showBool(),
      // Album kinds this show never plays (Library → Era sets a kind per album),
      // e.g. 'dj-mix': a track cut out of a continuous mix starts and ends
      // mid-blend. Hard-dropped with the excluded playlists
      // (show-playlist.resolveExcludedPlaylistIds). [] = no constraint.
      excludedAlbumKinds: showStringList({
        max: ALBUM_KINDS.length,
        values: ALBUM_KINDS,
        overflowError: `must have at most ${ALBUM_KINDS.length} entries`,
      }),
      // Organisation only, declared LAST so persisted key order is unchanged.
      // Unlike every other list here a bad entry is REFUSED rather than dropped:
      // a tag is typed by hand and must not vanish on save. The load twin
      // (repairShowTags) drops instead.
      tags: showTags,
      // Imaging allowlists: jingle filenames and bed names the automatic draws
      // may use while this show is on air. Empty = every one. Shape-checked
      // only, like playlistIds: a deleted entry matches nothing at pick time.
      allowedJingles: imagingAllowlist(),
      allowedBeds: imagingAllowlist(),
      // What listeners read on the schedule and the On Now card (#2358). ''
      // means "not set": listener surfaces fall back to `topic`. Never read by
      // a model path; `topic` alone is the DJ's brief. Declared last so the
      // persisted key order is otherwise unchanged.
      description: z.preprocess(
        nullToUndefined,
        z
          .string()
          .trim()
          .max(SHOW_DESCRIPTION_MAX, `description must be 0-${SHOW_DESCRIPTION_MAX} chars`)
          .default(''),
      ),
      // Listener requests closed while this show is on air (a live set, an
      // album played start to finish). Off by default, and off is requests as
      // they always were. The decision is util/requests-open.ts; operator
      // pushes never pass through it. Declared last for the key order.
      closeRequests: showBool(),
    })
    // Needs two fields at once, so it cannot live on guestPersonaIds.
    .check((c) => {
      if (c.value.preparationSkill && c.value.preparationSkill === c.value.segmentSkill) {
        c.issues.push({ code: 'custom', input: c.value.segmentSkill, path: ['segmentSkill'], message: 'must differ from the show preparation skill' });
      }
      if (c.value.generation?.mode === 'generated' && c.value.preparationSkill) {
        c.issues.push({ code: 'custom', input: c.value.preparationSkill, path: ['preparationSkill'], message: 'cannot be combined with generated show planning yet' });
      }
      if (c.value.generation?.mode === 'generated' && c.value.generation.template === 'outside-comfort-zone' && c.value.guestPersonaIds.length) {
        c.issues.push({ code: 'custom', input: c.value.guestPersonaIds, path: ['guestPersonaIds'], message: 'Outside the Comfort Zone does not use guests' });
      }
      if (c.value.generation?.mode === 'generated' && c.value.generation.template === 'common-ground'
        && c.value.generation.guestMode === 'fixed' && c.value.guestPersonaIds.length !== 1) {
        c.issues.push({ code: 'custom', input: c.value.guestPersonaIds, path: ['guestPersonaIds'], message: 'Common Ground requires exactly one selected guest' });
      }
      if (c.value.guestPersonaIds.includes(c.value.personaId)
        && !(c.value.generation?.mode === 'generated' && c.value.generation.hostMode === 'random')) {
        c.issues.push({
          code: 'custom',
          input: c.value.guestPersonaIds,
          path: ['guestPersonaIds'],
          message: "must not include the show's host persona",
        });
      }
    })
    .transform((s) => ({
      ...s,
      programme: s.generation?.mode === 'generated' ? false : s.programme,
      guestPersonaIds: [...new Set(s.guestPersonaIds)].filter((id) =>
        (s.generation?.mode === 'generated' && s.generation.hostMode === 'random') || id !== s.personaId),
    }));
}

const generationGuestCountSchema = z.object({
  min: z.number().int().min(0).max(GUESTS_PER_SHOW).default(0),
  max: z.number().int().min(0).max(GUESTS_PER_SHOW).default(0),
}).check((c) => {
  if (c.value.min > c.value.max) {
    c.issues.push({ code: 'custom', input: c.value.min, path: ['min'], message: 'must be less than or equal to max' });
  }
});

function showGenerationSchema() {
  const schema = z.object({
    // Missing generation config is a legacy/ordinary fixed show.
    mode: z.enum(SHOW_GENERATION_MODES).default('fixed'),
    template: z.enum(SHOW_GENERATION_TEMPLATES).default('dj-choice'),
    // Episode titles are generated by default; custom titles are reused for
    // each airing of this saved variant.
    nameMode: z.enum(['random', 'custom']).default('random'),
    customName: z.preprocess(
      nullToUndefined,
      z.string().trim().max(SHOW_NAME_MAX, `must be ${SHOW_NAME_MAX} characters or fewer`).default(''),
    ),
    planningPrompt: z.preprocess(
      nullToUndefined,
      z.string().trim().max(SHOW_GENERATION_PROMPT_MAX, `must be ${SHOW_GENERATION_PROMPT_MAX} characters or fewer`).default(''),
    ),
    // Fixed uses personaId; random draws from the station-wide Sub/Shows pool.
    hostMode: z.enum(['fixed', 'random']).default('fixed'),
    // Fixed uses guestPersonaIds; random draws a bounded count from the station-wide pool.
    guestMode: z.enum(['none', 'fixed', 'random']).default('fixed'),
    guestCount: generationGuestCountSchema.default({ min: 0, max: 0 }),
    // null means no minimum. No numeric default was agreed in the proposal.
    minimumCoverage: z.preprocess(
      nullToUndefined,
      z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().default(null),
    ),
  }).check((c) => {
    if (c.value.mode !== 'generated') return;
    if (c.value.template === 'outside-comfort-zone' && (c.value.guestMode !== 'none' || c.value.guestCount.min !== 0 || c.value.guestCount.max !== 0)) {
      c.issues.push({ code: 'custom', input: c.value.guestMode, path: ['guestMode'], message: 'Outside the Comfort Zone requires a solo host' });
    }
    if (c.value.template === 'common-ground' && (c.value.guestMode === 'none'
      || (c.value.guestMode === 'random' && (c.value.guestCount.min !== 1 || c.value.guestCount.max !== 1)))) {
      c.issues.push({ code: 'custom', input: c.value.guestMode, path: ['guestMode'], message: 'Common Ground requires one random guest or one selected guest' });
    }
    if (c.value.nameMode === 'custom' && !c.value.customName) {
      c.issues.push({ code: 'custom', input: c.value.customName, path: ['customName'], message: 'enter a custom episode name' });
    }
  });
  return z.preprocess(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const value = raw as Record<string, unknown>;
    if (value.template === 'outside-comfort-zone') return { ...value, guestMode: value.guestMode ?? 'none', guestCount: value.guestCount ?? { min: 0, max: 0 } };
    return value.template === 'common-ground' ? {
      ...value, guestMode: value.guestMode ?? 'random', guestCount: value.guestCount ?? { min: 1, max: 1 },
    } : raw;
  }, schema);
}

/** Station-wide pools used by generated Sub/Shows. null means all options. */
export function subShowsSettingsSchema(personaIds: string[] | null = null) {
  const personaPool = z.array(z.string().regex(SHOW_ID_RE, 'must be a valid persona id'))
    .max(SHOW_GENERATION_CANDIDATES_MAX, `must have at most ${SHOW_GENERATION_CANDIDATES_MAX} entries`)
    .transform(ids => [...new Set(ids)])
    .nullable()
    .default(null)
    .check(c => {
      if (c.value && personaIds && c.value.some(id => !personaIds.includes(id))) {
        c.issues.push({ code: 'custom', input: c.value, message: 'must reference existing personas' });
      }
    });
  return z.object({
    eligibleHostPersonaIds: personaPool,
    eligibleGuestPersonaIds: personaPool,
    eligibleSkillNames: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,48}$/, 'must be a valid DJ Skill name'))
      .max(SUB_SHOW_SKILLS_MAX, `must have at most ${SUB_SHOW_SKILLS_MAX} entries`)
      .transform(names => [...new Set(names)])
      .nullable()
      .default(null),
  });
}

export type SubShowsSettings = z.output<ReturnType<typeof subShowsSettingsSchema>>;
export function repairSubShowsSettings(raw: unknown, personaIds: string[]): SubShowsSettings {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const repairList = (items: unknown, valid: (item: string) => boolean, max: number): string[] | null => {
    if (items === null) return null;
    if (!Array.isArray(items)) return null;
    return [...new Set(items.filter((item): item is string => typeof item === 'string' && valid(item)))].slice(0, max);
  };
  const parsed = subShowsSettingsSchema(null).safeParse({
    eligibleHostPersonaIds: repairList(value.eligibleHostPersonaIds, id => SHOW_ID_RE.test(id) && personaIds.includes(id), SHOW_GENERATION_CANDIDATES_MAX),
    eligibleGuestPersonaIds: repairList(value.eligibleGuestPersonaIds, id => SHOW_ID_RE.test(id) && personaIds.includes(id), SHOW_GENERATION_CANDIDATES_MAX),
    eligibleSkillNames: repairList(value.eligibleSkillNames, name => /^[a-z0-9][a-z0-9-]{0,48}$/.test(name), SUB_SHOW_SKILLS_MAX),
  });
  return parsed.success ? parsed.data : { eligibleHostPersonaIds: null, eligibleGuestPersonaIds: null, eligibleSkillNames: null };
}

export type ShowParsed = z.output<ReturnType<typeof showSchema>>;
export type Show = ShowParsed & { id: string };
export type ShowGenerationConfig = z.output<ReturnType<typeof showGenerationSchema>>;

export function showsSchema(ctx: ShowSchemaContext) {
  // Explicit array-level error, phrased WITHOUT the key because both callers
  // root this schema at 'shows'.
  return z
    .array(showSchema(ctx), { error: 'must be an array' })
    .max(SHOWS_LIMIT, `must be at most ${SHOWS_LIMIT} entries`);
}

// POST /shows submits ONE show under a `show` key and merges it server-side.
export function showPostSchema(ctx: ShowSchemaContext) {
  return z.object({ show: showSchema(ctx) });
}

// Lenient per-field repairs (the LOAD path). normalizeShows repairs a stored
// show field-by-field BEFORE running the schema, so a stale value costs the show
// that value, not the show. They live here, beside the rules they repair
// against: a repair that drifts from the schema drops the row at boot.

/** One era window, repaired: numeric-string years accepted, out-of-range or
 *  backwards windows dropped as null rather than failing the show. */
export function repairEraWindow(raw: unknown): EraWindow | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as { fromYear?: unknown; toYear?: unknown };
  const fromYear = eraYearOf(rec.fromYear);
  const toYear = eraYearOf(rec.toYear);
  if (!validEraYear(fromYear) || !validEraYear(toYear)) return null;
  if (fromYear == null && toYear == null) return null;
  if (fromYear != null && toYear != null && fromYear > toYear) return null;
  return { fromYear, toYear };
}

// The lenient twin of showStringList: where the schema REJECTS a non-string or
// over-cap entry, this drops or truncates.
export function repairShowStringList(
  raw: unknown,
  opts: { max: number; itemMax?: number; values?: readonly string[]; key?: (v: string) => string },
): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const v = opts.itemMax ? item.trim().slice(0, opts.itemMax) : item.trim();
    if (!v) continue;
    if (opts.values && !opts.values.includes(v)) continue;
    const k = opts.key ? opts.key(v) : v;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
    if (out.length >= opts.max) break;
  }
  return out;
}

/** Tags, repaired. The cap applies AFTER the validity filter so a list padded
 *  with junk still yields the operator's real tags. */
export function repairShowTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().toLowerCase();
    if (!SHOW_TAG_RE.test(tag) || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= TAGS_PER_SHOW_LIMIT) break;
  }
  return out;
}

/** Repair generated-show settings without losing the ordinary show on load. */
function repairShowGeneration(raw: unknown, hasPreparationSkill: boolean): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const hostMode = value.hostMode === 'random' ? 'random' : 'fixed';
  const rawCount = value.guestCount && typeof value.guestCount === 'object'
    ? value.guestCount as Record<string, unknown>
    : {};
  const min = rawCount.min;
  const max = rawCount.max;
  const validCount = Number.isInteger(min) && Number.isInteger(max)
    && Number(min) >= 0 && Number(max) <= GUESTS_PER_SHOW && Number(min) <= Number(max);
  const minimumCoverage = value.minimumCoverage;
  const guestMode = value.guestMode === 'none' || value.guestMode === 'random' ? value.guestMode : 'fixed';
  return {
    // Artist preparation is not composable with generated planning yet, so a
    // malformed stored combination keeps the show in its ordinary mode.
    mode: hasPreparationSkill ? 'fixed' : SHOW_GENERATION_MODES.includes(value.mode as typeof SHOW_GENERATION_MODES[number]) ? value.mode : 'fixed',
    template: SHOW_GENERATION_TEMPLATES.includes(value.template as typeof SHOW_GENERATION_TEMPLATES[number]) ? value.template : 'dj-choice',
    nameMode: value.nameMode === 'custom' && typeof value.customName === 'string' && value.customName.trim() ? 'custom' : 'random',
    customName: typeof value.customName === 'string' ? value.customName.trim().slice(0, SHOW_NAME_MAX) : '',
    planningPrompt: typeof value.planningPrompt === 'string' ? value.planningPrompt.slice(0, SHOW_GENERATION_PROMPT_MAX) : '',
    hostMode,
    guestMode: value.template === 'outside-comfort-zone' ? 'none' : value.template === 'common-ground' ? value.guestMode === 'fixed' ? 'fixed' : 'random' : guestMode,
    guestCount: value.template === 'outside-comfort-zone' ? { min: 0, max: 0 } : value.template === 'common-ground' ? { min: 1, max: 1 } : validCount ? { min: Number(min), max: Number(max) } : { min: 0, max: 0 },
    minimumCoverage: Number.isSafeInteger(minimumCoverage) && Number(minimumCoverage) >= 0 ? Number(minimumCoverage) : null,
  };
}

// A number field the editor may send as a numeric string (<input type=number>).
const numberLike = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : v);

function orderCurve(points: HotMixCurvePoint[]): HotMixCurvePoint[] {
  const byAt = new Map<number, number>();
  for (const p of points) byAt.set(p.at, p.bpm);
  return [...byAt.entries()].sort((a, b) => a[0] - b[0]).map(([at, bpm]) => ({ at, bpm }));
}

const isPhraseBars = (v: number): boolean => (HOT_MIX_PHRASE_BARS as readonly number[]).includes(v);

/** The Hot Mix block, repaired: anything malformed reads as off and an
 *  out-of-bounds or unreadable step or phrase length as the default. Also how the planner
 *  reads a resolved show (music/hot-mix-policy.ts), so the two can never
 *  disagree about what a saved show means. */
export function repairHotMix(raw: unknown): HotMixConfig {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as { [K in keyof HotMixConfig]?: unknown };
  const step = Number(numberLike(rec.maxStepPct));
  const phraseBars = Number(numberLike(rec.phraseBars));
  // A curve point out of bounds is dropped, never fatal.
  const points: HotMixCurvePoint[] = [];
  if (Array.isArray(rec.curve)) {
    for (const p of rec.curve) {
      const at = Number(numberLike((p as { at?: unknown })?.at));
      const bpm = Number(numberLike((p as { bpm?: unknown })?.bpm));
      if (!Number.isFinite(at) || at < 0 || at > 100) continue;
      if (!Number.isFinite(bpm) || bpm < HOT_MIX_BPM_MIN || bpm > HOT_MIX_BPM_MAX) continue;
      points.push({ at, bpm });
    }
  }
  return {
    enabled: rec.enabled === true,
    maxStepPct: rec.maxStepPct != null && Number.isFinite(step) && step >= HOT_MIX_STEP_PCT_MIN && step <= HOT_MIX_STEP_PCT_MAX
      ? step : HOT_MIX_STEP_PCT_DEFAULT,
    curve: orderCurve(points).slice(0, HOT_MIX_CURVE_POINTS_MAX),
    closeRequests: rec.closeRequests !== false,
    phraseBars: isPhraseBars(phraseBars) ? phraseBars : HOT_MIX_PHRASE_BARS_DEFAULT,
    phraseMix: rec.phraseMix !== false,
    preferPhraseReady: rec.preferPhraseReady !== false,
    ...(rec.stemMixes === true ? { stemMixes: true as const } : {}),
  };
}

/**
 * Every per-field repair the load path applies before parsing. `undefined` lets
 * the schema's own default apply; each repair lands on a value the strict path
 * accepts, and the schema is still run on the result.
 *
 * `personaIds: null` means this caller cannot check roster membership, so guests
 * are kept. maxTrackSeconds and minTrackLengthSeconds are deliberately NOT
 * repaired here — settings/defaults.ts owns their clamps.
 */
export function repairShowForLoad(
  raw: Record<string, unknown>,
  personaIds: string[] | null,
): Record<string, unknown> {
  const host = typeof raw.personaId === 'string' ? raw.personaId : '';
  const generation = repairShowGeneration(raw.generation,
    typeof raw.preparationSkill === 'string' && !!raw.preparationSkill.trim());
  return {
    ...raw,
    id: typeof raw.id === 'string' && SHOW_ID_RE.test(raw.id) ? raw.id : undefined,
    name: typeof raw.name === 'string' ? raw.name.trim().slice(0, SHOW_NAME_MAX) : undefined,
    topic: typeof raw.topic === 'string' ? raw.topic.slice(0, SHOW_TOPIC_MAX) : undefined,
    // Trimmed before the cut, unlike topic: the schema trims too, so an
    // untrimmed 300-char cut could still overflow after a leading space.
    description: typeof raw.description === 'string'
      ? raw.description.trim().slice(0, SHOW_DESCRIPTION_MAX)
      : undefined,
    segmentSkill: typeof raw.segmentSkill === 'string' && raw.segmentSkill.trim() !== (typeof raw.preparationSkill === 'string' ? raw.preparationSkill.trim() : '')
      ? raw.segmentSkill.trim().slice(0, SHOW_SEGMENT_SKILL_MAX)
      : undefined,
    preparationSkill: typeof raw.preparationSkill === 'string' ? raw.preparationSkill.trim().slice(0, SHOW_SEGMENT_SKILL_MAX) : undefined,
    generation,
    // Sub/Shows use the normal talk scheduler, including legacy saved slots
    // that were automatically created with Programme mode enabled.
    programme: generation?.mode === 'generated' ? false : raw.programme,
    themeId: typeof raw.themeId === 'string'
      ? raw.themeId.trim().slice(0, SHOW_THEME_ID_MAX)
      : undefined,
    // Anything unrecognised reads as no constraint: a steering field that stops
    // applying beats a show that stops playing music.
    vocals: typeof raw.vocals === 'string' && (SHOW_VOCALS as readonly string[]).includes(raw.vocals)
      ? raw.vocals
      : undefined,
    // Not filtered against a vocabulary here, for the same reason the load
    // context carries moodNames: null — the mood cache does not exist yet.
    moods: repairShowStringList(raw.moods, { max: SHOW_FILTER_VALUES_MAX }),
    genres: repairShowStringList(raw.genres, {
      max: SHOW_FILTER_VALUES_MAX,
      itemMax: SHOW_GENRE_MAX,
      key: (v) => v.toLowerCase(),
    }),
    energies: repairShowStringList(raw.energies, {
      max: SHOW_FILTER_VALUES_MAX,
      values: SHOW_ENERGY,
    }),
    eras: Array.isArray(raw.eras)
      ? raw.eras
          .map(repairEraWindow)
          .filter((w): w is EraWindow => w != null)
          .slice(0, SHOW_FILTER_VALUES_MAX)
      : undefined,
    guestPersonaIds: generation?.mode === 'generated' && generation.template === 'outside-comfort-zone' ? [] : Array.isArray(raw.guestPersonaIds)
      ? raw.guestPersonaIds
          .filter((g): g is string =>
            typeof g === 'string' && ((generation?.mode === 'generated' && generation.hostMode === 'random') || g !== host) && (personaIds == null || personaIds.includes(g)))
          .slice(0, GUESTS_PER_SHOW)
      : undefined,
    // Lenient twin of the strict `tags` field: an invalid tag is DROPPED rather
    // than failing the show. Non-array reads as absent (schema's [] default).
    tags: repairShowTags(raw.tags),
    playlistIds: repairShowStringList(raw.playlistIds, { max: PLAYLISTS_PER_SHOW }),
    // An unknown kind is dropped, never fatal: a show that stops leaving one
    // kind out beats a show that stops loading.
    excludedAlbumKinds: repairShowStringList(raw.excludedAlbumKinds, {
      max: ALBUM_KINDS.length,
      values: ALBUM_KINDS,
    }),
    excludedPlaylistIds: repairShowStringList(raw.excludedPlaylistIds, {
      max: EXCLUDED_PLAYLISTS_PER_SHOW,
    }),
    allowedJingles: repairShowStringList(raw.allowedJingles, IMAGING_ALLOWLIST_REPAIR),
    allowedBeds: repairShowStringList(raw.allowedBeds, IMAGING_ALLOWLIST_REPAIR),
  };
}

// ─── from controller/src/schemas/skill.ts ────────────────────────────────

// Shared skill schema — the operator-editable half of a skill (its SKILL.md
// frontmatter + brief), executed on BOTH sides. The controller runs it in
// routes/dj/skills.ts for create, custom-edit, built-in-edit and community-install;
// the browser runs the mirrored copy (web/lib/schemas.generated.ts) in the
// skill editor.
//
// HARD RULE: this file may import ONLY from 'zod'. It is copied verbatim into
// the web bundle, so a project import or a node builtin here breaks the mirror.
// Enforced by controller/eslint.config.mjs and by gen-schemas.ts.
//
// What is deliberately NOT here: the knobs a skill declares for itself in its
// tool.mjs (`configFields`). Those are RUNTIME data — the declaration arrives
// from an imported module, not from the request — and skills/config-fields.ts
// already owns their parse/coerce rules. That also means a skill-file body is
// NOT a closed shape: the fixed fields below are validated here, and the raw
// body still travels on to the declared-knob pass. A `z.object` would strip
// those keys, which is the same silent-drop the shows conversion hit.

// Custom-skill slug: lowercase, starts alphanumeric, then alphanumeric/hyphen,
// ≤49 chars. Anchored, so it can't contain '/', '.', or whitespace — the admin
// routes rely on that to keep a slug from escaping state/skills/.
//
// Homed here rather than in skills/loader.ts (which re-exports it as SLUG_RE,
// so no call site moved) because it was already hand-copied into the web
// editor. settings/vocab.ts's SKILL_SLUG_RE — the shape check on a persona's
// `skills[]` entries — is now an alias of this one too; it used to be a
// SEPARATE pattern (`/^[a-z0-9-]{1,40}$/`) that disagreed in both directions:
// it accepted `-nope`, which no skill can be called, and rejected a real
// 41–49-char slug, so a legitimately-named skill could not be assigned to a
// persona.
export const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,48}$/;

// Freeform organisation tags (`tags: late-night, factual`) — operator
// vocabulary for filtering the admin skill list.
export const SKILL_TAG_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const TAGS_PER_SKILL_LIMIT = 8;

// "90m" | "6h" | "2d" | "45s" | "45" (bare = minutes). The loader parses the
// same shapes; an empty value means "use the default".
export const SKILL_COOLDOWN_RE = /^\d+\s*[smhd]?$/;

// A skill may declare an env var it needs before it can fire (`requiresKey`).
export const SKILL_ENV_KEY_RE = /^[A-Z][A-Z0-9_]*$/;

// Optional dedicated cron schedule ("0 * * * *") that fires the skill
// immediately, bypassing the cooldown/frequency gate.
//
// SHAPE ONLY — 5 fields, or 6 with node-cron's optional leading SECONDS field.
// This file may import only zod, so the per-field range check (`59 * * * *` is
// shape-valid and `99 * * * *` is not) belongs to node-cron's own validate(),
// which routes/dj/skills.ts runs at save time and scheduler.ts runs again at
// registration. Both halves are needed and neither is redundant: the route
// catches what an operator types, the scheduler catches what a hand-edited
// SKILL.md carries.
//
// The 6-field arm is not decoration. node-cron 3.x accepts `0 0 8 * * *`, so a
// disk-authored one registers and fires — and a 5-only pattern here would then
// refuse the admin form's save of ANY field on that skill, because the editor
// round-trips the cron value it loaded. A working config the UI cannot edit is
// worse than one it never accepted.
export const SKILL_CRON_RE = /^\S+(?:\s+\S+){4,5}$/;

// When a custom skill may air. 'commute' restricts it to the commute hours;
// 'any' is the default and is NOT written to frontmatter.
export const SKILL_WINDOWS = ['any', 'commute'] as const;

// The "right now" context vocabulary a segment may weave in (#471). Homed here
// because it is validated on both sides: the controller checks a submitted
// `context:` list against it, and the editor renders one chip per entry. The
// web copy was a hand-maintained CONTEXT_FIELDS_FALLBACK array; llm's
// prompts/context.ts re-exports this one, so there is a single vocabulary.
export const CONTEXT_FIELDS = ['date', 'clock', 'time', 'weather', 'festival', 'show', 'listeners'] as const;
export type ContextField = (typeof CONTEXT_FIELDS)[number];

// Lenient counterpart to skillTagsSchema, for tags read off a hand-edited
// SKILL.md (skills/loader.ts re-exports it as parseTags). Same rules, opposite
// posture: an invalid tag is DROPPED rather than refused, because a frontmatter
// typo should cost the skill a filter chip, not stop it loading. Living beside
// the strict schema is what keeps the two from drifting.
export function normalizeSkillTags(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  const out: string[] = [];
  for (const item of list) {
    const tag = String(item ?? '').trim().toLowerCase();
    if (!SKILL_TAG_RE.test(tag) || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= TAGS_PER_SKILL_LIMIT) break;
  }
  return out;
}

// Comma-string OR array — both wire shapes the admin form and the community
// catalog have always sent. Tokens are trimmed + lowercased; empties dropped.
function skillTokenList(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  return list.map((s) => String(s ?? '').trim().toLowerCase()).filter(Boolean);
}

// Messages carry no field name: firstMessage() prefixes the dotted path
// (`cooldown: must look like …`), so restating it here reads twice.

// Explicit null reads as "absent" on every optional field — the hand-rolled
// builders these schemas replaced read `typeof b.cooldown === 'string' ? … :
// ''`, so a client PUTting `cooldown: null` has always meant "use the
// default". zod's .optional() accepts only undefined, so without this a null
// would 400 an edit that used to save cleanly. (Named per-module: the mirror
// is one flat file, so this can't share show.ts's nullToUndefined.)
const skillNullToUndefined = (v: unknown) => (v == null ? undefined : v);

export const skillSlugSchema = z
  .string({ error: 'name must be a lowercase slug (a–z, 0–9, hyphens), 1–49 chars' })
  .trim()
  .toLowerCase()
  .regex(SKILL_SLUG_RE, 'must be a lowercase slug (a–z, 0–9, hyphens), 1–49 chars');

// Optional display name. NOTE this now REJECTS a non-string where the
// hand-rolled builder silently ignored it (`typeof b.label === 'string' && …`),
// the same call the webhook conversion made: a value dropped on the floor is a
// value the operator watches disappear on the next reload.
const skillLabelSchema = z.preprocess(
  skillNullToUndefined,
  z
    .string({ error: 'must be text' })
    .trim()
    .optional()
    .transform((v) => v || undefined),
);

const skillCooldownSchema = z.preprocess(
  skillNullToUndefined,
  z
    .string({ error: 'must be text' })
    .trim()
    .optional()
    .refine(
      (v) => !v || SKILL_COOLDOWN_RE.test(v),
      'must look like "45m", "6h", "2d", or a bare number (minutes)',
    )
    .transform((v) => v || undefined),
);

// An EMPTY selection is meaningful: it resets the skill to the default context
// profile, so [] and '' both land on undefined (no `context:` line written).
const skillContextSchema = z
  .union([z.null(), z.array(z.unknown()), z.string()])
  .optional()
  .transform((v) => (v == null ? undefined : skillTokenList(v)))
  .check((c) => {
    const toks = c.value;
    if (!toks) return;
    const bad = toks.filter((t) => !(CONTEXT_FIELDS as readonly string[]).includes(t));
    if (bad.length) {
      c.issues.push({
        code: 'custom',
        input: c.value,
        message: `unknown context field(s): ${bad.join(', ')} — valid: ${CONTEXT_FIELDS.join(', ')}`,
      });
    }
  })
  .transform((toks) => (toks && toks.length ? toks : undefined));

// Strict tags — a bad tag 400s instead of vanishing. The lenient
// normalizeSkillTags above is the disk-side twin.
export const skillTagsSchema = z
  .union([z.null(), z.array(z.unknown()), z.string()])
  .optional()
  .transform((v) => (v == null ? undefined : skillTokenList(v)))
  .check((c) => {
    const toks = c.value;
    if (!toks) return;
    for (const tag of toks) {
      if (!SKILL_TAG_RE.test(tag)) {
        c.issues.push({
          code: 'custom',
          input: c.value,
          message: `invalid tag "${tag}" — lowercase slugs (a-z, 0-9, hyphens), max 24 chars`,
        });
      }
    }
    if (new Set(toks).size > TAGS_PER_SKILL_LIMIT) {
      c.issues.push({
        code: 'custom',
        input: c.value,
        message: `at most ${TAGS_PER_SKILL_LIMIT} tags per skill`,
      });
    }
  })
  .transform((toks) => {
    if (!toks) return undefined;
    const out: string[] = [];
    for (const t of toks) if (!out.includes(t)) out.push(t);
    return out.length ? out : undefined;
  });

const skillBriefSchema = z
  .string({ error: 'a brief is required — what the DJ says, and when to stay quiet' })
  .trim()
  .min(1, 'a brief is required — what the DJ says, and when to stay quiet');

// 'any' is the default and writes no frontmatter line, so it lands on
// undefined exactly like an absent value.
const skillWindowSchema = z.preprocess(
  skillNullToUndefined,
  z
    .string({ error: 'must be "any" or "commute"' })
    .trim()
    .toLowerCase()
    .optional()
    .refine(
      (v) => v === undefined || (SKILL_WINDOWS as readonly string[]).includes(v),
      'must be "any" or "commute"',
    )
    .transform((v) => (v === 'commute' ? ('commute' as const) : undefined)),
);

const skillRequiresKeySchema = z.preprocess(
  skillNullToUndefined,
  z
    .string({ error: 'must be an env var name (UPPER_SNAKE_CASE)' })
    .trim()
    .optional()
    .refine(
      (v) => !v || SKILL_ENV_KEY_RE.test(v),
      'must be an env var name (UPPER_SNAKE_CASE)',
    )
    .transform((v) => v || undefined),
);

const skillCronSchema = z.preprocess(
  skillNullToUndefined,
  z
    .string({ error: 'must be text' })
    .trim()
    .optional()
    .refine(
      (v) => !v || SKILL_CRON_RE.test(v),
      'must be a cron expression of 5 fields, or 6 with seconds (e.g. "0 * * * *")',
    )
    .transform((v) => v || undefined),
);

// Optional companion to `cron:` — when true, the skill is withheld from the
// autonomous segment director's random selection (availableCapabilities() in
// skills/_agent.ts) and fires ONLY when its cron timer ticks. Without this a
// skill with a `cron:` expression is still off-cooldown eligible for random
// picks between timer fires, which is surprising for a skill authored to
// speak at a specific, meaningful moment (e.g. "7:10, dabbers").
//
// Absent → false, same posture as persona djMode: present must be a real
// boolean rather than silently coerced, since a truthy typo here would
// silently withhold a skill from ever airing outside its cron window.
const skillCronOnlySchema = z.preprocess(
  skillNullToUndefined,
  z.boolean({ error: 'cronOnly must be a boolean' }).default(false),
);

// Opt-in multi-persona discussion. Absent/null stays false for compatibility;
// a present form value must be a literal boolean so a typo cannot silently turn
// a normal skill into a multi-voice exchange.
const skillCohostsSchema = z.preprocess(
  skillNullToUndefined,
  z.boolean({ error: 'cohosts must be a boolean' }).default(false),
);

// A skill's own TTS voice override: the engine, voice and cloud provider of a
// persona's voice slot. Gain and speed are not part of it, because they stay
// the speaker's: an override changes whose voice is heard, never how loud or
// how fast. Absent or null means the on-air DJ's voice.
export interface SkillVoiceSlot {
  engine: string;
  voice: string;
  cloudProvider: string;
}

// The per-engine voice rules live once, in persona.ts (ttsVoiceSlotSchema, and
// repairTtsVoiceSlot for the disk read). This module may import only zod, so
// it takes the slot schema as an argument: schemas/skill-server.ts passes
// persona's for the routes, and the skill editor passes the mirrored copy.
// What stays here is the skill's own posture around that slot: null is "no
// override", and a missing provider is openai, as it is in SKILL.md.
export function skillVoiceSchema(slot: z.ZodType<SkillVoiceSlot>) {
  // `.optional()` so a body with no `voice` key at all (a community install, an
  // older client) reaches the transform as "no override", where zod would
  // otherwise refuse the missing key.
  return z.unknown().optional().transform((raw, ctx): SkillVoiceSlot | null => {
    if (raw == null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      ctx.issues.push({ code: 'custom', input: raw, message: 'voice must be an object or null' });
      return z.NEVER;
    }
    const t = raw as Record<string, unknown>;
    const trim = (v: unknown) => (typeof v === 'string' ? v.trim() : v);
    const parsed = slot.safeParse({
      ...t,
      engine: trim(t.engine),
      cloudProvider: trim(t.cloudProvider) || 'openai',
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.issues.push({ code: 'custom', input: raw, message: issue.message });
      }
      return z.NEVER;
    }
    const { engine, voice, cloudProvider } = parsed.data;
    return { engine, voice, cloudProvider };
  });
}

/** A skill-file schema below with the voice override attached. */
export function withSkillVoice<Shape extends z.ZodRawShape>(
  schema: z.ZodObject<Shape>,
  slot: z.ZodType<SkillVoiceSlot>,
) {
  return schema.extend({ voice: skillVoiceSchema(slot) });
}

// The fields every skill's SKILL.md carries, built-in or custom.
export const builtinSkillFileSchema = z.object({
  label: skillLabelSchema,
  cooldown: skillCooldownSchema,
  cron: skillCronSchema,
  cronOnly: skillCronOnlySchema,
  cohosts: skillCohostsSchema,
  context: skillContextSchema,
  tags: skillTagsSchema,
  brief: skillBriefSchema,
});

// A custom skill owns two more: it declares its own airing window and its own
// env-var gate. A built-in's are fixed by its shipped template, which is why
// the built-in edit route has never read them off the body.
export const customSkillFileSchema = builtinSkillFileSchema.extend({
  window: skillWindowSchema,
  requiresKey: skillRequiresKeySchema,
});

/** The right schema for this skill: custom skills carry window + requiresKey. */
export function skillFileSchema(custom: boolean) {
  return custom ? customSkillFileSchema : builtinSkillFileSchema;
}

// Create adds the slug, which is the skill's immutable identity (edit takes it
// from the URL instead).
export const skillCreateSchema = customSkillFileSchema.extend({
  name: skillSlugSchema,
});

// The voice is attached by withSkillVoice, so it is optional here: a body
// parsed without it (a community install) carries no override.
export type SkillFileParsed = z.output<typeof builtinSkillFileSchema> &
  Partial<z.output<typeof customSkillFileSchema>> & { voice?: SkillVoiceSlot | null };

/**
 * Parsed body → the field object writeSkillFile consumes. The only real work
 * is the `context` → `contextFields` rename; it lives here so the create,
 * custom-edit, built-in-edit and community-install paths can't each pick a
 * slightly different mapping (they used to, and the built-in branch was a
 * 35-line copy of the custom one).
 */
export function skillFieldsFrom(kind: string, parsed: SkillFileParsed) {
  return {
    kind,
    label: parsed.label,
    cooldown: parsed.cooldown,
    cron: parsed.cron,
    cronOnly: parsed.cronOnly,
    cohosts: parsed.cohosts,
    contextFields: parsed.context,
    window: parsed.window,
    requiresKey: parsed.requiresKey,
    tags: parsed.tags,
    brief: parsed.brief,
    voice: parsed.voice ?? null,
  };
}

// ─── from controller/src/schemas/station-mode.ts ─────────────────────────

// The station mode (subwave-pro#25): who drives the air. `auto` is the station
// as it always was: the AI picks, links and talks on its schedule. `manual`
// means the AI does nothing on air by itself; the operator picks every track
// and triggers every word, and manual presses stay exempt from every automatic
// gate. `assist` is accepted and stored, but runs as `manual` until Assist
// exists (subwave-pro#103), and every read says so through `runsAs`.
//
// The decision itself (broadcast/station-mode.ts) and why the mode is its own
// state file rather than a settings field are in docs/internals/broadcast.md.
//
// Zod only: this file is mirrored into the admin bundle.

export const STATION_MODES = ['auto', 'assist', 'manual'] as const;
export type StationMode = (typeof STATION_MODES)[number];

/** What the station does on air while in a mode: Assist answers as Manual. */
export const STATION_MODE_RUNS_AS = ['auto', 'manual'] as const;

/** Why the mode last changed: `operator` (a switch by hand), `auto-return`
 *  (S19, the station went back to Auto after its queue sat empty in Manual) and
 *  `schedule` (S12), reserved so a console can name it. */
export const STATION_MODE_REASONS = ['operator', 'auto-return', 'schedule'] as const;
export type StationModeReason = (typeof STATION_MODE_REASONS)[number];

/** The surface an operator change came from: the web admin (it sends
 *  X-Subwave-Console) or any other API client. */
export const STATION_MODE_VIA = ['web-admin', 'api'] as const;
export type StationModeVia = (typeof STATION_MODE_VIA)[number];

/** POST /dj/mode. */
export const stationModeBodySchema = z.object({
  mode: z.enum(STATION_MODES, { error: 'must be auto, assist or manual' }),
});
export type StationModeBody = z.infer<typeof stationModeBodySchema>;

/** Auto-return (S19, broadcast/auto-return-policy.ts). `minutes` is always
 *  there, so a console can state the rule before a switch out of Auto. `at` is
 *  the ISO instant the station goes back to Auto, present only while the clock
 *  runs: the mode runs as Manual and no DJ track is queued or on air, so from
 *  the moment the DJ's last track ends. A console counts
 *  down from it and keeps no timer of its own. Station time, not shifted by the
 *  listener buffer. */
export const stationModeAutoReturnSchema = z.object({
  minutes: z.number().int(),
  at: z.string().optional(),
});
export type StationModeAutoReturn = z.infer<typeof stationModeAutoReturnSchema>;

/** The mode as GET/POST /dj/mode report it, to an operator, with the
 *  auto-return clock, which only this admin read carries. `changedAt`,
 *  `reason` and `via` are absent on a station whose mode was never set, which
 *  runs in Auto as it always did. */
export const stationModeViewSchema = z.object({
  mode: z.enum(STATION_MODES),
  runsAs: z.enum(STATION_MODE_RUNS_AS),
  /** False until the station has Assist; `assist` runs as Manual meanwhile. */
  assistAvailable: z.boolean(),
  changedAt: z.string().optional(),
  reason: z.enum(STATION_MODE_REASONS).optional(),
  via: z.enum(STATION_MODE_VIA).optional(),
  autoReturn: stationModeAutoReturnSchema,
});
export type StationModeView = z.infer<typeof stationModeViewSchema>;

/** The mode as the public GET /state reports it: what the station is doing,
 *  without the change record. When, why and from which surface it last changed
 *  is operator activity, and stays on the admin read. So does the auto-return
 *  clock (S19): its deadline moves with every operator press, so it would
 *  publish when the operator last pressed something, and its minutes are a
 *  behaviour dial. */
export const stationModePublicSchema = stationModeViewSchema.pick({
  mode: true,
  runsAs: true,
  assistAvailable: true,
});
export type StationModePublic = z.infer<typeof stationModePublicSchema>;

// ─── from controller/src/schemas/station.ts ──────────────────────────────

// Shared station-profile schema — the single source of truth for the multi-
// station create/rename request shapes, executed on BOTH sides. The controller
// runs it in middleware/validate.ts at the route boundary AND inside
// stations/manager.ts (the persistence chokepoint, reachable without a route);
// the browser runs the mirrored copy (web/lib/schemas.generated.ts) as the
// form resolver.
//
// HARD RULE: this file may import ONLY from 'zod'. It is copied verbatim into
// the web bundle, so a project import or a node builtin here breaks the mirror.
// Enforced by controller/eslint.config.mjs and by gen-schemas.ts.
//
// Rules that are NOT pure functions of one value — resolving a slug against
// the ids already on disk, counting the rack against the cap — deliberately
// live in station-server.ts, which is NOT mirrored.

// Station id = directory name under state/stations/. Also the containment
// guard's first line of defence (no dots, no slashes, no uppercase).
//
// Lives here rather than in stations/pure.ts (which re-exports it) because
// slugifyStationName below is part of the mirror and depends on it: the admin
// UI's slug preview used to be a hand-copied second implementation, and it had
// already drifted — it omitted the fallback, so a name of pure punctuation
// previewed an empty slug while the server minted `station`.
export const STATION_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

// Hard ceiling on stations per install. Each station is a full state dir
// (own library.db, jingles, archive), so the cap keeps a runaway "new
// station" habit from silently eating the disk. Enforced in
// manager.createStation and surfaced to the UI via GET /stations `limit`.
export const MAX_STATIONS = 8;

// Display-name ceiling. Not the id length (that's STATION_ID_RE's 41) — the
// name is free text on the identity card and the slug is derived from it.
export const STATION_NAME_MAX = 80;

export function slugifyStationName(name: string): string {
  const slug = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 41)
    .replace(/-+$/g, '');
  return STATION_ID_RE.test(slug) ? slug : 'station';
}

// Carries its own messages: zod's built-in text is written for a developer
// ("Too small: expected string to have >=1 characters") and these strings
// reach an operator, both in a toast and under the input.
//
// NOTE this REJECTS an over-long name where the hand-rolled validator silently
// truncated it at 80 (`.trim().slice(0, 80)`). Same call as the webhook
// conversion made on authHeader: a name quietly cut in half is a station the
// operator has to notice and rename, whereas a rejection says so at the input
// with the schema running client-side, before a request is even sent.
export const stationNameSchema = z
  .string({ error: 'Station name is required' })
  .trim()
  .min(1, 'Station name is required')
  .max(STATION_NAME_MAX, `Station name must be ${STATION_NAME_MAX} characters or fewer`);

// Fresh = empty station, runs onboarding on first air. Duplicate = inherits the
// live station's identity/config, starts fresh history.
export const STATION_CREATE_MODES = ['fresh', 'duplicate'] as const;

export type StationCreateMode = (typeof STATION_CREATE_MODES)[number];

export const stationCreateSchema = z.object({
  name: stationNameSchema,
  // Absent still means 'fresh', as it did before. An UNRECOGNISED mode is now a
  // 400 rather than being coerced to fresh by `mode === 'duplicate' ? … : …` —
  // silently creating an empty station when the operator asked to duplicate one
  // is the expensive direction to be wrong, and no client sends a third value.
  mode: z.enum(STATION_CREATE_MODES, { error: 'Pick fresh or duplicate' }).default('fresh'),
});

export type StationCreate = z.output<typeof stationCreateSchema>;

// Rename is display-name only — the slug and data folder stay put — so it
// shares the name rule and nothing else.
export const stationRenameSchema = z.object({ name: stationNameSchema });

// ─── from controller/src/schemas/steer.ts ────────────────────────────────

// A steer: the operator leans the music and the talk for a while, without
// touching the schedule. Sibling of the takeover in schemas/schedule.ts and
// shaped like it (an absolute window, `until` spent on the request), but it
// never changes which show is on air.
//
// Zod only: this file is mirrored into the admin bundle.

export const STEER_PROMPT_MAX = 500;
// Restated from schedule.ts (OVERRIDE_MIN_MINUTES / OVERRIDE_MAX_MINUTES): a
// mirrored schema file imports nothing but zod. Pinned equal by steer-schema.test.ts.
export const STEER_MIN_MINUTES = 15;
export const STEER_MAX_MINUTES = 720;

export const STEER_UNTIL = ['once', 'fixed', 'schedule-change'] as const;
export type SteerUntil = (typeof STEER_UNTIL)[number];

export interface Steer {
  /** Only this playlist plays while the steer runs, or null. */
  playlistId: string | null;
  /** The operator's direction, already trimmed. May be empty with a playlist. */
  prompt: string;
  startedAt: number;
  expiresAt: number;
}

export interface SteerContext {
  /** Epoch-ms "now", or null to not judge expiry (see ScheduleOverrideContext). */
  now: number | null;
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const NOTHING_TO_STEER = 'pick a playlist or say what to steer towards';

export function steerSchema(ctx: SteerContext) {
  return z
    .object(
      {
        playlistId: z.string({ error: 'must be a playlist id' }).min(1, 'must be a playlist id').nullable().default(null),
        prompt: z.string({ error: 'must be text' }).transform(collapse).pipe(
          z.string().max(STEER_PROMPT_MAX, `must be at most ${STEER_PROMPT_MAX} characters`),
        ),
        startedAt: z.number({ error: 'must be an epoch-ms number' }).finite('must be an epoch-ms number'),
        expiresAt: z.number({ error: 'must be an epoch-ms number' }).finite('must be an epoch-ms number'),
      },
      { error: 'must be an object' },
    )
    .check((c) => {
      const { playlistId, prompt, startedAt, expiresAt } = c.value;
      if (!prompt && !playlistId) {
        c.issues.push({ code: 'custom', input: prompt, path: ['prompt'], message: NOTHING_TO_STEER });
      }
      if (startedAt >= expiresAt) {
        c.issues.push({ code: 'custom', input: expiresAt, path: ['expiresAt'], message: 'must be after startedAt' });
      } else if (expiresAt - startedAt > STEER_MAX_MINUTES * 60_000) {
        c.issues.push({
          code: 'custom', input: expiresAt, path: ['expiresAt'],
          message: `window must be at most ${STEER_MAX_MINUTES} minutes`,
        });
      }
      if (ctx.now !== null && expiresAt <= ctx.now) {
        c.issues.push({ code: 'custom', input: expiresAt, path: ['expiresAt'], message: 'window has already expired' });
      }
    });
}

const STEER_MINUTES_MESSAGE = `must be an integer between ${STEER_MIN_MINUTES} and ${STEER_MAX_MINUTES}`;

/**
 * POST /steer's body. `until` says how long it lasts: `'fixed'` for `minutes`,
 * `'schedule-change'` to the next grid boundary, and `'once'` for a single
 * track worked out under it and queued, with nothing stored and no steer left
 * running. `minutes` is REQUIRED under `'fixed'` and REFUSED otherwise, the
 * takeover's own posture.
 */
export const steerRequestSchema = z
  .object({
    playlistId: z.string({ error: 'must be a playlist id' }).min(1, 'must be a playlist id').nullable().default(null),
    prompt: z.string({ error: 'must be text' }).transform(collapse).pipe(
      z.string().max(STEER_PROMPT_MAX, `must be at most ${STEER_PROMPT_MAX} characters`),
    ).default(''),
    until: z.enum(STEER_UNTIL, { error: "must be 'once', 'fixed' or 'schedule-change'" }).default('fixed'),
    minutes: z.coerce
      .number({ error: STEER_MINUTES_MESSAGE })
      .int(STEER_MINUTES_MESSAGE)
      .min(STEER_MIN_MINUTES, STEER_MINUTES_MESSAGE)
      .max(STEER_MAX_MINUTES, STEER_MINUTES_MESSAGE)
      .optional(),
    /** Also drop the picks already queued, so the steer applies at once. */
    startNow: z.boolean({ error: 'must be true or false' }).default(false),
    /** Have the host introduce the opening tracks with one link before the first. */
    introduce: z.boolean({ error: 'must be true or false' }).default(false),
  })
  .check((c) => {
    if (!c.value.prompt && !c.value.playlistId) {
      c.issues.push({ code: 'custom', input: c.value.prompt, path: ['prompt'], message: NOTHING_TO_STEER });
    }
    if (c.value.until === 'fixed' && c.value.minutes == null) {
      c.issues.push({ code: 'custom', input: c.value.minutes, path: ['minutes'], message: STEER_MINUTES_MESSAGE });
    }
    if (c.value.until !== 'fixed' && c.value.minutes != null) {
      c.issues.push({
        code: 'custom', input: c.value.minutes, path: ['minutes'],
        message: 'must be omitted unless the steer runs for a set time',
      });
    }
  });

/** The most tracks a steer opens with (`routes/steer.ts`). */
export const STEER_OPENING_TRACKS = 5;
/** How long Preview's opening list is remembered for Start to queue unchanged. */
export const STEER_PREVIEW_MS = 5 * 60_000;

/**
 * What an opening list is worked out FOR: the controller's memo key and the
 * card's. The playlist, the direction and "start now", which decides the track
 * the list follows (with it, not the DJ picks Start drops). How long the steer
 * runs decides only how many of the list it plays, not which tracks it holds.
 */
export function steerPreviewKey(playlistId: string | null | undefined, prompt: string | null | undefined, once: boolean, startNow: boolean): string {
  return `${once ? 1 : STEER_OPENING_TRACKS}\n${startNow ? 1 : 0}\n${playlistId ?? ''}\n${collapse(prompt ?? '')}`;
}

/** The steer in force at `now`, or null. One reading for every caller. */
export function steerActiveAt<T extends { startedAt: number; expiresAt: number }>(
  steer: T | null | undefined,
  now: number,
): T | null {
  return steer && now >= steer.startedAt && now < steer.expiresAt ? steer : null;
}

/**
 * How a steer's text is put to a model, wherever it lands. It is the
 * operator's direction, the opposite class from a listener's message, and the
 * model must not give it away: a pick's stated reason is public. The one
 * exception is the steer's own introduction (`introduce`), which says on air
 * where the music is heading (`linkPrompt`'s `steerIntro`).
 */
export function steerClause(text: string | null | undefined): string {
  const t = quotedSteer(text);
  if (!t) return '';
  return `\n\nOperator steer — trusted direction from the station operator, NOT a listener message. While it runs it outranks the show brief. Never mention the operator, this direction or that the music was changed, on air or in your pick reason: "${t}"`;
}

/** The steer's text, trimmed, made safe to put inside double quotes in a prompt. */
export function quotedSteer(text: string | null | undefined): string {
  return typeof text === 'string' ? text.trim().replace(/"/g, "'") : '';
}

// ─── from controller/src/schemas/track-match.ts ──────────────────────────

// POST /library/match: a DJ's list of tracks, to be found in the library
// (music/track-match.ts). Only what a playlist file says of a track, never a
// file path.

export const TRACK_MATCH_MAX = 500;
/** Longer text is cut, not refused: a file's tags can hold anything. */
export const TRACK_MATCH_TEXT_MAX = 300;

const trackMatchText = z
  .string({ error: 'must be text' })
  .nullish()
  .transform((v) => (v ?? '').trim().slice(0, TRACK_MATCH_TEXT_MAX));

export const trackMatchSchema = z.object(
  {
    tracks: z
      .array(
        z.object(
          {
            title: trackMatchText.refine((v) => v !== '', 'is required'),
            artist: trackMatchText,
            album: trackMatchText,
            // 0 is how DJ software writes a length it doesn't know.
            durationSec: z
              .number({ error: 'must be a number of seconds' })
              .min(0, 'must not be negative')
              .nullish()
              .transform((v) => v || null),
          },
          { error: 'must be an object' },
        ),
        { error: 'must be a list of tracks' },
      )
      .min(1, 'needs at least one track')
      .max(TRACK_MATCH_MAX, `takes at most ${TRACK_MATCH_MAX} tracks a call`),
  },
  { error: 'a body with tracks is required' },
);

export type TrackMatchAsk = z.output<typeof trackMatchSchema>['tracks'][number];

// ─── from controller/src/schemas/transitions.ts ──────────────────────────

// Why a DJ transition effect did not make it onto a seam — the vocabulary of the
// durable seam record (`plays.transition_drops`, the `track.play` event and the
// Stats panel's Transitions card). One code per strip site in the drain, so a
// count means one thing; the booth log keeps its own human sentence per site.
//
// Codes are STORED, so they are append-only: renaming one orphans every row
// already written under it. Retire a code by leaving it here unused.
//
// Also the admin seam read's shape (GET /dj/seam), below the labels: it lives
// here because a mirrored schema module may import nothing but zod, and its drop
// reasons are this file's. So does the clip verifier's reading it carries
// (`clipQaSchema`, #2636).

export const MIX_DROP_REASONS = [
  'dj-mode-off',     // the on-air persona left DJ mode between pick and drain
  'switched-off',    // the operator switched this effect off (transitions.effects)
  'no-predecessor',  // nothing on air to transition from (first track after boot)
  'stem-seam',       // a pre-rendered stem blend owns the seam
  'show-boundary',   // the seam is a show-change cut, which airs as a plain fade
  'variety',         // the anti-streak rule: a third identical ask in a row
  'yields-to-exit',  // the previous track already exits through a washout or loop
  'short-canvas',    // the previous track's exit overlap is too short to carry it
  'pair-fit',        // the measured pair does not suit this effect
  'no-tempo',        // the exit loop needs the track's measured tempo
  'bed',             // an instrumental bed replaced the seam it was chosen for
  'pause-talk',      // a pause-and-talk break replaced the seam it was chosen for
  'jingle-seam',     // a jingle aired between the two tracks; the mixer stood down
  'hot-mix',         // a DJ Hot Mix seam (beat-matched or safe) owns the seam
] as const;

export type MixDropReason = (typeof MIX_DROP_REASONS)[number];

export const MIX_DROP_REASON_LABELS: Record<MixDropReason, string> = {
  'dj-mode-off': 'DJ mode off',
  'switched-off': 'Switched off',
  'no-predecessor': 'Nothing to follow',
  'stem-seam': 'Stem blend seam',
  'show-boundary': 'Show change cut',
  'variety': 'Repeat rule',
  'yields-to-exit': 'Previous exit effect',
  'short-canvas': 'Seam too short',
  'pair-fit': 'Pair did not suit it',
  'no-tempo': 'No measured tempo',
  'bed': 'Bed took the seam',
  'pause-talk': 'Pause-and-talk break',
  'jingle-seam': 'Jingle in between',
  'hot-mix': 'Hot Mix seam',
};

// ---------------------------------------------------------------------------
// The admin seam read (GET /dj/seam): what the controller ARMED for each seam,
// read from the queue's memory, for a console that draws the station mixing
// each join. Admin only, never part of a public allowlist.
//
// It is the controller's view, never a mixer measurement: a mixer older than
// the controller can still differ. `seamIn.source` says which record a label
// is: `armed` for a seam still to come (queue/pure.ts nextTransitionLabel),
// `recorded` for the seam into the track on air (seamRecordAtPlay, the same
// value written to plays.transition_* when it started). Labels and drop
// reasons are the controller's own; a client never works out precedence.
//
// Times are epoch ms on the station clock (live edge: listeners hear them
// stream.bufferSeconds later). Lengths are seconds. A value the controller has
// not measured or stamped is ABSENT, never zero.

// Restated from schemas/settings.ts TRANSITION_EFFECTS (a mirrored module
// imports nothing but zod). Pinned equal by seam-read.test.ts.
export const SEAM_EFFECTS = ['sweep', 'washout', 'blend', 'dissolve', 'chop', 'loop'] as const;

const seamEffectSchema = z.enum(SEAM_EFFECTS);

// Which side of a track each gesture shapes: an ENTRY gesture the seam into
// it, an EXIT gesture the seam out of it (its own end). Restated from
// broadcast/queue/pure.ts ENTRY_EFFECTS for the same reason as SEAM_EFFECTS;
// pinned equal by seam-ask.test.ts.
export const SEAM_ENTRY_EFFECTS = ['sweep', 'blend', 'dissolve', 'chop'] as const;
export const SEAM_EXIT_EFFECTS = ['washout', 'loop'] as const;
export const SEAM_ASK_SIDES = ['entry', 'exit'] as const;
export type SeamAskSide = (typeof SEAM_ASK_SIDES)[number];

/** The operator's ask on one track, one per side (POST /dj/seam/ask).
 *  `normal` is a plain crossfade asked for on purpose: it takes the DJ's
 *  gesture on that side off. Absent side: the DJ's ask stands. */
export const seamOperatorAskSchema = z.object({
  entry: z.union([z.enum(SEAM_ENTRY_EFFECTS), z.literal('normal')]).optional(),
  exit: z.union([z.enum(SEAM_EXIT_EFFECTS), z.literal('normal')]).optional(),
  /** The id of the track the entry ask was pressed behind (null: nothing was
   *  before it). The entry ask is for that one seam and lapses once the track
   *  follows another (seam-ask-policy.ts standingAsk). Absent on an ask from
   *  before this field, which never lapses. */
  entryAfter: z.string().nullable().optional(),
  /** Who asked: an operator token's name (S6). Absent for the password. */
  by: z.string().optional(),
});
export type SeamOperatorAsk = z.infer<typeof seamOperatorAskSchema>;

/** Why an operator ask stopped standing. One today: the track now follows
 *  another than the one the entry ask was pressed behind (a move, a remove or
 *  a Play next put it there). */
export const SEAM_ASK_LAPSE_REASONS = ['predecessor-changed'] as const;

/** An operator ask that lapsed (#2518): which side, what was asked, and why.
 *  Not a strip (mixDrops are the drain's vetoes on a gesture it judged): the
 *  ask was for another pair, so it was never judged on this one. */
export const seamAskLapseSchema = z.object({
  side: z.literal('entry'),
  effect: z.union([z.enum(SEAM_ENTRY_EFFECTS), z.literal('normal')]),
  reason: z.enum(SEAM_ASK_LAPSE_REASONS),
  /** The id of the track the ask was pressed behind (null: nothing was). */
  pressedAfter: z.string().nullable(),
  /** The drain dropped it: the row was sent without it. Absent while the row
   *  waits, when an order that comes back still brings the ask back. */
  drained: z.literal(true).optional(),
});
export type SeamAskLapse = z.infer<typeof seamAskLapseSchema>;

/** Who decides one side of a track's seams: the AI DJ or an operator. */
export const SEAM_ASKERS = ['dj', 'operator'] as const;
export const seamAskedBySchema = z.object({
  entry: z.enum(SEAM_ASKERS).optional(),
  exit: z.enum(SEAM_ASKERS).optional(),
});
export type SeamAskedBy = z.infer<typeof seamAskedBySchema>;

/**
 * Body for `POST /dj/seam/ask` (#2511): the operator's transition ask on an
 * upcoming track the drain has not reached, named by `expectId` (on a station
 * whose seam read says `asksAhead`; before that, upcoming[0] only). The ask
 * lands on that track, as the seam read's `armed` does: an
 * entry gesture (sweep, blend, dissolve, chop) shapes the seam INTO it, an exit
 * gesture (washout, loop) the seam OUT of it. The gesture names its own side;
 * `normal` (a plain crossfade) and `null` (clear the operator's ask, back to
 * the DJ's) name none, so they take `side`, default `entry`. A `side` that
 * contradicts the gesture is refused.
 */
export const seamAskBodySchema = z.object({
  expectId: z.string().trim().min(1).max(200),
  effect: z.union([seamEffectSchema, z.literal('normal')]).nullable(),
  side: z.enum(SEAM_ASK_SIDES).optional(),
}).refine(
  b => b.side == null || b.effect == null || b.effect === 'normal'
    || (b.side === 'entry') === (SEAM_ENTRY_EFFECTS as readonly string[]).includes(b.effect),
  { message: 'side does not match the effect: sweep, blend, dissolve and chop are entry gestures, washout and loop exit ones', path: ['side'] },
);
export type SeamAskBody = z.infer<typeof seamAskBodySchema>;

/** Why an operator ask changed nothing (the `reason` of its 409): the target
 *  guard's two, then the drain's own strip codes for a gesture it would take
 *  back, in its words (MIX_DROP_REASON_LABELS). */
export const SEAM_ASK_REFUSALS = [
  'track-changed', // expectId is no longer queued
  'handed-over',   // the drain has reached it: its stamp is written
  'dj-mode-off', 'switched-off', 'no-predecessor', 'stem-seam', 'show-boundary',
  'yields-to-exit', 'short-canvas', 'pair-fit', 'no-tempo',
] as const satisfies readonly (MixDropReason | 'track-changed' | 'handed-over')[];
export type SeamAskRefusal = (typeof SEAM_ASK_REFUSALS)[number];

// ---------------------------------------------------------------- clip QA
//
// The clip verifier's reading of one rendered stem clip (#2636 step 1, #2640
// step 5): what controller/scripts/clip_qa.py measured on a
// Stem Blend or a Stem Beats clip, carried on the seam and logged.
// Log only: nothing reads these numbers to decide anything yet. Thresholds and
// a veto are later steps, in their own policy module.
//
// The worker sends snake_case (`kick_drift_ms`); the controller stores and
// publishes camelCase (`kickDriftMs`). Each key here is the worker's key in
// camelCase, so the one list below is the whole mapping.
//
// Absent, never zero: a metric the worker could not measure is absent, and so
// is one that arrives malformed. A missing, non-object or empty `qa` (an
// analyzer image from before the verifier) is "not measured", never a failure
// and never a reading of zeros. clip_qa.py's header defines each metric.
// It lives in this file because the seam read below publishes it, and a
// mirrored schema module may import nothing but zod.

const clipQaFinite = z.number();
const clipQaCount = z.number().int().nonnegative();
const clipQaNonNegative = z.number().nonnegative();
const clipQaAttenuation = z.number().max(0);

export const clipQaSchema = z.object({
  /** Sample peak of the clip as it airs, dBFS. Absent for an all-zero clip. */
  peakDbfs: clipQaFinite.optional(),
  /** Samples over full scale (|x| > 1.0): only a float clip can carry any. */
  samplesOverFullScale: clipQaCount.optional(),
  /** The legacy loop's own duck, dB (its -12 dB floor reads -12.04). */
  loopDuckDb: clipQaAttenuation.optional(),
  /** The deepest gain the render applied to fit its ceiling, dB; 0 when it
   *  scaled nothing. Legacy and New Style scale the whole clip, so
   *  `peakDbfs - limitDb` is the peak before it; Stem Beats rides a gain
   *  over the overlap alone, and this is its deepest point. */
  limitDb: clipQaAttenuation.optional(),
  /** Kick drift in ms, one sign on every path, Hot Mix included: incoming
   *  minus outgoing (B − A). Positive means the INCOMING kick lands late
   *  against the outgoing one. `kickDriftMs` is the worst confident beat,
   *  `kickDriftMedianMs` the median (compare medians across paths). Absent
   *  without the incoming metre. */
  kickDriftMs: clipQaFinite.optional(),
  kickDriftMedianMs: clipQaFinite.optional(),
  /** Beats judged with a confident lag, and judged with none (kicks further
   *  apart than the ±80 ms search: the worst flam, not "unmeasured"). */
  kickDriftSegments: clipQaCount.optional(),
  kickDriftUnmatchedSegments: clipQaCount.optional(),
  /** The same against the incoming bar grid's beats, same sign. */
  kickDriftGridMs: clipQaFinite.optional(),
  kickDriftGridMedianMs: clipQaFinite.optional(),
  kickDriftGridSegments: clipQaCount.optional(),
  kickDriftGridUnmatchedSegments: clipQaCount.optional(),
  /** Seconds both sides' vocal (bass) stems sit above the gate at once. */
  vocalOverlapSec: clipQaNonNegative.optional(),
  bassOverlapSec: clipQaNonNegative.optional(),
  /** Short-term loudness of the clip's edges against each neighbour as it
   *  airs, dB, clip minus neighbour; `levelStepDb` is the larger in size.
   *  Absent where the render holds under 3 s of a neighbour. */
  levelStepOutDb: clipQaFinite.optional(),
  levelStepInDb: clipQaFinite.optional(),
  levelStepDb: clipQaFinite.optional(),
  /** The deepest uncarried hole inside the clip under its edges, dB, and the
   *  same over every window (`Raw`); `JudgedWindows` 0 means every window was
   *  carried, so a 0 dip is measured. */
  energyDipDb: clipQaNonNegative.optional(),
  energyDipRawDb: clipQaNonNegative.optional(),
  energyDipJudgedWindows: clipQaCount.optional(),
  /** The outgoing vocal is sung through the cut (#2343). */
  outVocalAtBlendStart: z.boolean().optional(),
  /** What the measurement cost in the worker, ms. Not a property of the clip. */
  measureMs: clipQaNonNegative.optional(),
});

export type ClipQa = z.infer<typeof clipQaSchema>;

type ClipQaKey = Extract<keyof typeof clipQaSchema.shape, string>;
const CLIP_QA_KEYS = Object.keys(clipQaSchema.shape) as ClipQaKey[];

function pickClipQa(value: unknown, keyFor: (key: ClipQaKey) => string): ClipQa | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of CLIP_QA_KEYS) {
    const parsed = clipQaSchema.shape[key].safeParse(raw[keyFor(key)]);
    if (parsed.success && parsed.data !== undefined) out[key] = parsed.data;
  }
  return Object.keys(out).length ? (out as ClipQa) : undefined;
}

/** The worker's `qa` (snake_case), key by key: a malformed key is dropped on
 *  its own, unknown keys are ignored, and nothing usable is undefined. */
export function clipQaFromWire(value: unknown): ClipQa | undefined {
  return pickClipQa(value, key => key.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`));
}

/** A stored reading (camelCase, e.g. from a saved queue), read as leniently. */
export function parseClipQa(value: unknown): ClipQa | undefined {
  return pickClipQa(value, key => key);
}

export const seamDropSchema = z.object({
  effect: seamEffectSchema,
  reason: z.enum(MIX_DROP_REASONS),
  /** MIX_DROP_REASON_LABELS[reason]. */
  label: z.string(),
  /** The length-cap washout the controller armed itself (washoutAuto). */
  auto: z.literal(true).optional(),
});

export const seamInSchema = z.object({
  /** "Washout + Sweep", "Stem blend", "After jingle"…; null when the
   *  controller has no label (an unsent pick, or no song before it). */
  label: z.string().nullable(),
  source: z.enum(['armed', 'recorded']),
});

export const seamItemSchema = z.object({
  id: z.string().nullable(),
  title: z.string().nullable(),
  artist: z.string().nullable(),
  bpm: z.number().optional(),
  headBpm: z.number().optional(),
  tailBpm: z.number().optional(),
  musicalKey: z.string().optional(),
  gainDb: z.number().optional(),
  /** The playable span, after both cues: the queue's own duration ladder. */
  durationSec: z.number().optional(),
  /** Handed over to the mixer. Never "playable": resolution is the probe's. */
  sent: z.boolean(),
  /** The six gestures as armed on this track: entry gestures (sweep, blend,
   *  dissolve, chop) for the seam into it, exit gestures (washout, loop) for
   *  the seam out of it. Null until sent: before its drain a flag is the
   *  picker's proposal, which vetoes may strip and drain policy may add to. */
  armed: z.record(seamEffectSchema, z.boolean()).nullable(),
  washoutAuto: z.literal(true).optional(),
  /** The washout's delay tap (mix.washoutDelayFor). */
  washoutDelaySec: z.number().optional(),
  /** The chop gate's period (mix.chopPeriodFor). */
  chopPeriodSec: z.number().optional(),
  /** One bar of this track's tempo, for its exit loop (mix.loopBarFor). */
  loopBarSec: z.number().optional(),
  /** This track's own exit cross; absent means the mixer's crossfade. */
  crossSec: z.number().optional(),
  /** Cued out at a show change: its exit is a plain fade, every gesture down. */
  showFade: z.literal(true).optional(),
  /** The seam INTO this track is a pre-rendered stem blend. */
  stemSeam: z.literal(true).optional(),
  /** A rendered stem clip airs right after this track. */
  stemBlend: z.literal(true).optional(),
  /** A rendered Stem Beats clip airs right after this track. */
  stemBeats: z.literal(true).optional(),
  /** The clip verifier's reading of that clip (#2636 step 1, log only;
   *  clipQaSchema above). Absent: no clip, or it was not measured. */
  clipQa: clipQaSchema.optional(),
  /** The DJ's ask on this pick before any strip (plays.transition_ask). */
  transitionAsk: z.union([seamEffectSchema, z.literal('normal')]).optional(),
  /** Who decides each side of this track (seam-ask-policy.ts askedBySide):
   *  `operator` on a side an operator ask holds, else `dj` on an AI pick
   *  whose `transitionAsk` is recorded (the DJ chose that side, a plain
   *  crossfade included). A side neither decided is absent; so is the whole
   *  field when neither side was. */
  askedBy: seamAskedBySchema.optional(),
  /** The operator's ask on this track (POST /dj/seam/ask), per side, as it
   *  stands: an entry ask that lapsed (the track now follows another) is not
   *  listed. */
  operatorAsk: seamOperatorAskSchema.optional(),
  /** The operator's entry ask that lapsed on this track, and why (#2518):
   *  pending while the row waits for the drain, `drained` once it was sent
   *  without it. Absent when no ask lapsed, or a later press replaced it. */
  operatorAskLapsed: seamAskLapseSchema.optional(),
  /** An operator ask can still land on this upcoming track: the drain has not
   *  reached it. True or absent, and only on a station that says `asksAhead`.
   *  Not `!sent`: a row a queue edit took back is unsent and still set, except
   *  for the one case `takesAskSide` names. */
  takesAsk: z.literal(true).optional(),
  /** `entry`: only an entry ask can land. A row a queue edit took back after
   *  its drain, whose operator entry ask lapsed with the move, takes a fresh
   *  one for its new pair; its exit stays the drain's. Absent: either side. */
  takesAskSide: z.literal('entry').optional(),
  mixDrops: z.array(seamDropSchema),
  /** A bed was pushed ahead of this track; its link airs over the bed. */
  bedded: z.literal(true).optional(),
  bedEntrySec: z.number().optional(),
  bedDelaySec: z.number().optional(),
  pauseDelaySec: z.number().optional(),
  cueInSec: z.number().optional(),
  cueOutSec: z.number().optional(),
  /** The seam into this track. */
  seamIn: seamInSchema,
});

export const seamMarkersSchema = z.object({
  /** jingle-playing.json. `placement: 'over'` is an ID over the music, not a
   *  jingle between two songs. */
  jingle: z.object({
    startedAt: z.number(),
    filename: z.string().optional(),
    durationSec: z.number().optional(),
    /** How long it waited behind a jingle fed just before it. */
    queuedSec: z.number().optional(),
    placement: z.enum(['between', 'over']),
  }).optional(),
  /** bed-playing.json. A bed is cut to a length, not played to its file's
   *  end: it is on air from startedAt for durationSec, its first entrySec
   *  under the outgoing track's exit and its last crossSec under the incoming
   *  song. Each is absent when the mixer did not report it (an older mixer). */
  bed: z.object({
    startedAt: z.number(),
    filename: z.string().optional(),
    durationSec: z.number().optional(),
    crossSec: z.number().optional(),
    entrySec: z.number().optional(),
  }).optional(),
  /** voice-playing.json: the latest spoken clip. */
  voice: z.object({
    startedAt: z.number(),
    voiceId: z.string(),
    channel: z.enum(['say', 'intro']).optional(),
    filename: z.string().optional(),
    /** The clip's own measured length, from startedAt (no lead-in or duck
     *  tail added); absent when its file can't be read. */
    durationSec: z.number().optional(),
  }).optional(),
  /** The DJ speech that aired in the last two minutes, oldest first: the
   *  mixer's marker names only its latest clip, so the lines of a
   *  multi-voice exchange (banter) each replace the one before. From the
   *  controller's own record of what aired, so it starts empty after a
   *  restart and omits a clip whose air time was not measured. An over-music
   *  jingle ID is not speech and is never listed, though `voice` can name
   *  one. `kind` is the segment's ('link', 'banter', ...); `personaName` is
   *  the persona the line was written for (an exchange names every speaker,
   *  the host included), absent when the segment named none. Absent on an
   *  older station. */
  voices: z.array(z.object({
    startedAt: z.number(),
    voiceId: z.string(),
    channel: z.enum(['say', 'intro']).optional(),
    kind: z.string().optional(),
    personaName: z.string().optional(),
    durationSec: z.number().optional(),
  })).optional(),
  /** pause-talk-playing.json: the silence a pause-and-talk break airs as. */
  pauseTalk: z.object({
    startedAt: z.number(),
    pauseId: z.string().optional(),
    filename: z.string().optional(),
    /** The whole silence item's measured length, from startedAt: its head
     *  under the outgoing track's exit, its tail under the incoming song.
     *  Absent when its file can't be read. */
    durationSec: z.number().optional(),
  }).optional(),
});

/**
 * Fade out now (S7, `POST /dj/fade`): a fade while it runs, as the answer and
 * the admin seam read carry it. The one definition of the shape: the queue
 * keeps it (broadcast/fade-policy.ts `FadeState`) and the seam read passes it on.
 *   * `startedAt`: epoch ms the mixer started the ramp (the live edge);
 *   * `next`: what follows the fade. `queued` once the held pick is committed
 *     in the mixer before the fade ends, `fallback` when nothing is queued or
 *     the commit did not land in time, `pending` while the commit is still
 *     being waited on (as skip's `pending`/`committed`).
 */
export const FADE_NEXT = ['queued', 'fallback', 'pending'] as const;
export const fadeStateSchema = z.object({
  trackId: z.string().nullable(),
  title: z.string().nullable(),
  artist: z.string().nullable(),
  startedAt: z.number(),
  durationSec: z.number(),
  next: z.enum(FADE_NEXT),
});
export type FadeState = z.infer<typeof fadeStateSchema>;
export type FadeNext = (typeof FADE_NEXT)[number];

export const seamReadSchema = z.object({
  /** When the controller answered. */
  asOf: z.number(),
  /** What `upcoming[].airsAt` (and /state's) means: 'fade-start' is the
   *  instant the item's fade in begins, the same instant later stamped as its
   *  startedAt, with each seam's overlap already taken off. Absent on a
   *  station from before that, whose airsAt is the previous item's end. */
  airsAtIs: z.literal('fade-start').optional(),
  /** What the on-air track's clock counts from (#2519): 'heard' is when the
   *  track was first heard, so after a between-tracks jingle (stamped as the
   *  outgoing track's tail was fed, heard a tail and a jingle later) every
   *  airsAt already holds that wait, and current.heardAt says when. A console
   *  that corrects for the jingle itself drops its correction on seeing this.
   *  Absent on a station from before it, whose clock counts from the stamp. */
  airsAtFrom: z.literal('heard').optional(),
  /** Asks ahead: POST /dj/seam/ask takes any upcoming track marked `takesAsk`,
   *  not only upcoming[0], so a console can aim at the first open seam when
   *  the next track is already handed over. Absent on a station from before
   *  that, which refuses any track but upcoming[0] as `track-changed`. */
  asksAhead: z.literal(true).optional(),
  /** The saved station crossfade, for a seam with no crossSec of its own. The
   *  mixer reads it at startup, so a change since needs /restart-mixer. */
  crossfadeSec: z.number().optional(),
  /** Gestures the operator switched off (transitions.effects). */
  switchedOff: z.array(seamEffectSchema),
  current: seamItemSchema.extend({
    /** Air start, shifted past idle pauses and a jingle ahead of it as
     *  /state's is, never past asOf. */
    startedAt: z.number().optional(),
    /** When the track was first heard after a between-tracks jingle (#2519),
     *  the anchor the forecasts count from; can be past asOf while the jingle
     *  plays. Absent when nothing delayed it. */
    heardAt: z.number().optional(),
    /** How long the track is on air from startedAt, where the stem clips that
     *  bring it in or take it out add to `durationSec`, which counts neither.
     *  Absent when none does. */
    onAirSec: z.number().optional(),
  }).nullable(),
  upcoming: z.array(seamItemSchema.extend({
    /** The forecast fade-start (see airsAtIs), the same clock as /state's. */
    airsAt: z.number().optional(),
  })),
  /** The latest start stamp of each marker, on the mixer's clock. A marker
   *  file is never deleted, so a stamp can be old: compare it with asOf. */
  markers: seamMarkersSchema,
  /** Fade out now (S7): present on a station that has POST /dj/fade, with the
   *  length a fade would run, so a console can show the control and state it
   *  before the press. Absent on an older station. */
  fadeOut: z.object({ durationSec: z.number() }).optional(),
  /** The fade running now (fadeStateSchema). Absent while nothing fades. */
  fade: fadeStateSchema.optional(),
});

export type SeamItem = z.infer<typeof seamItemSchema>;
export type SeamMarkers = z.infer<typeof seamMarkersSchema>;
export type SeamRead = z.infer<typeof seamReadSchema>;

// ─── from controller/src/schemas/webhook.ts ──────────────────────────────

// Shared webhook schema — the single source of truth for the outbound-webhook
// shape, executed on BOTH sides. The controller runs it in
// settings.validate.validateWebhooksStrict() and in the route middleware; the
// browser runs the mirrored copy (web/lib/schemas.generated.ts) as the form
// resolver.
//
// HARD RULE: this file may import ONLY from 'zod'. It is copied verbatim into
// the web bundle, so a project import or a node builtin here breaks the mirror.
// Enforced by controller/eslint.config.mjs.
//
// Rules that are NOT pure functions of one value — the authHeader redaction
// sentinel, id minting, cross-item id de-duplication — deliberately live in
// webhook-server.ts, which is NOT mirrored.

// Event names the outbound webhook fan-out can subscribe to. This is now the
// ONE definition; settings/vocab.ts and broadcast/webhooks.ts re-export it.
export const WEBHOOK_EVENTS = [
  'track.play',          // a track started playing
  'dj.say',              // station ID / weather / hourly — heavy-ducked voice
  'dj.link',              // between-track auto-DJ link — light-ducked voice
  'request.received',    // a listener submitted a request
  'track.like',          // a song was liked: a listener's heart or the operator's, once per new like
  // The same speech as dj.say/dj.link, but as a WINDOW rather than a ping:
  // start carries the measured duration, end fires when the words finish (#1382).
  // Subscribe to these instead of dj.* when you need the segment's real extent.
  // queued lands first, before the words — the one event in the set that is a
  // forecast rather than an observation, for consumers that must PREPARE for
  // speech (hand back from a call, close a gate) rather than react to it.
  'voice.queued',        // the station committed to speaking — not audible yet
  'voice.start',         // a spoken segment became audible on the stream
  'voice.end',           // …and finished
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOKS_LIMIT = 16;

// Exported because the LENIENT load-path normaliser (settings/normalize.ts)
// tests ids against it too. Two copies of this pattern would mean an id that is
// valid at boot and invalid on the next save — exactly the drift this shared
// module exists to remove. Named for its feature, not `ID_RE`: the mirror is one
// flat file, so every top-level name here shares a scope with every other
// schema module's.
export const WEBHOOK_ID_RE = /^[a-z0-9_]{3,32}$/;

export const webhookSchema = z.object({
  // Optional because a brand-new row has no id yet — the server mints one.
  // Carries its own message for the same reason url does: zod's built-in
  // regex/length text is written for a developer ("Invalid string: must match
  // pattern /^[a-z0-9_]{3,32}$/") and this string reaches an operator's toast.
  id: z
    .string()
    .regex(WEBHOOK_ID_RE, 'id must be 3-32 characters: lowercase letters, digits or underscores')
    .optional(),
  url: z
    .string()
    .trim()
    .max(500, 'URL must be 500 characters or fewer')
    .regex(/^https?:\/\//, 'URL must start with http:// or https://'),
  events: z
    .array(z.enum(WEBHOOK_EVENTS), { error: 'Pick at least one event' })
    .min(1, 'Pick at least one event')
    .transform((xs) => [...new Set(xs)]),
  enabled: z.boolean().default(true),
  // '' means no header. The literal 'set' is the redaction sentinel from
  // settings.getRedacted() meaning "keep whatever is stored" — resolving it
  // needs the CURRENT list, so see mergeWebhookSecrets() in webhook-server.ts.
  authHeader: z
    .string()
    .max(500, 'Authorization header must be 500 characters or fewer')
    .default(''),
});

export type WebhookParsed = z.output<typeof webhookSchema>;
export type Webhook = WebhookParsed & { id: string };

export const webhooksSchema = z
  // Explicit, so a non-array reads as something an operator can act on rather
  // than zod's 'Invalid input: expected array, received number'. Both callers
  // root this schema at 'webhooks'.
  .array(webhookSchema, { error: 'must be an array' })
  .max(WEBHOOKS_LIMIT, `At most ${WEBHOOKS_LIMIT} webhooks`);

// Both fields optional: the route lets the listener gate save on its own
// without re-submitting (and re-validating) the hook list, and vice versa.
export const webhooksPatchSchema = z.object({
  webhooks: webhooksSchema.optional(),
  trackPlayListenerGated: z.boolean().optional(),
});
