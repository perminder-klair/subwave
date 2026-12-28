// Optional evidence is validated separately from policy 3 timing. A malformed
// block must never make an otherwise usable cue or its role unavailable.
import { z } from 'zod';
import { beatGridSourceSchema, type WholeTrackBeatGrid } from '../schemas/beat-grid.js';

export const stemBeatsCueSchema = z.object({
  sourceSeconds: z.number().min(0).max(1200),
  bpm: z.number().min(60).max(190),
  strength: z.number().nonnegative(),
  reason: z.enum(['opening', 'ending']),
  barNumber: z.number().int().nonnegative().optional(),
  timingSource: z.enum(['fitted-grid', 'opening-grid']),
  timingValidated: z.boolean().optional(),
  phraseBars: z.union([z.literal(8), z.literal(16)]).optional(),
  phraseStartSeconds: z.number().min(0).max(1200).optional(),
  phraseEndSeconds: z.number().min(0).max(1200).optional(),
});
export type StemBeatsCue = z.infer<typeof stemBeatsCueSchema>;
export const stemBeatsCuesSchema = z.object({
  incoming: z.array(stemBeatsCueSchema).max(8).transform(cues => cues.filter(cue => cue.timingValidated !== false)),
  outgoing: z.array(stemBeatsCueSchema).max(8).transform(cues => cues.filter(cue => cue.timingValidated !== false)),
});

const levelValue = z.number().int().min(-1000).max(10000);
const difference = z.number().int().min(-11000).max(11000);
const drop = z.number().int().min(0).max(11000);
const index = z.number().int().nonnegative().max(2400);
const absent = z.object({ reason: z.enum(['missing_anchor', 'bounds', 'short_history', 'missing_point', 'unavailable', 'insufficient_history', 'short_interval']) }).strict();
const probe = z.union([
  z.object({ reason: z.literal('usable'), index, level: levelValue, change: difference, drop, floor: z.boolean() }).strict(),
  absent,
]);
const tail = z.union([
  z.object({ reason: z.literal('usable'), first: index, last: index, drop, floor: z.boolean() }).strict(),
  absent,
]);
const entry = z.object({
  index: z.number().int().min(0).max(7),
  timing: stemBeatsCueSchema.strict(),
  origin: z.enum(['ordinary', 'natural']),
  F: z.number().finite().nonnegative().nullable(),
  L: z.number().finite().nonnegative().nullable(),
  levels: z.object({ E: probe, L: probe, F: probe, tail }).strict(),
}).strict();
const evidence = z.object({
  version: z.literal(1), method: z.literal('mono-k-3s-v1'),
  sampleRate: z.literal(22050), firstSample: z.literal(66150), stepSamples: z.literal(11025),
  source: beatGridSourceSchema, durationMs: z.number().int().positive(),
  entries: z.array(entry).min(1).max(8),
  gridRevision: z.string().optional(),
}).strict();
export type StemBeatsEvidence = z.infer<typeof evidence>;

function sameCue(a: StemBeatsCue, b: StemBeatsCue): boolean {
  // Parsing gives both objects the same field order and preserves optional keys.
  return JSON.stringify(stemBeatsCueSchema.parse(a)) === JSON.stringify(stemBeatsCueSchema.parse(b));
}

export function parseStemBeatsEvidence(
  raw: unknown, rawOutgoing: unknown, grid: WholeTrackBeatGrid, revision: string, stored: boolean,
): StemBeatsEvidence | undefined {
  const parsed = evidence.safeParse(raw);
  const timing = z.array(stemBeatsCueSchema).max(8).safeParse(rawOutgoing);
  if (!parsed.success || !timing.success) return undefined;
  const e = parsed.data;
  const indices = timing.data.map((q, i) => q.timingValidated === false ? -1 : i).filter(i => i >= 0);
  const filteredStored = stored && e.entries.length === indices.length && e.entries.length !== timing.data.length;
  if (e.source.sha256 !== grid.source.sha256 || e.source.bytes !== grid.source.bytes
    || e.source.complete !== grid.source.complete || e.durationMs !== grid.durationMs
    || (stored && e.gridRevision !== revision) || (!filteredStored && e.entries.length !== timing.data.length)) return undefined;
  const seen = new Set<string>();
  const kept: StemBeatsEvidence['entries'] = [];
  for (let i = 0; i < e.entries.length; i++) {
    const v = e.entries[i];
    const rawIndex = filteredStored ? indices[i] : i;
    const q = timing.data[rawIndex];
    const key = JSON.stringify(q);
    if (v.index !== rawIndex || seen.has(key) || !sameCue(v.timing, q) || q.reason !== 'ending'
      || q.phraseEndSeconds == null || q.sourceSeconds >= q.phraseEndSeconds
      || q.phraseEndSeconds * 1000 > grid.durationMs + 1) return undefined;
    seen.add(key);
    const end = q.phraseEndSeconds;
    const last = grid.beatsMs.filter(b => b <= end * 1000).at(-1);
    const l = last === undefined ? null : last / 1000;
    if (v.L !== l || (v.origin === 'ordinary' ? v.F !== null :
      v.F == null || v.F <= q.sourceSeconds || v.F >= end)) return undefined;
    for (const [p, seconds] of [[v.levels.E, end], [v.levels.L, v.L], [v.levels.F, v.F]] as const) {
      if (p.reason === 'usable') {
        if (seconds == null || p.index !== Math.floor((seconds * 22050 - 66150) / 11025)
          || p.index < 8 || Math.abs(p.change) > 11000) return undefined;
      }
    }
    if (v.levels.tail.reason === 'usable') {
      if (v.F == null || v.levels.E.reason !== 'usable' || v.levels.F.reason !== 'usable'
        || v.levels.tail.first !== Math.ceil(v.F * 22050 / 11025)
        || v.levels.tail.last !== Math.floor((end * 22050 - 66150) / 11025)
        || v.levels.tail.last <= v.levels.tail.first) return undefined;
    }
    if (q.timingValidated !== false) kept.push({ ...v, index: kept.length });
  }
  return { ...e, gridRevision: revision, entries: kept };
}
