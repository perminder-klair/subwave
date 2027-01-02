// The Stem Blend render spec (#2638): a blend's shape described as data, so a
// new shape is a spec and a test rather than new render code. The worker
// validates what it is handed; the version stops an analyzer from guessing at
// a spec it does not know (it answers failed and the seam falls back).
//
// A spec is two gain envelopes per stem (outgoing and incoming) over the clip's
// eight-bar grid, plus optional filters and a loop. Every position is in bars
// from the clip's start. An envelope is silent outside [from, to], and across
// it rises by either an equal-power cosine (outgoing) or sine (incoming) ramp:
// the same curves the renderer has always used, so the three existing shapes
// render sample for sample as they did.
//
// A mirrored module may import only zod (web/lib/schemas.generated.ts).
import { z } from 'zod';

export const STEM_BLEND_SPEC_VERSION = 1;
export const STEM_BLEND_BARS = 8;
export const STEM_BLEND_STEMS = ['drums', 'bass', 'other', 'vocals'] as const;
export const STEM_BLEND_BASE_STYLES = ['drums-late', 'rhythm-late', 'vocals-late'] as const;
export const STEM_BLEND_NEW_SHAPES = [
  'loop-tighten', 'drum-band-split', 'filtered-exit', 'held-vocal', 'harmonic-sustain',
] as const;
export const STEM_BLEND_STYLES = [...STEM_BLEND_BASE_STYLES, ...STEM_BLEND_NEW_SHAPES] as const;

export type StemBlendStem = typeof STEM_BLEND_STEMS[number];
export type StemBlendBaseStyle = typeof STEM_BLEND_BASE_STYLES[number];
export type StemBlendNewShape = typeof STEM_BLEND_NEW_SHAPES[number];
export type StemBlendStyle = typeof STEM_BLEND_STYLES[number];

const stemBlendEnvelopeSchema = z.object({
  from: z.number().min(0).max(STEM_BLEND_BARS),
  to: z.number().min(0).max(STEM_BLEND_BARS),
  curve: z.enum(['cos', 'sin']),
}).refine(e => e.to > e.from, { message: 'an envelope must run forwards' });

// The envelope curves: outgoing cos fades out across the span, incoming sin
// fades in, and flat holds full gain (for a stem kept whole across the clip).

const stemBlendEnvelopeMapSchema = z.object({
  drums: stemBlendEnvelopeSchema,
  bass: stemBlendEnvelopeSchema,
  other: stemBlendEnvelopeSchema,
  vocals: stemBlendEnvelopeSchema,
});

export const stemBlendFilterSchema = z.object({
  side: z.enum(['outgoing', 'incoming']),
  stems: z.array(z.enum(STEM_BLEND_STEMS)).min(1).max(STEM_BLEND_STEMS.length),
  type: z.enum(['highpass', 'lowpass']),
  fromBar: z.number().min(0).max(STEM_BLEND_BARS),
  toBar: z.number().min(0).max(STEM_BLEND_BARS),
  startHz: z.number().positive().max(20_000),
  endHz: z.number().positive().max(20_000),
}).refine(f => f.toBar > f.fromBar, { message: 'a filter must run forwards' });

export const stemBlendLoopStepSchema = z.object({
  length: z.number().positive().max(STEM_BLEND_BARS),
  count: z.number().int().min(1).max(16),
});

export const stemBlendLoopSchema = z.object({
  side: z.literal('outgoing'),
  stems: z.array(z.enum(STEM_BLEND_STEMS)).min(1).max(STEM_BLEND_STEMS.length),
  /** The bar the repeated slices are lifted from, counted from its start. */
  sourceBar: z.number().min(0).max(STEM_BLEND_BARS - 1),
  /** Where the first slice starts, in bars from the clip's start. */
  fromBar: z.number().min(0).max(STEM_BLEND_BARS),
  /** Slices laid end to end from fromBar, each restarting at sourceBar. */
  steps: z.array(stemBlendLoopStepSchema).min(1).max(8),
}).refine(loop => {
  const longest = Math.max(...loop.steps.map(s => s.length));
  const total = loop.steps.reduce((sum, s) => sum + s.length * s.count, 0);
  return loop.sourceBar + longest <= STEM_BLEND_BARS && loop.fromBar + total <= STEM_BLEND_BARS;
}, { message: 'the loop runs outside the clip' });

export const stemBlendVocalHoldSchema = z.object({
  fromBar: z.number().min(0).max(STEM_BLEND_BARS),
  toBar: z.number().min(0).max(STEM_BLEND_BARS),
}).refine(v => v.toBar > v.fromBar, { message: 'a vocal hold must run forwards' });

export const stemBlendSpecSchema = z.object({
  version: z.literal(STEM_BLEND_SPEC_VERSION),
  shape: z.enum(STEM_BLEND_STYLES),
  bars: z.literal(STEM_BLEND_BARS),
  outgoing: stemBlendEnvelopeMapSchema,
  incoming: stemBlendEnvelopeMapSchema,
  filters: z.array(stemBlendFilterSchema).max(8).optional(),
  loop: stemBlendLoopSchema.optional(),
  /** Bars over which the clip verifier reads an upfront vocal as carrying the
   *  blend, not as an energy dip. */
  vocalHold: stemBlendVocalHoldSchema.optional(),
});

export type StemBlendSpec = z.infer<typeof stemBlendSpecSchema>;
export type StemBlendEnvelope = z.infer<typeof stemBlendEnvelopeSchema>;
export type StemBlendFilter = z.infer<typeof stemBlendFilterSchema>;
export type StemBlendLoop = z.infer<typeof stemBlendLoopSchema>;

/** Parse a wire or stored spec, or null. */
export function parseStemBlendSpec(value: unknown): StemBlendSpec | null {
  const parsed = stemBlendSpecSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const FULL_COS: StemBlendEnvelope = { from: 0, to: STEM_BLEND_BARS, curve: 'cos' };
const FULL_SIN: StemBlendEnvelope = { from: 0, to: STEM_BLEND_BARS, curve: 'sin' };

function envelopes(delays: Partial<Record<StemBlendStem, number>> = {}) {
  return {
    drums: delayed(delays.drums),
    bass: delayed(delays.bass),
    other: delayed(delays.other),
    vocals: delayed(delays.vocals),
  };
}

function delayed(rampStart: number | undefined): StemBlendEnvelope {
  return rampStart == null
    ? FULL_SIN
    : { from: rampStart * STEM_BLEND_BARS, to: STEM_BLEND_BARS, curve: 'sin' };
}

const allOutgoing = () => ({ drums: FULL_COS, bass: FULL_COS, other: FULL_COS, vocals: FULL_COS });

const BUILTIN_SPECS: Readonly<Record<StemBlendStyle, StemBlendSpec>> = {
  'drums-late': {
    version: STEM_BLEND_SPEC_VERSION, shape: 'drums-late', bars: STEM_BLEND_BARS,
    outgoing: allOutgoing(), incoming: envelopes({ drums: 0.5 }),
  },
  'rhythm-late': {
    version: STEM_BLEND_SPEC_VERSION, shape: 'rhythm-late', bars: STEM_BLEND_BARS,
    outgoing: allOutgoing(), incoming: envelopes({ drums: 0.5, bass: 0.5 }),
  },
  'vocals-late': {
    version: STEM_BLEND_SPEC_VERSION, shape: 'vocals-late', bars: STEM_BLEND_BARS,
    outgoing: allOutgoing(), incoming: envelopes({ vocals: 0.75 }),
  },
  // The last bar of the outgoing track repeats, then its half, then its
  // quarter, into the incoming downbeat: a stutter build out of the loop bar.
  'loop-tighten': {
    version: STEM_BLEND_SPEC_VERSION, shape: 'loop-tighten', bars: STEM_BLEND_BARS,
    outgoing: { drums: FULL_COS, bass: FULL_COS, other: FULL_COS, vocals: FULL_COS },
    incoming: envelopes(),
    loop: {
      side: 'outgoing', stems: [...STEM_BLEND_STEMS], sourceBar: 7, fromBar: 6.25,
      steps: [{ length: 1, count: 1 }, { length: 0.5, count: 1 }, { length: 0.25, count: 1 }],
    },
  },
  // The outgoing hats carry over while the incoming kick arrives: the outgoing
  // drums are high-passed through the second half of the blend.
  'drum-band-split': {
    version: STEM_BLEND_SPEC_VERSION, shape: 'drum-band-split', bars: STEM_BLEND_BARS,
    outgoing: allOutgoing(), incoming: envelopes({ drums: 0.5 }),
    filters: [{
      side: 'outgoing', stems: ['drums'], type: 'highpass',
      fromBar: 4, toBar: 8, startHz: 180, endHz: 180,
    }],
  },
  // The outgoing leaves through a high-pass sweep on its last bar.
  'filtered-exit': {
    version: STEM_BLEND_SPEC_VERSION, shape: 'filtered-exit', bars: STEM_BLEND_BARS,
    outgoing: allOutgoing(), incoming: envelopes(),
    filters: [{
      side: 'outgoing', stems: [...STEM_BLEND_STEMS], type: 'highpass',
      fromBar: 7, toBar: 8, startHz: 30, endHz: 4000,
    }],
  },
  // The outgoing vocal rides over the incoming intro, then the incoming singer
  // takes over: each singer solo, and the held bars are a deliberate voice
  // carry, not an energy dip.
  'held-vocal': {
    version: STEM_BLEND_SPEC_VERSION, shape: 'held-vocal', bars: STEM_BLEND_BARS,
    outgoing: {
      drums: { from: 0, to: 4, curve: 'cos' }, bass: { from: 0, to: 4, curve: 'cos' },
      other: { from: 0, to: 4, curve: 'cos' }, vocals: { from: 0, to: 6, curve: 'cos' },
    },
    incoming: {
      drums: { from: 4, to: 6, curve: 'sin' }, bass: { from: 4, to: 6, curve: 'sin' },
      other: { from: 4, to: 6, curve: 'sin' }, vocals: { from: 6, to: 8, curve: 'sin' },
    },
    vocalHold: { fromBar: 4, toBar: 6 },
  },
  // The outgoing `other` stem holds while the incoming drums and bass take
  // over, then the incoming melody and voice arrive.
  'harmonic-sustain': {
    version: STEM_BLEND_SPEC_VERSION, shape: 'harmonic-sustain', bars: STEM_BLEND_BARS,
    outgoing: {
      drums: { from: 0, to: 4, curve: 'cos' }, bass: { from: 0, to: 4, curve: 'cos' },
      other: FULL_COS, vocals: { from: 0, to: 4, curve: 'cos' },
    },
    incoming: {
      drums: { from: 2, to: 6, curve: 'sin' }, bass: { from: 2, to: 6, curve: 'sin' },
      other: { from: 4, to: 8, curve: 'sin' }, vocals: { from: 4, to: 8, curve: 'sin' },
    },
  },
};

/** The named spec for a built-in or new shape, already validated. */
export function builtinStemBlendSpec(style: StemBlendStyle): StemBlendSpec {
  return BUILTIN_SPECS[style];
}
