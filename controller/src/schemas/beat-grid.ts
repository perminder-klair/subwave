// Optional evidence attached to a measured window. Neither this metadata nor
// agreement with librosa qualifies a track for any kind of stem transition.
import { z } from 'zod';

export const beatGridProvenanceSchema = z.object({
  version: z.literal(1),
  backend: z.literal('beat-this-onnx'),
  model: z.enum(['small0', 'final0', 'custom']),
  modelSha256: z.string().regex(/^[a-f0-9]{64}$/),
  preprocessingVersion: z.literal(1),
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

export const beatGridSourceSchema = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
  complete: z.literal(true),
});

export type BeatGridSource = z.infer<typeof beatGridSourceSchema>;

export const beatThisModelSha256 = {
  small0: ['5cff50fb031bc4a43b036f0af4835cf60bf8d43e6ccc8a7e676ed89db53f6eaf'],
  final0: ['6ea0954f813f58cd945bd9215c0ed39330e811baa428ede6576bc32149eca965'],
} as const;
export const beatThisModelSchema = z.enum(['small0', 'final0']);

export const wholeTrackBeatGridSchema = z.object({
  status: z.enum(['ready', 'sparse']),
  version: z.literal(1),
  backend: z.literal('beat-this-onnx'),
  model: beatThisModelSchema,
  modelSha256: z.string().regex(/^[a-f0-9]{64}$/),
  preprocessingVersion: z.literal(1),
  durationMs: z.number().int().positive(),
  beatsMs: z.array(z.number().int().nonnegative()),
  downbeatsMs: z.array(z.number().int().nonnegative()),
  source: beatGridSourceSchema,
  halfBarDrop: halfBarDropSchema.optional(),
  kickBeats: kickBeatsSchema.optional(),
}).refine(grid => {
  const beats = new Set(grid.beatsMs);
  const ready = grid.beatsMs.length >= 4 && grid.downbeatsMs.length >= 2;
  const pinnedHashes: readonly string[] = beatThisModelSha256[grid.model];
  return pinnedHashes.includes(grid.modelSha256)
    && ready === (grid.status === 'ready')
    && [grid.beatsMs, grid.downbeatsMs].every(times =>
      times.every((time, i) => time <= grid.durationMs && time > (times[i - 1] ?? -1)))
    && grid.downbeatsMs.every(time => beats.has(time));
});

export type WholeTrackBeatGrid = z.infer<typeof wholeTrackBeatGridSchema>;

// Admin bodies for the Beat Grids panel (routes/library/maintenance.ts). An
// absent body reads as {}, as the hand checks these replace did; the messages
// are those checks' own, sent verbatim.
const BEAT_GRID_SETTING_ERROR = 'Invalid Beat grids setting.';
const BEAT_GRID_BACKFILL_ERROR = 'Invalid beat grid backfill limit or mode.';

/** PATCH /library/beat-grids: at least one of the three. */
export const beatGridSettingsBodySchema = z.preprocess(
  body => body ?? {},
  z.object({
    paused: z.boolean({ error: BEAT_GRID_SETTING_ERROR }).optional(),
    enabled: z.boolean({ error: BEAT_GRID_SETTING_ERROR }).optional(),
    pickTimeDevice: z.enum(['cpu', 'gpu'], { error: BEAT_GRID_SETTING_ERROR }).optional(),
  }, { error: BEAT_GRID_SETTING_ERROR }).refine(
    body => body.paused !== undefined || body.enabled !== undefined || body.pickTimeDevice !== undefined,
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
    // prepareHalfBarDrop): no grid is measured again.
    halfBarDropsOnly: z.boolean({ error: BEAT_GRID_BACKFILL_ERROR }).optional(),
  }, { error: BEAT_GRID_BACKFILL_ERROR }),
);
export type BeatGridBackfillBody = z.infer<typeof beatGridBackfillBodySchema>;

/** PATCH /library/beat-grids/backfill. */
export const beatGridBackfillPauseBodySchema = z.preprocess(
  body => body ?? {},
  z.object({ paused: z.boolean({ error: 'paused must be a boolean' }) }, { error: 'paused must be a boolean' }),
);
