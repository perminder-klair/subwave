// Send silence through next.txt and speech through say.txt. Speech must remain in the voice
// queue for mic_chain, edge_fade, and air-time markers. #551.

/** The next song's ramp-in under the tail of the break. Stamped on the silence
 *  item, so `cross` sizes the transition OUT of it from this. */
export const PAUSE_TALK_EXIT_CROSS_SEC = 1.5;
// A live mic hold (S20) runs past the DJ's limit by the crossfades that
// overlap its silence: the station's own into it and the hold's exit, plus a
// second of slack. The limit is the time on air, not the file's length.
export function micHoldCrossAllowanceSec(crossfadeSec: number): number {
  return Math.max(0, crossfadeSec) + PAUSE_TALK_EXIT_CROSS_SEC + 1;
}
/** now-playing.json tick — how long the marker can sit before we see it. */
export const PAUSE_TALK_MARKER_POLL_MS = 1_500;
/** radio.liq's say.txt poll. */
const PAUSE_TALK_SAY_POLL_MS = 500;
/** Marker observation plus the mixer picking the clip up. */
export const PAUSE_TALK_RELEASE_LATENCY_MS = PAUSE_TALK_MARKER_POLL_MS + PAUSE_TALK_SAY_POLL_MS;
/** Slack on top of every measured term. A little extra silence is recoverable;
 *  a short one cuts speech off with the incoming track. */
export const PAUSE_TALK_SAFETY_MS = 1_000;
/** How long a committed break may wait for its marker before the queue gives up
 *  and falls back to ducked delivery. Past a long album cut, so a break armed
 *  behind a sent-but-unaired track still gets its boundary. */
export const PAUSE_TALK_ARM_MAX_AGE_MS = 15 * 60_000;
/** How many track boundaries a wanted break that has no silence yet may wait
 *  for one (#2440). A break is armed only when the NEXT track is pushed, and
 *  without a pair drain the next track is usually sent before a mid-song
 *  segment finishes rendering; holding one boundary lets the following push arm
 *  it. One, because each boundary waited costs a whole song of delay and the
 *  segment (news, weather) goes stale, and because a coasting station never
 *  pushes, so a longer wait only delays the inevitable fallback. */
export const PAUSE_TALK_UNARMED_MAX_BOUNDARIES = 1;
/** On recovery only: enough for an older mixer's say poll + silent lead-in to
 *  publish its generic start marker when no acceptance marker exists. */
export const PAUSE_TALK_RECOVERY_AMBIGUITY_MS = 1_500;

/** At a track boundary, a pause-and-talk segment whose silence was never armed
 *  either keeps its slot for a later push to arm ('hold') or gives up the break
 *  and airs as ducked boundary speech ('fallback'). `boundariesWaited` counts
 *  the boundaries it has already held through. A segment about the track that
 *  just ended (`aboutEndingTrack`, #2756) never holds: a later break would
 *  follow a later track, so maybePushPauseTalk would refuse to arm one and
 *  airPendingVoice would drop it at the next change. Ducked speech here is its
 *  only airing. */
export function unarmedBreakAtBoundary(
  boundariesWaited: number | null | undefined,
  { aboutEndingTrack = false }: { aboutEndingTrack?: boolean } = {},
): 'hold' | 'fallback' {
  if (aboutEndingTrack) return 'fallback';
  const waited = Number.isFinite(boundariesWaited) ? Math.max(0, boundariesWaited as number) : 0;
  return waited < PAUSE_TALK_UNARMED_MAX_BOUNDARIES ? 'hold' : 'fallback';
}

export function wantsPauseTalk({
  enabled,
  eligible,
  clipMs,
  minSeconds,
}: {
  enabled: boolean;
  eligible: boolean;
  clipMs: number | null | undefined;
  minSeconds: number | null | undefined;
}): boolean {
  const thresholdMs = Number(minSeconds) * 1000;
  return enabled
    && eligible
    && Number.isFinite(clipMs)
    && (clipMs as number) > 0
    && Number.isFinite(thresholdMs)
    && (clipMs as number) >= thresholdMs;
}

// Budget silence for incoming crossfade, release latency, voice, exit crossfade, and safety.
// The outgoing track's crossfade covers the silence's head, so delay release until it ends.
export function silenceDurationMs({
  voiceWindowMs,
  incomingCrossMs,
}: {
  voiceWindowMs: number;
  incomingCrossMs: number;
}): number {
  const cross = Number.isFinite(incomingCrossMs) ? Math.max(0, incomingCrossMs) : 0;
  return Math.ceil(
    cross
    + PAUSE_TALK_RELEASE_LATENCY_MS
    + Math.max(0, voiceWindowMs)
    + PAUSE_TALK_EXIT_CROSS_SEC * 1000
    + PAUSE_TALK_SAFETY_MS,
  );
}

// A silence item overlaps the outgoing song on the way in and the incoming
// song on the way out. Forecasts need the part between those overlaps: that is
// the time the otherwise-next track is genuinely pushed back on the music
// timeline.
export function pauseTimelineDelayMs({
  silenceMs,
  incomingCrossMs,
  exitCrossMs = PAUSE_TALK_EXIT_CROSS_SEC * 1000,
}: {
  silenceMs: number;
  incomingCrossMs: number;
  exitCrossMs?: number;
}): number {
  const duration = Number.isFinite(silenceMs) ? Math.max(0, silenceMs) : 0;
  const incoming = Number.isFinite(incomingCrossMs) ? Math.max(0, incomingCrossMs) : 0;
  const outgoing = Number.isFinite(exitCrossMs) ? Math.max(0, exitCrossMs) : 0;
  return Math.max(0, duration - incoming - outgoing);
}

export type TalkPlacement = 'immediate' | 'next-track' | 'pause-talk';

// Pause-and-talk is the more specific placement. A station-wide request to put
// scheduled speech at boundaries must not downgrade a qualifying show's real
// break back to the ordinary light-duck intro path.
export function resolveTalkPlacement({
  pauseTalk,
  talkAir,
}: {
  pauseTalk: boolean;
  talkAir: 'immediate' | 'next-track';
}): TalkPlacement {
  if (pauseTalk) return 'pause-talk';
  return talkAir;
}

// How long to wait after SEEING the marker before opening the mic, so the
// outgoing song's crossfade tail has finished. Measured from the silence's own
// start (radio.liq stamps `startedAt`), not from the observation, so the poll
// latency that already elapsed is credited rather than paid twice.
export function releaseDelayMs({
  incomingCrossMs,
  elapsedSinceStartMs,
}: {
  incomingCrossMs: number;
  elapsedSinceStartMs: number;
}): number {
  const cross = Number.isFinite(incomingCrossMs) ? Math.max(0, incomingCrossMs) : 0;
  const elapsed = Number.isFinite(elapsedSinceStartMs) ? Math.max(0, elapsedSinceStartMs) : 0;
  return Math.max(0, Math.ceil(cross - elapsed));
}

// A committed break whose silence never reached the mixer must not pin the one
// pending-voice slot forever. Past this the queue disarms and the clip falls
// back to ordinary ducked boundary delivery.
export function pauseTalkArmExpired(armedAt: number | null | undefined, nowMs: number): boolean {
  if (!Number.isFinite(armedAt)) return true;
  return nowMs - (armedAt as number) > PAUSE_TALK_ARM_MAX_AGE_MS;
}
