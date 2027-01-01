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
import { z } from 'zod';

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
export type SeamEntryEffect = (typeof SEAM_ENTRY_EFFECTS)[number];
export type SeamExitEffect = (typeof SEAM_EXIT_EFFECTS)[number];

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
export type SeamAskLapseReason = (typeof SEAM_ASK_LAPSE_REASONS)[number];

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
export type SeamAsker = (typeof SEAM_ASKERS)[number];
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

export type SeamDrop = z.infer<typeof seamDropSchema>;
export type SeamItem = z.infer<typeof seamItemSchema>;
export type SeamMarkers = z.infer<typeof seamMarkersSchema>;
export type SeamRead = z.infer<typeof seamReadSchema>;
