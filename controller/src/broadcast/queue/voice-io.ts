// Serialize handoff writes per file until Liquidsoap consumes them. airVoice also serializes
// playback across voice channels and waits for active jingles. #140, #310, #997.

import { existsSync, readFileSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { config } from '../../config.js';
import { writeFileAtomicSync } from '../../util/atomic-file.js';
import * as settings from '../../settings.js';
import { sendCommand } from '../liquidsoap-control.js';
import { flowPlaybackExpected } from '../../music/sub-flow-playback.js';
import { sleep, type Interposed, type JingleSeamMarker } from './pure.js';
import { awaitVoiceAir, markerFilePresent, VOICE_AIR_TIMEOUT_MS, VOICE_MARKER_POLL_MS } from './voice-marker.js';
import { mpegLayer3Frame, mp3FrameOffset } from '../../audio/mp3-frames.js';
import { levelledGainDb, voiceLevellingEnabled } from '../../audio/clip-level.js';

const _handoffChains: Map<string, Promise<void>> = new Map();

async function waitForConsumed(path: string, maxWaitMs: number) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      await stat(path);
    } catch {
      return; // liquidsoap deleted it — file gone, safe to write next
    }
    await sleep(100);
  }
  // Timed out — file still on disk. Caller proceeds anyway.
}

export async function writeHandoff(path: string, contents: string | (() => string), { maxWaitMs = 1500, beforeWrite = () => true, onWritten }: { maxWaitMs?: number; beforeWrite?: () => boolean; onWritten?: () => void } = {}) {
  const prev = _handoffChains.get(path) || Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      // Make sure liquidsoap has already consumed whatever was there. If the
      // file doesn't exist (the common case — liquidsoap polled in the
      // meantime, or this is the first write of the session), this returns
      // immediately.
      if (existsSync(path)) await waitForConsumed(path, maxWaitMs);
      // Write-to-temp + rename so liquidsoap's poll never observes a
      // half-written (or truncated-but-empty) file — its poll handlers read,
      // DELETE, then check non-empty, so a poll landing mid-write would drop
      // this handoff silently. rename(2) is atomic on the same volume.
      if (!beforeWrite()) return false;
      writeFileAtomicSync(path, typeof contents === 'function' ? contents() : contents);
      onWritten?.();
      return true;
    });
  // Hold the slot until liquidsoap consumes THIS write too, so the next
  // queued writer waits for the audio to land, not just for the write call to
  // return. Errors don't break the chain — the .catch above ensures the next
  // writer still gets its turn.
  const release = next.then(() => waitForConsumed(path, maxWaitMs).catch(() => undefined));
  // The caller owns `next` and must see a failed write. The internal tail is
  // bookkeeping only: keep it fulfilled so a rejected write neither becomes
  // an unhandled rejection nor poisons the next writer for this file.
  _handoffChains.set(path, release.catch(() => undefined));
  return next;
}

// Settles once every handoff written to `path` so far has been consumed by
// Liquidsoap (or its wait timed out). A write returns as soon as the file is
// on disk, a poll before the mixer holds it, so a reader asking the mixer
// about what was just handed over waits here first. Never rejects.
export function handoffsLanded(path: string): Promise<void> {
  return _handoffChains.get(path) ?? Promise.resolve();
}

// Serialize spoken playback across both voice channels, holding for the clip duration. The
// caller returns after its handoff; the next caller waits for playback to finish. #310.
let _voiceChain: Promise<void> = Promise.resolve();
// Actual ownership, including queued callers and the playback hold. Never infer
// safety from the forecast-only _chainFreeAt or from a consumed handoff file.
let _voiceHolders = 0;
export function voiceBusy(): boolean { return _voiceHolders > 0; }

// /sounds/leadin.wav, pushed before every spoken clip except a batched exchange's
// continuation line (subwave_no_leadin, see airVoiceExchange).
export const VOICE_LEADIN_MS = 800;
const VOICE_TAIL_MS = 700;     // duck ramp-back + poll/scheduling slack
// Forecast-only delay covers mixer polling and the silent lead-in. Actual air time comes
// from the marker. #1382.
export const HANDOFF_TO_AIR_MS = 250 + VOICE_LEADIN_MS;
// Cap a single hold so a wildly-wrong duration estimate (or a clip that never
// really aired) can't wedge the voice channel for minutes.
export const VOICE_HOLD_MAX_MS = 90_000;
// The longest clip the hold still covers whole: the hold is the clip plus the
// lead-in before it and the tail after, capped at VOICE_HOLD_MAX_MS, so a clip
// past this has the next speech start over its end.
export const VOICE_CLIP_MAX_MS = VOICE_HOLD_MAX_MS - VOICE_LEADIN_MS - VOICE_TAIL_MS;
// How long an overlay ID's start marker may take after its handoff: the mixer's
// 0.5 s poll, the lead-in, the marker poller's own 0.5 s, and slack for a busy
// host. Past it the mixer has refused the ID. A start later than this only
// releases the lock early, and the mixer still drops the ID the moment other
// speech is queued.
const OVERLAY_START_GRACE_MS = HANDOFF_TO_AIR_MS + 2_500;

// A test that airs clips without testing the hold sets how long the shared lock
// sleeps after a written clip or exchange (0 releases it at once). Forecasts,
// marker timeouts and an overlay ID's hold keep the real figures.
let holdSleepOverrideMs: number | null = null;

export function _setVoiceHoldForTests(ms: number | null): void {
  holdSleepOverrideMs = ms;
}

// Stop speech (#2759): what the operator's stop has to reach once the mixer has
// faded the clip out. The chain is held for the clip's full length, so the next
// speaker would otherwise wait out words nobody can hear.
//
// A segment is everything one press stops: a single clip, or every line of one
// exchange. A caller that hands an exchange over line by line passes the same
// object with each line. `linesLeft` counts the lines the mixer has not been
// handed, so a press in the gap between two speakers still finds the
// conversation, and a stopped one writes no more lines.
export interface SpeechSegment {
  stopped: boolean;
  linesLeft: number;
  /** Settles when the segment is stopped, and never otherwise. */
  whenStopped: Promise<void>;
  stop: () => void;
}

export function speechSegment(linesLeft = 1): SpeechSegment {
  let settle!: () => void;
  const whenStopped = new Promise<void>(resolve => { settle = resolve; });
  const segment: SpeechSegment = {
    stopped: false, linesLeft, whenStopped,
    stop: () => { segment.stopped = true; settle(); },
  };
  return segment;
}

interface SpeechHold {
  segment: SpeechSegment;
  path: string;
  /** `_chainFreeAt` as this speaker's own reservation left it, 0 without one. */
  reservedTo: number;
}

// The segment that holds the voice chain now. An over-music jingle ID holds the
// chain too but is not speech, so it never registers.
let _speechHold: SpeechHold | null = null;

// The mixer's fade, its drop and its gain back at 1 (radio.liq STOP SPEECH),
// before the next clip may be handed over.
const STOP_SETTLE_MS = 800;

// Hold the chain for `ms`, or until the stop has settled.
async function holdForSpeech(segment: SpeechSegment, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    new Promise<void>(resolve => { timer = setTimeout(resolve, holdSleepOverrideMs ?? ms); }),
    segment.whenStopped,
  ]);
  clearTimeout(timer);
  if (segment.stopped) await sleep(holdSleepOverrideMs ?? STOP_SETTLE_MS);
}

// A clip's air time, given up when its segment is stopped before its first
// word: the mixer has dropped it, so its start marker never comes.
function airedUnlessStopped(aired: Promise<number | null>, segment: SpeechSegment): Pick<VoiceHandoff, 'aired' | 'dropped'> {
  let settled = false;
  let dropped = false;
  return {
    aired: Promise.race([
      aired.then(at => { settled = true; return at; }),
      segment.whenStopped.then(() => { dropped = !settled; return null; }),
    ]),
    dropped: () => dropped,
  };
}

/** Clips the mixer already holds when a restarted controller finds them (a
 *  pause-and-talk break's): there is nothing to write, but a stop must reach
 *  them as it reaches a clip handed over now. They hold no turn on the voice
 *  chain, so nothing is reserved. */
export function adoptSpeech(
  path: string,
  clips: readonly { voiceId: string; clipMs: number; aired: Promise<number | null> }[],
  segment: SpeechSegment,
): VoiceHandoff[] {
  const handoffs = clips.map(clip => ({ ...clip, ...airedUnlessStopped(clip.aired, segment) }));
  const last = handoffs[handoffs.length - 1];
  if (!last) return handoffs;
  const speech: SpeechHold = { segment, path, reservedTo: 0 };
  // Taken even from a hold still counting out an earlier clip's tail: these are
  // the clips on air now.
  _speechHold = speech;
  segment.linesLeft -= clips.length;
  void last.aired
    .then(at => at == null ? undefined
      : holdForSpeech(segment, Math.min(VOICE_HOLD_MAX_MS, Math.max(0, at + last.clipMs + VOICE_TAIL_MS - Date.now()))))
    .catch(() => {}).finally(() => { if (_speechHold === speech) _speechHold = null; });
  return handoffs;
}

/** Settles once the mixer has taken what the current speaker last wrote, so a
 *  stop sent now can't miss a clip still waiting in its handoff file. */
export async function speechHandoffLanded(): Promise<void> {
  if (_speechHold) await handoffsLanded(_speechHold.path);
}

/** A stop pressed now has a segment to end: from its handoff until its duck has
 *  come back up, the gaps between an exchange's speakers included. */
export function speechStoppable(): boolean {
  return !!_speechHold && !_speechHold.segment.stopped;
}

/** Between two lines of one exchange: nothing is being said, but more is coming. */
export function speechBetweenLines(): boolean {
  return !!_speechHold && !_speechHold.segment.stopped && _speechHold.segment.linesLeft > 0;
}

/** The mixer has stopped the speech on air: write no more of its segment, and
 *  let the next speaker in. */
export function endSpeechHold(): void {
  const hold = _speechHold;
  if (!hold || hold.segment.stopped) return;
  _chainFreeAt -= Math.max(0, hold.reservedTo - Date.now() - STOP_SETTLE_MS);
  hold.segment.stop();
}

// What a caller gets back once its clip has been handed to Liquidsoap. The
// handoff itself is still awaited (this resolves at the same moment airVoice
// always did); `aired` is the air-time signal (#1382).
export interface VoiceHandoff {
  /** Correlation id, stamped into the clip's annotate: URI and echoed by the
   *  mixer's marker. Published on the voice.start/voice.end webhooks so a
   *  consumer can pair them. */
  voiceId: string;
  /** The clip's own length, WITHOUT the lead-in and duck-tail padding the
   *  serialiser's hold adds — i.e. how long the words actually last. */
  clipMs: number;
  /** Epoch ms the words hit the live edge, or null when that can't be known
   *  (a mixer that writes no marker, or a clip that never aired). Never
   *  rejects: bookkeeping has to run either way. */
  aired: Promise<number | null>;
  /** The operator stopped the segment before this clip's first word (#2759), so
   *  it never aired. Read once `aired` has settled. */
  dropped?: () => boolean;
}

// What a consumer is told the moment the station commits to speaking, before
// any of the waiting starts. `estimatedAirInMs` is a FORECAST and says so in
// its name — voice.start remains the only measured answer.
export interface QueuedVoice {
  voiceId: string;
  clipMs: number;
  estimatedAirInMs: number;
}

// Track estimated voice-chain availability synchronously for forecasts. Clip duration, fixed
// padding, and handoff latency make this unsuitable for scheduling decisions.
let _chainFreeAt = 0;

// Pure so the arithmetic is testable without a mixer. Two of the inputs are
// epoch ms deadlines the clip has to clear: the serialiser's current holder,
// and any jingle still audible. `jingleWindowMs` is that jingle's own total
// window — the SAME bound waitForJingleClear applies below, so the estimate a
// consumer prepares against and the sleep it actually takes cannot diverge.
export function airInEstimate(
  { now, chainFreeAt, jingleClearAt, jingleWindowMs = JINGLE_WAIT_CEILING_MS }:
    { now: number; chainFreeAt: number; jingleClearAt: number; jingleWindowMs?: number },
): { waitMs: number; estimatedAirInMs: number } {
  const jingleWait = jingleWaitMs(now, jingleClearAt, jingleWindowMs);
  const chainWait = Math.max(0, chainFreeAt - now);
  const waitMs = Math.max(chainWait, jingleWait);
  return { waitMs, estimatedAirInMs: waitMs + HANDOFF_TO_AIR_MS };
}

interface AirVoiceOptions {
  // Fired SYNCHRONOUSLY, before this clip joins the voice chain — the early
  // half of the lifecycle a consumer needs in order to prepare for speech
  // rather than react to it (#1382 follow-up). Everything it reports is known
  // by now; nothing here waits on anything.
  onQueued?: (q: QueuedVoice) => void;
  voiceId?: string;
  pauseDeliveryId?: string | null;
  airMarkerPromise?: Promise<number | null>;
  // Optional IDs must not join a busy chain or wait past their song's head.
  skipIfBusy?: boolean;
  beforeWrite?: () => boolean;
  jingleOverlay?: boolean;
  jingleOverlayTrackAt?: number;
  // The exchange this line belongs to (SpeechSegment). A null answer with it
  // stopped is the operator's stop, not `beforeWrite`'s refusal.
  segment?: SpeechSegment;
}

// The longest one clip waits on the shared voice chain for a Sub/Flow window.
// The wait holds the chain, so without a ceiling a Flow the mixer keeps
// pending (its start time unknown, or a mixer that never starts it) would hold
// every later voice, the operator's own included. Past the ceiling the clip is
// handed over anyway: radio.liq's own gate (flow_channel_fits) still keeps it
// out of a protected join, and it airs ducked at the first moment the mixer
// allows. Longer than the widest pair of windows (30 s before + 30 s after)
// plus a clip, so an ordinary Flow never reaches it.
export const FLOW_SPEECH_HOLD_MAX_MS = 90_000;

/** Waits until the mixer says a clip of `holdMs` fits outside every protected
 *  Flow join. `clear`: it fits, or the mixer predates Flows. `no-flow`: no
 *  Flow is queued or playing. `stale`: the caller's line went stale while
 *  waiting. `ceiling`: the wait passed `maxMs` and stopped holding. */
export async function waitForFlowWindow(
  holdMs: number,
  beforeWrite: () => boolean = () => true,
  { maxMs = FLOW_SPEECH_HOLD_MAX_MS, pollMs = 250, ask = (cmd: string) => sendCommand(cmd), now = Date.now }:
    { maxMs?: number; pollMs?: number; ask?: (cmd: string) => Promise<string>; now?: () => number } = {},
): Promise<'clear' | 'no-flow' | 'stale' | 'ceiling'> {
  const started = now();
  while (flowPlaybackExpected()) {
    if (!beforeWrite()) return 'stale';
    if (now() - started >= maxMs) {
      console.warn(`[voice] Sub/Flow speech hold passed ${Math.round(maxMs / 1000)} s; handing the clip to the mixer, whose own gate still protects the joins`);
      return 'ceiling';
    }
    const answer = await ask(`subflow.can_air ${holdMs / 1000}`).catch(() => 'false');
    // Older mixers have no Flow support and cannot accept a Queue Flow.
    if (answer.trim() === 'true' || /unknown command|no such command|not found/i.test(answer)) return 'clear';
    await sleep(pollMs);
  }
  return 'no-flow';
}

export function airVoice(path: string, wavPath: string, text: string, gainDb: number,
  options: AirVoiceOptions & { skipIfBusy: true }): Promise<VoiceHandoff | null>;
// `beforeWrite` can refuse the clip at the last moment: null, and nothing airs.
export function airVoice(path: string, wavPath: string, text: string, gainDb: number,
  options: AirVoiceOptions & { beforeWrite: () => boolean }): Promise<VoiceHandoff | null>;
export function airVoice(path: string, wavPath: string, text: string, gainDb?: number,
  options?: AirVoiceOptions & { skipIfBusy?: false }): Promise<VoiceHandoff>;
export async function airVoice(
  path: string, wavPath: string, text: string, gainDb = 0,
  { onQueued, voiceId: stableVoiceId, pauseDeliveryId = null, airMarkerPromise,
    skipIfBusy = false, beforeWrite = () => true, jingleOverlay = false, jingleOverlayTrackAt,
    segment = speechSegment() }: AirVoiceOptions = {},
): Promise<VoiceHandoff | null> {
  if (skipIfBusy && (voiceBusy() || jingleWindow().clearAtMs > Date.now())) return null;
  // Duration is read from the bare WAV path (header parse), so compute it BEFORE
  // wrapping — the annotate URI isn't a real file. The wrapped URI is only what
  // gets written to the handoff file for Liquidsoap to consume.
  const clipMs = clipDurationMs(wavPath, text);
  const holdMs = Math.min(VOICE_HOLD_MAX_MS, clipMs + VOICE_LEADIN_MS + VOICE_TAIL_MS);
  const voiceId = stableVoiceId || mintVoiceId();
  const gain = annotatedGainDb(wavPath, gainDb);
  const uri = voiceUri(wavPath, gain, voiceId, pauseDeliveryId, { jingleOverlay, jingleOverlayTrackAt });
  const now = Date.now();
  const jingle = jingleWindow();
  const { waitMs, estimatedAirInMs } = airInEstimate({
    now, chainFreeAt: _chainFreeAt,
    jingleClearAt: jingle.clearAtMs, jingleWindowMs: jingle.windowMs,
  });
  // This clip's own turn, then its hold — what the NEXT caller will wait for.
  _chainFreeAt = now + waitMs + holdMs;
  _voiceHolders++;
  if (onQueued) {
    // A misbehaving consumer must not take the air path down with it. The clip
    // still airs; only its early warning is lost.
    try { onQueued({ voiceId, clipMs, estimatedAirInMs }); } catch { /* ignore */ }
  }
  const speech: SpeechHold = { segment, path, reservedTo: _chainFreeAt };
  const turn = _voiceChain
    .catch(() => undefined)
    .then(async () => {
      // A jingle stinger may be on air (or inside the cross buffer) right now —
      // it plays outside this serialiser, so wait it out before handing over.
      await waitForJingleClear();
      // The mixer owns the audio clock. Recheck freshness only after this
      // wait, so a held clock/ident can still be declined by beforeWrite.
      await waitForFlowWindow(holdMs, beforeWrite);
      if (!jingleOverlay) _speechHold = speech;
      const written = await writeHandoff(path, uri, { beforeWrite: () => !segment.stopped && beforeWrite() });
      if (written) segment.linesLeft--;
      return written;
    });
  // Registered when the handoff resolves, so the timeout measures the wait for
  // AIR and not the wait for this clip's turn on the shared voice chain (which
  // can legitimately be a whole segment long). The marker reader keeps a short
  // buffer of ids it saw first, so losing this race costs nothing. One reader
  // per clip: the hold below and the caller share it.
  const { aired, dropped } = airedUnlessStopped(turn
    .then(written => written
      ? airMarkerPromise ?? awaitVoiceAir(voiceId, undefined, { requireMarker: jingleOverlay })
      : null)
    .catch(() => null), segment);
  // Extend the shared lock until this clip has (about) finished playing. The
  // mixer may refuse an optional overlay ID after consuming its handoff, and a
  // refused ID never starts: hold until its start is overdue, then for the
  // clip from its real start.
  const hold = (written: boolean) => {
    if (!written) return undefined;
    if (!jingleOverlay) return holdForSpeech(segment, holdMs);
    return Promise.race([aired, sleep(OVERLAY_START_GRACE_MS).then(() => null)])
      .then(at => at == null ? undefined
        : sleep(Math.min(VOICE_HOLD_MAX_MS, Math.max(0, at + clipMs + VOICE_TAIL_MS - Date.now()))));
  };
  _voiceChain = turn.then(hold)
    .then(() => {}, () => {}).finally(() => { _voiceHolders--; if (_speechHold === speech) _speechHold = null; });
  if (!await turn) return null;
  return { voiceId, clipMs, aired, dropped };
}

// One line of a prepared exchange: its own clip, gain and early warning, so
// batching cannot merge two speakers into one indistinguishable segment.
export interface ExchangeClip {
  wavPath: string;
  text: string;
  gainDb: number;
  onQueued?: (q: QueuedVoice) => void;
  // A pause-and-talk exchange's line (#2435): its stable id, published as both
  // the voice id and the pause delivery id, and its start acknowledgement read
  // off the pause markers in place of the generic voice marker. Omitted, the
  // line mints an id and awaits the voice marker, as every exchange always has.
  // awaitAir is called only once the line is written, so a line the batch
  // stops before never starts a wait for a start that cannot come.
  voiceId?: string;
  pauseDeliveryId?: string | null;
  awaitAir?: () => Promise<number | null>;
}

interface AirExchangeOptions {
  // Consulted before each line, exactly as airVoice's is: a claimed show
  // boundary stops the rest of the conversation.
  beforeWrite?: () => boolean;
  // Called once, when the opening line's handoff lands (not when the whole
  // conversation is written) — the deferred path starts its stinger here.
  onFirstWritten?: () => void;
  // A write that throws stops the exchange at that line; the caller still gets
  // the handoffs that did land, so it can log what aired.
  onWriteError?: (err: unknown, index: number) => void;
  // The conversation as one SpeechSegment, for a caller that has to tell the
  // operator's stop from a line that failed.
  segment?: SpeechSegment;
}

// Whether a multi-voice exchange goes to the mixer as one batch
// (airVoiceExchange) or one line at a time (airVoice per line, the established
// delivery). Both exchange call sites ask here, so the rule lives once. The
// batch is the operator's opt-in (`djBehaviour.holdDuckBetweenSpeakers`), and
// it also needs a mixer that writes voice markers. With no voice-playing.json
// (a mixer that has not spoken since it started, or one older than #1382),
// every line's `aired` resolves null the moment it is handed over. A batch
// hands every line over within a second, so all of their bookkeeping would run
// together: a handoff settled and the incoming presenter announced while the
// outgoing one is still in their lead-in. Per-line delivery spaces that
// bookkeeping by each line's playback hold, as it always has, and the first
// clip it airs writes the file, so the next exchange batches.
export function batchExchangeDelivery(): boolean {
  return settings.get().djBehaviour.holdDuckBetweenSpeakers === true && markerFilePresent();
}

// Air a prepared multi-voice exchange back-to-back on one voice channel.
//
// Every line keeps its own clip, gain, id and air marker. The one difference
// from N airVoice calls is WHEN each handoff is written: as soon as Liquidsoap
// consumes the previous one, not when the previous clip finishes playing. The
// mixer's request queue therefore never empties, so smooth_add holds the music
// ducked for the whole conversation; written any later it drains between every
// line and the music ramps up and back down — the audible pump this exists to
// remove. Continuation lines also skip the silent lead-in (subwave_no_leadin):
// it exists only to complete the duck ramp before the FIRST word, and theirs is
// already down, so the gap between two speakers is just the clips' own padding.
//
// One exception keeps a continuation's lead-in: a line after a SHORT one. With
// no lead-in, line N's voice marker is on voice-playing.json only while N's own
// WAV plays (line N+1's marker replaces it the moment N ends), and the reader
// polls that one file every VOICE_MARKER_POLL_MS. A shorter window can fall
// between two polls, and the line then waits out its whole air timeout and
// appends its session turn after the speakers who followed it. The lead-in
// keeps N's marker up for another VOICE_LEADIN_MS, which no poll can miss, so a
// line skips it only when the line before it has a MEASURED length of at least
// CONTINUATION_MIN_PREV_MS (two polls, one spare for a busy event loop). An
// estimated length keeps the lead-in: the safe direction is 800 ms of air.
const CONTINUATION_MIN_PREV_MS = 2 * VOICE_MARKER_POLL_MS;

// The lead-in a batched exchange gives line `index`: none after a line long
// enough to be a continuation, as above. The one rule airVoiceExchange lays the
// lines out by and exchangeWindowMs budgets them by.
function exchangeLeadinMs(clips: readonly { wavPath: string }[], index: number): number {
  const prevMeasuredMs = index > 0 ? measuredClipDurationMs(clips[index - 1].wavPath) : null;
  return prevMeasuredMs != null && prevMeasuredMs >= CONTINUATION_MIN_PREV_MS ? 0 : VOICE_LEADIN_MS;
}

// How long a batched exchange holds the air, laid out as airVoiceExchange lays
// it: each line's clip and its own lead-in (none for a continuation), then one
// duck tail after the last line, because the voice queue never empties between
// them. One clip gives speechDurationMs exactly. Per-line speechDurationMs
// would count a lead-in and a tail for every line, ~1.5s each that a silence
// sized on it airs as dead air at the end of a pause-and-talk break (#2435).
export function exchangeWindowMs(clips: readonly { wavPath: string; text: string }[]): number {
  if (!clips.length) return 0;
  return clips.reduce((sum, clip, index) =>
    sum + clipDurationMs(clip.wavPath, clip.text) + exchangeLeadinMs(clips, index), 0) + VOICE_TAIL_MS;
}

export async function airVoiceExchange(
  path: string,
  clips: readonly ExchangeClip[],
  { beforeWrite = () => true, onFirstWritten, onWriteError, segment = speechSegment(clips.length) }: AirExchangeOptions = {},
): Promise<(VoiceHandoff | null)[]> {
  const prepared = clips.map((clip, index) => {
    const clipMs = clipDurationMs(clip.wavPath, clip.text);
    const leadinMs = exchangeLeadinMs(clips, index);
    const continuation = leadinMs === 0;
    const holdMs = Math.min(VOICE_HOLD_MAX_MS, clipMs + leadinMs + VOICE_TAIL_MS);
    const voiceId = clip.voiceId || mintVoiceId();
    const pauseDeliveryId = clip.pauseDeliveryId ?? null;
    const gain = annotatedGainDb(clip.wavPath, clip.gainDb);
    return {
      clip, clipMs, leadinMs, holdMs, voiceId,
      uri: voiceUri(clip.wavPath, gain, voiceId, pauseDeliveryId, { noLeadin: continuation }),
      leadinUri: voiceUri(clip.wavPath, gain, voiceId, pauseDeliveryId),
    };
  });
  const totalHoldMs = prepared.reduce((sum, p) => sum + p.holdMs, 0);
  const now = Date.now();
  const jingle = jingleWindow();
  const { waitMs, estimatedAirInMs } = airInEstimate({
    now, chainFreeAt: _chainFreeAt,
    jingleClearAt: jingle.clearAtMs, jingleWindowMs: jingle.windowMs,
  });
  // One reservation for the whole conversation: the next caller waits for all
  // of it, not for the first line's handoff.
  _chainFreeAt = now + waitMs + totalHoldMs;
  _voiceHolders++;
  // Every line is announced up front on its own forecast. Preceding lines are
  // queued rather than airing. The first line's lead-in is already in
  // estimatedAirInMs; a continuation starts the moment the previous clip ends,
  // because the queue never drains, and a line after a short one waits for its
  // own lead-in too.
  let precedingMs = 0;
  for (const [index, p] of prepared.entries()) {
    if (index > 0) precedingMs += p.leadinMs;
    if (p.clip.onQueued) {
      // A misbehaving consumer must not take the air path down with it.
      try {
        p.clip.onQueued({
          voiceId: p.voiceId, clipMs: p.clipMs, estimatedAirInMs: estimatedAirInMs + precedingMs,
        });
      } catch { /* ignore */ }
    }
    precedingMs += p.clipMs;
  }
  const handoffs: (VoiceHandoff | null)[] = prepared.map(() => null);
  // Only lines that reached the mixer hold the voice chain. A boundary that
  // stops the conversation must not make the next segment — the handoff that
  // claimed it — wait out speech that never existed.
  let landedMs = 0;
  const speech: SpeechHold = { segment, path, reservedTo: _chainFreeAt };
  const turn = _voiceChain
    .catch(() => undefined)
    .then(async () => {
      await waitForJingleClear();
      _speechHold = speech;
      for (const [index, p] of prepared.entries()) {
        let written: boolean;
        let restoredLeadinMs = 0;
        try {
          // The gate rides writeHandoff so it is asked again after the wait for
          // Liquidsoap to consume the previous line, where the boundary can be
          // claimed. Checking it out here would leave that window open.
          //
          // The URI is chosen at write time, after that wait. A handoff file
          // still on disk means the mixer never took the previous line and
          // writeHandoff is about to replace it: this line then reaches an
          // EMPTY voice queue with the music still up, so it must keep the
          // lead-in that completes the duck before its first word.
          written = await writeHandoff(path, () => {
            if (p.leadinMs > 0 || !existsSync(path)) return p.uri;
            restoredLeadinMs = VOICE_LEADIN_MS;
            return p.leadinUri;
          }, { beforeWrite: () => !segment.stopped && beforeWrite() });
        } catch (err) {
          onWriteError?.(err, index);
          break;
        }
        if (!written) break;
        segment.linesLeft--;
        landedMs += p.holdMs + restoredLeadinMs;
        // Registered before this line can air: the mixer plays queued lines in
        // order, so the last one may wait a whole conversation. A marker that
        // still arrives early is buffered briefly by the reader.
        const aired = p.clip.awaitAir?.()
          ?? awaitVoiceAir(p.voiceId, VOICE_AIR_TIMEOUT_MS + totalHoldMs);
        handoffs[index] = { voiceId: p.voiceId, clipMs: p.clipMs, ...airedUnlessStopped(aired, segment) };
        if (index === 0) {
          try { onFirstWritten?.(); } catch { /* ignore */ }
        }
      }
      return handoffs.some(Boolean);
    });
  // Same hold shape as airVoice, over the conversation that actually landed: the
  // shared lock stays until the last written line's speech and duck tail are done.
  _voiceChain = turn.then(anyWritten => anyWritten ? holdForSpeech(segment, landedMs) : undefined)
    .then(() => {}, () => {}).finally(() => { _voiceHolders--; if (_speechHold === speech) _speechHold = null; });
  await turn;
  return handoffs;
}

// Short, URI-safe, and unique per clip — the whole job is telling one segment's
// marker from the next one's.
function mintVoiceId(): string {
  return randomBytes(6).toString('hex');
}

// Wait out the jingle marker's playback window before handing off speech. Keep the marker on
// disk; stale timestamps require no wait. Prefer mixer-measured duration, then WAV duration,
// then a bounded fallback. #997.

const JINGLE_FALLBACK_MS = 15_000; // clip length when nothing can measure it
const JINGLE_TAIL_MS = 1_000;      // Fade tail and polling slack.
// Bound clock-skewed waits by the clip's own window; this ceiling catches implausibly long clips.
const JINGLE_WAIT_CEILING_MS = 600_000;

// How recent a bed-playing.json startedAt must be to count as a live edge in
// onBedStarted. Detection latency is one 1.5s watcher tick; anything much
// older is the previous bed's marker surviving a controller restart (the file
// is never deleted, and the in-memory dedupe baseline doesn't persist).
export const BED_MARKER_FRESH_MS = 10_000;

// The guard window as two numbers: when the clip clears, and how long the window
// is in total. The second is what bounds the sleep — see jingleWaitMs. Exported
// as the test seam for the marker's durationSec precedence. `crossSec` replaces
// the station crossfade as the cross term, for a caller that has to cover the
// longest tail the jingle can wait behind (the targeted skip, #2017).
export function jingleWindow(crossSec?: number): { clearAtMs: number; windowMs: number } {
  const none = { clearAtMs: 0, windowMs: 0 };
  try {
    const m = JSON.parse(readFileSync(config.liquidsoap.jinglePlayingFile, 'utf8'));
    const startedMs = Number(m?.startedAt) * 1000; // liquidsoap time() is unix seconds
    if (!Number.isFinite(startedMs) || startedMs <= 0) return none;
    // Liquidsoap's own measurement first (any container), then the RIFF parse
    // for markers from an older broadcast image, then the blind fallback.
    const measuredSec = Number(m?.durationSec);
    const clipMs = (Number.isFinite(measuredSec) && measuredSec > 0 ? measuredSec * 1000 : 0)
      || (typeof m?.filename === 'string' && wavDurationMs(m.filename))
      || JINGLE_FALLBACK_MS;
    // Overlays are marked at the first word on the post-cross intro layer.
    // Between-track jingles are marked at cross feed and still need its offset.
    const crossMs = m.placement === 'over' ? 0 : (crossSec ?? (Number(settings.get()?.crossfadeDuration) || 10)) * 1000;
    const windowMs = clipMs + crossMs + JINGLE_TAIL_MS;
    // A jingle fed right behind another one in cross's read-ahead burst airs
    // only once that one has ended; the mixer says how long it waits. Absent
    // from an older broadcast image's marker, which keeps the old window.
    const queuedSec = Number(m?.queuedSec);
    const queuedMs = Number.isFinite(queuedSec) && queuedSec > 0 ? queuedSec * 1000 : 0;
    return { clearAtMs: startedMs + queuedMs + windowMs, windowMs: queuedMs + windowMs };
  } catch {
    return none; // no marker (or unreadable) — nothing on air to avoid
  }
}

// When the marker last reported THIS jingle starting, or 0. Used by
// queue.playJingle to retire a pending press once it has been heard. Matched on
// the basename because the marker carries Liquidsoap's resolved path while the
// caller holds a library filename.
export function jingleAiredAtMs(filename: string): number {
  try {
    const m = JSON.parse(readFileSync(config.liquidsoap.jinglePlayingFile, 'utf8'));
    if (m?.placement === 'over') return 0;
    if (typeof m?.filename !== 'string') return 0;
    if (m.filename.split('/').pop() !== filename) return 0;
    const startedMs = Number(m?.startedAt) * 1000;
    return Number.isFinite(startedMs) && startedMs > 0 ? startedMs : 0;
  } catch {
    return 0;
  }
}

// The latest jingle marker as queue/pure.ts heardDelayMs reads it, or null when
// the file is absent, unreadable or carries no usable stamp. One read, not a
// window: the caller judges the stamp against the track's own.
export function readJingleMarker(): JingleSeamMarker | null {
  try {
    const m = JSON.parse(readFileSync(config.liquidsoap.jinglePlayingFile, 'utf8'));
    const startedAtMs = Number(m?.startedAt) * 1000; // liquidsoap time() is unix seconds
    if (!Number.isFinite(startedAtMs) || startedAtMs <= 0) return null;
    const durationSec = Number(m?.durationSec);
    const queuedSec = Number(m?.queuedSec);
    return {
      startedAtMs,
      durationSec: Number.isFinite(durationSec) ? durationSec : null,
      queuedSec: Number.isFinite(queuedSec) ? queuedSec : null,
      placement: m?.placement === 'over' ? 'over' : 'between',
    };
  } catch {
    return null;
  }
}

export function lastAiredJingleFilename(): string | null {
  try {
    const m = JSON.parse(readFileSync(config.liquidsoap.jinglePlayingFile, 'utf8'));
    return typeof m?.filename === 'string' ? m.filename.split('/').pop() || null : null;
  } catch {
    return null;
  }
}

// What the mixer placed between the previous song and the one starting now, if
// anything: the latest jingle, bed or pause-and-talk marker stamped after the
// previous song started. All three are written at cross-FEED time, a whole
// song after `prevStartedMs` (itself a tick late), so the comparison has
// minutes of margin. A marker from before the previous song — the files are
// never deleted — is not after it and so never counts. Unreadable or absent
// markers count as nothing interposed: this only labels a record. `kinds`
// narrows the markers read; the targeted skip asks for beds and breaks only,
// since a jingle's marker cannot be ordered against now-playing (#2017).
export function interposedSince(
  prevStartedMs: number,
  now = Date.now(),
  kinds: readonly Interposed[] = ['jingle', 'bed', 'break'],
): Interposed | null {
  if (!Number.isFinite(prevStartedMs) || prevStartedMs <= 0) return null;
  const markers: Array<[Interposed, string]> = [
    ['jingle', config.liquidsoap.jinglePlayingFile],
    ['bed', config.liquidsoap.bedPlayingFile],
    ['break', config.liquidsoap.pauseTalkPlayingFile],
  ];
  let found: Interposed | null = null;
  let latest = 0;
  for (const [kind, file] of markers) {
    if (!kinds.includes(kind)) continue;
    try {
      const marker = JSON.parse(readFileSync(file, 'utf8'));
      if (marker.placement === 'over') continue; // no item interposed on the music timeline
      const startedMs = Number(marker?.startedAt) * 1000;
      if (Number.isFinite(startedMs) && startedMs > prevStartedMs && startedMs <= now && startedMs > latest) {
        found = kind;
        latest = startedMs;
      }
    } catch {
      // no marker — nothing of this kind has aired
    }
  }
  return found;
}

// Bound a jingle hold by remaining time, its own window, and the absolute ceiling. Forecasts
// and delivery share this calculation.
export function jingleWaitMs(now: number, clearAtMs: number, windowMs: number): number {
  return Math.max(0, Math.min(clearAtMs - now, windowMs, JINGLE_WAIT_CEILING_MS));
}

async function waitForJingleClear() {
  const { clearAtMs, windowMs } = jingleWindow();
  const waitMs = jingleWaitMs(Date.now(), clearAtMs, windowMs);
  if (waitMs > 0) await sleep(waitMs);
}

// The gain a voice clip's liq_amplify carries: the caller's, plus this take's
// levelling trim only while the operator has levelling enabled. Every voice
// handoff (airVoice, airVoiceExchange) takes its gain from here, so the
// levelling decision is made once.
function annotatedGainDb(wavPath: string, gainDb: number): number {
  return voiceLevellingEnabled() ? levelledGainDb(wavPath, gainDb) : gainDb;
}

interface VoiceUriFlags {
  jingleOverlay?: boolean;
  jingleOverlayTrackAt?: number;
  noLeadin?: boolean;
}

// Annotate every voice clip with liq_amplify for gain and subwave_voice for marker matching.
// Leave the separate silent lead-in unannotated so it cannot produce the clip's air marker.
// subwave_no_leadin tells the mixer to skip that lead-in: the clip queues behind another
// whose duck is already down, so the pre-roll would be dead air. #1382.
export function voiceUri(
  wavPath: string,
  gainDb: number,
  voiceId: string,
  pauseDeliveryId: string | null = null,
  { jingleOverlay = false, jingleOverlayTrackAt, noLeadin = false }: VoiceUriFlags = {},
): string {
  const meta = [`subwave_voice="${voiceId}"`];
  if (noLeadin) meta.push('subwave_no_leadin="true"');
  if (jingleOverlay) meta.push('subwave_jingle_overlay="true"');
  if (jingleOverlayTrackAt != null) meta.push(`subwave_overlay_track_at="${Math.floor(jingleOverlayTrackAt / 1000)}"`);
  if (pauseDeliveryId) meta.push(`subwave_pause_delivery="${pauseDeliveryId}"`);
  if (gainDb !== 0) meta.unshift(`liq_amplify="${gainDb} dB"`);
  return `annotate:${meta.join(',')}:${wavPath}`;
}

// Best-effort playback duration of the clip ITSELF. Reads the exact length from
// a WAV header (the local engines) or measures an mp3 (the cloud engines), and
// only estimates from word count when the file is neither. This is the figure
// published to consumers as `durationMs` — the padding below belongs to the
// serialiser's hold, not to the speech.
export function clipDurationMs(wavPath: string, text: string): number {
  return measuredClipDurationMs(wavPath) ?? estimateSpeechMs(text);
}

export function measuredClipDurationMs(path: string): number | null {
  return wavDurationMs(path) ?? mp3DurationMs(path);
}

// The clip plus the lead-in and duck-tail padding: what airVoice holds the voice
// chain for, and what the drain budgets a segment at. A batched exchange's
// continuation line skips its lead-in, so budgeting every line at this figure
// over-estimates such an exchange, the safe direction.
export function speechDurationMs(wavPath: string, text: string): number {
  return paddedSpeechMs(clipDurationMs(wavPath, text));
}

/** A clip of known length as the voice chain holds it: plus its lead-in and
 *  duck tail, as speechDurationMs counts a rendered one. */
export function paddedSpeechMs(clipMs: number): number {
  return clipMs + VOICE_LEADIN_MS + VOICE_TAIL_MS;
}

// ~140 wpm, deliberately on the slow side so we over-, never under-estimate
// (an over-estimate just adds a little dead air; an under-estimate lets the
// next segment clip in over the tail).
function estimateSpeechMs(text: string): number {
  const words = (text || '').trim().split(/\s+/).filter(Boolean).length;
  return Math.ceil((words / 2.3) * 1000);
}

// Keep trailer parsing bounded, but size alone is never evidence of metadata.
const MP3_TRAILER_MAX_BYTES = 4096;

function hasValidMp3Trailer(buf: Buffer, off: number): boolean {
  let end = buf.length;
  if (end - off > MP3_TRAILER_MAX_BYTES) return false;
  // ID3v1/1.1 has no length field: its signature and fixed 128-byte extent
  // must occupy the end of the file, with no junk between it and the audio.
  if (end - off >= 128 && buf.toString('latin1', end - 128, end - 125) === 'TAG') end -= 128;
  if (end === off) return true;
  if (end - off < 32) return false;

  const footer = end - 32;
  if (buf.toString('latin1', footer, footer + 8) !== 'APETAGEX') return false;
  const version = buf.readUInt32LE(footer + 8);
  const size = buf.readUInt32LE(footer + 12);
  const count = buf.readUInt32LE(footer + 16);
  const flags = buf.readUInt32LE(footer + 20);
  if ((version !== 1000 && version !== 2000) || size < 32 || size > end - off
      || (flags !== 0 && flags !== 0x80000000)
      || (version === 1000 && flags !== 0)
      || buf.subarray(footer + 24, end).some(byte => byte !== 0)) return false;

  // APE's size includes the footer and items, but excludes its optional
  // header. Both records must agree, and every item must fit before the footer.
  let item = end - size;
  if (flags === 0x80000000) {
    if (item - 32 !== off
        || !buf.subarray(off, off + 20).equals(buf.subarray(footer, footer + 20))
        || buf.readUInt32LE(off + 20) !== 0xa0000000
        || buf.subarray(off + 24, off + 32).some(byte => byte !== 0)) return false;
  } else if (item !== off) return false;
  const keys = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (item + 8 > footer) return false;
    const valueSize = buf.readUInt32LE(item);
    const itemFlags = buf.readUInt32LE(item + 4);
    if ((itemFlags & ~7) !== 0 || (itemFlags & 6) === 6) return false;
    item += 8;
    const keyEnd = buf.indexOf(0, item);
    if (keyEnd < item || keyEnd >= footer) return false;
    const key = buf.toString('latin1', item, keyEnd);
    if (!/^[\x20-\x7e]{2,255}$/.test(key) || ['OggS', 'TAG', 'ID3', 'MP+'].includes(key)) return false;
    const folded = key.toLowerCase();
    if (keys.has(folded)) return false;
    keys.add(folded);
    const valueStart = keyEnd + 1;
    item = valueStart + valueSize;
    if (item > footer || ((itemFlags & 6) !== 2 && !isUtf8(buf.subarray(valueStart, item)))) return false;
  }
  return item === footer;
}

// Duration of an mp3 clip (ElevenLabs, Fish, openai-compatible) without
// decoding it: walk the frame headers and add up what each frame holds. That
// stays exact on variable bitrate, where file size over bitrate can come out
// seconds short, and short is the direction that lets the next line talk over
// this one. Returns null, so the caller falls back to the estimate, for
// anything that is not Layer III or that the walk cannot follow to the end.
function mp3DurationMs(path: string): number | null {
  try {
    const buf = readFileSync(path);
    let off = mp3FrameOffset(buf);
    if (off == null) return null;
    let seconds = 0;
    let frames = 0;
    for (let frame = mpegLayer3Frame(buf, off); frame && off + frame.length <= buf.length; frame = mpegLayer3Frame(buf, off)) {
      seconds += frame.seconds;
      frames += 1;
      off += frame.length;
    }
    if (frames < 2 || !hasValidMp3Trailer(buf, off)) return null;
    return Math.ceil(seconds * 1000);
  } catch {
    return null;
  }
}

// Duration from a WAV header (byteRate from `fmt `, byte count from `data`).
// Returns null for non-WAV or anything it can't parse, so the caller tries the
// mp3 reader and then the word-count estimate. Reads only the first 4KB —
// headers are tiny.
function wavDurationMs(path: string): number | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const head = Buffer.alloc(4096);
    const n = readSync(fd, head, 0, head.length, 0);
    if (n < 12 || head.toString('ascii', 0, 4) !== 'RIFF'
        || head.toString('ascii', 8, 12) !== 'WAVE') return null;
    let byteRate = 0;
    let dataSize = 0;
    let off = 12;
    while (off + 8 <= n) {
      const id = head.toString('ascii', off, off + 4);
      const size = head.readUInt32LE(off + 4);
      if (id === 'fmt ') {
        byteRate = head.readUInt32LE(off + 8 + 8);   // fmt body offset 8 → byteRate
      } else if (id === 'data') {
        dataSize = size;
        break;
      }
      off += 8 + size + (size % 2);   // chunks are word-aligned
    }
    if (!byteRate) return null;
    // Streamed WAVs sometimes write a bogus/placeholder data size — fall back
    // to the real file size minus the header we walked.
    if (!dataSize || dataSize > 0x7fffffff) {
      dataSize = Math.max(0, statSync(path).size - (off + 8));
    }
    if (!dataSize) return null;
    return Math.ceil((dataSize / byteRate) * 1000);
  } catch {
    return null;
  } finally {
    if (fd != null) closeSync(fd);
  }
}
