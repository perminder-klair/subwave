import { outputStartedAt, outputTrackStartedAt } from './output-timeline.js';
import { prepareEpisodeContext } from './show-preparation.js';
import { FlowAdmissionRefused } from './flow-admission-error.js';
import { dedicationSpeech } from '../alexa/dedications.js';
// Queue class and public singleton; helper implementations live in queue/.

import { copyFile, mkdir, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as queueEdit from './queue-edit-policy.js';
import type { QueueEditRefusal, QueueMoveStep, QueueClearKeptReason } from '../schemas/queue-edit.js';
import { basename } from 'node:path';
import { config, STATE_DIR } from '../config.js';
import { createSerialFileWriter, writeFileAtomic, writeFileAtomicSync } from '../util/atomic-file.js';
import { warnLimiter, type WarnLimiter } from '../util/warn-limiter.js';
import * as subsonic from '../music/subsonic.js';
import { flowSelectionFits } from '../music/sub-flow-selection.js';
import { discardFlow, expectFlowPlayback, flowPlaybackUri, sweepFlowAudio, type FlowPlayback } from '../music/sub-flow-playback.js';
import * as mix from '../music/mix.js';
import { planStemBeatsPair } from '../music/stem-beats-pair.js';
import { cachedWholeBeatGrid, prepareStemPairEvidence, prepareQueuedWholeBeatGrid, prioritizeQueuedWholeBeatGrid, wholeBeatGridEnabled } from '../music/whole-beat-grid.js';
import { cancelAnalyzerJobWait } from '../music/analyzer-job-slot.js';
import { quietOnlyEnabled } from '../music/analyze-quiet-pure.js';
import { bulkPassRunning } from '../music/tagger-lock.js';
import * as library from '../music/library.js';
import * as lyricsSources from '../music/lyrics-sources.js';
import * as loudness from '../music/loudness.js';
import { aboveKnownTrackCeiling } from '../music/track-duration.js';
import { anyCleanShow, heldBackFromShow } from '../music/explicit-policy.js';
import { anyShowClosesRequests, showClosesRequests } from '../util/requests-open.js';
import * as silenceTrim from '../music/silence-trim.js';
import * as hotMixSeam from '../music/hot-mix-seam.js';
import * as bassPots from '../music/bass-pot-policy.js';
import * as safeOutPolicy from '../music/safe-out-policy.js';
import * as percussionPhase from '../music/percussion-phase.js';
import { STORED_MIN_SEC, seamPhaseOf } from '../music/percussion-phase-policy.js';
import { hotMixOf } from '../music/hot-mix-policy.js';
import { safeSideOf } from '../music/hot-mix-grid.js';
import { trackBarsFor, type TrackBars } from '../music/track-bars.js';
import type { GridSide } from '../music/grid-side.js';
import { planPhraseSeam, type PhraseSeam } from '../music/phrase-mix-policy.js';
import * as hotMixAirtime from './hot-mix-airtime.js';
import * as cueLanding from '../music/cue-landing.js';
import * as libraryMount from '../music/library-mount.js';
import { capCueOutSec } from '../music/track-floor.js';
import { swallowedByCrossfade } from '../util/request-guard.js';
import * as showBoundary from './show-boundary.js';
import * as blocklist from '../music/blocklist.js';
import { artistRootKey, creditedActKeys, creditedActNames, trackKey, type CandidateLike } from '../music/recency.js';
import type { AirTimeOf } from '../music/show-recency.js';
import { repeatFinder, type RepeatSong } from '../music/request-match.js';
import { albumKeyFor } from '../music/album-facts.js';
import { speak, voiceGainDb } from '../audio/tts.js';
import {
  writeSilentWav,
  discardSilentWav,
  writePauseTalkCommit,
  readPauseTalkCommit,
  discardPauseTalkCommit,
  PAUSE_TALK_DIR,
} from '../audio/wav-silence.js';
import { normalizeForDisplay, stripSpeakerLabel } from '../audio/speech-text.js';
import * as djAgent from './dj-agent.js';
import * as programme from './programme.js';
import * as sfx from './sfx.js';
import * as jingles from './jingles.js';
import { jinglePlacement, pickRotateJingle, onJingleRotateOwnerChange } from './jingle-rotate.js';
import { overlayDue, overlayEnabled, overlayOffer, overlayOpening, overlayFits, overlayMixerStatus } from './jingle-overlay.js';
import * as beds from './beds.js';
import * as bedPolicy from './bed-policy.js';
import * as jingleShowSync from './jingle-show-sync.js';
import { allowedForShow } from './show-allowlist.js';
import { recentKindFrames, setKindOpenersSource } from './kind-openers.js';
import { vocalRunwayMs, segmentFitsRunway } from './vocal-runway.js';
import { trackLineOutOfPlace, type TrackRef } from './segment-position-policy.js';
import * as session from './session.js';
import type { HostSpeechStamp, TurnMeta } from './session.js';
import { promptRecapEntries, VERBATIM_META } from './prompt-memory.js';
import { claimOperatorPress, inOperatorPress, OPERATOR_PRESS_META, recordSpokenPress } from './operator-lines.js';
import { micOpen, micPublic } from './mic-state.js';
import { afterHoldCancel, MIC_HOLD_FILE, MIC_HOLD_FILE_MAX_AGE_MS, micOverMeetsChange, micOverRefusal } from './mic-policy.js';
import { dropBoothText, PLACED_DIR } from './voice-drop.js';
import { currentPlacement, placedLineStale, type PlaceRefusal, type PlacementScope } from './placed-line.js';
import { bedRefitNeeded, dropFates, placementRefusal, type DropRemovalCause } from './drop-placement-policy.js';
import { getFullContext, getClockContext, energyForDaypart, previewedShowHandover } from '../context.js';
import * as settings from '../settings.js';
import { showKeyAt } from './show-boundary.js';
import { programmeShowKey } from './resume-show.js';
import { TRANSITION_EFFECTS, type TransitionEffect } from '../settings/vocab.js';
import type { MixDropReason, SeamAskRefusal, SeamRead } from '../schemas/transitions.js';
import { buildSeamRead, cutSpokenClip, noteSpokenClip, readSeamMarkers } from './seam-read.js';
import { logEvent } from '../observability/events.js';
import { recordPlaybackFailure } from '../observability/playback-failures.js';
import { djCallsAllowed, isStreamOffAir, presentListeners, programmePaused, setStreamOffAir } from './listeners.js';
import { micYields, trackLineVoiceAllowed } from './voice-policy.js';
import { speakClockAllowed, stationIdDaypartDrifted, stationIdDaypartStamp } from './clock-policy.js';
import { standInToken } from './stand-in-policy.js';
import { foldLabels, scriptLeakVerdict } from '../util/script-leak-policy.js';
import { writerSources } from '../util/script-leak-sources.js';
import { judgeHostNames, setHostNameScene, type PromptHandover } from './host-name-guard.js';
import {
  currentTalkAir,
  inTalkAirScope,
  suppressScheduledSpeechDuringHandoff,
  talkOnlyBetweenTracks,
  withTalkAir,
} from './talk-air.js';
import {
  PAUSE_TALK_ARM_MAX_AGE_MS,
  PAUSE_TALK_EXIT_CROSS_SEC,
  micHoldCrossAllowanceSec,
  PAUSE_TALK_MARKER_POLL_MS,
  PAUSE_TALK_RECOVERY_AMBIGUITY_MS,
  pauseTalkArmExpired,
  pauseTimelineDelayMs,
  releaseDelayMs,
  resolveTalkPlacement,
  silenceDurationMs,
  unarmedBreakAtBoundary,
  wantsPauseTalk,
} from './pause-talk.js';
import {
  inspectPauseVoiceDelivery,
  pauseExchangeOwnedThrough,
  pauseHandoffPending,
  pauseLineDeliveryIds,
  waitForPauseExchangeClaim,
  waitForPauseLineStarted,
  waitForPauseVoiceClaim,
  waitForPauseVoiceStarted,
} from './queue/pause-voice-delivery.js';
import * as webhooks from './webhooks.js';
import * as scrobble from './scrobble.js';
import * as liquidsoapControl from './liquidsoap-control.js';
import {
  cueProbeBudgetMs,
  beatPhaseBudgetMs,
  drainAction,
  introRenderBudgetSec,
  mountCheckBudgetMs,
  playableDurationSec,
  remainingSec,
  hotMixBufferSec,
  seamWindowSec,
  shouldDeadlinePick,
  unknownLandingAction,
  type LandingSeam,
  DEADLINE_PICK_COOLDOWN_SEC,
  successorPickLeadSec,
  shouldPickAhead,
} from './drain-policy.js';
import {
  abandonedRenderWaitable,
  backgroundStartVeto,
  PREPARED_RENDER_VETO_WORDS,
  preparedRenderVeto,
  preparedRenderWaitable,
  STEM_BEATS_SEAM_VETO_WORDS,
  stemBeatsEvidenceBudgetMs,
  stemBeatsGoFirst,
  stemBeatsOccurrence,
  stemBeatsOutCueInSec,
  stemBeatsSeamVeto,
} from './stem-beats-prep-policy.js';
import {
  commitSatisfied,
  skipJingleCrossSec,
  skipPrepAction,
  songFedAtMs,
  targetedSkipRefusal,
  SKIP_COMMIT_WAIT_MS,
  SKIP_ORDERED_MARKERS,
  SKIP_POLL_INTERVAL_MS,
} from './skip-policy.js';
import type { FadeRefusalReason, SkipRefusalReason, StopSpeechRefusalReason } from '../schemas/dj.js';
import * as fadePolicy from './fade-policy.js';
import * as stemBlend from './stem-blend.js';
import { clipQaSummary } from './clip-qa-log.js';
import { gridSeamDecision } from './grid-transition-policy.js';
import * as beatGridBackground from './beat-grid-background-policy.js';
import * as stemBeats from './stem-beats.js';
import { newStyleStandDown, stemBeatsEnabled, stemBeatsPreferred, stemMixesAllowedIn } from './regular-stem-mode.js';
import type {
  DjGestures,
  DjLogEntry,
  LinkRow,
  NowPlaying,
  Persona,
  PlacedDrop,
  PlacedLine,
  QueueItem,
  RecentPlay,
  Track,
} from './queue/types.js';
import { STEER_ONCE_KEY } from './queue/types.js';
import {
  BACKFILL_DEDUP_MAX_GAP_MS,
  EMPTY_DJ_QUEUE_CLEAR_THRESHOLD,
  effectiveStartedAtIso,
  effectiveStartedAtMs,
  heardAtMs,
  heardDelayMs,
  handoffAnchorReachesBoundary,
  bedLinkClockDriftSec,
  boundaryCarriesTrackVoice,
  exchangeSegment,
  formatAgo,
  heldAnchorPlayableSec,
  keptGridCrossSec,
  knownDurationSec,
  linkClockDrifted,
  nextTransitionLabel,
  pickLeadSec,
  pickLinkInterval,
  playAlreadyRecorded,
  PICK_SHOW_LOOKAHEAD_SEC,
  pickShowDate,
  requestIntroSeesRow,
  shouldDropCrossSessionLink,
  shouldDropObsoleteHostSpeech,
  shouldDropStaleLink,
  staleLinkNamed,
  sleep,
  TRANSITION_LEDGER_SIZE,
  transitionAskOf,
  ENTRY_EFFECTS,
  seamRecordAtPlay,
  hotMixLeadSec,
  pendingStemCueInSec,
  seamStartSec,
  hotMixAnnotation,
  stemClipExtraSec,
  stemClips,
  stemOutgoingLeadSec,
  onAirSecWith,
  type StemClips,
  voiceChannelFor,
} from './queue/pure.js';
import {
  PUSH_PROBE_INTERVAL_MS,
  PUSH_PROBE_MAX_READS,
  probeVerdict,
  repickAfterFailure,
} from './resolve-probe.js';
import {
  KIND_LABEL,
  TRACK_TIED_KINDS,
  VOICE_KINDS,
  mayReplacePendingTalk,
  pendingVoiceStale,
} from './queue/kinds.js';
import type { PendingTalk } from './queue/kinds.js';
import {
  BED_MARKER_FRESH_MS,
  VOICE_LEADIN_MS,
  HANDOFF_TO_AIR_MS,
  VOICE_HOLD_MAX_MS,
  airVoice,
  airVoiceExchange,
  batchExchangeDelivery,
  voiceBusy,
  endSpeechHold,
  speechBetweenLines,
  speechHandoffLanded,
  speechStoppable,
  adoptSpeech,
  speechSegment,
  measuredClipDurationMs,
  clipDurationMs,
  speechDurationMs,
  paddedSpeechMs,
  exchangeWindowMs,
  writeHandoff,
  handoffsLanded,
  jingleAiredAtMs,
  jingleWaitMs,
  jingleWindow,
  lastAiredJingleFilename,
  interposedSince,
  readJingleMarker,
  type QueuedVoice,
  type VoiceHandoff,
} from './queue/voice-io.js';
import { awaitIntroRender, IntroRenderTracker } from './queue/intro-render.js';
import { playSource } from './play-source-policy.js';
import { pollVoiceMarker } from './queue/voice-marker.js';
import { notifyCut, notifyQueued, notifySpoken } from './voice-events.js';
import { createHandoverEdge, notifyCoastHandover, type HandoverReason } from './coast-handover.js';
import { coastLedger, offCoastVerdict, offCoastWarning } from './off-coast-policy.js';
import { picksAllowed } from './dj-budget.js';
import { aiOnAir, onStationModeChange, setAutoReturnSource, setStationMode, stationModePublic } from './station-mode.js';
import type { StationModeAutoReturn, StationModeView } from '../schemas/station-mode.js';
import * as autoReturn from './auto-return-policy.js';
import * as seamAsk from './seam-ask-policy.js';

// A queue row's id (S2): short, opaque, unique enough within one queue.
const newQid = () => randomBytes(6).toString('hex');

// The library's BPM and key for a track, for QueueItem.libraryMix (#2584):
// one lean primary-key read (no acoustic blobs) at the moment a track is
// queued or an untracked play starts, so the once-a-second seam read answers
// from memory. Guarded: push() is on a listener request's critical path, and
// a display stamp may never decide whether a track is queued.
function libraryMixOf(id: string | null | undefined): QueueItem['libraryMix'] {
  if (!id) return undefined;
  try {
    return library.queueTempoStamp(id);
  } catch {
    return undefined;
  }
}

// Placed voice drops as the voice chain holds them, back to back, each padded
// like any clip; their lengths were measured when they came in (voice-drop.ts).
function dropsVoiceMs(drops: readonly PlacedDrop[]): number {
  return drops.reduce((sum, d) => sum + paddedSpeechMs(Math.round(d.durationSec * 1000)), 0);
}

// How the booth log names a placed press.
function placedPressLabel(line: PlacedLine): string {
  if (line.press === 'segment') return `${line.kind} segment`;
  return line.press === 'say' ? 'line' : 'skill segment';
}

// A row's drops by press: a placed line may be several clips under one id
// (an exchange), which a reader sees as one entry with their total length.
function placedPresses(drops: readonly PlacedDrop[]) {
  const out: {
    id: string; kind: 'drop' | 'say' | 'segment' | 'skill'; type?: string; durationSec: number; by?: string;
    lines?: { text: string; personaName: string | null }[];
  }[] = [];
  for (const d of drops) {
    let p = out.find(o => o.id === d.id);
    if (!p) {
      p = {
        id: d.id, kind: d.line ? d.line.press : 'drop', durationSec: 0,
        ...(d.line ? { type: d.line.kind, lines: [] } : {}),
        ...(d.by ? { by: d.by } : {}),
      };
      out.push(p);
    }
    p.durationSec = Math.round((p.durationSec + d.durationSec) * 10) / 10;
    if (d.line) p.lines!.push({ text: normalizeForDisplay(d.line.text), personaName: d.line.persona?.name ?? null });
  }
  return out;
}

// The same drops, in the same order: what a bed was sized for still holds.
function sameDrops(now: readonly PlacedDrop[] | undefined, then: readonly PlacedDrop[]): boolean {
  return !!now && now.length === then.length && now.every((d, i) => d.id === then[i].id);
}

const NOW_PLAYING_POLL_MS = 1500;
// Two watcher ticks, so a song's opening always gets at least one offer.
const OVERLAY_HEAD_WINDOW_MS = NOW_PLAYING_POLL_MS * 2;
// Watcher ticks that look again for a jingle marker that landed after the
// track it preceded was seen (#2519): it trails now-playing.json by ~50 ms.
const HEARD_RECHECK_TICKS = 2;

// Everything the outside world is told about ONE spoken segment, held in a
// single value because it is now read twice — once when the clip is committed
// (onQueued) and once when it airs (onSpoken). Two hand-built copies at each of
// the four call sites is exactly the drift #1382 removed.
interface SegmentDesc {
  kind: string;
  /** Which handoff file carried the clip — the caller picked it, so it says
   *  so rather than letting the payload re-derive it from `kind` and get a
   *  boundary-deferred ident (say-kind, intro channel) wrong. */
  channel: 'say' | 'intro';
  text: string;
  meta?: TurnMeta;
  persona?: Persona | null;
  /** Booth-log line when it differs from the spoken text (banter prefixes the speaker). */
  logText?: string | null;
  /** Whether this segment also fires the legacy dj.say/dj.link event. */
  legacy?: boolean;
  /** A multi-line handoff becomes aired only when its final line reaches the
   * live edge. Single-line handoffs omit this and settle as before. */
  settlesHandoff?: boolean;
}

// One pending slot holds one rendered segment. Its clip list supports multi-voice exchanges;
// the talk planner prevents another scheduled segment replacing it. #1485 FR 5b.
interface PendingVoice {
  kind: string;
  clips: {
    text: string;
    wavPath: string;
    persona: Persona | null;
    meta: TurnMeta;
    settlesHandoff?: boolean;
  }[];
  /** Daypart the model was allowed to claim, or null. stationIdDaypartDrifted
   *  refuses a stale clip on this stamp. */
  daypart: string | null;
  /** Whether the clips are lines of one multi-voice exchange, which decides the
   *  attribution they air under and the single webhook they owe. */
  exchange: boolean;
  /** Enqueue time — the anchor for both the stale drop and the planner's hold. */
  t: number;
  /** A show opted this long skill segment into a real silent break. */
  pauseTalk?: boolean;
  /** Track boundaries this wanted break has held through with no silence armed
   *  (unarmedBreakAtBoundary). */
  pauseUnarmedBoundaries?: number;
  /** Set only once the drain has handed its silence item to Liquidsoap. Its
   *  presence means COMMITTED: the mixer holds a real gap that only this clip
   *  can fill, so no other path may air, drop or replace the segment. */
  pauseId?: string;
  /** When the silence was handed over — the bound on that commitment. */
  pauseArmedAt?: number;
  /** The predecessor's crossfade, which is mixed over the head of the silence
   *  (`cross` sizes a transition from the OUTGOING track's stamp). Budgeted
   *  into the silence and paid back as the release delay. */
  pauseIncomingCrossMs?: number;
  /** Full silent item length, used to reject an old matching marker after a
   *  restart without applying the unrelated bed marker freshness window. */
  pauseSilenceMs?: number;
  /** Stable identity of the track whose seam already owns the silent item.
   *  Recovery uses it to suppress a second hidden item at that same seam. */
  pauseTrackKey?: string;
  /** Net music-timeline delay persisted with the commitment, because a crash
   *  can happen before queue.json snapshots the same value on QueueItem. */
  pauseDelaySec?: number;
  /** The marker matched and this voice has started joining the serialiser. */
  pauseReleasing?: boolean;
  /** An exchange's break (#2435): how many of its lines have had their post-air
   *  bookkeeping, written into the commitment after each one, so a restart in
   *  the middle of the conversation neither republishes a line the mixer owns
   *  nor logs a line twice. */
  pauseSpokenLines?: number;
  /** Optional effect selected with the line; handed over only when the voice is. */
  sfx?: string | null;
  /** Process-local completion signal. Deliberately omitted by JSON.stringify;
   *  after restart the durable queue owns playout but no dead caller is waiting. */
  onCompleted?: (aired: boolean) => void;
  /** Set only while reconstructing the commitment: recovery waits out an old
   *  mixer's ambiguous read/delete/start interval before deciding the clip was
   *  never published. It may ride the final acknowledgement write harmlessly. */
  pauseRecovered?: boolean;
  /** Durable controller acknowledgement written after the stable delivery id
   *  reached the mixer's start marker and post-air bookkeeping completed. */
  pauseAcknowledgedAt?: number;
  /** Do not air before this instant, even if an estimated final track ends
   * early. Used only by a between-tracks show handoff. */
  notBefore?: number | null;
  /** Present only for ordinary automatic speech owned by the active show's host. */
  hostSpeech?: HostSpeechStamp | null;
  /** The track a track-tied segment was written about (#2756), or null for
   *  any other. It airs only at the change out of that track
   *  (segment-position-policy.ts trackLineOutOfPlace). */
  about?: TrackRef | null;
}

// Only a show handoff needs its rendered clips to survive queue recovery: every
// other deferred segment can be regenerated by its next scheduled slot, while
// a handoff has one editorial moment and an absolute post-boundary deadline.
// Functions are process-local and intentionally omitted from the snapshot.
function pendingHandoffSnapshot(p: PendingVoice | null) {
  if (p?.kind !== 'handoff' || typeof p.notBefore !== 'number' || !Number.isFinite(p.notBefore)) {
    return null;
  }
  return {
    kind: 'handoff',
    clips: p.clips,
    daypart: p.daypart,
    exchange: p.exchange,
    t: p.t,
    pauseTalk: false,
    sfx: p.sfx,
    notBefore: p.notBefore,
  };
}

function recoveredPendingHandoff(raw: unknown): PendingVoice | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (p.kind !== 'handoff' || !Number.isFinite(p.t) || !Number.isFinite(p.notBefore)
      || typeof p.exchange !== 'boolean' || !Array.isArray(p.clips) || !p.clips.length
      || !(p.daypart == null || typeof p.daypart === 'string')
      || !(p.sfx == null || typeof p.sfx === 'string')) return null;
  const clips: PendingVoice['clips'] = [];
  for (const value of p.clips) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const clip = value as Record<string, unknown>;
    if (typeof clip.text !== 'string' || typeof clip.wavPath !== 'string'
        || !clip.meta || typeof clip.meta !== 'object' || Array.isArray(clip.meta)
        || !(clip.persona == null || (typeof clip.persona === 'object' && !Array.isArray(clip.persona)))
        || !(clip.settlesHandoff == null || typeof clip.settlesHandoff === 'boolean')) return null;
    clips.push({
      text: clip.text,
      wavPath: clip.wavPath,
      persona: clip.persona as Persona | null,
      meta: clip.meta as TurnMeta,
      ...(typeof clip.settlesHandoff === 'boolean' ? { settlesHandoff: clip.settlesHandoff } : {}),
    });
  }
  return {
    kind: 'handoff',
    clips,
    daypart: (p.daypart as string | null | undefined) ?? null,
    exchange: p.exchange,
    t: p.t as number,
    pauseTalk: false,
    sfx: (p.sfx as string | null | undefined) ?? null,
    notBefore: p.notBefore as number,
  };
}

export interface ExchangeOutcome {
  accepted: boolean;
  /** Why it was not accepted, when the caller acts on the cause: see
   *  Queue.deliverExchange. Absent for a render failure. */
  reason?: 'boundary-taken';
}

/** Why model-written speech was dropped before TTS: 'stand-in' = the line was a
 *  stand-in (stand-in-policy); 'script-leak' = it carried a word from a
 *  writing system its speaker's languages do not use (script-leak-policy);
 *  'wrong-host' = it named a station presenter who is not on the air
 *  (host-name-policy). */
export type SpeechDrop = 'stand-in' | 'script-leak' | 'wrong-host';

export interface AnnounceOutcome {
  accepted: boolean;
  deferred: boolean;
  /** Why it was not accepted, when the caller acts on the cause: see
   *  SpeechDrop. */
  reason?: SpeechDrop;
  /** Resolves true after ordinary post-air bookkeeping runs, false if the held
   *  segment is displaced or cannot be handed over. */
  completed: Promise<boolean>;
}

// Re-exported so every existing `from './queue.js'` import keeps working.
export {
  boundaryCarriesTrackVoice,
  playAlreadyRecorded,
  shouldDropCrossSessionLink,
  shouldDropObsoleteHostSpeech,
  shouldDropStaleLink,
} from './queue/pure.js';
export { registerSkillKinds } from './queue/kinds.js';
export type { NowPlaying, QueueItem, Track } from './queue/types.js';

// Every cue arbitration in the drain starts the same way: throw out anything
// that is not a real, positive offset, then take the extreme (earliest for a
// cue_out, latest for a cue_in). Shared so a fourth candidate cannot be added
// to one of those lists under a quietly different notion of "real" — which is
// how the cap, the trim and a rendered blend would stop agreeing about the
// tail they all cut.
function positiveCues(values: (number | null | undefined)[]): number[] {
  return values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
}

function pauseTrackKey(item: QueueItem): string {
  return item.track.id ? `id:${item.track.id}` : `track:${trackKey(item.track)}`;
}

interface IntroSpeechIdentity {
  script: string | null | undefined;
  wav: string | null | undefined;
  kind: string | null | undefined;
  persona: Persona | null;
  hostSpeech: HostSpeechStamp | null;
}

function introSpeechIdentity(item: QueueItem): IntroSpeechIdentity {
  return {
    script: item.introScript,
    wav: item.introWav,
    kind: item.introKind,
    persona: item.introPersona ?? null,
    hostSpeech: item.introHostSpeech ? { ...item.introHostSpeech } : null,
  };
}

function sameHostSpeechStamp(a: HostSpeechStamp | null | undefined, b: HostSpeechStamp | null | undefined): boolean {
  if (!a || !b) return a == null && b == null;
  return a.showKey === b.showKey && a.personaId === b.personaId && a.revision === b.revision;
}

function introSpeechUnchanged(item: QueueItem, expected: IntroSpeechIdentity): boolean {
  return item.introScript === expected.script
    && item.introWav === expected.wav
    && item.introKind === expected.kind
    && (item.introPersona?.id ?? null) === (expected.persona?.id ?? null)
    && sameHostSpeechStamp(item.introHostSpeech, expected.hostSpeech);
}

// Manual jingle presses that may be pending at once (see playJingle). A bound on
// a runaway loop across different filenames, not a policy on how many
// announcements an operator may line up.
const PENDING_JINGLE_MAX = 3;
// Keep one pending automatic rotate separately from manual-jingle capacity. A second rotate
// means the first never aired; skip the new offer rather than stacking clips with no remove
// path. #1619.
const PENDING_ROTATE_JINGLE_MAX = 1;
// How long a press stays pending before it is assumed lost. A mixer restart
// empties jingle_now_queue and drops the request with no signal, so this is what
// stops that from wedging the button shut. Generously past any single track, so
// it never retires a press that is merely waiting for its boundary.
const PENDING_JINGLE_TTL_MS = 30 * 60 * 1000;
// Give the next show a natural seam if one is close, but never let either a
// complete handoff pair, or an as-yet-unrendered handoff, become a detached
// greeting several minutes into that show.
const HANDOFF_BOUNDARY_WAIT_MS = 2 * 60_000;
// How often a wait on a background Stem Beats render reads the clock again
// (whileRunway): a skip or a fade moves it, and the reserve is 50 s.
const RUNWAY_POLL_MS = 500;

const STEM_BLEND_EXIT_KEYS = ['washout', 'washoutAuto', 'washoutDelay', 'loop', 'loopBar', 'crossSec'] as const;

// What "start now" on a steer clears: the DJ's own queued picks. Listener
// requests, operator queueing and a steer's own tracks stay.
const startNowDrops = (i: QueueItem) => !!i.aiPicked && !i.requestedBy && !i.steer;
// What is still ahead once it has: one the mixer has already taken plays out.
const startNowKeeps = (i: QueueItem) => i.sent || !startNowDrops(i);

// Detect a queued Sub/Flow handoff from Liquidsoap's serialized queue entry.
function flowHandoffPresent(occurrence: string) {
  try { return readFileSync(config.liquidsoap.queueFile, 'utf8').includes(`subwave_flow=${JSON.stringify(occurrence)}`); }
  catch { return false; }
}

// The names a pushed intro was written around: its track's credits, the
// requester it greets, the track it back-announces and whatever its writer was
// handed for it (speakable's `names`).
function introNames(script: unknown, track: any, requestedBy: unknown, linkPrev: any): unknown[] {
  return [...introCredits(track, requestedBy, linkPrev), ...writerSources(script)];
}

// A track slimmed to what the stale-link guard reads (queue/types.ts LinkRow).
function linkRowOf(track: Partial<LinkRow>): LinkRow {
  return { id: track.id ?? null, title: track.title ?? null, artist: track.artist ?? null };
}

// The credits alone (speakable's `credits`): what the off-air-presenter rule
// may take a persona-like word for. Never the writer's prompt, which can carry
// the previous host in its recap or the next one in its handover.
function introCredits(track: any, requestedBy: unknown, linkPrev: any): unknown[] {
  return [track?.title, track?.artist, track?.album, track?.albumArtist, requestedBy, linkPrev?.title, linkPrev?.artist];
}

interface SpeakableOpts {
  verbatim?: boolean;
  persona?: Persona | null;
  names?: readonly unknown[];
  scriptChecked?: boolean;
  /** Names the off-air-presenter rule takes a persona-like word for (a track's
   *  credits): never `names`, which carries what the writer was handed. */
  credits?: readonly unknown[];
  /** The other voices of the exchange the line belongs to (on the air for it). */
  cast?: readonly (Persona | null | undefined)[];
  /** The next-show nod the line's prompt carried (host-name-guard.ts); undefined reads the live one. */
  handover?: PromptHandover;
}

// What the request refusal lines are asked about: an id, or the resolved track,
// which also recognises another copy of the song on air.
type RequestAckTrack = string | (RepeatSong & { id?: string | null }) | null | undefined;

class Queue {
  upcoming: QueueItem[] = [];  // request items pushed by listeners, not yet playing
  current: QueueItem | null = null;    // what's broadcasting right now (request or auto)
  history: QueueItem[] = [];   // finished tracks, newest first
  djLog: DjLogEntry[] = [];    // controller-level events for the web UI
  lastSeenKey: string | null = null;   // for change detection in the watcher
  _nowPlaying: NowPlaying | null = null;   // last parse of now-playing.json, refreshed by the watcher
  _nowPlayingFresh = false;            // true once the watcher's first tick has landed
  senderBusy = false;          // drain-to-Liquidsoap mutex
  pendingForceDrain = false;   // a forced drain arrived while senderBusy — re-run on release
  pickerBusy = false;          // prevent concurrent LLM picks
  autoPick = true;             // toggle: should we ask Ollama for next track when idle
  autoLink = true;             // toggle: random DJ links between auto tracks
  tracksUntilLink = pickLinkInterval();
  _transitionsSinceSfx = 999;  // DJ-mode transition-FX spacing counter (see drainToLiquidsoap)
  _lastBed: string | null = null;      // last bed aired — anti-repeat for bed-policy.pickBed
  // The seam record of the track on air, as written to plays.transition_* when
  // it started, for the admin seam read (GET /dj/seam). Memory only: after a
  // restart the read has no label for the seam on air, which it says (absent).
  _airedSeam: { item: QueueItem; label: string | null } | null = null;
  // A track that came on with no marker between it and the song before (#2519):
  // the jingle marker lands ~50 ms after now-playing.json and the watcher can
  // tick in between, so the next HEARD_RECHECK_TICKS ticks look again
  // (recheckJingleSeam), and a late marker sets the seam label and the heard
  // delay together. Null once found, run out, or the track has moved on.
  private _jingleSeamRecheck: {
    item: QueueItem;
    outgoing: { track: Track; startedAt?: string } | null;
    prevStartedMs: number;
    ticksLeft: number;
  } | null = null;
  _lastBedStartedAt = 0;               // bed-playing.json's last-seen startedAt — the edge onBedStarted fires on
  _recentEffects: string[] = [];  // the model's last few transition CHOICES — anti-streak guard + fed back into the pick event turn
  _mixApplied = new WeakSet<QueueItem>(); // items applyMixTransition has reached — their ask is the ledger's, not a pending one
  _persistTimer: NodeJS.Timeout | null = null; // debounce for the queue.json snapshot
  _recentPlaysTimer: NodeJS.Timeout | null = null; // debounce for the recent-plays.json sidecar
  _recentPlays: RecentPlay[] = [];
  _emptyDjQueueStreak = 0;      // consecutive reconcile checks seeing an empty dj_queue while sent items remain — see reconcileWithDjQueue
  _resolveFailStreak = 0;       // consecutive pushes Liquidsoap never resolved — re-pick budget, see onPushResolveFailed
  _deadlinePickAt = 0;          // last deadline-pick ATTEMPT (ms epoch) — failure-retry cooldown, see maybeDeadlinePick
  // Auto-return (S19): the clock's state. Every rule is auto-return-policy.ts.
  _autoReturn: autoReturn.AutoReturnClock = autoReturn.STOPPED_CLOCK;
  _autoReturnFiring = false;
  // Fade out now (S7): the fade running, or null (fade-policy.ts FadeState).
  _fade: fadePolicy.FadeState | null = null;
  _coastHandover = createHandoverEdge(); // armed by a queued track starting, fired by the first moment picking stops (#1975, #1992)
  _pendingVoice: PendingVoice | null = null; // one boundary-deferred segment awaiting the next track start — see announceAtNextTrack
  // The live mic's hold, while one is armed or on air (armMicHold).
  _micHold: { holdId: string; path: string; before: QueueItem | null; after: QueueItem | null; pushed: boolean } | null = null;
  // When an open talk-over reaches its limit, epoch ms (micOverOpens).
  _micOverUntil: number | null = null;
  _handoffBoundaryTimer: NodeJS.Timeout | null = null;
  _handoffGenerationTimer: NodeJS.Timeout | null = null;
  _lengthDropped = new WeakSet<QueueItem>();
  _renderBlend = stemBlend.maybeRenderBlend;
  _stemBlendSuits = stemBlend.stemBlendSuits;
  _renderStemBeats = stemBeats.maybeRenderStemBeats;
  // The background render's recheck reads the pair's plan through this seam,
  // so scripts/stem-beats-background.test.ts can arm a stubbed render.
  _planStemBeats = planStemBeatsPair;
  // A render may run while the drain prepares speech and other handoff data.
  // Queue items identify occurrences, including repeated tracks.
  private _backgroundBeats = new WeakMap<QueueItem, {
    successor: QueueItem;
    result: Promise<Awaited<ReturnType<typeof stemBeats.maybeRenderStemBeats>>>;
    abandoned: boolean;
    // The pair gets a Stem Blend (stemBeatsGoFirst), so nothing rendered here:
    // the drain renders it, and Stem Beats is still untried if that fails.
    leftToBlend: boolean;
  }>();
  // Background renders abandoned while still running, until each settles
  // (settleAbandonedBeats).
  private _settlingBeats = new Set<Promise<unknown>>();
  // When the skip being prepared goes ahead whatever is ready (epoch ms), or
  // null with none (commitBeforeSkip). It is the end of the track on air.
  private _skipBy: number | null = null;
  _preparedBlends = new WeakMap<QueueItem, { successor: QueueItem; track: NonNullable<QueueItem['stemBlend']>['originalExit'] }>();
  _introRenders = new IntroRenderTracker<QueueItem>(); // timed-out pre-renders stay reusable by airIntro
  private _introPublications = new WeakMap<QueueItem, Promise<void>>();
  // Jingle handoffs made but not yet heard — see playJingle. ONE map for both
  // callers on purpose: the de-duplication question ("is this clip already
  // waiting?") has to be answered across the operator's presses and the
  // automatic rotate together, so a second map would be a second source of
  // truth for it. Only the CAP is per-caller, which is what `rotate` records.
  _pendingJingles = new Map<string, { at: number; rotate: boolean }>();
  _tracksSinceJingle = 0;       // track boundaries since the last controller-drawn jingle — the count radio.liq's rotate used to keep (#1619)
  _lastRotateJingle: string | null = null; // last jingle handed to the mixer (rotate, overlay or operator press) — the anti-repeat fallback when no jingle marker exists yet
  _tracksSinceOverlay = 0;      // song starts since the last overlay offer — read only in `over`; `both` rides _tracksSinceJingle (jingle-overlay.overlayDue)
  private _overlayBoundary: { at: number; speech: boolean; offered: boolean } | null = null;
  // Speech that is still being written or rendered has no handoff yet, so
  // onQueued has not reserved the song for it. Counted so an optional overlay
  // ID cannot take the song's opening from it (see whileTalkInFlight).
  _talkInFlight = 0;
  private readonly _speechForecasts = new Map<string, {
    voiceId: string; expectedAt: string; durationMs: number; text: string;
  }>();
  /** The last line booked as aired, for a stop that lands while it is still
   *  being said (stopSpeech). */
  private _spoken: {
    voiceId: string; kind: string; airedAt: number | null; bookedAt: number; clipMs: number;
    turn: ReturnType<typeof session.appendTurn>; logEntry?: { message: string };
  } | null = null;
  _overlayMixerStatus = async () => overlayMixerStatus(await liquidsoapControl.sendCommand('jingle_overlay_status'));
  // The running mixer's DJ Hot Mix capabilities (liquidsoap-control.ts, each
  // failing closed), fields so tests can stand them in: the tempo stretch and
  // the safe transition (both needed for any plan), and the bass pots.
  _hotMixStretchBuilt = () => liquidsoapControl.hotMixStretchBuilt();
  _hotMixSafeBuilt = () => liquidsoapControl.hotMixSafeBuilt();
  _hotMixPotsBuilt = () => liquidsoapControl.hotMixPotsBuilt();
  // One track's trusted beat grid and measured bars (music/track-bars.ts); a
  // field too.
  _hotMixTrackFor = (id: string): Pick<TrackBars, 'side' | 'structure'> => trackBarsFor(id);
  // The percussion read for the beat phase (music/percussion-phase.ts) and the
  // file or stream it reads; fields too.
  _measureBeatOffset = percussionPhase.measureBeatOffset;
  _hotMixSource = (t: Track): string | null => {
    try {
      return subsonic.findLibraryFile(t) || (t.id ? subsonic.getRawStreamUrl(t.id) : null);
    } catch { return null; }
  };
  _onMusicStartedForJingles = jingleShowSync.onMusicStarted;
  _bedCatalog = beds.catalog;
  _bedGetPath = beds.getPath;
  _writeHandoff = writeHandoff;
  _speak = speak;
  _airVoice = airVoice;
  // An exchange airs as one batch so the mixer's voice queue never drains
  // between speakers — see airVoiceExchange.
  _airExchange = airVoiceExchange;
  _considerIdRotationRecovery = async (track: Track) => {
    // Dynamic import keeps queue <-> tagger ownership acyclic at module init.
    const { considerIdRotationRecovery } = await import('./tagger.js');
    await considerIdRotationRecovery(track);
  };

  // Null when the clean just dropped the line: there is nothing to render.
  startIntroRender(item: QueueItem) {
    this.cleanUnrenderedIntro(item);
    if (!item.introScript) return null;
    const expected = introSpeechIdentity(item);
    const kind = expected.kind || 'dj-speak';
    const render = this._introRenders.start(item, () => this._speak(expected.script!, {
      kind,
      persona: expected.persona,
    }));
    void render.then(result => {
      if (result.status === 'rendered') {
        if (!this._lengthDropped.has(item) && !item.introAired && introSpeechUnchanged(item, expected)) item.introWav = result.wav;
        else if (this._lengthDropped.has(item)) void unlink(result.wav).catch(() => {});
      } else {
        this.log('error', `TTS failed: ${(result.error as Error).message}`);
      }
    });
    return render;
  }

  // Recovered/legacy scripts may predate the guard. Clean before the render
  // identity is captured, and keep the displayed/stored line equal to TTS input.
  // An existing WAV already owns its words and must never be relabelled.
  //
  // A snapshot can hold a script from before the stand-in gate in push() with
  // introLabelChecked already set, so the flag only answers whether to strip a
  // label: the same stand-in test runs either way, and the track plays without
  // its link. A checked script keeps its exact words.
  cleanUnrenderedIntro(item: QueueItem) {
    if (item.introWav && existsSync(item.introWav)) return;
    if (!item.introScript) return;
    const speaker = item.introPersona ?? settings.getEffectivePersona();
    const written = item.introLabelChecked
      ? item.introScript
      : stripSpeakerLabel(item.introScript, speaker?.name ? [speaker.name] : []);
    const spoken = this.speakable(written, item.introKind || 'dj-speak', {
      persona: speaker,
      names: introNames(item.introScript, item.track, item.requestedBy, item.linkPrev),
      credits: introCredits(item.track, item.requestedBy, item.linkPrev),
      scriptChecked: item.introScriptChecked === true,
      handover: this.promptHandoverAt(item.selectionShowAt),
    });
    if (!spoken) {
      item.introScript = null;
      item.introPersona = null;
      item.introHostSpeech = null;
    } else if (!item.introLabelChecked) {
      item.introScript = spoken;
    }
    item.introLabelChecked = true;
    if (item.introScript) item.introScriptChecked = true;
  }

  // Drop only uncommitted ordinary host speech. The music item remains in the
  // same position with all request and transition metadata intact.
  invalidateObsoleteHostSpeech(): number {
    const live = session.captureHostSpeech();
    if (!live) return 0;
    let dropped = 0;
    for (const item of this.upcoming) {
      if (item.sent || item.confirmedInLiquidsoap || item.introAired || item.bedded) continue;
      if (!shouldDropObsoleteHostSpeech(item, live)) continue;
      this.clearLink(item);
      dropped += 1;
    }
    if (this._pendingVoice?.hostSpeech
        && !session.isHostSpeechCurrent(this._pendingVoice.hostSpeech)) {
      const before = this._pendingVoice;
      this.dropPendingVoice('the active show host changed before air');
      if (before !== this._pendingVoice) dropped += 1;
    }
    if (dropped) this.persist();
    return dropped;
  }

  armHandoffBoundaryFallback(p: PendingVoice) {
    if (this._handoffBoundaryTimer) clearTimeout(this._handoffBoundaryTimer);
    this._handoffBoundaryTimer = setTimeout(() => {
      this._handoffBoundaryTimer = null;
      if (this._pendingVoice === p) void this.airPendingVoice();
    }, Math.max(0, Number(p.notBefore) + HANDOFF_BOUNDARY_WAIT_MS - Date.now()));
  }

  // Bound generation as well as rendered delivery. At the durable handoff deadline, recheck
  // pendingHandoff and duck the pair over the current track.
  armHandoffGenerationFallback() {
    if (this._handoffGenerationTimer) clearTimeout(this._handoffGenerationTimer);
    this._handoffGenerationTimer = null;
    const pending = session.pendingHandoff();
    if (!pending) return;
    const boundaryAt = 'incomingPersonaId' in pending ? session.handoffBoundaryAt() : null;
    const startedAt = boundaryAt ?? pending.at;
    if (!Number.isFinite(startedAt)) return;
    const deadlineAt = Number(startedAt) + HANDOFF_BOUNDARY_WAIT_MS;
    this._handoffGenerationTimer = setTimeout(() => {
      this._handoffGenerationTimer = null;
      void this.runHandoffGenerationFallback();
    }, Math.max(0, deadlineAt - Date.now()));
    this._handoffGenerationTimer.unref();
  }

  async runHandoffGenerationFallback({
    getContext = getFullContext,
    runHandoff = (ctx: session.SessionContext) => djAgent.runPersonaHandoff(this, ctx),
  }: {
    getContext?: typeof getFullContext;
    runHandoff?: (ctx: session.SessionContext) => Promise<void>;
  } = {}) {
    const pending = session.pendingHandoff();
    if (!pending) return;
    const item = this.current;
    try {
      // The deadline changes placement, not playback confirmation or intro
      // ordering. A timer must never relax an unconfirmed final-track anchor;
      // only a new music-start event may apply the six-minute recovery policy.
      await (item ? this._introPublications.get(item) : undefined);
      const stillReady = () => session.pendingHandoff() === pending
        && this.current === item
        && (!session.boundaryHandoffAwaitsTrack()
          || session.boundaryHandoffReadyForTrack(item?.track ?? null));
      if (!stillReady()) return;
      // A final-track handoff retains the target boundary's context while the
      // outgoing show is live. An ordinary post-roll handoff needs live facts
      // for the show it is now introducing.
      const contextAt = 'incomingPersonaId' in pending ? session.boundaryHandoffContextAt() : null;
      const ctx = contextAt ? await getContext(contextAt) : await getContext();
      if (!stillReady()) return;
      await withTalkAir('immediate', () => runHandoff(ctx));
    } catch (err) {
      this.log('error', `Boundary handoff fallback failed: ${(err as Error).message}`);
    }
    // Do not re-arm from here. The deadline is already in the past, so a
    // persistent LLM/TTS failure would otherwise schedule a zero-delay retry
    // loop. A later track transition or session roll remains a normal retry
    // opportunity, while this timer is one bounded delivery attempt.
  }

  recoverPendingHandoff(raw: unknown) {
    const p = recoveredPendingHandoff(raw);
    const pending = session.pendingHandoff();
    const matchesSession = !!pending && 'incomingPersonaId' in pending
      && session.handoffBoundaryAt() === p?.notBefore;
    if (!p || !matchesSession) {
      if (raw != null) this.persist();
      return;
    }
    if (pendingVoiceStale(p.t, Date.now())) {
      session.markHandoffAired();
      this.log('scheduler', 'Dropped recovered handoff — its rendered audio is stale');
      this.persist();
      return;
    }
    if (!p.clips.every(clip => existsSync(clip.wavPath))) {
      this.log('scheduler', 'Could not recover rendered handoff audio — leaving it eligible for regeneration');
      this.persist();
      return;
    }
    this._pendingVoice = p;
    // Recovery exposes a queued boundary record for regeneration. Claiming its
    // durable clips closes that path before the overdue timer can fire.
    session.markHandoffQueued();
    this.armHandoffBoundaryFallback(p);
    this.log('scheduler', 'Recovered rendered handoff and its post-boundary deadline');
  }

  // Snapshot upcoming/current/history to disk. The queue is otherwise purely
  // in-memory, so a controller restart (every `--build controller` rebuild)
  // would drop tracks already handed to Liquidsoap's dj_queue — they'd still
  // play but reappear as untracked `auto` plays. Debounced so a burst of
  // mutations writes once.
  private readonly writeQueue = createSerialFileWriter(config.queue.file);
  private _flowAdmission = false;

  persist() {
    if (this._persistTimer) return;
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null;

      this.persistNow().catch(err => console.error('[queue] persist failed:', (err as Error).message));
    }, 500);
  }

  persistNow() {
    if (this._persistTimer) { clearTimeout(this._persistTimer); this._persistTimer = null; }
    this._queueWrites++;
    return this.writeQueue(this.serializeQueue()).finally(() => { this._queueWrites--; });
  }

  // Async saves in flight, which an exit would lose.
  private _queueWrites = 0;
  private _recentPlaysWrites = 0;

  private serializeQueue(): string {
    return JSON.stringify({
      upcoming: this.upcoming,
      current: this.current,
      history: this.history,
      pendingHandoff: pendingHandoffSnapshot(this._pendingVoice),
      // Persist the absolute rotate count so controller restarts do not reset the jingle interval.
      // #1619.
      tracksSinceJingle: this._tracksSinceJingle,
      tracksSinceOverlay: this._tracksSinceOverlay,
      lastRotateJingle: this._lastRotateJingle,
      savedAt: new Date().toISOString(),
    }, null, 2);
  }

  /** Write the saves still waiting on their debounce, at exit
   *  (state-flush.ts). Nothing pending writes nothing: a stop before recover()
   *  has run must not replace queue.json with an empty queue. */
  flushOnExit(): void {
    if (this._persistTimer || this._queueWrites > 0) {
      if (this._persistTimer) { clearTimeout(this._persistTimer); this._persistTimer = null; }
      writeFileAtomicSync(config.queue.file, this.serializeQueue());
    }
    if (this._recentPlaysTimer || this._recentPlaysWrites > 0) {
      if (this._recentPlaysTimer) { clearTimeout(this._recentPlaysTimer); this._recentPlaysTimer = null; }
      writeFileAtomicSync(config.queue.recentPlaysFile, JSON.stringify(this._recentPlays, null, 2));
    }
  }

  // Write the rolling recent-plays sidecar. Separate from `persist()` because
  // it has different shape and a different cap, and we want the heavy-traffic
  // queue.json writes not to block on this one (and vice versa).
  persistRecentPlays() {
    if (this._recentPlaysTimer) return;
    this._recentPlaysTimer = setTimeout(async () => {
      this._recentPlaysTimer = null;
      this._recentPlaysWrites++;
      try {
        await writeFileAtomic(config.queue.recentPlaysFile,
          JSON.stringify(this._recentPlays, null, 2));
      } catch (err) {
        console.error('[queue] recent-plays persist failed:', (err as Error).message);
      } finally {
        this._recentPlaysWrites--;
      }
    }, 500);
  }

  // Recover sent requests and prime lastSeenKey from current to avoid replaying the same
  // track-start event. A changed track is reconciled normally.
  recover() {
    if (existsSync(config.queue.file)) try {
      const stored = JSON.parse(readFileSync(config.queue.file, 'utf8'));
      // Drop anything queued long enough ago that Liquidsoap has certainly
      // played past it — guards against a stale snapshot from a long downtime
      // resurrecting tracks as permanent "Up next" zombies.
      const cutoff = Date.now() - 2 * 60 * 60 * 1000;
      this.upcoming = (Array.isArray(stored.upcoming) ? stored.upcoming : [])
        .filter((i: QueueItem) => i?.track?.title && (i.flow ? existsSync(i.flow.path) : new Date(i.queuedAt || 0).getTime() > cutoff));
      this.current = stored.current || null;
      expectFlowPlayback(!!this.current?.flow || this.upcoming.some(item => item.flow));
      this.history = Array.isArray(stored.history) ? stored.history : [];
      // Older snapshots named the outgoing cue blendStartSec. It was already
      // the stamped cue, so migrate the name without adding another overlap.
      for (const item of [...this.upcoming, this.current, ...this.history]) {
        // A live mic's hold dies with the controller that armed it
        // (recoverMicHolds undoes it in the mixer), so no row waits behind one.
        if (item && 'micHoldAhead' in item) delete item.micHoldAhead;
        const blend = item?.stemBlend;
        if (blend && typeof blend === 'object' && 'blendStartSec' in blend) {
          if (blend.outCueSec == null && typeof blend.blendStartSec === 'number') {
            blend.outCueSec = blend.blendStartSec;
          }
          delete blend.blendStartSec;
        }
      }
      for (const item of [this.current, this.history[0]]) {
        const blend = item?.stemBlend;
        if (blend?.leadPath && Number.isFinite(blend.leadOutputAt)) {
          this.stemOutputStarts.set(blend.leadPath, blend.leadOutputAt!);
        }
        if (blend?.entryPath && Number.isFinite(blend.entryOutputAt)) {
          this.stemOutputStarts.set(blend.entryPath, blend.entryOutputAt!);
        }
      }
      // Restore the rotate's count (#1619). Repaired, not trusted: this file is
      // on the operator's disk, and a junk value here decides how long the
      // station goes without a stinger. A snapshot written before this field
      // existed reads as 0, which is the pre-#1619 behaviour.
      const since = Number(stored.tracksSinceJingle);
      this._tracksSinceJingle = Number.isFinite(since) && since >= 0 ? Math.floor(since) : 0;
      const overlaySince = Number(stored.tracksSinceOverlay);
      this._tracksSinceOverlay = Number.isFinite(overlaySince) && overlaySince >= 0 ? Math.floor(overlaySince) : 0;
      this._lastRotateJingle = typeof stored.lastRotateJingle === 'string' ? stored.lastRotateJingle : null;
      if (this.current?.track) {
        const t = this.current.track;
        this.lastSeenKey = `${t.id || ''}|${t.title}|${t.artist || ''}`;
      }
      this.log('scheduler',
        `Queue recovered: ${this.upcoming.length} upcoming, ${this.history.length} played`);
      this.recoverPendingHandoff(stored.pendingHandoff);

      this.invalidateObsoleteHostSpeech();

      // Re-drain any items snapshotted as sent:false mid-TTS during a crash.
      if (this.upcoming.some(i => !i.sent)) {
        void this.drainToLiquidsoap();
      }

      // Reconcile sent:true items against the live dj_queue after a short
      // delay so Liquidsoap has time to accept telnet connections on boot.
      if (this.upcoming.some(i => i.sent)) {
        setTimeout(() => { void this.reconcileWithDjQueue(); }, 3000);
      }
    } catch (err) {
      console.error('[queue] recover failed:', (err as Error).message);
    }
    // Session recovery runs immediately before queue recovery, but queue.json
    // itself may not exist on a fresh station. Restore an unrendered durable
    // handoff's deadline in either case rather than relying on another picker
    // or track transition.
    this.armHandoffGenerationFallback();
    this.recoverPauseTalk();
    void sweepFlowAudio([...this.upcoming, ...(this.current ? [this.current] : [])]
      .flatMap(item => item.flow ? [item.flow.path] : [])).catch(() => {});
    void this.recoverMicHolds();
    if (existsSync(config.queue.recentPlaysFile)) {
      try {
        const arr = JSON.parse(readFileSync(config.queue.recentPlaysFile, 'utf8'));
        if (Array.isArray(arr)) {
          // Drop anything older than 96h on boot — keeps the file from
          // ballooning if the cap was raised between restarts, while holding
          // enough history to supply a maxed count-based no-repeat window
          // (clampNoRepeatWindow: up to 1000 distinct ≈ 2-3 days of air).
          const cutoff = Date.now() - 96 * 3_600_000;
          this._recentPlays = arr
            .filter((p: RecentPlay) => p && p.endedAt && new Date(p.endedAt).getTime() > cutoff)
            .slice(0, config.queue.recentPlaysMax);
        }
      } catch (err) {
        console.error('[queue] recent-plays recover failed:', (err as Error).message);
      }
    }
    // Restore recency from durable track.play events; the queue snapshot may cover less than the
    // repeat window.
    this.backfillRecentPlaysFromEvents();
    this.log('scheduler',
      `Recent-plays loaded: ${this._recentPlays.length} entries (last 24h)`);
  }

  // The pause commitment is intentionally separate from queue.json: persist()
  // is debounced, while the matching voice has to be durable BEFORE next.txt
  // can hand a real silence to the mixer.
  recoverPauseTalk() {
    const raw = readPauseTalkCommit() as Partial<PendingVoice> | null;
    if (raw?.pauseTalk === true
      && /^[a-f0-9]{16}$/.test(String(raw.pauseId || ''))
      && Number.isFinite(raw.pauseAcknowledgedAt)) {
      void discardPauseTalkCommit();
      this.log('scheduler', `Cleaned acknowledged pause-and-talk delivery for ${raw.kind || 'segment'}`);
      return;
    }
    if (!raw || raw.pauseTalk !== true || typeof raw.kind !== 'string'
      || !/^[a-f0-9]{16}$/.test(String(raw.pauseId || ''))
      || typeof raw.pauseTrackKey !== 'string'
      || !Number.isFinite(raw.pauseDelaySec)
      || !Array.isArray(raw.clips) || !raw.clips.length
      // One clip, or an exchange's lines (#2435): never several clips that do
      // not say which attribution they air under.
      || (raw.exchange !== true && raw.clips.length !== 1)
      || !raw.clips.every(c => c && typeof c.text === 'string' && typeof c.wavPath === 'string')
      || pauseTalkArmExpired(raw.pauseArmedAt, Date.now())) {
      if (raw) void discardPauseTalkCommit();
      return;
    }
    this._pendingVoice = {
      kind: raw.kind,
      clips: raw.clips as PendingVoice['clips'],
      daypart: typeof raw.daypart === 'string' ? raw.daypart : null,
      exchange: raw.exchange === true,
      t: Number.isFinite(raw.t) ? Number(raw.t) : Date.now(),
      pauseTalk: true,
      pauseId: raw.pauseId,
      pauseArmedAt: raw.pauseArmedAt,
      pauseIncomingCrossMs: Number.isFinite(raw.pauseIncomingCrossMs)
        ? Math.max(0, Number(raw.pauseIncomingCrossMs)) : 0,
      pauseSilenceMs: Number.isFinite(raw.pauseSilenceMs)
        ? Math.max(0, Number(raw.pauseSilenceMs)) : 0,
      pauseTrackKey: typeof raw.pauseTrackKey === 'string' ? raw.pauseTrackKey : undefined,
      pauseDelaySec: Number.isFinite(raw.pauseDelaySec)
        ? Math.max(0, Number(raw.pauseDelaySec)) : 0,
      sfx: typeof raw.sfx === 'string' ? raw.sfx : null,
      ...(Number.isInteger(raw.pauseSpokenLines) && (raw.pauseSpokenLines as number) > 0
        ? { pauseSpokenLines: raw.pauseSpokenLines } : {}),
      pauseRecovered: true,
    };
    this.log('scheduler', `Recovered committed pause-and-talk break for ${raw.kind}`);
  }

  // Read the last 24h of track.play events from state/logs/events-*.jsonl
  // and merge any missing entries into _recentPlays. Events lack a track id
  // (only title + artist + t), so backfilled entries rely on the title|artist
  // key path in tools.ts collect() to block repeats. Cheap: ~24h of plays =
  // ~500 events, two file reads max.
  backfillRecentPlaysFromEvents() {
    try {
      const cutoff = Date.now() - 24 * 3_600_000;
      // Dedup against plays recordPlay already logged — matched on title|artist
      // with the existing end-stamp inside a track-length window of the event's
      // start (playAlreadyRecorded), NOT an exact-timestamp key. The old exact
      // key never matched (end-stamp ≠ start `t`), so every play was duplicated.
      const filled: typeof this._recentPlays = [];
      const today = new Date().toISOString().slice(0, 10);
      const yest = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      const stateDir = config.queue.file.replace(/\/queue\.json$/, '');
      for (const day of [today, yest]) {
        const path = `${stateDir}/logs/events-${day}.jsonl`;
        if (!existsSync(path)) continue;
        const text = readFileSync(path, 'utf8');
        for (const line of text.split('\n')) {
          if (!line) continue;
          try {
            const e = JSON.parse(line);
            if (e.type !== 'track.play' || !e.t || !e.title) continue;
            if (new Date(e.t).getTime() < cutoff) continue;
            // Compare against both the existing sidecar AND plays already filled
            // in this pass, so two events for one play can't both slip through.
            if (playAlreadyRecorded(this._recentPlays, e, BACKFILL_DEDUP_MAX_GAP_MS)) continue;
            if (playAlreadyRecorded(filled, e, BACKFILL_DEDUP_MAX_GAP_MS)) continue;
            filled.push({
              id: null,
              title: e.title || null,
              artist: e.artist || null,
              album: e.album || null,
              endedAt: e.t,
            });
          } catch {}
        }
      }
      if (filled.length === 0) return;
      this._recentPlays = [...this._recentPlays, ...filled]
        .sort((a, b) => b.endedAt.localeCompare(a.endedAt))
        .slice(0, config.queue.recentPlaysMax);
      this.persistRecentPlays();
    } catch (err) {
      console.error('[queue] backfill from events failed:', (err as Error).message);
    }
  }

  log(kind: string, message: string, meta: Record<string, unknown> = {}) {
    const entry = { id: Date.now() + Math.random(), kind, message, meta, t: new Date().toISOString() };
    this.djLog.unshift(entry);
    this.djLog = this.djLog.slice(0, 200);
    console.log(`[${kind}] ${message}`);
  }

  // A DJ Hot Mix booth line: the 'mix' line above, also written to the day's
  // events file as `booth.mix` (with FIELDS, for a planned seam), because the
  // ring is lost on a restart and a seam heard on air is judged after the
  // fact. Only the Hot Mix planner writes these, so a station without a Hot
  // Mix show writes no new event.
  hotMixLog(message: string, fields: Record<string, unknown> = {}) {
    this.log('mix', message);
    logEvent('booth.mix', { message, ...fields });
  }

  // Format aired session speech for recap, or return null. prior reads the archived outgoing
  // session for the mic-pass sign-off.
  getDjRecap({
    limit = settings.get().djBehaviour.recapLimit,
    withinMinutes = settings.get().djBehaviour.recapMinutes,
    maxChars = settings.get().djBehaviour.recapChars,
    prior = false,
  }: { limit?: number; withinMinutes?: number; maxChars?: number; prior?: boolean } = {}) {
    const now = Date.now();
    const picked = promptRecapEntries(prior ? session.priorPromptMemory() : session.promptMemory(),
      { limit, withinMinutes, maxChars }, now);
    if (picked.length === 0) return null;
    return picked.map(e => {
      const ago = formatAgo(now - Date.parse(e.t));
      return `- ${ago} ago [${KIND_LABEL[e.kind] || e.kind}]: "${e.message}"`;
    }).join('\n');
  }

  // Recently played tracks, newest first. Compact shape for prompts.
  getRecentTracks(n = 6) {
    const out: { title: string; artist: string | null; album: string | null; year: number | null }[] = [];
    for (const h of this.history.slice(0, n)) {
      const t = h.track;
      if (!t || !t.title) continue;
      out.push({ title: t.title, artist: t.artist || null, album: t.album || null, year: t.year || null });
    }
    return out;
  }

  // First ~5 words of recent DJ utterances — fed to the prompt as an
  // explicit "don't open with any of these" list. Catches repeated openers
  // that the recap text alone glosses over.
  getRecentOpeners(n = 6, { prior = false } = {}) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of prior ? session.priorPromptMemory() : session.promptMemory()) {
      if (!VOICE_KINDS.has(entry.kind)) continue;
      if (entry.standIn) continue;  // no words aired to open with (prompt-memory.ts)
      const msg = (entry.message || '').replace(/^["'\s]+/, '').replace(/\s+/g, ' ').trim();
      if (!msg) continue;
      const opener = msg.split(/\s+/).slice(0, 5).join(' ');
      if (seen.has(opener.toLowerCase())) continue;
      seen.add(opener.toLowerCase());
      out.push(opener);
      if (out.length >= n) break;
    }
    return out;
  }

  // Up to six distinct openings (frames) of ONE kind ('station-id',
  // 'hourly-check'), from the same session prompt memory as the list above,
  // however much other speech aired in between (broadcast/kind-openers.ts).
  // Newest first.
  getRecentKindOpeners(kind: string, { n }: { n?: number } = {}): string[] {
    return recentKindFrames(session.promptMemory(), kind, { n });
  }

  // Return the most recent link that aired, or null. Dropped compositions never affect
  // announce-mode alternation.
  getLastLinkText(): string | null {
    for (const entry of this.djLog) {
      if (entry.kind === 'link') return entry.message || null;
    }
    return null;
  }

  // Return the latest aired speech timestamp in milliseconds, or zero. kinds narrows the set so
  // standalone-talk cooldowns exclude track links.
  getLastVoiceAt(kinds?: readonly string[]) {
    const match = kinds ? new Set(kinds) : VOICE_KINDS;
    for (const entry of this.djLog) {
      if (match.has(entry.kind)) return new Date(entry.t).getTime();
    }
    return 0;
  }

  // Timestamp (ms) of the most recent STANDALONE talk break, or 0 — every
  // voice kind except the track-tied intro channels ('link'/'dj-speak', which
  // air with nearly every pick and would mute a gap check outright on a chatty
  // station). Skill kinds (weather/news/…) count via VOICE_KINDS, so a gap
  // gated on this can't stack onto a segment the listener just heard.
  getLastTalkBreakAt() {
    for (const entry of this.djLog) {
      if (TRACK_TIED_KINDS.has(entry.kind)) continue;
      if (VOICE_KINDS.has(entry.kind)) return new Date(entry.t).getTime();
    }
    return 0;
  }

  // Add a track to `upcoming` and kick off the Liquidsoap sender.
  //
  // `introScript` is tied to THIS track but is NOT aired at queue time:
  // drainToLiquidsoap renders it to a WAV ahead of time and airIntro() writes
  // that WAV only when the track actually starts, so the voice lands over the
  // right song. `introKind` picks the engine routing (voice slot, gain trim)
  // and the DEFAULT duck channel — 'dj-speak' → say.txt (HEAVY duck, request
  // intros), 'link' → intro.txt (LIGHT duck, between-track links). It does not
  // decide the channel outright: a clip airing on a bed (#1465) takes the
  // light duck whatever its kind, because the channel follows what the clip
  // plays OVER (airIntro's `overBed`).
  //
  // `linkPrev` is the track the intro BACK-ANNOUNCES. Deferring the line to air
  // time (#189) is only valid while this pick is still immediately-next; a
  // listener request slipping in ahead of it would make the baked-in "that was
  // X" name the wrong song, so airIntro uses linkPrev to detect that and drop
  // the back-announce. A listener request's intro is told never to
  // back-announce, but the model can still name the row it queues behind, and
  // a queue move or remove can take that row away before the request airs
  // (#2595). So every request path reads that row with requestIntroAhead()
  // when it builds the intro's prompt, and passes it here: a station pick
  // queued while the model writes lands between the two, and stamping the row
  // ahead at push time would vouch for a track the line never saw (#2607).
  // The same read gives `linkSeen`, the other rows that prompt shows behind
  // the request (the track on air, and each queued AI pick and listener
  // request), because the request agent is shown the track on air and every
  // queued pick's note, not only the row it queues behind (#2610). A request
  // intro that arrives with no linkPrev is stamped here with the same read, as
  // the fallback. shouldDropStaleLink then covers it like a link, row by row.
  //
  // `linkClockAt` is the air moment the script was written against, set only
  // when the generator gave the model a clock to speak (#1314). airIntro drops
  // the line if the real seam lands too far from it — the forecast is made from
  // the on-air track's remaining play and goes badly wrong when the pick misses
  // that seam and auto.m3u fills the slot.
  //
  // `onIntroDropped` fires when the intro is dropped before TTS (a stand-in, a
  // word from another writing system, or a presenter who is not on the air:
  // the reason says which) and the track
  // will play without it. The gate lives here, so this is how a caller that records
  // its own copy of the line learns it was never said.
  async push({ track, requestId = null, requestedBy = null, dedication = null, operator = false, block = null, steer = null, introByOperator = false, intent = null, introScript = null, introLabelChecked = false, introKind = 'dj-speak', introPersona = null, introHostSpeech = null, aiPicked = false, allowDuplicate = false, linkPrev = null, linkSeen = null, linkClockAt = null, selectionShowAt = null, phraseReadyTier = null, onIntroDropped }: {
    track: Track;
    requestId?: string | null;
    requestedBy?: string | null;
    dedication?: QueueItem['dedication'];
    operator?: boolean;
    block?: QueueItem['block'] | null;
    steer?: string | null;
    introByOperator?: boolean;
    intent?: string | null;
    introScript?: string | null;
    introLabelChecked?: boolean;
    introKind?: string;
    introPersona?: Persona | null;
    introHostSpeech?: HostSpeechStamp | null;
    aiPicked?: boolean;
    allowDuplicate?: boolean;
    linkPrev?: Partial<LinkRow> | null;
    linkSeen?: readonly (Partial<LinkRow> | null | undefined)[] | null;
    linkClockAt?: Date | number | null;
    selectionShowAt?: Date | number | null;
    // A Hot Mix pick's phrase-ready tier (music/phrase-ready-policy.ts), on a
    // show with that preference on: telemetry only, stamped when given.
    phraseReadyTier?: 0 | 1 | 2 | null;
    onIntroDropped?: (reason: SpeechDrop) => void;
  }) {
    // The blocklist is absolute — even explicit manual queueing is refused
    // until the entry is unblocked — so it sits above `allowDuplicate`. Every
    // playback path funnels through push() (dj-agent, requests, MCP, studio
    // queue), making this the last line even for sources that bypass the
    // subsonic/library filters.
    const blockHit = blocklist.hitOf(track);
    if (blockHit) {
      // Name what refused it — an id entry reads as before; a rule names
      // itself so the operator can find it on the Blocked tab (a seasonal
      // refusal otherwise looks like a random "not found" to whoever queued).
      const why = blockHit.kind === 'rule'
        ? `blocked by rule "${blockHit.label}"${blockHit.seasonal ? ' (out of season)' : ''}, refused`
        : 'on the never-play blocklist, refused';
      this.log('blocked', `${track?.title} — ${track?.artist} (${why})`);
      return -2;
    }
    // A listener request intro's back-announce target and the rows behind it
    // (see the header above). The caller's own, read when it built the prompt,
    // win; without them this falls back to the queue as it stands now (push()
    // has no await before upcoming.push() below). An operator's row is left
    // alone: a manual line is exempt from the automatic gates.
    if (requestedBy && !operator && introScript && !linkPrev) {
      ({ linkPrev, linkSeen } = this.requestIntroAhead());
    }
    const selectionAt = selectionShowAt instanceof Date ? selectionShowAt.getTime() : selectionShowAt;
    if (!requestedBy && aboveKnownTrackCeiling(track, this.selectionMaxSecFor({ selectionShowAt: selectionAt }))) {
      this.log('length-skip', `${track.title} — ${track.artist} (above automatic maximum track length)`);
      return -1;
    }
    // Applies to AI picks AND listener requests: two requests resolving to the
    // same song over the 25-45s identify/match window each read queuedIds()
    // before either reaches push(), so neither early read sees the other (#619).
    // This is the only synchronous point where both are visible — no await
    // between it and the upcoming.push() below — so it closes the race. -1 lets
    // the caller acknowledge honestly instead of queuing a back-to-back play;
    // `allowDuplicate` opts out an explicit operator action.
    if (!allowDuplicate && track?.id) {
      const dominated = this.upcoming.some(i => i.track?.id === track.id)
        || (this.current?.track?.id === track.id)
        // A listener's request is held to the song, not only its id: another
        // source's copy of a queued song is the same song twice.
        || (!!requestedBy && !operator && this.requestRepeats(0)(track) !== null);
      if (dominated) {
        this.log('dedup-skip', `${track.title} -- ${track.artist} (already queued)`);
        return -1;
      }
    }
    // Last-line defence for every producer: an explicit ownership stamp may
    // have gone stale while its caller awaited generation. Preserve the queue
    // item and all listener/music metadata, but never store old words or
    // relabel them as the current host.
    if (introScript && introHostSpeech && !session.isHostSpeechCurrent(introHostSpeech)) {
      introScript = null;
      introPersona = null;
      introHostSpeech = null;
    }
    // A pick's link and a request intro are model-written too: a stand-in goes,
    // and the track plays without a link. A checked script arrives in its
    // display form and keeps it.
    if (introScript) {
      const speaker = introPersona ?? settings.getEffectivePersona();
      const written = introLabelChecked
        ? introScript
        : stripSpeakerLabel(introScript, speaker?.name ? [speaker.name] : []);
      const { text: spoken, dropped } = this.speakableLine(written, introKind, { persona: speaker, names: introNames(introScript, track, requestedBy, linkPrev), credits: introCredits(track, requestedBy, linkPrev), handover: this.promptHandoverAt(selectionAt) });
      if (!spoken) {
        if (dropped) onIntroDropped?.(dropped);
        introScript = null;
        introPersona = null;
        introHostSpeech = null;
      } else if (!introLabelChecked) {
        introScript = spoken;
      }
    }
    const item = {
      qid: newQid(),
      track, requestId, requestedBy, dedication, operator, intent, introScript, introLabelChecked: true, ...(introScript ? { introScriptChecked: true } : {}), introKind, introPersona, introHostSpeech,
      // Links are editorially scoped to the session that wrote them. Preserve
      // the key alongside the persona: persona alone cannot distinguish two
      // adjacent shows hosted by the same DJ.
      introSessionKey: introScript && introKind === 'link'
        ? introHostSpeech?.showKey ?? session.getSession()?.key ?? null
        : null,
      aiPicked,
      libraryMix: libraryMixOf(track?.id),
      selectionShowAt: Number.isFinite(selectionAt) ? selectionAt : null,
      showKey: showKeyAt(typeof selectionAt === 'number' && Number.isFinite(selectionAt) ? selectionAt : Date.now()),
      ...(phraseReadyTier != null ? { phraseReadyTier } : {}),
      block: block ?? undefined,
      steer: steer ?? undefined,
      introByOperator: (introByOperator && introScript) ? true : undefined,
      // Only stamp a back-announce target when there's actually an intro/link to
      // air against it; a bare track carries no claim about what preceded it.
      linkPrev: (introScript && linkPrev) ? linkRowOf(linkPrev) : null,
      // Only beside a linkPrev: the rows a request intro's prompt saw behind
      // it (#2610). Never read for the names a line may say.
      linkSeen: (introScript && linkPrev && Array.isArray(linkSeen) && linkSeen.length)
        ? linkSeen.filter(row => !!row).map(row => linkRowOf(row!))
        : null,
      // Same gate as linkPrev: a bare track makes no claim about the clock, so
      // only a line that exists can carry the air moment it was written for.
      linkClockAt: (introScript && linkClockAt != null)
        ? (linkClockAt instanceof Date ? linkClockAt.getTime() : linkClockAt)
        : null,
      introWav: null as string | null,
      introAired: false,
      queuedAt: new Date().toISOString(),
      sent: false,
      confirmedInLiquidsoap: false,
    };
    this.upcoming.push(item);
    // An optimisation, so it can never cost the push: the track is queued
    // whatever happens here, and the drain renders the seam itself.
    try {
      const predecessor = this.upcoming[this.upcoming.length - 2];
      if (predecessor && this.upcoming.find(queued => !queued.sent) === predecessor) this.startBackgroundBeats(predecessor, item);
    } catch (err) {
      this.log('warn', `Background Stem Beats preparation did not start: ${(err as Error).message}`);
    }
    // A block's members are deliberately SILENT here and the route logs one
    // summary line instead (#1622 FR 4). The booth log is a 200-entry ring the
    // operator reads back through, and thirty consecutive "queued" lines off a
    // single press would evict most of the history that press was made against
    // — while saying nothing the one block line does not say better.
    if (!block) {
      this.log('queued', `${track.title} — ${track.artist}`, { requestedBy, queueDepth: this.upcoming.length });
    }
    this.warnIfSwallowedByCrossfade(item);
    this.persist();
    this.drainToLiquidsoap();  // fire-and-forget
    // LRCLIB synced-lyrics fallback (music/lyrics-sources.ts): asked now, while
    // the track waits its turn, so a refused lookup has minutes to clear before
    // the on-air hook tries again. Fire-and-forget, gated inside.
    lyricsSources.onTrackQueued(track.id || null);
    return this.upcoming.length;
  }

  async queueFlow(flow: FlowPlayback, options: { automatic?: boolean } & Partial<Pick<QueueItem,
    'intent' | 'introScript' | 'introLabelChecked' | 'introKind' | 'introPersona' | 'introHostSpeech' | 'linkPrev' | 'linkClockAt' | 'steer' | 'introByOperator'>> & {
      selectionShowAt?: Date | number | null;
      listener?: { trackId: string; requestId?: string | null; requestedBy: string; dedication?: QueueItem['dedication'] };
    } = {}) {
    if ((flow.protectBeforeSec ?? 5) !== 5 || (flow.protectAfterSec ?? 5) !== 5) {
      const status = await liquidsoapControl.flowPlaybackStatus();
      if (status.version < 2) throw new FlowAdmissionRefused('Rebuild the broadcast service to use custom Flow protection times.');
    }
    // One prepared occurrence at a time. Members are
    // committed together, before the sender can see any of them.
    if (this.current?.flow || this.upcoming.some(item => item.flow)) throw new FlowAdmissionRefused('A Flow is already queued or playing.');
    if (options.listener && !flow.members.some(track => track.id === options.listener!.trackId)) throw new FlowAdmissionRefused('Requested track is not in the Flow.');
    if (flow.members.some(track => blocklist.hitOf(track))) throw new FlowAdmissionRefused('A Flow track is now blocked.');
    const queued = this.queuedIds();
    if (flow.members.some(track => queued.has(track.id) || this.current?.track.id === track.id)) throw new FlowAdmissionRefused('A Flow track is already queued or playing.');
    const at = options.selectionShowAt instanceof Date ? options.selectionShowAt.getTime() : options.selectionShowAt;
    const show = settings.resolveActiveShow(new Date(Math.max(Date.now(), at ?? 0)));
    if (options.automatic) {
      const rejection = this.automaticFlowRejection(flow, show, this.flowQueueStartMs());
      if (rejection) throw new Error(rejection);
    }
    const items: QueueItem[] = flow.members.map((track, index) => ({
      track: { ...track, crossSec: index < flow.members.length - 1 ? 0 : undefined },
      ...(index === 0 ? {
        intent: options.intent,
        // A protected join cannot carry speech. When the requested member is
        // later, introduce it before the Flow with wording that allows the
        // preceding members to play first.
        introScript: options.introScript && options.listener && options.listener.trackId !== track.id
          ? (() => {
            const requested = flow.members.find(member => member.id === options.listener!.trackId)!;
            const index = flow.members.findIndex(member => member.id === requested.id);
            const dedication = options.listener?.dedication;
            return [
              dedication ? dedicationSpeech(dedication.target, dedication.locale) : '',
              `“${requested.title}”${requested.artist ? ` by ${requested.artist}` : ''} is track ${index + 1} in this Flow, after “${flow.members[0]!.title}”.`,
            ].filter(Boolean).join(' ');
          })() : options.introScript,
        introKind: options.introKind,
        introLabelChecked: options.introLabelChecked, introPersona: options.introPersona,
        introHostSpeech: options.introHostSpeech,
        linkPrev: options.linkPrev,
        linkClockAt: options.linkClockAt == null ? null : new Date(options.linkClockAt).getTime(),
        introSessionKey: options.introScript ? session.getSession()?.key ?? null : null,
        introByOperator: options.introByOperator && options.introScript ? true : undefined,
      } : {}),
      ...(options.listener?.trackId === track.id ? {
        requestId: options.listener.requestId, requestedBy: options.listener.requestedBy, dedication: options.listener.dedication,
      } : { requestedBy: options.listener || options.automatic ? null : 'studio' }),
      operator: !options.automatic && !options.listener,
      aiPicked: !!options.automatic, showKey: showKeyAt(at ?? Date.now()),
      steer: options.steer ?? undefined,
      selectionShowAt: at ?? null,
      queuedAt: new Date().toISOString(), sent: false,
      flow: { ...flow, index },
      ...(options.listener ? { listenerFlow: true } : {}),
    }));
    this._flowAdmission = true;
    expectFlowPlayback(true);
    this.upcoming.push(...items);
    try { await this.persistNow(); }
    catch (error) { this.upcoming = this.upcoming.filter(item => !items.includes(item)); expectFlowPlayback(false); throw error; }
    finally { this._flowAdmission = false; }
    this.log('queued', `Sub/Flow “${flow.label}” — ${items.length} tracks, protected joins`);
    void this.drainToLiquidsoap();
    return this.upcoming.length;
  }

  attachListenerFlow(trackId: string, request: Pick<QueueItem, 'requestId' | 'requestedBy' | 'dedication'>): number | null {
    if (settings.get().picker.flowListenerRequests !== 'flow' || !request.requestId || !request.requestedBy) return null;
    const item = this.upcoming.find(row => row.track.id === trackId);
    if (!item?.flow || !item.aiPicked || item.operator || item.requestedBy || item.requestId) return null;
    if (blocklist.hitOf(item.track) || heldBackFromShow(item.track, settings.resolveActiveShow())) return null;
    const members = this.upcoming.filter(row => row.flow?.occurrenceId === item.flow!.occurrenceId);
    const current = this.current?.flow?.occurrenceId === item.flow.occurrenceId ? this.current : null;
    if (current && (!current.aiPicked || current.requestedBy || current.requestId
      || !current.flow || current.flow.index >= item.flow.index)) return null;
    if ((!current && members.length !== item.flow.members.length)
      || members.some(row => (!current && (row.sent || row.flow?.deliveryStartedAt))
        || row.requestId || row.requestedBy || row.operator || blocklist.hitOf(row.track)
        || heldBackFromShow(row.track, settings.resolveActiveShow()))) return null;
    item.listenerAttachment = { requestId: item.requestId, requestedBy: item.requestedBy, dedication: item.dedication };
    item.requestId = request.requestId;
    item.requestedBy = request.requestedBy;
    item.dedication = request.dedication;
    this.persist();
    return this.upcoming.indexOf(item) + 1;
  }

  flowQueueStartMs(): number | null {
    let seconds = this.current ? this.remainingSecOnAir() : 0;
    if (seconds == null) return null;
    for (const item of this.upcoming) {
      const duration = Number(item.track.duration);
      if (!(duration > 0)) return null;
      seconds += duration + (item.bedDelaySec ?? 0) + (item.pauseDelaySec ?? 0);
    }
    return Date.now() + seconds * 1000;
  }

  automaticFlowRejection(flow: FlowPlayback, show: ReturnType<typeof settings.resolveActiveShow>, startMs: number | null): string | null {
    if (flow.members.some(track => heldBackFromShow(track, show))) return 'A Flow member is tagged explicit for this clean show.';
    const allow = show?.flowAllowAboveMax ?? settings.get().picker.flowAllowAboveMax;
    const max = settings.effectiveMaxTrackSec(show);
    if (!allow && max && flow.members.some(track => track.duration > max)) return 'A Flow member exceeds the maximum track length.';
    if (startMs == null && settings.effectiveFadeAtShowEnd(show)) return 'The Flow start time is unknown at a firm show boundary.';
    if (startMs != null && !flowSelectionFits(flow.members.reduce((sum, track) => sum + track.duration, 0), startMs)) return 'The complete Flow does not fit before the show boundary.';
    return null;
  }

  // A request the MIXER will silently eat (#1594). Log only — nothing is
  // declined and nothing is dropped.
  //
  // `cross(duration=d)` buffers d seconds of the outgoing track before it can
  // hand over, so a track whose whole playable span is under d is consumed by
  // that buffer and never sounds; it leaves dj_queue without airing and without
  // an error. The controller cannot see that happen — proto_subhttp's outcome
  // is a curl verdict at resolution time and reports `ready` for any readable
  // file, so verifyPushResolved marks the handoff healthy and the reconcile
  // sweep later logs an unattributed "dropped N stale queue item(s)". The
  // listener gets a silent no with nothing in the booth log naming their
  // request. That is the whole bug being fixed: the operator learns why.
  //
  // Gated on `requestedBy` — the same discriminator as the cap and the boundary
  // cut exemptions above — because a request is the one path deliberately
  // exempt from every length rule the controller owns (maxTrackSeconds,
  // picker.minTrackLengthSeconds), and therefore the only path where a
  // sub-crossfade track is expected to arrive at all. push() is the chokepoint
  // every producer funnels through, so the listener route's three resolutions,
  // the DJ agent's request path, MCP and the studio queue are all covered by
  // this one call — there is no branch in routes/request.ts.
  //
  // The span is the PLAYABLE one, resolved by music/silence-trim.ts: a trimmed
  // head or tail is exactly what the buffer eats, and subtracting cue points
  // here instead is the drift that module exists to prevent.
  //
  // One honest limit, which the LINE ITSELF carries rather than only this
  // comment — the line is what the operator reads. `crossfadeDuration` is the
  // CONFIGURED figure; radio.liq reads liquidsoap_crossfade.txt once at mixer
  // startup, so between a crossfade change and a /restart-mixer the mixer is
  // still buffering the old value while this warning is measured against the
  // new one. Nothing in the controller can read the live figure, and warning
  // against the setting the operator can actually act on is the useful half.
  //
  // THE WHOLE BODY IS INSIDE A try/catch, and that is the load-bearing line
  // here rather than defensiveness. `playableSpanSec` resolves through
  // `library.get` → `db.getTrack`, which makes this the FIRST sqlite read on
  // the request critical path — everything push() touched before it (the
  // blocklist hit, the dedup scan) is in-memory. `library.get` guards
  // `!loaded` but not a DB error, so an unreadable library.db would throw out
  // of push(), out of the route, and turn a listener request into a 500. A
  // purely informational log line may not decide whether a request is queued.
  // The swallow is silent: the operator is already missing this warning, and
  // an error line about the warning that failed to fire is noise about noise.
  warnIfSwallowedByCrossfade(item: QueueItem) {
    try {
      if (!item.requestedBy) return;
      const crossSec = Number(settings.get()?.crossfadeDuration);
      const spanSec = silenceTrim.playableSpanSec(item.track);
      if (spanSec == null || !swallowedByCrossfade(spanSec, crossSec)) return;
      this.log('crossfade',
        `"${item.track?.title} — ${item.track?.artist}" (requested by ${item.requestedBy}) has only ${Math.round(spanSec)}s of playable audio, under the ${crossSec}s crossfade — Liquidsoap buffers the whole track into the transition, so it will leave the queue without ever being heard. Nothing declined it: requests are exempt from the length rules on purpose. To air clips this short, lower the crossfade and restart the mixer — the mixer reads that setting once at startup, so until it does it is still buffering the old value.`,
        { requestedBy: item.requestedBy, trackId: item.track?.id ?? null, spanSec, crossSec });
    } catch { /* informational only — never let it decide the request's fate */ }
  }

  // Drop now-blocked tracks from the upcoming queue — called when a blocklist
  // entry or rule is added/edited. Only undrained items (`!sent`) are
  // removable; anything already handed to Liquidsoap plays out (we never
  // interrupt), and the currently playing track is likewise left alone.
  // Returns how many dropped.
  purgeBlocked(): number {
    const blockedFlows = new Map<string, FlowPlayback>();
    for (const item of this.upcoming) {
      if (item.flow && blocklist.isBlocked(item.track)) {
        const members = this.upcoming.filter(candidate => candidate.flow?.occurrenceId === item.flow!.occurrenceId);
        // A durable delivery intent may already belong to the mixer. The
        // sender/reconciler decides its fate before its audio can be removed.
        if (!members.some(member => member.sent || member.flow?.deliveryStartedAt)) {
          blockedFlows.set(item.flow.occurrenceId, item.flow);
        }
      }
    }
    const keep = this.upcoming.filter(i => i.flow
      ? !blockedFlows.has(i.flow.occurrenceId)
      : i.sent || !blocklist.isBlocked(i.track));
    const dropped = this.upcoming.length - keep.length;
    if (dropped > 0) {
      const before = this.upcoming;
      this.upcoming = keep;
      this.settleRemovedDrops(before, 'blocked');
      this.log('blocked', `purged ${dropped} upcoming track${dropped === 1 ? '' : 's'} now blocked by the never-play blocklist`);
      this.persist();
      if (blockedFlows.size) {
        void this.persistNow().then(() => Promise.all([...blockedFlows.values()].map(flow => discardFlow(flow))))
          .catch(error => this.log('error', `Could not release blocked Flow audio: ${String(error)}`));
        expectFlowPlayback(!!this.current?.flow || this.upcoming.some(item => item.flow));
      }
    }
    return dropped;
  }

  // Fill QueueItem.libraryMix (#2584) on the rows that lack it, once the
  // library is open: rows recovered from a queue.json written before the stamp
  // existed, and a play the watcher stamped before library.load() finished
  // (getPlaybackMeta answers null until then). Boot calls it once; a row whose
  // track the library doesn't hold simply stays unstamped.
  backfillLibraryMix(): number {
    let filled = 0;
    for (const item of [this.current, ...this.upcoming]) {
      if (!item || item.libraryMix) continue;
      const stamp = libraryMixOf(item.track?.id);
      if (stamp) { item.libraryMix = stamp; filled++; }
    }
    return filled;
  }

  // Resolve {bpm, key} for a queued track: from the track object if it carries
  // analysis, else a library lookup (queued items hold only id/title/artist).
  mixAnalysisFor(track: Track | null, side: 'head' | 'tail' = 'tail'): mix.Analysis {
    if (!track) return { bpm: null, key: null };
    const rec = track.id ? library.get(track.id) : null;
    // Measured ending (outro analysis) — track object first, else the library
    // record. Feeds the ending-aware exit canvas + the chop-over-fade veto.
    const outro = track.outro ?? rec?.outro ?? null;
    const ending = outro?.ending === 'fade' || outro?.ending === 'cold' ? outro.ending : null;
    const base = (track.bpm != null || track.musicalKey != null)
      ? { bpm: track.bpm ?? null, key: track.musicalKey ?? null }
      : { bpm: rec?.bpm ?? null, key: rec?.musicalKey ?? null };
    // Boundary keys (feature: key ranges) — what mixCompat actually compares
    // across a seam: this track's opening key when it's the incoming side, its
    // ending key when it's the outgoing one. Fall back to the dominant key.
    const keyRanges = track.keyRanges ?? rec?.keyRanges ?? null;
    const durSec = Number(track.duration) || rec?.durationSec || 0;
    const durMs = durSec > 0 ? durSec * 1000 : null;
    return {
      ...base,
      bpm: library.playbackBpm(track, side),
      keyStart: mix.openingKeyFrom(keyRanges, base.key),
      keyEnd: mix.endingKeyFrom(keyRanges, durMs, base.key),
      ending,
      // Sung ending (tail vocal ranges vs the wind-down) — feeds the
      // vocal-tail exit shaping + the chop-over-voice veto.
      vocalTail: mix.vocalTailFor(outro?.vocalRanges, outro?.startMs),
    };
  }

  // Stash a clamped gain offset toward the operator's loudness target on the
  // track as `gainDb`. Null loudness from every allowed source leaves it
  // undefined, so getAnnotatedUri emits no liq_amplify and the track plays at
  // unity.
  //
  // The resolution lives in music/loudness.ts because the stem-blend render
  // needs the SAME answer (#1240) — a clip carries no liq_amplify, so the render
  // bakes this figure in, and a second implementation there is how rendered
  // seams ended up at a different level than the tracks around them.
  async applyLoudnessGain(track: Track | null) {
    if (!track) return;
    const gain = await loudness.resolveGainDb(track, msg => this.log('warn', msg));
    if (gain != null) track.gainDb = gain;
  }

  // How many transitions must pass between DJ-mode transition-FX, keyed off the
  // chattiness ladder. Infinity for silent/quiet personas → no transition FX.
  sfxTransitionGap(): number {
    const f = settings.effectiveFrequency();
    if (f === 'aggressive') return 4;
    if (f === 'chatty') return 6;
    if (f === 'moderate') return 8;
    return Infinity;
  }

  // The model's recent transition choices, oldest first — surfaced into the
  // pick event turn so the model can SEE its own habit and break it (it has
  // no other way to know what it recently chose; session-history imitation is
  // how both the all-normal and all-blend monocultures formed).
  //
  // The ledger fills at DRAIN, but under pair-drain the held head only drains
  // once its successor is picked — so the pick being built right now would
  // never see the ask just before it. Model picks the drain has not reached
  // yet are appended in queue order; requests, studio pushes and blocks carry
  // no ask and are skipped. Read-only: the ledger, and so the anti-streak
  // strip, keeps its drain-time timing.
  recentTransitionChoices(): string[] {
    const pending = this.upcoming
      .filter(i => !i.sent && i.aiPicked && i.track && !this._mixApplied.has(i))
      .map(i => transitionAskOf(i.track))
      .filter((k): k is NonNullable<typeof k> => k != null);
    return [...this._recentEffects, ...pending].slice(-TRANSITION_LEDGER_SIZE);
  }

  // Record one armed gesture that a strip is about to take back, onto the track
  // it rode — the seam record written to the play row when the track airs. Call
  // it BEFORE the delete, while the flag (and washoutAuto) still say what it
  // was. Idempotent per effect+reason, since a drain retry re-runs the strips.
  noteDrop(track: Track, effect: TransitionEffect, reason: MixDropReason) {
    if (track[effect] !== true) return;
    const drops = (track.mixDrops ??= []);
    if (drops.some(d => d.effect === effect && d.reason === reason)) return;
    drops.push(effect === 'washout' && track.washoutAuto ? { effect, reason, auto: true } : { effect, reason });
  }

  // Drop any transition-effect flags from a track (with a logged reason) so
  // getAnnotatedUri never stamps an effect the gate rejected.
  stripEffect(track: Track, reason: string, code: MixDropReason) {
    for (const k of TRANSITION_EFFECTS) this.noteDrop(track, k, code);
    const kind = track.sweep ? 'sweep' : track.blend ? 'blend' : track.dissolve ? 'dissolve' : track.chop ? 'chop' : track.loop ? 'loop' : 'washout';
    delete track.sweep;
    delete track.washout;
    delete track.blend;
    delete track.dissolve;
    delete track.chop;
    delete track.loop;
    this.log('mix', `${kind} dropped (${reason})`);
  }

  // Push an instrumental bed into dj_queue ahead of `item` — when its link
  // would outlast the song's own intro, or when the song is a listener request
  // and its opening is not the DJ's to talk over — so the DJ talks over the bed
  // rather than over the song. Sets item.bedded, which is how the bed's start
  // event (onBedStarted) finds the item whose link it should air — and only
  // that. The light-duck channel is onBedStarted's `overBed` to give, because
  // the flag says a bed was HANDED OVER while the marker says one is on air.
  //
  // Ordering is what makes this a controller-side feature rather than a mixer
  // one: the link's WAV was rendered a few lines up, so its real length is
  // readable here, before the track URI is written.
  //
  // Silent no-op on every path that isn't a bedded link or a bedded request —
  // beds off, request bedding off, no script, a link that fits the intro, a
  // song that arrives through a rendered blend, or no bed long enough.
  async maybePushBed(item: QueueItem) {
    const cfg = settings.get()?.beds;
    if (!cfg?.enabled) return;
    // Already bedded: a crash between the bed push and the track write leaves
    // this item unsent, and the recovery re-drain would otherwise queue a
    // SECOND bed ahead of it (~bedSec of voiceless filler between them).
    if (item.bedded) return;
    // The clip of a rendered blend is already with the mixer and plays this
    // song's opening, so the song follows it directly: a bed here would cut the
    // song in two (#2799). Whatever would have bedded (a link, a request intro,
    // placed drops) airs over the blend. Read now, not at the pick: a blend
    // dropped since leaves the song its bed.
    if (item.stemSeam) return;
    // Two reasons to bed, and they are gated separately (bed-policy.BedReason).
    // A LINK beds when the DJ would outlast the incoming intro. A listener
    // REQUEST beds because somebody asked for this track, so its opening bars
    // are theirs — front-pad the intro instead of talking over them (#1465).
    // `requestedBy` is the discriminator rather than introKind, because every
    // request path pushes 'dj-speak' and so does the studio's own bare push
    // (which carries no script and falls out one line down).
    //
    // A row the operator placed voice drops on (voice-drop.ts) beds for them
    // instead: placing one cleared its link. By the request rule when a
    // listener asked and request bedding is on, else by the link rule (do they
    // outlast the song's opening?). Their lengths were measured on import.
    const drops = item.drops?.length ? [...item.drops] : null;
    const reason: bedPolicy.BedReason = item.requestedBy && (!drops || cfg.requestIntros) ? 'request' : 'link';
    if (item.introAired) return;
    if (!drops) {
      if (reason === 'request') {
        if (!cfg.requestIntros) return;
      } else if (item.introKind !== 'link') {
        // An unrequested 'dj-speak' intro — nothing routes here today, and it
        // has no listener whose opening bars are being protected.
        return;
      }
      if (!item.introWav || !item.introScript) return;
    }
    // A change that may come under an open talk-over takes no bed for its link:
    // the link yields to the DJ there, and the bed would air with no voice.
    if (!drops && !item.introByOperator && this.micOverMayMeet(item)) return;
    const speechIdentity = drops ? null : introSpeechIdentity(item);

    // Whatever plays right before this item is what the bed crosses in under —
    // the item just ahead in the (FIFO) queue, else the track on air now.
    const idx = this.upcoming.indexOf(item);
    const predecessor = (idx > 0 ? this.upcoming[idx - 1]?.track : null) ?? this.current?.track ?? null;

    // airIntro will drop a link whose rendered script names a predecessor that
    // no longer holds (shouldDropStaleLink) — and by then the bed is committed
    // and airs naked. The predecessor is final once this item drains (later
    // pushes append behind it), so evaluate the same drop here first.
    if (!drops && shouldDropStaleLink(item, predecessor)) return;

    try {
      const voiceMs = drops ? dropsVoiceMs(drops) : speechDurationMs(item.introWav!, item.introScript!);
      // The ramp budget is a property of the INCOMING track: how long may the
      // DJ talk before trampling its vocal? Resolved through vocal-runway,
      // which owns both halves of the answer — the three-state read of
      // vocalRanges (track object first, else the library row: queued items
      // hold only id/title/artist) and the shift onto the TRIMMED timeline,
      // since the drain may be about to cut a leading blank off this very
      // track. Leaving that shift out here made the bed and the link's own
      // budget disagree about one track, with the prompt told the runway is 2s
      // while the bed decision still thought it was 8s and declined a bed the
      // link needed. Both readers go through the one module now (#1622), and
      // null (unknown) / Infinity (instrumental) come back untouched.
      const budgetMs = vocalRunwayMs(item.track);
      // `reason` outranks the budget entirely for a request (bed-policy), so
      // the trim correction above only ever decides a LINK's bed.
      if (!bedPolicy.bedWanted(voiceMs, budgetMs, cfg, reason)) return;

      // The bed's marker (and its cue_out clock) starts at cross-FEED time, a
      // full predecessor-exit-canvas before the bed is dominant — so that
      // entry cross is dead time the bed must be sized to carry, and the link
      // is held for it in onBedStarted. The predecessor's own crossSec stamp
      // (applyMixTransition's ending-aware canvas) is exactly that length;
      // fall back to the operator's crossfade setting like getAnnotatedUri.
      const entryCrossSec = bedPolicy.entryCrossSecFor(predecessor?.crossSec ?? settings.get()?.crossfadeDuration);

      // airIntro also drops a link whose clock stamp has drifted past
      // tolerance, and a seam that has already moved (the operator faded the
      // track on air, a skip, a queue move) makes that drop knowable now.
      // Judged against the running order's forecast of when the link would
      // air, never the live clock: the seam is still a track or more away.
      // A drifted link goes here and now, not just its bed: left on the item,
      // airIntro would judge it again at the item's own start, an entry cross
      // earlier, and a seam just inside that window would air the line
      // unbedded over the song (queue/pure.ts bedLinkClockDriftSec, #2525).
      if (!drops) {
        const airsInSec = idx >= 0 ? this.upcomingTiming()[idx]?.airsInSec ?? null : null;
        const driftSec = bedLinkClockDriftSec(item.linkClockAt, { nowMs: Date.now(), airsInSec, entryCrossSec });
        if (driftSec != null) {
          const stampIso = new Date(item.linkClockAt!).toISOString();
          const wav = this.clearLink(item);
          if (wav) void unlink(wav).catch(() => {});
          this.log('link-skip', `Dropped link before "${item.track?.title}", and its bed — written to air at ${stampIso}, `
            + `but this seam is forecast ${Math.abs(driftSec)}s ${driftSec > 0 ? 'later' : 'earlier'}, so any clock it states is wrong`);
          this.persist();
          return;
        }
      }

      const { bedSec, crossSec } = bedPolicy.bedLengthFor(voiceMs, cfg, entryCrossSec);
      const show = session.onAirShow();
      const allowed = allowedForShow(await this._bedCatalog(), show?.allowedBeds, b => b.name);
      const pick = bedPolicy.pickBed(allowed, bedSec, this._lastBed, Math.random());
      if (!pick) {
        this.log('beds', show?.allowedBeds?.length
          ? `show "${show.name}" allows no bed long enough for a ${bedSec}s ${drops ? 'voice drop' : 'link'} — talking over "${item.track?.title}" instead`
          : `no bed long enough for a ${bedSec}s ${drops ? 'voice drop' : 'link'} — talking over "${item.track?.title}" instead`);
        return;
      }
      const path = await this._bedGetPath(pick.name);
      if (!path) return;
      // Catalog and path lookup both await operator-owned disk state. Re-check
      // the exact speech that justified this bed immediately before accepting a
      // music-timeline commitment. A same-show A -> B -> A toggle is stale by
      // revision even when the visible author id returned to A.
      if (drops
        ? !sameDrops(item.drops, drops)
        : (!introSpeechUnchanged(item, speechIdentity!)
          || (speechIdentity!.hostSpeech && !session.isHostSpeechCurrent(speechIdentity!.hostSpeech)))) return;

      const previousBed = this._lastBed;
      item.bedded = true;
      item.bedEntrySec = entryCrossSec;
      // What the bed costs this item's air time. bedSec was built as
      // entryCross + head + voice + tail + cross, and both crosses are OVERLAP
      // — the entry one with the predecessor, the exit one with this track —
      // so what is left between them is the only part that pushes this item
      // back. Recorded because the bed never enters `upcoming`, and a forecast
      // that walks the queue therefore cannot see it (#1574).
      item.bedDelaySec = Math.max(0, Math.round((bedSec - entryCrossSec - crossSec) * 100) / 100);
      item.bedVoiceMs = voiceMs;
      this._lastBed = pick.name;
      try {
        // Marked committed before the await: once this handoff enters the
        // serialized next.txt writer, a host edit must not strip the matching
        // speech and leave an instrumental bed airing naked.
        const written = await this._writeHandoff(config.liquidsoap.queueFile, beds.bedUri(path, { bedSec, crossSec, entrySec: entryCrossSec }), { beforeWrite: () => !this.drainIneligible(item, true) });
        if (written === false) {
          delete item.bedded;
          delete item.bedEntrySec;
          delete item.bedDelaySec;
          delete item.bedVoiceMs;
          if (this._lastBed === pick.name) this._lastBed = previousBed;
          return;
        }
      } catch (err) {
        delete item.bedded;
        delete item.bedEntrySec;
        delete item.bedDelaySec;
        delete item.bedVoiceMs;
        if (this._lastBed === pick.name) this._lastBed = previousBed;
        this.invalidateObsoleteHostSpeech();
        throw err;
      }

      // The entry-side transition effects applyMixTransition armed on this
      // track (sweep/dissolve/chop/blend, validated for the predecessor→item
      // pair) would now be applied to the OUTGOING bed at the bed→item cross —
      // radio.liq reads them off the incoming track's metadata. Same for the
      // armed transition stinger, which onTrackStarted fires at this item's
      // start, i.e. mid-ramp under the DJ's closing words. The bed replaced
      // the seam they were validated for, so they all come off. Exit-side
      // stamps (washout/loop/crossSec) govern this track's OWN ending and stay.
      if (item.track && (item.track.sweep || item.track.blend || item.track.dissolve || item.track.chop)) {
        const kind = item.track.sweep ? 'sweep' : item.track.blend ? 'blend' : item.track.dissolve ? 'dissolve' : 'chop';
        for (const k of ENTRY_EFFECTS) this.noteDrop(item.track, k, 'bed');
        delete item.track.sweep;
        delete item.track.blend;
        delete item.track.dissolve;
        delete item.track.chop;
        delete item.track.chopPeriod;
        this.log('mix', `${kind} dropped (a bed replaced the transition it was validated for)`);
      }
      if (item.transitionSfx) delete item.transitionSfx;

      const why = reason === 'request' ? `requested by ${item.requestedBy}`
        : budgetMs == null ? `no vocal onset, over ${cfg.thresholdSec}s`
          : budgetMs === Infinity ? 'instrumental'
            : `vocals at ${Math.round(budgetMs / 1000)}s`;
      // The tail is reported because it is the part an operator HEARS as a
      // decision (a beat of bare bed) rather than as a fade, and it is the term
      // that makes bedSec outgrow a short bed file — so when the line above
      // says "no bed long enough", this line on the previous bed shows why.
      const tailSec = Number.isFinite(cfg.tailSec) ? cfg.tailSec : bedPolicy.BED_TAIL_SEC;
      this.log('beds', `bed "${pick.name}" ${bedSec}s (${entryCrossSec}s entry cross) → ${tailSec}s tail → ${crossSec}s ramp into "${item.track?.title}" (${Math.round(voiceMs / 1000)}s link, ${why})`);
    } catch (err) {
      // A bed is a garnish — never let it cost the station a track.
      this.log('error', `Bed push failed: ${(err as Error).message}`);
    }
  }

  // The track a row follows at its seam: the row queued ahead of it, else the
  // track on air. One read, for the drain and the operator's ask.
  private seamPrevOf(item: QueueItem): Track | null {
    const idx = this.upcoming.indexOf(item);
    return (idx > 0 ? this.upcoming[idx - 1]?.track : null) || this.current?.track || null;
  }

  // Has the drain reached this row? Its ask is then the ledger's, and an
  // operator ask on it is `handed-over`. djGestures outlives a restart, which
  // empties _mixApplied.
  private askHandedOver(item: QueueItem): boolean {
    return item.sent === true || this._mixApplied.has(item) || item.track?.djGestures != null;
  }

  // A handed-over row a queue edit has back, whose operator entry ask lapsed
  // with the edit: a fresh entry ask may land on it (seam-ask-policy.ts
  // entryReopened, #2518).
  private askEntryReopened(item: QueueItem): boolean {
    return seamAsk.entryReopened({
      sent: item.sent === true,
      handedOver: this.askHandedOver(item),
      ask: item.track?.operatorAsk,
      prevId: this.seamPrevOf(item)?.id ?? null,
      reopened: item.track?.askReopened === true,
    });
  }

  // Whether an ask on `side` is refused as handed over.
  private askHandedOverFor(item: QueueItem, side: 'entry' | 'exit'): boolean {
    return this.askHandedOver(item) && !(side === 'entry' && this.askEntryReopened(item));
  }

  applyMixTransition(item: QueueItem) {
    const persona: Persona | null = settings.getEffectivePersona();
    if (!item?.track) return;
    this._mixApplied.add(item);
    // The seam record's ASK: what the DJ chose on this pick, before any strip
    // below. Recorded only where the choice was offered — a DJ-mode pick, or
    // one that carries a flag from before DJ mode flipped off — so a plain
    // station does not fill the record with 'normal' it never chose. Once: a
    // drain retry sees the flags this pass already stripped.
    if (item.aiPicked && item.track.transitionAsk === undefined
      && (persona?.djMode || TRANSITION_EFFECTS.some(k => item.track[k]))) {
      const ask = transitionAskOf(item.track);
      if (ask) item.track.transitionAsk = ask;
    }
    // The operator's ask (#2511, seam-ask-policy.ts) takes its side's place on
    // the DJ's flags, after the DJ's ask is recorded and before every strip
    // below, which judge it as they judge the DJ's. Once: a resent row keeps
    // what its first pass stripped. `djFlags` is the DJ's own flags, kept
    // beside the track: every strip ahead of the anti-streak ledger takes them
    // too (`stripDj`), so the ledger counts the model's choice exactly as it
    // would without an ask. Null without one.
    // An entry ask pressed behind another track than the one this row follows
    // now has lapsed, and comes off here (the policy's entryAfter rule).
    const askPrevId = this.seamPrevOf(item)?.id ?? null;
    const lapsedAsk = seamAsk.lapsedEntry(item.track.operatorAsk, askPrevId);
    const djFlags = seamAsk.overlayOperatorAsk(item.track, askPrevId);
    if (lapsedAsk) this.log('mix', `operator ${lapsedAsk} ask lapsed (a queue edit put another track ahead of "${item.track.title}" since the press)`);
    const stripDj = (kind: TransitionEffect) => { if (djFlags) delete djFlags[kind]; };
    // Persona flipped out of DJ mode between the pick and the drain: the
    // effects gate below never runs, so make sure no flag survives to annotate.
    if (!persona?.djMode) {
      TRANSITION_EFFECTS.forEach(stripDj);
      if (item.track.sweep || item.track.washout || item.track.blend || item.track.dissolve || item.track.chop || item.track.loop) this.stripEffect(item.track, 'dj mode off', 'dj-mode-off');
      return;
    }

    // Per-effect operator switches (#1565) — the enforcement copy. Both pick
    // paths already refuse to stamp a switched-off gesture, but a switch can be
    // flipped between the pick and this drain, and this is the chokepoint every
    // stamp passes through on its way to getAnnotatedUri.
    //
    // Targeted, not stripEffect(): that drops all six at once, which is right
    // when the whole kit is off (no DJ mode, no predecessor) and wrong here —
    // sweep shapes ENTRY and washout EXIT, so one pick can legitimately carry
    // both and switching off the sweep must not take the washout with it.
    for (const kind of TRANSITION_EFFECTS) {
      if (settings.effectEnabled(kind)) continue;
      stripDj(kind);
      if (item.track[kind]) {
        this.noteDrop(item.track, kind, 'switched-off');
        delete item.track[kind];
        this.log('mix', `${kind} dropped (switched off in settings)`);
      }
    }

    const idx = this.upcoming.indexOf(item);
    const prevTrack = this.seamPrevOf(item);
    // Stable within this synchronous drain action. Do not re-read queue state
    // after an await merely to decorate an exit-effect diagnostic.
    const successorTrack = idx >= 0 ? this.upcoming[idx + 1]?.track ?? null : null;
    const exitEffectMeta = {
      exitTrackId: item.track.id ?? null,
      exitTrackTitle: item.track.title ?? null,
      successorTrackId: successorTrack?.id ?? null,
      successorTrackTitle: successorTrack?.title ?? null,
    };
    if (!prevTrack) {
      // Nothing on-air to validate against (first track after boot) — an
      // effect on a cold start would garnish silence; drop it.
      TRANSITION_EFFECTS.forEach(stripDj);
      if (item.track.sweep || item.track.washout || item.track.blend || item.track.dissolve || item.track.chop || item.track.loop) this.stripEffect(item.track, 'no predecessor', 'no-predecessor');
      return;
    }

    const cur = this.mixAnalysisFor(prevTrack);
    const next = this.mixAnalysisFor(item.track, 'head');
    const exit = this.mixAnalysisFor(item.track);

    // The pair-sized adaptive blend is NOT computed here — liq_cross_duration
    // governs the crossfade at the STAMPED track's OWN end, and at this point in
    // the FIFO drain the predecessor is already annotated and gone. The
    // pair-drain hold (drain-policy.ts) is what makes it possible at all:
    // applyPairStamps() sizes the blend once the successor is known (#749). This
    // function keeps only the track-intrinsic work — ending-aware exit canvas
    // plus effect gating — still capped by the operator crossfade ceiling.
    const maxSec = settings.get()?.crossfadeDuration ?? null;

    // DJ transition effects (all six) — the agent proposes, the data
    // disposes; a rejected flag is stripped so getAnnotatedUri never stamps it.
    // The exit gestures (washout, loop) get canvas + tempo stamps on the
    // flagged track ITSELF, since its liq_cross_duration governs its own end,
    // exactly where they fire. The entry gestures need no canvas: the
    // transition into them is already sized and their envelopes scale to
    // whatever d they get (chop still takes a gate period, below).
    //
    // Auto-arm a washout when the cap will CUT this pick (duration >
    // effectiveMaxTrackSec → drain stamps liq_cue_out): the ending is a forced
    // mid-song exit, and the echo-out is what makes it sound intentional rather
    // than broken. Deterministic rather than an LLM choice — the controller
    // knows which tracks will be capped. Coexists with a sweep on the same pick
    // (sweep shapes ENTRY, washout EXIT). Requests are exempt from the cap, so
    // they never arm it.
    const capSec = item.requestedBy ? null : settings.effectiveTrackLengthLimits().playbackMaxSec;
    const durSec = knownDurationSec(item.track);
    const cappedExit = !!(capSec && durSec > capSec);
    // A DJ-chosen loop exit already makes a capped cut sound intentional —
    // don't stack the auto-washout on top of it (both shape the same ending,
    // and radio.liq's washout-wins precedence would silently eat the loop).
    // The auto-arm honours the washout switch too (#1565). It is deterministic
    // rather than a DJ choice, but it is the same gesture at the same cost —
    // an operator who switched the washout off did not ask for it back on the
    // capped exits. The cut still happens; it is just a plain crossfade.
    // Re-run wherever a later strip takes away what kept it off (a variety-
    // stripped washout or loop, a loop with no tempo): the cap's echo-out is
    // not a choice those strips ration.
    const armCapWashout = (t: DjGestures = item.track) => {
      if (cappedExit && !t.washout && !t.loop && settings.effectEnabled('washout')) {
        t.washout = true;
        t.washoutAuto = true;
      }
    };
    armCapWashout();
    if (djFlags) armCapWashout(djFlags);

    // Ending-aware exit canvas (feature: outro analysis). The pair-sized
    // feature-1 value above can't be applied (#749), but a track's measured
    // ENDING is a property of the track alone, so its OWN exit canvas can be
    // stamped correctly here: a fade rides out long under whatever follows, a
    // cold end cuts tight. Skipped for a capped exit (the real ending never
    // airs — the auto-washout owns that cut); a washout/loop stamped below
    // overwrites it (those gestures own the exit).
    if (!cappedExit) {
      const outro = item.track.outro ?? (item.track.id ? library.get(item.track.id)?.outro : null) ?? null;
      if (outro) {
        // Measure the wind-down to the end that will actually AIR, not the
        // tagged one. A trailing blank drags outro.startMs earlier (the RMS
        // decay into silence reads as a fade), so an untrimmed durSec counts
        // the silence we are about to cut as part of the ramp and sizes the
        // exit canvas longer than the track has left.
        // A fade cut at its AUDIBLE end (transitions.fadeAudibleEnd) arrives
        // here as that cueOutSec, so the wind-down already ends at the cut;
        // the audible end (decided once, in silence-trim) only tells
        // endingCrossSecondsFor to size it by its own rule.
        const { cueOutSec: trimEndSec, audibleEnd } = silenceTrim.resolveTrimAndAudibleEnd(item.track);
        const endSec = trimEndSec != null && durSec > 0
          ? Math.min(durSec, trimEndSec)
          : (trimEndSec ?? durSec);
        const windDownSec = endSec > 0 && Number.isFinite(outro.startMs)
          ? Math.max(0, endSec - outro.startMs / 1000)
          : null;
        // Body loudness for the tail-drop shaping — same resolution ladder as
        // applyLoudnessGain (track object first, else the library row).
        let bodyLufs = item.track.loudnessLufs;
        if (bodyLufs == null && item.track.id) bodyLufs = library.get(item.track.id)?.loudnessLufs ?? null;
        // Only reviewed Tail measurements can override the Track tempo.
        const exitSecs = mix.endingCrossSecondsFor(
          { bpm: exit.bpm, key: next.key, ending: outro.ending },
          windDownSec,
          { maxSec, tailLufs: outro.lufs ?? null, bodyLufs, vocalTail: next.vocalTail, audibleEnd },
        );
        if (exitSecs != null) {
          item.track.crossSec = exitSecs;
          const sung = next.vocalTail === true ? ', vocal tail' : '';
          const cut = audibleEnd != null && outro.ending === 'fade' ? `, cut at audible end ${audibleEnd.endSec}s` : '';
          this.log('mix', `exit canvas ${exitSecs}s (${outro.ending} ending${sung}${cut}) → ${item.track.title}`);
        }
      }
    }

    // Stem-blend seam (feature: stem-blend transitions): when the seam INTO
    // this pick is a pre-rendered clip, entry-side effects would garnish a
    // transition that no longer happens live — strip them before validation.
    // Exit-side gestures (washout/loop) stay: they shape THIS pick's own end,
    // which is still a live seam.
    if (item.stemSeam) {
      for (const k of ['sweep', 'blend', 'dissolve', 'chop'] as const) {
        stripDj(k);
        if (item.track[k]) {
          this.noteDrop(item.track, k, 'stem-seam');
          delete item.track[k];
          this.log('mix', `${k} dropped (the seam into this pick is a rendered stem blend)`);
        }
      }
    }
    // DJ Hot Mix seam (planHotMixSeam): the seam INTO this pick is the
    // beat-matched blend itself, and radio.liq stands every gesture down on it.
    // Same strip as the stem seam, so the label and the ledger describe it.
    const hotMixIn = !!this.liveMixIn(item);
    if (hotMixIn) {
      for (const k of ['sweep', 'blend', 'dissolve', 'chop'] as const) {
        if (item.track[k]) {
          this.noteDrop(item.track, k, 'hot-mix');
          delete item.track[k];
          this.log('mix', `${k} dropped (the seam into this pick is a Hot Mix beat-matched blend)`);
        }
      }
    }
    // Show-boundary cut (#1574): the predecessor is CUT at a show change, and
    // radio.liq stands every gesture down on that seam (it reads liq_show_fade
    // off the outgoing track), so these would never air. Stripping them keeps
    // the label, the booth log and the ledger describing the plain fade that
    // does — and keeps a mixer older than the flag from running a held-hot
    // entry gesture over a mid-record cut. Before the ledger, like the stem
    // seam: that seam was never the model's to shape, so the ledger records
    // what is left. The FIFO drain guarantees the predecessor already passed
    // applyBoundaryStamps, with or without pair-drain.
    if (prevTrack.showFade) {
      for (const k of ['sweep', 'blend', 'dissolve', 'chop'] as const) {
        stripDj(k);
        if (item.track[k]) {
          this.noteDrop(item.track, k, 'show-boundary');
          delete item.track[k];
          this.log('mix', `${k} dropped (the previous track is cut at a show change — that seam is a plain fade)`);
        }
      }
    }

    // The two flags are independent boundaries — sweep shapes ENTRY, washout
    // EXIT — so both can ride one pick and are validated separately. No cooldown
    // by design: pacing is the DJ's call, and the analyzer veto only judges
    // whether a sweep is musically wrong between locked tracks, never frequency.
    //
    // Anti-streak: the model imitates its own session history, so once it finds
    // a defensible favourite it repeats it mechanically (observed as all-normal,
    // then all-blend). The third consecutive IDENTICAL choice is stripped —
    // variety is a station rule, not a model virtue. The ledger tracks what the
    // model ASKED FOR, not what aired, so a stripped blend still evidences
    // monoculture and a stuck model stays stripped until it genuinely varies.
    // Auto (length-cap) washouts are deterministic, not choices, and are
    // invisible to the ledger in both directions.
    //
    // Targeted, like the switch strip: only the counted ask goes. The blanket
    // stripEffect() also took the cap's auto-washout off a capped pick whose
    // ask was the third sweep, and the forced cut aired bare.
    // Under an operator ask the choice is read off the DJ's own flags, stripped
    // above as the track's were, and this strip and the vetoes below take them
    // too, so a resent row's ledger reads what it would with no ask. An
    // operator ask on the choice's side is exempt: it already replaced the
    // model's choice there, and a manual press skips the automatic gates.
    const choice = transitionAskOf(djFlags ?? item.track);
    const last2 = this._recentEffects.slice(-2);
    const streak = choice && choice !== 'normal' && last2.length >= 2 && last2.every(k => k === choice) ? choice : null;
    if (streak && djFlags) {
      stripDj(streak);
      armCapWashout(djFlags);
    }
    if (streak && !seamAsk.operatorOwnsSide(item.track, streak)) {
      this.noteDrop(item.track, streak, 'variety');
      delete item.track[streak];
      this.log('mix', `${streak} dropped (variety — third ${streak} in a row)`);
      armCapWashout();
    }
    if (choice) {
      this._recentEffects.push(choice);
      if (this._recentEffects.length > TRANSITION_LEDGER_SIZE) this._recentEffects.shift();
    }
    // Entry-side effects (sweep/dissolve/chop) garnish the PREVIOUS track's
    // ending — a loop exit already armed on that track IS the transition, so
    // they all yield to it (radio.liq enforces the same precedence; stripping
    // here keeps the pick log honest). Loops are FIFO-armed on their own
    // applyMixTransition pass, so prevTrack.loop is already validated.
    // The yield, short-seam and pair-fit vetoes are seam-ask-policy.ts entryVeto, which the
    // operator's press reads too, so it refuses what this would strip.
    const vetoEntry = (kind: 'sweep' | 'blend' | 'dissolve' | 'chop', pairFitWhy: string) => {
      const fits = () => mix.effectAllowedFor(kind, cur, next);
      if (djFlags?.[kind] && seamAsk.entryVeto(kind, prevTrack, fits, maxSec)) stripDj(kind);
      if (!item.track[kind]) return;
      const veto = seamAsk.entryVeto(kind, prevTrack, fits, maxSec);
      if (!veto) return;
      this.noteDrop(item.track, kind, veto);
      delete item.track[kind];
      this.log('mix', veto === 'pair-fit'
        ? `${kind} dropped (${pairFitWhy})`
        : veto === 'short-canvas'
        ? `${kind} dropped (the previous track exits over ${prevTrack.crossSec}s — too short a seam to carry it)`
        : `${kind} dropped (previous track already exits through a ${(kind === 'dissolve' || kind === 'chop') && prevTrack.washout ? 'washout' : 'loop'})`);
    };
    vetoEntry('sweep', 'tracks too compatible — beat-blend beats a sweep');
    if (item.track.sweep) this.log('mix', `sweep armed → ${item.track.title}`);
    // blend is the sweep's mirror (entry-side, flagged on the incoming pick):
    // it only makes sense between COMPATIBLE tracks — the handover exposes a
    // clash rather than hiding it.
    vetoEntry('blend', 'tracks clash — a handover needs a compatible pair');
    if (item.track.blend) this.log('mix', `blend armed → ${item.track.title}`);
    // dissolve (reverb wash) — blend's mirror: beatless ambience only earns
    // its place across a measurable clash. Also yields to a washout already
    // riding the PREVIOUS track's exit: both gestures shape the same outgoing
    // ending (echo tail vs ambient wash), and the washout may carry the
    // length-cap auto-arm. radio.liq enforces the same precedence as a
    // belt-and-braces guard; stripping here keeps the pick log honest.
    vetoEntry('dissolve', 'tracks too compatible — a blend keeps the groove a wash would kill');
    if (item.track.dissolve) this.log('mix', `dissolve armed → ${item.track.title}`);
    // chop (crossfader cut) — the percussive clash move: the outgoing track is
    // gated rhythmically on its own beat, stabs thinning out as this pick rises
    // through the gaps. Entry-side like the sweep, so it needs no canvas — but
    // it DOES need a tempo: the gate period is one beat of the OUTGOING track
    // (the one being cut), stamped on this pick because the predecessor's
    // annotation has already been sent by the time this runs. Yields to a
    // washout riding the previous track's exit, same reasoning as the
    // dissolve: both gestures shape the same outgoing ending.
    vetoEntry('chop', 'tracks too compatible — a beat-blend beats a cut');
    if (item.track.chop) {
      item.track.chopPeriod = mix.chopPeriodFor(cur.bpm);
      this.log('mix', `chop armed: ${item.track.chopPeriod}s gate → ${item.track.title}`);
    }
    // loop (exit loop) — exit-side like the washout: THIS pick's last bar is
    // caught in a comb-cascade loop as it ends (see radio.liq's loop block
    // for the delay-tiling mechanics), riding under whatever follows before
    // it cuts away. Cross-duration physics puts everything on
    // the flagged track itself: its liq_cross_duration is the canvas, its
    // liq_loop_bar is one bar of its OWN tempo. The one hard data gate: the
    // loop needs the track's measured BPM — an arbitrary-length loop of an
    // unmeasured track is noise, not craft (editorial otherwise, like the
    // washout — the variety ledger rations it).
    if (djFlags?.loop && seamAsk.exitVeto('loop', exit.bpm)) {
      stripDj('loop');
      armCapWashout(djFlags);
    }
    if (item.track.loop && seamAsk.exitVeto('loop', exit.bpm)) {
      this.noteDrop(item.track, 'loop', 'no-tempo');
      delete item.track.loop;
      this.log('mix', 'loop dropped (no measured tempo — a loop needs a bar length)');
      armCapWashout();
    }
    if (item.track.loop) {
      item.track.crossSec = mix.loopCrossSecondsFor(exit, maxSec);
      item.track.loopBar = mix.loopBarFor(exit.bpm);
      this.log('mix', `loop armed on own exit of "${item.track.title}"${successorTrack ? ` before "${successorTrack.title}"` : ''}: ${item.track.crossSec}s canvas, ${item.track.loopBar}s bar`, exitEffectMeta);
    }
    if (item.track.washout) {
      item.track.crossSec = mix.washoutCrossSecondsFor(exit, maxSec);
      item.track.washoutDelay = mix.washoutDelayFor(exit.bpm);
      const why = item.track.washoutAuto ? ' (length-cap exit)' : '';
      this.log('mix', `washout armed${why} on own exit of "${item.track.title}"${successorTrack ? ` before "${successorTrack.title}"` : ''}: ${item.track.crossSec}s canvas, ${item.track.washoutDelay}s tap`, exitEffectMeta);
    }
    const effectFired = !!(item.track.sweep || item.track.washout || item.track.blend || item.track.dissolve || item.track.chop || item.track.loop);

    // Feature 2 — transition FX, spaced by the chattiness ladder and gated on
    // settings.sfx.enabled; never two transitions in a row, and never a riser
    // over a seam that carries an armed effect. Only ARMED here: this runs at
    // drain time, right after the PREVIOUS track started — the crossfade this
    // stinger is sized for (prevTrack → item) is a full track away. Playing it
    // now (the original behaviour) landed a drum-roll a few seconds into a
    // song, apropos of nothing. onTrackStarted fires it when item airs, i.e.
    // while that crossfade is actually happening.
    this._transitionsSinceSfx++;
    if (!effectFired && !hotMixIn && settings.get().sfx?.enabled && this._transitionsSinceSfx >= this.sfxTransitionGap()) {
      const fx = mix.transitionSfxFor(cur, next);
      if (fx) {
        this._transitionsSinceSfx = 0;
        item.transitionSfx = fx;
        this.log('mix', `transition stinger armed (${fx}) → ${item.track.title}`);
      }
    }
  }

  // Stamp the heard delay on a track a between-tracks jingle aired ahead of
  // (queue/pure.ts heardDelayMs; the last marker of a run carries its whole
  // wait). The outgoing track's own cross stamp is its buffered tail, else the
  // station crossfade. Nothing is stored when the jingle is unmeasured.
  private stampHeardDelay(item: QueueItem, outgoing: { track: Track } | null) {
    const stampMs = item.startedAt ? Date.parse(item.startedAt) : NaN;
    const own = Number(outgoing?.track?.crossSec);
    const crossSec = Number.isFinite(own) && own > 0 ? own : Number(settings.get()?.crossfadeDuration);
    const delay = heardDelayMs(stampMs, readJingleMarker(), Number.isFinite(crossSec) ? crossSec : null);
    if (delay == null) return;
    item.heardDelayMs = delay;
    this.persist();
  }

  // The late-marker look (see _jingleSeamRecheck). Runs once per watcher tick
  // after onTrackStarted; a marker that lands now sets the seam label the seam
  // read shows, notes any entry gesture it stranded, and stamps the heard delay.
  // The play record and event already went out with the first reading.
  recheckJingleSeam() {
    const r = this._jingleSeamRecheck;
    if (!r) return;
    if (this.current !== r.item) { this._jingleSeamRecheck = null; return; }
    if (interposedSince(r.prevStartedMs) === 'jingle') {
      this._jingleSeamRecheck = null;
      const seam = seamRecordAtPlay(r.outgoing, r.item, 'jingle');
      for (const k of seam.stranded) this.noteDrop(r.item.track, k, 'jingle-seam');
      if (this._airedSeam?.item === r.item) this._airedSeam = { item: r.item, label: seam.label };
      this.stampHeardDelay(r.item, r.outgoing);
      return;
    }
    if (--r.ticksLeft <= 0) this._jingleSeamRecheck = null;
  }

  // Seconds before the on-air track's EFFECTIVE end (min of tagged duration
  // and any cue_out stamped at its drain), or null when unknowable — boot,
  // recover, untracked auto plays. Null degrades every consumer to today's
  // eager behaviour (drain-policy.ts).
  remainingSecOnAir(): number | null {
    const cur = this.current;
    if (!cur?.startedAt) return null;
    const nowMs = Date.now();
    // Uncapped: after a jingle seam the track is first heard in the future,
    // and the whole wait is still ahead of its end (#2519).
    const startedMs = effectiveStartedAtMs(cur, nowMs, { uncapped: true });
    // The same ladder as playableSecOf, so the walk's base and its rows agree.
    const durSec = cur.track ? knownDurationSec(cur.track) : 0;
    const remaining = remainingSec(
      nowMs,
      startedMs,
      durSec > 0 ? durSec : null,
      cur.cueOutSec ?? null,
      cur.cueInSec ?? null,
    );
    if (remaining == null) return remaining;
    // Its output span, not its file span, while a Hot Mix stretch plays it
    // (broadcast/hot-mix-airtime.ts); no stamps adds nothing.
    return remaining + this.hotMixStretchSec(cur) + stemOutgoingLeadSec(cur)
      + stemClipExtraSec(this.history[0], cur, Number(settings.get()?.crossfadeDuration) || 0);
  }

  // Record that the stream idle monitor froze the on-air track (#2403). If a
  // pause origin is already stamped (recovered from queue.json across a
  // restart mid-pause), keep it so downtime stays excluded from elapsed time.
  noteIdlePauseStart(nowMs = Date.now()) {
    // The mixer's idle_on cancels a fade in progress (radio.liq): the frozen
    // track resumes whole, so the fade is over here too.
    this._fade = null;
    if (!this.current || this.current.pausedAt) return;
    this.current.pausedAt = new Date(nowMs).toISOString();
    this.persist();
  }

  // Fold a completed idle pause into `current.pausedMs` so elapsed time and
  // remaining-time forecasts exclude the frozen interval (#2403). Uses the
  // larger of the monitor's monotonic duration and the wall-clock span since
  // `pausedAt` so a controller restart mid-pause still accounts for downtime.
  noteIdlePauseEnd(monotonicPausedMs = 0, nowMs = Date.now()) {
    // Off air the track stays frozen whatever the idle gate does. `pausedAt`
    // stays, and noteStreamStarted folds the whole span.
    if (!this.current || isStreamOffAir()) return;
    const mono = typeof monotonicPausedMs === 'number' && Number.isFinite(monotonicPausedMs) && monotonicPausedMs > 0
      ? Math.round(monotonicPausedMs)
      : 0;
    let wall = 0;
    const hadPausedAt = Boolean(this.current.pausedAt);
    if (this.current.pausedAt) {
      const pausedAtMs = Date.parse(this.current.pausedAt);
      if (Number.isFinite(pausedAtMs) && pausedAtMs < nowMs) {
        wall = Math.round(nowMs - pausedAtMs);
      }
      delete this.current.pausedAt;
    }
    const delta = Math.max(mono, wall);
    if (delta > 0) {
      this.current.pausedMs = (this.current.pausedMs || 0) + delta;
    }
    if (delta > 0 || hadPausedAt) this.persist();
  }

  // Stop stream freezes the on-air track as an idle pause does (radio.liq,
  // IDLE GATE), and Start stream resumes it, so its clock stops for the same
  // span. An idle pause around or across it shares the one `pausedAt` stamp:
  // the span ends when the last of the two does (`idle`: the gate is still on).
  noteStreamStopped(nowMs = Date.now()) {
    setStreamOffAir(true);
    this.noteIdlePauseStart(nowMs);
  }

  noteStreamStarted({ idle }: { idle: boolean }, nowMs = Date.now()) {
    if (!isStreamOffAir()) return;
    setStreamOffAir(false);
    if (!idle) this.noteIdlePauseEnd(0, nowMs);
  }

  // Drop a stale pause stamp recovered from queue.json when boot confirms the
  // mixer is already live (e.g. mixer restarted while the controller was down).
  clearStaleIdlePause() {
    if (!this.current?.pausedAt || isStreamOffAir()) return;
    delete this.current.pausedAt;
    this.persist();
  }

  // Seconds until the track ITEM follows ends: the on-air clock extended past
  // every sent-but-unaired item ahead of it in `upcoming`, by the one walk every
  // forecast reads (runningOrder), so a stem clip or a bed on the way counts and
  // each crossfade comes off. An unknown length anywhere in the chain makes the
  // answer unknowable (null → callers take the safe path).
  // Live — call it again after any await; the sender's TTS/render waits can
  // stretch tens of seconds and a stale value overstates the real window.
  remainingUntilItemAirs(item: QueueItem): number | null {
    const idx = this.upcoming.indexOf(item);
    if (idx < 0) return null;
    // Unsent items ahead drain first anyway.
    const ahead = this.upcoming.slice(0, idx).filter(i => i.sent);
    const endSec = this._skipBy == null ? this.remainingSecOnAir() : Math.max(0, (this._skipBy - Date.now()) / 1000);
    return this.runningOrder(ahead, { endSec, prev: this.current }).endSec;
  }

  // Whether a skip is waiting for ITEM, the next track, to be ready.
  private skipWaitsFor(item: QueueItem): boolean {
    return this._skipBy != null && this.upcoming[0] === item;
  }

  // Seconds until the mixer NEEDS item: remainingUntilItemAirs less the seam
  // out of the track ahead of it, when that seam is a Hot Mix overlap (the
  // mixer asks for the next track as the overlap begins, drain-policy.ts
  // seamWindowSec). The clock every wait before item's next.txt write is
  // measured against: the intro render, the beat-phase check, the mount check,
  // the cue probe, the blend render and the hold itself. Live, like the walk.
  remainingUntilItemNeeded(item: QueueItem): number | null {
    const idx = this.upcoming.indexOf(item);
    const ahead = idx > 0 ? this.upcoming[idx - 1] : idx === 0 ? this.current : null;
    return seamWindowSec(this.remainingUntilItemAirs(item), hotMixBufferSec(ahead));
  }

  // The seconds ITEM will air, or null when its length is unknown: the track's
  // own duration, else its library row's (agent picks carry no length), the
  // decoded length when the source overstates it (music/track-duration.ts, the
  // ladder the cap and the drain read too), after any cue already stamped. An
  // unsent item has no cap or trim-tail cue yet, since the drain stamps those,
  // so its span is that length until then. Then OUTPUT seconds: a Hot Mix
  // tempo stretch plays it faster or slower than its file
  // (broadcast/hot-mix-airtime.ts), its start stretch only behind the track
  // that names its pair (PREV: the track before it on the timeline, found when
  // not given). The one duration ladder every queue clock uses.
  playableSecOf(item: QueueItem, prev: QueueItem | null | undefined = this.timelinePrevOf(item)): number | null {
    const fileSpan = this.fileSpanSecOf(item);
    if (fileSpan == null) return null;
    return hotMixAirtime.airSpanSec(fileSpan, hotMixAirtime.startStretchOf(item, prev), hotMixAirtime.endStretchOf(item));
  }

  // ITEM's playable span in FILE seconds (playableSecOf before any stretch).
  private fileSpanSecOf(item: QueueItem): number | null {
    const d = item.track ? knownDurationSec(item.track) : 0;
    if (!d) return null;
    return playableDurationSec(d, item.cueOutSec ?? null, item.cueInSec ?? this.plannedCueInSec(item));
  }

  // Where a Hot Mix seam INTO this item starts it, before its own drain stamps
  // `cueInSec`: the head it skips is known from the moment the track ahead
  // drained. Null with no such seam still standing.
  private plannedCueInSec(item: QueueItem): number | null {
    return positiveCues([this.liveMixIn(item)?.inCueSec, this.liveSafeIn(item)?.inCueSec])[0] ?? null;
  }

  // What a Hot Mix stretch adds to ITEM's file span on air (negative when it
  // plays faster): its output span less its file span, 0 with no stamps.
  private hotMixStretchSec(item: QueueItem): number {
    const fileSpan = this.fileSpanSecOf(item);
    const air = this.playableSecOf(item);
    return fileSpan != null && air != null ? air - fileSpan : 0;
  }

  // The track before ITEM on the timeline: the one ahead of it in `upcoming`,
  // the track on air for the head of the queue, the last one played for the
  // track on air. Null when ITEM is none of those.
  private timelinePrevOf(item: QueueItem): QueueItem | null {
    if (item === this.current) return this.history[0] ?? null;
    const idx = this.upcoming.indexOf(item);
    if (idx > 0) return this.upcoming[idx - 1];
    if (idx === 0) return this.current;
    return null;
  }

  // onAirSecWith for the row on air: null when no stem clip adds to it.
  private currentOnAirSec(): number | null {
    return this.current
      ? onAirSecWith(this.playableSecOf(this.current), this.current, this.stemClipsOf(this.current)) : null;
  }

  // What stem clips add to a play's time on air (queue/pure.ts stemClips). ITEM
  // is the row on air, one just before it, or the first up next: the plays a
  // listener can ask about (heard-play-policy.ts).
  stemClipsOf(item: QueueItem): StemClips {
    const played = this.history.indexOf(item);
    const preceding = played >= 0 ? this.history[played + 1]
      : item === this.current ? this.history[0]
      : item === this.upcoming[0] ? this.current : null;
    return stemClips(preceding, item, Number(settings.get()?.crossfadeDuration) || 0);
  }

  // Seconds of hidden timeline (a bed, a pause-and-talk silence) that play
  // immediately ahead of ITEM itself.
  private ownHiddenDelaySec(item: QueueItem): number {
    return (Number(item.bedDelaySec) || 0) + (Number(item.pauseDelaySec) || 0);
  }

  // Not private: scripts/show-boundary-drain.test.ts drives the exemptions and
  // the cap interaction through it, the same way it reaches applyPairStamps.
  //
  // `quiet` asks without the booth line: the background Stem Beats start
  // (startBackgroundBeats) only needs to know whether a cut is coming, and the
  // drain says it when it arms the cut.
  resolveBoundaryCut(
    item: QueueItem,
    durSec: number,
    trim: { cueInSec: number | null; cueOutSec: number | null },
    maxDurationSec: number | null,
    { quiet = false }: { quiet?: boolean } = {},
  ): showBoundary.BoundaryCut | null {
    if (item.requestedBy) return null;
    // The running-order clock's fade-start for this item: the same forecast
    // /state publishes, with each seam's overlap taken off and the bed counted.
    // The drain only asks about its first unsent item, so nothing unsent is
    // ahead of it and this is the sent-chain walk plus those overlaps.
    const airsInSec = this.airForecastSec(item);
    if (airsInSec == null) return null;
    const startMs = Date.now() + airsInSec * 1000;
    const fading = showBoundary.fadeAtShowEndActive(new Date(startMs));
    if (!fading && !anyCleanShow(settings.get().shows)) return null;
    // The span that would actually air, after the cap and the trimmed tail —
    // never the tagged duration. A track the #447 cap already stops before the
    // boundary has no overshoot to cut, and asking about the raw length would
    // invent one.
    const early = positiveCues([maxDurationSec, trim.cueOutSec]);
    const playable = playableDurationSec(
      durSec,
      early.length ? Math.min(...early) : null,
      trim.cueInSec,
    );
    if (playable == null || playable <= 0) return null;
    const boundaryMs = showBoundary.nextShowBoundaryMs(startMs, playable);
    // A tagged pick that started in time to be the outgoing show's still may not
    // run on into a clean show, whatever the outgoing show says about fading.
    const intoCleanShow = boundaryMs != null && heldBackFromShow(item.track, settings.resolveActiveShow(new Date(boundaryMs)));
    if (!fading && !intoCleanShow) return null;
    const cut = showBoundary.resolveBoundaryCueSec({
      startMs,
      cueInSec: trim.cueInSec ?? 0,
      playableSec: playable,
      boundaryMs,
    });
    if (cut != null && !quiet) {
      this.log('mix', `show boundary fade: "${item.track.title}" cued out at ${cut.cueOutSec}s — it would have run ${Math.round(cut.overshootSec)}s into the next show`);
    }
    return cut;
  }

  // Stamp (or un-stamp) an armed boundary cut on the item, and return the cue
  // the arbitration below should fold in.
  //
  // Two things happen together here because they describe one fact — this
  // track is being CUT, not ending:
  //   * `liq_show_fade` tells the mixer why, so dj_transition drops the seam
  //     back to the plain full-buffer fade;
  //   * the exit gestures stamped for the ending that will not happen come
  //     OFF, upstream, exactly as the stem-blend seam strips them. radio.liq
  //     enforces the same precedence, but the flag is the only thing carrying
  //     it — a controller running ahead of its broadcast image would otherwise
  //     hand an armed loop to a mixer that has never heard of liq_show_fade,
  //     and that branch applies no fader at all, which is the hard stop this
  //     feature exists to avoid.
  //
  // Safe against the #447 cap, which arms a washout of its own: an armed
  // boundary cut is always at least BOUNDARY_TOLERANCE_SEC EARLIER than the
  // capped end (the overshoot test is what arms it), so the ending being
  // stripped is never the cap's.
  //
  // Called BEFORE applyPairStamps, which bails out on an armed washout or loop
  // and would otherwise size the exit canvas for an outro that no longer airs.
  //
  // The no-cut branch CLEARS the flag rather than leaving it: it rides
  // item.track, which persists, so the crash-recovery re-drain (the process
  // died between the URI write and `sent`) must be able to take it back off.
  applyBoundaryStamps(item: QueueItem, cut: showBoundary.BoundaryCut | null): number | null {
    if (cut == null) {
      delete item.track.showFade;
      return null;
    }
    item.track.showFade = true;
    this.noteDrop(item.track, 'washout', 'show-boundary');
    this.noteDrop(item.track, 'loop', 'show-boundary');
    delete item.track.washout;
    delete item.track.washoutAuto;
    delete item.track.washoutDelay;
    delete item.track.loop;
    delete item.track.loopBar;
    return cut.cueOutSec;
  }

  // Whether pair-aware drains are in effect. The toggle is transitions.
  // pairDrain, but the feature only pays off under a DJ-mode persona — both
  // consumers of the hold (applyPairStamps, maybeRenderBlend) no-op without
  // djMode, so holding would cost dj_queue visibility (and a wider restart
  // window) for nothing. Non-DJ personas keep the eager drain byte-for-byte.
  // The third consumer is a DJ Hot Mix show on air (planHotMixSeam): its
  // seams are the show's whole point, whoever presents it, and each one is
  // planned for a known pair. So it holds whatever the toggle says: that sits
  // with the stem settings, and off it left every Hot Mix show on plain
  // crossfades with nothing saying why.
  // Elsewhere pairDrain off is the kill-switch back to the eager drain. Stem
  // mixes stand down with it on every show, a Hot Mix one included
  // (regular-stem-mode.ts newStyleStandDown).
  pairDrainActive(): boolean {
    if (hotMixOf(settings.resolveActiveShow()) != null) return true;
    return settings.get().transitions?.pairDrain !== false && !!settings.getEffectivePersona()?.djMode;
  }

  // The Hot Mix seam INTO this item, while it still stands: planned when its
  // predecessor drained, and only while that predecessor is still the track
  // ahead of it. A cancel, or a request landing between them, leaves stamps
  // naming a seam that will not air; radio.liq would not stretch it either
  // (the ids no longer meet), so neither does the plan for its own exit.
  liveMixIn(item: QueueItem): QueueItem['mixIn'] {
    if (!item.mixIn) return null;
    const idx = this.upcoming.indexOf(item);
    const prev = idx > 0 ? this.upcoming[idx - 1] : idx === 0 ? this.current : null;
    return prev?.mixOut?.id === item.mixIn.id ? item.mixIn : null;
  }

  // The safe transition INTO this item (its downbeat cue-in), on the same
  // terms as liveMixIn: only while the item that planned it is still ahead.
  liveSafeIn(item: QueueItem): QueueItem['safeIn'] {
    if (!item.safeIn) return null;
    const idx = this.upcoming.indexOf(item);
    const prev = idx > 0 ? this.upcoming[idx - 1] : idx === 0 ? this.current : null;
    return prev?.safeOut?.id === item.safeIn.id ? item.safeIn : null;
  }

  // A seam aligned on a cue-in whose landing nobody measured airs off by that
  // landing (a FLAC probe that timed out once aired two seams ~95 ms apart).
  // drain-policy.unknownLandingAction decides; this applies it on the queue.
  // INTO the item: its mix-in stamps go, so the mixer plays the outgoing
  // track's armed safe fallback ("planned partner missing"), and the item's
  // own exit, planned from the dropped cue-in and stretch, is planned again
  // from its plain start. Answers true when it did, so the drain probes the
  // new cue-in. OUT of it: the successor's mix-in goes, and the mixer plays
  // this track's own fallback (every planned mixOut carries one).
  async settleUnknownLanding(item: QueueItem, seam: LandingSeam, reason: string, ctx: {
    trim: { cueInSec: number | null; cueOutSec: number | null };
    endSecs: Array<number | null | undefined>;
    boundaryCueSec: number | null;
  }): Promise<boolean> {
    const action = unknownLandingAction(seam);
    const idx = this.upcoming.indexOf(item);
    const next = idx >= 0 ? this.upcoming[idx + 1] ?? null : null;
    if (action === 'drop-seam-in' && this.liveMixIn(item)) {
      delete item.mixIn;
      this.hotMixLog(`Hot Mix: the seam into "${item.track.title}" stands down (cue-in landing unknown: ${reason}): the outgoing track's safe transition plays it`);
      if (next && !next.sent && (item.mixOut || item.safeOut)) {
        await this.planHotMixSeam(item, next, ctx);
        return true;
      }
      return false;
    }
    if (action === 'drop-seam-out' && item.mixOut && next && !next.sent && next.mixIn?.id === item.mixOut.id) {
      delete next.mixIn;
      this.hotMixLog(`Hot Mix: the seam "${item.track.title}" → "${next.track.title}" stands down (the outgoing cue-in landing is unknown: ${reason}): the safe transition plays it`);
    }
    return false;
  }

  // One track of a Hot Mix seam: its fitted grid as far as it is trusted, and
  // the bars measured on it. Never throws.
  private hotMixTrackFor(track: Track): Pick<TrackBars, 'side' | 'structure'> {
    const none = (reason: string) => ({ side: { ok: false as const, reason }, structure: { ok: false as const, reason } });
    if (!track.id) return none('a track outside the library');
    try {
      return this._hotMixTrackFor(track.id);
    } catch (err) {
      return none(`beat grid unreadable (${(err as Error).message})`);
    }
  }

  // DJ Hot Mix seam (music/hot-mix-seam.ts decides; this gathers and stamps).
  // Runs at the outgoing item's pair drain, after applyPairStamps and before
  // the stem blend, which it replaces, for a successor picked for a Hot Mix
  // show (music/hot-mix-policy.ts). In order, each failing closed:
  //   - a show-change cut, or an outgoing track of unknown length: the plain
  //     crossfade, as any seam;
  //   - the running mixer must have built the tempo stretch AND the safe
  //     transition (liquidsoap-control.ts hotmix_status / hotmix_safe): else
  //     no stamp at all, the plain crossfade as before Hot Mix;
  //   - both tracks' fitted grids must trust tempo and bars, and the planner
  //     must find a window within twice the show's step: else the safe
  //     transition (stampSafeOut), never an unsynced overlap;
  //   - with the show's phrase mix on, the seam is first placed on both
  //     tracks' measured kicks (music/phrase-mix-policy.ts), and searched for
  //     when it cannot be, with a booth line saying why;
  //   - a plan is armed only with its safe fallback for a late partner
  //     (safe-out-policy.ts fallbackForPlannedCut): no fallback, no plan.
  // The plan cuts this item on a bar line the show's phrase length after the
  // downbeat its successor starts on, and stamps the successor's downbeat cue-in, moved by
  // the measured percussion drift (music/percussion-phase.ts), and its tempo
  // stretch. Every outcome writes one booth line saying why.
  async planHotMixSeam(item: QueueItem, successor: QueueItem, ctx: {
    trim: { cueInSec: number | null; cueOutSec: number | null };
    endSecs: Array<number | null | undefined>;
    boundaryCueSec: number | null;
  }): Promise<void> {
    // A re-plan (settleUnknownLanding) starts from the plain seam the first
    // plan started from: its overlap must not linger as the crossfade.
    if (item.crossSecBeforeSeam !== undefined && (item.mixOut || item.safeOut)) {
      if (item.crossSecBeforeSeam != null) item.track.crossSec = item.crossSecBeforeSeam;
      else delete item.track.crossSec;
    }
    delete item.mixOut;
    delete item.safeOut;
    if (successor.sent) return;
    delete successor.mixIn;
    delete successor.safeIn;
    const mixCfg = hotMixOf(this.selectionShow(successor));
    if (!mixCfg) return;
    if (item.crossSecBeforeSeam === undefined) item.crossSecBeforeSeam = item.track.crossSec ?? null;
    const pairTitle = `"${item.track.title}" → "${successor.track.title}"`;
    const plain = (why: string) => this.hotMixLog(`Hot Mix: plain crossfade ${pairTitle} (${why})`);
    if (ctx.boundaryCueSec != null) return plain('the show changes at this seam');
    const ends = positiveCues(ctx.endSecs);
    if (!ends.length) return plain('the outgoing track has no known length');
    const [stretchBuilt, safeBuilt] = await Promise.all([this._hotMixStretchBuilt(), this._hotMixSafeBuilt()]);
    if (!stretchBuilt || !safeBuilt) {
      return plain(`the mixer has not built ${!stretchBuilt ? 'the tempo stretch' : 'the safe transition'}: it builds them at its next restart while a show has Hot Mix on`);
    }
    const mixIn = this.liveMixIn(item);
    const aCues = positiveCues([mixIn?.inCueSec ?? this.liveSafeIn(item)?.inCueSec, ctx.trim.cueInSec]);
    const aCueInSec = aCues.length ? Math.max(...aCues) : 0;
    const endSec = Math.min(...ends);
    const { side: a, structure: aBars } = this.hotMixTrackFor(item.track);
    const { side: b, structure: bBars } = this.hotMixTrackFor(successor.track);
    // Anything that cannot be beat-matched takes the safe transition instead
    // of an unsynced overlap (music/safe-out-policy.ts).
    const safe = (why: string) => this.stampSafeOut(item, successor, { why, pairTitle, a, b, endSec, aCueInSec });
    if (!a.ok) return safe(`outgoing track: ${a.reason}`);
    if (!b.ok) return safe(`incoming track: ${b.reason}`);
    if (!a.bars) return safe(`outgoing track: bar line not trusted (${a.held.join('; ')})`);
    if (!b.bars) return safe(`incoming track: bar line not trusted (${b.held.join('; ')})`);
    const seamInput: hotMixSeam.SeamInput = {
      stepPct: mixCfg.maxStepPct,
      overlapBeats: mixCfg.phraseBars * (a.side.beatsPerBar ?? 4),
      a: {
        ...a.side,
        cueInSec: aCueInSec,
        endSec,
        start: mixIn ? { tempo: mixIn.tempo, holdSec: mixIn.holdSec, glideSec: mixIn.glideSec } : null,
      },
      b: {
        ...b.side,
        cueInSec: silenceTrim.resolveSilenceTrim(successor.track).cueInSec ?? 0,
        durationSec: knownDurationSec(successor.track),
      },
    };
    const potsBuilt = await this._hotMixPotsBuilt();
    let phrase: Extract<PhraseSeam, { ok: true }> | null = null;
    if (mixCfg.phraseMix) {
      // The placement is the bass move's: without the swap on the incoming
      // kick it lost the blind tests, so a mixer without the pots searches.
      const placed = potsBuilt
        ? planPhraseSeam(seamInput, mixCfg.phraseBars, aBars, bBars)
        : { ok: false as const, reason: 'the mixer has not built the bass pots' };
      if (placed.ok) phrase = placed;
      else this.hotMixLog(`Hot Mix: phrase mix not used for ${pairTitle} (${placed.reason}): searching for the seam instead`);
    }
    const verdict = phrase ?? hotMixSeam.planHotMixSeam(seamInput);
    if (!verdict.ok) return safe(verdict.reason);
    const plan = verdict.plan;
    // The late partner's fallback, measured to the planned cut, which stays
    // the cut whatever comes next (radio.liq HOT MIX SAFE OUT, "planned
    // partner missing"). A plan is armed only with it.
    const fallback = safeOutPolicy.fallbackForPlannedCut(safeOutPolicy.planSafeOut({
      a: { ...a.side, endSec: plan.outCueSec, cueInSec: aCueInSec },
      b: null,
    }), plan.outCueSec, plan.aEnd?.tempo ?? 1);
    if (!fallback) return safe('no safe fallback fits before the planned cut');
    // Where the ear hears the beat (music/percussion-phase.ts): a grid sits a
    // track-specific distance from the on-beat percussion the ear locks to,
    // so two grids aligned beat for beat can sound 15-20 ms off. Measure each
    // side's percussion against its own grid over the overlap's beats and move
    // B's cue-in by the drift (B - A). Anything unclear (no time, no source, no
    // clear on-beat percussion on either side, past the cap) falls back to the
    // phase stored with both tracks' bars (music/percussion-phase-policy.ts),
    // and without one stays grid on grid.
    let phaseNote = 'beat phase unchecked: grid on grid';
    let driftMs: number | null = null;
    let waitSec = 0;
    const plannedInCueSec = plan.inCueSec;
    const budgetMs = beatPhaseBudgetMs(this.remainingUntilItemNeeded(item));
    let live: percussionPhase.PhaseVerdict | null = null;
    if (budgetMs > 0) {
      const aSrc = this._hotMixSource(item.track);
      const bSrc = this._hotMixSource(successor.track);
      if (aSrc && bSrc) {
        const [oa, ob] = await Promise.all([
          this._measureBeatOffset(aSrc, plan.aOverlapBeats, { timeoutMs: budgetMs }),
          this._measureBeatOffset(bSrc, plan.bOverlapBeats, { timeoutMs: budgetMs }),
        ]);
        live = percussionPhase.percussionPhase(oa.offset, ob.offset, plan.bStart.tempo, plan.aEnd?.tempo ?? 1);
        if (!live.ok) {
          const why = !oa.offset ? oa.reason : !ob.offset ? ob.reason : live.reason;
          phaseNote = `beat phase unknown (${why}): grid on grid`;
        }
      }
    }
    const phase = seamPhaseOf({
      live,
      a: aBars.ok ? aBars.phase ?? null : null,
      b: bBars.ok ? bBars.phase ?? null : null,
      aBeats: plan.aOverlapBeats, bBeats: plan.bOverlapBeats, r: plan.bStart.tempo, q: plan.aEnd?.tempo ?? 1,
    });
    if (phase.source !== 'none') {
      const moved = hotMixSeam.shiftInCue(plan.inCueSec, phase.cueShiftSec);
      if (phase.cueShiftSec) plan.inCueSec = moved.inCueSec;
      waitSec = moved.waitSec;
      driftMs = Math.round(phase.driftSec * 1000);
      const on = phase.source === 'live' ? 'on the grids' : `on the stored phases (${phase.windows.join(' → ')})`;
      phaseNote = `drift ${driftMs >= 0 ? '+' : ''}${driftMs} ms (B - A) ${on}, ${phase.source === 'stored' && !phase.cueShiftSec
        ? `under ${STORED_MIN_SEC * 1000} ms: grid on grid`
        : waitSec
          ? `cue-in at the file's start and the incoming side waits ${Math.round(waitSec * 1000)} ms`
          : 'cue-in moved'}`;
    } else if (phase.reason) {
      phaseNote += `; ${phase.reason}`;
    }
    if (!this.upcoming.includes(item) || !this.upcoming.includes(successor) || successor.sent) return;
    const id = randomBytes(4).toString('hex');
    item.mixOut = { id, leadSec: plan.leadSec, end: plan.aEnd, outCueSec: plan.outCueSec, safeFallback: fallback };
    successor.mixIn = { id, ...plan.bStart, inCueSec: plan.inCueSec, ...(waitSec ? { waitSec } : {}) };
    // The bass, on a mixer with the pots (music/bass-pot-policy.ts): A's bass
    // tamed over the build, B's swapped in at A's end. The swap point moves
    // with B's cue-in if the beat phase moved it.
    let bassNote = '';
    const pots = potsBuilt
      ? bassPots.planBassPots({ leadSec: plan.leadSec, overlapBeats: plan.aOverlapBeats.length - 1, beatsPerBar: a.side.beatsPerBar })
      : null;
    if (pots) {
      item.mixOut.bassBuild = { buildSec: pots.buildSec };
      successor.mixIn.punchSec = hotMixSeam.punchAfterShift(pots.punchSec, plannedInCueSec, plan.inCueSec, waitSec, plan.bStart.tempo);
      bassNote = `; bass: outgoing tamed over ${pots.buildSec}s, incoming in at +${pots.punchSec}s`;
    }
    // The mixer buffers the lead from the mix stamps (cross_stamps); the
    // cross stamp says the same, for every reader of it.
    item.track.crossSec = plan.leadSec;
    this.dropExitGestures(item.track);
    const moves = plan.kind === 'split'
      ? `split: out ×${plan.aEnd!.tempo.toFixed(4)}, in ×${plan.bStart.tempo.toFixed(4)}`
      : `in ×${plan.bStart.tempo.toFixed(4)}, out untouched`;
    let phraseNote = '';
    if (phrase) {
      const { window: w, exitAnchor, lastHardKick } = phrase;
      const back = exitAnchor.bar - (w.aStartBar - 1);
      phraseNote = `; phrase mix: out after bar ${w.aStartBar - 1} (${back ? `${back} bars before the ` : ''}${exitAnchor.kind === 'last-hard-kick'
        ? 'last hard kick' : `last full phrase at bar ${exitAnchor.bar}; last hard kick bar ${lastHardKick}`}) +${w.bars} bars, in at bar ${w.bEntryBar}, first hard kick bar ${w.bPunchBar} at +${plan.leadSec}s`;
    }
    this.hotMixLog(
      `Hot Mix seam ${pairTitle}: ${plan.aBpm} → ${plan.bBpm} BPM (${plan.gapPct > 0 ? '+' : ''}${plan.gapPct} %), ${moves}; overlap ${plan.leadSec}s, cut ${plan.outCueSec}s, cue-in ${plan.inCueSec}s; ${phaseNote}${phraseNote}; safe fallback armed for a late partner: bar ${fallback.barSec}s, incoming ${fallback.leadSec}s before the cut${bassNote}`,
      {
        seam: 'beat', outId: item.track.id, inId: successor.track.id, kind: plan.kind, gapPct: plan.gapPct,
        leadSec: plan.leadSec, outCueSec: plan.outCueSec, inCueSec: plan.inCueSec, driftMs,
        safeFallback: fallback, bassBuildSec: pots?.buildSec ?? null, phraseBars: phrase?.window.bars ?? null, phaseSource: phase.source,
      },
    );
  }

  // DJ Hot Mix safe transition (music/safe-out-policy.ts decides; this gathers
  // and stamps): a Hot Mix seam that cannot be beat-matched takes the outgoing
  // bass out with its pot and lets the incoming track in at full on its first
  // downbeat at the outgoing bar line (radio.liq HOT MIX SAFE OUT). Only ever
  // reached on a mixer that built it (planHotMixSeam asked); a track too
  // short for it keeps the plain crossfade.
  async stampSafeOut(item: QueueItem, successor: QueueItem, s: {
    why: string; pairTitle: string;
    a: GridSide; b: GridSide;
    endSec: number; aCueInSec: number;
  }): Promise<void> {
    // A side with no trusted tempo times its bar from the track's own tempo.
    const sideOf = (g: GridSide, track: Track) => safeSideOf(g, track.bpm);
    const plan = safeOutPolicy.planSafeOut({
      a: { ...sideOf(s.a, item.track), endSec: s.endSec, cueInSec: s.aCueInSec },
      b: { ...sideOf(s.b, successor.track), cueInSec: silenceTrim.resolveSilenceTrim(successor.track).cueInSec ?? 0 },
    });
    if (!plan) {
      this.hotMixLog(`Hot Mix: plain crossfade ${s.pairTitle} (${s.why}; too short for the safe transition)`);
      return;
    }
    if (!this.upcoming.includes(item) || !this.upcoming.includes(successor) || successor.sent) return;
    const id = randomBytes(4).toString('hex');
    item.safeOut = { id, barSec: plan.barSec, leadSec: plan.leadSec, outCueSec: plan.outCueSec };
    if (plan.inCueSec != null) successor.safeIn = { id, inCueSec: plan.inCueSec };
    // What the mixer buffers (cross_stamps sizes it from the stamps too).
    item.track.crossSec = safeOutPolicy.safeCrossSec(plan);
    this.dropExitGestures(item.track);
    this.hotMixLog(
      `Hot Mix: safe transition ${s.pairTitle} (${s.why}): outgoing bass out with its pot, bar ${plan.barSec}s (from the ${plan.source}), cut ${plan.outCueSec}s, ${plan.inCueSec != null ? `incoming at full on its first downbeat, cue-in ${plan.inCueSec}s` : 'incoming at full from its own cue-in'}`,
      { seam: 'safe', outId: item.track.id ?? null, inId: successor.track.id ?? null, why: s.why, barSec: plan.barSec, leadSec: plan.leadSec, outCueSec: plan.outCueSec, inCueSec: plan.inCueSec },
    );
  }

  // A Hot Mix seam out of this track (the beat mix or the safe transition)
  // takes its exit gesture back: the mixer stands every gesture down on it. A
  // washout the DJ asked for is a drop; the controller's own capped-exit
  // washout (washoutAuto) is not, since nobody asked for it.
  private dropExitGestures(track: Track) {
    if (track.washout && !track.washoutAuto) this.noteDrop(track, 'washout', 'hot-mix');
    if (track.loop) this.noteDrop(track, 'loop', 'hot-mix');
    delete track.washout;
    delete track.washoutAuto;
    delete track.washoutDelay;
    delete track.loop;
    delete track.loopBar;
  }

  // Say once, when it starts or its reason changes, that New Style Stems are
  // switched on but cannot run, and once when they can again; never on every
  // drain.
  private newStyleStandDownLogged: string | null = null;
  private noteNewStyleStandDown() {
    const reason = newStyleStandDown();
    if (reason === this.newStyleStandDownLogged) return;
    if (reason === 'pair-drain-off') {
      this.log('warn', 'Stem mixes stand down: Pair-aware transitions are off, so no pair is held for a stem render. Seams use the normal transition until it is back on.');
    } else if (reason === 'grids-off') {
      this.log('warn', 'Stem mixes stand down: whole-track beat grids are off, so no grid or prepared cue is read. Seams use the normal transition until grids are back on.');
    } else if (this.newStyleStandDownLogged) {
      this.log('mix', 'Stem mixes can run again.');
    }
    this.newStyleStandDownLogged = reason;
  }

  latestStemPreparation() {
    const blend = [...this.upcoming].reverse().find(item => item.stemBlend?.prepTiming)?.stemBlend
      ?? [this.current, ...this.history].find(item => item?.stemBlend?.prepTiming)?.stemBlend;
    return blend?.prepTiming ? {
      kind: blend.kind,
      ...blend.prepTiming,
    } : null;
  }

  // Basenames of rendered transition clips that haven't AIRED yet — the clip
  // rides its outgoing item's stemBlend stamp, and that item's clip airs at
  // the item's own END, so `current` counts as pending too (its clip is still
  // ahead while it plays). The hourly age sweep skips these: a clip behind a
  // long outgoing track (an uncapped listener-requested mix) can legitimately
  // out-age the sweep window while still queued in dj_queue.
  pendingClipPaths(): Set<string> {
    const names = new Set<string>();
    const collect = (i: Pick<QueueItem, 'stemBlend'> | null | undefined) => {
      for (const file of [i?.stemBlend?.clipPath, i?.stemBlend?.leadPath, i?.stemBlend?.entryPath]) {
        if (file) names.add(basename(file));
      }
    };
    collect(this.current);
    collect(this.history[0]);
    for (const u of this.upcoming) collect(u);
    return names;
  }

  // Pair-sized exit blend (#749): with the successor known at drain time, size
  // THIS track's own exit crossfade for the actual pair — compatibility curve,
  // daypart nudge, bar-snap, capped to the successor's instrumental intro.
  //
  // Precedence: washout/loop own their canvases outright (their physics stamped
  // them), and applyMixTransition's ending-aware canvas is narrowed, never
  // widened — the pair value wins only when SHORTER, so a cold ending's tight
  // cut survives a clash's long wash and a measured fade never doubles under a
  // locked pair's tight blend (the first bar at or past 6 s).
  // The successor's instrumental runway on air: its measured intro, moved onto
  // the trimmed timeline, so a blend is sized against the runway it will
  // actually have, not the one its file starts with. null when unmeasured.
  successorIntroMs(successor: QueueItem): number | null {
    let introMs = successor.track.introMs;
    if (introMs == null && successor.track.id) introMs = library.get(successor.track.id)?.introMs ?? null;
    return silenceTrim.shiftOnsetMs(successor.track, introMs);
  }

  applyPairStamps(item: QueueItem, successor: QueueItem) {
    if (!settings.getEffectivePersona()?.djMode) return;
    if (item.track.washout || item.track.loop) return;
    const cur = this.mixAnalysisFor(item.track);
    const next = this.mixAnalysisFor(successor.track, 'head');
    let energyDelta = 0;
    try { energyDelta = energyForDaypart().speed - 1; } catch { /* context optional */ }
    const nextIntroMs = this.successorIntroMs(successor);
    const maxSec = settings.get()?.crossfadeDuration ?? null;
    const secs = mix.crossSecondsFor(cur, next, { energyDelta, nextIntroMs, maxSec });
    if (secs == null) return;
    const existing = item.track.crossSec;
    item.track.crossSec = existing != null ? Math.min(existing, secs) : secs;
    this.log('mix', `pair blend ${item.track.crossSec}s: ${item.track.title} → ${successor.track.title}`
      + (existing != null && existing < secs ? ' (ending canvas kept)' : ''));
    return { nextIntroMs };
  }

  // Walk the upcoming queue and feed unsent items to Liquidsoap one at a time,
  // spaced out so the 1s file-poll doesn't miss any.
  //
  // Pair-aware hold (feature: pair-aware transitions — the #749 fix, see
  // drain-policy.ts): a track's annotate stamps control the transition at its
  // OWN end, so the tail item is held unsent until its successor is queued
  // behind it (any successor — an agent pick or a listener request equally: a
  // request arriving IS the successor arriving, so FIFO is never inverted by
  // draining around a held item). The watcher tick re-runs this as the clock
  // advances; past the hard deadline the item drains with track-intrinsic
  // stamps only.
  // A sent music/bed/silence handoff is already owned by the mixer. Never
  // interrupt it; only unsent automatic choices are subject to the live ceiling.
  private selectionShow(item: Pick<QueueItem, 'selectionShowAt'>) {
    // Re-resolve the forecast against LIVE settings, never a saved ceiling.
    // Once its date has passed, the actual current show owns the selection.
    const at = item.selectionShowAt;
    return typeof at === 'number' && Number.isFinite(at)
      ? settings.resolveActiveShow(new Date(Math.max(Date.now(), at)))
      : settings.resolveActiveShow();
  }

  selectionMaxSecFor(item: Pick<QueueItem, 'selectionShowAt'>): number | null {
    return settings.effectiveTrackLengthLimits(this.selectionShow(item)).selectionMaxSec;
  }

  // A row the mixer does not have yet and nothing has committed. A bed or pause
  // in the mixer commits the track behind it, and a published seam commits its
  // successor.
  private uncommittedUnsent(item: QueueItem, preparing: boolean): boolean {
    return !item.sent && !item.lengthPolicyCommitted && (preparing || (!item.bedded && item.pauseDelaySec == null));
  }

  // An automatic choice the mixer does not have yet.
  private droppableAutomatic(item: QueueItem, preparing: boolean): boolean {
    return !item.requestedBy && this.uncommittedUnsent(item, preparing);
  }

  aboveAutomaticCeiling(item: QueueItem, preparing = false): boolean {
    return !item.flow && this.droppableAutomatic(item, preparing)
      && aboveKnownTrackCeiling(item.track, this.selectionMaxSecFor(item));
  }

  // The clean show this unsent pick would air in and may not, or null. A pick is
  // judged when it is made, and a takeover, a live edit or a request landing
  // ahead of it can move what it airs in after that, so the drain judges it again
  // by the rule the pick cycle used, on today's forecast. selectionShowAt cannot
  // say this: it is the forecast that has gone stale.
  cleanShowHolding(item: QueueItem, preparing = false) {
    if (!this.droppableAutomatic(item, preparing) || !anyCleanShow(settings.get().shows)) return null;
    const show = this.showAiringIn(item);
    return heldBackFromShow(item.track, show) ? show : null;
  }

  // The show an unsent row would air in on today's forecast: the pick cycle's
  // own rule, so the show that owns most of the track's airtime.
  private showAiringIn(item: QueueItem) {
    const now = Date.now();
    const showAt = pickShowDate(now, this.airForecastSec(item), showBoundary.nextShowBoundaryMs(now, 6 * 3600));
    return showAt ? settings.resolveActiveShow(showAt) : this.selectionShow(item);
  }

  // The show that closes requests this unsent listener request would air in,
  // or null. POST /request refuses while one is on air, but a request queued
  // before it starts, or still being matched when it starts, would otherwise
  // air inside it, so the drain judges it again on today's forecast, by the
  // same rule as the clean show's hold. Operator pushes never count, and
  // neither does a row the mixer already has (util/requests-open.ts).
  closedShowHolding(item: QueueItem, preparing = false) {
    if (!queueEdit.isListenerRequest(item) || !this.uncommittedUnsent(item, preparing)) return null;
    if (!anyShowClosesRequests(settings.get().shows)) return null;
    const show = this.showAiringIn(item);
    return showClosesRequests(show) ? show : null;
  }

  // A row the drain must not hand to the mixer: an automatic pick above the
  // length ceiling or held by a clean show, or a listener request held by a
  // show that closes requests. Checked again just before each write.
  drainIneligible(item: QueueItem, preparing = false): boolean {
    return this.aboveAutomaticCeiling(item, preparing)
      || this.cleanShowHolding(item, preparing) != null
      || this.closedShowHolding(item, preparing) != null;
  }

  // Which mix the held pair ITEM → INCOMING gets first, on the clock now. Asked
  // by the background start and the drain, so neither can judge it another way.
  private beatsGoFirst(item: QueueItem, outgoing: Track, incoming: Track, outTrimEndSec: number | null): boolean {
    return stemBeatsGoFirst({
      blendSuits: () => this._stemBlendSuits(outgoing, incoming, { outTrimEndSec }),
      preferred: stemBeatsPreferred(),
      remainingSec: this.remainingUntilItemNeeded(item),
    });
  }

  private startBackgroundBeats(item: QueueItem, successor: QueueItem) {
    if (backgroundStartVeto({
      enabled: stemBeatsEnabled() && this.pairDrainActive(),
      sent: !!item.sent || !!successor.sent,
      ids: !!item.track.id && !!successor.track.id,
      already: this._backgroundBeats.has(item),
      successorIneligible: () => this.drainIneligible(successor),
      remainingSec: () => this.remainingUntilItemNeeded(item),
    }) != null) return;
    // A Hot Mix show plans this seam itself at the drain, so a clip made now
    // would be thrown away. If that plan is refused, the drain still renders
    // the pair there.
    if (hotMixOf(this.selectionShow(successor)) != null) return;
    const trim = silenceTrim.resolveSilenceTrim(item.track);
    const inTrim = silenceTrim.resolveSilenceTrim(successor.track);
    const maxDurationSec = item.requestedBy ? null : settings.effectiveTrackLengthLimits().playbackMaxSec;
    const durSec = knownDurationSec(item.track);
    if (stemBeatsSeamVeto({
      cappedExit: !!(maxDurationSec && durSec > maxDurationSec),
      incomingTrimmed: inTrim.cueInSec != null,
      boundaryCut: () => this.resolveBoundaryCut(item, durSec, trim, maxDurationSec, { quiet: true }) != null,
    }) != null) return;
    const adjacent = () => {
      const index = this.upcoming.indexOf(item);
      return this._backgroundBeats.get(item)?.successor === successor
        && index >= 0 && !item.sent && this.upcoming[index + 1] === successor;
    };
    const job = {
      successor,
      abandoned: false,
      leftToBlend: false,
      result: (async () => {
        // Resolve gains on a copy. The drain remains responsible for stamping
        // the actual track and deciding whether the seam can be published.
        const outgoing = { ...item.track };
        await this.applyLoudnessGain(outgoing);
        const beatsFirst = () => this.beatsGoFirst(item, outgoing, successor.track, trim.cueOutSec);
        await this.settleAbandonedBeats(item);
        // The clock now, not at push: a skip may have moved it meanwhile.
        const budget = stemBeatsEvidenceBudgetMs(this.remainingUntilItemNeeded(item));
        if (budget > 0 && adjacent()) {
          await prepareStemPairEvidence([outgoing, successor.track], Date.now() + budget, adjacent,
            (kind, message) => this.log(kind, message), beatsFirst);
        }
        if (!adjacent()) return null;
        if (!beatsFirst()) {
          // Still this pair's own job: adjacent() has just checked it.
          const own = this._backgroundBeats.get(item);
          if (own) own.leftToBlend = true;
          return null;
        }
        return this._renderStemBeats(outgoing, successor.track, this.remainingUntilItemNeeded(item),
          (kind, message) => this.log(kind, message), {
            occurrence: stemBeatsOccurrence(item, successor),
            pairStillAdjacent: adjacent, outTrimEndSec: trim.cueOutSec,
            outCueInSec: stemBeatsOutCueInSec(item, trim),
          });
      })(),
    };
    this._backgroundBeats.set(item, job);
    // Handle failures immediately, even if the drain never consumes the job.
    job.result = job.result.catch(error => {
      this.log('warn', `Background Stem Beats preparation failed: ${String(error)}`);
      return null;
    }).then(async result => {
      if (result && (job.abandoned || !adjacent())) {
        await this.removeStemRenderFiles(result);
        return null;
      }
      return result;
    });
  }

  // Wait for PROMISE while ENOUGH holds for the time left before ITEM airs,
  // read afresh every RUNWAY_POLL_MS. Null when the time ran out first; a
  // promise that has already settled is still taken.
  private async whileRunway<T>(
    item: QueueItem,
    promise: Promise<T>,
    enough: (remainingSec: number | null) => boolean,
  ): Promise<{ value: T } | null> {
    const settled = promise.then(value => ({ value }));
    for (;;) {
      const runway = enough(this.remainingUntilItemNeeded(item));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), runway ? RUNWAY_POLL_MS : 0); });
      const result = await Promise.race([settled, tick]);
      clearTimeout(timer);
      if (result) return result;
      if (!runway) return null;
    }
  }

  private abandonBackgroundBeats(item: QueueItem) {
    const job = this._backgroundBeats.get(item);
    if (!job) return;
    job.abandoned = true;
    this._backgroundBeats.delete(item);
    const settling = job.result.then(result => result && this.removeStemRenderFiles(result));
    this._settlingBeats.add(settling);
    void settling.finally(() => this._settlingBeats.delete(settling));
  }

  // RENDER for ITEM's pair, given up on once a skip waits for ITEM: null then,
  // and its files go when it lands. Nothing can stop the render itself.
  private async unlessSkipWaits<T extends NonNullable<QueueItem['stemBlend']>>(
    item: QueueItem, render: Promise<T | null>,
  ): Promise<T | null> {
    const settled = await this.whileRunway(item, render, () => !this.skipWaitsFor(item));
    if (settled) return settled.value;
    this.log('mix', `gave up the stem mix out of "${item.track.title}": a skip is waiting for it`);
    const settling = render.then(late => late && this.removeStemRenderFiles(late), () => {});
    this._settlingBeats.add(settling);
    void settling.finally(() => this._settlingBeats.delete(settling));
    return null;
  }

  // Before a new render for ITEM's pair: let any abandoned render settle first,
  // since one still running holds the analyzer slot and the stem extraction
  // and would get the new one refused. Bounded by the time left now
  // (abandonedRenderWaitable), so the new render keeps its minimum budget and
  // the drain is never made late; past that the render is tried anyway.
  private async settleAbandonedBeats(item: QueueItem): Promise<void> {
    if (!this._settlingBeats.size) return;
    await this.whileRunway(item, Promise.allSettled([...this._settlingBeats]), abandonedRenderWaitable);
  }

  private async removeStemRenderFiles(blend: NonNullable<QueueItem['stemBlend']>) {
    for (const file of [blend.clipPath, blend.entryPath, blend.leadPath]) {
      if (file) await unlink(file).catch(() => {});
    }
  }

  // A render is only a proposal until the outgoing URI is published. Its
  // successor has heard none of that head yet, so cancellation must restore it
  // without asking the mixer to remove a clip it has never received.
  async discardUnpublishedBlend(item: QueueItem): Promise<void> {
    // Cancelling the incoming half must also undo its unsent predecessor,
    // a background render for the pair included.
    const idx = this.upcoming.indexOf(item);
    const predecessor = idx > 0 ? this.upcoming[idx - 1] : null;
    this.abandonBackgroundBeats(item);
    if (predecessor) this.abandonBackgroundBeats(predecessor);
    if (item.stemSeam && predecessor?.stemBlend && !predecessor.sent) {
      await this.discardUnpublishedBlend(predecessor);
    }
    if (!item.stemBlend || item.sent) return;
    const prepared = this._preparedBlends.get(item);
    const successor = prepared?.successor ?? this.upcoming[this.upcoming.indexOf(item) + 1];
    const unpublished = item.stemBlend;
    const originalExit = prepared?.track ?? item.stemBlend.originalExit;
    delete item.stemBlend;
    delete item.cueOutSec;
    if (originalExit) {
      for (const key of STEM_BLEND_EXIT_KEYS) {
        delete item.track[key];
        Object.assign(item.track, key in originalExit ? { [key]: originalExit[key] } : {});
      }
    } else if (item.track.crossSec === stemBlend.CLIP_SEAM_CROSS_SEC) {
      // Older snapshots cannot restore the proposal's original exit. Let the
      // drain recompute intrinsic timing instead of keeping the clip's 0.3s.
      delete item.track.crossSec;
    }
    this._preparedBlends.delete(item);
    if (successor && !successor.sent) {
      this.clearClipEntry(successor);
    }
    await this.removeStemRenderFiles(unpublished);
  }

  // No rendered clip opens this row any more: it plays from its own start, and
  // nothing the mixer holds commits it, so the drain judges it again (the length
  // ceiling, a clean show, a show that closes requests).
  private clearClipEntry(item: QueueItem) {
    delete item.stemSeam;
    delete item.stemCueInSec;
    delete item.cueInSec;
    delete item.lengthPolicyCommitted;
  }

  async dropAboveCeiling(item: QueueItem): Promise<boolean> {
    const cleanShow = this.cleanShowHolding(item);
    const closedShow = cleanShow ? null : this.closedShowHolding(item);
    if (!cleanShow && !closedShow && !this.aboveAutomaticCeiling(item)) return false;
    this._lengthDropped.add(item);
    if (cleanShow) this.log('blocked', `${item.track.title} — ${item.track.artist} (unsent automatic pick held back: tagged explicit, clean show "${cleanShow.name}")`);
    else if (closedShow) this.log('blocked', `${item.track.title} — ${item.track.artist} (listener request for ${item.requestedBy} dropped: it would air during "${closedShow.name}", which closes requests)`);
    else this.log('length-skip', `${item.track.title} — ${item.track.artist} (unsent automatic track above current maximum)`);
    this._introRenders.invalidate(item);
    item.introScript = null;
    const wav = item.introWav;
    item.introWav = null;
    if (wav) await unlink(wav).catch(() => {});
    await this.removeUpcomingItem(item, cleanShow ? 'clean show' : closedShow ? 'requests closed' : 'length policy', { lockHeld: true });
    return true;
  }

  private async recoverSplitPublications() {
    for (const [index, item] of this.upcoming.entries()) {
      const blend = item.stemBlend;
      if (!blend?.splitPublicationPending || !blend.entryPath) continue;
      const next = this.upcoming[index + 1];
      const marker = await this.readNowPlayingFromDisk();
      const queued = existsSync(config.liquidsoap.queueFile)
        && (await readFile(config.liquidsoap.queueFile, 'utf8').catch(() => '')).includes(blend.entryPath);
      if (queued || marker?.filename === blend.entryPath || marker?.filename === blend.leadPath
          || await liquidsoapControl.hasPendingStemPart(blend.entryPath)) {
        item.sent = true;
        if (next?.track.id === blend.incomingTrackId && next) next.lengthPolicyCommitted = true;
      } else {
        await this.discardUnpublishedBlend(item);
      }
      delete blend.splitPublicationPending;
      await this.persistNow();
    }
  }

  async drainToLiquidsoap(force = false) {
    if (this._flowAdmission) return;
    this.invalidateObsoleteHostSpeech();
    if (this.senderBusy) {
      // A forced drain (the clip-as-track recovery) must not vanish into a
      // busy sender — a stem-blend render or a slow TTS engine can hold the
      // mutex for tens of seconds, and "force" promises never to hold.
      // Single-flight stays single: flag it and the in-flight drain re-runs
      // forced the moment it releases.
      if (force) this.pendingForceDrain = true;
      return;
    }
    this.senderBusy = true;
    try {
      this.noteNewStyleStandDown();
      await this.recoverSplitPublications();
      while (true) {
        // Do not overwrite the Flow handoff with its successor while the mixer
        // waits for existing speech to finish and starts the first member.
        const pendingFlow = this.upcoming.find(candidate => candidate.flow && candidate.sent);
        if (pendingFlow?.flow && this.current?.flow?.occurrenceId !== pendingFlow.flow.occurrenceId) break;
        // A successor also contributes audio to a rendered seam. Validate the
        // entire unsent queue, not only its head, before preparing linked work.
        for (const queued of [...this.upcoming]) await this.dropAboveCeiling(queued);
        await this.resettleMicHold();
        const item = this.upcoming.find(i => !i.sent);
        if (!item) break;
        if (await this.dropAboveCeiling(item)) continue;

        const idx = this.upcoming.indexOf(item);
        if (item.flow) {
          try {
            // Publish near the entry boundary, so waiting speech is not held for
            // minutes while unrelated queued music plays ahead of the Flow.
            if (idx !== 0) break;
            const mixer = await liquidsoapControl.flowPlaybackStatus().catch(() => null);
            if (!mixer) break;
            if (mixer.pending === item.flow.occurrenceId || mixer.playing === item.flow.occurrenceId
                || (item.flow.deliveryStartedAt && flowHandoffPresent(item.flow.occurrenceId))) {
              this.upcoming.filter(member => member.flow?.occurrenceId === item.flow!.occurrenceId)
                .forEach(member => { member.sent = true; member.flow!.handedAt = Date.now(); });
              await this.persistNow();
              continue;
            }
            if (item.flow.deliveryStartedAt) {
              // Delivery intent was durable before the handoff. If both mixer
              // and controller restarted, absence is ambiguous: never replay.
              const lost = item.flow;
              this.upcoming = this.upcoming.filter(member => member.flow?.occurrenceId !== lost.occurrenceId);
              expectFlowPlayback(!!this.current?.flow);
              await this.persistNow();
              await discardFlow(lost);
              this.log('error', `Sub/Flow “${lost.label}” delivery could not be confirmed; cancelled without replaying it.`);
              continue;
            }
            const remaining = this.remainingUntilItemAirs(item);
            if (!force && remaining != null && remaining > Number(settings.get().crossfadeDuration || 10) + 10) break;
            const members = this.upcoming.filter(candidate => candidate.flow?.occurrenceId === item.flow!.occurrenceId);
            const show = settings.resolveActiveShow(new Date(Date.now() + (remaining ?? 0) * 1000));
            const rejected = item.aiPicked ? this.automaticFlowRejection(item.flow, show, remaining == null ? null : Date.now() + (remaining + this.ownHiddenDelaySec(item)) * 1000) : null;
            if (rejected) this.log('picker', `Flow “${item.flow.label}” refused at delivery: ${rejected}`);
            if (rejected || members.length !== item.flow.members.length || item.flow.index !== 0 || !existsSync(item.flow.path)
                || members.some(member => blocklist.hitOf(member.track))) {
              this.upcoming = this.upcoming.filter(candidate => !members.includes(candidate));
              this.log('error', `Sub/Flow “${item.flow.label}” could not be delivered intact; cancelled the whole occurrence.`);
              expectFlowPlayback(!!this.current?.flow);
              await discardFlow(item.flow);
              this.persist();
              continue;
            }
            const uri = flowPlaybackUri(item.flow, Number(settings.get().crossfadeDuration) || 0);
            members.forEach(member => { member.flow!.deliveryStartedAt = Date.now(); });
            await this.persistNow();
            const written = await writeHandoff(config.liquidsoap.queueFile, uri, {
              maxWaitMs: 5000, beforeWrite: () => members.every(member => this.upcoming.includes(member) && !blocklist.hitOf(member.track))
                && (!item.aiPicked || !this.automaticFlowRejection(item.flow!,
                  settings.resolveActiveShow(new Date(Date.now() + (this.remainingUntilItemAirs(item) ?? 0) * 1000)),
                  this.remainingUntilItemAirs(item) == null ? null : Date.now() + (this.remainingUntilItemAirs(item)! + this.ownHiddenDelaySec(item)) * 1000)),
            });
            if (!written) {
              members.forEach(member => { delete member.flow!.deliveryStartedAt; });
              this.purgeBlocked();
              await this.persistNow();
              break;
            }
            members.forEach(member => { member.sent = true; member.flow!.handedAt = Date.now(); });
            await this.persistNow();
            continue;
          } catch (error) {
            this.log('error', `Sub/Flow delivery failed: ${error instanceof Error ? error.message : String(error)}`);
            break;
          }
        }
        const hasSuccessor = idx >= 0 && idx + 1 < this.upcoming.length;
        // The clock that governs THIS item's drain is the end of the track it
        // will FOLLOW — the on-air track extended past any sent-but-unaired
        // items ahead (remainingUntilItemAirs). Without the extension, the
        // freshly-picked next-NEXT item drained at every track boundary (the
        // on-air clock hit zero) and every other seam lost its pair stamps —
        // caught live in the first on-air smoke test.
        // `force` is the clip-as-track recovery path (onTrackStarted's guard):
        // never hold, but a known successor still earns its pair stamps.
        const action = force
          ? (hasSuccessor ? 'send-pair' : 'send-intrinsic')
          : drainAction({
              pairDrain: this.pairDrainActive(),
              hasSuccessor,
              // Measured to the seam into it: a hold past the instant the mixer
              // asks for it lets the coast into that seam.
              remainingSec: this.remainingUntilItemNeeded(item),
            });
        if (action === 'hold') break;

        // Render the track's intro/link WAV ahead of time but DON'T air it here
        // — airing now would play it over whatever's currently on-air, one (or
        // more) tracks before this one reaches the front of dj_queue (issue
        // #189). airIntro() writes it to the voice file when the track starts.
        // Skipped while the station voice is off: airIntro would only drop the
        // WAV (the script predates the flip), so the render is pure waste — and
        // if the switch comes back on before the track airs, airIntro renders
        // from the script itself.
        //
        // The render is BUDGETED against the same clock the drain verdict used
        // (#1409). The verdict only decides "send"; the music isn't committed
        // until the writeHandoff far below, and a slow local TTS engine can
        // burn the whole remaining runway right here — the seam then falls to
        // auto.m3u and this pick airs one track late. Music commitment is not
        // allowed to sit behind optional speech: past the budget the drain
        // moves on and airIntro renders from the script at air time.
        //
        // A deferred render also costs this link its bed — maybePushBed needs
        // a WAV to measure the line against, so it no-ops and a long link airs
        // over the song's intro under the light duck (pre-bed behaviour). That
        // is the accepted price of the trade: a naked link is a garnish lost,
        // a missed seam is the wrong track on air.
        if (item.introScript && !item.introWav && trackLineVoiceAllowed(item)) {
          // To the instant the mixer needs this track, not the end of the one
          // ahead: out of a Hot Mix seam that is a whole lead earlier.
          const budgetSec = introRenderBudgetSec(this.remainingUntilItemNeeded(item));
          if (budgetSec === 0) {
            this.log('mix', `Intro render deferred to air time — "${item.track.title}" airs too soon to render ahead`);
          } else {
            // Settle handlers are attached to the render promise ITSELF, not to
            // the race: a render that lands after the budget still reaches the
            // item (airIntro then finds a WAV instead of re-rendering), and a
            // late rejection can never surface as an unhandled rejection.
            // The tracker turns rejection into a result so a late failure can
            // never surface unhandled. startIntroRender snapshots the full
            // speech identity and owns mutation even after the drain stops waiting.
            const render = this.startIntroRender(item);
            // A skip that comes to wait for this row shortens the budget too.
            const result = render && ((await this.whileRunway(
              item,
              awaitIntroRender(render, budgetSec == null ? null : budgetSec * 1000),
              remaining => !this.skipWaitsFor(item) || introRenderBudgetSec(remaining) !== 0,
            ))?.value ?? { status: 'timed-out' as const });
            if (result?.status === 'timed-out') {
              this.log('mix', `Intro render ${budgetSec == null || this.skipWaitsFor(item) ? 'cut short by a skip' : `overran its ${Math.round(budgetSec)}s window`} — committing "${item.track.title}" now, voice follows at air time`);
            }
          }
        }

        this.invalidateObsoleteHostSpeech();

        // An operator cancel (removeUpcoming) may have spliced this item out
        // while we were awaiting the TTS render above — don't hand a removed
        // track to Liquidsoap.
        if (!this.upcoming.includes(item)) continue;
        if (await this.dropAboveCeiling(item)) continue;

        // DJ-mode mixing (features 1 & 2): shape the transition INTO this track
        // from its tempo/harmonic compatibility with the track it follows. The
        // predecessor is the item just ahead of it in the queue, else whatever
        // is on-air now. Both gated on the active persona's djMode and on both
        // tracks being analysed — a no-op otherwise, so non-DJ stations and
        // un-analysed libraries behave exactly as before.
        this.applyMixTransition(item);

        // Loudness normalisation (feature: LUFS gain) — applies to EVERY track,
        // not just DJ mode. Resolve the track's integrated loudness (ReplayGain
        // tag first by default — see applyLoudnessGain — else the measured
        // value from the item or a library lookup) and stash a clamped gain
        // offset toward the target; subsonic.getAnnotatedUri folds it into
        // liq_amplify. No loudness from any source → no liq_amplify → unity.
        await this.applyLoudnessGain(item.track);

        // Revalidate before linked handoffs. Once a bed/silence is published
        // the item is committed; boundary forecasting must count its delay.
        if (await this.dropAboveCeiling(item)) continue;
        // A live mic hold owns this seam outright: no pause-talk break, no bed.
        const micHoldInserted = await this.maybePushMicHold(item);
        const pauseTalkInserted = !micHoldInserted && await this.maybePushPauseTalk(item);
        if (!micHoldInserted && !pauseTalkInserted) await this.maybePushBed(item);
        if (await this.dropAboveCeiling(item)) continue;

        const lengthLimits = settings.effectiveTrackLengthLimits();
        const maxDurationSec = item.requestedBy ? null : lengthLimits.playbackMaxSec;
        const itemDurSec = knownDurationSec(item.track);
        const cappedExit = !!(maxDurationSec && itemDurSec > maxDurationSec);

        // Dead-air trim: cut the near-silent head/tail off this track so a bad
        // rip's leading blank doesn't air as silence. Resolved through the
        // policy module, never inlined — the auto.m3u rewrite asks the same
        // question and the two must not drift. Off / unmeasured → nulls, i.e.
        // no cue stamps and today's behaviour.
        //
        // Resolved HERE, above the stem-blend attempt, because the blend is
        // rendered FROM the two regions the trim can remove and has to be told.
        const trim = silenceTrim.resolveSilenceTrim(item.track);

        // Show-boundary fade (#1574): a show built on 20-30 minute material
        // picks one last track minutes before its slot ends and is still
        // playing deep into the next show, so the incoming presenter's opening
        // link airs over the outgoing show's music. Resolve the cut HERE, next
        // to the trim and above the stem-blend attempt, for the same two
        // reasons the trim is: it is one more "stop early" offset that folds
        // into the same arbitration below, and a rendered blend is mixed FROM
        // the tail this would remove, so the blend has to be told.
        const boundaryCut = this.resolveBoundaryCut(item, itemDurSec, trim, maxDurationSec);
        const boundaryCueSec = this.applyBoundaryStamps(item, boundaryCut);

        // Pair stamps for THIS item's own exit (the seam into its successor)
        // — only when the successor is known at annotate time. Resolved fresh
        // after the awaits above: an operator cancel during the TTS render
        // may have removed the successor, in which case the item just drains
        // with its intrinsic stamps.
        let successor: QueueItem | null = null;
        let pairTiming: ReturnType<typeof this.applyPairStamps>;
        if (action === 'send-pair') {
          successor = this.upcoming[this.upcoming.indexOf(item) + 1] ?? null;
          if (successor && !successor.flow) {
            pairTiming = this.applyPairStamps(item, successor);
            // DJ Hot Mix: only for a successor picked for a Hot Mix show, or
            // to clear a plan a re-pair left behind; every other seam skips
            // it whole, so the drain runs as it did without Hot Mix.
            if (hotMixOf(this.selectionShow(successor)) || item.mixOut || item.safeOut || successor.mixIn || successor.safeIn) {
              await this.planHotMixSeam(item, successor, {
                trim,
                endSecs: [itemDurSec || null, trim.cueOutSec, cappedExit ? maxDurationSec : null],
                boundaryCueSec,
              });
            }
            if (stemBeatsEnabled() && !item.mixOut && stemMixesAllowedIn(this.selectionShow(successor)) && item.track.id && successor.track.id
              && !cappedExit && boundaryCueSec == null) {
              try {
                const proposal = planStemBeatsPair(item.track.id, successor.track.id);
                if (proposal.outcome === 'ready') logEvent('stemBeats.pairPlanned', {
                  outgoingId: item.track.id, incomingId: successor.track.id, mode: proposal.tempo.mode,
                  clipSeconds: proposal.timing.clipFrames / proposal.timing.sampleRate,
                });
              } catch (err) {
                this.log('warn', `Stem Beats pair planning failed: ${(err as Error).message}`);
              }
            }
            // Stem-blend seam (feature: stem-blend transitions): with the
            // pair known, try to upgrade this seam to a pre-rendered blend.
            // Preparation is bounded by the drain clock; null → the plain
            // pair-aware crossfade just stamped above.
            try {
              // The render's window is the ahead-extended clock (time until
              // THIS item's predecessor ends) — recomputed HERE, not reused
              // from the hold decision above: the TTS await between them can
              // run tens of seconds on a slow engine, and a stale window
              // would let the render overrun the drain's hard fallback.
              // The incoming trim is a veto because the clip starts from the
              // successor's untrimmed head. A tail trim is checked against the
              // actual outgoing splice before extracting windows.
              const inTrim = silenceTrim.resolveSilenceTrim(successor.track);
              // A beat-matched Hot Mix seam owns this seam, and so does every
              // seam into a Hot Mix show without stem mixes: no clip is rendered
              // for it, and the render clocks are the mixer's need, not the air.
              const hotMixOwns = !!item.mixOut || !stemMixesAllowedIn(this.selectionShow(successor));
              const remainingSec = this.remainingUntilItemNeeded(item);
              const seamVeto = stemBeatsSeamVeto({
                cappedExit, boundaryCut: boundaryCueSec != null, incomingTrimmed: inTrim.cueInSec != null,
              });
              const canRenderStemBeats = !hotMixOwns && seamVeto == null;
              if (stemBeatsEnabled() && !hotMixOwns && seamVeto) {
                this.log('mix', `Stem Beats fallback: ${STEM_BEATS_SEAM_VETO_WORDS[seamVeto]}`);
              }
              const pairStillAdjacent = () => {
                const index = this.upcoming.indexOf(item);
                return index >= 0 && this.upcoming[index + 1] === successor
                  // A live mic's hold goes between them, so no clip may join them.
                  && this._micHold?.before !== successor && this._micHold?.after !== item;
              };
              // A skip waiting for ITEM leaves no time to make a mix out of it;
              // one already made is still used.
              const worthRendering = () => pairStillAdjacent() && !this.skipWaitsFor(item);
              // This is the ahead-of-air pair drain. Bound evidence prep
              // separately so the render keeps its own runway.
              const prepBudgetMs = stemBeatsEvidenceBudgetMs(remainingSec);
              const background = this._backgroundBeats.get(item);
              // An abandoned job has already left the map, so this is the job's own pair.
              const reusable = background?.successor === successor;
              if (background && (!reusable || !canRenderStemBeats)) this.abandonBackgroundBeats(item);
              // This pass renders the pair itself, so an abandoned render must
              // not be holding the analyzer when it starts.
              if (!reusable) await this.settleAbandonedBeats(item);
              if (!reusable && prepBudgetMs > 0 && !this.drainIneligible(successor)) {
                const { track: incoming } = successor;
                await prepareStemPairEvidence([item.track, incoming], Date.now() + prepBudgetMs,
                  worthRendering, (kind, message) => this.log(kind, message),
                  () => canRenderStemBeats && this.beatsGoFirst(item, item.track, incoming, trim.cueOutSec));
              }
              // A prepared Stem Beats render exists only for a pair that gets
              // Stem Beats first (stemBeatsGoFirst), so it is looked at first; a
              // second Stem Beats attempt never follows it. Whichever mix goes
              // first, the other is still tried if it fails with time left.
              let beatsTried = false;
              let beats: Awaited<ReturnType<typeof stemBeats.maybeRenderStemBeats>> = null;
              if (canRenderStemBeats && pairStillAdjacent() && reusable && background) {
                const settled = await this.whileRunway(item, background.result, preparedRenderWaitable);
                if (!settled) {
                  this.log('mix', `Stem Beats fallback: stopped waiting for the prepared render for ${item.track.title || item.track.id} → ${successor.track.title || successor.track.id}: too little time left before it airs`);
                  this.abandonBackgroundBeats(item);
                }
                beats = settled?.value ?? null;
                beatsTried = !background.leftToBlend;
                this._backgroundBeats.delete(item);
                if (beats) {
                  // Settings and evidence may have changed while the render ran.
                  const currentPlan = item.track.id && successor.track.id
                    ? this._planStemBeats(item.track.id, successor.track.id, stemBeatsOccurrence(item, successor)) : null;
                  const incomingGain = await loudness.resolveGainDb(successor.track) ?? 0;
                  const currentTrim = silenceTrim.resolveSilenceTrim(successor.track);
                  const currentOutTrim = silenceTrim.resolveSilenceTrim(item.track);
                  const veto = preparedRenderVeto(beats, {
                    enabled: stemBeatsEnabled() && this.pairDrainActive(),
                    adjacent: pairStillAdjacent(),
                    plan: currentPlan?.outcome === 'ready' ? currentPlan : null,
                    incomingTrimmed: currentTrim.cueInSec != null,
                    outCueInSec: stemBeatsOutCueInSec(item, currentOutTrim),
                    outTrimEndSec: currentOutTrim.cueOutSec,
                    gainsDb: [item.track.gainDb ?? 0, incomingGain],
                  });
                  if (veto) {
                    this.log('mix', `Stem Beats fallback: discarded the prepared render for ${item.track.title || item.track.id} → ${successor.track.title || successor.track.id}: ${PREPARED_RENDER_VETO_WORDS[veto]}`);
                    await this.removeStemRenderFiles(beats);
                    beats = null;
                  }
                }
              }
              const incoming = successor;
              const renderBeats = () => {
                beatsTried = true;
                return this.unlessSkipWaits(item, this._renderStemBeats(item.track, incoming.track, this.remainingUntilItemNeeded(item),
                  (kind, message) => this.log(kind, message), {
                    occurrence: stemBeatsOccurrence(item, incoming),
                    pairStillAdjacent: worthRendering,
                    outTrimEndSec: trim.cueOutSec,
                    outCueInSec: stemBeatsOutCueInSec(item, trim),
                  }));
              };
              // No background render to take: a queue recovered at a restart.
              if (!beats && !beatsTried && canRenderStemBeats && worthRendering() && stemBeatsPreferred()
                && this.beatsGoFirst(item, item.track, successor.track, trim.cueOutSec)) beats = await renderBeats();
              const regular = !hotMixOwns && !beats && worthRendering() ? await this.unlessSkipWaits(item, this._renderBlend(
                item.track, successor.track, this.remainingUntilItemNeeded(item), {
                  // A boundary cut is a capped exit as far as the blend is
                  // concerned — same veto, same reason: the clip describes a
                  // tail that will not air.
                  outCapped: cappedExit || boundaryCueSec != null,
                  outTrimEndSec: trim.cueOutSec,
                  inHeadTrimmed: inTrim.cueInSec != null,
                  pairStillAdjacent: worthRendering,
                  log: message => this.log('mix', message),
                },
              )) : null;
              if (!beats && !regular && !beatsTried && canRenderStemBeats && worthRendering()) beats = await renderBeats();
              const blend = beats ?? regular;
              if (blend && item.track.id && successor.track.id
                && pairStillAdjacent() && !this.drainIneligible(successor)) {
                const previousBlend = item.stemBlend;
                // A recovered proposal already stripped this track's exit.
                // Keep the FIRST snapshot across re-renders; legacy proposals
                // stay unknown so cancellation can discard their clip timing.
                const originalExit = this._preparedBlends.get(item)?.track
                  ?? (previousBlend ? previousBlend.originalExit : { ...item.track });
                this._preparedBlends.set(item, { successor, track: originalExit });
                // The rendered seam owns this ending: strip exit gestures
                // (their canvases would fight the clip) and cut tight into
                // the clip. Entry-side flags on ITEM are untouched — they
                // garnish the seam INTO it, which already aired its stamps.
                this.noteDrop(item.track, 'washout', 'stem-seam');
                this.noteDrop(item.track, 'loop', 'stem-seam');
                delete item.track.washout;
                delete item.track.washoutAuto;
                delete item.track.washoutDelay;
                delete item.track.loop;
                delete item.track.loopBar;
                item.track.crossSec = stemBlend.CLIP_SEAM_CROSS_SEC;
                item.stemBlend = { ...blend, kind: beats ? 'stem-beats' : 'stem-blend',
                  incomingTrackId: successor.track.id, originalExit: originalExit ? Object.fromEntries(
                  STEM_BLEND_EXIT_KEYS.filter(key => key in originalExit)
                    .map(key => [key, originalExit[key]]),
                ) : undefined };
                item.cueOutSec = blend.outCueSec;
                // A rendered blend is aligned audio: it replaces a safe transition.
                delete item.safeOut;
                delete successor.safeIn;
                successor.stemSeam = true;
                successor.stemCueInSec = blend.inCueSec;
                const label = beats ? 'Stem Beats' : 'Stem Blend';
                // The clip verifier's reading rides this line, log only
                // (#2636 step 1): nothing here acts on it.
                this.log('mix', `${label} armed: ${item.track.title} ✕ ${successor.track.title} (cut ${blend.outCueSec}s, cue-in ${blend.inCueSec}s, clip ${blend.clipSec}s) · ${clipQaSummary(blend.qa)}`,
                  { clipQa: blend.qa ?? null });
                // The same reading in the persistent event log, where the
                // distributions #2636's thresholds will be set from can be
                // read back (the booth log keeps its last 200 lines in memory).
                logEvent('stemBlend.clipQa', {
                  kind: item.stemBlend.kind,
                  outgoingId: item.track.id, incomingId: successor.track.id,
                  clipSeconds: blend.clipSec ?? null, measured: blend.qa != null, ...(blend.qa ?? {}),
                });
                if (previousBlend && previousBlend.clipPath !== blend.clipPath) {
                  await this.removeStemRenderFiles(previousBlend);
                }
              } else if (blend) {
                await this.removeStemRenderFiles(blend);
              }
            } catch (err) {
              this.log('error', `Stem blend failed (falling back to plain crossfade): ${(err as Error).message}`);
            }
          }
        }

        // A skip pressed while this row was being prepared: before its cue-in is
        // read, or it would start past an opening nobody heard.
        if (this.skipWaitsFor(item)) await this.takeBackClipForSkip();

        if (await this.dropAboveCeiling(item)) continue;

        // Record the effective early end for the pair-drain deadline math —
        // rides into `current` when the item airs (onTrackStarted spreads it).
        // Both early ends fold in: the length cap and the trimmed tail shorten
        // the track for the SAME reason as far as the seam clock is concerned,
        // and a deadline computed off the untrimmed length would hand over
        // late by exactly the silence we just cut.
        if (cappedExit) item.cueOutSec = Math.min(item.cueOutSec ?? Infinity, maxDurationSec!);
        if (trim.cueOutSec != null) item.cueOutSec = Math.min(item.cueOutSec ?? Infinity, trim.cueOutSec);
        if (boundaryCueSec != null) {
          item.cueOutSec = Math.min(item.cueOutSec ?? Infinity, boundaryCueSec);
        }
        // A Hot Mix seam cuts this track on a bar line, inside every early end
        // above (the plan was sized against them).
        if (item.mixOut) item.cueOutSec = Math.min(item.cueOutSec ?? Infinity, item.mixOut.outCueSec);
        // A safe transition cuts it one bar after the incoming bar line.
        if (item.safeOut) item.cueOutSec = Math.min(item.cueOutSec ?? Infinity, item.safeOut.outCueSec);
        // And the seam INTO it, while it stands, starts it on its downbeat.
        const mixInLive = this.liveMixIn(item);
        // Local file or stream, decided once for this handoff (#2222). The mount
        // proof reads one sample, so the mixer is asked about this pick's own
        // file, and anything but a timely yes streams: a local handoff gets no
        // resolve probe, so a file the mixer can't open would leave dj_queue
        // unseen and hold the slot until the reconcile sweep clears it, several
        // coast tracks later.
        const onMount = subsonic.getLocalPath(item.track);
        let localPath = await libraryMount.mixerReadablePath(onMount, mountCheckBudgetMs(this.remainingUntilItemNeeded(item)));
        if (onMount && !localPath) {
          this.log('mix', `"${item.track.title}" streams: the mixer did not confirm it can read ${onMount}`);
        }
        // Stem-seam cue points: the blend's cut on the way out, the clip's
        // hand-off on the way in (stamped when the INCOMING item drains).
        // Per-attempt identity for proto_subhttp's explicit completion signal.
        // A URL fragment carries it to Liquidsoap but is never sent to the
        // Navidrome origin by curl. Local-file handoffs never enter that
        // protocol, so do not poll a completion channel they cannot produce.
        item.resolveProbeId = localPath ? undefined : randomBytes(8).toString('hex');
        // A rendered blend's cut and the trimmed tail are both "stop early";
        // whichever comes first wins, exactly as getAnnotatedUri already
        // arbitrates those against the #447 cap. On the way in, the stem
        // seam's cue-in is DEEPER into the track than any leading silence (the
        // clip already played that head), so the later of the two is the one
        // that leaves no audio played twice.
        const cueInCandidates = positiveCues([item.stemSeam ? item.stemCueInSec : null, mixInLive?.inCueSec, this.liveSafeIn(item)?.inCueSec, trim.cueInSec]);
        item.cueInSec = cueInCandidates.length ? Math.max(...cueInCandidates) : undefined;
        // CUE-IN LANDING (#2003): Liquidsoap 2.4.x starts Y on the first codec
        // frame at or after its cue, up to ~93ms late, and at a clip -> Y seam
        // both sides are Y's own audio (a comb filter, or a flam). Probe how
        // late, once, and stamp it so the mixer delays Y by the same amount.
        // An MP3 with a LAME header lands early instead (#2077): the stamp is
        // negative and the mixer starts Y that much sooner.
        // Only for a stem seam whose cue-in IS the clip's hand-off; any
        // failure is fail-open (no stamp = the seam aligns on the cue as before).
        // Budgeted against the same clock as the intro render: the probe is a
        // garnish on the seam and must never eat the commit reserve.
        let clipCueLate: { cueSec: number; lateSec: number; seam: LandingSeam } | null = null;
        // A Hot Mix seam's incoming downbeat needs the same probe: its cue-in
        // landing a codec frame off is a flam against the outgoing beat (an
        // MP3 measured 24 ms early, a FLAC 48 ms late, both corrected by it).
        // So does a track leaving by a Hot Mix seam, whatever set its cue-in:
        // its cue_out counts from where the cue-in was asked, so a landing
        // moves its end, and the incoming downbeat with it (13 ms early, on
        // air). A Hot Mix seam whose landing stays unknown stands down to the
        // safe transition (settleUnknownLanding); dropping the seam into this
        // item moves its cue-in, so the new one is probed once more.
        for (let round = 0; round < 2; round++) {
          const seamCue: LandingSeam | null = item.stemSeam && item.stemCueInSec && item.cueInSec === item.stemCueInSec
            ? 'stem seam'
            : hotMixSeam.incomingStamps(this.liveMixIn(item), item.cueInSec, null).mixIn ? 'Hot Mix'
              : item.mixOut ? 'Hot Mix exit' : null;
          if (!seamCue || item.cueInSec == null) break;
          const cueSec = item.cueInSec;
          let source: string | null = null;
          try {
            // ffprobe runs here, in the controller, so the mixer's view of the
            // mount is no gate on it.
            source = subsonic.findLibraryFile(item.track) || (item.track.id ? subsonic.getRawStreamUrl(item.track.id) : null);
          } catch { /* no Subsonic config: no probe */ }
          const probeBudgetMs = cueProbeBudgetMs(this.remainingUntilItemNeeded(item), seamCue);
          const landing: cueLanding.CueLanding = !source
            ? { ok: false, codec: null, reason: 'no source' }
            : probeBudgetMs === 0
              ? { ok: false, codec: null, reason: 'airs too soon to probe' }
              : await cueLanding.probeCueLanding(source, cueSec, { timeoutMs: probeBudgetMs });
          if (landing.ok) {
            clipCueLate = { cueSec, lateSec: landing.lateSec, seam: seamCue };
            const ms = Math.abs(landing.lateSec * 1000).toFixed(1);
            if (seamCue === 'stem seam') {
              this.log('mix', landing.lateSec < 0
                ? `stem seam cue-in lands ${ms}ms early (${landing.codec}) — clip→Y lead lengthened`
                : `stem seam cue-in lands +${ms}ms late (${landing.codec}) — clip→Y lead shortened`);
            } else {
              this.hotMixLog(seamCue === 'Hot Mix exit'
                ? `${seamCue} cue-in lands ${landing.lateSec < 0 ? `${ms}ms early` : `+${ms}ms late`} (${landing.codec}) — "${item.track.title}" ends that much ${landing.lateSec < 0 ? 'early' : 'late'}, and the next downbeat moves with it`
                : landing.lateSec < 0
                  ? `${seamCue} cue-in lands ${ms}ms early (${landing.codec}) — the incoming side starts that much sooner`
                  : `${seamCue} cue-in lands +${ms}ms late (${landing.codec}) — the incoming side waits that much longer`);
            }
            break;
          }
          const why = `${landing.codec ?? 'n/a'}: ${landing.reason}`;
          if (unknownLandingAction(seamCue) === 'keep') {
            this.log('mix', `cue landing unknown (${why}) — clip→Y aligned on the stamped cue`);
            break;
          }
          const replanned = await this.settleUnknownLanding(item, seamCue, why, {
            trim, endSecs: [itemDurSec || null, trim.cueOutSec, cappedExit ? maxDurationSec : null], boundaryCueSec,
          });
          if (!replanned) break;
          // The cue-in without the dropped seam into it, for the exit's probe.
          const cues = positiveCues([item.stemSeam ? item.stemCueInSec : null, this.liveMixIn(item)?.inCueSec, this.liveSafeIn(item)?.inCueSec, trim.cueInSec]);
          item.cueInSec = cues.length ? Math.max(...cues) : undefined;
        }
        const uri = () => {
          const liveMax = item.requestedBy ? null : settings.effectiveTrackLengthLimits().playbackMaxSec;
          // The annotation and queue clock must resolve the same live cap. The
          // grid policy reads it here; the annotation below calls capCueOutSec
          // itself, as cap-cue-out.test pins for every capped writer.
          const durationCap = capCueOutSec(itemDurSec, liveMax);
          const earlyEnds = positiveCues([item.stemBlend?.outCueSec, item.mixOut?.outCueSec, item.safeOut?.outCueSec, trim.cueOutSec, boundaryCueSec,
            liveMax && itemDurSec > liveMax ? liveMax : null]);
          item.cueOutSec = earlyEnds.length ? Math.min(...earlyEnds) : undefined;
          item.gridExitBaselineSec = undefined;
          if (!liveMax && item.track.washoutAuto) {
            delete item.track.washout;
            delete item.track.washoutAuto;
            delete item.track.washoutDelay;
          }
          const liveMixIn = this.liveMixIn(item);
          const liveCueIns = positiveCues([item.stemSeam ? item.stemCueInSec : null, liveMixIn?.inCueSec, this.liveSafeIn(item)?.inCueSec, trim.cueInSec]);
          item.cueInSec = liveCueIns.length ? Math.max(...liveCueIns) : undefined;
          // The seam into it stands only while its planned downbeat is still
          // the start (no cue-in is a start at 0 s, hot-mix-seam.incomingStamps).
          // The landing measured for the cue-in that is still live, whichever
          // seam asked for it.
          const landedLate = clipCueLate && item.cueInSec === clipCueLate.cueSec ? clipCueLate.lateSec : null;
          const mixInNow = hotMixSeam.incomingStamps(liveMixIn, item.cueInSec,
            clipCueLate?.seam === 'stem seam' ? null : landedLate);
          // The write waited on the previous handoff: a restart or a lost proof
          // since the mixer said yes streams the pick, with a probe to chase.
          if (localPath && !libraryMount.libraryMountStands()) {
            localPath = null;
            item.resolveProbeId = randomBytes(8).toString('hex');
          }
          // Whole-track grid timing: grid-transition-policy.ts decides which
          // seams qualify and what they propose. The mixer uses it only after
          // its hash proof of the downloaded recording.
          // The facts are what the mixer will do, not what the pair blend
          // stamped: a pair handoff is a pair whether or not DJ mode sized its
          // blend, and the exit runs on the stamp the annotation writes (the
          // station crossfade when the track carries none, as for a track
          // with no BPM analysis). The grid needs neither.
          const pairedSuccessor = successor && !successor.flow && successor === this.upcoming[this.upcoming.indexOf(item) + 1]
            ? successor : null;
          const stationCrossSec = settings.get()?.crossfadeDuration ?? null;
          const gridVerdict = gridSeamDecision({
            streamed: !localPath,
            stemBlend: !!item.stemBlend,
            // Hot Mix stamps at either end: the planner owns that timing.
            hotMix: !!(item.mixOut || item.safeOut || liveMixIn || this.liveSafeIn(item)),
            showFade: !!item.track.showFade,
            durationCapSec: durationCap,
            boundaryCueSec: boundaryCueSec ?? null,
            cueOutSec: item.cueOutSec,
            cueInSec: item.cueInSec,
            crossSec: item.track.crossSec ?? stationCrossSec ?? undefined,
            maxCrossSec: stationCrossSec,
            washout: !!item.track.washout,
            washoutAuto: !!item.track.washoutAuto,
            loop: !!item.track.loop,
            successor: pairedSuccessor?.track ?? null,
            nextIntroMs: pairTiming?.nextIntroMs ?? (pairedSuccessor ? this.successorIntroMs(pairedSuccessor) : null),
            minPlaySec: { cap: settings.minTrackSeconds(), boundary: showBoundary.BOUNDARY_MIN_PLAY_SEC },
          }, () => cachedWholeBeatGrid(item.track.id));
          const gridDecision = gridVerdict.decision;
          const gridTransition = gridDecision?.transition;
          if (wholeBeatGridEnabled()) {
            this.log('mix', gridDecision
              ? `grid timing: ${gridDecision.transition.kind} ${gridDecision.transition.seconds.toFixed(3)}s proposed for "${item.track.title}"`
              : `grid timing: none for "${item.track.title}" (${gridVerdict.refusal})`);
          }
          if (gridDecision?.baselineSec != null) {
            // Reserve for the earlier end until the mixer reports its actual cue.
            item.gridExitBaselineSec = gridDecision.baselineSec;
            item.cueOutSec = gridDecision.transition.seconds;
          }
          // The seam forecast reads a shortened exit until the mixer says otherwise.
          item.gridCrossSec = gridDecision?.exitOverlapSec;
          return subsonic.getAnnotatedUri(item.track, {
            localPath,
            gridTransition,
            // The cap's cue only when this track actually runs past it — a stamp
            // past a short track's end defeats the crossfade (track-floor.ts).
            maxDurationSec: capCueOutSec(itemDurSec, liveMax),
            cueOutSec: earlyEnds.length ? Math.min(...earlyEnds) : null,
            cueInSec: item.cueInSec ?? null,
            resolveProbeId: item.resolveProbeId,
            clipLeadSec: item.stemBlend ? stemBlend.CLIP_SEAM_CROSS_SEC : null,
            // Only while the cue it was probed for is still the live one.
            clipCueLateSec: clipCueLate?.seam === 'stem seam' ? landedLate : null,
            ...hotMixAnnotation(item, mixInNow, landedLate),
          });
        };
        if (trim.cueInSec != null || trim.cueOutSec != null) {
          this.log('mix', `silence trimmed on "${item.track.title}"${trim.cueInSec != null ? ` head ${trim.cueInSec}s` : ''}${trim.cueOutSec != null ? ` tail from ${trim.cueOutSec}s` : ''}`);
        }
        // Queue-file writes wait longer than the default 1.5s: with a clip
        // following, two back-to-back writes are the norm and one missed
        // 1.0s poll must not overwrite an unconsumed handoff.
        const split = item.stemBlend;
        const splitPublishedWithTrack = !!(split?.leadPath && split.entryPath && successor);
        const handoffUri = () => {
          const trackUri = uri();
          if (!split?.leadPath || !split.entryPath || !successor) return trackUri;
          const cross = stemBlend.CLIP_SEAM_CROSS_SEC;
          return JSON.stringify([trackUri, subsonic.getClipUri(item.track, split.leadPath, cross, successor.track.id ?? undefined),
            subsonic.getClipUri(successor.track, split.entryPath, cross)]);
        };
        let written: boolean;
        try {
          if (splitPublishedWithTrack && split) {
            split.splitPublicationPending = true;
            await this.persistNow();
          }
          written = await writeHandoff(config.liquidsoap.queueFile, handoffUri, {
            maxWaitMs: 5000,
            beforeWrite: () => this.upcoming.includes(item)
              && !this.drainIneligible(item)
              && JSON.stringify(lengthLimits) === JSON.stringify(settings.effectiveTrackLengthLimits())
              && !(item.stemBlend && successor && (this.upcoming[this.upcoming.indexOf(item) + 1] !== successor || this.drainIneligible(successor))),
            onWritten: () => {
              // Publication is the ownership boundary, before another await
              // can change settings or an operator can cancel the seam.
              item.sent = true;
              if (item.stemBlend && successor) successor.lengthPolicyCommitted = true;
              this._preparedBlends.delete(item);
            },
          });
        } catch (err) {
          await this.discardUnpublishedBlend(item);
          throw err;
        }
        if (splitPublishedWithTrack && split) {
          delete split.splitPublicationPending;
          if (written) await this.persistNow();
        }
        if (!written) {
          await this.discardUnpublishedBlend(item);
          if (successor) await this.dropAboveCeiling(successor);
          await this.dropAboveCeiling(item);
          continue;
        }
        if (item.stemBlend && !splitPublishedWithTrack) {
          if (successor && this.upcoming.includes(successor)) {
            const clipUri = subsonic.getClipUri(successor.track, item.stemBlend.clipPath, stemBlend.CLIP_SEAM_CROSS_SEC);
            await writeHandoff(config.liquidsoap.queueFile, clipUri, { maxWaitMs: 5000 });
          } else {
            delete item.stemBlend;
            this.log('mix', `stem-blend successor cancelled mid-handoff — clip skipped; "${item.track.title}" exits early into a plain crossfade`);
          }
        }
        item.sent = true;
        this.persist();  // record the sent flag — these are now live in dj_queue
        // A live mic's hold that waited for this row to follow its clip.
        if (this._micHold?.after === item) {
          await this.pushMicHold().catch(err => this.log('error', `Live mic hold could not reach the mixer: ${(err as Error).message}`));
        }

        // `sent` means "handed over", NOT "playable": Liquidsoap drops a
        // request it cannot resolve, and nothing else tells the controller
        // (#1405). Probe dj_queue for this id and re-pick at once if the push
        // evaporated. Fire-and-forget — it sleeps between reads and must not
        // hold the sender mutex.
        void this.verifyPushResolved(item);

        // writeHandoff already waited for Liquidsoap's poll to consume the
        // file before returning, so no extra sleep needed here.
      }
    } finally {
      this.senderBusy = false;
      if (this.pendingForceDrain) {
        this.pendingForceDrain = false;
        void this.drainToLiquidsoap(true);
      }
    }
  }

  // Commit the queued pick to Liquidsoap before an operator skip (#1300 bug 6).
  // Under pair-aware drain the held pick isn't in dj_queue for most of a track's
  // runtime, so a bare telnet skip falls through to the randomized auto playlist
  // while the admin queue shows a different "next". Force-drain whatever is
  // held, then wait for the dj_queue_status probe to report a RESOLVED request
  // (a sent-but-still-downloading one loses the fallback race just the same),
  // bounded by SKIP_COMMIT_WAIT_MS. Past it the skip proceeds anyway — ending
  // THIS track is the operator's intent — and the caller reports the miss
  // honestly. Never throws: a skip must not fail on its safety net.
  //
  // A rendered blend waiting behind the track on air opens with that track's
  // own last bars, so a skip would land there: the song jumps ahead and plays
  // on. It is taken back first (takeBackClipForSkip). And for as long as this
  // waits, the track on air ends at the deadline (`_skipBy`), so a drain busy
  // rendering the mix AFTER the next track gives that up and sends it.
  async commitBeforeSkip(): Promise<{ pending: boolean; committed: boolean; waitedMs: number }> {
    const playingFlow = this.current?.flow?.occurrenceId;
    const successor = () => this.upcoming.find(item => !playingFlow || item.flow?.occurrenceId !== playingFlow);
    if (skipPrepAction(successor() ? 1 : 0) === 'skip-now') {
      return { pending: false, committed: false, waitedMs: 0 };
    }
    const deadline = Date.now() + SKIP_COMMIT_WAIT_MS;
    this._skipBy = deadline;
    try {
      return await this.commitNextBy(deadline, successor);
    } finally {
      // Two presses can overlap: only the newest clears its own mark.
      if (this._skipBy === deadline) this._skipBy = null;
    }
  }

  private async commitNextBy(deadline: number, successor: () => QueueItem | undefined): Promise<{ pending: boolean; committed: boolean; waitedMs: number }> {
    const t0 = Date.now();
    if (this.upcoming[0]?.stemSeam) {
      const outcome = await this.withSenderLock(async () => {
        await this.takeBackClipForSkip();
        this.pendingForceDrain = true;
      }, deadline - t0).catch((err: Error) => err);
      if (outcome) this.log('error', `skip: the rendered blend could not be taken back (${outcome instanceof Error ? outcome.message : outcome}), so it may air`);
    }
    // One forced kick covers every held item; a busy sender re-runs it forced
    // on release (pendingForceDrain), so the loop below only observes.
    void this.drainToLiquidsoap(true);
    let headSentAt: number | null = null;
    while (true) {
      const head = successor();
      if (!head) {
        // Everything aired or was cancelled while waiting — nothing left to
        // protect, the skip falls through honestly.
        return { pending: false, committed: false, waitedMs: Date.now() - t0 };
      }
      if (head.sent) {
        if (headSentAt == null) headSentAt = Date.now();
        const status = await liquidsoapControl.djQueueStatus();
        if (commitSatisfied({ headSent: true, queueStatus: status, sinceHeadSentMs: Date.now() - headSentAt })) {
          return { pending: true, committed: true, waitedMs: Date.now() - t0 };
        }
      }
      if (Date.now() + SKIP_POLL_INTERVAL_MS > deadline) break;
      await sleep(SKIP_POLL_INTERVAL_MS);
    }
    return { pending: true, committed: false, waitedMs: Date.now() - t0 };
  }

  // Under the sender lock: take the rendered blend into the next track back from
  // the mixer, so a skip starts that track from its top. Rows already sent come
  // back first, last one first, since the next track was sent with a cue-in past
  // the opening the clip plays; the drain sends them again. Nothing changes once
  // the mixer has taken the clip for air: it is the change under way then.
  private async takeBackClipForSkip(): Promise<void> {
    const next = this.upcoming[0];
    if (!next?.stemSeam || await this.clipLeftForAir(next)) return;
    if (next.sent) {
      for (const row of this.upcoming.filter(i => i.sent).reverse()) {
        const result = await this.takeBackForResend(row);
        if (result === 'ok') continue;
        this.log('error', `skip: "${row.track?.title}" stays in the mixer (${result}), so the rendered blend into "${next.track?.title}" does too`);
        return;
      }
      this.log('mix', `the rendered blend into "${next.track?.title}" was taken back: the track it leaves is being skipped`);
    } else if (!await this.takeBackClipInto(next, 'the track it leaves is being skipped')) {
      return;
    }
    // The track on air no longer leaves through it. The file goes with the
    // transitions sweep: its first part may be what is playing now.
    if (this.current?.stemBlend && this.current.stemBlend.incomingTrackId === next.track?.id) delete this.current.stemBlend;
    this.persist();
  }

  // The last text gate on every model-written spoken path: scheduled speech
  // (announce, announceExchange, announceAtNextTrack) and a pick's link or
  // request intro (push, cleanUnrenderedIntro). `text` is the line with the
  // caller's label off and not yet normalised, because stand-in-policy reads it
  // both before and after normalising and past any other label; the return is
  // the display form that airs. A stand-in line is dropped whole. An empty
  // return is the callers' existing "nothing to air" case, so a dropped feature
  // falls back exactly as a stood-down skill does. Operator text is exempt: a
  // raw /dj/say (`verbatim`) and a jingle's script, which the operator typed
  // (jingles.create from the Imaging page and onboarding).
  //
  // A line carrying a word from a writing system its speaker's language does
  // not use (util/script-leak-policy.ts) is dropped the same way, judged on the
  // display form against the speaker's languages (`persona`, else the on-air
  // one, the same resolution announce() makes) and the names the line may
  // carry (spokenNames, plus the caller's `names`; announce(),
  // announceAtNextTrack() and push() add whatever the line's writer was handed,
  // util/script-leak-sources.ts, so a name the writer accepted from its prompt
  // is accepted here too). The free-text writers have
  // already had their one retry (llm djText `speaker`); what reaches here
  // still leaking goes.
  //
  // `scriptChecked` skips that second judgement, and the off-air-presenter one
  // below, for a line this gate already passed (a queued intro push() judged
  // with its writer's names, which a later render no longer has); the stand-in
  // test still runs.
  //
  // A line naming another station presenter who is not on the air
  // (util/host-name-policy.ts via withoutWrongHost) is dropped the same way,
  // under its own reason: an ident once aired "with" the previous show's host
  // in the new host's voice. `cast` is the other voices of the exchange the
  // line belongs to, who are on the air for it; `handover` is the next-show
  // nod the line's prompt carried (host-name-guard.ts). It takes a word for a
  // supplied name only from `credits` (and the scene's tracks), never from
  // `names`: what a writer or a skill was handed can carry the previous host
  // in a recap, which is how the wrong ident got written in the first place.
  speakable(text: string, kind: string, opts: SpeakableOpts = {}): string {
    return this.speakableLine(text, kind, opts).text;
  }

  // speakable(), with why a non-empty line was dropped (null when it was not).
  speakableLine(text: string, kind: string, { verbatim = false, persona = null, names = [], scriptChecked = false, credits = [], cast = [], handover = undefined }: SpeakableOpts = {}): { text: string; dropped: SpeechDrop | null } {
    const token = verbatim ? null : standInToken(text);
    if (!token) {
      const shown = normalizeForDisplay(text);
      if (verbatim || scriptChecked) return { text: shown, dropped: null };
      const kept = this.withoutScriptLeak(shown, kind, { persona, names });
      if (!kept) return { text: kept, dropped: shown.trim() ? 'script-leak' : null };
      const onAir = this.withoutWrongHost(kept, kind, { persona, names: credits, cast, handover });
      return { text: onAir, dropped: onAir ? null : 'wrong-host' };
    }
    this.log('scheduler', `${kind}: dropped a stand-in line ("${token}") instead of airing it`);
    logEvent('speech.standInDropped', { kind, token });
    return { text: '', dropped: 'stand-in' };
  }

  // The names a spoken line may legitimately write in another script: the
  // station, the roster, every show, the weather place, and the tracks the
  // writers are handed (on air, queued with their requesters and back-announce
  // targets, recently played). `extra` is the caller's own (the pushed track).
  spokenNames(extra: readonly unknown[] = []): unknown[] {
    const s: any = settings.get();
    const out: unknown[] = [...extra, s?.station, s?.weather?.locationName, s?.weather?.onAirLocation];
    for (const p of Array.isArray(s?.personas) ? s.personas : []) out.push(p?.name);
    for (const sh of Array.isArray(s?.shows) ? s.shows : []) out.push(sh?.name, sh?.topic);
    out.push(...this.trackNames());
    return out;
  }

  // The tracks the writers are handed, with their requesters and back-announce
  // targets: on air, queued, recently played.
  trackNames(): unknown[] {
    const out: unknown[] = [];
    const track = (t: any) => (t ? [t.title, t.artist, t.album, t.albumArtist] : []);
    out.push(...track(this.current?.track), this.current?.requestedBy);
    for (const i of this.upcoming) out.push(...track(i.track), i.requestedBy, i.linkPrev?.title, i.linkPrev?.artist);
    for (const h of this.history.slice(0, 12)) out.push(...track(h.track));
    return out;
  }

  // The scene the off-air-presenter rule judges a line in (host-name-guard.ts,
  // registered below for the writer too). On the air: the roster's host and
  // guests, and the session's host (ahead of the grid after a look-ahead roll).
  // The next show's presenter is on the air when the line's prompt offered them
  // (host-name-guard.ts); `handover` is the live nod, for a caller that knows
  // no other. A line may carry the station, the weather place and the tracks
  // with their requesters; persona and show names are not offered here, since
  // they are what is judged.
  hostNameScene() {
    const s: any = settings.get();
    const personas = (Array.isArray(s?.personas) ? s.personas : []) as { id?: unknown; name?: unknown }[];
    const onAir: unknown[] = [];
    try {
      const roster: any = settings.getOnAirRoster();
      onAir.push(roster?.host?.id, ...(roster?.guests ?? []).map((g: any) => g?.id));
    } catch { /* the speaker and cast still count */ }
    onAir.push(session.getSession()?.persona?.id);
    let handover: PromptHandover = null;
    try { handover = previewedShowHandover(); } catch { /* no nod to allow */ }
    return { personas, onAir, handover, names: [s?.station, s?.weather?.locationName, s?.weather?.onAirLocation, ...this.trackNames()] };
  }

  // The nod the prompt of a queued line carried: a pick's link was written
  // from the context of its `selectionShowAt` (getFullContext(showAt)), so the
  // same function answers for the same moment. Unknown moment → undefined,
  // the live nod.
  promptHandoverAt(at: Date | number | null | undefined): PromptHandover | undefined {
    const ms = at instanceof Date ? at.getTime() : at;
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return undefined;
    try { return previewedShowHandover(new Date(ms)); } catch { return undefined; }
  }

  // `text` as it may air: '' when it names another station presenter who is
  // not on the air (util/host-name-policy.ts; logged once with the words that
  // named them, never the line), else `text`. The writer has had its one
  // retry. Callers pass verbatim (operator) text around this.
  withoutWrongHost(text: string, kind: string, { persona = null, names = [], cast = [], handover = undefined }: { persona?: Persona | null; names?: readonly unknown[]; cast?: readonly (Persona | null | undefined)[]; handover?: PromptHandover } = {}): string {
    if (!text) return text;
    const speaker = persona ?? settings.getEffectivePersona();
    const verdict = judgeHostNames(text, { speaker, kind, names, cast, handover });
    if (verdict.action === 'keep') return text;
    const said = verdict.named.map(n => n.said);
    this.log('scheduler', `${kind}: dropped a line by ${speaker?.name || 'the DJ'} naming another presenter who is not on air (${said.map(w => `"${w}"`).join(', ')}) instead of airing it`);
    logEvent('speech.wrongHostDropped', { kind, personaId: speaker?.id ?? null, named: verdict.named.map(n => n.personaId), said });
    return '';
  }

  // `text` as it may air: '' when it carries a foreign-script word (logged
  // once with the offending letters, never the line or the prompt), the line
  // with its look-alike letters folded into the word's own script when that
  // is all it carries (the policy's `fold`, logged once), else `text`.
  withoutScriptLeak(text: string, kind: string, { persona = null, names = [] }: { persona?: Persona | null; names?: readonly unknown[] } = {}): string {
    const languages = settings.personaLanguages(persona ?? settings.getEffectivePersona());
    const verdict = scriptLeakVerdict(text, { languages, names: this.spokenNames(names), surface: 'speech' });
    if (verdict.action === 'fold') {
      const folded = foldLabels(verdict.folds);
      this.log('scheduler', `${kind}: mended look-alike letters in a ${languages.primary} line (${folded.map((f) => `"${f}"`).join(', ')})`);
      logEvent('speech.scriptLeak', { kind, stage: 'gate', outcome: 'folded', language: languages.primary, folded });
      return verdict.text;
    }
    if (verdict.action !== 'drop') return text;
    const { leak } = verdict;
    this.log('scheduler', `${kind}: dropped a ${languages.primary} line carrying another writing system (${leak.runs.map((r) => `"${r}"`).join(', ')}) instead of airing it`);
    logEvent('speech.scriptLeakDropped', { kind, language: languages.primary, runs: leak.runs, scripts: leak.scripts });
    return '';
  }

  // Why an operator skip aimed at `expectId` must not land, or null when it may
  // (#2017). Reads now-playing.json from disk, not the watcher's copy (up to a
  // 1.5s tick old); a jingle through its own window (jingleWindow, widened to
  // the longest outgoing tail), a bed or break through interposedSince.
  // skip-policy decides, and says why the two are read differently. A marker
  // that cannot be read counts as nothing on air, so a lost marker costs the
  // old bare-skip behaviour, never a refusal; an unreadable now-playing
  // refuses, because it cannot confirm the one thing the caller asked for.
  async skipTargetRefusal(expectId: string): Promise<{ reason: SkipRefusalReason; onAirId: string | null } | null> {
    const np = await this.readNowPlayingFromDisk();
    const onAirId = typeof np?.subsonic_id === 'string' && np.subsonic_id ? np.subsonic_id : null;
    const fedAt = songFedAtMs(np);
    const now = Date.now();
    const jingle = jingleWindow(skipJingleCrossSec(settings.get()?.crossfadeDuration));
    const reason = targetedSkipRefusal({
      expectId,
      onAirId,
      jingleOnAir: jingleWaitMs(now, jingle.clearAtMs, jingle.windowMs) > 0,
      interposed: fedAt == null ? null : interposedSince(fedAt, now, SKIP_ORDERED_MARKERS),
    });
    return reason ? { reason, onAirId } : null;
  }

  // Speak something without queueing a track — hourly time checks, weather,
  // station IDs, auto-DJ links. Two Liquidsoap voice channels, picked by kind:
  //   - 'link' → intro.txt → intro_queue → LIGHT duck (talk-over feel: the song
  //              that just started stays audible under the voice)
  //   - else   → say.txt   → voice_queue → HEAVY duck (solo voice dominates)
  //
  // `opts.persona` overrides the on-air persona for THIS clip. `opts.meta`
  // merges into the session turn, e.g. tagging a handoff with its speaker.
  // `opts.clip` is audio already made (an operator's voice drop,
  // voice-drop.ts): it airs in place of a render of `text`, which is then only
  // what the booth shows.
  async announce(
    text,
    kind = 'announcement',
    { persona = null, meta = {}, pauseTalkEligible = false, sfx: selectedSfx = null, hostSpeech = null, noClockClaim = false, names = [], credits = [], clip = null, about = null }:
      { persona?: Persona | null; meta?: TurnMeta; pauseTalkEligible?: boolean; sfx?: string | null; hostSpeech?: HostSpeechStamp | null; noClockClaim?: boolean; names?: readonly unknown[]; credits?: readonly unknown[]; clip?: string | null; about?: TrackRef | null } = {},
  ): Promise<AnnounceOutcome> {
    // Single-voice paths leak the label too — a styled POST /dj/say came back as
    // "Iris : Bonsoir…" with one persona and one voice (#1707).
    //
    // Resolve the speaker the same way the voice will be: tts.personaFor()
    // falls back to settings.getEffectivePersona() when no persona is passed,
    // so stripping only on an explicit one left every caller that omits it
    // leaking the label — /dj/say among them. Reading a different source of
    // truth than _speak is what made the fix miss the very path that reported
    // the bug.
    const speaker = persona ?? settings.getEffectivePersona();
    const written = speaker?.name ? stripSpeakerLabel(text || '', [speaker.name]) : (text || '');
    const verbatim = meta?.verbatim === true;
    const { text: safeText, dropped } = this.speakableLine(written, kind, { verbatim, persona: speaker, names: [...names, ...writerSources(text)], credits });
    if (!safeText) {
      return {
        accepted: false, deferred: false, completed: Promise.resolve(false),
        ...(dropped ? { reason: dropped } : {}),
      };
    }
    if (hostSpeech && !session.isHostSpeechCurrent(hostSpeech)) {
      return { accepted: false, deferred: false, completed: Promise.resolve(false) };
    }
    if (suppressScheduledSpeechDuringHandoff(kind, session.handoffInProgress())) {
      this.log('scheduler', `Dropped ${kind} — the show handoff has already claimed this boundary`);
      return { accepted: false, deferred: false, completed: Promise.resolve(false) };
    }
    // Until its handoff the clip is invisible to the overlay's song reservation
    // (onQueued). Speech held for the next boundary cannot meet a song-opening
    // ID, so only immediate speech counts.
    const inFlight = currentTalkAir() === 'immediate';
    const operatorAsked = inOperatorPress();
    if (inFlight) this._talkInFlight++;
    try {
      const wavPath = clip ?? await this._speak(safeText, { kind, persona });
      if (hostSpeech && !session.isHostSpeechCurrent(hostSpeech)) {
        return { accepted: false, deferred: false, completed: Promise.resolve(false) };
      }
      if (suppressScheduledSpeechDuringHandoff(kind, session.handoffInProgress())) {
        this.log('scheduler', `Dropped ${kind} — the show handoff completed while it rendered`);
        return { accepted: false, deferred: false, completed: Promise.resolve(false) };
      }
      // An operator's press placed before a queued track (placed-line.ts):
      // the clip waits there instead of airing, and none of the timing below
      // applies to it.
      const placing = currentPlacement();
      if (placing) {
        const placed = await this.placeLines(placing, [{
          kind, text: safeText, persona, meta, wavPath,
          gainDb: clip ? 0 : voiceGainDb(kind, persona), sfx: selectedSfx,
          noClockClaim: noClockClaim || verbatim,
        }]);
        return { accepted: placed, deferred: true, completed: Promise.resolve(placed) };
      }
      const show = settings.resolveActiveShow();
      const pauseTalk = wantsPauseTalk({
        enabled: show?.pauseTalk === true,
        eligible: pauseTalkEligible,
        clipMs: speechDurationMs(wavPath, safeText),
        minSeconds: settings.get()?.pauseTalkMinSeconds,
      });
      // `djTalkOnlyBetweenTracks` (#1485 FR 5b): the talk tick wraps every fire
      // in a talk-air scope, so no flag is threaded and no call site can forget
      // it. Outside a scope (every manual trigger) the mode is 'immediate'.
      const placement = resolveTalkPlacement({ pauseTalk, talkAir: currentTalkAir() });
      if (placement !== 'immediate') {
        let settle!: (aired: boolean) => void;
        const completed = new Promise<boolean>(resolve => { settle = resolve; });
        const accepted = this.holdForNextTrack(kind, [{ text: safeText, wavPath, persona, meta }], {
          exchange: false,
          pauseTalk: placement === 'pause-talk',
          sfx: selectedSfx,
          onCompleted: settle,
          notBefore: kind === 'handoff' ? session.handoffBoundaryAt() : null,
          hostSpeech,
          noClockClaim,
          about,
        });
        if (!accepted) settle(false);
        if (accepted && placement === 'pause-talk') void this.drainToLiquidsoap();
        return { accepted, deferred: true, completed };
      }
      // A DJ's mic opened while this was written or rendered. Asked before the
      // press is claimed or a consumer hears of the clip, and again as it is
      // written, since the wait for the voice chain is long enough for one.
      const micAllows = () => !micYields(operatorAsked);
      const micRefused = () => {
        this.log('scheduler', `Dropped ${kind} — a DJ's live mic is on air`);
        return { accepted: false, deferred: false, completed: Promise.resolve(false) };
      };
      if (!micAllows()) return micRefused();
      // No bed here by construction — announce() speaks without queueing a
      // track, so there is nothing for maybePushBed to have bedded.
      const channel = voiceChannelFor(kind);
      const targetFile = channel === 'intro'
        ? config.liquidsoap.introFile
        : config.liquidsoap.sayFile;
      // An operator's say, segment or skill rides its first accepted line
      // (operator-lines.ts), and onSpoken writes the press when it airs.
      const seg: SegmentDesc = { kind, channel, text: safeText, meta: { ...meta, ...claimOperatorPress() }, persona };
      if (hostSpeech && !session.isHostSpeechCurrent(hostSpeech)) {
        return { accepted: false, deferred: false, completed: Promise.resolve(false) };
      }
      // A clip made elsewhere takes no engine or persona trim: a drop was
      // levelled (loudnorm) when it came in. Voice levelling (clip-level.ts)
      // leaves it alone too, since only tts.speak() measures a clip and an
      // unmeasured one trims 0, so it airs at the level it was imported at.
      const handoff = await this._airVoice(targetFile, wavPath, safeText, clip ? 0 : voiceGainDb(kind, persona), {
        onQueued: q => this.onQueued(q, seg),
        beforeWrite: () => (!hostSpeech || session.isHostSpeechCurrent(hostSpeech)) && micAllows(),
      });
      if (!handoff) return micAllows() ? { accepted: false, deferred: false, completed: Promise.resolve(false) } : micRefused();
      // Bookkeeping runs when the words reach the stream, not at handoff
      // (#1382). A mixer that writes no marker resolves immediately with a null
      // stamp, which is the old timing byte for byte.
      const completed = this.onSpoken(handoff, seg);
      if (selectedSfx) await this.playSfx(selectedSfx, { underVoice: true });
      return { accepted: true, deferred: false, completed };
    } catch (err) {
      this.log('error', `Announce failed: ${(err as Error).message}`);
      return { accepted: false, deferred: false, completed: Promise.resolve(false) };
    } finally {
      if (inFlight) this._talkInFlight--;
    }
  }

  // A scheduled fire spends most of its life writing the script, long before
  // announce() renders it. The talk tick wraps each immediate fire in this so
  // an overlay offered meanwhile sees speech is coming.
  async whileTalkInFlight<T>(fn: () => Promise<T>): Promise<T> {
    this._talkInFlight++;
    try {
      return await fn();
    } finally {
      this._talkInFlight--;
    }
  }

  // Everything a spoken segment owes once it is ON AIR, run from the one place
  // that knows when that happened (#1382).
  //
  // The four sites that air a segment (announce, announceExchange,
  // airPendingVoice, airIntro) all used to do this inline, immediately after the
  // handoff file was written — which is a poll, a queue and a duck ramp before
  // any of it is true. They also drifted: three published slightly different
  // webhook payloads for the same thing.
  //
  // `handoff.aired` resolves with the live-edge stamp from the mixer's marker,
  // or immediately with null on a station whose Liquidsoap doesn't write one —
  // in which case this is exactly the old timing and the old (unstamped) data.
  // It never rejects, so there is no path where a segment airs and the booth log
  // never hears about it.
  // The pre-air half of the same bookkeeping: announce that speech is COMING.
  // Passed to airVoice as a callback because the commitment happens inside it,
  // before the handoff this method's caller is awaiting has resolved — the
  // whole value of the event is that it lands early. Nothing is logged or
  // persisted here: this is a forecast, and the booth log records what aired.
  onQueued(q: QueuedVoice, { kind, channel, text, meta = {}, persona = null }: SegmentDesc) {
    // A jingle is one kind of event on air however it was placed (playJingle):
    // it is not DJ speech, so it reserves no song and publishes no voice.* event.
    if (kind === 'jingle') return;
    // Remember speech for the whole song, even after its handoff was consumed
    // or its clip finished. An optional ID never follows another voice on it.
    if (this._overlayBoundary) this._overlayBoundary.speech = true;
    try {
      const safeText = normalizeForDisplay(text);
      this._speechForecasts.set(q.voiceId, {
        voiceId: q.voiceId,
        expectedAt: new Date(Date.now() + q.estimatedAirInMs).toISOString(),
        durationMs: q.clipMs,
        text: safeText,
      });
      notifyQueued({
        voiceId: q.voiceId,
        kind,
        channel,
        text: safeText,
        durationMs: q.clipMs,
        estimatedAirInMs: q.estimatedAirInMs,
        personaId: persona?.id ?? (meta.personaId as string | undefined) ?? null,
        personaName: persona?.name ?? (meta.personaName as string | undefined) ?? null,
      });
    } catch (err) {
      this.log('error', `Queued-voice notify failed: ${(err as Error).message}`);
    }
  }

  deskSpeechStatus() {
    const now = Date.now();
    for (const [voiceId, forecast] of this._speechForecasts) {
      if (Date.parse(forecast.expectedAt) + forecast.durationMs + 90_000 < now) this._speechForecasts.delete(voiceId);
    }
    return {
      // Shows the Dash's Stop speech button.
      speechOnAir: speechStoppable(),
      speechForecasts: [...this._speechForecasts.values()],
      speechPreparing: this._talkInFlight > 0,
      preparedSpeech: this._speechForecasts.size > 0
        || this._pendingVoice?.clips.some(clip => existsSync(clip.wavPath)) === true
        || [this.current, ...this.upcoming].some(item => !!item && !item.introAired && !!item.introWav && existsSync(item.introWav)),
    };
  }

  async onSpoken(handoff: VoiceHandoff, {
    kind, channel, text, meta = {}, persona = null, logText = null, legacy = true,
    settlesHandoff = true,
  }: SegmentDesc): Promise<boolean> {
    const airedAt = await handoff.aired;
    this._speechForecasts.delete(handoff.voiceId);
    // Stopped before its first word, so there is nothing to book.
    if (handoff.dropped?.()) {
      if (kind === 'handoff') session.markHandoffAired();
      return false;
    }
    try {
      const safeText = normalizeForDisplay(text);
      const safeLogText = logText == null ? safeText : normalizeForDisplay(logText);
      this.log(kind, safeLogText);
      const logEntry = this.djLog[0];
      // A handoff remains merely QUEUED until Liquidsoap's live-edge marker
      // confirms that it reached listeners. A multi-line handoff settles on
      // its final line only.
      if (kind === 'handoff' && settlesHandoff) session.markHandoffAired();
      // The clip's length rides along so a player can tell when the words end
      // (the app's lock-screen "on the mic" window, #1848) — the same figure
      // notifySpoken publishes below.
      const durationMs = Number.isFinite(handoff.clipMs) && handoff.clipMs > 0
        ? Math.round(handoff.clipMs)
        : null;
      const turn = session.appendTurn({
        role: 'segment',
        kind,
        text: safeText,
        // Live-edge, so a LISTENER-facing consumer adds stream.bufferSeconds
        // (#1114). Absent when unmeasured, never zeroed.
        meta: {
          ...meta,
          ...(airedAt != null ? { airedAt: new Date(airedAt).toISOString() } : {}),
          ...(durationMs != null ? { durationMs } : {}),
        },
      });
      if (kind !== 'jingle') {
        this._spoken = { voiceId: handoff.voiceId, kind, airedAt, bookedAt: Date.now(), clipMs: handoff.clipMs, turn, logEntry };
      }
      // An operator's press this line carried, beside it and with its stamp.
      recordSpokenPress(meta, airedAt);
      // An overlay ID gets the booth line and session turn every jingle gets,
      // but, like a manual or rotate jingle, no voice.* or dj.say webhook: a
      // relay posting DJ speech would otherwise post the ID every N songs.
      if (kind !== 'jingle') {
        // The seam read's own list of what aired (seam-read.ts): the mixer's
        // marker keeps only the latest clip.
        noteSpokenClip({
          voiceId: handoff.voiceId,
          airedAt,
          channel,
          kind,
          personaName: persona?.name ?? (meta.personaName as string | undefined) ?? null,
          durationMs: handoff.clipMs,
        });
        notifySpoken({
          voiceId: handoff.voiceId,
          kind,
          channel,
          text: safeText,
          durationMs: handoff.clipMs,
          airedAt,
          legacy,
          personaId: persona?.id ?? (meta.personaId as string | undefined) ?? null,
          personaName: persona?.name ?? (meta.personaName as string | undefined) ?? null,
        });
      }
      return true;
    } catch (err) {
      this.log('error', `Post-air bookkeeping failed: ${(err as Error).message}`);
      return true;
    }
  }

  // Stop speech (#2759): the mixer fades out what is being said and drops the
  // rest of its segment, and the voice chain opens for whoever is next. The line
  // that was cut keeps its place in the booth, marked and with the length that
  // aired, and leaves the DJ's memory. A line it stopped before the first word
  // was never said, so onSpoken books nothing for it.
  // `stopped` says what the press ended: a line on air, a segment with nobody
  // talking at that moment, or nothing, an earlier press having got there first.
  async stopSpeech(): Promise<{ ok: true; stopped: 'line' | 'segment' | 'already' } | { ok: false; reason: StopSpeechRefusalReason }> {
    if (programmePaused()) return { ok: false, reason: 'programme-paused' };
    await speechHandoffLanded();
    const answer = await liquidsoapControl.stopSpeechOnAir();
    if (answer === 'paused') return { ok: false, reason: 'programme-paused' };
    if (answer === 'unsupported') return { ok: false, reason: 'mixer-too-old' };
    if (answer === 'busy') return { ok: true, stopped: 'already' };
    const betweenLines = answer === 'idle' && speechBetweenLines();
    if (answer === 'idle' && !betweenLines) return { ok: false, reason: 'no-speech' };
    if (answer === 'error') throw new Error('the mixer could not stop the speech');
    const now = Date.now();
    // The marker is polled, so a line that has just started may not be booked
    // yet. Read it now, and let onSpoken book it before its hold is given up.
    pollVoiceMarker();
    await new Promise(resolve => setImmediate(resolve));
    endSpeechHold();
    const line = this._spoken;
    const startedAt = line ? line.airedAt ?? line.bookedAt : 0;
    const midLine = !!line && now < startedAt + line.clipMs;
    if (line && midLine) {
      const heardMs = line.airedAt != null ? Math.max(0, now - line.airedAt) : null;
      if (line.turn) session.cutSpokenTurn(line.turn, heardMs);
      if (line.logEntry) line.logEntry.message += ' (cut short by the operator)';
      if (heardMs != null) cutSpokenClip(line.voiceId, heardMs);
      notifyCut(line.voiceId, now);
    }
    // A handoff's later lines are not coming, and it would hold back every other
    // segment until they did.
    if (line?.kind === 'handoff' && (betweenLines || midLine)) session.markHandoffAired();
    this._spoken = null;
    this.log('scheduler', 'speech stopped by operator');
    return { ok: true, stopped: midLine ? 'line' : 'segment' };
  }

  // Air a short multi-voice exchange (guest-show banter): every line renders
  // to a WAV FIRST — all-or-nothing, so a TTS failure can't strand half a
  // conversation on air. `djBehaviour.holdDuckBetweenSpeakers` then picks how
  // the clips are delivered, and the two shapes are the point of the setting.
  //
  // On (and once the mixer writes voice markers, see batchExchangeDelivery):
  // ONE batch on the serialized say.txt voice chain. Each line keeps its own
  // gain, speaker and air marker; what the batch changes is that line N+1's
  // handoff is written as soon as line N is consumed, not when line N finishes
  // playing. The mixer's voice queue therefore never empties, so its duck stays
  // down for the whole conversation, and a continuation line skips the silent
  // lead-in (airVoiceExchange says when it keeps it): what is left between two
  // speakers is the clips' own padding.
  //
  // Off (the default): one handoff per line, each waiting for the previous
  // line's playback hold. The queue drains between speakers, the music ramps
  // up and back down, and every exchange carries that pump — the established
  // delivery, and what a station hears on an upgrade.
  //
  // Each line is booth-logged speaker-prefixed and appended to the session
  // tagged with its speaker, so windowMessages names a guest's words as theirs.
  async announceExchange(lines: { persona: Persona; text: string }[], kind = 'banter', opts: { castNames?: readonly string[]; pauseTalkEligible?: boolean } = {}): Promise<boolean> {
    return (await this.deliverExchange(lines, kind, opts)).accepted;
  }

  // announceExchange with the cause of a refusal, for the callers that word it
  // (skills/_agent.ts). 'boundary-taken' = the exchange lost the boundary it
  // was placed at: the show handoff claimed it, or another segment is already
  // waiting there (holdForNextTrack). That is a stand-down, not a failure to
  // render, and a caller must not report it as one.
  //
  // `pauseTalkEligible` is announce()'s opt-in, for the same callers: only the
  // two co-hosted skill call sites pass it (#2435). On a pauseTalk show an
  // exchange whose rendered lines together clear pauseTalkMinSeconds then waits
  // for the next boundary and airs inside a silent break, every line batched
  // (onPauseTalkStarted). Banter, programme beats and handoffs never pass it.
  async deliverExchange(
    lines: { persona: Persona; text: string }[],
    kind = 'banter',
    { castNames = [], pauseTalkEligible = false, about = null }: { castNames?: readonly string[]; pauseTalkEligible?: boolean; about?: TrackRef | null } = {},
  ): Promise<ExchangeOutcome> {
    if (suppressScheduledSpeechDuringHandoff(kind, session.handoffInProgress())) {
      this.log('scheduler', `Dropped ${kind} exchange — the show handoff has already claimed this boundary`);
      return { accepted: false, reason: 'boundary-taken' };
    }
    const rendered: { persona: Persona; text: string; wavPath: string }[] = [];
    // The whole cast, not just the line's own speaker: a model that prefixes a
    // label picks any name on the call sheet, including the one it is replying to.
    const knownNames = [...castNames, ...lines.map(l => l.persona?.name).filter(Boolean) as string[]];
    try {
      // Each clip owns its speaker's gain, attribution and live-edge marker.
      // Conversational batching must preserve those before it can air here.
      for (const l of lines) {
        const text = this.speakable(stripSpeakerLabel(l.text || '', knownNames), kind, { persona: l.persona, cast: lines.map(c => c.persona) });
        if (!text) continue;
        const wavPath = await this._speak(text, { kind, persona: l.persona });
        rendered.push({ ...l, text, wavPath });
      }
    } catch (err) {
      this.log('error', `Exchange render failed: ${(err as Error).message}`);
      return { accepted: false };
    }
    if (!rendered.length) return { accepted: false };
    // Placed before a queued track (placed-line.ts): every line waits there,
    // in order, as one press.
    const placing = currentPlacement();
    if (placing) {
      const placed = await this.placeLines(placing, rendered.map(l => {
        const seg = exchangeSegment(l, kind);
        return {
          kind, text: l.text, persona: l.persona, meta: seg.meta, wavPath: l.wavPath,
          gainDb: voiceGainDb(kind, l.persona), logText: seg.logText, legacy: seg.legacy, noClockClaim: false,
        };
      }));
      return { accepted: placed };
    }
    // The threshold is the whole conversation's: a two-voice bulletin is one
    // segment to the listener, however its lines split.
    const pauseTalk = wantsPauseTalk({
      enabled: settings.resolveActiveShow()?.pauseTalk === true,
      eligible: pauseTalkEligible,
      // Laid out as the break's batch airs it (exchangeWindowMs), so the bar is
      // the conversation's length on air, not a lead-in and a tail per line.
      clipMs: exchangeWindowMs(rendered),
      minSeconds: settings.get()?.pauseTalkMinSeconds,
    });
    const placement = resolveTalkPlacement({ pauseTalk, talkAir: currentTalkAir() });
    if (placement === 'pause-talk') {
      const held = this.holdForNextTrack(
        kind,
        rendered.map(l => ({ text: l.text, wavPath: l.wavPath, persona: l.persona, meta: {} })),
        { exchange: true, pauseTalk: true, about },
      );
      if (!held) return { accepted: false, reason: 'boundary-taken' };
      void this.drainToLiquidsoap();
      return { accepted: true };
    }
    // Deferred as one segment, not as N: the exchange keeps its order and its
    // all-or-nothing rendering, and the boundary hears the whole conversation.
    if (placement === 'next-track') {
      const held = this.holdForNextTrack(
        kind,
        rendered.map((l, index) => ({
          text: l.text,
          wavPath: l.wavPath,
          persona: l.persona,
          meta: {},
          settlesHandoff: kind === 'handoff' ? index === rendered.length - 1 : undefined,
        })),
        { exchange: true, notBefore: kind === 'handoff' ? session.handoffBoundaryAt() : null, about },
      );
      // rendered is non-empty, so a refusal here is the boundary: a clip
      // already waiting, or a committed pause-and-talk break.
      return held ? { accepted: true } : { accepted: false, reason: 'boundary-taken' };
    }
    // As announce(): a mic that opened meanwhile takes the air. Whatever line
    // has not reached the mixer by then stays unsaid.
    const operatorAsked = inOperatorPress();
    const micAllows = () => !micYields(operatorAsked);
    const micRefused = (): ExchangeOutcome => {
      this.log('scheduler', `Dropped ${kind} exchange — a DJ's live mic is on air`);
      return { accepted: false, reason: 'boundary-taken' };
    };
    if (!micAllows()) return micRefused();
    const segs: SegmentDesc[] = rendered.map((l, index) => ({
      ...exchangeSegment(l, kind),
      settlesHandoff: kind === 'handoff' ? index === rendered.length - 1 : undefined,
    }));
    // An operator's segment or skill rides the exchange's first line.
    segs[0].meta = { ...segs[0].meta, ...claimOperatorPress() };
    if (!batchExchangeDelivery()) {
      const segment = speechSegment(rendered.length);
      let handedOver = 0;
      for (const [index, l] of rendered.entries()) {
        if (segment.stopped) break;
        if (suppressScheduledSpeechDuringHandoff(kind, session.handoffInProgress())) {
          this.log('scheduler', `Dropped ${kind} exchange — the show handoff completed while it rendered`);
          return { accepted: false, reason: 'boundary-taken' };
        }
        try {
          const handoff = await this._airVoice(config.liquidsoap.sayFile, l.wavPath, l.text, voiceGainDb(kind, l.persona), {
            onQueued: q => this.onQueued(q, segs[index]),
            beforeWrite: micAllows,
            segment,
          });
          if (!handoff && segment.stopped) break;
          if (!handoff) return micRefused();
          handedOver = index + 1;
          this.onSpoken(handoff, segs[index]);
        } catch (err) {
          this.log('error', `Exchange line failed to air: ${(err as Error).message}`);
        }
      }
      webhooks.notify('dj.say', {
        text: (segment.stopped ? rendered.slice(0, handedOver) : rendered).map(l => `${l.persona?.name || 'DJ'}: ${l.text}`).join('\n'),
        kind,
      });
      return { accepted: true };
    }
    // The handoff can claim the boundary while the exchange is being rendered;
    // this is the check the per-line loop made before its first handoff. It
    // runs again inside the batch for the lines that follow.
    if (suppressScheduledSpeechDuringHandoff(kind, session.handoffInProgress())) {
      this.log('scheduler', `Dropped ${kind} exchange — the show handoff completed while it rendered`);
      return { accepted: false, reason: 'boundary-taken' };
    }
    let droppedForHandoff = false;
    let droppedForMic = false;
    const segment = speechSegment(rendered.length);
    let handoffs: (VoiceHandoff | null)[];
    try {
      handoffs = await this._airExchange(
        config.liquidsoap.sayFile,
        rendered.map((l, index) => ({
          wavPath: l.wavPath,
          text: l.text,
          gainDb: voiceGainDb(kind, l.persona),
          onQueued: q => this.onQueued(q, segs[index]),
        })),
        {
          // The handoff can claim the boundary while the exchange is being
          // written out; the lines that already landed still air and log.
          beforeWrite: () => {
            if (!micAllows()) {
              droppedForMic = true;
              return false;
            }
            if (!suppressScheduledSpeechDuringHandoff(kind, session.handoffInProgress())) return true;
            if (!droppedForHandoff) {
              droppedForHandoff = true;
              this.log('scheduler', `Dropped ${kind} exchange — the show handoff completed while it rendered`);
            }
            return false;
          },
          onWriteError: err => this.log('error', `Exchange line failed to air: ${(err as Error).message}`),
          segment,
        },
      );
    } catch (err) {
      this.log('error', `Exchange failed to air: ${(err as Error).message}`);
      return { accepted: false };
    }
    for (const [index, handoff] of handoffs.entries()) {
      if (handoff) this.onSpoken(handoff, segs[index]);
    }
    if (droppedForMic) return micRefused();
    if (droppedForHandoff) return { accepted: false, reason: 'boundary-taken' };
    // One webhook for the whole exchange — per-line events would read as five
    // separate segments to a Discord pipe.
    webhooks.notify('dj.say', {
      text: (segment.stopped ? rendered.filter((_, i) => handoffs[i]) : rendered).map(l => `${l.persona?.name || 'DJ'}: ${l.text}`).join('\n'),
      kind,
    });
    return { accepted: true };
  }

  // Defer a spoken segment to the NEXT track boundary. Used for station idents:
  // unlike the hourly time check they have no real-time constraint, so ducking
  // the current song mid-vocal at an arbitrary minute is pure loss, where at a
  // transition the same ident lands like real radio. The WAV renders NOW (TTS
  // latency off the air path) and onTrackStarted airs it via the light-duck
  // intro channel.
  //
  // The ident is the row that has always deferred; with
  // `djTalkOnlyBetweenTracks` on (#1485 FR 5b) every scheduled segment reaches
  // the same slot, through announce()/announceExchange() rather than through
  // here. All bookkeeping (djLog → recap/opener anti-repeat, session turn,
  // webhook) happens at AIR time, so the DJ's memory reflects what reached the
  // stream, not what was merely scheduled.
  async announceAtNextTrack(text, kind = 'announcement', { persona = null, meta = {}, daypart = null, hostSpeech = null, noClockClaim = false, names = [] }: { persona?: Persona | null; meta?: TurnMeta; daypart?: string | null; hostSpeech?: HostSpeechStamp | null; noClockClaim?: boolean; names?: readonly unknown[] } = {}) {
    // Scheduled segments reach _speak through here too, so they need the same
    // guard as announce(): a label the model prefixed would otherwise be read
    // aloud. Same speaker resolution, for the same reason.
    const scheduledSpeaker = persona ?? settings.getEffectivePersona();
    const safeText = this.speakable(
      scheduledSpeaker?.name ? stripSpeakerLabel(text || '', [scheduledSpeaker.name]) : (text || ''),
      kind,
      { verbatim: meta?.verbatim === true, persona: scheduledSpeaker, names: [...names, ...writerSources(text)] },
    );
    if (!safeText) return false;
    if (hostSpeech && !session.isHostSpeechCurrent(hostSpeech)) return false;
    if (suppressScheduledSpeechDuringHandoff(kind, session.handoffInProgress())) {
      this.log('scheduler', `Dropped ${kind} — the show handoff has already claimed this boundary`);
      return false;
    }
    try {
      const wavPath = await this._speak(safeText, { kind, persona });
      if (hostSpeech && !session.isHostSpeechCurrent(hostSpeech)) return false;
      if (suppressScheduledSpeechDuringHandoff(kind, session.handoffInProgress())) {
        this.log('scheduler', `Dropped ${kind} — the show handoff completed while it rendered`);
        return false;
      }
      return this.holdForNextTrack(kind, [{ text: safeText, wavPath, persona, meta }], { exchange: false, daypart, hostSpeech, noClockClaim });
    } catch (err) {
      this.log('error', `Deferred announce failed: ${(err as Error).message}`);
      return false;
    }
  }

  // Take the one deferred slot. The three ways in — an ident's explicit
  // announceAtNextTrack, and announce()/announceExchange() under a 'next-track'
  // talk-air scope — differ only in what they hand over, so the slot is claimed
  // in exactly one place.
  //
  // The DAYPART STAMP is applied here rather than by each caller, so every
  // deferred segment carries the guard and not just the ident that needed it
  // first: a clip that waits across a daypart boundary is dropped at air rather
  // than reading yesterday's part of the day. A caller that already computed
  // the stamp (runStationId, which offers the daypart to the model) passes it;
  // `noClockClaim` (a verbatim persona ident: operator words, no daypart was
  // offered) keeps null, and everything else gets the live one. `null` means
  // the clip made no clock claim the guard could refuse — that is what stationIdDaypartStamp returns
  // with the station clock off, and it fails open on purpose.
  //
  // Replacing an unaired segment is still the rule for the ident path this
  // started as (a fresh ident supersedes a stale one). With
  // djTalkOnlyBetweenTracks on it should never happen for scheduled speech:
  // the talk-slot planner holds every row while a clip is waiting, precisely so
  // a second scheduled segment is never WRITTEN, let alone dropped on the floor
  // here. A cron fire has no row and so no hold (#2259), which is why the rule
  // is also enforced here rather than trusted to the planner — for scoped
  // (scheduled) speech only; a manual trigger still supersedes. It is logged
  // where it does, because a segment paid for in tokens and TTS and then
  // silently deleted is exactly the failure that hold exists to prevent.
  holdForNextTrack(
    kind: string,
    clips: PendingVoice['clips'],
    {
      exchange = false,
      daypart,
      noClockClaim = false,
      pauseTalk = false,
      sfx: selectedSfx = null,
      onCompleted,
      notBefore = null,
      hostSpeech = null,
      about = null,
    }: {
      exchange?: boolean;
      daypart?: string | null;
      noClockClaim?: boolean;
      pauseTalk?: boolean;
      sfx?: string | null;
      onCompleted?: (aired: boolean) => void;
      notBefore?: number | null;
      hostSpeech?: HostSpeechStamp | null;
      about?: TrackRef | null;
    } = {},
  ): boolean {
    if (!clips.length) return false;
    const superseded = this._pendingVoice;
    // Once the silence handoff has an id it is a committed music-timeline
    // request, not a cancellable forecast. Replacing it would leave a real gap
    // with no matching voice (or release the wrong clip), so the break keeps
    // the slot and this offer is DECLINED — the talk planner should not have
    // offered the minute at all (it sees the hold through pendingVoiceTalk),
    // and the row it belongs to retries inside its own window. Bounded, so a
    // silence that never reaches the mixer cannot pin the slot: past the arm
    // limit the break disarms and this offer is taken normally.
    if (superseded?.pauseId && !pauseTalkArmExpired(superseded.pauseArmedAt, Date.now())) {
      this.log('scheduler', `Declined ${kind} — a pause-and-talk break is committed to this boundary`);
      return false;
    }
    // The one-boundary rule for scheduled speech when every segment is placed
    // between tracks: a clip already waiting keeps the slot. See
    // mayReplacePendingTalk for what may still take it. SCHEDULED only: the
    // talk-air scope is what marks it (a slot-table fire or a cron fire), and a
    // manual trigger runs outside any scope, so a Run now that reaches here (a
    // pause-and-talk show) keeps newer-wins and is never declined after the
    // model and TTS have already run.
    if (superseded && talkOnlyBetweenTracks() && inTalkAirScope()
        && !mayReplacePendingTalk(kind, { kind: superseded.kind, queuedAt: superseded.t }, Date.now())) {
      this.log('scheduler', `Declined ${kind} — ${superseded.kind} is already waiting for the next track boundary`);
      return false;
    }
    // An operator's say, segment or skill rides the first held clip, and
    // onSpoken writes the press when that clip airs (operator-lines.ts).
    const press = claimOperatorPress();
    if (Object.keys(press).length) clips = [{ ...clips[0], meta: { ...clips[0].meta, ...press } }, ...clips.slice(1)];
    this._pendingVoice = {
      kind,
      clips,
      daypart: noClockClaim ? null : daypart ?? stationIdDaypartStamp(getClockContext().spokenDaypart, speakClockAllowed()),
      exchange,
      t: Date.now(),
      pauseTalk,
      sfx: selectedSfx,
      onCompleted,
      notBefore,
      hostSpeech,
      about,
    };
    if (kind === 'handoff' && notBefore != null) {
      this.armHandoffBoundaryFallback(this._pendingVoice);
    }
    if (kind === 'handoff' || superseded?.kind === 'handoff') this.persist();
    if (superseded) {
      superseded.onCompleted?.(false);
      this.log('scheduler',
        `Dropped pending ${superseded.kind} — a ${kind} took the next track boundary instead`);
    }
    this.log('scheduler', `Holding ${kind} for the next track boundary${pauseTalk ? ' as a pause-and-talk break' : ''}`);
    return true;
  }

  // Put a silent, annotated item immediately ahead of the next track. The
  // marker it produces is what releases the actual clip through say.txt; the
  // spoken audio never rides the music path and therefore keeps mic_chain,
  // edge fades, voice-playing timestamps and ordinary post-air bookkeeping.
  async maybePushPauseTalk(item: QueueItem) {
    const p = this._pendingVoice;
    if (!p?.pauseTalk) return false;
    if (p.pauseId) {
      if (p.pauseTrackKey !== pauseTrackKey(item)) return false;
      item.pauseDelaySec = p.pauseDelaySec ?? 0;
      return true;
    }
    // The break airs after whichever track plays ahead of `item`. A segment
    // about another track can't take it (#2756): it keeps ducked boundary
    // delivery, where airPendingVoice airs it at the change out of its own
    // track or drops it there. Decided before the silence is committed, which
    // nothing can take back.
    const index = this.upcoming.indexOf(item);
    const ahead = index > 0 ? this.upcoming[index - 1]!.track : this.current?.track ?? null;
    if (trackLineOutOfPlace(p.about, ahead)) {
      p.pauseTalk = false;
      this.log('scheduler', `Pause-and-talk ${p.kind} falling back to ducked boundary speech — the break would follow a later track than the one it is about`);
      return false;
    }
    // Its silence can't be taken back, so none is armed for a change that may
    // come under an open talk-over: the segment waits for the next push.
    if (this.micOverMayMeet(item)) return false;
    // A listener request owns this seam, and a stem blend has already consumed
    // the next track's head. Both fall back to the existing boundary delivery.
    if (item.requestedBy || item.stemSeam) {
      p.pauseTalk = false;
      this.log('scheduler', `Pause-and-talk ${p.kind} falling back to ducked boundary speech — ${item.requestedBy ? 'listener request' : 'stem blend'} owns this seam`);
      return false;
    }
    const clips = p.clips.filter(c => existsSync(c.wavPath));
    if (!clips.length) {
      this.dropPendingVoice('its pause-and-talk clip was reaped before the boundary');
      return false;
    }
    // One clip, or every line of an exchange (#2435): a conversation missing a
    // line would release with a hole in it, so it keeps its ducked delivery,
    // which airs whatever survives.
    if (p.exchange ? clips.length !== p.clips.length : (p.clips.length !== 1 || clips.length !== 1)) {
      p.pauseTalk = false;
      this.log('scheduler', p.exchange
        ? `Pause-and-talk ${p.kind} falling back to ducked boundary speech — a line of the exchange was reaped before the boundary`
        : `Pause-and-talk ${p.kind} falling back to ducked boundary speech — only a single-speaker segment can own a break`);
      return false;
    }
    const pauseId = randomBytes(8).toString('hex');
    // One clip is speechDurationMs; an exchange is its batch's layout (#2435).
    const voiceWindowMs = exchangeWindowMs(clips);
    // The predecessor's crossfade is mixed over the HEAD of this silence, so it
    // is budgeted into the silence and paid back as the release delay. The
    // station setting rather than the outgoing track's own stamp: `cross` reads
    // that stamp off a track already handed to the mixer, and every stamp the
    // controller writes is capped at this figure (music/mix.ts), so the setting
    // is the safe upper bound. Over-estimating costs a little extra silence,
    // which is the recoverable direction.
    const incomingCrossMs = Math.max(0, (settings.get()?.crossfadeDuration ?? 0) * 1000);
    const path = `${PAUSE_TALK_DIR}/${pauseId}.wav`;
    try {
      // Claim before the first await: scheduler/manual work may run while a
      // file is generated, but it may not replace a committed break.
      p.pauseId = pauseId;
      p.pauseArmedAt = Date.now();
      p.pauseIncomingCrossMs = incomingCrossMs;
      const pauseSilenceMs = silenceDurationMs({ voiceWindowMs, incomingCrossMs });
      p.pauseSilenceMs = pauseSilenceMs;
      p.pauseTrackKey = pauseTrackKey(item);
      p.pauseDelaySec = pauseTimelineDelayMs({ silenceMs: pauseSilenceMs, incomingCrossMs }) / 1000;
      // These are entry gestures for the track seam. The silent item replaces
      // that seam, so letting one survive would apply a track transition to
      // silence (or, worse, to the voice break) instead of its intended song.
      if (item.track.sweep || item.track.blend || item.track.dissolve || item.track.chop) {
        const kind = item.track.sweep ? 'sweep' : item.track.blend ? 'blend' : item.track.dissolve ? 'dissolve' : 'chop';
        for (const k of ENTRY_EFFECTS) this.noteDrop(item.track, k, 'pause-talk');
        delete item.track.sweep;
        delete item.track.blend;
        delete item.track.dissolve;
        delete item.track.chop;
        delete item.track.chopPeriod;
        this.log('mix', `${kind} dropped (a pause-and-talk break replaced the transition it was validated for)`);
      }
      if (item.transitionSfx) delete item.transitionSfx;
      await writeSilentWav(path, pauseSilenceMs);
      // This must reach durable state before next.txt can hand the silence to
      // the mixer. queue.json's ordinary 500ms debounce is too late here.
      await writePauseTalkCommit(p);
      const uri = `annotate:subwave_kind="pause-talk",subwave_pause_id="${pauseId}",liq_cross_duration="${PAUSE_TALK_EXIT_CROSS_SEC.toFixed(2)}":${path}`;
      const written = await writeHandoff(config.liquidsoap.queueFile, uri, { maxWaitMs: 5000, beforeWrite: () => !this.drainIneligible(item) });
      if (!written) throw new Error('automatic track became ineligible');
      item.pauseDelaySec = p.pauseDelaySec;
      this.log('scheduler', `Pause-and-talk break armed for ${p.kind} (${Math.round(voiceWindowMs / 1000)}s voice window)`);
      return true;
    } catch (err) {
      // The silence may already be on disk. disarmPauseTalk unlinks it, so a
      // failed handoff leaves nothing behind for the hourly sweep to carry.
      delete item.pauseDelaySec;
      this.disarmPauseTalk(p, `handoff failed: ${(err as Error).message}`);
      return false;
    }
  }

  // The minimal description of a segment already rendered and waiting for the
  // next track boundary, or null. Talk that has NOT aired yet is invisible to
  // getLastTalkBreakAt(), while the enqueue time lets the talk scheduler respect
  // both that in-flight talk and the queue's finite validity window (#1419,
  // #1500, #1539). Queue remains the owner of eventual stale dropping.
  pendingVoiceTalk(): PendingTalk | null {
    const p = this._pendingVoice;
    return p ? { kind: p.kind, queuedAt: p.t } : null;
  }

  // Discard a scheduled-but-unaired deferred segment. A mic-pass supersedes an
  // ident: sign-off + greeting name the station, the outgoing show and the
  // incoming one, so an ident in front of it is three spoken segments in a row
  // saying overlapping things. The next cron fire schedules a fresh ident.
  dropPendingVoice(reason: string) {
    const p = this._pendingVoice;
    if (!p) return;
    // A committed pause-and-talk break is not a forecast that can be revised
    // away: the mixer already holds a silence item sized for THIS clip, and
    // dropping the clip leaves that gap on air as dead air — the exact failure
    // the feature exists to remove. onPauseTalkStarted owns the segment until
    // the silence airs or the arm expires.
    if (p.pauseId && !pauseTalkArmExpired(p.pauseArmedAt, Date.now())) {
      this.log('scheduler', `Retained pending ${p.kind} (${reason}) — its pause-and-talk silence is already with the mixer`);
      return;
    }
    this._pendingVoice = null;
    if (p.kind === 'handoff') {
      if (this._handoffBoundaryTimer) clearTimeout(this._handoffBoundaryTimer);
      this._handoffBoundaryTimer = null;
      session.markHandoffAired();
      this.persist();
    }
    p.onCompleted?.(false);
    if (p.pauseId) void discardPauseTalkCommit();
    this.log('scheduler', `Dropped pending ${p.kind} — ${reason}`);
  }

  // Give up on a committed break and fall back to ordinary ducked delivery.
  // The clip is KEPT: the whole fallback story is that a pause-and-talk failure
  // costs the break, never the segment.
  disarmPauseTalk(p: PendingVoice, reason: string) {
    const path = p.pauseId ? `${PAUSE_TALK_DIR}/${p.pauseId}.wav` : null;
    p.pauseTalk = false;
    delete p.pauseId;
    delete p.pauseArmedAt;
    delete p.pauseIncomingCrossMs;
    delete p.pauseSilenceMs;
    delete p.pauseTrackKey;
    delete p.pauseDelaySec;
    delete p.pauseReleasing;
    delete p.pauseAcknowledgedAt;
    if (path) void discardSilentWav(path);
    void discardPauseTalkCommit();
    this.log('scheduler', `Pause-and-talk break disarmed for ${p.kind} — ${reason}; falling back to ducked boundary speech`);
  }

  // Index in `upcoming` of the item Liquidsoap is reporting, or -1. subsonic_id
  // first (reliable), title+artist for items predating the id annotation.
  // Shared by onTrackStarted and airPendingVoice, which must look at the SAME
  // incoming item, without a second matcher drifting out of step with this one.
  matchUpcomingIndex(np: NowPlaying | null): number {
    if (!np) return -1;
    let idx = -1;
    if (np.subsonic_id) {
      idx = this.upcoming.findIndex(u => u.track.id && u.track.id === np.subsonic_id);
    }
    if (idx < 0) {
      idx = this.upcoming.findIndex(
        u => u.track.title === np.title && (u.track.artist || '') === (np.artist || '')
      );
    }
    return idx;
  }

  // Air the boundary-deferred segment, if one is pending. Called from
  // onTrackStarted the moment a new track starts — but NOT at every boundary:
  // one that already carries the track's own link/intro belongs to that line
  // alone (#1258), and the ident holds for the next one instead.
  // The prompt context bakes in the local clock, so a clip that waited past
  // PENDING_VOICE_MAX_AGE_MS (a long mix, a stream stall, a long run of
  // link-carrying boundaries) is dropped rather than aired with a stale time
  // reference — the next cron fire replaces it.
  async airPendingVoice(np: NowPlaying | null = null) {
    // A COMMITTED pause-and-talk break owns its segment outright, and this
    // method must not touch it — not to air it, and not to drop it.
    //
    // The window is real: a pair drain (drain-policy.ts) sends two items, so
    // the silence can be armed ahead of item N while item N-1 is still
    // sent-but-unaired, and N-1's start lands here. Airing the clip ducked over
    // N-1 would then leave the silence to play as a 20-90s hole with nothing in
    // it — dead air, and long enough to read as a broken stream. The release is
    // onPauseTalkStarted's, triggered by the mixer's own marker.
    //
    // Bounded so a silence that never reaches the mixer cannot pin the one
    // pending slot: past the arm limit the break disarms and the clip falls
    // through to ordinary ducked delivery below.
    const committed = this._pendingVoice;
    if (committed?.pauseId) {
      if (!pauseTalkArmExpired(committed.pauseArmedAt, Date.now())) return;
      this.disarmPauseTalk(committed, 'its silence never reached the mixer');
    }
    if (session.handoffInProgress() && this._pendingVoice?.kind !== 'handoff') {
      this.dropPendingVoice('the show handoff has already claimed this boundary');
      return;
    }
    // A mic-pass pending from an earlier roll takes this boundary. The
    // same-tick case (the roll happens later in onTrackStarted) is caught by
    // the matching dropPendingVoice call over there.
    if (session.pendingHandoff()) {
      this.dropPendingVoice('the show handoff covers this boundary');
      return;
    }
    const p = this._pendingVoice;
    if (!p) return;
    if (p.hostSpeech && !session.isHostSpeechCurrent(p.hostSpeech)) {
      this.dropPendingVoice('the active show host changed before air');
      return;
    }
    // A segment about one track airs only at the change out of it (#2756):
    // having waited past it, it would back-announce an older song, and it only
    // gets older, so it is dropped rather than held. `current` is still the
    // track that just ended, since onTrackStarted rolls history after this
    // call's synchronous part. Asked before the holds below, which would carry
    // it on to a later change.
    const outOfPlace = trackLineOutOfPlace(p.about, this.current?.track ?? null);
    if (outOfPlace) {
      this.dropPendingVoice(outOfPlace);
      return;
    }
    if (p.notBefore != null && Date.now() < p.notBefore) {
      this.log('scheduler', `Holding ${p.kind} — the show boundary has not arrived`);
      return;
    }
    // Staleness first: a clip too old to air is dropped outright rather than
    // held again below, so a busy stretch can't keep re-deferring a dead ident.
    if (pendingVoiceStale(p.t, Date.now())) {
      this.dropPendingVoice('waited too long for a track boundary');
      return;
    }
    // A daypart offered at generation can cross its boundary while the WAV
    // waits here (for example, an ident written at 17:45 airing after 18:00).
    // The rendered words cannot be corrected, so apply the same fail-silent
    // trade as the pick-link clock drift guard. No stamp means the ident was
    // written with no permitted clock claim and remains eligible.
    const liveDaypart = getClockContext().spokenDaypart;
    if (stationIdDaypartDrifted(p.daypart, liveDaypart)) {
      this.dropPendingVoice(`daypart changed from "${p.daypart}" to "${liveDaypart}" before air`);
      return;
    }
    // A DJ is on the mic: the segment keeps its slot for the next boundary,
    // bounded by the staleness check above.
    const operatorAsked = p.clips.some(c => !!c.meta?.[OPERATOR_PRESS_META]);
    if (micYields(operatorAsked)) {
      this.log('scheduler', `Holding ${p.kind} — a DJ's live mic is on air`);
      return;
    }
    // A wanted break with no silence armed (#2440). Breaks are armed only when
    // the next track is pushed (maybePushPauseTalk), so a segment held after
    // that track was already sent reaches its start unarmed; airing it here
    // would put the whole segment ducked over the song's head. Keep the slot
    // for the next push to arm, and nudge the drain in case a pick is waiting.
    // Bounded (pause-talk.ts): past it the break is given up out loud and the
    // clip falls through to ordinary boundary delivery below. A segment about
    // a track never holds (#2756): the check above has just shown that track
    // is the one ending, so this change is the only one it may air at.
    if (p.pauseTalk && !p.pauseId) {
      if (unarmedBreakAtBoundary(p.pauseUnarmedBoundaries, { aboutEndingTrack: !!p.about }) === 'hold') {
        p.pauseUnarmedBoundaries = (p.pauseUnarmedBoundaries ?? 0) + 1;
        this.log('scheduler',
          `Holding ${p.kind} — its pause-and-talk break has no silence ahead of this track yet; the next pushed track can arm it`);
        void this.drainToLiquidsoap();
        return;
      }
      p.pauseTalk = false;
      this.log('scheduler', p.about
        ? `Pause-and-talk ${p.kind} falling back to ducked boundary speech — it is about the track that just ended, and a later break would follow a later one`
        : `Pause-and-talk ${p.kind} falling back to ducked boundary speech — no track was pushed to arm its silence`);
    }
    // This boundary already speaks. The track's own line is tied to THIS song
    // and can't be moved; the ident is generic, so it keeps its slot and takes
    // the next boundary — with a whole track of music in between, which is the
    // entire point. Nothing is regenerated: the rendered WAV just waits.
    // voiceAllowed/wavExists cover airIntro's own drop paths — a boundary whose
    // line airIntro will drop (voice switch off, WAV reaped with no script) is
    // silent, so holding for it would trade one voice for none. Both checks are
    // synchronous, keeping the decision ahead of this function's first await.
    const incoming = this.upcoming[this.matchUpcomingIndex(np)] || null;
    if (boundaryCarriesTrackVoice(incoming, this.current?.track || null, {
      voiceAllowed: trackLineVoiceAllowed(incoming),
      wavExists: path => existsSync(path),
      nowMs: Date.now(),
    })) {
      this.log('scheduler',
        `Holding ${p.kind} — the track's own ${KIND_LABEL[incoming!.introKind || 'dj-speak'] || 'intro'} takes this boundary`);
      return;
    }
    // Vocal-aware timing (#1622 FR 5a). This clip lands on the HEAD of the
    // track that just started, on the light-duck intro channel — the same
    // runway a pick's link is trimmed against by enforceIntroBudget, and until
    // now the one placement that was never asked about it. A clip that would
    // still be talking when the singer comes in keeps its slot and takes the
    // NEXT boundary, exactly as the busy-boundary hold above does: nothing is
    // regenerated, nothing is dropped here, and the existing staleness check at
    // the top of this method is what bounds the wait. Why the lever is timing
    // rather than a trim, and why a long segment is deliberately unaffected,
    // are in broadcast/vocal-runway.ts.
    //
    // `incoming` carries the queued item when this boundary is one of ours; an
    // auto.m3u track never enters `upcoming`, so fall back to the id `np`
    // reports — the measurement is a library read either way, and an
    // unidentifiable track resolves to "unknown", which airs.
    // A show handoff is time-critical: its own notBefore gate above preserves
    // the true boundary, then it owns the first eligible seam. It must not be
    // turned into an implicit spacer-track policy by waiting for a vocal-safe
    // opening. Ordinary scheduled speech retains the vocal-runway protection.
    if (p.kind !== 'handoff') {
      const runwayTrack = incoming?.track ?? (np?.subsonic_id ? { id: np.subsonic_id } : null);
      const runwayMs = vocalRunwayMs(runwayTrack);
      // The whole segment, not the first clip: an exchange is deferred as ONE
      // segment and airs back-to-back, so what has to fit the runway is the sum.
      // speechDurationMs (clip + lead-in + duck tail) is the same figure the bed
      // decision budgets a link at, so the two agree about one clip.
      const clipMs = p.clips.reduce((sum, c) => sum + speechDurationMs(c.wavPath, c.text), 0);
      if (!segmentFitsRunway(clipMs, runwayMs)) {
        this.log('scheduler',
          // runwayMs is necessarily finite here — null (unknown) and Infinity
          // (instrumental) both fit, so only a measured onset can refuse.
          `Holding ${p.kind} — vocals enter "${np?.title || 'the incoming track'}" at ${Math.round(Number(runwayMs) / 1000)}s, inside this ${Math.round(clipMs / 1000)}s segment`);
        return;
      }
    }
    this._pendingVoice = null;
    if (p.kind === 'handoff') {
      if (this._handoffBoundaryTimer) clearTimeout(this._handoffBoundaryTimer);
      this._handoffBoundaryTimer = null;
      this.persist();
    }
    // The reaper deletes old WAVs; a segment whose clips are all gone has
    // nothing left to air. A partially reaped exchange airs what survives
    // rather than nothing — the alternative is silence on a boundary the
    // planner already spent a slot on.
    const clips = p.clips.filter(c => existsSync(c.wavPath));
    if (!clips.length) {
      if (p.kind === 'handoff') session.markHandoffAired();
      p.onCompleted?.(false);
      return;
    }
    const completions: Promise<boolean>[] = [];
    // Asked again as each clip is written: the voice chain can hold one long
    // enough for a mic to open.
    let yieldedToMic = false;
    const micAllows = () => {
      if (!micYields(operatorAsked)) return true;
      if (!yieldedToMic) this.log('scheduler', `Dropped ${p.kind} — a DJ's live mic is on air`);
      yieldedToMic = true;
      return false;
    };
    let sfxHanded = false;
    const airSfxOnce = () => {
      if (sfxHanded || !p.sfx) return;
      sfxHanded = true;
      return this.playSfx(p.sfx, { underVoice: true });
    };
    // Deferred segments ride the INTRO file (light duck at a track boundary),
    // whatever their kind — see announceAtNextTrack. An exchange line still
    // carries its SPEAKER's attribution (exchangeSegment), which is what
    // session.windowMessages() and prompt-memory key off; only the channel
    // changes, because the channel is a fact about the boundary and not about
    // the line.
    type PendingClip = PendingVoice['clips'][number];
    const segFor = (clip: PendingClip): SegmentDesc => p.exchange
      ? {
          ...exchangeSegment(clip, p.kind),
          // A held exchange's clips carry `{}` but for an operator's press on
          // the first one (holdForNextTrack), which must reach onSpoken.
          meta: { ...clip.meta, ...exchangeSegment(clip, p.kind).meta },
          channel: 'intro',
          settlesHandoff: clip.settlesHandoff,
        }
      : { kind: p.kind, channel: 'intro', text: clip.text, meta: clip.meta, persona: clip.persona };
    const segs = clips.map(segFor);
    if (p.exchange && batchExchangeDelivery()) {
      // One batch for the conversation, so the intro queue never drains between
      // speakers and the light duck stays down for the whole exchange. A
      // per-line handoff after the playback hold let the music ramp up and back
      // down through every line — the shape the off setting keeps.
      try {
        const handoffs = await this._airExchange(
          config.liquidsoap.introFile,
          clips.map((clip, index) => ({
            wavPath: clip.wavPath,
            text: clip.text,
            gainDb: voiceGainDb(p.kind, clip.persona),
            onQueued: q => this.onQueued(q, segs[index]),
          })),
          {
            beforeWrite: micAllows,
            onFirstWritten: airSfxOnce,
            onWriteError: err => this.log('error', `Air pending voice failed: ${(err as Error).message}`),
          },
        );
        for (const [index, handoff] of handoffs.entries()) {
          if (handoff) completions.push(this.onSpoken(handoff, segs[index]));
        }
      } catch (err) {
        this.log('error', `Air pending voice failed: ${(err as Error).message}`);
      }
    } else {
      const segment = speechSegment(clips.length);
      for (const clip of clips) {
        if (segment.stopped) break;
        try {
          const seg = segFor(clip);
          const handoff = await this._airVoice(config.liquidsoap.introFile, clip.wavPath, clip.text, voiceGainDb(p.kind, clip.persona), {
            onQueued: q => this.onQueued(q, seg),
            beforeWrite: micAllows,
            segment,
          });
          if (!handoff) break;
          completions.push(this.onSpoken(handoff, seg));
          await airSfxOnce();
        } catch (err) {
          this.log('error', `Air pending voice failed: ${(err as Error).message}`);
        }
      }
    }
    // A handoff whose words were given up is settled, as dropPendingVoice does:
    // left open, it would hold back every other segment.
    if (yieldedToMic && p.kind === 'handoff') session.markHandoffAired();
    void Promise.all(completions).then(results => p.onCompleted?.(results.some(Boolean)));
    // One webhook for the whole exchange, at air time — the same single event
    // announceExchange fires, moved to where the words actually reached the
    // stream. A single-clip segment's event rides onSpoken like every other.
    if (p.exchange && !yieldedToMic) {
      webhooks.notify('dj.say', {
        text: clips.map(c => `${c.persona?.name || 'DJ'}: ${c.text}`).join('\n'),
        kind: p.kind,
      });
    }
  }

  // Air a queued item's track-tied intro/link. Called from onTrackStarted the
  // moment the item's track actually starts playing, so the voice lands over
  // the RIGHT song rather than over whatever was on-air when it was queued
  // (issue #189). The WAV was rendered ahead of time in drainToLiquidsoap, so
  // this just writes the path to the duck channel and mirrors the bookkeeping
  // announce() does (djLog feeds the opener anti-repeat; session + webhook).
  // `overBed` is the CALLER's statement that an instrumental bed is feeding the
  // music chain right now — onBedStarted saw the marker. It is not read off
  // item.bedded, which only means a bed URI reached next.txt: a pushed item is
  // handed over, never playable (a URI Liquidsoap can't resolve is dropped in
  // silence, and a marker missed by more than BED_MARKER_FRESH_MS never fires
  // the event). In that case the song itself starts and onTrackStarted airs the
  // line over ITS opening — which is a song to talk over, so it takes the heavy
  // duck like any other request intro. Inferring the channel from the flag
  // would hand the one failure case this feature exists to prevent a LIGHTER
  // duck than it had before #1465. Same rule as onSpoken's channel: passed by
  // whoever knows, never re-derived (#1382).
  // Track the complete TTS-to-publication promise, not introAired, which is
  // claimed before rendering. Both handoff release paths must wait for it.
  airIntro(item: QueueItem, predecessor: Track | null = null, { overBed = false }: { overBed?: boolean } = {}): Promise<void> {
    if (!item) return Promise.resolve();
    const pending = this._introPublications.get(item);
    if (pending) return pending;
    const publication = this.publishIntro(item, predecessor, { overBed })
      .catch(err => { this.log('error', `Final-track intro failed: ${(err as Error).message}`); });
    this.trackIntroPublication(item, publication);
    return publication;
  }

  private trackIntroPublication(item: QueueItem, publication: Promise<void>) {
    this._introPublications.set(item, publication);
    void publication.then(() => {
      if (this._introPublications.get(item) === publication) this._introPublications.delete(item);
    });
  }

  private async publishIntro(item: QueueItem, predecessor: Track | null, { overBed }: { overBed: boolean }) {
    // The operator's drops take this change in place of the link (placing one
    // cleared it). A manual press, so no automatic gate asks.
    if (item?.drops?.length && !item.introAired) return this.airPlacedDrops(item, { overBed });
    // A DJ's mic is open at this change, so the host does not link over them.
    // Decided here, not as the mic opened: one closed before the change costs
    // nothing. Marked spent, or a link whose bed started under the mic would
    // air over the song itself once the mic closed.
    const micAllows = () => !micYields(!!item?.introByOperator);
    const micTook = () => {
      item.introAired = true;
      this.log('link-skip', `Dropped the link before "${item.track?.title}" — a DJ's live mic is on air`);
      this.persist();
    };
    if (item && !item.introAired && (item.introWav || item.introScript) && !micAllows()) return micTook();
    // Station voice off (settings.tts.enabled). The generation sites already
    // skip writing intros, so this only catches an item queued BEFORE the
    // switch was flipped — it must not air its script now. Backstop, not the
    // policy: nothing here spends tokens, so a plain drop is the whole job. A
    // line the operator asked for by hand airs anyway (a manual trigger).
    if (!trackLineVoiceAllowed(item)) return;
    if (!item || item.introAired) return;
    if (!item.introWav && !item.introScript) return;
    const liveSessionKey = session.getSession()?.key ?? null;
    if (shouldDropCrossSessionLink(item, liveSessionKey)) {
      item.introAired = true;
      this.log('link-skip', `Dropped link speech before "${item.track?.title}" — it belongs to ${item.introSessionKey}, not the live ${liveSessionKey}`);
      this.persist();
      return;
    }
    item.introAired = true;
    // Stale back-announce safety-net. Links are written forward-looking (intro
    // the pick, never name the just-played track), so this normally never fires.
    // It catches the model disobeying: if the rendered line actually NAMES a
    // track (`linkPrev`) that a listener request bumped out of the just-played
    // slot after the link was rendered, the baked-in "that was X" now names a
    // track one (or more) older than reality. We can't re-cut rendered audio, so
    // drop it — silence on this one hand-off beats airing a wrong name. A
    // forward-looking line that doesn't name the previous track airs regardless.
    const staleRow = staleLinkNamed(item, predecessor);
    if (staleRow) {
      this.log('link-skip',
        `Dropped stale link before "${item.track?.title}" — it named "${staleRow.title}" but "${predecessor?.title || 'another track'}" actually played first`);
      this.persist();
      return;
    }
    // Stale-CLOCK safety-net, the same trade one line up (#1314). A link is
    // only stamped with linkClockAt when the generator handed the model a time
    // to speak; if this seam lands far from that forecast — the pick missed the
    // slot it was written for and aired at the end of an auto.m3u filler
    // instead — the line names a time that has been and gone. The audio is
    // already cut, so drop it.
    if (linkClockDrifted(item.linkClockAt, Date.now())) {
      const driftSec = Math.round((Date.now() - item.linkClockAt!) / 1000);
      this.log('link-skip',
        `Dropped link before "${item.track?.title}" — written to air at ${new Date(item.linkClockAt!).toISOString()}, `
        + `but this seam is ${Math.abs(driftSec)}s ${driftSec > 0 ? 'later' : 'earlier'}, so any clock it states is wrong`);
      this.persist();
      return;
    }
    // Two ways the WAV can be missing: the voice reaper deletes clips older
    // than ~1h, so a long-form predecessor outlives the file; or it was never
    // rendered, because the drain skips the render while the station voice is
    // off and this item lived to air after the switch came back on. A silent
    // return would lose the link, and a bedded item would air its bed naked. The
    // script is still on the item either way, so render it now — introAired is
    // set above, so this can't double-air.
    if (!item.introWav || !existsSync(item.introWav)) {
      if (!item.introScript) return;
      // The drain may have stopped WAITING for this pre-render to protect the
      // music seam. Reuse that one TTS job at air time: local workers process
      // requests serially, so starting it again would queue a duplicate behind
      // the original; cloud engines would bill the same line twice.
      const pending = this._introRenders.get(item);
      if (pending) {
        const result = await pending;
        if (result.status === 'rendered') item.introWav = result.wav;
      }
    }
    if (!item.introWav || !existsSync(item.introWav)) {
      if (!item.introScript) return;
      try {
        this.cleanUnrenderedIntro(item);
        if (!item.introScript) return;
        item.introWav = await this._speak(item.introScript, {
          kind: item.introKind || 'dj-speak',
          // Same persona the script was written under — speak() would
          // otherwise resolve getEffectivePersona() at AIR time, the wrong
          // voice when this render lands the other side of a show boundary
          // (the drain-time render pins it for exactly that reason).
          persona: item.introPersona || null,
        });
      } catch (err) {
        this.log('error', `Intro WAV render at air time failed: ${(err as Error).message}`);
        return;
      }
    }
    const kind = item.introKind || 'dj-speak';
    // Channel is chosen by what this clip is playing OVER, not by its kind —
    // the same split the boundary-deferred ident already relies on (#1382).
    // `overBed` comes from onBedStarted, which SAW the bed start; see
    // voiceChannelFor for why it can't be read off item.bedded here.
    const channel = voiceChannelFor(kind, { overBed });
    const targetFile = channel === 'intro'
      ? config.liquidsoap.introFile
      : config.liquidsoap.sayFile;
    try {
      // Same persona the WAV was rendered under (see drainToLiquidsoap) — the
      // gain trim is per-persona, so re-resolving here would apply one DJ's
      // trim to another DJ's audio. This was the last voiceGainDb call site
      // still resolving from the wall clock.
      const seg: SegmentDesc = {
        kind,
        channel,
        text: item.introScript!,
        persona: item.introPersona || null,
        // Attribute the turn so windowMessages() can name the real speaker.
        // A cross-session DJ link was vetoed above; request intros may still
        // carry a deliberately pinned persona.
        meta: item.introPersona
          ? {
            ...(item.dedication ? VERBATIM_META : {}),
            personaId: item.introPersona.id,
            personaName: item.introPersona.name,
          }
          : (item.dedication ? { ...VERBATIM_META } : {}),
      };
      const handoff = await this._airVoice(targetFile, item.introWav, item.introScript || '', voiceGainDb(kind, item.introPersona || undefined), {
        onQueued: q => this.onQueued(q, seg),
        beforeWrite: () => (!item.flow || (this.current?.flow?.occurrenceId === item.flow.occurrenceId && this.current?.flow?.index === 0)) && micAllows(),
      });
      if (!handoff) return micTook();
      // Not deferred: introAired is already set and the queue state has to reach
      // disk whether or not the words are audible yet.
      this.persist();
      if (handoff) this.onSpoken(handoff, seg);
    } catch (err) {
      this.log('error', `Air intro failed: ${(err as Error).message}`);
    }
  }

  // The voice drops and placed lines before this track (voice-drop.ts,
  // placed-line.ts), now it is on air: each through the voice chain in turn,
  // with the operator's line beside the first clip of each press as it airs. A
  // drop is the clip itself, verbatim, gain 0, on the link's channel. A line
  // airs as the queue would have aired it at the press (its kind's channel,
  // its gain, its words and meta, so a styled line joins the DJ's memory now
  // and a raw one stays verbatim), with its sound effect under it, unless it
  // went stale while it waited (placed-line.ts placedLineStale: the part of
  // the day, the session or the host it was written in has passed): then the
  // whole press is dropped, as a held ident is.
  private async airPlacedDrops(item: QueueItem, { overBed }: { overBed: boolean }) {
    item.introAired = true;
    this.persist();
    const liveDaypart = getClockContext().spokenDaypart;
    const liveSessionId = session.getSession()?.id ?? null;
    const skipped = new Set<string>();
    // One press is one segment, so stopping an exchange placed here drops its
    // other lines and leaves the next press.
    let segment = speechSegment();
    let segmentId: string | null = null;
    for (const drop of item.drops ?? []) {
      const line = drop.line;
      const what = line ? 'A line' : 'A voice drop';
      if (skipped.has(drop.id)) continue;
      if (drop.id !== segmentId) {
        segment = speechSegment((item.drops ?? []).filter(d => d.id === drop.id).length);
        segmentId = drop.id;
      }
      if (segment.stopped) continue;
      if (!existsSync(drop.wavPath)) {
        this.log('error', `${what} placed before "${item.track?.title}" lost its file, so it did not air`);
        continue;
      }
      const stale = line
        ? placedLineStale(line, { daypart: liveDaypart, sessionId: liveSessionId, hostCurrent: session.isHostSpeechCurrent(line.hostSpeech) })
        : null;
      if (stale) {
        // The whole press goes: half an exchange is not a line.
        skipped.add(drop.id);
        this.log('scheduler', `${what} placed before "${item.track?.title}" did not air: ${stale}`);
        continue;
      }
      const kind = line ? line.kind : 'dj-speak';
      const channel = voiceChannelFor(kind, { overBed });
      const targetFile = channel === 'intro' ? config.liquidsoap.introFile : config.liquidsoap.sayFile;
      const text = line ? line.text : dropBoothText(drop.durationSec);
      const seg: SegmentDesc = line
        ? {
            kind, channel, text, meta: line.meta, persona: (line.persona as Persona | null) ?? null,
            ...(line.logText ? { logText: line.logText } : {}),
            ...(line.legacy === false ? { legacy: false } : {}),
          }
        : {
            kind,
            channel,
            text,
            meta: { ...VERBATIM_META, [OPERATOR_PRESS_META]: { action: 'drop', ...(drop.by ? { by: drop.by } : {}) } },
            persona: null,
          };
      try {
        const handoff = await this._airVoice(targetFile, drop.wavPath, text, line ? line.gainDb : 0, {
          onQueued: q => this.onQueued(q, seg), beforeWrite: () => true, segment,
        });
        if (!handoff) continue;
        void this.onSpoken(handoff, seg);
        // Not awaited, as the say route's own effect never was: the next clip
        // does not wait on it, and its failure is not the line's.
        if (line?.sfx) {
          void this.playSfx(line.sfx, { underVoice: true })
            .catch(err => this.log('error', `Sound effect under a placed line failed: ${(err as Error).message}`));
        }
      } catch (err) {
        this.log('error', `Air ${line ? 'placed line' : 'voice drop'} failed: ${(err as Error).message}`);
      }
    }
  }

  // Takes an unaired link off a row, before or after its render: the render
  // in flight is invalidated, and the old WAV path returned for the caller to
  // keep or delete. The row itself stays where it is.
  private clearLink(item: QueueItem): string | null {
    this._introRenders.invalidate(item);
    const wav = item.introWav ?? null;
    item.introScript = null;
    item.introKind = undefined;
    item.introWav = null;
    item.introPersona = null;
    item.introHostSpeech = null;
    item.introSessionKey = null;
    item.linkPrev = null;
    item.linkSeen = null;
    item.linkClockAt = null;
    return wav;
  }

  // The change into `item` is the operator's: its link goes, before or after
  // its render, so the host never talks there (voice-drop.ts).
  private yieldLinkTo(item: QueueItem, cause: 'drop' | 'line' | 'mic') {
    if (!item.introScript && !item.introWav) return;
    const wav = this.clearLink(item);
    if (wav) void unlink(wav).catch(() => {});
    const taker = { mic: 'live mic', drop: 'voice drop', line: 'placed line' }[cause];
    this.log('link-skip', `Dropped the link before "${item.track?.title}" — the operator's ${taker} takes that change`);
  }

  // ---------------------------------------------------------------- live mic
  //
  // The live mic's hold (S20, routes/mic.ts): a silent item as long as the
  // mic's limit, `subwave_kind="mic-hold"`, queued at the next change. The
  // mixer's on_meta marks it on air (mic-hold-playing.json), the DJ talks over
  // it on the harbor input, and closing the mic ends it (`mic_hold_end`) so the
  // next track starts. Nobody ending it, it runs out by itself.
  //
  // The next change, not one later: the tracks the mixer already holds are taken
  // back (takeBackForResend, as Play next does) so the hold goes ahead of them.
  // The one the mixer has committed to stays, and the hold follows it. With
  // nothing queued the hold goes to the mixer at once, ahead of the coast.
  //
  // A rendered blend's clip plays the next song's opening, so the hold never
  // goes between the two (#2799). A clip still in dj_queue is taken out and the
  // song starts from its top after the break; the outgoing song was sent with
  // its early cue-out and keeps it. Once the clip is on its way to air the song
  // follows it, and the hold goes after the song.

  /** Arms the hold `holdId` for the next change. Returns the track it goes
   *  before (null: whatever plays next from the coast). */
  async armMicHold(holdId: string, limitSec: number): Promise<
    { ok: true; before: QueueItem | null } | { ok: false; reason: 'busy' | 'mixer-busy' | 'failed' }
  > {
    if (this._micHold) return { ok: false, reason: 'busy' };
    await this.sweepMicHoldFiles();
    const path = `${STATE_DIR}/mic-hold/${holdId}.wav`;
    const outcome = await this.withSenderLock(async () => {
      // 8 kHz mono: ten minutes of silence is under 10 MB. The mixer resamples.
      // Longer than the limit by the crossfades at either end, which overlap
      // the hold, so the DJ gets the whole limit on air.
      await writeSilentWav(path, (limitSec + micHoldCrossAllowanceSec(Number(settings.get()?.crossfadeDuration ?? 0))) * 1000, 8_000);
      // Every sent row, last first, as applyOrder does: one left behind would
      // play ahead of the hold. A row the mixer keeps ends it there.
      for (const row of this.upcoming.filter(i => i.sent).reverse()) {
        if (await this.clipLeftForAir(row) || await this.takeBackForResend(row) !== 'ok') break;
      }
      const { before: target, after } = await this.micHoldPlace();
      // Scheduled talk held for this change would air over or after the DJ.
      if (this._pendingVoice) this.dropPendingVoice('the operator\'s live mic takes this change');
      this._micHold = { holdId, path, before: target, after, pushed: false };
      if (target) {
        target.micHoldAhead = holdId;
        // The host does not link into the track after the DJ's break.
        this.yieldLinkTo(target, 'mic');
        return { ok: true as const, before: target };
      }
      if (after) {
        // The song goes to the mixer now, not at the pair deadline: its clip is
        // about to air, and the hold is sent behind it (drainToLiquidsoap).
        this.pendingForceDrain = true;
        return { ok: true as const, before: null };
      }
      await this.pushMicHold();
      return { ok: true as const, before: null };
    });
    if (outcome === 'mixer-busy') {
      await unlink(path).catch(() => {});
      return { ok: false, reason: 'mixer-busy' };
    }
    if (outcome.ok && outcome.before) void this.drainToLiquidsoap();
    this.persist();
    return outcome;
  }

  // Where the hold goes among the rows the mixer does not have: ahead of the
  // first, or, when that one's clip is already on its way to air, ahead of the
  // row behind it, else straight after it. Neither: nothing is waiting.
  private async micHoldPlace(): Promise<{ before: QueueItem | null; after: QueueItem | null }> {
    const first = this.upcoming.find(i => !i.sent) ?? null;
    if (!first?.stemSeam || await this.takeBackClipInto(first)) return { before: first, after: null };
    const next = this.upcoming[this.upcoming.indexOf(first) + 1] ?? null;
    return { before: next, after: next ? null : first };
  }

  // The row a waiting hold was placed by can leave the queue: the drain drops it
  // (dropAboveCeiling), an operator removes it, the blocklist purges it. The
  // hold is sent only beside its row, so it is placed again, or the mic would
  // stay armed for a break that never comes. Called by the drain, which holds
  // the sender lock and runs on every watcher tick.
  private async resettleMicHold(): Promise<void> {
    const hold = this._micHold;
    const row = hold?.before ?? hold?.after;
    if (!hold || hold.pushed || !row || this.upcoming.includes(row)) return;
    const { before, after } = await this.micHoldPlace();
    if (this._micHold !== hold) return; // the mic closed meanwhile
    hold.before = before;
    hold.after = after;
    this.log('scheduler', `"${row.track?.title}" left the queue, so the live mic hold ${hold.holdId} goes ${
      before ? `ahead of "${before.track?.title}"` : after ? `after "${after.track?.title}"` : 'to the mixer now'}`);
    if (before) {
      before.micHoldAhead = hold.holdId;
      this.yieldLinkTo(before, 'mic');
    } else if (after) {
      this.pendingForceDrain = true; // as in armMicHold: its clip is about to air
    } else {
      await this.pushMicHold().catch(err => this.log('error', `Live mic hold could not reach the mixer: ${(err as Error).message}`));
    }
    this.persist();
  }

  // Whether the rendered clip that opens this row has left dj_queue on its way
  // to air. A mixer that can't be asked reads as yes, so the row stays with it.
  private async clipLeftForAir(item: QueueItem): Promise<boolean> {
    if (!item.stemSeam) return false;
    await this.sentRowsLanded();
    return !(await liquidsoapControl.hasPendingStemClip(item.track?.id || '').catch(() => false));
  }

  // Take the rendered clip that opens this unsent row out of dj_queue, so the
  // row plays from its own start. False, and nothing changed, when the mixer
  // no longer has it to give back.
  private async takeBackClipInto(item: QueueItem, why = 'a live mic takes that change'): Promise<boolean> {
    await this.sentRowsLanded();
    if (!(await liquidsoapControl.removePendingStemClip(item.track?.id || '').catch(() => false))) return false;
    this.clearClipEntry(item);
    this.log('mix', `the rendered blend into "${item.track?.title}" was taken back: ${why}`);
    return true;
  }

  /** Why a talk-over may not open now (mic-policy.ts micOverRefusal), or null. */
  micOverRefusal(limitSec: number): 'speech' | 'break' | null {
    const p = this._pendingVoice;
    const committed = !!p?.pauseId && !pauseTalkArmExpired(p.pauseArmedAt, Date.now());
    return micOverRefusal({
      voiceBusy: voiceBusy(),
      breakCommitted: committed ? { releasing: p?.pauseReleasing === true } : null,
      meetsChange: micOverMeetsChange(this.remainingSecOnAir(), limitSec),
    });
  }

  /** A talk-over opens (routes/mic.ts): no hold, the DJ over the track on air.
   *  Talk waiting for a boundary and the next link stay where they are, and
   *  yield only if the mic is still open when their moment comes
   *  (voice-policy.ts micYields). A bed already with the mixer can't yield like
   *  that, so its row is taken back, to be sent again with none
   *  (maybePushBed). The mic does not wait for it. */
  micOverOpens(limitSec: number): void {
    this._micOverUntil = Date.now() + limitSec * 1000;
    const bedded = this.upcoming.find(i => i.bedded && i.sent && !i.introAired);
    if (!bedded || bedded.drops?.length || bedded.introByOperator || !this.micOverMayMeet(bedded)) return;
    void this.withSenderLock(async () => {
      // The wait for the lock may have outlasted the mic or the row.
      if (!this.micOverMayMeet(bedded) || bedded.drops?.length) return 'ok' as const;
      return this.refitBedForDrops(bedded, [], 'a DJ is talking over the music, and its bed would air with no link');
    }).then(result => {
      if (result !== 'ok') this.log('beds', `the bed ahead of "${bedded.track?.title}" stays with the mixer (${result}): it may air with no link under the live mic`);
      void this.drainToLiquidsoap();
    }).catch(err => this.log('error', `Taking back a bed for the live mic failed: ${(err as Error).message}`));
  }

  micOverCloses(): void {
    this._micOverUntil = null;
  }

  /** Whether the change into `item` may come while a talk-over is open. */
  private micOverMayMeet(item: QueueItem): boolean {
    if (this._micOverUntil === null || !micOpen()) return false;
    const idx = this.upcoming.indexOf(item);
    const airsInSec = idx > 0 ? this.upcomingTiming()[idx]?.airsInSec ?? null : this.remainingSecOnAir();
    return micOverMeetsChange(airsInSec, (this._micOverUntil - Date.now()) / 1000);
  }

  // The hold's handoff to dj_queue.
  private async pushMicHold() {
    const hold = this._micHold;
    if (!hold || hold.pushed) return;
    const uri = `annotate:subwave_kind="mic-hold",subwave_mic_id="${hold.holdId}",liq_cross_duration="${PAUSE_TALK_EXIT_CROSS_SEC.toFixed(2)}":${hold.path}`;
    await this._writeHandoff(config.liquidsoap.queueFile, uri, { maxWaitMs: 5000 });
    hold.pushed = true;
    this.log('scheduler', `Live mic hold ${hold.holdId} queued${hold.before ? ` ahead of "${hold.before.track?.title}"` : ''}`);
  }

  // Drain hook: the hold goes to the mixer just ahead of the track it precedes.
  async maybePushMicHold(item: QueueItem): Promise<boolean> {
    const hold = this._micHold;
    if (!hold || hold.pushed || hold.before !== item) return false;
    try {
      await this.pushMicHold();
      return true;
    } catch (err) {
      this.log('error', `Live mic hold could not reach the mixer: ${(err as Error).message}`);
      return false;
    }
  }

  /** The hold armed now, if any. */
  micHold(): { holdId: string; pushed: boolean; before: QueueItem | null } | null {
    return this._micHold ? { holdId: this._micHold.holdId, pushed: this._micHold.pushed, before: this._micHold.before } : null;
  }

  /** Undoes the hold: taken out of the mixer's queue when it is there, ended
   *  when it is already on air. The file goes once the mixer is done with it. */
  async endMicHold(holdId: string): Promise<'cancelled' | 'ended' | 'gone'> {
    const hold = this._micHold;
    if (!hold || hold.holdId !== holdId) return 'gone';
    this._micHold = null;
    if (hold.before) delete hold.before.micHoldAhead;
    // Asked even when the push is not on record here: a push whose answer was
    // lost may still be in the mixer, and these commands only touch this hold.
    const result = await this.undoMicHoldInMixer(holdId, hold.path);
    this.persist();
    return result;
  }

  // Takes the hold `holdId` out of the mixer: out of dj_queue, skipped as it
  // airs when the cancel could not reach it there, or ended on air
  // (mic-policy.ts afterHoldCancel). Its file goes once the mixer is done with it.
  private async undoMicHoldInMixer(holdId: string, path: string): Promise<'cancelled' | 'ended' | 'gone'> {
    const cancelAnswer = (await liquidsoapControl.sendCommand(`mic_hold_cancel ${holdId}`).catch(() => '')).trim();
    const step = afterHoldCancel(cancelAnswer);
    let result: 'cancelled' | 'ended' | 'gone' = 'cancelled';
    if (step === 'end') {
      const ended = (await liquidsoapControl.sendCommand(`mic_hold_end ${holdId}`).catch(() => '')).trim();
      result = ended === 'OK' ? 'ended' : 'gone';
    }
    this.log('scheduler', `Live mic hold ${holdId} ${
      step === 'deferred' ? 'cancelled: not in dj_queue yet, so the mixer skips it as it reaches air'
        : result === 'cancelled' ? 'taken back before the change'
          : result === 'ended' ? 'ended: the next track starts' : 'already over'}`);
    // The mixer may still be reading the file for the seam it is crossing. A
    // deferred hold has yet to air, so its file stays for the age sweep.
    if (step !== 'deferred') setTimeout(() => void unlink(path).catch(() => {}), 30_000).unref?.();
    return result;
  }

  // After a controller restart no console holds a mic, so every hold file
  // left behind is a break nobody will speak in: each is undone in the mixer
  // (by the id in its name), and files past any change they could wait for
  // are swept. Only names this module writes (MIC_HOLD_FILE) are touched.
  async recoverMicHolds(): Promise<void> {
    const dir = `${STATE_DIR}/mic-hold`;
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    const live = this._micHold?.holdId;
    for (const name of names) {
      const id = MIC_HOLD_FILE.exec(name)?.[1];
      if (!id || id === live) continue;
      await this.undoMicHoldInMixer(id, `${dir}/${name}`).catch(() => {});
    }
    await this.sweepMicHoldFiles();
  }

  // Deletes hold files old enough that no change can still be waiting on one.
  private async sweepMicHoldFiles(): Promise<void> {
    const dir = `${STATE_DIR}/mic-hold`;
    const names = await readdir(dir).catch(() => [] as string[]);
    const live = this._micHold?.holdId;
    for (const name of names) {
      const id = MIC_HOLD_FILE.exec(name)?.[1];
      if (!id || id === live) continue;
      const path = `${dir}/${name}`;
      const age = Date.now() - ((await stat(path).catch(() => null))?.mtimeMs ?? Date.now());
      if (age > MIC_HOLD_FILE_MAX_AGE_MS) await unlink(path).catch(() => {});
    }
  }

  /** Places a voice drop before the queued row `qid` (voice-drop.ts). */
  placeDrop(qid: string, drop: PlacedDrop) {
    return this.placeVoice(qid, [drop]);
  }

  /** Why nothing can be placed before the row `qid` now, or null when it can.
   *  A read ahead of the work, so a route refuses before a model or a voice
   *  runs; placeVoice asks again under the lock. */
  placeRefusalFor(qid: string): 'not-queued' | 'airing' | 'flow' | null {
    return placementRefusal(this.upcoming.find(i => this.qidOf(i) === qid));
  }

  /** Places drops or a placed line's clips before the queued row `qid`, after
   *  any already there. A row whose change has started can't take one. Under
   *  the drain's sender lock, so a bed is never being sized for the row while
   *  its drops change. */
  async placeVoice(qid: string, placing: PlacedDrop[]): Promise<
    | { ok: true; item: QueueItem }
    | { ok: false; reason: PlaceRefusal }
  > {
    const outcome = await this.withSenderLock(async () => {
      const item = this.upcoming.find(i => this.qidOf(i) === qid);
      const refused = placementRefusal(item);
      if (refused || !item) return { ok: false as const, reason: refused ?? 'not-queued' as const };
      const drops = [...(item.drops ?? []), ...placing];
      const refit = await this.refitBedForDrops(item, drops);
      if (refit !== 'ok') return { ok: false as const, reason: refit };
      // The refit awaited the mixer; the row may have left meanwhile.
      if (!this.upcoming.includes(item)) return { ok: false as const, reason: 'not-queued' as const };
      const line = placing[0]?.line;
      this.yieldLinkTo(item, line ? 'line' : 'drop');
      item.drops = [...(item.drops ?? []), ...placing];
      this.log('scheduler', line
        ? `operator placed a ${placedPressLabel(line)} before "${item.track?.title}": ${placing.map(d => `"${normalizeForDisplay(d.line?.logText ?? d.line?.text ?? '')}"`).join(' / ')}`
        : `operator placed a voice drop before "${item.track?.title}"`);
      this.persist();
      return { ok: true as const, item };
    });
    return outcome === 'mixer-busy' ? { ok: false, reason: 'mixer-busy' } : outcome;
  }

  // The words of an operator's press, rendered inside withPlacement()
  // (placed-line.ts), placed before its row instead of aired. Each clip is
  // copied into PLACED_DIR, where the hourly voice sweep never reaches and
  // the placed-drop sweep keeps whatever a queued row holds. A second offer
  // inside one press joins the first under its id, and never one that was
  // refused. Records the outcome on the scope; true when placed.
  private async placeLines(
    placing: PlacementScope,
    lines: {
      kind: string; text: string; persona: { id?: string; name?: string } | null; meta: Record<string, unknown>;
      wavPath: string; gainDb: number; sfx?: string | null; logText?: string | null; legacy?: boolean; noClockClaim: boolean;
    }[],
  ): Promise<boolean> {
    if (placing.outcome && !placing.outcome.ok) return false;
    const press = claimOperatorPress();
    const liveDaypart = stationIdDaypartStamp(getClockContext().spokenDaypart, speakClockAllowed());
    // The session and host it is written under: at its change a roll or a
    // host change drops it (placed-line.ts placedLineStale).
    const sessionId = session.getSession()?.id ?? null;
    const hostSpeech = session.captureHostSpeech();
    const copies: string[] = [];
    try {
      await mkdir(PLACED_DIR, { recursive: true });
      const drops: PlacedDrop[] = [];
      for (const [n, l] of lines.entries()) {
        const wavPath = `${PLACED_DIR}/drop-${randomBytes(6).toString('hex')}.wav`;
        await copyFile(l.wavPath, wavPath);
        copies.push(wavPath);
        const by = (press[OPERATOR_PRESS_META] as { by?: string } | undefined)?.by;
        // The press's sfx rides its first clip; a segment's own sfx its clip.
        const sfx = l.sfx || (n === 0 && !placing.outcome ? placing.sfx : null) || null;
        const line: PlacedLine = {
          press: placing.press,
          kind: l.kind,
          text: l.text,
          ...(l.logText ? { logText: l.logText } : {}),
          persona: l.persona ? { ...(l.persona.id ? { id: l.persona.id } : {}), ...(l.persona.name ? { name: l.persona.name } : {}) } : null,
          meta: n === 0 ? { ...l.meta, ...press } : l.meta,
          gainDb: l.gainDb,
          ...(l.legacy === false ? { legacy: false } : {}),
          ...(sfx ? { sfx } : {}),
          daypart: l.noClockClaim ? null : liveDaypart,
          sessionId,
          hostSpeech,
        };
        drops.push({
          id: placing.id, wavPath, durationSec: clipDurationMs(wavPath, l.text) / 1000,
          ...(by ? { by } : {}), line,
        });
      }
      const placed = await this.placeVoice(placing.before, drops);
      if (!placed.ok) {
        for (const f of copies) void unlink(f).catch(() => {});
        placing.outcome = { ok: false, reason: placed.reason };
        return false;
      }
      const sec = drops.reduce((sum, d) => sum + d.durationSec, 0) + (placing.outcome?.ok ? placing.outcome.durationSec : 0);
      placing.outcome = { ok: true, durationSec: Math.round(sec * 10) / 10 };
      return true;
    } catch (err) {
      for (const f of copies) void unlink(f).catch(() => {});
      this.log('error', `Placing a line failed: ${(err as Error).message}`);
      return false;
    }
  }

  /** Takes a placed drop out of the queue and deletes its file. Under the
   *  sender lock, as placing one is. */
  async removeDrop(id: string): Promise<{ ok: true } | { ok: false; reason: PlaceRefusal }> {
    const holder = () => this.upcoming.find(i => i.drops?.some(d => d.id === id));
    const outcome = await this.withSenderLock(async () => {
      const item = holder();
      if (!item) {
        return this.current?.drops?.some(d => d.id === id)
          ? { ok: false as const, reason: 'airing' as const }
          : { ok: false as const, reason: 'not-queued' as const };
      }
      if (item.introAired) return { ok: false as const, reason: 'airing' as const };
      const refit = await this.refitBedForDrops(item, item.drops!.filter(d => d.id !== id));
      if (refit !== 'ok') return { ok: false as const, reason: refit };
      // The refit awaited the mixer: the drop may have aired or moved on since.
      const now = holder();
      if (!now) return { ok: false as const, reason: 'not-queued' as const };
      if (now.introAired) return { ok: false as const, reason: 'airing' as const };
      // A placed line can be several clips (an exchange) under one id.
      const gone = now.drops!.filter(d => d.id === id);
      now.drops = now.drops!.filter(d => d.id !== id);
      if (!now.drops.length) delete now.drops;
      for (const d of gone) void unlink(d.wavPath).catch(() => {});
      this.log('scheduler', `operator removed a placed ${gone[0]?.line ? 'line' : 'voice drop'} before "${now.track?.title}"`);
      this.persist();
      return { ok: true as const };
    });
    return outcome === 'mixer-busy' ? { ok: false, reason: 'mixer-busy' } : outcome;
  }

  // The bed queued ahead of `item` was sized for the speech it held when it was
  // sent. When its drops are about to become `drops` and that bed no longer
  // fits them (drop-placement-policy.ts bedRefitNeeded), take the row back from
  // the mixer, with every sent row behind it (the mixer queue is FIFO), so the
  // drain sends it again with a bed sized for them: drops that outlast the bed
  // would run on into the song, and a bed with nothing to carry airs bare.
  // Call under the sender lock. A row the mixer has already taken is past
  // helping (`airing`); the take-back reports any other refusal as it is.
  private async refitBedForDrops(item: QueueItem, drops: readonly PlacedDrop[], why = 'the bed queued ahead of it no longer fits its voice drops'): Promise<'ok' | 'airing' | 'break-armed' | 'mixer-busy'> {
    if (!bedRefitNeeded(item, dropsVoiceMs(drops))) return 'ok';
    const at = this.upcoming.indexOf(item);
    if (at < 0) return 'ok';
    for (const row of this.upcoming.slice(at).filter(i => i.sent).reverse()) {
      const result = await this.takeBackForResend(row);
      if (result !== 'ok') {
        this.persist();
        return result === 'committed' ? 'airing' : result;
      }
    }
    this.log('beds', `took "${item.track?.title}" back from the mixer to send again: ${why}`);
    this.persist();
    return 'ok';
  }

  // Rows in `before` that have left `upcoming` hand their drops on, or take
  // them with them (drop-placement-policy.ts). Every path that takes a row out
  // of the queue calls this after the removal and before its persist, so no
  // removal loses a drop without a decision and a log line.
  private settleRemovedDrops(before: readonly QueueItem[], cause: DropRemovalCause) {
    const fates = dropFates(before, this.upcoming, cause);
    if (!fates.length) return;
    const incoming = new Map<QueueItem, PlacedDrop[]>();
    for (const { from, to } of fates) {
      const drops = from.drops ?? [];
      delete from.drops;
      // A press of placed lines is one entry, however many clips it holds.
      const n = new Set(drops.map(d => d.id)).size;
      const noun = drops.every(d => d.line) ? 'placed line' : drops.some(d => d.line) ? 'placed voice item' : 'voice drop';
      const what = `${noun}${n > 1 ? 's' : ''} before "${from.track?.title}"`;
      if (to) {
        incoming.set(to, [...(incoming.get(to) ?? []), ...drops]);
        this.log('scheduler', `${what} now before "${to.track?.title}"`);
        continue;
      }
      for (const d of drops) void unlink(d.wavPath).catch(() => {});
      this.log('scheduler', cause === 'played-unseen'
        ? `${what} did not air: that track played while the controller did not see it start, so its change has passed`
        : `${what} removed with it`);
    }
    for (const [to, drops] of incoming) {
      this.yieldLinkTo(to, drops.every(d => d.line) ? 'line' : 'drop');
      to.drops = [...drops, ...(to.drops ?? [])];
      // Drops passed onto a row whose bed is already in the mixer: a bed sized
      // for its link may be too short for them. The removal may itself hold
      // the sender lock, so the refit waits its turn rather than run inside.
      if (bedRefitNeeded(to, dropsVoiceMs(to.drops))) {
        void this.withSenderLock(async () => {
          if (!this.upcoming.includes(to) || !to.drops?.length) return 'ok';
          return this.refitBedForDrops(to, to.drops);
        }, 60_000).then(result => {
          if (result !== 'ok') this.log('beds', `the bed queued ahead of "${to.track?.title}" may be too short for the voice drops passed to it (${result}): they may run on into the song`);
        }, err => this.log('error', `Bed refit failed: ${(err as Error).message}`));
      }
    }
  }

  /** The placed drops' files the queue still holds, for the sweep. */
  placedDropFiles(): Set<string> {
    const files = new Set<string>();
    for (const item of [...(this.current ? [this.current] : []), ...this.upcoming]) {
      for (const d of item.drops ?? []) files.add(d.wavPath);
    }
    return files;
  }

  // Play a pre-rendered sound effect from the library UNDER the DJ voice.
  // Writes the effect's file path straight to sfx.txt — no TTS, the audio is
  // already rendered. Liquidsoap's sfx_queue mixes it beneath the voice
  // channels (see liquidsoap/radio.liq). Used by the segment-director agent
  // to garnish a spoken line, and by onTrackStarted for the between-track
  // stingers applyMixTransition arms at drain time.
  //
  // `underVoice` offsets the write by the voice lead-in (VOICE_LEADIN_MS) so a
  // stinger meant to sit under a spoken line lands with the DJ's first word
  // instead of during the channel's silent pre-roll. Transition stingers leave
  // it false — they have no voice to align to and must fire at the crossfade.
  async playSfx(name: string, { underVoice = false }: { underVoice?: boolean } = {}) {
    if (!name) return;
    try {
      const path = await sfx.getPath(name);
      if (!path) {
        this.log('error', `Unknown sound effect: ${name}`);
        return;
      }
      if (underVoice) await sleep(VOICE_LEADIN_MS);
      await writeHandoff(config.liquidsoap.sfxFile, path);
      this.log('sfx', name);
      session.appendTurn({ role: 'segment', kind: 'sfx', text: name });
    } catch (err) {
      this.log('error', `playSfx failed: ${(err as Error).message}`);
    }
  }

  // Air a jingle NOW — the on-demand counterpart to the rotate, for the station
  // ident or event announcement an operator fires by hand or from a dashboard
  // (POST /jingles/:filename/play, subwave_play_jingle). Manual trigger, so it
  // ignores jingleRatio: turning the rotate off silences the automatic draw,
  // never an explicit press.
  //
  // Deliberately NOT the sfx path, which is where this request first arrived:
  // an effect is mixed UNDER the programme at its own level with only a
  // light duck, so anything past a stinger's length drones on over the music —
  // which is exactly what SFX_MAX_SEC exists to prevent, and why raising that
  // cap would not have given anyone a usable announcement. A jingle instead
  // rides the music chain as its own item: full level, the programme yields to
  // it, and nothing bounds its length.
  //
  // It goes through its own handoff file and priority request.queue. That source
  // sits ahead of dj_queue, so an already-queued track cannot delay the press;
  // Liquidsoap keeps it unavailable while voice or a bed is active, preserving
  // the request until the next SAFE boundary rather than mixing over speech or
  // splitting a bed from the track it carries.
  //
  // Presses are DE-DUPLICATED, not rate-limited. jingle_now_queue is a FIFO with
  // no remove path (dj_queue has cancelQueued via dj_queue.remove; this has
  // nothing), and the fallback keeps selecting it while it is non-empty — so
  // every extra push is another announcement aired back-to-back with no music
  // between, and the only way out is /restart-mixer. An agent retrying a tool
  // call or a double-clicked dashboard button is enough to stack them. Pressing
  // the SAME jingle while it is still pending is that accident and is refused;
  // two DIFFERENT announcements queue normally, because an explicit operator
  // action always fires. PENDING_JINGLE_MAX bounds a runaway loop across files.
  //
  // `rotate` marks a handoff made by the AUTOMATIC rotate rather than by an
  // operator (#1619). It changes exactly one thing — which budget the press is
  // counted against — so the write, the de-duplication, the booth log and the
  // session turn stay identical and a jingle is one kind of event on air
  // however it was decided. See PENDING_ROTATE_JINGLE_MAX for why the budgets
  // are separate rather than shared or reserved.
  async playJingle(filename: string, { rotate = false }: { rotate?: boolean } = {}) {
    if (!filename) throw new Error('Jingle filename is required');
    const path = await jingles.getPath(filename);
    if (!path) throw new Error(`Unknown jingle: ${filename}`);
    this.retirePendingJingles();
    // Asked across BOTH callers: a rotate must not stack on a clip an operator
    // just pressed, and an operator pressing the clip the rotate is holding is
    // the same double-announcement accident either way.
    if (this._pendingJingles.has(filename)) return { ok: false as const, reason: 'already-queued' as const };
    const inFlight = [...this._pendingJingles.values()].filter(p => p.rotate === rotate).length;
    if (inFlight >= (rotate ? PENDING_ROTATE_JINGLE_MAX : PENDING_JINGLE_MAX)) {
      return { ok: false as const, reason: 'queue-full' as const };
    }
    await writeHandoff(config.liquidsoap.jingleFile, jingles.jingleUri(path), { maxWaitMs: 5000 });
    this._pendingJingles.set(filename, { at: Date.now(), rotate });
    this._lastRotateJingle = filename;
    // The sidecar's own script, not the hashed filename: every other segment
    // turn in the booth log and the listener booth carries prose, and
    // `jingle_a1b2c3d4.wav` reads as noise next to them (playSfx logs its
    // effect NAME for the same reason). Verbatim: the operator wrote that
    // script, often as an announcement, so no prompt reads it back (#1908).
    const label = (await jingles.list()).find(j => j.filename === filename)?.text || filename;
    this.log('jingle', `"${label}" queued — airs at the next safe boundary`);
    session.appendTurn({ role: 'segment', kind: 'jingle', text: label, meta: { ...VERBATIM_META } });
    return { ok: true as const };
  }

  // How many track boundaries have passed since the controller last drew a
  // jingle — the rotate's due-ness, read by the talk tick's `jingle` row
  // (broadcast/jingle-rotate.ts owns the decision itself).
  rotateJingleTracksSince(): number {
    return this._tracksSinceJingle;
  }

  // Start the count again from zero. Called when the rotate CHANGES HANDS to
  // the controller (#1619, via broadcast/jingle-rotate.ts's owner subscriber):
  // the counter runs on every boundary regardless of owner — onTrackStarted has
  // no business branching on a setting — so a station that has been up for
  // hours on the default 'mixer' is already holding a count far past the ratio,
  // and without this the very next talk tick after the toggle fires a stinger,
  // on top of the mixer's own rotate, which has not restarted yet. Flipping the
  // switch should start a clean N-track cycle.
  resetRotateJingleCount() {
    this._tracksSinceJingle = 0;
    this._tracksSinceOverlay = 0;
  }

  // Draw the AUTOMATIC jingle — the rotate radio.liq used to run on its own
  // (#1619). Everything about the airing is the manual path's: the same single
  // writer, the same de-duplication, the same priority queue, the same booth
  // log and session turn, so a jingle is one kind of event on air however it
  // was decided. What differs is only WHO decided, and that decision has
  // already been made by the talk-slot planner before this is called — the row
  // stood down for the ident, the quiet gap and the pending clip up there, not
  // here, so this stays free of a second copy of any of it.
  //
  // The counter resets on the HANDOFF, not on air: the jingle reaches
  // jingle-now.txt now and Liquidsoap places it at the next safe boundary, so
  // counting from here is what keeps "1 every N tracks" a count of tracks
  // rather than a count of tracks plus however long the mixer held the press.
  //
  // It resets whether or not a clip was actually drawn, and that is the
  // mixer's behaviour rather than a shortcut: radio.liq's rotate is gated by
  // `source.available`, so a jingle that came due at a boundary where the gate
  // was shut was SKIPPED, not banked — "skipping a jingle is the cheaper miss",
  // in that file's own words, and the station runs slightly under the
  // configured ratio. Banking it here instead would leave the row due on every
  // subsequent minute, holding the seam against the segment director until an
  // empty library was filled or a pending press aged out (up to half an hour).
  // So the offer is spent, the reason is logged, and the next one is N tracks
  // away.
  async playRotateJingle(): Promise<boolean> {
    this._tracksSinceJingle = 0;
    const library = (await jingles.list()).map(j => j.filename);
    const show = session.onAirShow();
    const filename = pickRotateJingle(
      allowedForShow(library, show?.allowedJingles, f => f),
      lastAiredJingleFilename() ?? this._lastRotateJingle,
    );
    if (!filename) {
      this.log('scheduler', library.length
        ? `[jingle] rotate skipped — show "${show?.name}" allows none of the jingles in the library`
        : '[jingle] rotate skipped — the jingle library is empty');
      return false;
    }
    const res = await this.playJingle(filename, { rotate: true });
    if (!res.ok) {
      this.log('scheduler', `[jingle] rotate skipped — "${filename}" ${res.reason}`);
      return false;
    }
    this._lastRotateJingle = filename;
    return true;
  }

  // Retire presses that have been heard, or that are old enough that they never
  // will be. A mixer restart empties jingle_now_queue and loses the request
  // silently, so every entry has to expire on its own — the button must never
  // wedge shut on bookkeeping.
  retirePendingJingles() {
    const now = Date.now();
    for (const [name, p] of this._pendingJingles) {
      if (now - p.at > PENDING_JINGLE_TTL_MS || jingleAiredAtMs(name) >= p.at) {
        this._pendingJingles.delete(name);
      }
    }
  }

  // Watcher-driven, one offer per song. Never put an optional ID behind paid
  // speech, nor retry it mid-song. The real voice serialiser owns playback;
  // the mixer rechecks its live gates when it consumes the annotated intro.
  async maybeAirJingleOverlay() {
    const boundary = this._overlayBoundary;
    const item = this.current;
    if (!boundary || boundary.offered || !item) return;
    const s = settings.get();
    const placement = jinglePlacement(s);
    // The previous song's stamp governs when this one's opening clears.
    const openingMs = Math.max(s.crossfadeDuration, this.history[0]?.track.crossSec ?? 0) * 1000;
    const pendingTalk = () => !!this._pendingVoice || this._talkInFlight > 0
      || session.handoffInProgress() || !!session.pendingHandoff();
    this.retirePendingJingles();
    const due = overlayDue({
      placement, ratio: s.jingleRatio,
      tracksSinceOverlay: this._tracksSinceOverlay, tracksSinceJingle: this._tracksSinceJingle,
    });
    const decision = overlayOffer({
      due, elapsedMs: Date.now() - boundary.at, crossfadeMs: openingMs, headWindowMs: OVERLAY_HEAD_WINDOW_MS,
      trackVoice: boundary.speech || !!(item.introScript || item.introWav || item.introAired || item.bedded || item.stemSeam),
      voiceBusy: voiceBusy(), pendingTalk: pendingTalk(),
      pendingJingle: this._pendingJingles.size > 0,
    });
    if (decision === 'wait') return;
    boundary.offered = true; // claim before any await; watcher ticks can overlap
    if (!due) return;
    this._tracksSinceOverlay = 0; // unsafe offers are spent, never banked
    this.persist();
    if (decision !== 'draw') return;
    try {
      const library = await jingles.list();
      const show = session.onAirShow();
      const catalog = allowedForShow(library, show?.allowedJingles, j => j.filename);
      const filename = pickRotateJingle(
        catalog.map(j => j.filename),
        lastAiredJingleFilename() ?? this._lastRotateJingle,
      );
      if (!filename) {
        if (library.length) this.log('scheduler', `[jingle] over-music ID skipped — show "${show?.name}" allows none of the jingles in the library`);
        return;
      }
      const path = await jingles.getPath(filename);
      if (!path) return;
      const clipMs = measuredClipDurationMs(path);
      // The shared serialiser caps its hold. A clip it cannot hold in full
      // belongs between songs, as does an import we cannot measure locally.
      if (clipMs == null) return;
      const windowMs = speechDurationMs(path, '');
      if (windowMs >= VOICE_HOLD_MAX_MS) return;
      const mixer = await this._overlayMixerStatus();
      if (!mixer) return;
      // This song's stamp governs its EXIT. The previous song's stamp above
      // only governs when its opening clears; adaptive stamps can differ even
      // with a zero station default. Unstamped songs use the running mixer.
      const exitCrossfadeMs = item.track.crossSec != null && item.track.crossSec >= 0
        ? item.track.crossSec * 1000 : mixer.crossfadeMs;
      // Same opening window as the offer. The running mixer's crossfade joins
      // the bound because it can outlast the saved one until a restart.
      const crossfadeMs = Math.max(openingMs, mixer.crossfadeMs);
      const checkedAt = Date.now();
      const stillSafe = () => {
        const live = settings.get();
        const elapsedMs = Date.now() - boundary.at;
        return this._overlayBoundary === boundary && this.current === item && !boundary.speech
          && overlayEnabled(jinglePlacement(live), live.jingleRatio)
          && !pendingTalk() && !this._pendingJingles.size
          && overlayOpening({ elapsedMs, crossfadeMs, headWindowMs: OVERLAY_HEAD_WINDOW_MS }) === 'open'
          && overlayFits({
            elapsedMs,
            windowMs: windowMs + HANDOFF_TO_AIR_MS,
            remainingMs: mixer.remainingMs - (Date.now() - checkedAt),
            exitCrossfadeMs,
            runwayMs: vocalRunwayMs(item.track),
          });
      };
      if (!stillSafe()) return;
      const text = catalog.find(j => j.filename === filename)?.text || filename;
      const seg: SegmentDesc = { kind: 'jingle', channel: 'intro', text, meta: { ...VERBATIM_META } };
      const handoff = await this._airVoice(config.liquidsoap.introFile, path, text, 0, {
        skipIfBusy: true, beforeWrite: stillSafe, jingleOverlay: true, jingleOverlayTrackAt: boundary.at,
      });
      if (!handoff) return;
      this._lastRotateJingle = filename;
      this.persist();
      // A mixer can reject a racing offer. Only its actual-start marker earns
      // a booth/session entry; an optional ID is never reported as estimated.
      if (await handoff.aired != null) await this.onSpoken(handoff, seg);
    } catch (err) {
      this.log('scheduler', `[jingle] overlay skipped — ${(err as Error).message}`);
    }
  }

  // Called by the now-playing watcher when Liquidsoap reports a new track.
  onTrackStarted(np: NowPlaying | null) {
    if (!np || !np.title) return;
    const key = `${np.subsonic_id || ''}|${np.title}|${np.artist || ''}`;
    if (key === this.lastSeenKey) return;

    // Stem-blend safety guard: metadata matching a NOT-YET-SENT upcoming item
    // means a rendered clip annotated as that track is airing while the track
    // itself never reached Liquidsoap (a restart between the pair drain and the
    // clip, or a missed deadline). Consuming it as "played" would orphan it —
    // the clip ends, Liquidsoap falls to auto.m3u, and the track the clip just
    // introduced never airs. Force-drain NOW (bypassing the pair hold) and leave
    // this fire unprocessed: lastSeenKey stays unset, so the track's REAL fire
    // re-enters and the normal consume path takes over.
    if (np.subsonic_id && this.upcoming.some(u => !u.sent && u.track.id === np.subsonic_id)) {
      this.log('scheduler', `"${np.title}" fired while its queue item was still unsent — force-draining it (clip-as-track guard)`);
      void this.drainToLiquidsoap(true);
      return;
    }
    this.lastSeenKey = key;
    // The rotate's own clock (#1619). Only real MUSIC boundaries reach here —
    // a bed branches before now-playing.json's title gate and a jingle is
    // captured outside music_meta entirely — so this counts the same thing
    // radio.liq's `rotate(weights=[1, jingle_ratio()])` counted, and the
    // controller can draw the stinger the mixer used to draw itself.
    this._tracksSinceJingle++;
    this._tracksSinceOverlay++;
    const incoming = this.upcoming[this.matchUpcomingIndex(np)];
    const timestampMs = Number(np.timestamp) * 1000;
    this._overlayBoundary = {
      at: Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : Date.now(),
      speech: !!(incoming?.introScript || incoming?.introWav || incoming?.bedded || this._pendingVoice),
      offered: false,
    };

    setStreamOffAir(false);

    // A fresh track boundary — air any boundary-deferred segment (station
    // ident) now, unless this boundary already carries the incoming track's own
    // link/intro, in which case the ident holds for the next one (#1258). `np`
    // is passed so it can see that item while it's still in `upcoming` — the
    // consume+splice below happens after this, and the decision is made before
    // this call's first await. Fire-and-forget for the same reason as airIntro:
    // must not stall the watcher tick.
    void this.airPendingVoice(np);

    // Snapshot the outgoing track BEFORE the history roll mutates `this.current`
    // — scrobble.onTrackEvent below needs the previous play + its start time
    // to compute eligibility against Last.fm's >50% / >4min rule.
    const outgoingPrev = this.current
      ? { track: this.current.track, startedAt: this.current.startedAt }
      : null;

    // Roll previous current into history
    if (this.current) {
      const endedAt = new Date().toISOString();
      // The idle-pause bookkeeping (#2403) only shifts the live clock; a
      // history row keeps the raw air time and nothing else.
      const { pausedMs: _pausedMs, pausedAt: _pausedAt, heardDelayMs: _heardDelayMs, ...played } = this.current;
      this.history.unshift({ ...played, endedAt });
      this.history = this.history.slice(0, 50);
      // Append to the rolling 24h sidecar used by the picker's recents window.
      // history is in-memory only and capped at 50 (~3h of plays) — too short
      // to catch the 2-3h repeat interval we've seen on the live station.
      const t = this.current.track;
      if (t) {
        this._recentPlays.unshift({
          id: t.id || null,
          title: t.title || null,
          artist: t.artist || null,
          // For the album cooldown (#1485 FR 3). The compilation flags are NOT
          // carried: albumKey exempts on the CANDIDATE side, which is the side
          // holding them (a library row carries both; a Subsonic-sourced play
          // often carries neither), and a block needs both sides to key alike.
          album: t.album || null,
          endedAt,
        });
        this._recentPlays = this._recentPlays.slice(0, config.queue.recentPlaysMax);
        this.persistRecentPlays();
      }
    }

    // Match upcoming by subsonic_id first (reliable), fall back to title+artist
    // for older items that pre-date the id annotation. Same matcher
    // airPendingVoice used above, so the two always agree on the incoming item.
    const idx = this.matchUpcomingIndex(np);

    // A new track on air: whatever a fade was ending is over (the mixer's own
    // on_meta has already cancelled its ramp).
    this._fade = null;
    if (idx >= 0) {
      // Drop everything ahead of the match too: the queue is strictly FIFO, so
      // `idx > 0` means Liquidsoap already consumed those items — only possible
      // after a controller restart that missed their transitions. Splicing them
      // here keeps recovered zombies from lingering in "Up next" forever.
      const consumed = this.upcoming.splice(0, idx + 1);
      // The rows ahead of the match played unseen: their drops' changes have
      // passed. The match's own drops ride on to `current` and air below.
      this.settleRemovedDrops(consumed.slice(0, -1), 'played-unseen');
      if (idx > 0) {
        this.log('scheduler',
          `Dropped ${idx} queue item(s) Liquidsoap played during the downtime`);
      }
      const item = consumed[consumed.length - 1];
      const source = playSource(item);
      const inbound = this.history[0]?.stemBlend;
      const observedEntry = inbound?.entryPath && item.stemSeam && inbound.incomingTrackId === item.track.id
        ? inbound.entryOutputAt ?? (inbound.entryPath === np.filename && typeof np.outputStartedAt === 'number'
          ? np.outputStartedAt : Date.now())
        : Date.now();
      this.current = { ...item, startedAt: new Date(observedEntry).toISOString(), source };
      if (item.gridExitBaselineSec != null && typeof np.cueOutSec === 'number'
        && (np.cueOutSec === item.cueOutSec || np.cueOutSec === item.gridExitBaselineSec)) {
        this.current.cueOutSec = np.cueOutSec;
      }
      // The mixer reports the grid cross it verified for this track's exit. A
      // proposal it did not take (a failed hash proof, an older mixer that
      // reports nothing) leaves the exit on the track's own stamp.
      this.current.gridCrossSec = keptGridCrossSec(item.gridCrossSec, np.gridCrossSec);
      // A timed-out intro pre-render is keyed by the queued item. The current
      // item is a spread clone, so carry the lifecycle across that identity
      // hand-off before airIntro tries to reuse it.
      this._introRenders.transfer(item, this.current);
      // A bed can start publishing the link before the song starts. Keep
      // waiting for that same publication after cloning the queued item.
      const introPublication = this._introPublications.get(item);
      if (introPublication) this.trackIntroPublication(this.current, introPublication);
      this.log('playing', `${np.title} — ${np.artist}`, { requestedBy: item.requestedBy, source });
      // Something the queue put on air: a coast that predates it can hold it,
      // so the next moment picking stops checks the file (#1992).
      this._coastHandover.aired();
      // A tracked item matched → controller and Liquidsoap are in sync; clear any
      // dj_queue-empty desync streak accumulated from prior untracked plays.
      this._emptyDjQueueStreak = 0;
      // Transition stinger armed at drain (applyMixTransition) — fired HERE
      // because the crossfade this stinger was sized for is airing right now.
      // Re-gated on the live toggle: the operator may have switched SFX off
      // in the minutes between drain and air.
      if (item.transitionSfx && settings.get().sfx?.enabled) {
        void this.playSfx(item.transitionSfx);
      }
      // Air this track's intro now it is on air (#189). Fire-and-forget: the
      // writeHandoff can block for maxWaitMs and must not stall the watcher
      // tick. Uses the live `this.current` so introAired lands on the tracked
      // object, and passes the REAL predecessor for the stale-link drop.
      void this.airIntro(this.current, this.history[0]?.track || null);
    } else {
      // Not a tracked request → auto-playlist or jingle.
      // If we see untracked plays while there are sent items in `upcoming`,
      // those items might no longer be in Liquidsoap's dj_queue (e.g. after a restart).
      // Reconcile with the live dj_queue to clean up any stale entries.
      const handedOverPending = this.upcoming.some(i => i.sent);
      if (handedOverPending) {
        void this.reconcileWithDjQueue();
      }
      // Was it the coast the controller wrote? Warn only, never skip (#2213).
      const play = { id: np.subsonic_id || null, title: np.title, artist: np.artist || null };
      if (offCoastVerdict({ play, ledger: coastLedger(), handedOverPending, now: Date.now() }).warn) {
        const show = settings.resolveActiveShow();
        this.log('scheduler', offCoastWarning(play, show?.name ?? null, !!(show?.playlistStrict && show.playlistIds?.length)));
      }
      this.current = {
        track: {
          id: np.subsonic_id || null,
          title: np.title,
          artist: np.artist,
          album: np.album,
        },
        requestedBy: null,
        libraryMix: libraryMixOf(np.subsonic_id),
        startedAt: new Date().toISOString(),
        source: 'auto',
      };
      this.log('playing', `${np.title} — ${np.artist}`, { source: 'auto' });
    }

    const outgoingFlow = this.history[0]?.flow;
    if (outgoingFlow && outgoingFlow.occurrenceId !== this.current?.flow?.occurrenceId) {
      const interrupted = this.upcoming.some(item => item.flow?.occurrenceId === outgoingFlow.occurrenceId);
      this.upcoming = this.upcoming.filter(item => item.flow?.occurrenceId !== outgoingFlow.occurrenceId);
      if (interrupted) this.log('scheduler', `Sub/Flow “${outgoingFlow.label}” was interrupted; cancelled its remaining members.`);
      setTimeout(() => { void discardFlow(outgoingFlow).catch(() => {}); }, 30_000).unref();
    }
    expectFlowPlayback(!!this.current?.flow || this.upcoming.some(item => item.flow));

    // The outgoing show's confirmed final track hands the mixer's rotate the
    // incoming show's jingle list now, before the seam that ends it (#2367).
    // Ahead of the handoff runner, which first awaits the track's intro.
    void this._onMusicStartedForJingles(this.current?.track ?? null);

    // Every real music start can confirm an overdue handoff, including an
    // untracked auto-playlist fallback. The runner waits for a tracked intro's
    // complete publication before taking the voice chain behind it.
    void this.runArmedBoundaryHandoff();

    // Record the play into the live session's chat history.
    session.appendTurn({
      role: 'track', kind: 'play',
      text: `▶ "${this.current.track.title}" by ${this.current.track.artist || 'unknown'}`,
      meta: { source: this.current.source, requestedBy: this.current.requestedBy || null },
    });

    // The show on air right now — stamped onto the durable play record (and the
    // event log) so history can answer "what show was this on" without
    // correlating session archives after the fact.
    const onAirShow = session.getSession()?.show || null;

    // The seam record: how this track came in, the DJ's ask on it, and every
    // armed gesture a strip took back (#1829). Labels what the controller
    // ARMED — see seamRecordAtPlay for what a jingle, bed or break between the
    // two songs does to it. An entry gesture stranded by a jingle is noted as
    // a drop here, the one strip that happens in the mixer rather than the drain.
    const prevStartedMs = outgoingPrev?.startedAt ? Date.parse(outgoingPrev.startedAt) : NaN;
    const interposed = interposedSince(prevStartedMs);
    const seam = seamRecordAtPlay(outgoingPrev, this.current, interposed);
    for (const k of seam.stranded) this.noteDrop(this.current.track, k, 'jingle-seam');
    this._airedSeam = { item: this.current, label: seam.label };
    // After a between-tracks jingle the track is heard a tail and a jingle
    // after its stamp (#2519). With nothing interposed yet, the marker may
    // still be on its way: look again on the next ticks.
    this._jingleSeamRecheck = null;
    if (interposed === 'jingle') this.stampHeardDelay(this.current, outgoingPrev);
    else if (!interposed && Number.isFinite(prevStartedMs)) {
      this._jingleSeamRecheck = { item: this.current, outgoing: outgoingPrev, prevStartedMs, ticksLeft: HEARD_RECHECK_TICKS };
    }
    const transitionAsk = this.current.track.transitionAsk ?? null;
    const transitionDrops = this.current.track.mixDrops?.length ? this.current.track.mixDrops : null;

    // Milestone on the unified timeline — the anchor each pick trace hangs off.
    logEvent('track.play', {
      title: this.current.track.title,
      artist: this.current.track.artist || null,
      // Carried so backfillRecentPlaysFromEvents can rebuild album keys after a
      // restart. Without it the album cooldown forgets everything the sidecar
      // didn't hold, which on a fresh boot is most of the window.
      album: this.current.track.album || null,
      source: this.current.source,
      requestedBy: this.current.requestedBy || null,
      show: onAirShow?.name || null,
      transition: seam.label,
      transitionAsk,
      transitionDrops,
      // The operator's ask on this track (#2511), when one rode it; its side
      // replaced the DJ's ask above. Event only: the plays row keeps the DJ's.
      ...(this.current.track.operatorAsk ? { transitionOperatorAsk: this.current.track.operatorAsk } : {}),
    });

    // Durable play history (library.db `plays`) — backs the admin Library
    // History tab. Fire-and-forget: a failed insert must never stall the
    // watcher tick, and the facade already swallows DB-not-open races.
    void library.recordPlay({
      trackId: this.current.track.id || null,
      title: this.current.track.title || null,
      artist: this.current.track.artist || null,
      album: this.current.track.album || null,
      playedAt: this.current.startedAt || new Date().toISOString(),
      source: this.current.source || null,
      requestedBy: this.current.requestedBy || null,
      showId: onAirShow?.id || null,
      showName: onAirShow?.name || null,
      transition: seam.label,
      transitionAsk,
      transitionDrops,
    });

    // `sourceTrackId` is the id from the music backend (Subsonic/Navidrome, or
    // whatever a router fronts), so a relay can resolve the exact library item
    // instead of fuzzy-matching artist+title (#1250). Same id `recordPlay` and
    // `scrobble` already take below. Null when the annotated URI carried no
    // `subsonic_id` — untracked auto-playlist plays, mainly — so consumers must
    // handle its absence. Deliberately NOT folded into `source`: that field
    // means how the track got queued (auto | ai | request | operator) and existing relays
    // branch on it.
    const trackPayload = {
      title: this.current.track.title,
      artist: this.current.track.artist || null,
      album: this.current.track.album || null,
      sourceTrackId: this.current.track.id || null,
      source: this.current.source,
      requestedBy: this.current.requestedBy || null,
    };

    // Outbound fan-out — fire-and-forget; never blocks the picker path.
    // Optional listener gate (webhooksPolicy.trackPlayListenerGated): fail-closed
    // like scrobble — see scrobble.ts. Silent skip when gated and count unknown.
    const gated = !!settings.get()?.webhooksPolicy?.trackPlayListenerGated;
    if (gated) {
      const listeners = presentListeners();
      if (listeners !== null) {
        webhooks.notify('track.play', { ...trackPayload, listeners });
      }
    } else {
      webhooks.notify('track.play', trackPayload);
    }

    // LRCLIB synced-lyrics fallback (music/lyrics-sources.ts): the second
    // chance after push()'s lookup, and the only one for an auto-playlist
    // track, a stream buffer before any listener hears it. Fire-and-forget,
    // and gated inside on the operator's switch.
    lyricsSources.onTrackStarted(this.current.track.id || null);

    // Last.fm / ListenBrainz — also fire-and-forget. Internally gated on
    // listener count > 0 (fail-closed) and per-backend enable flags.
    scrobble.onTrackEvent({
      outgoing: outgoingPrev?.track
        ? {
            id: outgoingPrev.track.id || null,
            title: outgoingPrev.track.title || null,
            artist: outgoingPrev.track.artist || null,
            album: outgoingPrev.track.album || null,
            duration: outgoingPrev.track.duration ?? null,
          }
        : null,
      outgoingStartedAt: outgoingPrev?.startedAt || null,
      incoming: {
        id: this.current.track.id || null,
        title: this.current.track.title || null,
        artist: this.current.track.artist || null,
        album: this.current.track.album || null,
        duration: this.current.track.duration ?? null,
      },
    });

    this.persist();  // upcoming/current/history all just changed

    // Auto-DJ: when nothing is queued, hand a "track started" event to the
    // session DJ agent — it picks the next track and, on the link cadence,
    // writes a between-track link to air over what just started. Fire-and-
    // forget: the pick lands in Liquidsoap's dj_queue before this track ends.
    // Listener requests bring their own intro and don't count toward the gap.
    // When nobody is listening (and the pause toggle is on) skip the pick —
    // `upcoming` stays empty and Liquidsoap coasts on the auto playlist. The
    // watcher still gets onTrackStarted events for those auto tracks, so the
    // first transition after a listener returns re-enters this block.
    const isAutonomous = this.current.source === 'auto' || this.current.source === 'ai';
    if (this.upcoming.length === 0 && !this.pickerBusy) {
      const closed = this.pickGateClosed();
      if (!closed) this.runPickCycle({ isAutonomous });
      // Closed: the coast takes over when this track ends, so the scheduler can
      // check the fallback is not holding what the queue just aired (#1975).
      else this.handOverToCoast(closed);
    }
  }

  // Why the auto-DJ will not pick into an empty slot now, or null when it will:
  // the one gate every empty-slot path asks (#1992). The daily token cap's hard
  // tier is not here: the cycle still runs under it (session roll, programme,
  // handoff) and only its pick stands down, so runPickCycle reports that one.
  pickGateClosed(): HandoverReason | null {
    // The station mode is the outer gate (broadcast/station-mode.ts): in
    // Manual, and Assist until it exists, nothing picks by itself.
    if (!aiOnAir()) return 'manual-mode';
    if (!this.autoPick) return 'auto-pick-off';
    return djCallsAllowed() ? null : 'listeners';
  }

  // Is the station mode what holds the AI's own picks? The pick paths ask this
  // once more as a pick lands (dj-agent/enqueue.ts enqueuePick), so nothing the
  // AI chose reaches the queue after a switch out of Auto, and a steer started
  // meanwhile says nothing will follow its opening tracks (routes/steer.ts).
  // Only the station mode withdraws a pick: one in flight when auto-pick goes
  // off, or when the last listener leaves, still lands as it always did.
  stationHoldsPicks(): boolean {
    return this.pickGateClosed() === 'manual-mode';
  }

  // Picking has stopped with nothing queued, so the coast takes over when the
  // track on air ends. Reports it once per stretch: the edge fires only if a
  // queued track started since the last report (#1975, #1992).
  handOverToCoast(reason: HandoverReason) {
    if (this._coastHandover.held()) notifyCoastHandover(reason);
  }

  // The operator's auto-pick switch (POST /auto-pick). Turned off with nothing
  // queued and no pick in flight, the track on air is already the last thing
  // the queue will play, and no boundary comes before the coast (#1992). A pick
  // in flight reports it from its own tail if it ends without one.
  setAutoPick(on: boolean) {
    this.autoPick = on;
    if (!on && this.upcoming.length === 0 && !this.pickerBusy) this.handOverToCoast('auto-pick-off');
  }

  // The two operator switches as they act on air: each is a switch WITHIN Auto,
  // so in Manual (and Assist until it exists) both read off whatever the
  // in-memory switch holds. In Auto they are the switches, byte for byte.
  effectiveAutoPick(): boolean {
    return aiOnAir() && this.autoPick;
  }

  effectiveAutoLink(): boolean {
    return aiOnAir() && this.autoLink;
  }

  // The station left Auto (or came back). Leaving it with nothing queued and
  // no pick in flight makes the track on air the last the queue will play, so
  // the coast takes over at its end with no boundary before it, exactly as
  // switching auto-pick off does (#1992). A pick in flight is withdrawn as it
  // lands (stationHoldsPicks) and reports the handover from its own tail.
  onStationModeChanged(next: StationModeView, prev: StationModeView) {
    this.log('scheduler', `station mode ${prev.mode} → ${next.mode}`
      + (next.reason === 'auto-return' ? ` (auto-return: no DJ track queued or on air for ${prev.autoReturn.minutes} min)` : '')
      + (next.mode === 'assist' && next.runsAs === 'manual' ? ' (runs as Manual until Assist exists)' : '')
      + (next.via ? ` (${next.via === 'web-admin' ? 'web admin' : 'API'})` : ''));
    if (next.runsAs !== 'auto' && prev.runsAs === 'auto' && this.upcoming.length === 0 && !this.pickerBusy) {
      this.handOverToCoast('manual-mode');
    }
    // Any change of mode starts the auto-return clock again (S19): a switch by
    // hand is an operator on-air write, and a return to Auto stops it.
    this._autoReturn = { emptySince: null, lastPress: Date.now() };
  }

  // Auto-return (S19, auto-return-policy.ts). Looks at the station, moves the
  // clock to match, and says when it fires. Called from the watcher tick and
  // from every read of the mode, so a read shows the same deadline the tick
  // acts on; looking never resets a running clock.
  autoReturnNow(now = Date.now()): { runs: boolean; minutes: number; at: number | null } {
    // aiOnAir(), never stationModeView(): every mode view calls back in here.
    const runs = autoReturn.clockRuns(aiOnAir() ? 'auto' : 'manual', this.upcoming, this.current);
    this._autoReturn = autoReturn.observe(this._autoReturn, runs, now);
    const minutes = autoReturn.autoReturnMinutes();
    return { runs, minutes, at: autoReturn.deadline(this._autoReturn, runs, minutes) };
  }

  autoReturnView(now = Date.now()): StationModeAutoReturn {
    const { minutes, at } = this.autoReturnNow(now);
    return autoReturn.autoReturnView(at, minutes);
  }

  // An operator on-air write (middleware/operator-on-air.ts): the clock starts
  // again from now. Recorded in any mode, so the last press before a switch
  // into Manual is never older than the switch itself.
  noteOperatorOnAir(now = Date.now()) {
    this._autoReturn = autoReturn.press(this._autoReturn, now);
  }

  // The watcher tick's half: when the clock is due, the mode goes back to Auto
  // through setStationMode, the path a switch by hand takes, persisted, with
  // reason auto-return. One attempt in flight at a time; a failed write is
  // logged and tried again on a later tick, and the station stays as it was.
  // The write waits its turn behind any other mode write, so it asks again
  // there: a press or a DJ track that landed meanwhile keeps the desk.
  maybeAutoReturn(now = Date.now()) {
    if (this._autoReturnFiring) return;
    const isDue = () => {
      const { runs, minutes } = this.autoReturnNow(now);
      return autoReturn.due(this._autoReturn, runs, minutes, now);
    };
    if (!isDue()) return;
    this._autoReturnFiring = true;
    void setStationMode('auto', { reason: 'auto-return', stillWanted: isDue })
      .catch((err: Error) => this.log('error', `auto-return: could not switch back to Auto: ${err.message}`))
      .finally(() => { this._autoReturnFiring = false; });
  }

  async runArmedBoundaryHandoff({
    getContext = getFullContext,
    preparePlan = programme.prepareBoundaryPlan,
    runHandoff = (ctx: session.SessionContext) => djAgent.runPersonaHandoff(this, ctx),
  }: {
    getContext?: typeof getFullContext;
    preparePlan?: typeof programme.prepareBoundaryPlan;
    runHandoff?: (ctx: session.SessionContext) => Promise<void>;
  } = {}) {
    const item = this.current;
    if (!item) return;
    try {
      await this._introPublications.get(item);
      // A slow intro may finish after another track starts. Its old runner
      // must not claim that newer track's boundary or overtake its intro.
      if (this.current !== item) return;
      if (!session.confirmBoundaryHandoffTrack(item.track)) return;
      const contextAt = session.boundaryHandoffContextAt();
      if (!contextAt) return;
      const ctx = await getContext(contextAt);
      await preparePlan(ctx);
      if (this.current !== item || !session.boundaryHandoffReadyForTrack(item.track)) return;
      if (talkOnlyBetweenTracks()) {
        await withTalkAir('next-track', () => runHandoff(ctx));
      } else {
        await runHandoff(ctx);
      }
    } catch (err) {
      this.log('error', `Boundary handoff failed: ${(err as Error).message}`);
    } finally {
      this.armHandoffGenerationFallback();
    }
  }

  // Seconds a held, not-yet-drained item will actually air. Resolves the cap
  // and trim exactly as drainToLiquidsoap will when it sends the item (wall-clock
  // show, requests exempt), so the pick look-ahead and the drain agree on how
  // long the anchor plays. Null when its length is unknown.
  heldPlayableSec(item: QueueItem): number | null {
    if (item.flow) return Number(item.track.duration) || null;
    const trim = silenceTrim.resolveSilenceTrim(item.track);
    return heldAnchorPlayableSec({
      durationSec: knownDurationSec(item.track),
      maxTrackSec: item.requestedBy ? null : settings.effectiveTrackLengthLimits().playbackMaxSec,
      cueOutSecs: [trim.cueOutSec, item.cueOutSec],
      // The later of the two, as the drain takes it.
      cueInSec: Math.max(trim.cueInSec ?? 0, this.plannedCueInSec(item) ?? 0) || null,
    });
  }

  // The look-ahead of a pick cycle (queue/pure.ts pickLeadSec), less the Hot
  // Mix overlap already planned into the held anchor: it fades in that much
  // before the track ahead of it ends. A Hot Mix show also starts its
  // tracks up to a minute in (heldPlayableSec), and a forecast that missed both
  // put links 92-149 s out, so airIntro dropped them for their clock. The seam
  // out of the anchor is not planned until its drain, so its overlap stays in.
  pickLeadSecBehind(anchor: QueueItem | null): number | null {
    // 0 (unknown) keeps pickLeadSec's "held, length unknown → no look-ahead";
    // null would read as "no held anchor" instead.
    if (!anchor) return pickLeadSec(this.remainingSecOnAir(), null);
    // A pick made ahead (maybeDeadlinePick) has a track waiting between the
    // on-air one and its anchor. remainingUntilItemAirs counts its length and
    // every overlap up to it, so only the seam into the anchor is left.
    const lead = pickLeadSec(this.remainingUntilItemAirs(anchor), this.heldPlayableSec(anchor) ?? 0);
    const ahead = this.upcoming.slice(0, Math.max(0, this.upcoming.indexOf(anchor))).filter(i => i.sent).at(-1) ?? this.current;
    return lead == null ? null : Math.max(0, lead - (hotMixLeadSec(ahead) ?? 0));
  }

  // A pick cycle that arms on the track already on air (no held anchor) has
  // also passed the music start that hands the mixer's rotate the incoming
  // show's jingle list (onTrackStarted, #2367), so this hands it over. It runs
  // straight after the arm, ahead of the boundary plan and the mic-pass render,
  // which can take much of a short final track: seen live, armed five seconds
  // into the final track with the pair rendered eighteen seconds later, and the
  // list changed only at the roll. jingleShowSync re-checks that the record
  // names the on-air track. Not private: scripts/jingle-show-list.test.ts.
  confirmOnAirJingleList(armed: boolean, pickAnchorItem: QueueItem | null): boolean {
    if (!armed || pickAnchorItem) return false;
    void this._onMusicStartedForJingles(this.current?.track ?? null);
    return true;
  }

  // A pick cycle that arms the boundary handoff with NO held anchor records the
  // track already on air as the outgoing show's final track
  // (armBoundaryHandoff(pickCtx, this.current.track)). The pair is released by
  // that track's confirmed START — onTrackStarted → runArmedBoundaryHandoff —
  // and that start has already happened, so without this nothing speaks until
  // the six-minute overdue relax hands it to whatever track comes next. Seen
  // live: armed 36s into the 22:55 track for a 23:00 boundary, aired at 23:09
  // over the middle of the incoming show's second song. The deadline path
  // (held anchor) is left alone: its final track has not started yet.
  // Fire-and-forget, like onTrackStarted: the render must not hold the pick.
  // Not private: scripts/handoff-armed-on-air.test.ts drives it.
  confirmOnAirBoundaryHandoff(armed: boolean, pickAnchorItem: QueueItem | null): boolean {
    if (!armed || pickAnchorItem) return false;
    if (!session.boundaryHandoffReadyForTrack(this.current?.track ?? null)) return false;
    void this.runArmedBoundaryHandoff()
      .catch(err => this.log('error', `Boundary handoff failed: ${(err as Error).message}`));
    return true;
  }

  // One full DJ pick cycle: session roll, programme plan, persona handoff, link
  // cadence, pick. `pickAnchorItem` lets maybeDeadlinePick run the same cycle
  // against the HELD item this selection is intended to follow — `current` is
  // one track too early there for the event text, run seed and back-announce.
  // This is a captured pick-cycle anchor, not a promise that no request can
  // append behind the held item while the asynchronous selection is running.
  // Fire-and-forget; pickerBusy is the reentry guard.
  runPickCycle({ isAutonomous, pickAnchorItem = null }: { isAutonomous: boolean; pickAnchorItem?: QueueItem | null }) {
    let wantLink = false;
    if (this.autoLink && isAutonomous && this.history[0]) {
      this.tracksUntilLink--;
      if (this.tracksUntilLink <= 0) {
        this.tracksUntilLink = pickLinkInterval();
        wantLink = true;
      }
    }
    this.pickerBusy = true;
    (async () => {
      let outcome: 'capped' | undefined;
      try {
        // The pick made now airs when the track it FOLLOWS ends, so near a show
        // boundary the rules to pick by are the NEXT show's. PICK_SHOW_LOOKAHEAD_SEC
        // probes a little past the expected start so a pick beginning just shy
        // of the boundary — and playing mostly inside the new show — counts as
        // the new show's.
        //
        // The lead is what REMAINS of the on-air track, never its full duration:
        // this cycle also runs from the deadline backstop and from boot
        // recovery, part-way through a track, where the elapsed part would push
        // `showAt` over the next boundary early (#1205). With a held pick anchor
        // (deadline path) the pick follows the HELD track instead, so the lead
        // adds that track's length — the span it will AIR, after the length
        // cap and trim the drain has not stamped on it yet, never its raw
        // tagged duration. Unknown clock → no look-ahead.
        //
        // This ONE date then drives the whole boundary sequence below — roll,
        // episode plan, mic-pass, episode hook — not just the pick. Leaving the
        // roll and handoff on the live clock is what let the two disagree: at
        // 09:58 the live grid still says "morning show", so the roll never fired
        // here and the :00 cron won it mid-song, airing the changeover track
        // (already picked under the incoming brief) BEFORE anyone handed over.
        // With one date there is no second date to disagree with.
        const leadSec = this.pickLeadSecBehind(pickAnchorItem);
        const forecastNow = Date.now();
        const nextBoundaryAt = showBoundary.nextShowBoundaryMs(forecastNow, 6 * 3600);
        const showAt = pickShowDate(forecastNow, leadSec, nextBoundaryAt);
        const pickCtx = await prepareEpisodeContext(await getFullContext(showAt ?? undefined));
        const liveCtx = await prepareEpisodeContext(await getFullContext());
        await session.maybeRoll(liveCtx);
        // Keep the live session and roster outgoing until the actual boundary.
        // The look-ahead context is only for selecting the track that follows.
        const finalTrack = pickAnchorItem?.track ?? this.current?.track ?? null;
        const finalTrackHandoff = handoffAnchorReachesBoundary(forecastNow, leadSec, nextBoundaryAt)
          && session.armBoundaryHandoff(pickCtx, finalTrack);
        this.confirmOnAirJingleList(finalTrackHandoff, pickAnchorItem);
        if (finalTrackHandoff) {
          try {
            await programme.prepareBoundaryPlan(pickCtx);
          } catch (err) {
            this.log('error', `Incoming programme plan failed: ${(err as Error).message}`);
          }
        }
        // Plan a programme episode BEFORE the mic-pass so a handoff into a
        // programme show can weave the episode angle into its greeting.
        try {
          await programme.ensurePlan(liveCtx);
        } catch (err) {
          this.log('error', `Programme plan failed: ${(err as Error).message}`);
        }
        // If that roll crossed a persona boundary, air the mic-pass first
        // (sign-off + greeting) so it plays before the incoming DJ's first
        // pick. Guarded so a handoff failure never blocks the next track.
        // Drop a still-unaired ident first — airPendingVoice ran earlier in
        // this same tick, before the roll above existed to be seen.
        // (Under pair-drain the cycle fires near the on-air track's END, so
        // the mic-pass lands over its outro into the transition — a working
        // DJ's hand-off spot; deliberate, see stem-transitions research.)
        try {
          // A deadline pick runs while the track BEFORE pickAnchorItem is still
          // live. It may prepare the handoff, but confirmed playback of that
          // recorded final track is what lets runArmedBoundaryHandoff speak.
          const pendingMicPass = !!session.pendingHandoff();
          if (pendingMicPass
              && !session.boundaryHandoffAwaitsTrack()
              && !(finalTrackHandoff && pickAnchorItem)) {
            this.dropPendingVoice('the show handoff covers this boundary');
            const handoffCtx = finalTrackHandoff ? pickCtx : liveCtx;
            if (finalTrackHandoff && talkOnlyBetweenTracks()) {
              // Render now, then the queue releases the complete pair at the
              // first real seam at/after the scheduled boundary.
              await withTalkAir('next-track', () => djAgent.runPersonaHandoff(this, handoffCtx));
            } else {
              await djAgent.runPersonaHandoff(this, handoffCtx);
            }
          }
        } catch (err) {
          this.log('error', `Persona handoff failed: ${(err as Error).message}`);
        }
        // Armed on the track ALREADY on air: the start that normally releases
        // the pair (onTrackStarted → runArmedBoundaryHandoff) has passed.
        this.confirmOnAirBoundaryHandoff(finalTrackHandoff, pickAnchorItem);
        // Programme shows: open the episode if the hourly cron hasn't
        // already (whichever call site settles the session first wins; the
        // beat flag makes the other a no-op).
        try {
          await programme.onSessionSettled(this, liveCtx);
        } catch (err) {
          this.log('error', `Programme episode hook failed: ${(err as Error).message}`);
        }
        outcome = await djAgent.runTrackEvent(this, pickCtx, {
          // The mic-pass owns this seam; an outgoing link cannot follow it.
          wantLink: wantLink && !finalTrackHandoff,
          showAt,
          pickAnchor: pickAnchorItem?.track ?? null,
          anchorPrior: pickAnchorItem ? this.trackBefore(pickAnchorItem) : null,
        });
      } catch (err) {
        this.log('error', `DJ track event failed: ${(err as Error).message}`);
      } finally {
        this.pickerBusy = false;
        // Ended with nothing queued after picking stopped: the hard cap stood
        // this pick down, or the gate closed while it was in flight and it
        // ended without one, thrown or not. No boundary comes before the coast,
        // so this is the moment. A held anchor airs first and re-arms the edge
        // itself; a pick that failed with the gate open reports nothing (#1992).
        if (this.upcoming.length === 0) {
          const stopped = outcome === 'capped' ? 'token-cap' : this.pickGateClosed();
          if (stopped) this.handOverToCoast(stopped);
        }
      }
    })();
  }

  // Pair-drain deadline routine, run every watcher tick. When the on-air track
  // nears its end and the NEXT track is still held without a successor, fire the
  // pick cycle for that successor — the push() it ends in re-runs the drain
  // loop, which then sends the held item pair-aware.
  //
  // Fires ONLY for the one unsent item, the tail of `upcoming`. Without that
  // condition every tick would pick another track and run the pipeline ahead
  // unbounded; with it, the fresh pick becomes the new held tail whose own
  // deadline is a full track away. The tail is normally the next track to air.
  // With Stem Beats on it may also have one waiting ahead of it that the mixer
  // already holds: a short one, whose start would leave the tail's own render
  // too little time (shouldPickAhead). Past the hard deadline the window closes and drainToLiquidsoap's
  // intrinsic path owns the endgame.
  maybeDeadlinePick() {
    if (this.pickerBusy || this.pickGateClosed()) return;
    if (!this.pairDrainActive()) return;
    if (this.pickAheadDue()) {
      const tail = this.upcoming.at(-1)!;
      this._deadlinePickAt = Date.now();
      this.runPickCycle({ isAutonomous: !tail.requestedBy, pickAnchorItem: tail });
      return;
    }
    // On the clock the drain holds the head by (the seam into it), so the pick
    // gets the same window before that hold ends out of a Hot Mix seam as out
    // of a plain one.
    const rem = seamWindowSec(this.remainingSecOnAir(), hotMixBufferSec(this.current));
    const leadSec = this.upcoming.length > 0
      ? successorPickLeadSec({
          stemMixes: stemBeatsEnabled(),
          hotMix: hotMixOf(settings.resolveActiveShow()) != null,
        })
      : undefined;
    if (!shouldDeadlinePick(rem, leadSec)) return;
    // Attempt cooldown: the watcher tick re-enters every 1.5s for the whole
    // window, so a FAST-failing pick (LLM host down) would otherwise re-fire
    // dozens of times per window. A success stops matching the conditions
    // below on its own; this only meters failed attempts.
    if (Date.now() - this._deadlinePickAt < DEADLINE_PICK_COOLDOWN_SEC * 1000) return;
    if (this.upcoming.length === 0) {
      // Nothing queued at all this close to the end — the track-start pick
      // failed or never fired. Same backstop pick as onTrackStarted's.
      const isAutonomous = this.current?.source === 'auto' || this.current?.source === 'ai';
      this._deadlinePickAt = Date.now();
      this.runPickCycle({ isAutonomous });
      return;
    }
    const head = this.upcoming[0];
    const unsent = this.upcoming.filter(i => !i.sent);
    if (head.sent || unsent.length !== 1 || unsent[0] !== head) return;
    // The held head needs a successor: pick what follows it. Links only ride
    // autonomous seams — a request brings its own intro, mirroring the
    // track-start path's source check.
    this._deadlinePickAt = Date.now();
    this.runPickCycle({ isAutonomous: !head.requestedBy, pickAnchorItem: head });
  }

  // Whether the held tail's successor is due now, with the track ahead of the
  // tail sent and still waiting to air. Same attempt cooldown as above.
  private pickAheadDue(): boolean {
    const tail = this.upcoming.at(-1);
    if (this.upcoming.length < 2 || !tail || tail.sent || !stemBeatsEnabled()) return false;
    if (this.upcoming.slice(0, -1).some(item => !item.sent)) return false;
    const nowMs = Date.now();
    if (nowMs - this._deadlinePickAt < DEADLINE_PICK_COOLDOWN_SEC * 1000) return false;
    // A handoff waiting for its final track owns the next seams.
    if (session.pendingHandoff()) return false;
    return shouldPickAhead({
      untilTailSec: this.remainingUntilItemAirs(tail),
      tailSec: this.heldPlayableSec(tail),
      nowMs,
      boundaryMs: () => showBoundary.nextShowBoundaryMs(nowMs, 6 * 3600),
      lookaheadSec: PICK_SHOW_LOOKAHEAD_SEC,
    });
  }

  // The track ITEM follows: the row ahead of it, else the one on air.
  private trackBefore(item: QueueItem): Track | null {
    const idx = this.upcoming.indexOf(item);
    return (idx > 0 ? this.upcoming[idx - 1].track : this.current?.track) ?? null;
  }

  // Did the pick we just pushed actually become a playable request? (#1405)
  //
  // A resolution failure — the origin answered with a Subsonic error body, the
  // file is gone, the fetch timed out — makes Liquidsoap drop the request
  // silently. Before this probe the controller found out only via
  // reconcileWithDjQueue, which needs three UNTRACKED track starts, i.e. ~3 auto
  // tracks of unfiltered radio for one bad URL. proto_subhttp now reports the
  // checked fetch outcome for this exact handoff; dj_queue membership is not
  // used because resolving requests can be visible OR popped for prefetch.
  // Never throws: this is a safety net over the drain, not part of it.
  async verifyPushResolved(item: QueueItem) {
    const probeId = item.resolveProbeId;
    if (!probeId) return;

    for (let read = 0; read < PUSH_PROBE_MAX_READS; read++) {
      await sleep(PUSH_PROBE_INTERVAL_MS);
      const outcome = await liquidsoapControl.subhttpProbeOutcome(probeId);

      const verdict = probeVerdict({
        // Aired (onTrackStarted spliced it), cancelled, or already reconciled
        // away — all mean this item is no longer ours to verify. So does a
        // row a queue edit took back and sent again (S2): that send carries a
        // new probe id with its own probe, and this one would judge the
        // withdrawn request as a failed push.
        stillQueuedLocally: !!item.sent && this.upcoming.includes(item) && item.resolveProbeId === probeId,
        outcome,
      });
      if (verdict === 'pending') continue;
      if (verdict === 'abandon') return;
      if (verdict === 'resolved') {
        // Seen live in dj_queue: the push landed. Reuse the reconcile sweep's
        // own flag — it means exactly this — and let that sweep own the item
        // from here.
        item.confirmedInLiquidsoap = true;
        this._resolveFailStreak = 0;
        return;
      }
      this.onPushResolveFailed(item);
      return;
    }
  }

  // A push Liquidsoap never resolved: drop the dead item and re-pick now, so a
  // bad URL costs seconds of auto playlist instead of the ~3 tracks the
  // reconcile sweep needs to notice.
  onPushResolveFailed(item: QueueItem) {
    const idx = this.upcoming.indexOf(item);
    if (idx < 0) return;  // raced with a cancel/air between verdict and action
    const before = [...this.upcoming];
    this.upcoming.splice(idx, 1);
    this.settleRemovedDrops(before, 'push-failed');
    if (item.resolveProbeId) recordPlaybackFailure({
      attemptId: item.resolveProbeId,
      sourceTrackId: item.track?.id,
      title: item.track?.title, artist: item.track?.artist, album: item.track?.album,
      // The source the track would have aired with, by the same rule.
      source: playSource(item),
    });
    this._resolveFailStreak++;
    this.persist();

    const who = item.requestedBy ? ` (requested by ${item.requestedBy})` : '';
    this.log('error',
      `Liquidsoap never resolved "${item.track?.title || 'unknown'} — ${item.track?.artist || 'unknown'}"${who}: it left dj_queue without airing. The music source returned an error instead of audio, or the file is missing/unreadable — check the broadcast log for a "protocol.subhttp" line and the music server's own log. Dropped from the queue.`);

    // Navidrome 0.64 rotated most track IDs. A generic resolution failure is
    // not enough evidence to mutate the library, so the recovery probes the
    // stored ID and its deterministic canonical image before it starts the
    // existing authoritative reconcile walk.
    void this._considerIdRotationRecovery(item.track)
      .catch((err: unknown) => this.log('error',
        `Navidrome ID-rotation check failed: ${err instanceof Error ? err.message : String(err)}`));

    // A whole origin being down fails every re-pick the same way, and each one
    // costs an LLM call to queue a track that cannot air. Past the budget the
    // auto playlist keeps the station on air until the next natural pick.
    const repick = repickAfterFailure(this._resolveFailStreak);
    if (!repick) {
      this.log('scheduler',
        `${this._resolveFailStreak} unresolvable picks in a row — holding off on re-picks; the auto playlist covers the slot until the next track boundary`);
    }

    // Same gate as onTrackStarted's auto-DJ block: only re-pick when the slot is
    // genuinely empty, no pick is already running, and the gate is open; the
    // re-pick budget is a test inside the open arm. Closed, the dropped item was
    // the last one queued, so the coast takes over when the track on air ends,
    // budget or not: the handover onTrackStarted reports at a boundary (#1975).
    // A pick in flight reports it from its own tail instead.
    if (this.upcoming.length > 0 || this.pickerBusy) return;
    const closed = this.pickGateClosed();
    if (closed) {
      this.handOverToCoast(closed);
    } else if (repick) {
      this._deadlinePickAt = Date.now();  // this IS a pick attempt — stamp the backstop's cooldown
      const isAutonomous = this.current?.source === 'auto' || this.current?.source === 'ai';
      this.runPickCycle({ isAutonomous });
    } else if (!picksAllowed()) {
      // Past the budget at the hard cap: no capped cycle runs to report the
      // cap, so the drop is the handover moment too (#1992).
      this.handOverToCoast('token-cap');
    }
  }

  // Reconcile Node's upcoming queue with Liquidsoap's actual dj_queue.
  // Drops items that were confirmed present in dj_queue at least once and are
  // now gone (played/consumed). Items never yet seen in dj_queue (the in-flight
  // grace period) are kept so a just-sent pick isn't dropped before Liquidsoap's
  // next poll (up to 1s after writeHandoff). An empty dj_queue is handled
  // separately — see the consecutive-empty-reads guard below.
  async reconcileWithDjQueue() {
    // All companion rows are represented by one mixer request. Never treat
    // their absence from dj_queue as independent failed handoffs.
    const sentItems = this.upcoming.filter(i => i.sent && !i.flow);
    if (sentItems.length === 0) {
      this._emptyDjQueueStreak = 0;
      return;
    }

    try {
      const liveIds = await liquidsoapControl.getDjQueueIds();

      // Empty dj_queue while we still hold sent items. A single read is
      // ambiguous: a pick may be mid-poll, Liquidsoap may have restarted and
      // lost the queue, or the last item is on air (popped) but its metadata
      // didn't match in onTrackStarted so it never left `upcoming`. So count
      // consecutive empties instead of dropping on one — after
      // EMPTY_DJ_QUEUE_CLEAR_THRESHOLD the sent items are genuinely gone or
      // stuck, and clearing them lets the auto-DJ (gated on
      // `upcoming.length === 0`) pick again. The counter advances only on an
      // authoritatively empty queue, so an interleaved jingle or an artist-string
      // mismatch resets it rather than tripping it.
      if (liveIds.size === 0) {
        this._emptyDjQueueStreak++;
        if (this._emptyDjQueueStreak >= EMPTY_DJ_QUEUE_CLEAR_THRESHOLD) {
          const cleared = sentItems.length;
          const before = this.upcoming;
          this.upcoming = this.upcoming.filter(i => !i.sent || i.flow);
          this.settleRemovedDrops(before, 'mixer-lost');
          this._emptyDjQueueStreak = 0;
          this.log('scheduler',
            `Cleared ${cleared} stale queue item(s) — dj_queue reported empty for ${EMPTY_DJ_QUEUE_CLEAR_THRESHOLD} consecutive checks (Liquidsoap restarted or queue desynced)`);
          this.persist();
        }
        return;
      }

      // Non-empty read → the queue is live; reset the desync streak.
      this._emptyDjQueueStreak = 0;

      // Pass 1: confirm items that ARE currently in dj_queue.
      for (const item of this.upcoming) {
        if (item.sent && item.track?.id && liveIds.has(item.track.id)) {
          item.confirmedInLiquidsoap = true;
        }
      }

      // Pass 2: drop only items that were confirmed-present and are now gone.
      const beforeCount = this.upcoming.length;
      const beforeRows = this.upcoming;
      this.upcoming = this.upcoming.filter(item => {
        if (item.flow) return true;
        if (!item.sent) return true;
        if (!item.confirmedInLiquidsoap) return true;  // grace period — keep
        const id = item.track?.id;
        if (!id) return true;  // no id to match against — keep
        return liveIds.has(id);
      });

      const droppedCount = beforeCount - this.upcoming.length;
      this.settleRemovedDrops(beforeRows, 'played-unseen');
      if (droppedCount > 0) {
        this.log('scheduler',
          `Reconciled with Liquidsoap dj_queue: dropped ${droppedCount} stale queue item(s) not present in Liquidsoap`);
        this.persist();
      }
    } catch (err) {
      this.log('error', `reconcileWithDjQueue failed: ${(err as Error).message}`);
    }
  }

  _flowReconciling = false;
  async reconcileFlowPlayback() {
    if (this._flowReconciling) return;
    const item = this.upcoming.find(candidate => candidate.flow && candidate.sent)
      ?? (this.current?.flow ? this.current : null);
    const flow = item?.flow;
    if (!flow || !flow.handedAt || Date.now() - flow.handedAt < 8000) return;
    this._flowReconciling = true;
    try {
      const status = await liquidsoapControl.flowPlaybackStatus();
      if (status.pending === flow.occurrenceId || status.playing === flow.occurrenceId || flowHandoffPresent(flow.occurrenceId)) return;
      // A mixer restart or failed prepared request never replays completed
      // members. Cancel its remainder and let the ordinary fallback cover it.
      this.upcoming = this.upcoming.filter(candidate => candidate.flow?.occurrenceId !== flow.occurrenceId);
      if (this.current?.flow?.occurrenceId === flow.occurrenceId) delete this.current.flow;
      expectFlowPlayback(false);
      await this.persistNow();
      await discardFlow(flow);
      this.log('error', `Sub/Flow “${flow.label}” is no longer in the mixer; cancelled without replaying its members.`);
    } catch { /* An unavailable status is not evidence that playback stopped. */ }
    finally { this._flowReconciling = false; }
  }

  // Remove a not-yet-aired track from the upcoming queue (operator cancel).
  // Sent items live inside Liquidsoap's dj_queue, so those are pulled back
  // out over telnet first; the Node-side entry is only spliced once
  // Liquidsoap confirms, so a failed removal never half-cancels. A track
  // that already left dj_queue (on air, or being prepared as the next
  // source) refuses with 'already-playing' — /dj/skip is the tool for that.
  async removeUpcoming(trackId: string): Promise<{ ok: true } | { ok: false; reason: 'not-queued' | 'already-playing' }> {
    const item = this.upcoming.find(i => i.track?.id === trackId);
    if (!item) return { ok: false, reason: 'not-queued' };
    return this.removeUpcomingItem(item);
  }

  // An attached request retains the automatic occurrence's original ownership
  // when detached. Protect it while its requested member is still pending.
  private listenerOwnsFlow(item: QueueItem | null): boolean {
    if (!item?.flow) return false;
    if (item.listenerFlow) return true;
    const occurrence = item.flow.occurrenceId;
    return [this.current, ...this.upcoming].some(row => row?.flow?.occurrenceId === occurrence
      && !row.operator && !!row.requestedBy);
  }

  // What is on air, and the picks chosen for another show than `onAirShow`,
  // minus requests. Taken the moment the programme resumes, so that what the
  // new show picks afterwards is never mistaken for the earlier show's. A pick
  // chosen for the show on air stays, whenever it was queued: a pick aimed
  // across the boundary, or one queued while the programme was paused.
  snapshotProgramme(onAirShow: string): { current: QueueItem | null; upcoming: QueueItem[] } {
    const isEarlierShow = (item: QueueItem | null) => {
      if (!item || item.requestedBy || this.listenerOwnsFlow(item)) return false;
      const key = programmeShowKey(item);
      return key !== null && key !== onAirShow;
    };
    // The mixer can start a new track before idle_off is acknowledged.
    return {
      current: isEarlierShow(this.current) ? this.current : null,
      upcoming: this.upcoming.filter(isEarlierShow),
    };
  }

  // The programme paused in one show and resumed in another (stream-idle.ts).
  // The frozen track and the picks queued behind it were chosen for the earlier
  // show: an afternoon floor-filler would otherwise play on into the night
  // programme. Remove those picks and skip that track (`skip: null` leaves it
  // on air). Only what `stale` holds is touched, and requests are kept and
  // never skipped: someone asked for those, whatever the hour. The caller rebuilds and reloads the fallback
  // first, or the skip lands on a track Liquidsoap prefetched from the old one.
  async dropProgrammeFromEarlierShow(
    stale: { current: QueueItem | null; upcoming: QueueItem[] },
    skip: (() => Promise<unknown>) | null = liquidsoapControl.skipTrack,
  ): Promise<{ dropped: number; kept: number; skipped: boolean }> {
    let dropped = 0;
    let kept = 0;
    for (const item of stale.upcoming) {
      if (!this.upcoming.includes(item)) continue;   // aired or cancelled meanwhile
      if (this.listenerOwnsFlow(item)) continue; // a listener may have claimed it since the snapshot
      const removed = await this.removeUpcomingItem(item, 'show changed while paused').catch(() => ({ ok: false }));
      if (removed.ok) dropped += 1;
      else kept += 1;
    }
    // onTrackStarted replaces `current` on every start, so identity tells the
    // frozen track, or an earlier-show pick that started while the fallback was
    // rebuilding, from anything else on air. A pick the mixer would not give
    // back airs next anyway, so cutting the track short would only bring that
    // one forward.
    const leftover = (item: QueueItem | null) =>
      !!item && !item.requestedBy && !this.listenerOwnsFlow(item) && (item === stale.current || stale.upcoming.includes(item));
    let skipped = false;
    if (skip && leftover(this.current) && kept === 0) {
      try {
        // A kept request must be committed in dj_queue or the skip airs the fallback instead.
        await this.commitBeforeSkip();
        // Playback can advance while the commit waits for a resolved request:
        // skip whatever is on air then, if it is still one of the earlier show's.
        if (leftover(this.current)) {
          // Paused again meanwhile: the mixer skipped nothing.
          skipped = await skip() !== 'paused';
        }
      } catch (err) {
        this.log('error', `could not skip the track left over from the earlier show: ${(err as Error).message}`);
      }
    }
    this.log('scheduler',
      `show changed while the programme was paused — dropped ${dropped} queued pick(s)`
      + (kept ? `, ${kept} already with the mixer and will still air` : '')
      + (skipped ? ', skipped the leftover track' : ''));
    return { dropped, kept, skipped };
  }

  async removeUpcomingRequest(requestId: string): Promise<{ ok: true } | { ok: false; reason: 'not-queued' | 'already-playing' }> {
    const item = this.upcoming.find(i => i.requestId === requestId);
    if (!item) {
      if (this.current?.requestId === requestId) return { ok: false, reason: 'already-playing' };
      return { ok: false, reason: 'not-queued' };
    }
    if (item.listenerAttachment) {
      const original = item.listenerAttachment;
      item.requestId = original.requestId;
      item.requestedBy = original.requestedBy;
      item.dedication = original.dedication;
      delete item.listenerAttachment;
      this.persist();
      return { ok: true };
    }
    return this.removeUpcomingItem(item, 'listener request cancellation');
  }

  // The cancel itself, addressed by ITEM rather than by track id.
  //
  // Split out for the block cancel (#1622 FR 4), which holds the exact items it
  // means to remove and must not re-resolve them by id: a block can legitimately
  // carry the same track twice (`allowDuplicate` is how an operator press gets
  // past the #619 guard), and `find(i => i.track.id === …)` would then cancel
  // the first copy twice and leave the second queued. Every telnet pull-back and
  // both stem cascades stay here, in one place, for both callers.
  // `dropCause`: what becomes of the voice drops placed before this row
  // (drop-placement-policy.ts). An operator removal passes them to the next
  // row; a clear passes 'clear': what it removes, it removes.
  // `lockHeld`: the caller holds the sender lock (an S2 edit), which the
  // take-back of the rows behind needs; without it the removal takes the lock
  // for that step itself.
  //
  // Removing a SENT row takes every sent row behind it back from the mixer,
  // last first, for the drain to send again behind their new neighbours
  // (#2518), as a move does (applyOrder): the row after it was stamped for a
  // pair that no longer exists, its entry gesture (the DJ's, or an operator
  // ask, which lapses) judged against the track just removed. A row the mixer
  // will not give back stops it there and keeps its stamps, logged.
  async removeUpcomingItem(item: QueueItem, reason = 'operator', { dropCause = 'operator', lockHeld = false }: { dropCause?: DropRemovalCause; lockHeld?: boolean } = {}): Promise<{ ok: true } | { ok: false; reason: 'not-queued' | 'already-playing' }> {
    if (!this.upcoming.includes(item)) return { ok: false, reason: 'not-queued' };
    if (item.flow) {
      if (this.senderBusy && !lockHeld) {
        const result = await this.withSenderLock(() => this.removeUpcomingItem(item, reason, { dropCause, lockHeld: true }));
        return result === 'mixer-busy' ? { ok: false, reason: 'already-playing' } : result;
      }
      const flow = item.flow;
      if (this.current?.flow?.occurrenceId === flow.occurrenceId) return { ok: false, reason: 'already-playing' };
      if (item.sent || flow.deliveryStartedAt) {
        const waiting = await liquidsoapControl.sendCommand(`subflow.cancel ${flow.occurrenceId}`, 3000, { requireComplete: true }).catch(() => '');
        if (waiting.trim() !== 'OK') return { ok: false, reason: 'already-playing' };
      }
      this.upcoming = this.upcoming.filter(candidate => candidate.flow?.occurrenceId !== flow.occurrenceId);
      expectFlowPlayback(!!this.current?.flow);
      await this.persistNow();
      await discardFlow(flow);
      this.log('scheduler', `${reason} cancelled Sub/Flow “${flow.label}” as a whole`);
      void this.drainToLiquidsoap();
      return { ok: true };
    }
    const trackId = item.track?.id || '';
    await this.discardUnpublishedBlend(item);
    const wasSent = item.sent === true;

    if (item.sent) {
      await this.sentRowsLanded();
      const { rid, bedRid } = await liquidsoapControl.resolveDjQueueRidWithBed(trackId, this.laterSentCopies(item));
      if (!rid || !(await liquidsoapControl.removeFromDjQueue(rid))) {
        return { ok: false, reason: 'already-playing' };
      }
      // The bed queued ahead of this track (item.bedded) is its own dj_queue
      // entry with no subsonic_id — the id-keyed removal above can't see it,
      // and left behind it airs as a voiceless instrumental. Best-effort: the
      // cancel itself already succeeded.
      if (item.bedded && bedRid) {
        const removed = await liquidsoapControl.removeFromDjQueue(bedRid).catch(() => false);
        if (removed) this.log('beds', `removed the bed queued ahead of cancelled "${item.track?.title}"`);
        else this.log('error', `orphan bed left in dj_queue after cancelling "${item.track?.title}"`);
      }
    }

    // Stem-blend cascade: a rendered clip queued for this track carries its
    // identity and would otherwise still air (the incoming half of a seam
    // whose track was just cancelled). Remove it too — best-effort: a clip
    // already being prepared can't be pulled, and the predecessor's early
    // cue_out then airs as an abrupt-but-crossfaded exit (accepted, logged).
    if (item.stemSeam && item.track?.id) {
      try {
        if (await liquidsoapControl.removePendingStemClip(item.track.id)) {
          this.log('scheduler', `removed the rendered transition clip for ${item.track.title} along with it`);
        } else {
          this.log('scheduler', `transition clip for ${item.track.title} could not be removed — its predecessor will exit early into the clip`);
        }
      } catch { /* best-effort */ }
    }

    // …and the OUTGOING half (item.stemBlend): the clip queued right behind
    // this track was mixed from ITS tail and carries the successor's identity
    // — with the track cancelled it's an orphan that would air after whatever
    // actually plays (flipping now-playing to a track no seam justifies), and
    // the successor's stamped head-skip would then cut an intro no clip
    // fronts. Pull the clip and, while the successor is still unsent, clear
    // its seam stamps so it drains with its intrinsic head. A successor
    // already sent is taken back below with its clip (takeBackForResend) and
    // drains again; one the mixer will not give back keeps them — its cue_in
    // is annotated and gone, and the clip still fronts it coherently; only the
    // seam INTO the clip is abrupt (accepted, as above). Same best-effort
    // rules as the incoming half.
    if (item.stemBlend) {
      const next = this.upcoming[this.upcoming.indexOf(item) + 1];
      if (next?.stemSeam && next.track?.id) {
        if (!next.sent) {
          let clipRemoved = false;
          try {
            clipRemoved = await liquidsoapControl.removePendingStemClip(next.track.id);
          } catch { /* best-effort */ }
          if (clipRemoved) {
            this.clearClipEntry(next);
            this.log('scheduler', `removed the rendered transition clip into ${next.track.title} along with it`);
          } else {
            // The clip stays queued, so the successor keeps its head-skip —
            // clip → track is still a coherent seam, only its entry is abrupt.
            this.log('scheduler', `transition clip into ${next.track.title} could not be removed — it will front the track after an abrupt seam`);
          }
        } else {
          this.log('scheduler', `cancelled the outgoing half of a rendered seam — the clip still fronts "${next.track.title}"`);
        }
      }
    }

    const idx = this.upcoming.indexOf(item);
    const before = [...this.upcoming];
    if (idx !== -1) this.upcoming.splice(idx, 1);
    // A row an await above already took out settled its own drops there.
    this.settleRemovedDrops(idx !== -1 ? before : [], dropCause);
    this.log('scheduler', `${reason} removed from queue: ${item.track.title} — ${item.track.artist}`);
    this.persist();
    if (wasSent && idx !== -1) {
      const behind = this.upcoming.slice(idx).filter(i => i.sent);
      if (behind.length) {
        const taken = lockHeld
          ? await this.resendRowsBehind(behind)
          : await this.withSenderLock(() => this.resendRowsBehind(behind));
        if (taken === 'mixer-busy') this.log('error', `the rows behind removed "${item.track?.title}" stay in the mixer with the stamps for their old neighbours: a drain held the mixer`);
      }
    }
    return { ok: true };
  }

  // Take `rows` (sent, in queue order) back for the drain to resend, last
  // first, so the mixer's FIFO keeps the order: a refusal stops it there, and
  // the rows ahead of it stay in the mixer as they were. Under the sender lock.
  private async resendRowsBehind(rows: QueueItem[]): Promise<void> {
    for (const row of [...rows].reverse()) {
      if (!this.upcoming.includes(row) || !row.sent) continue;
      const result = await this.takeBackForResend(row);
      if (result !== 'ok') {
        this.log('error', `"${row.track?.title}" stays in the mixer with the stamps for its old neighbour (${result}), and so does every row ahead of it`);
        break;
      }
      this.log('scheduler', `took "${row.track?.title}" back from the mixer to send again behind its new neighbour`);
    }
    this.persist();
  }

  // Drop the picks the DJ has queued so a change the operator just made applies
  // now, not after them ("start now" on a steer). Listener requests and operator
  // queueing stay. A pick Liquidsoap has already taken plays out, as with a
  // block cancel, and a pick still running lands after this returns: the caller
  // is told so. Then the same empty-slot gate onTrackStarted asks, since the
  // queue may now be empty: closed, the coast takes over (#1975).
  async dropQueuedPicks(reason = 'operator'): Promise<{ dropped: number; kept: number; pickInFlight: boolean }> {
    let dropped = 0;
    let kept = 0;
    for (const item of this.upcoming.filter(item => startNowDrops(item) && !this.listenerOwnsFlow(item))) {
      const result = await this.removeUpcomingItem(item, reason);
      if (result.ok) dropped++;
      else kept++;
    }
    const pickInFlight = this.pickerBusy;
    if (this.upcoming.length === 0 && !this.pickerBusy) {
      const closed = this.pickGateClosed();
      if (closed) this.handOverToCoast(closed);
      else this.runPickCycle({ isAutonomous: true });
    }
    return { dropped, kept, pickInFlight };
  }

  // The track a steer's first opening track will follow: the queued tail, less
  // what "start now" is about to drop, else the track on air. A pick the mixer
  // has already taken cannot be dropped and plays first.
  tailTrack(startNow: boolean) {
    const kept = startNow ? this.upcoming.filter(item => startNowKeeps(item) || this.listenerOwnsFlow(item)) : this.upcoming;
    return kept.at(-1)?.track ?? this.current?.track ?? null;
  }

  // Seconds until a track queued now would fade in: behind the track on air
  // and everything queued, less what "start now" is about to drop. The same
  // walk as `airsAt` (runningOrder), so a steer's lead and the running order
  // never disagree. Null when a length ahead of it is unknown; 0 with nothing
  // on air or queued, and never below 0 (a track already inside the on-air
  // one's exit overlap would start as soon as it reached the mixer).
  secondsUntilQueuedTail(startNow: boolean): number | null {
    const items = startNow ? this.upcoming.filter(item => startNowKeeps(item) || this.listenerOwnsFlow(item)) : this.upcoming;
    const start = this.current
      ? { endSec: this.remainingSecOnAir(), prev: this.current }
      : { endSec: 0, prev: null, idle: true };
    const { nextStartSec } = this.runningOrder(items, start);
    return nextStartSec;
  }

  // A steer's opening tracks that have not aired, for the dashboard.
  steerQueued(key: string): QueueItem[] {
    return this.upcoming.filter(i => i.steer === key);
  }

  // Opening tracks whose steer is no longer the one in force: a steer that ran
  // out across a restart, or one replaced while its tracks were being queued.
  async removeOrphanSteerQueued(activeKey: string | null): Promise<number> {
    let removed = 0;
    for (const item of this.upcoming.filter(i => i.steer && i.steer !== STEER_ONCE_KEY && i.steer !== activeKey)) {
      if (this.listenerOwnsFlow(item)) continue;
      if ((await this.removeUpcomingItem(item, 'steer ended —')).ok) removed++;
    }
    return removed;
  }

  // Take a steer's un-aired opening tracks with it when it is cleared, runs out
  // or is replaced. One already handed to the mixer plays out, as with a block.
  async removeSteerQueued(key: string): Promise<{ removed: number; kept: number }> {
    let removed = 0;
    let kept = 0;
    for (const item of this.steerQueued(key)) {
      if (this.listenerOwnsFlow(item)) { kept++; continue; }
      const result = await this.removeUpcomingItem(item, 'steer ended —');
      if (result.ok) removed++;
      else kept++;
    }
    return { removed, kept };
  }

  // Cancel what remains of an operator block (#1622 FR 4) — the inverse of the
  // one press that queued it.
  //
  // PARTIAL BY DESIGN. `removeUpcomingItem` refuses an item Liquidsoap has
  // already taken out of `dj_queue` ('already-playing'), and on a thirty-track
  // block the head is very often exactly that. Refusing the whole cancel over
  // it would leave the operator pulling twenty-nine rows by hand, which is the
  // failure this exists to prevent; so it removes everything it can and reports
  // what it could not. The one committed track plays out — there is no cancel
  // for a track on its way to air, and `/dj/skip` is that tool.
  //
  // Walks a SNAPSHOT in queue order: each removal splices `upcoming`, so
  // iterating the live array would skip every other item.
  async removeUpcomingBlock(blockId: string): Promise<{ removed: number; kept: number; label: string | null }> {
    const members = this.upcoming.filter(i => i.block?.id === blockId);
    if (!members.length) return { removed: 0, kept: 0, label: null };
    const label = members[0].block?.label ?? null;
    let removed = 0;
    let kept = 0;
    for (const item of members) {
      const result = await this.removeUpcomingItem(item);
      if (result.ok) removed++;
      else kept++;
    }
    this.log('scheduler',
      `operator cancelled the rest of "${label}" — ${removed} track${removed === 1 ? '' : 's'} removed`
      + (kept ? `, ${kept} already committed to the mixer and will play out` : ''),
      { blockId, removed, kept });
    return { removed, kept, label };
  }

  // ── Queue editing (S2, subwave-pro#26; rules in queue-edit-policy.ts) ──

  // A row's id. Stamped by push(); a row recovered from a queue.json written
  // before ids existed gets one here, on first read, and keeps it.
  qidOf(item: QueueItem): string {
    if (!item.qid) item.qid = newQid();
    return item.qid;
  }

  // The revision of the upcoming order: what every queue read carries and
  // every edit names (`expectRev`).
  queueRevision(): string {
    return queueEdit.queueRevision(this.upcoming.map(i => this.qidOf(i)));
  }

  // An edit holds the drain's own mutex while it works, so the drain is never
  // part-way through handing a row to the mixer (a bed already queued ahead of
  // it, its TTS rendering) while rows move or leave. It waits for a drain in
  // flight, up to `waitMs`, and a forced drain asked for meanwhile still runs.
  // Releasing it runs the drain, which sends the rows an edit took back.
  async withSenderLock<T>(fn: () => Promise<T>, waitMs = 15_000): Promise<T | 'mixer-busy'> {
    const until = Date.now() + waitMs;
    while (this.senderBusy) {
      if (Date.now() >= until) return 'mixer-busy';
      await sleep(50);
    }
    this.senderBusy = true;
    try {
      return await fn();
    } finally {
      this.senderBusy = false;
      const force = this.pendingForceDrain;
      this.pendingForceDrain = false;
      void this.drainToLiquidsoap(force);
    }
  }

  // The head row that has left dj_queue on its way to air, or null. Only the
  // head can be: the mixer takes rows in order. One telnet read.
  async committedHead(): Promise<QueueItem | null> {
    const head = this.upcoming[0];
    if (!head?.sent) return null;
    await this.sentRowsLanded();
    if (this.upcoming[0] !== head) return null;
    const { rid } = await liquidsoapControl.resolveDjQueueRidWithBed(head.track?.id || '', this.laterSentCopies(head));
    return rid ? null : head;
  }

  // A row is `sent` once its handoff is written, up to a poll (1 s) before the
  // mixer holds it. Asking the mixer about it in that window finds nothing,
  // which read as "left for air" on a row four places down: an edit took the
  // sender lock straight after the drain's last write. So every question about
  // a sent row waits here first for the mixer to have picked up what it was
  // handed (at most the drain's own 5 s handoff wait).
  sentRowsLanded(): Promise<void> {
    return handoffsLanded(config.liquidsoap.queueFile);
  }

  // Is this the first sent row, the one the mixer takes next? The mixer takes
  // rows in order, so only it can have left dj_queue for air; a row behind it
  // the mixer cannot find or give back is a passing state, never committed.
  isMixerHead(item: QueueItem): boolean {
    return this.upcoming.find(i => i.sent) === item;
  }

  // How many sent rows behind this one carry the same track. The mixer finds a
  // row by track id, so this is how a track queued twice names the copy meant
  // (liquidsoapControl.resolveDjQueueRidWithBed counts from the end).
  laterSentCopies(item: QueueItem): number {
    const id = item.track?.id;
    const at = this.upcoming.indexOf(item);
    if (!id || at < 0) return 0;
    return this.upcoming.slice(at + 1).filter(i => i.sent && i.track?.id === id).length;
  }

  // Take a sent row back from the mixer so the drain sends it again, in its
  // new place, with stamps for its new neighbours. Everything the drain stamped
  // for the old neighbours goes: the pair crossfade, the cue points, the bed
  // queued ahead of it, a rendered stem blend either side (the clip is pulled,
  // the exit it replaced restored). The link stays: airIntro already drops one
  // whose back-announce no longer matches what played before it (linkPrev).
  // Effects the drain stripped stay stripped. An unsent row only drops an
  // unpublished blend. Returns why it could not, and then changed nothing:
  // `committed` only for the row the mixer takes next (isMixerHead), and
  // `mixer-busy` for one behind it the mixer would not give back just now.
  async takeBackForResend(item: QueueItem): Promise<'ok' | 'committed' | 'break-armed' | 'mixer-busy'> {
    if (!item.sent) {
      await this.discardUnpublishedBlend(item);
      return 'ok';
    }
    // The silence of a pause-and-talk break sits in dj_queue ahead of the row
    // with no id of its own to pull; leaving it would air dead air elsewhere.
    if (queueEdit.breakArmedAhead(item)) return 'break-armed';
    const id = item.track?.id || '';
    await this.sentRowsLanded();
    const { rid, bedRid } = await liquidsoapControl.resolveDjQueueRidWithBed(id, this.laterSentCopies(item));
    if (!rid || !(await liquidsoapControl.removeFromDjQueue(rid))) {
      if (this.isMixerHead(item)) return 'committed';
      this.log('error', `the mixer would not give back "${item.track?.title}" (${rid ? 'remove refused' : 'not found in dj_queue'}), though rows ahead of it are still queued`);
      return 'mixer-busy';
    }
    // Unsent from here, before the awaits below: the reconcile sweep would
    // otherwise find a confirmed row missing from dj_queue and drop it.
    item.sent = false;
    item.confirmedInLiquidsoap = false;
    if (item.bedded && bedRid) {
      if (!(await liquidsoapControl.removeFromDjQueue(bedRid).catch(() => false))) {
        this.log('error', `orphan bed left in dj_queue after moving "${item.track?.title}"`);
      }
    }
    if (item.stemSeam && id) {
      await liquidsoapControl.removePendingStemClip(id).catch(() => false);
    }
    if (item.stemBlend) {
      const successor = this.upcoming[this.upcoming.indexOf(item) + 1];
      if (successor?.track?.id) {
        const pulled = await liquidsoapControl.removePendingStemClip(successor.track.id).catch(() => false);
        // The clip is this row's own render; once the mixer no longer holds it,
        // nothing will. A clip still queued is left on disk for it to play.
        if (pulled) await this.removeStemRenderFiles(item.stemBlend);
      }
      const originalExit = item.stemBlend.originalExit;
      for (const key of STEM_BLEND_EXIT_KEYS) {
        delete item.track[key];
        if (originalExit && key in originalExit) Object.assign(item.track, { [key]: originalExit[key] });
      }
      delete item.stemBlend;
      if (successor) {
        this.clearClipEntry(successor);
      }
    }
    delete item.resolveProbeId;
    delete item.bedded;
    delete item.bedEntrySec;
    delete item.bedDelaySec;
    delete item.bedVoiceMs;
    this.clearClipEntry(item);
    delete item.cueOutSec;
    // A Hot Mix way out was planned into the old successor: sent again with it,
    // the row would be cut at that plan's point, for a partner no longer behind
    // it. Its way in stays, since liveMixIn answers only behind the same row.
    delete item.mixOut;
    delete item.safeOut;
    delete item.crossSecBeforeSeam;
    // The pair blend was sized for the old successor; the drain recomputes the
    // ending canvas and the new pair's blend when it sends the row again.
    delete item.track.crossSec;
    return 'ok';
  }

  // Put the upcoming rows in `order` (row ids). Every sent row from the first
  // place the order changes onward is taken back from the mixer first, last
  // row first, and the drain sends them again in the new order. A row the
  // mixer will not give back stops it there: the order stays as it was, and
  // the rows already taken back are sent again in that order.
  private async applyOrder(order: string[]): Promise<{ ok: true } | { ok: false; reason: 'committed' | 'break-armed' | 'mixer-busy' }> {
    const before = this.upcoming.map(i => this.qidOf(i));
    const k = queueEdit.firstDivergence(before, order);
    if (k < 0) return { ok: true };
    // A track queued twice needs no special case: each take-back names its own
    // copy in the mixer (laterSentCopies), so a copy ahead of the change stays.
    const toTake = this.upcoming.slice(k).filter(i => i.sent).reverse();
    for (const item of toTake) {
      const result = await this.takeBackForResend(item);
      if (result !== 'ok') {
        this.persist();
        return { ok: false, reason: result };
      }
    }
    // The take-backs awaited the mixer, and the queue went on living: a row
    // pushed meanwhile is kept, after the rows the edit ordered (where push()
    // put it), and a row that aired or was removed meanwhile stays gone.
    const byQid = new Map(this.upcoming.map(i => [this.qidOf(i), i]));
    this.upcoming = queueEdit.settleOrder(order, this.upcoming.map(i => this.qidOf(i)))
      .map(q => byQid.get(q)!);
    this.persist();
    return { ok: true };
  }

  // Play next, up, down or to an index. See queue-edit-policy.ts for who may
  // move what.
  async moveUpcoming(qid: string, to: QueueMoveStep | number, expectRev: string): Promise<
    | { ok: true; landedAfterCommitted: boolean; moved: boolean; direction?: 'next' | 'up' | 'down'; track?: { title?: string | null; artist?: string | null } }
    | { ok: false; reason: QueueEditRefusal }
  > {
    // A stale edit is refused at once, never made to wait out a drain in
    // flight first; the check runs again under the lock.
    if (this.queueRevision() !== expectRev) return { ok: false, reason: 'queue-changed' };
    const outcome = await this.withSenderLock(async () => {
      if (this.queueRevision() !== expectRev) return { ok: false as const, reason: 'queue-changed' as const };
      const item = this.upcoming.find(i => this.qidOf(i) === qid);
      if (!item) return { ok: false as const, reason: 'not-queued' as const };
      const refusal = queueEdit.moveRefusal(aiOnAir() ? 'auto' : 'manual', item);
      if (refusal) return { ok: false as const, reason: refusal };
      // Ask the mixer only when the move reaches the head. The read awaits,
      // and a track that starts meanwhile changes the order: refused like any
      // other stale edit, never planned from the order before it.
      let committed: QueueItem | null = null;
      if (queueEdit.moveReachesHead(this.upcoming.map(i => this.qidOf(i)), qid, to)) {
        committed = await this.committedHead();
        if (this.queueRevision() !== expectRev) return { ok: false as const, reason: 'queue-changed' as const };
      }
      const order = this.upcoming.map(i => this.qidOf(i));
      const plan = queueEdit.planMove({ order, qid, to, committedQid: committed ? this.qidOf(committed) : null });
      if (!plan.ok) return plan;
      if (!plan.changed) return { ok: true as const, landedAfterCommitted: plan.landedAfterCommitted, moved: false };
      const flowRefusal = queueEdit.flowMoveRefusal(
        this.upcoming.map(i => ({ qid: this.qidOf(i), flowId: i.flow?.occurrenceId ?? null, sent: i.sent })), qid, plan.order);
      if (flowRefusal) return { ok: false as const, reason: flowRefusal };
      const fromIdx = order.indexOf(qid);
      const applied = await this.applyOrder(plan.order);
      if (!applied.ok) return applied;
      const toIdx = plan.order.indexOf(qid);
      this.log('scheduler', `operator moved "${item.track?.title}" to ${plan.order.indexOf(qid) + 1} of ${plan.order.length}`
        + (plan.landedAfterCommitted ? ' (after the track already on its way to air)' : ''));
      return {
        ok: true as const, landedAfterCommitted: plan.landedAfterCommitted, moved: true,
        direction: to === 'next' ? 'next' as const : toIdx < fromIdx ? 'up' as const : 'down' as const,
        track: { title: item.track?.title ?? null, artist: item.track?.artist ?? null },
      };
    });
    return outcome === 'mixer-busy' ? { ok: false, reason: 'mixer-busy' } : outcome;
  }

  // Remove one row, named by its id and the revision it was read at (S2). The
  // bare DELETE by track id stays on removeUpcoming, answering as before.
  // `trackId` must match the row, so a stale console cannot name one row's
  // id with another's track. A row with a break armed ahead of it stays.
  async removeUpcomingChecked({ trackId, qid, expectRev }: { trackId: string; qid: string | null; expectRev: string | null }): Promise<
    | { ok: true; track: { title?: string | null; artist?: string | null } }
    | { ok: false; reason: QueueEditRefusal }
  > {
    // A stale edit is refused at once, never made to wait out a drain.
    if (expectRev && this.queueRevision() !== expectRev) return { ok: false, reason: 'queue-changed' };
    const outcome = await this.withSenderLock(async () => {
      if (expectRev && this.queueRevision() !== expectRev) return { ok: false as const, reason: 'queue-changed' as const };
      const item = qid
        ? this.upcoming.find(i => this.qidOf(i) === qid && i.track?.id === trackId)
        : this.upcoming.find(i => i.track?.id === trackId);
      if (!item) return { ok: false as const, reason: 'not-queued' as const };
      if (queueEdit.breakArmedAhead(item)) return { ok: false as const, reason: 'break-armed' as const };
      // The mixer's next row before the remove waits for the handoff, or after
      // it: a track that starts meanwhile makes the row behind it the next one,
      // and that one can have left dj_queue for air.
      const wasHead = this.isMixerHead(item);
      const removed = await this.removeUpcomingItem(item, 'operator', { lockHeld: true });
      if (!removed.ok) {
        if (removed.reason !== 'already-playing') return { ok: false as const, reason: 'not-queued' as const };
        const head = wasHead || this.isMixerHead(item);
        return { ok: false as const, reason: head ? 'committed' as const : 'mixer-busy' as const };
      }
      return { ok: true as const, track: { title: item.track?.title ?? null, artist: item.track?.artist ?? null } };
    });
    return outcome === 'mixer-busy' ? { ok: false, reason: 'mixer-busy' } : outcome;
  }

  // Clear upcoming: every row the mixer can still give back, in one press.
  // Listener requests stay in Auto (queue-edit-policy.ts planClear). Then the
  // same empty-slot gate a track start asks: in Auto the DJ picks again, in
  // Manual the fallback playlist takes over.
  async clearUpcoming(expectRev: string): Promise<
    | { ok: true; removed: number; kept: { qid: string; reason: QueueClearKeptReason }[] }
    | { ok: false; reason: QueueEditRefusal }
  > {
    if (this.queueRevision() !== expectRev) return { ok: false, reason: 'queue-changed' };
    const outcome = await this.withSenderLock(async () => {
      if (this.queueRevision() !== expectRev) return { ok: false as const, reason: 'queue-changed' as const };
      const runsAs = aiOnAir() ? 'auto' : 'manual';
      const plan = queueEdit.planClear(runsAs, this.upcoming.map(i => ({ ...i, qid: this.qidOf(i) })));
      const kept: { qid: string; reason: QueueClearKeptReason }[] = [...plan.keep];
      let removed = 0;
      // Last first, so the head (the one row that may be committed) is asked last.
      const byQid = new Map(this.upcoming.map(i => [this.qidOf(i), i]));
      for (const qid of [...plan.remove].reverse()) {
        const item = byQid.get(qid);
        if (!item) continue;
        // Its pause-and-talk silence sits in dj_queue with no id to pull, and
        // would air as dead air with the row gone.
        if (queueEdit.breakArmedAhead(item)) {
          kept.push({ qid, reason: 'break-armed' });
          continue;
        }
        // A Flow's members leave together with the first one asked.
        if (!this.upcoming.includes(item)) continue;
        // Asked before and after the handoff wait, as in removeUpcomingChecked.
        const wasHead = this.isMixerHead(item);
        const countBefore = this.upcoming.length;
        const result = await this.removeUpcomingItem(item, 'operator cleared the queue —', { dropCause: 'clear', lockHeld: true });
        if (result.ok) removed += Math.max(1, countBefore - this.upcoming.length);
        else {
          const head = wasHead || this.isMixerHead(item);
          kept.push({ qid, reason: result.reason === 'already-playing' && head ? 'committed' : 'mixer-refused' });
        }
      }
      this.log('scheduler', `operator cleared the queue: ${removed} removed`
        + (kept.length ? `, ${kept.length} kept (${[...new Set(kept.map(k => k.reason))].join(', ')})` : ''));
      return { ok: true as const, removed, kept };
    });
    if (outcome === 'mixer-busy') return { ok: false, reason: 'mixer-busy' };
    if (outcome.ok && this.upcoming.length === 0 && !this.pickerBusy) {
      const closed = this.pickGateClosed();
      if (closed) this.handOverToCoast(closed);
      else this.runPickCycle({ isAutonomous: true });
    }
    return outcome;
  }

  // When will this queued item reach air? A FORECAST, and named as one.
  //
  // Deliberately NOT `remainingUntilItemAirs`, which counts only the SENT chain
  // ahead of an item, to the end of the track before it. That is right for its
  // own caller — the drain only ever asks about the first UNSENT item, so
  // nothing unsent is ever ahead of it, and the skip there is a defensive
  // no-op. It is wrong here: this answers a
  // listener's "when does my request play", where an unsent album track sitting
  // in front of them is very much going to play first. Two questions over one
  // walk (runningOrder), each naming the items it counts.
  //
  // Null when unknowable, and that is the whole of its error handling: no
  // start stamp (boot, recover, an untracked auto play), or any item ahead with
  // no usable duration. A caller that cannot get an answer says nothing, which
  // is the pre-existing behaviour on every surface that reads this.
  //
  // IT COUNTS HIDDEN TIMELINE ITEMS, and any future walk of this queue must too.
  // Beds and pause silences are written straight to `next.txt` and are never
  // `upcoming` entries, so a clock that walks the queue sails straight past
  // them — the #1574 failure put the show-boundary cut a whole link late.
  // `upcomingTiming` counts this item's OWN hidden delay plus the delays of
  // SENT items ahead. An UNSENT item ahead legitimately contributes zero — its
  // hidden item is decided at ITS drain and has not been pushed yet.
  //
  // Both callers are understated by a miss here, in the direction that matters:
  // the listener wait notice would say a request is closer than it is, on the
  // one surface it exists to make honest, and `runsPastShowChange` would
  // under-report the overrun, which reads as "this fits" when it does not.
  airForecastSec(item: QueueItem): number | null {
    const idx = this.upcoming.indexOf(item);
    return idx < 0 ? null : this.upcomingTiming()[idx].airsInSec;
  }

  // The running order's clock: for each `upcoming` item, its playable length
  // and how many seconds until it airs. This IS airForecastSec's walk, done
  // once for the whole queue (airForecastSec reads its row), so GET /state's
  // `airsAt`, the admin seam read and the listener wait notice can never
  // disagree. One unknown length makes every later forecast unknown (null),
  // never short.
  //
  // "Airs" is the FADE-START: the instant the item's fade in begins, which is
  // what the watcher stamps as its startedAt. Each seam takes off what the
  // mixer overlaps there (queue/pure.ts seamStartSec), so the forecast does
  // not drift one crossfade later per row. An item's own hidden delay (a bed
  // or pause silence, already net of its overlaps) always counts, and a SENT
  // item's also delays everything behind it; an unsent one's is decided at its
  // own drain, so it counts for that item alone.
  upcomingTiming(): { durationSec: number | null; airsInSec: number | null }[] {
    return this.runningOrder(this.upcoming, { endSec: this.remainingSecOnAir(), prev: this.current }).rows;
  }

  // The walk itself, over ITEMS from a starting point: `endSec` is when the
  // playable span before the first item ends (null: unknown), `prev` the item
  // that span belongs to, and `idle` says nothing is airing, so the first item
  // starts at `endSec` with no seam to overlap. The returned `endSec` is
  // when the last item's own span ends, and `nextStartSec` when a plain track
  // queued behind it would fade in.
  //
  // What an item's start means for the items behind it: a SENT item's bed or
  // break is on the mixer's timeline and pushes them back; an unsent one's is
  // decided at its own drain, so behind it the walk carries on from the plain
  // seam start it would have without one (the overlap included, not just the
  // delay taken off). Its span is its playable length, plus a stem clip it
  // comes in through, less the head that clip already plays while its own cue
  // in is unstamped (queue/pure.ts stemClipExtraSec, pendingStemCueInSec).
  //
  // An UNSENT item never starts before now: the mixer does not have it, so
  // once the track ahead is inside its own exit overlap the seam is already
  // late and the item starts when it gets there. Its row, and the rows behind
  // it, are held at 0 rather than published in the past. A SENT item's start
  // may read a little below 0 for the moment before the watcher stamps it.
  private runningOrder(
    items: readonly QueueItem[],
    start: { endSec: number | null; prev: QueueItem | null; idle?: boolean },
  ): { rows: { durationSec: number | null; airsInSec: number | null }[]; endSec: number | null; nextStartSec: number | null } {
    const stationCrossSec = Number(settings.get()?.crossfadeDuration) || 0;
    let { endSec, prev } = start;
    let idle = !!start.idle;
    const plainStartSec = (end: number) => (idle ? end : Math.max(0, seamStartSec(end, prev, {}, stationCrossSec)));
    const rows = items.map((item) => {
      const durationSec = this.playableSecOf(item, prev);
      let airsInSec: number | null = null;
      if (endSec != null) {
        airsInSec = idle ? endSec + this.ownHiddenDelaySec(item) : seamStartSec(endSec, prev, item, stationCrossSec);
        if (!item.sent) airsInSec = Math.max(0, airsInSec);
        const startBehind = item.sent ? airsInSec : plainStartSec(endSec);
        endSec = durationSec == null
          ? null
          : startBehind
            + Math.max(0, durationSec - pendingStemCueInSec(item))
            + stemClipExtraSec(prev, item, stationCrossSec) + stemOutgoingLeadSec(item);
      }
      prev = item;
      idle = false;
      return { durationSec, airsInSec };
    });
    return { rows, endSec, nextStartSec: endSec == null ? null : plainStartSec(endSec) };
  }

  // Tracks played in the last `hours` hours — used by the picker to block
  // repeats. Returns BOTH ids and `title|artist` keys, because the boot
  // backfill (in recover()) reads from events-*.jsonl which lacks track ids;
  // a key-based fallback lets backfilled entries still block repeats. Walks
  // the rolling 24h sidecar (`_recentPlays`) newest-first to the cutoff and
  // also includes the current track so a mid-song pick can't re-pick it.
  recentlyPlayed(hours = 12) {
    const cutoff = Date.now() - hours * 3_600_000;
    const ids = new Set<string>();
    const keys = new Set<string>();
    const keyOf = (title: string | null | undefined, artist: string | null | undefined) =>
      `${(title || '').toLowerCase().trim()}|${(artist || '').toLowerCase().trim()}`;
    const cur = this.current?.track;
    if (cur?.id) ids.add(cur.id);
    if (cur?.title) keys.add(keyOf(cur.title, cur.artist));
    for (const p of this._recentPlays) {
      if (new Date(p.endedAt).getTime() < cutoff) break;
      if (p.id) ids.add(p.id);
      if (p.title) keys.add(keyOf(p.title, p.artist));
    }
    return { ids, keys };
  }

  // Would a listener's request for this song repeat one that is queued, on air
  // or played in the last `hours`, under ANOTHER id? The id sets
  // (queuedIds, recentlyPlayedIds) answer for the same id and are asked first;
  // this is for the copy another source or album holds, matched on title and
  // act (request-match.repeatFinder). Built once per request, asked per song.
  requestRepeats(hours: number): (song: RepeatSong | null | undefined) => 'cooldown' | 'already-queued' | null {
    const waiting = repeatFinder([this.current, ...this.upcoming].flatMap(item => (item?.track ? [item.track] : [])));
    const cutoff = Date.now() - hours * 3_600_000;
    const played = repeatFinder(hours > 0 ? this._recentPlays.filter(p => Date.parse(p.endedAt) >= cutoff) : []);
    return song => (waiting(song) ? 'already-queued' : played(song) ? 'cooldown' : null);
  }

  // Whether a request's track is the one on air, by id or as another copy.
  private isOnAir(track: RequestAckTrack): boolean {
    const cur = this.current?.track;
    if (!cur || !track) return false;
    if (typeof track === 'string') return cur.id === track;
    return (!!track.id && cur.id === track.id) || !!repeatFinder([cur])(track);
  }

  // Backwards-compat shim — callsites that only need ids (e.g. legacy fallback
  // picker pool path that filters its own results) can keep calling this.
  recentlyPlayedIds(hours = 12): Set<string> {
    return this.recentlyPlayed(hours).ids;
  }

  // The last `n` DISTINCT tracks played — the count-based HARD no-repeat guard
  // (filterPickerCandidates hardRecent*, never relaxed). Clock-independent: it
  // walks the sidecar newest-first until it has seen `n` distinct tracks, so a
  // busy hour and a quiet one block the same number of songs.
  //
  // DISTINCT tracks, not raw rows: the sidecar can hold two entries for one play
  // (recordPlay logs it with an id at track-end, the boot backfill logs an
  // id-less copy at track-start), collapsed here via the shared title|artist
  // key, so `n` means n songs regardless of the double-write. Returns BOTH ids
  // and keys so a candidate is blocked by whichever identifier it carries, plus
  // the current track so a mid-song pick can't re-pick it.
  recentlyPlayedByCount(n = 0): { ids: Set<string>; keys: Set<string> } {
    const ids = new Set<string>();
    const keys = new Set<string>();
    if (!Number.isFinite(n) || n <= 0) return { ids, keys };
    const keyOf = (title: string | null | undefined, artist: string | null | undefined) =>
      `${(title || '').toLowerCase().trim()}|${(artist || '').toLowerCase().trim()}`;
    const cur = this.current?.track;
    if (cur?.id) ids.add(cur.id);
    if (cur?.title) keys.add(keyOf(cur.title, cur.artist));
    const seenIds = new Set<string>();
    const seenKeys = new Set<string>();
    let distinct = 0;
    for (const p of this._recentPlays) {
      if (distinct >= n) break;
      const k = keyOf(p.title, p.artist);
      // Already counted this track (by id OR by title|artist key)? Skip — this
      // is the duplicate sidecar row, not a second distinct play.
      if ((p.id && seenIds.has(p.id)) || (k && seenKeys.has(k))) continue;
      distinct++;
      if (p.id) {
        seenIds.add(p.id);
        ids.add(p.id);
      }
      if (k) {
        seenKeys.add(k);
        keys.add(k);
      }
    }
    return { ids, keys };
  }

  // When each track last went to air, for a full playlist rotation (#1919) —
  // music/show-recency.ts measures the rotation's window over its OWN tracks'
  // airings with this, and orders its coast by it.
  //
  // The durable plays index (library.lastAiredInfo: every airing on record,
  // memoised five minutes) under this process's fresher memory: the sidecar's
  // end stamps, and Infinity for the track on air and everything queued behind
  // it — committed to air, so the rotation counts them as spent. The sidecar
  // alone holds 96h at most, which a weekly show's rotation outlives. Newest
  // wins, by id or by title|artist, so a duplicate rip shares its twin's history.
  rotationAirTimes(): AirTimeOf {
    const durable = library.lastAiredInfo();
    const ids = new Map<string, number>();
    const keys = new Map<string, number>();
    const newest = (map: Map<string, number>, key: string, at: number) => {
      const prev = map.get(key);
      if (prev == null || at > prev) map.set(key, at);
    };
    const stamp = (track: CandidateLike | null | undefined, at: number) => {
      if (Number.isNaN(at)) return;
      if (track?.id) newest(ids, track.id, at);
      if (track?.title) newest(keys, trackKey(track), at);
    };
    for (const p of this._recentPlays) stamp(p, Date.parse(p.endedAt));
    stamp(this.current?.track, Infinity);
    for (const item of this.upcoming) stamp(item?.track, Infinity);
    return (track) => {
      const key = track?.title ? trackKey(track) : null;
      const times = [
        track?.id ? durable.byId.get(track.id) : undefined,
        track?.id ? ids.get(track.id) : undefined,
        key ? durable.byKey.get(key) : undefined,
        key ? keys.get(key) : undefined,
      ].filter((at): at is number => at != null);
      return times.length ? Math.max(...times) : null;
    };
  }

  // What the queue, not the coast, put on air at or after `sinceMs`: the
  // on-air track and every play behind it, newest first. Coast plays are left
  // out on purpose — the coast plays its own file as a shuffle pass and does not
  // repeat inside one — so the scheduler's handover check (#1975) asks only
  // about the DJ's picks, requests and studio pushes. Bounded by the 50-play
  // history, which outlasts the hourly rebuild by about two hours of music.
  airedFromQueueSince(sinceMs: number): CandidateLike[] {
    const aired: CandidateLike[] = [];
    if (this.current?.track && this.current.source !== 'auto') aired.push(this.current.track);
    for (const item of this.history) {
      if (Date.parse(item.endedAt ?? '') < sinceMs) break;
      if (item.track && item.source !== 'auto') aired.push(item.track);
    }
    return aired;
  }

  // What is ahead of a listener request, as its intro's prompt sees it:
  // `linkPrev`, the track it queues behind (the last upcoming row, else the
  // track on air: requests append to the end), and `linkSeen`, the other rows
  // the prompt shows it behind it: the track on air, then each upcoming AI
  // pick and listener request (queue/pure.ts requestIntroSeesRow; an
  // operator's track, block or steer row is never shown, and recently played
  // tracks stay out). Every request path reads both when it builds the prompt
  // and passes them to push(), so the stale-link guard judges the line against
  // rows the model could have named, not ones queued while it wrote (#2607),
  // and against each of them, not only the last (#2610). linkPrev is the row
  // ahead whatever queued it, as before.
  requestIntroAhead(): { linkPrev: LinkRow | null; linkSeen: LinkRow[] } {
    const ahead = this.upcoming.at(-1)?.track ?? this.current?.track ?? null;
    const seen = [this.current?.track, ...this.upcoming.filter(requestIntroSeesRow).map(item => item.track)];
    return {
      linkPrev: ahead ? linkRowOf(ahead) : null,
      linkSeen: seen.filter((track): track is Track => !!track).map(linkRowOf),
    };
  }

  queuedIds(): Set<string> {
    const ids = new Set<string>();
    if (this.current?.track?.id) ids.add(this.current.track.id);
    for (const item of this.upcoming) {
      if (item.track?.id) ids.add(item.track.id);
    }
    return ids;
  }

  // How many LISTENER requests are queued and unaired — what
  // `settings.requests.maxPending` is a bound on.
  //
  // `routes/request.ts` used to count `upcoming.filter(i => i.requestedBy)`
  // inline, and that read every operator push as a listener waiting in line,
  // because `POST /dj/queue-track` pushes `requestedBy: 'studio'` on purpose:
  // that string is the discriminator four air-path exemptions key off (the
  // #447 length cap, the show-boundary cut, the bed's request reason, the
  // sub-crossfade warning), and an explicit operator action wants all four.
  // The cost was paid on a surface with no connection to any of them — six
  // manual Queue presses reached the default `maxPending` of 6 and answered
  // every listener "The request queue's full" for as long as those tracks took
  // to air, with nothing in the refusal or the booth log naming the cause.
  //
  // The fix is one question asked in one place rather than a second meaning
  // hung on `requestedBy`: an operator push carries `operator: true` and is not
  // a request the queue is holding on a listener's behalf. Counting `!sent`
  // would be the wrong narrowing — a sent-but-unaired request is still a
  // listener waiting, and the cap is about how deep the line gets, not about
  // how far down it Liquidsoap has already reached.
  //
  // The on-air track is deliberately NOT counted: `maxPending` bounds what is
  // still waiting, and a request that is playing has been served.
  pendingListenerRequests(): number {
    return this.upcoming.filter(i => i.requestedBy && !i.operator).length;
  }

  // Honest acknowledgement for a listener request whose resolved track is
  // already queued or on air — used when push() dedups the request (issue
  // #619). Lets the caller send a truthful line instead of a false "coming up"
  // or a phantom second back-to-back play. Distinguishes the on-air case so the
  // listener isn't told something is "on the way" when it's playing right now.
  dedupAck(track: RequestAckTrack): string {
    return this.isOnAir(track)
      ? `That one's spinning right now — stay tuned.`
      : `That track's already queued — it's on the way.`;
  }

  // Honest acknowledgement for a request refused by the repeat cooldown (B6).
  // Same on-air split as dedupAck, and for the same reason: recentlyPlayedIds
  // includes the track CURRENTLY playing, so the plain "just spun" line told a
  // listener their song was over while they could still hear it.
  cooldownAck(track: RequestAckTrack, title: string): string {
    return this.isOnAir(track)
      ? `That one's spinning right now — give it a bit before you ask again.`
      : `"${title}" just spun — give it a rest for a bit.`;
  }

  // Both pickers use lead-artist keys from the queue tail, current track, and last
  // n distinct plays. New picks append at the tail, including behind unaired requests.
  neighbourArtistRoots(n = 0): Set<string> {
    return new Set(this.neighbourArtistCredits(n).flatMap(artist => creditedActKeys({ artist })));
  }

  // The window's slots, walked ONCE for every reader below: up to n
  // queued-and-unaired tracks in queue order, the track on air, then the last n
  // distinct plays newest first. `slot` is how many slots before the NEW pick
  // each was heard — 1 is the queue tail the pick will follow — so a reader
  // that only needs the credits ignores it. One walk, so the guard's set, the
  // named list and the distances cannot disagree about which plays are in it.
  private neighbourArtistSlots(n: number): { artist: string | null | undefined; slot: number }[] {
    if (!Number.isFinite(n) || n <= 0) return [];
    const queued = this.upcoming.slice(-n);
    const out: { artist: string | null | undefined; slot: number }[] = queued.map(
      (item, i) => ({ artist: item?.track?.artist, slot: queued.length - i }),
    );
    let slot = queued.length;
    out.push({ artist: this.current?.track?.artist, slot: ++slot });
    // Distinct TRACKS, not rows — the sidecar can hold two entries for one play
    // (see recentlyPlayedByCount), and a duplicate row must not burn a slot.
    const seenIds = new Set<string>();
    const seenKeys = new Set<string>();
    let distinct = 0;
    for (const p of this._recentPlays) {
      if (distinct >= n) break;
      const k = trackKey(p);
      if ((p.id && seenIds.has(p.id)) || (k && seenKeys.has(k))) continue;
      distinct++;
      if (p.id) seenIds.add(p.id);
      if (k) seenKeys.add(k);
      out.push({ artist: p.artist, slot: ++slot });
    }
    return out;
  }

  // The same window as display credits, one per lead-artist key (first seen
  // wins), so the Agentic pick event can name exactly the artists the guard
  // will refuse. One walk serves both, so the named list and the guard's set
  // cannot drift apart.
  neighbourArtistCredits(n = 0): string[] {
    const out = new Map<string, string>();
    for (const { artist } of this.neighbourArtistSlots(n)) {
      const key = artistRootKey({ artist });
      if (key && !out.has(key)) out.set(key, String(artist).trim());
    }
    return [...out.values()];
  }

  // The same window as how many slots before the NEW pick each act was heard,
  // the nearest occurrence winning. The artist guard reads it to relax onto
  // the artist heard LONGEST ago when every candidate is inside the window
  // (L3). Every slot's credit counts, so its keys are a SUPERSET of
  // neighbourArtistRoots, which keys only the first credit per lead act: a
  // later "Daljit Chahal & Karan Aujla" behind "Daljit Chahal & Amantej Hundal"
  // adds Karan Aujla here and not there. The swap only runs when every
  // candidate is already in the roots, so the extra keys can only make a
  // distance nearer, never invent one.
  neighbourArtistDistances(n = 0): Map<string, number> {
    const out = new Map<string, number>();
    for (const { artist, slot } of this.neighbourArtistSlots(n)) {
      for (const key of creditedActKeys({ artist })) out.set(key, Math.min(slot, out.get(key) ?? Infinity));
    }
    return out;
  }

  // The window as act names for the Agentic pick event: every act the guard
  // will refuse, deduped across credits (recency.creditedActNames).
  neighbourArtistActs(n = 0): string[] {
    const out = new Map<string, string>();
    for (const credit of this.neighbourArtistCredits(n)) {
      for (const name of creditedActNames(credit)) {
        const key = artistRootKey(name);
        if (key && !out.has(key)) out.set(key, name);
      }
    }
    return [...out.values()];
  }

  // Both pickers share this album window, including every unaired queue item.
  // Compilations are exempt. A zero window disables the cooldown.
  recentAlbumKeys(hours = 0): Set<string> {
    const out = new Set<string>();
    if (!Number.isFinite(hours) || hours <= 0) return out;
    // albumKeyFor, not the pure albumKey: a queued pick or a sidecar play row
    // carries no compilation flags, and without the library fill-in a sampler
    // would enter the window it is meant to be exempt from.
    const add = (track: CandidateLike | null | undefined) => {
      const key = albumKeyFor(track || {});
      if (key) out.add(key);
    };
    for (const item of this.upcoming) add(item?.track);
    add(this.current?.track);
    // Plays are newest first, so the first expired row ends the walk.
    const cutoff = Date.now() - hours * 3_600_000;
    for (const p of this._recentPlays) {
      if (new Date(p.endedAt).getTime() < cutoff) break;
      add(p);
    }
    return out;
  }

  // The n tracks a NEW pick will follow, nearest first: queued-and-unaired
  // items from the tail (a new pick appends there), the track on air, then
  // the aired history. The genre guard's run window, walked from the same end
  // of the queue as the artist and album windows above. Under pair drain the
  // pick follows the held head, not `current`, so a window that started at
  // `current` judged the run one slot early (#2007).
  precedingTracks(n = 0): Track[] {
    if (!Number.isFinite(n) || n <= 0) return [];
    const out: Track[] = [];
    for (const item of [...[...this.upcoming].reverse(), this.current, ...this.history]) {
      if (out.length >= n) break;
      if (item?.track) out.push(item.track);
    }
    return out;
  }

  // A bed started feeding the music chain — air the link it was pushed for.
  //
  // Unlike waitForJingleClear (which computes a deadline and sleeps it out),
  // this has to be an event: the bed is pushed minutes before it airs and the
  // link must land ON it. radio.liq writes bed-playing.json the moment the bed's
  // metadata fires, so a new startedAt is the edge — deduped on that value, like
  // onTrackStarted's track key, since the file is never deleted and a stale
  // marker must not re-fire.
  //
  // Song B's own onTrackStarted also calls airIntro for this item a bed later;
  // airIntro sets introAired before any await, so that is already idempotent.
  onBedStarted() {
    // The bed is pushed immediately ahead of its item, so the item a marker
    // belongs to is the first bedded one still waiting to speak. No such item
    // (the overwhelmingly common tick) → nothing to do, skip the disk read.
    const item = this.upcoming.find(i => i.bedded && i.sent && !i.introAired);
    if (!item) return;

    let startedAt = 0;
    try {
      const m = JSON.parse(readFileSync(config.liquidsoap.bedPlayingFile, 'utf8'));
      startedAt = Number(m?.startedAt) || 0;
    } catch {
      return; // no marker — nothing has ever bedded
    }
    if (!startedAt || startedAt === this._lastBedStartedAt) return;
    this._lastBedStartedAt = startedAt;

    // _lastBedStartedAt doesn't survive a restart but the marker file (and the
    // recovered bedded item) does — an old startedAt seen on the first ticks
    // of a new process is the PREVIOUS bed, not this item's, and firing on it
    // would air the link over whatever is playing now. Only a marker fresh
    // enough to have been written since the last tick is an edge.
    const startedMs = startedAt * 1000; // liquidsoap time() is unix seconds
    if (Date.now() - startedMs > BED_MARKER_FRESH_MS) return;

    // The marker fires at cross-FEED time — the predecessor's whole exit
    // canvas plays out before the bed is dominant, and the bed was sized to
    // carry it (item.bedEntrySec). Hold the link for what remains, so the
    // DJ's first words land on the solo bed, not the outgoing song's fade.
    const waitMs = Math.max(0, startedMs + (item.bedEntrySec || 0) * 1000 - Date.now());
    this.log('beds', `bed on air → airing the link for "${item.track?.title}"${
      waitMs > 0 ? ` in ${(waitMs / 1000).toFixed(1)}s (entry cross)` : ''}`);
    // overBed: the marker above IS the bed feeding the music chain, so this is
    // the one call site that can state it as a fact rather than infer it from
    // item.bedded (see airIntro).
    const fire = () => void this.airIntro(item, this.current?.track || null, { overBed: true });
    if (waitMs > 0) setTimeout(fire, waitMs);
    else fire();
  }

  // The silent item has reached the music timeline. Release its held speech on
  // the regular say queue, not on dj_queue: this is the point of the design.
  // The pause id prevents an old marker surviving a controller restart from
  // claiming a newer held segment.
  onPauseTalkStarted() {
    const p = this._pendingVoice;
    if (!p?.pauseTalk || !p.pauseId || p.pauseReleasing) return;
    let marker: { pauseId?: string; startedAt?: number };
    try {
      marker = JSON.parse(readFileSync(config.liquidsoap.pauseTalkPlayingFile, 'utf8'));
    } catch {
      return;
    }
    if (marker.pauseId !== p.pauseId) return;
    const startedMs = Number(marker.startedAt) * 1000;
    const markerAgeMs = Date.now() - startedMs;
    // A matching pause id plus its durable commitment makes this stronger than
    // the reusable bed marker. Accept it for the silence's own lifetime so a
    // controller restart during the break can still recover the voice.
    const markerWindowMs = p.pauseSilenceMs && p.pauseSilenceMs > 0
      ? p.pauseSilenceMs + PAUSE_TALK_MARKER_POLL_MS
      : BED_MARKER_FRESH_MS;
    if (!Number.isFinite(startedMs) || markerAgeMs < 0 || markerAgeMs > markerWindowMs) return;
    p.pauseReleasing = true;
    const clips = p.clips.filter(c => existsSync(c.wavPath));
    if (!clips.length) {
      this._pendingVoice = null;
      p.onCompleted?.(false);
      void discardPauseTalkCommit();
      return;
    }
    // Wait out the predecessor's crossfade before opening the mic. radio.liq's
    // `cross` sizes a transition from the OUTGOING track's stamp, so the song
    // that just ended is still fading over the head of this silence — speaking
    // into it would put the segment under decaying music, which is the ducking
    // the break exists to replace. Measured from the silence's own start, so
    // the poll latency already spent is credited rather than paid twice, and
    // budgeted into the silence by silenceDurationMs.
    const delay = releaseDelayMs({
      incomingCrossMs: p.pauseIncomingCrossMs ?? 0,
      elapsedSinceStartMs: Date.now() - startedMs,
    });
    this.log('scheduler',
      `Pause-and-talk break on air → speaking ${p.kind}${delay ? ` after ${Math.round(delay / 1000)}s of crossfade tail` : ''}`);
    void (async () => {
      if (delay) await new Promise(r => setTimeout(r, delay));
      if (p.exchange) {
        await this.releasePauseExchange(p);
        return;
      }
      const clip = clips[0]!;
      const deliveryId = p.pauseId!;
      const seg: SegmentDesc = {
        kind: p.kind,
        channel: 'say',
        text: clip.text,
        meta: clip.meta,
        persona: clip.persona,
      };
      const waitMs = Math.max(1_000,
        (p.pauseArmedAt ?? Date.now()) + PAUSE_TALK_ARM_MAX_AGE_MS - Date.now());
      let observed = inspectPauseVoiceDelivery(deliveryId);
      try {
        // On a controller restart, `unpublished` can be the few milliseconds
        // after poll_voice removed say.txt and before it atomically wrote the
        // accepted marker. Let the still-running mixer resolve that ambiguity
        // before publishing the stable id. The first pause mixer has no
        // accepted marker, but its generic voice-playing marker is recognised.
        if (p.pauseRecovered && observed.phase === 'unpublished') {
          observed = await waitForPauseVoiceClaim(
            deliveryId,
            PAUSE_TALK_RECOVERY_AMBIGUITY_MS,
          );
        }

        const segment = speechSegment();
        const started = observed.phase === 'started'
          ? Promise.resolve(observed.startedAt)
          : waitForPauseVoiceStarted(deliveryId, waitMs, { givenUp: () => segment.stopped });
        let handoff: VoiceHandoff;
        if (observed.phase === 'published' || observed.phase === 'accepted' || observed.phase === 'started') {
          [handoff] = adoptSpeech(config.liquidsoap.sayFile, [{
            voiceId: deliveryId,
            clipMs: clipDurationMs(clip.wavPath, clip.text),
            aired: started,
          }], segment);
          this.log('scheduler', `Pause-and-talk ${p.kind} recovery observed voice ${observed.phase} — not republishing ${deliveryId}`);
        } else {
          handoff = await this._airVoice(
            config.liquidsoap.sayFile,
            clip.wavPath,
            clip.text,
            voiceGainDb(p.kind, clip.persona),
            {
              voiceId: deliveryId,
              pauseDeliveryId: deliveryId,
              airMarkerPromise: started,
              onQueued: q => this.onQueued(q, seg),
              segment,
            },
          );
          if (p.sfx) {
            await this.playSfx(p.sfx, { underVoice: true });
            p.sfx = null;
          }
        }

        const airedAt = await handoff.aired;
        if (airedAt == null) {
          // Once a stable id was published or accepted, retrying is the one
          // action that can make it play twice. Give up ownership without a
          // second handoff; a healthy mixer always supplies the start marker.
          // Stopped before its first word (#2759), a handoff is settled: left
          // open, it would hold back every other segment.
          if (handoff.dropped?.()) {
            if (p.kind === 'handoff') session.markHandoffAired();
          } else {
            this.log('error', `Pause-and-talk voice ${deliveryId} did not produce a start acknowledgement — not republishing`);
          }
          if (this._pendingVoice === p) this._pendingVoice = null;
          await discardPauseTalkCommit();
          p.onCompleted?.(false);
          return;
        }

        const completed = await this.onSpoken(handoff, seg);
        // The controller's durable acknowledgement comes AFTER the mixer's
        // start marker and ordinary post-air bookkeeping. If deletion is
        // interrupted, recoverPauseTalk sees this phase and only cleans up.
        p.pauseAcknowledgedAt = Date.now();
        await writePauseTalkCommit(p);
        if (this._pendingVoice === p) this._pendingVoice = null;
        await discardPauseTalkCommit();
        p.onCompleted?.(completed);
      } catch (err) {
        this.log('error', `Pause-and-talk voice failed: ${(err as Error).message}`);
        if (this._pendingVoice !== p) return;
        const after = inspectPauseVoiceDelivery(deliveryId);
        if (after.phase === 'unpublished') {
          p.pauseReleasing = false;
          this.disarmPauseTalk(p, 'its voice handoff failed before publication');
        } else {
          // Published/accepted is irrevocable: fallback would be a second copy.
          this._pendingVoice = null;
          await discardPauseTalkCommit();
          p.onCompleted?.(false);
        }
      }
    })();
  }

  // Background Librosa or whole-track grid preparation, one track per tick at most. The
  // gates are beat-grid-background-policy.ts's: settings and the queue first,
  // then the worker's owners (the tagger, a CLI pass's pidfile).
  async maybePrepareQueuedBeatGrid(): Promise<void> {
    const audio = settings.get().audio;
    if (beatGridBackground.stationVeto({
      enabled: true,
      paused: audio.beatGridBackgroundPaused,
      queued: !!(this.upcoming[0] || this.current),
      quietOnly: quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, audio),
    })) return cancelAnalyzerJobWait('pick-time-grid');
    const tracks = [this.upcoming[0]?.track, this.current?.track];
    if (wholeBeatGridEnabled()) prioritizeQueuedWholeBeatGrid(tracks);
    else cancelAnalyzerJobWait('pick-time-grid');
    const { tagger } = await import('./tagger.js');
    if (beatGridBackground.busyVeto({ taggerRunning: tagger.running, bulkPassRunning: bulkPassRunning() })) return cancelAnalyzerJobWait('pick-time-grid');
    if (settings.get().audio.beatGridBackgroundPaused) return cancelAnalyzerJobWait('pick-time-grid');
    if (!wholeBeatGridEnabled()) {
      const { prepareQueuedLibrosa } = await import('../music/bpm-review.js');
      return prepareQueuedLibrosa(tracks.flatMap(t => t?.id ? [t.id] : []), () => {
        const current = settings.get().audio;
        return !wholeBeatGridEnabled() && !current.beatGridBackgroundPaused && !tagger.running
          && !quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, current) && !bulkPassRunning();
      });
    }
    const current = this.current;
    const next = this.upcoming[0];
    const idle = await prepareQueuedWholeBeatGrid(tracks, (kind, message) => this.log(kind, message));
    if (idle !== 'idle' || !current?.track || !next?.track) return;
    const { prepareQueuedHybrid, prepareQueuedBpmRecovery } = await import('../music/bpm-review.js');
    const { beatGridBackfillBusy } = await import('../music/beat-grid-backfill.js');
    const remaining = () => {
      if (this.current !== current || this.upcoming[0] !== next || current.track !== tracks[1] || next.track !== tracks[0]
        || current.pausedAt || programmePaused()
        || tagger.running || bulkPassRunning() || beatGridBackfillBusy()) return null;
      const seconds = this.remainingSecOnAir();
      return seconds == null ? null : seconds - Math.max(0, Number(settings.get().crossfadeDuration) || 0);
    };
    const ids = tracks.flatMap(t => t?.id ? [t.id] : []);
    if (await prepareQueuedBpmRecovery(ids, remaining) !== 'idle') return;
    if (settings.get().audio.pickTimeHybrid) await prepareQueuedHybrid(ids, remaining);
  }

  // An exchange's break (#2435): onPauseTalkStarted's single-voice release,
  // once per line. Every line publishes under its own stable delivery id
  // (pauseLineDeliveryIds: line 0 is the bare pause id), and the lines go out as
  // ONE batch whatever holdDuckBetweenSpeakers says: there is no music under
  // the silence to duck, so a per-line wait would only put dead air between the
  // speakers.
  //
  // Exactly once per line, as for one voice. The mixer's markers name only the
  // latest id, but the lines reach it in order, so the furthest line it can be
  // shown to own (pauseExchangeOwnedThrough) means it owns every line before it
  // too: those are never republished, and only the lines after it are written.
  // Each line's bookkeeping is counted into the commitment as it completes
  // (pauseSpokenLines), so a restart between two lines does not log the first
  // one twice.
  private async releasePauseExchange(p: PendingVoice) {
    const pauseId = p.pauseId!;
    const ids = pauseLineDeliveryIds(pauseId, p.clips.length);
    const waitMs = Math.max(1_000,
      (p.pauseArmedAt ?? Date.now()) + PAUSE_TALK_ARM_MAX_AGE_MS - Date.now());
    const segs: SegmentDesc[] = p.clips.map(clip => ({
      ...exchangeSegment(clip, p.kind),
      // A held exchange's clips carry `{}` but for an operator's press on the
      // first one (holdForNextTrack), which must reach onSpoken.
      meta: { ...clip.meta, ...exchangeSegment(clip, p.kind).meta },
      settlesHandoff: clip.settlesHandoff,
    }));
    const spoken = Number.isInteger(p.pauseSpokenLines) ? Math.max(0, p.pauseSpokenLines!) : 0;
    let published = false;
    try {
      let ownedThrough = pauseExchangeOwnedThrough(ids);
      // See waitForPauseVoiceClaim: a restarted controller lets the surviving
      // mixer settle the line it may have just taken before publishing more.
      if (p.pauseRecovered && ownedThrough < ids.length - 1) {
        ownedThrough = await waitForPauseExchangeClaim(ids, PAUSE_TALK_RECOVERY_AMBIGUITY_MS);
      }
      published = ownedThrough >= 0;
      const segment = speechSegment(ids.length);
      const handoffs: (VoiceHandoff | null)[] = ids.map(() => null);
      const owned = adoptSpeech(config.liquidsoap.sayFile, ids.slice(0, ownedThrough + 1).map((id, index) => ({
        voiceId: id,
        clipMs: clipDurationMs(p.clips[index].wavPath, p.clips[index].text),
        aired: waitForPauseLineStarted(ids, index, waitMs, { givenUp: () => segment.stopped }),
      })), segment);
      for (const [index, handoff] of owned.entries()) handoffs[index] = handoff;
      if (ownedThrough >= 0) {
        this.log('scheduler', `Pause-and-talk ${p.kind} recovery observed the mixer owning ${ownedThrough + 1} of ${ids.length} lines — not republishing them`);
      }
      let rest = p.clips.slice(ownedThrough + 1);
      // A line whose audio went between arming and release (maybePushPauseTalk
      // checked them all) would reach the mixer as a hole in the conversation.
      // With nothing published the break disarms and the exchange keeps its
      // ducked delivery, as at arming; once the mixer owns a line that is
      // irrevocable, so only the lines before the missing one go out.
      const missing = rest.findIndex(clip => !existsSync(clip.wavPath));
      if (missing >= 0) {
        if (ownedThrough < 0) throw new Error(`line ${missing + 1} of the exchange was reaped before release`);
        this.log('error', `Pause-and-talk ${p.kind} line ${ownedThrough + missing + 2} of ${ids.length} was reaped before release — the rest of the exchange is dropped`);
        rest = rest.slice(0, missing);
      }
      segment.linesLeft = rest.length;
      if (rest.length) {
        const written = await this._airExchange(
          config.liquidsoap.sayFile,
          rest.map((clip, offset) => {
            const index = ownedThrough + 1 + offset;
            return {
              wavPath: clip.wavPath,
              text: clip.text,
              gainDb: voiceGainDb(p.kind, clip.persona),
              voiceId: ids[index],
              pauseDeliveryId: ids[index],
              awaitAir: () => waitForPauseLineStarted(ids, index, waitMs, { givenUp: () => segment.stopped }),
              onQueued: q => this.onQueued(q, segs[index]),
            };
          }),
          {
            // writeHandoff replaces a file the mixer has not taken within its
            // wait. A line of this break still sitting there is owned, so
            // writing over it would lose it: stop instead.
            beforeWrite: () => !pauseHandoffPending(ids),
            onFirstWritten: () => {
              published = true;
              if (p.sfx) {
                void this.playSfx(p.sfx, { underVoice: true });
                p.sfx = null;
              }
            },
            onWriteError: err => this.log('error', `Pause-and-talk ${p.kind} line failed to air: ${(err as Error).message}`),
            segment,
          },
        );
        for (const [offset, handoff] of written.entries()) handoffs[ownedThrough + 1 + offset] = handoff;
      }

      let aired = false;
      for (const [index, handoff] of handoffs.entries()) {
        if (!handoff && segment.stopped) break;
        if (!handoff) {
          this.log('error', `Pause-and-talk ${p.kind} line ${index + 1} of ${ids.length} never reached the mixer — the rest of the exchange is dropped`);
          break;
        }
        // Booked before a restart, so it aired: its start was what booked it.
        if (index < spoken) { aired = true; continue; }
        const airedAt = await handoff.aired;
        if (airedAt == null && handoff.dropped?.()) break;
        if (airedAt == null) {
          // As for one voice: once an id is published or accepted, a retry is
          // the one action that can make it play twice.
          this.log('error', `Pause-and-talk voice ${handoff.voiceId} did not produce a start acknowledgement — not republishing`);
          break;
        }
        aired = (await this.onSpoken(handoff, segs[index])) || aired;
        p.pauseSpokenLines = index + 1;
        await writePauseTalkCommit(p);
      }
      if (aired) {
        // One webhook for the whole exchange, as deliverExchange sends it.
        webhooks.notify('dj.say', {
          text: (segment.stopped ? p.clips.slice(0, p.pauseSpokenLines) : p.clips).map(c => `${c.persona?.name || 'DJ'}: ${c.text}`).join('\n'),
          kind: p.kind,
        });
      }
      if (segment.stopped && p.kind === 'handoff') session.markHandoffAired();
      p.pauseAcknowledgedAt = Date.now();
      await writePauseTalkCommit(p);
      if (this._pendingVoice === p) this._pendingVoice = null;
      await discardPauseTalkCommit();
      p.onCompleted?.(aired);
    } catch (err) {
      this.log('error', `Pause-and-talk exchange failed: ${(err as Error).message}`);
      if (this._pendingVoice !== p) return;
      if (!published && pauseExchangeOwnedThrough(ids) < 0) {
        p.pauseReleasing = false;
        this.disarmPauseTalk(p, 'its voice handoff failed before publication');
      } else {
        // A line the mixer owns is irrevocable: a fallback would be a second copy.
        this._pendingVoice = null;
        await discardPauseTalkCommit();
        p.onCompleted?.(false);
      }
    }
  }

  // Poll now-playing.json every 1.5s and dispatch track changes. Each tick also
  // refreshes the in-memory copy getNowPlaying() serves, so the per-listener
  // /now-playing poll never has to touch the disk.
  private readonly stemOutputStarts = new Map<string, number>();

  stemOutputStartedAt(clipPath: string): number | undefined {
    return this.stemOutputStarts.get(clipPath);
  }

  // One watcher step that must not cost the steps after it: a throw while
  // handling a track start used to skip that tick's drain, deadline pick and
  // auto-return. Logged at most once a minute per step, since a fault that
  // stays would otherwise repeat every 1.5s.
  private watcherStep(name: string, step: () => void) {
    try {
      step();
    } catch (err) {
      let limiter = this._watcherWarnings.get(name);
      if (!limiter) this._watcherWarnings.set(name, limiter = warnLimiter(60_000));
      const line = `Now-playing watcher: ${name} failed: ${(err as Error)?.message ?? String(err)}`;
      if (limiter.warn(`[queue] ${line}\n${(err as Error)?.stack ?? ''}`)) this.log('error', line);
    }
  }
  private readonly _watcherWarnings = new Map<string, WarnLimiter>();

  startWatcher() {
    const tick = async () => {
      this._nowPlaying = await this.readNowPlayingFromDisk();
      this._nowPlayingFresh = true;
      this.watcherStep('track start', () => this.onTrackStarted(this._nowPlaying));
      void this.reconcileFlowPlayback();
      const marker = this._nowPlaying;
      if (typeof marker?.filename === 'string' && typeof marker.outputStartedAt === 'number') {
        const blend = [this.current?.stemBlend, this.history[0]?.stemBlend].find(candidate =>
          candidate && [candidate.clipPath, candidate.leadPath, candidate.entryPath].some(file => file === marker.filename));
        if (blend && !this.stemOutputStarts.has(marker.filename)) {
          this.stemOutputStarts.set(marker.filename, marker.outputStartedAt);
          if (marker.filename === blend.leadPath) blend.leadOutputAt = marker.outputStartedAt;
          if (marker.filename === blend.entryPath) blend.entryOutputAt = marker.outputStartedAt;
          if (this.stemOutputStarts.size > 12) this.stemOutputStarts.delete(this.stemOutputStarts.keys().next().value!);
          this.persist();
        }
      }
      this.watcherStep('jingle seam', () => this.recheckJingleSeam());
      // Beds ride the same tick rather than a poller of their own — a bed's
      // start is a track-boundary event like any other, and the 1.5s cadence is
      // already inside the head budget bed-policy sizes the bed with.
      this.watcherStep('bed start', () => this.onBedStarted());
      this.watcherStep('pause-talk start', () => this.onPauseTalkStarted());
      void this.maybeAirJingleOverlay();
      // Pair-aware transitions: the deadline pick + a drain re-run every
      // tick. Drain holds are time-gated, and push() only fires the drain on
      // mutation — the clock advancing past a deadline has to re-trigger it
      // from here (cheap: senderBusy + an immediate hold-break otherwise).
      void this.maybePrepareQueuedBeatGrid().catch(() => {}); // Optional work stays off the handoff path.
      this.watcherStep('deadline pick', () => this.maybeDeadlinePick());
      void this.drainToLiquidsoap();
      // Auto-return (S19) rides this tick rather than a timer of its own: the
      // deadline moves with every press and every queue change, and 1.5s is
      // well inside a clock counted in minutes.
      this.watcherStep('auto-return', () => this.maybeAutoReturn());
    };
    void tick();
    setInterval(tick, NOW_PLAYING_POLL_MS);
    this.log('scheduler', 'Now-playing watcher started');
  }

  /** Every press placed in the queue, with its words, for the admin
   *  GET /dj/placed. In queue order, then airing order. */
  placedRead() {
    return this.upcoming.flatMap(item => placedPresses(item.drops ?? []).map(p => ({
      ...p,
      before: this.qidOf(item),
      track: { title: item.track?.title ?? null, artist: item.track?.artist ?? null },
    })));
  }

  snapshot() {
    const mapItem = (i: QueueItem, previous?: QueueItem | null) => ({
      // The row's own id, which a queue edit addresses (S2). Opaque and per
      // row: a track id is not unique in the queue.
      qid: this.qidOf(i),
      // Track id rides along so the admin dash can target rows for the
      // queue-cancel button (DELETE /dj/queue/:trackId); named to match the
      // subsonic_id already public on /now-playing.
      subsonic_id: i.track.id,
      title: i.track.title,
      artist: i.track.artist,
      album: i.track.album,
      requestedBy: i.requestedBy,
      source: i.source,
      startedAt: i.startedAt,
      endedAt: i.endedAt,
      queuedAt: i.queuedAt,
      sent: i.sent,
      // The operator block this row belongs to (#1622 FR 4), or absent. Carries
      // its own index/size rather than being counted here, so a block half
      // played still reads "9 of 11" instead of shrinking with the queue.
      block: i.block || undefined,
      flow: i.flow ? { id: i.flow.occurrenceId, label: i.flow.label, index: i.flow.index, size: i.flow.members.length, durations: i.flow.members.map(member => member.duration) } : undefined,
      // The track arrives via a pre-rendered stem blend rather than a plain
      // crossfade (#1257 — the admin queue badges the seam type). Stamped at
      // pair drain, cleared if the clip is pulled with a cancel, so it's
      // definitive, not a prediction; absent = plain crossfade.
      stemSeam: i.stemSeam || undefined,
      stemBeats: i.stemBlend?.kind === 'stem-beats' || undefined,
      stemBeatsIn: (i.stemSeam && previous?.stemBlend?.kind === 'stem-beats'
        && previous.stemBlend.incomingTrackId === i.track.id) || undefined,
    });
    // Running-order timing. `duration` is the playable span in seconds,
    // the same measure as /now-playing's; `airsAt` is the upcoming item's
    // forecast start, live-edge like `startedAt` (operator surfaces show it as
    // is; a listener surface would add stream.bufferSeconds). Both are ABSENT
    // when unmeasured, never zeroed, so a client reads "unknown" for itself.
    const nowMs = Date.now();
    const seconds = (sec: number | null) => (sec == null ? undefined : Math.round(sec * 10) / 10);
    const timing = this.upcomingTiming();
    return {
      current: this.current
        ? {
            ...mapItem(this.current, this.history[0]),
            // Shift the published on-air start by accumulated/active idle-pause
            // time (#2403) so listener clocks and progress bars count audible
            // playback only, while history retains the original air timestamp.
            startedAt: effectiveStartedAtIso(this.current, nowMs) ?? this.current.startedAt,
            // When the track was first heard, after a between-tracks jingle
            // (#2519): the clock anchor every forecast below counts from. It
            // can sit in the future while the jingle plays, which startedAt
            // (capped at now) never does. Absent when nothing delayed it.
            heardAt: (() => {
              const ms = heardAtMs(this.current, nowMs);
              return ms == null ? undefined : new Date(ms).toISOString();
            })(),
            duration: seconds(this.playableSecOf(this.current)),
            // How long it is on air from `startedAt`, where stem clips add to
            // `duration`: what a progress bar runs to. Absent when they don't.
            onAirSec: seconds(this.currentOnAirSec()),
          }
        : null,
      upcoming: this.upcoming.map((item, n) => ({
        ...mapItem(item, n === 0 ? this.current : this.upcoming[n - 1]),
        // No edit can move or remove this row (S2): a pause-and-talk break is
        // in the mixer ahead of it (queue-edit-policy.ts breakArmedAhead), so
        // a console disables its controls. Absent otherwise. The row the mixer
        // takes next is not flagged: whether it has left dj_queue is a telnet
        // read, and an edit that meets it answers `committed`.
        locked: queueEdit.breakArmedAhead(item) || undefined,
        // The operator's voice drops and placed lines before this row
        // (voice-drop.ts, placed-line.ts), one entry per press in airing
        // order: `kind` says which. Never a line's words, which have not
        // aired yet: this read is public, and the admin GET /dj/placed has
        // them. Absent when none.
        drops: item.drops?.length ? placedPresses(item.drops).map(p => ({ id: p.id, kind: p.kind, durationSec: p.durationSec })) : undefined,
        duration: seconds(timing[n].durationSec),
        airsAt: timing[n].airsInSec == null
          ? undefined
          : new Date(nowMs + timing[n].airsInSec * 1000).toISOString(),
      })),
      // What `airsAt` means, for a client that would otherwise take the fade
      // off itself (schemas/transitions.ts seamReadSchema says the same on
      // GET /dj/seam). Absent on a station whose airsAt is the previous end.
      airsAtIs: 'fade-start' as const,
      // What the on-air track's clock counts from (#2519): 'heard' means a
      // track after a between-tracks jingle is counted from when it was first
      // heard (current.heardAt), so airsAt already holds the jingle. A console
      // that adds a jingle's length itself drops that when it sees this.
      // Absent on a station from before it.
      airsAtFrom: 'heard' as const,
      // The revision of the upcoming order (S2, queue-edit-policy.ts): an edit
      // sends the one it read, and a stale one is refused with this order.
      queueRev: this.queueRevision(),
      history: this.history.map((item, n) => mapItem(item, this.history[n + 1])),
      // One operator-facing answer for the imminent FINALISED seam. Effect
      // flags live on opposite sides of the pair and remain proposals until
      // the incoming item drains, so derive + gate this here rather than
      // making the dashboard reverse-engineer mixer precedence/lifecycle.
      nextTransition: nextTransitionLabel(this.current, this.upcoming[0]),
      djLog: this.djLog.slice(0, 50),
      // As they act on air (effectiveAutoPick): off in Manual whatever the
      // switch holds, and exactly the switch in Auto.
      autoPick: this.effectiveAutoPick(),
      autoLink: this.effectiveAutoLink(),
      // Who drives the air (station-mode.ts). This snapshot is the public
      // GET /state, so the change record stays on the admin GET /dj/mode.
      mode: stationModePublic(),
      mic: micPublic(),
      pickerBusy: this.pickerBusy,
    };
  }

  // The admin seam read (broadcast/seam-read.ts): what the controller armed for
  // each seam, from memory. The running-order clock is upcomingTiming(), so its
  // airsAt can never disagree with GET /state's.
  seamRead(): SeamRead {
    const nowMs = Date.now();
    const s = settings.get();
    const crossfade = Number(s?.crossfadeDuration);
    return buildSeamRead({
      nowMs,
      current: this.current,
      currentStartedAtMs: effectiveStartedAtMs(this.current, nowMs),
      currentHeardAtMs: heardAtMs(this.current, nowMs),
      currentSeamLabel: this.current && this._airedSeam?.item === this.current ? this._airedSeam.label : undefined,
      currentDurationSec: this.current ? this.playableSecOf(this.current) : null,
      currentOnAirSec: this.currentOnAirSec(),
      upcoming: this.upcoming,
      timing: this.upcomingTiming(),
      crossfadeSec: Number.isFinite(crossfade) && crossfade >= 0 ? crossfade : null,
      enabledEffects: settings.enabledEffects(s),
      markers: readSeamMarkers(),
      fadeOutSec: fadePolicy.fadeSecFor(s?.crossfadeDuration),
      fade: this.fadeOnAir(nowMs),
      takesAsk: this.upcoming.map(i => (!this.askHandedOver(i) ? true : this.askEntryReopened(i) ? 'entry' : false)),
    });
  }

  // ── The operator's transition ask (#2511; rules in seam-ask-policy.ts) ──

  // Set or clear the operator's ask on one side of an upcoming track the drain
  // has not reached (asks ahead: usually the row behind the pair the mixer
  // already holds). Synchronous from the read to the write, so no drain can
  // reach the track in between: the drain marks a track in _mixApplied before
  // it reads a flag.
  askSeam(
    expectId: string,
    effect: seamAsk.SeamAskEffect | null,
    side: 'entry' | 'exit' | undefined,
    by: string | null,
  ): { ok: true; item: QueueItem; side: 'entry' | 'exit'; ahead: boolean } | { ok: false; reason: SeamAskRefusal } {
    const resolvedSide = seamAsk.askSide(effect, side);
    const target = seamAsk.askTarget(
      this.upcoming.map(i => ({ id: i.track?.id ?? null, handedOver: this.askHandedOverFor(i, resolvedSide) })),
      expectId,
    );
    // Refused: the first row of that id, so the policy says which refusal.
    const item = (target.index >= 0 ? this.upcoming[target.index] : this.upcoming.find(i => i.track?.id === expectId)) ?? null;
    const prevTrack = item ? this.seamPrevOf(item) : null;
    const prev = prevTrack ? seamAsk.exitAsAsked(prevTrack) : null;
    const gesture = effect && effect !== 'normal' ? effect : null;
    const reason = seamAsk.seamAskRefusal({
      expectId,
      effect,
      next: item ? {
        id: item.track?.id ?? null,
        sent: item.sent === true,
        drained: this.askHandedOverFor(item, resolvedSide),
        stemSeam: item.stemSeam === true,
      } : null,
      prev,
      djMode: settings.getEffectivePersona()?.djMode === true,
      enabled: gesture ? settings.effectEnabled(gesture) : true,
      fits: () => !!gesture && !!item && mix.effectAllowedFor(gesture, this.mixAnalysisFor(prevTrack), this.mixAnalysisFor(item.track, 'head')),
      bpm: item ? this.mixAnalysisFor(item.track).bpm : null,
      stationCrossSec: settings.get()?.crossfadeDuration ?? null,
    });
    if (reason) return { ok: false, reason };
    // A lapsed entry ask (the row moved since) goes with this press.
    const prevId = prevTrack?.id ?? null;
    // Read before the write: the press replaces the lapsed ask that reopens it.
    const reopening = resolvedSide === 'entry' && this.askHandedOver(item!);
    const ask = seamAsk.nextOperatorAsk(seamAsk.standingAsk(item!.track.operatorAsk, prevId), resolvedSide, effect, by, prevId);
    if (ask) item!.track.operatorAsk = ask;
    else delete item!.track.operatorAsk;
    // A press on the entry side answers whatever lapsed there.
    if (resolvedSide === 'entry') delete item!.track.operatorAskLapsed;
    // The drain has been here: the next one writes the entry side again.
    if (reopening) item!.track.askReopened = true;
    this.persist();
    const what = effect == null ? 'cleared (back to the DJ\'s)' : effect;
    this.log('mix', `operator ${resolvedSide} ask ${what} → "${item!.track.title}"`, { by, side: resolvedSide, effect });
    return { ok: true, item: item!, side: resolvedSide, ahead: target.index > 0 };
  }

  // ── Fade out now (S7; rules in fade-policy.ts, the ramp in radio.liq) ──

  // The fade running now, or null. A read only: one past its end (the mixer
  // skipped, the watcher has seen the next track or will) reads as null and is
  // replaced by the next press; onTrackStarted and an idle pause clear it.
  fadeOnAir(nowMs = Date.now()): fadePolicy.FadeState | null {
    return fadePolicy.fadeRunning(this._fade, nowMs) ? this._fade : null;
  }

  // End the track on air with a fade. `expectId` makes it targeted, refused
  // with skip's reasons once that track has gone. The mixer ramps and skips;
  // meanwhile the held pick is committed, as a skip does (#1300), so what
  // follows is the queue's next track rather than a fallback fill. The press
  // never waits for that commit: `next` is `pending` until it settles, then the
  // fade's own `next` (on the seam read) says what followed.
  async fadeOutNow(expectId: string | null = null): Promise<
    | { ok: true; fade: fadePolicy.FadeState; next: fadePolicy.FadeState['next'] }
    | { ok: false; reason: FadeRefusalReason; onAirId?: string | null }
  > {
    // First, or a frozen track is refused for another reason: off air
    // now-playing.json is gone, so expectId would read as track-changed.
    if (programmePaused()) return { ok: false, reason: 'programme-paused' };
    if (this.fadeOnAir()) return { ok: false, reason: 'already-fading' };
    if (expectId) {
      const refusal = await this.skipTargetRefusal(expectId);
      if (refusal) return { ok: false, reason: refusal.reason, onAirId: refusal.onAirId };
    }
    const cur = this.current;
    if (!cur?.track) return { ok: false, reason: 'nothing-on-air' };
    const s = settings.get();
    const fadeSec = fadePolicy.fadeSecFor(s?.crossfadeDuration);
    const crossSec = Number(cur.track.crossSec ?? s?.crossfadeDuration) || 0;
    const refusal = fadePolicy.fadeRefusal({
      remainingSec: this.remainingSecOnAir(),
      fadeSec,
      crossSec,
      // The on-air item's clip is still ahead while it plays (pendingClipPaths).
      blendQueued: !!cur.stemBlend?.clipPath,
    });
    if (refusal) return { ok: false, reason: refusal };
    const answer = await liquidsoapControl.fadeOutTrack(fadeSec);
    if (answer === 'busy') return { ok: false, reason: 'already-fading' };
    if (answer === 'paused') return { ok: false, reason: 'programme-paused' };
    if (answer === 'unsupported') return { ok: false, reason: 'mixer-too-old' };
    if (answer !== 'ok') throw new Error('the mixer refused the fade');
    const fade: fadePolicy.FadeState = {
      trackId: cur.track.id ?? null,
      title: cur.track.title ?? null,
      artist: cur.track.artist ?? null,
      startedAt: Date.now(),
      durationSec: fadeSec,
      next: fadePolicy.fadeNextAtPress(this.upcoming.length),
    };
    this._fade = fade;
    this.log('scheduler', `fading out "${cur.track.title}" over ${fadeSec}s (operator)`);
    const result = { ok: true as const, fade: { ...fade }, next: fade.next };
    if (fade.next === 'pending') {
      void this.commitBeforeSkip().then(
        prep => {
          fade.next = fadePolicy.fadeNextAfterCommit(prep, Date.now(), fade.startedAt + fade.durationSec * 1000);
        },
        (err: Error) => {
          fade.next = 'fallback';
          this.log('error', `fade: could not commit the next track: ${err.message}`);
        },
      );
    }
    return result;
  }

  // Now-playing as Liquidsoap last reported it. Served from the watcher's
  // in-memory copy: every listener polls /now-playing every ~5s and the
  // watcher already re-reads the file every 1.5s, so a per-request disk
  // read + parse buys nothing. Falls back to a direct read until the first
  // watcher tick lands (or when the watcher was never started, e.g. one-off
  // scripts). Returns a copy — callers (routes/public.ts) enrich the object
  // in place and must not leak those fields into the shared cache.
  async getNowPlaying() {
    const np = this._nowPlayingFresh
      ? this._nowPlaying
      : await this.readNowPlayingFromDisk();
    if (!np) return null;
    const copy = { ...np };
    const current = this.current;
    if (current && current.track.id === copy.subsonic_id && current.startedAt) {
      const inbound = this.history[0]?.stemBlend;
      const onLead = current.stemBlend?.leadPath && current.stemBlend.leadPath === copy.filename;
      const afterEntry = inbound?.entryPath && copy.filename !== inbound.entryPath && current.stemSeam;
      if (onLead || afterEntry) {
        const anchor = Date.parse(current.startedAt);
        if (Number.isFinite(anchor)) copy.outputStartedAt = copy.outputTrackStartedAt ?? ((inbound?.entryPath && this.stemOutputStartedAt(inbound.entryPath)) || anchor);
      }
    }
    return copy;
  }

  async readNowPlayingFromDisk() {
    try {
      const raw = await readFile(config.liquidsoap.nowPlayingFile, 'utf8');
      const nowPlaying = JSON.parse(raw);
      if (typeof nowPlaying?.subsonic_id !== 'string') return nowPlaying;
      try {
        const output = JSON.parse(await readFile(config.liquidsoap.streamClockFile, 'utf8'));
        const startedAt = outputStartedAt(nowPlaying, output);
        if (startedAt != null) {
          nowPlaying.outputStartedAt = startedAt;
          nowPlaying.outputTrackStartedAt = outputTrackStartedAt(output, startedAt);
        }
      } catch { /* The output marker may not have arrived yet. */ }
      return nowPlaying;
    } catch {
      return null;
    }
  }
}

// The queue instance's public surface — the type modules that receive the
// singleton (broadcast/programme.ts, dj-agent.ts) annotate their `queue` param
// against. A type-only export, so importers pull it without a runtime cycle.
export type QueueApi = InstanceType<typeof Queue>;

export const queue = new Queue();
setHostNameScene(() => queue.hostNameScene());
// Only once it has landed: a restart that fails leaves the mixer off air.
liquidsoapControl.onMixerRestart(landed => { if (landed) setStreamOffAir(false); });

// Every settings writer publishes through the cache. Refresh the same-show host
// and synchronously detach obsolete uncommitted speech before any later await.
settings.onCacheChange(() => {
  session.refreshHost();
  queue.invalidateObsoleteHostSpeech();
});

// Handing the rotate to the controller starts a clean N-track cycle (#1619).
// Registered here rather than called from settings.update() because settings.ts
// already imports broadcast/jingle-rotate.ts and this module imports settings —
// a direct call would close the cycle. It also catches every writer, not just
// the admin route: a backup restore reaches update() directly. Only the switch
// TOWARD the controller matters; going back to the mixer leaves a count nothing
// is reading, and zeroing it would be a change the operator did not ask for.
onJingleRotateOwnerChange(owner => {
  if (owner === 'controller') queue.resetRotateJingleCount();
});

// The station mode's side effects on the queue live on the queue; the mode
// module stays free of a queue import.
onStationModeChange((next, prev) => queue.onStationModeChanged(next, prev));
setAutoReturnSource(() => queue.autoReturnView());

// The station-ID and hourly prompts read their kind's recent frames through
// broadcast/kind-openers.ts, which never imports the queue.
setKindOpenersSource((kind) => queue.getRecentKindOpeners(kind));
