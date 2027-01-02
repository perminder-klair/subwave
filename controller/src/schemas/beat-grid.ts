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
import { z } from 'zod';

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
