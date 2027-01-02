// The shapes that flow through the queue: a track as the picker hands it over,
// the queue item wrapping it, and what the watcher reads back off disk.
//
// Part of the queue/ split - see ../queue.ts, which owns the Queue class.

import type { TrackOutro, TrackKeyRange } from '../../music/library-db.js';
import type { HostSpeechStamp } from '../session.js';
import type { RegularStemPlayback } from '../stem-blend.js';
import type { ClipSeamCues } from '../stem-seam.js';
import type { TransitionEffect } from '../../settings/vocab.js';
import type { FlowPlayback } from '../../music/sub-flow-playback.js';
import type { StemBeatsPlayback } from '../stem-beats.js';
import type { StemBeatsPreview, StemPreparationTiming } from '../../music/stem-beats-extraction.js';
import type { ClipQa, MixDropReason, SeamAskLapse, SeamOperatorAsk } from '../../schemas/transitions.js';
import type { MixInStamps, MixOutStamps } from '../../music/hot-mix-seam.js';
import type { SafeFallback, SafeOutStamps } from '../../music/safe-out-policy.js';

/** A track's transition-effect flags alone, as transitionAskOf reads them. */
export type DjGestures = Partial<Record<TransitionEffect | 'washoutAuto', boolean>>;

// A persona as it flows through the queue's voice path — only `id`/`name`/
// `djMode` are read here; the rest rides through to tts.speak()/voiceGainDb().
export interface Persona {
  id?: string;
  name?: string;
  djMode?: boolean;
  [k: string]: unknown;
}

// A playable track. A loose bag by design: picks arrive from the LLM agent and
// from Subsonic carrying different subsets, and applyMixTransition arms/strips
// the transition-effect flags in place. Every field is optional so a partial
// pick and a fully-analysed one share one type.
export interface Track {
  id?: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  year?: number | null;
  duration?: number | null;
  bpm?: number | null;
  musicalKey?: string | null;
  loudnessLufs?: number | null;
  peakDb?: number | null;
  // OpenSubsonic ReplayGain block riding the raw Navidrome song object —
  // subsonic.ts returns API children unmodified, so tagged files carry it
  // into the queue for free. applyLoudnessGain prefers it over the measured
  // LUFS when settings.loudness.source allows (issue #998).
  replayGain?: { trackGain?: number | null; trackPeak?: number | null } | null;
  introMs?: number | null;
  keyRanges?: TrackKeyRange[] | null;
  outro?: TrackOutro | null;
  gainDb?: number;
  // Transition-effect flags + their stamped parameters (armed/stripped by
  // applyMixTransition, consumed by subsonic.getAnnotatedUri and radio.liq).
  sweep?: boolean;
  washout?: boolean;
  washoutAuto?: boolean;
  washoutDelay?: number;
  blend?: boolean;
  dissolve?: boolean;
  chop?: boolean;
  chopPeriod?: number;
  loop?: boolean;
  loopBar?: number;
  crossSec?: number;
  // Show-boundary fade (#1574): this track was cued out at a show change, so
  // its ending is a cut rather than its own. radio.liq reads liq_show_fade off
  // the OUTGOING track and suppresses the exit gestures above.
  showFade?: boolean;
  // The durable seam record (library.db plays.transition_*): the DJ's ask on
  // this pick before any strip, and every armed gesture a strip took back.
  // Rides the track so it survives queue.json across a restart; written to
  // the play row when the track airs. Never annotated to Liquidsoap.
  transitionAsk?: TransitionEffect | 'normal';
  mixDrops?: MixDrop[];
  // The operator's ask on this track, one per side (POST /dj/seam/ask, rules
  // in broadcast/seam-ask-policy.ts). Set before the drain; the drain overlays
  // it on the DJ's flags. Kept after, for the seam read and the play event.
  // Never annotated to Liquidsoap.
  operatorAsk?: SeamOperatorAsk;
  // The DJ's own gesture flags under an operator ask, kept by the drain's one
  // overlay (seam-ask-policy.ts overlayOperatorAsk) and put through the same
  // strips as the track's, so the anti-streak ledger reads the DJ's choice as
  // it would without an ask. Its presence marks the overlay as done: a resent
  // row is never overlaid again. Never annotated to Liquidsoap.
  djGestures?: DjGestures;
  // A row a queue edit took back after its drain took a fresh operator entry
  // ask for its new pair (seam-ask-policy.ts entryReopened): the next drain
  // writes the entry side again from the ask, which the once-per-track
  // overlay would otherwise never read. Never annotated to Liquidsoap.
  askReopened?: true;
  // The operator entry ask the drain dropped because the track no longer
  // followed the one it was pressed behind (#2518), for the seam read. Never
  // annotated to Liquidsoap.
  operatorAskLapsed?: SeamAskLapse;
  [k: string]: unknown;
}

// One armed gesture that did not reach air, and why. `auto` marks the
// length-cap washout, which the controller armed rather than the DJ.
export interface MixDrop {
  effect: TransitionEffect;
  reason: MixDropReason;
  auto?: true;
}

// A track a spoken line may back-announce, slimmed to what the stale-link
// guard (queue/pure.ts shouldDropStaleLink) compares.
export interface LinkRow {
  id: string | null;
  title: string | null;
  artist: string | null;
}

// One entry in the queue. `upcoming` holds these before play; `current` and
// `history` are the same shape with the runtime-stamped startedAt/endedAt/
// source added.
export interface QueueItem {
  track: Track;
  requestId?: string | null;
  // A listener can claim an unsent automatic Flow member without changing
  // ownership of the occurrence. Cancellation restores these original fields.
  listenerAttachment?: { requestId?: string | null; requestedBy?: string | null; dedication?: QueueItem['dedication'] };
  // All members of a Flow created for a listener belong to that request.
  // Only the requested member carries requestedBy and consumes a request slot.
  listenerFlow?: boolean;
  // The row's own id (S2 queue editing): what an edit addresses, since a track
  // id is not unique in the queue (a block may carry one track twice), and what
  // the queue revision hashes (queue-edit-policy.ts). Stamped by push();
  // a row recovered from a queue.json written before it is given one on first
  // read (queue.qidOf). Persisted with the row.
  qid?: string;
  requestedBy?: string | null;
  dedication?: { target: string; locale: 'en-US' | 'en-IN' | 'hi-IN' } | null;
  // This item was queued by the OPERATOR, not by a listener. It exists because
  // `requestedBy` cannot answer that question: the studio queue pushes
  // `requestedBy: 'studio'` precisely so it inherits the four exemptions that
  // discriminator carries (the #447 length cap, the show-boundary cut, the
  // bed's request reason, the sub-crossfade warning), and every one of those
  // is right for an operator push. What is NOT right is `routes/request.ts`
  // reading the same truthiness as "a listener is waiting" — six manual Queue
  // presses then filled `requests.maxPending` and shut the listener request
  // line, with nothing in the refusal naming the cause.
  //
  // So the origin gets its own field rather than overloading that one, and the
  // two questions stay separable. It answers "who queued this?" and nothing
  // else. Its readers:
  //   - `queue.pendingListenerRequests()`: an operator push is not a listener
  //     waiting in line;
  //   - `queue-edit-policy.ts`: an operator row is neither a listener's
  //     request nor the AI's own pick, so Auto lets it move;
  //   - `auto-return-policy.ts` `isDjTrack()`: an operator row holds the desk;
  //   - `play-source-policy.ts` `playSource()`: the play's `source` and the
  //     playback-failure record's say 'operator'.
  // None of those is an air-path exemption. Those exemptions read
  // `requestedBy`, never this field, or they quietly acquire a second
  // discriminator that can disagree with the first.
  //
  // ABSENT means "not known to be an operator push", which is what an item
  // recovered from a `queue.json` written before this field reads as — i.e.
  // exactly the old behaviour, for the ≤2h such a snapshot survives.
  operator?: boolean;
  // This item was queued as part of an operator BLOCK — a whole album, or a
  // run of tracks for an artist show (#1622 FR 4).
  //
  // IDENTITY ONLY. Nothing on the air path may branch on it: the block airs as
  // ordinary FIFO queue items, with exactly the exemptions `requestedBy:
  // 'studio'` and `allowDuplicate` already carried, and adding a third
  // discriminator here is how the drain would come to treat "in a block"
  // as a fourth kind of track. It exists so three surfaces can say what a
  // listener already hears — the booth log names the block once instead of
  // thirty times, the admin queue badges the rows, and
  // `DELETE /dj/queue/block/:id` can undo one press with one press.
  //
  // `index`/`size` are stamped from the PLAN, so they describe the block as it
  // was queued and do not shrink as it plays out ("3 of 11" stays "3 of 11").
  block?: { id: string; label: string; index: number; size: number };
  flow?: FlowPlayback & { index: number; deliveryStartedAt?: number; handedAt?: number };
  // One of a steer's opening tracks, keyed by that steer's start. PRIVATE:
  // identity for clearing them with the steer, never projected (snapshot()'s
  // field list does not name it), so to a listener it is an ordinary pick.
  // A single queued track (`until: 'once'`) carries STEER_ONCE_KEY instead.
  steer?: string;
  // This item's link was asked for by the operator by hand (a steer's "Introduce
  // on air"): a manual trigger, so the station voice switch does not silence it
  // (voice-policy.ts trackLineVoiceAllowed). Absent on every automatic line.
  introByOperator?: boolean;
  // The library's BPM and key for this track, read once when it is queued
  // (push) or, for an untracked play, when it goes on air (#2584). A queued
  // track usually carries only id/title/artist, and the seam read, polled once
  // a second, must not search the library, so it reads these. DISPLAY ONLY:
  // mix decisions keep resolving through queue.mixAnalysisFor, which reads the
  // library live, so a reanalysis while the track waits still reaches the mix.
  // Absent on a queue.json written before it, and when the library has no row.
  libraryMix?: { headBpm?: number; tailBpm?: number; bpm: number | null; musicalKey: string | null };
  intent?: string | null;
  introScript?: string | null;
  // Persist the one-label pass so retries/recovery cannot eat a second label
  // that belongs to the spoken text. Absent on legacy queue snapshots.
  introLabelChecked?: boolean;
  // push() judged this script for another writing system (script-leak-policy)
  // against the names its writer was handed, which a later render cannot see
  // (they are not persisted). A render keeps it. Absent on legacy snapshots,
  // which are judged on the station's names.
  introScriptChecked?: boolean;
  introKind?: string;
  // Who WROTE introScript. Carried on the item because the line is rendered in
  // drainToLiquidsoap and aired in airIntro, both later than generation and
  // both of which used to re-resolve the speaker from the wall clock — so
  // across a show boundary a line written for the incoming DJ got spoken in the
  // outgoing DJ's voice. Decided once at generation and persisted in the
  // wholesale queue snapshot, so recovery keeps the real author. Host-owned
  // speech is separately freshness-stamped below and invalidated before redrain.
  introPersona?: Persona | null;
  /** Explicit ownership of ordinary host speech, captured when its script was written. */
  introHostSpeech?: HostSpeechStamp | null;
  // Editorial session that wrote a DJ link. A link may be rendered and held
  // beyond a show boundary, but it must never cross into the next show's
  // session — even when the same persona hosts both shows.
  introSessionKey?: string | null;
  aiPicked?: boolean;
  // Picker's padded show forecast, independent of whether its link spoke a
  // clock. Persisted so selection checks follow that show's live length limit.
  selectionShowAt?: number | null;
  // The show this item was chosen for (show-boundary showKeyAt, at its
  // selection moment), stamped when queued. Kept, not recomputed later: a
  // takeover that has since expired or a grid edited meanwhile would change
  // the answer for a moment in the past.
  showKey?: string | null;
  linkPrev?: LinkRow | null;
  // The other rows a listener request intro's prompt showed behind it: the
  // track on air and each upcoming AI pick and listener request, never an
  // operator's row (queue/pure.ts requestIntroSeesRow), read with linkPrev when
  // the prompt was built (queue.requestIntroAhead). shouldDropStaleLink judges
  // the line against each of them, not only linkPrev, because the request
  // agent is shown the track on air and the notes of every queued pick
  // (#2610), on whole words where linkPrev is a substring test. Never a
  // source of names the line may say (introNames, introCredits, trackNames
  // read linkPrev only). Absent on legacy snapshots and on links, which are
  // judged on linkPrev alone.
  linkSeen?: LinkRow[] | null;
  // Epoch ms of the air moment this item's link was WRITTEN against — stamped
  // only when the generator actually handed the model a clock to speak
  // (queue/pure.ts linkClockAt), so an item with no stamp made no claim about
  // the time and is never dropped for drifting. airIntro compares it with the
  // real air moment; see linkClockDrifted (#1314).
  linkClockAt?: number | null;
  introWav?: string | null;
  introAired?: boolean;
  // The operator's voice drops placed before this track (voice-drop.ts, S4),
  // in the order they air. They take the change into this track in place of
  // its link: publishIntro airs them instead, and placing one clears the
  // link. A drop is tied to the track after its gap: it moves with it, and
  // where it goes when this row leaves the queue is drop-placement-policy.ts.
  drops?: PlacedDrop[];
  // A live mic hold (routes/mic.ts, S20) is queued ahead of this track: the
  // music holds there while the DJ talks. Its id; set when the mic is armed
  // for the change into this track, cleared when the break ends or is undone.
  micHoldAhead?: string;
  // Set at drain time when a bed was pushed into dj_queue immediately ahead of
  // this item, meaning its link airs over the BED rather than over this track
  // (broadcast/bed-policy.ts). The bed's own start is what fires airIntro — see
  // onBedStarted — so this is how that event finds the item it belongs to.
  // All three bed fields ride persist()'s wholesale item snapshot, which is
  // what makes the maybePushBed re-drain guard hold across a controller
  // restart.
  bedded?: boolean;
  // The predecessor's exit canvas the bed fades in under. The bed's marker
  // fires at cross-FEED time, this many seconds before the bed is dominant —
  // onBedStarted holds the link for what remains of it.
  bedEntrySec?: number;
  // Seconds the bed really pushes this item back: its own length less the two
  // crosses it overlaps (the predecessor's exit canvas on the way in, its own
  // on the way out). A bed is handed straight to next.txt and is NEVER an
  // `upcoming` entry, so nothing that forecasts an air time from the queue can
  // see it — this is how the show-boundary cut (#1574) accounts for it.
  bedDelaySec?: number;
  // The speech the queued bed was sized for (ms, padded as speechDurationMs
  // counts it), so a change to the row's voice drops can tell whether the bed
  // still holds them (drop-placement-policy.ts bedRefitNeeded).
  bedVoiceMs?: number;
  // Seconds a pause-and-talk silence pushes this item back after subtracting
  // the two crossfades it overlaps. Like bedDelaySec, the silent request goes
  // straight to next.txt and is otherwise invisible to queue forecasts.
  pauseDelaySec?: number;
  queuedAt?: string;
  sent?: boolean;
  confirmedInLiquidsoap?: boolean;
  // Unique per-handoff token carried in a subhttp URL fragment. Liquidsoap's
  // protocol records ready/failed against it, so queue membership is never
  // mistaken for resolution state.
  resolveProbeId?: string;
  transitionSfx?: string;
  startedAt?: string;
  endedAt?: string;
  // Total ms this track spent frozen in completed idle pauses (#2403). Kept
  // beside `startedAt` rather than mutating it so show-change detection,
  // jingle-seam lookups, and play history keep the original air start time.
  pausedMs?: number;
  // ISO timestamp when an active idle pause froze this track (#2403). Cleared
  // on resume and persisted in queue.json so a controller restart mid-pause
  // keeps the pause origin.
  pausedAt?: string | null;
  // Ms from `startedAt` to the track first being heard, when a between-tracks
  // jingle aired ahead of it (#2519, queue/pure.ts heardDelayMs). Like the
  // pause fields it only moves the live clock (effectiveStartedAtMs): the raw
  // stamp stays for show-change detection, seam checks and history.
  heardDelayMs?: number;
  source?: string;
  // Effective cue points stamped at drain time. The pair-drain deadline math
  // uses cueOutSec - cueInSec: both are absolute file offsets, while startedAt
  // is the moment playback begins at cueInSec.
  cueInSec?: number;
  cueOutSec?: number;
  // A streamed grid exit reserves the earlier cue until the mixer reports
  // whether it applied the proposal or used this original cutoff.
  gridExitBaselineSec?: number;
  // A streamed grid cross (or loop) the drain proposed: the shorter exit
  // overlap the mixer takes once its hash proof passes. The seam forecast
  // reads it (queue/pure.ts exitOverlapSec); dropped when the mixer reports
  // it did not apply it.
  gridCrossSec?: number;
  // Stem-blend seam (feature: stem-blend transitions). `stemBlend` rides the
  // OUTGOING item: a rendered clip airs after it (written to next.txt right
  // behind its own URI). `stemSeam`/`stemCueInSec` ride the INCOMING item:
  // its entry-side effects are stripped at its own drain (the seam INTO it
  // is pre-rendered) and it cues in past the head the clip already played.
  stemBlend?: ClipSeamCues & {
    clipPath: string;
    leadPath?: string;
    entryPath?: string;
    leadOutputAt?: number;
    entryOutputAt?: number;
    splitPublicationPending?: boolean;
    clipSec?: number;
    // Absent on queue snapshots saved before there were two kinds.
    kind?: 'stem-blend' | 'stem-beats';
    regular?: RegularStemPlayback;
    beatsPlayback?: StemBeatsPlayback;
    incomingTrackId?: string;
    // Source-bound extracted windows retained briefly for the Mixing Desk.
    preview?: StemBeatsPreview;
    prepTiming?: StemPreparationTiming;
    // The clip verifier's reading of this clip (#2636 step 1, log only).
    // Absent: not measured. Read back through parseClipQa, never trusted raw.
    qa?: ClipQa;
    // Persist the provisional exit so restart recovery can undo it exactly.
    originalExit?: Pick<Track, 'washout' | 'washoutAuto' | 'washoutDelay' | 'loop' | 'loopBar' | 'crossSec'>;
  } | null;
  stemSeam?: boolean;
  // DJ Hot Mix seam (music/hot-mix-seam.ts). `mixOut` rides the OUTGOING item:
  // its cut on a bar line, the overlap and, on a split seam, its end ramp.
  // `mixIn` rides the INCOMING one: its downbeat cue-in and its start stretch.
  // Both carry the pair's id, which radio.liq matches before it stretches the
  // incoming track; planned when the outgoing item drains with its successor.
  // With the mixer's bass pots (music/bass-pot-policy.ts) the seam also stamps
  // `bassBuild` on A (its bass tamed over the build, liq_mix_bass="build") and
  // `punchSec` on B (output seconds after B starts at which its bass swaps
  // in, liq_mix_punch).
  // `safeFallback`: the safe transition measured to the planned cut, for a
  // partner that does not arrive (safe-out-policy.ts fallbackForPlannedCut),
  // annotated beside the mix stamps as liq_safe_out/liq_safe_lead; it never
  // moves the cut. Every planned mixOut carries one.
  mixOut?: (MixOutStamps & { outCueSec: number; safeFallback: SafeFallback }) | null;
  // `waitSec`: the beat-phase shift its cue-in could not take (hotMixSeam.shiftInCue).
  mixIn?: (MixInStamps & { inCueSec: number; waitSec?: number }) | null;
  // DJ Hot Mix safe transition (music/safe-out-policy.ts), for a Hot Mix seam
  // that could not be beat-matched: `safeOut` rides the OUTGOING item (its cut
  // one bar after the bar line, its bar, the lead from the incoming start to
  // its end; annotated liq_safe_out/liq_safe_lead for radio.liq's HOT MIX SAFE
  // OUT), `safeIn` the incoming one (its cue-in, its first downbeat less the
  // pre-roll), matched by id like mixIn.
  safeOut?: SafeOutStamps | null;
  safeIn?: { id: string; inCueSec: number } | null;
  // The pick's phrase-ready tier (music/phrase-ready-policy.ts), stamped by
  // enqueuePick on a Hot Mix show with that preference on: 0 phrase-ready, 1
  // structure without a fitting intro, 2 no usable structure. Telemetry.
  phraseReadyTier?: 0 | 1 | 2;
  // The exit's crossfade before a Hot Mix plan sized it (planHotMixSeam keeps
  // the first), so a re-plan (settleUnknownLanding) starts from the plain seam.
  crossSecBeforeSeam?: number | null;
  // Outgoing music already committed an early ending into this clip/track.
  lengthPolicyCommitted?: boolean;
  stemCueInSec?: number;
}

// The `steer` marker on a single queued track. No steer is stored for it, so
// nothing that tidies up after a stored steer may take it.
export const STEER_ONCE_KEY = 'once';


// One row in the rolling recent-plays sidecar (the picker's repeat window).
export interface RecentPlay {
  id: string | null;
  title: string | null;
  artist: string | null;
  // The record this play came off, for the album cooldown (#1485 FR 3).
  // OPTIONAL because the sidecar is durable: every row written before the
  // cooldown existed carries no album, and so takes no part in it — an upgrade
  // starts remembering albums from the next play, never retroactively.
  album?: string | null;
  endedAt: string;
}

// A controller-level log line surfaced to the web UI + the DJ recap.
export interface DjLogEntry {
  id: number;
  kind: string;
  message: string;
  meta: Record<string, unknown>;
  t: string;
}

// now-playing.json as Liquidsoap writes it.
export interface NowPlaying {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  subsonic_id?: string | null;
  cueOutSec?: number;
  // The grid cross the mixer verified for this track's exit (0 = none).
  gridCrossSec?: number;
  [k: string]: unknown;
}

// Random gap between DJ links on auto-played tracks. The frequency setting
// scales how chatty the DJ is:
//   silent     → Infinity (a link is never due; the countdown never reaches 0)
//   quiet      → uniform 8-20 tracks between links
//   moderate   → current behaviour (1-9 85% of the time, 10-15 the other 15%)
//   chatty     → uniform 1-5 tracks
//   aggressive → uniform 1-3 tracks
// A DJ-mode persona reads one rung chattier (effectiveFrequency), so it links

/** A voice drop waiting in the queue (broadcast/voice-drop.ts). */
export interface PlacedDrop {
  id: string;
  wavPath: string;
  durationSec: number;
  /** The operator token that placed it (S6), for the admin booth log. */
  by?: string;
  /** A placed say, segment or skill (placed-line.ts): its words and how they
   *  air. Absent on a voice drop. A press that wrote several lines (an
   *  exchange) places one entry per line, all under the press's `id`. */
  line?: PlacedLine;
}

/** The spoken half of a placed line, kept as the queue would have aired it. */
export interface PlacedLine {
  press: 'say' | 'segment' | 'skill';
  kind: string;
  text: string;
  logText?: string | null;
  persona: { id?: string; name?: string } | null;
  meta: Record<string, unknown>;
  gainDb: number;
  legacy?: boolean;
  /** A sound effect under this clip as it airs (a say's `sfx`). */
  sfx?: string | null;
  /** The part of the day the words were written in, or null when they make
   *  no clock claim (operator words, the clock off). Drifted at air: dropped. */
  daypart: string | null;
  /** The DJ session the words were written in. Rolled at air: dropped
   *  (placed-line.ts placedLineStale). Absent on a line placed before it. */
  sessionId?: string | null;
  /** The show and host epoch the words were written in, or null outside a
   *  scheduled show. A host change at air: dropped. */
  hostSpeech?: HostSpeechStamp | null;
}
