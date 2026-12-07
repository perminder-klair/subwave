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
