// Side-effect-free queue helpers: the pacing constants, the stale-link guard,
// and the small comparisons the watcher and drain paths share. Nothing here
// touches disk, TTS or the queue's state, which is what makes the guard
// unit-pinnable (scripts/stale-link.test.ts).
//
// Part of the queue/ split - see ../queue.ts, which owns the Queue class.

import { knownTrackLengthSeconds } from '../../music/track-duration.js';
import * as settings from '../../settings.js';
import { DRAIN_DEADLINE_SEC, playableDurationSec } from '../drain-policy.js';
import { letterScript, writtenWithoutSpaces } from '../../util/script-leak-policy.js';
import type { LinkRow, QueueItem, Track } from './types.js';
import type { MixInStamps } from '../../music/hot-mix-seam.js';
import type { HostSpeechStamp } from '../session.js';
import type { TransitionEffect } from '../../settings/vocab.js';

interface TransitionItem {
  track: Track;
  sent?: boolean;
  stemSeam?: boolean;
  stemBlend?: { kind?: string; regular?: { style?: string } } | null;
}

// The stem-blend seam labels. The three original shapes keep the one label
// they have always stored ('Stem blend'); each new shape adds its own, named
// after the shape (#2638). Labels are stored in plays.transition, so these are
// append-only and never renamed.
export const STEM_BLEND_SHAPE_LABELS: Readonly<Record<string, string>> = {
  'loop-tighten': 'Stem blend · loop tighten',
  'drum-band-split': 'Stem blend · drum band split',
  'filtered-exit': 'Stem blend · filtered exit',
  'held-vocal': 'Stem blend · held vocal',
  'harmonic-sustain': 'Stem blend · harmonic sustain',
};

// Human-readable description of the NEXT FINALISED seam the operator will
// hear. applyMixTransition and the pair/stem stamps run only when `incoming`
// drains, so flags on an unsent item are still agent proposals: vetoes may
// remove them and drain-time policy may add another. Returning null keeps the
// admin honest until `sent` makes the pair authoritative. Exit gestures ride
// the outgoing track while entry gestures ride the incoming track, so the
// answer has to inspect both sides. Washout may combine with sweep/blend; stem
// rendering owns the whole seam and therefore overrides every live effect, and
// a show-boundary cut on the outgoing track (#1574) stands every one down.
export function nextTransitionLabel(
  outgoing: TransitionItem | null | undefined,
  incoming: TransitionItem | null | undefined,
): string | null {
  if (!incoming || incoming.sent !== true) return null;
  if (incoming.stemSeam) {
    if (outgoing?.stemBlend?.kind === 'stem-beats') return 'Stem Beats';
    const shape = outgoing?.stemBlend?.regular?.style;
    return (shape && STEM_BLEND_SHAPE_LABELS[shape]) || 'Stem blend';
  }
  // radio.liq reads liq_show_fade off the OUTGOING track and disarms all six
  // gestures, on both sides of the seam: what airs is the plain crossfade.
  if (outgoing?.track.showFade) return 'Normal';

  const labels: string[] = [];
  const washing = outgoing?.track.washout === true;
  const looping = outgoing?.track.loop === true && !washing;

  if (washing) labels.push('Washout');
  else if (looping) labels.push('Loop');

  // Mirrors radio.liq's precedence: loop suppresses every entry effect;
  // washout suppresses dissolve/chop but can coexist with sweep/blend.
  if (!looping && incoming.track.sweep) labels.push('Sweep');
  if (!looping && incoming.track.blend) labels.push('Blend');
  if (!washing && !looping && incoming.track.dissolve) labels.push('Dissolve');
  if (!washing && !looping && incoming.track.chop) labels.push('Chop');

  return labels.length > 0 ? labels.join(' + ') : 'Normal';
}

// The gestures the INCOMING track carries for the seam into it (radio.liq arms
// them off `b`); washout and loop ride the outgoing track's own exit instead.
export const ENTRY_EFFECTS = ['sweep', 'blend', 'dissolve', 'chop'] as const;

// Something the mixer placed BETWEEN two songs, read off its marker at play time.
// None of these is a song — none reaches now-playing.json — so `outgoing` at a
// track start is the song before it, and the seam actually aired was from this.
export type Interposed = 'jingle' | 'bed' | 'break';
const INTERPOSED_LABEL: Record<Interposed, string> = {
  jingle: 'After jingle',
  bed: 'After bed',
  break: 'After break',
};

// The durable seam record for a track that just started: the label of the seam
// INTO it, as armed, and any entry gesture that was armed yet could not air.
// One precedence rule with the dashboard (nextTransitionLabel), so the two never
// disagree about the same seam. Labels what the controller ARMED: a mixer older
// than this controller can still differ, which a mixer-side marker would settle.
//   * a jingle in between: radio.liq stands every entry gesture down on the
//     jingle's seam, so the ones still armed here are stranded;
//   * a bed or a pause-and-talk break in between: their own drain paths already
//     stripped the entry gestures, so there is nothing left to strand;
//   * the outgoing song's exit gesture went into whatever was interposed, never
//     into this track, so it is not this seam's.
// Null when the song before is unknown (the first track after a boot).
export function seamRecordAtPlay(
  outgoing: TransitionItem | null | undefined,
  incoming: TransitionItem,
  interposed: Interposed | null,
): { label: string | null; stranded: Array<(typeof ENTRY_EFFECTS)[number]> } {
  if (interposed) {
    const stranded = interposed === 'jingle' ? ENTRY_EFFECTS.filter(k => incoming.track[k] === true) : [];
    return { label: INTERPOSED_LABEL[interposed], stranded };
  }
  if (!outgoing) return { label: null, stranded: [] };
  return { label: nextTransitionLabel(outgoing, { ...incoming, sent: true }), stranded: [] };
}

// How many transition asks the anti-streak ledger keeps, and so how many the
// pick prompts are shown.
export const TRANSITION_LEDGER_SIZE = 4;

// The transition the model ASKED FOR on a pick, as the anti-streak ledger
// counts it: entry gestures first, then the exits, else 'normal'. A length-cap
// auto-washout is the controller's, not the model's, so it is no ask at all —
// null keeps it invisible to the ledger in both directions. One rule for the
// drain's ledger and the prompts' preview of picks it has not reached yet.
export function transitionAskOf(track: Track): TransitionEffect | 'normal' | null {
  if (track.sweep) return 'sweep';
  if (track.blend) return 'blend';
  if (track.dissolve) return 'dissolve';
  if (track.chop) return 'chop';
  if (track.loop) return 'loop';
  if (track.washout && !track.washoutAuto) return 'washout';
  return track.washoutAuto ? null : 'normal';
}

export function pickLinkInterval() {
  const f = settings.effectiveFrequency();
  if (f === 'silent')     return Infinity;
  if (f === 'quiet')      return 8 + Math.floor(Math.random() * 13);
  if (f === 'chatty')     return 1 + Math.floor(Math.random() * 5);
  if (f === 'aggressive') return 1 + Math.floor(Math.random() * 3);
  if (Math.random() < 0.15) return 10 + Math.floor(Math.random() * 6);
  return 1 + Math.floor(Math.random() * 9);
}

// How many consecutive reconcile checks may report an EMPTY dj_queue (while the
// controller still holds sent items) before we treat those items as genuinely
// gone and clear them. A single empty read is ambiguous — a just-sent pick may
// be mid-poll, or Liquidsoap may have restarted and lost the queue — so we never
// drop on one read. Unlike the old `_autoMisses` heuristic (which advanced on
// benign metadata mismatches while the tracks were still in dj_queue, wrongly
// wiping live queues — #632), this only advances when Liquidsoap AUTHORITATIVELY
// reports no pending requests, so an interleaved jingle or artist-string variance
// can't trip it.
export const EMPTY_DJ_QUEUE_CLEAR_THRESHOLD = 3;

// Upper bound on how far a recordPlay end-stamp can sit after the play's start
// for the events-backfill dedup (playAlreadyRecorded). recordPlay stamps
// endedAt at the track's END; an event's `t` is its START, so the two differ by
// the track length. 15 min comfortably covers normal tracks (a track longer
// than this is rare and only costs one harmless duplicate sidecar row), while
// staying short enough that a genuine replay — always spaced more than a track
// length apart — keeps its own entry rather than being merged away.
export const BACKFILL_DEDUP_MAX_GAP_MS = 15 * 60_000;

// How far PAST the next pick's expected start the show-boundary look-ahead
// probes (see onTrackStarted). The pick's start time alone under-corrects: a
// track starting 30s before a boundary plays almost entirely inside the new
// show but would still resolve the old one. Two minutes ≈ the midpoint of a
// typical track, so whichever show owns most of the pick's airtime wins. The
// symmetric cost — an on-format-for-the-NEXT-show track starting a minute or
// two early — is how real radio tees up a changeover anyway.
export const PICK_SHOW_LOOKAHEAD_SEC = 120;

// Resolve picker policy a little beyond the expected start so a genuine
// changeover track can belong to the show it mostly airs in. That attribution
// window is not permission for a long remaining track (or a sequence of short
// ones) to walk arbitrarily far through the next programme: once a known show
// boundary is crossed, the forecast stops one attribution window beyond it.
//
// `boundaryMs` is optional because the schedule can have no change inside the
// scan horizon. Invalid inputs fail open to the historical forecast rather
// than inventing a boundary or suppressing a pick.
export function pickShowDate(
  nowMs: number,
  leadSec: number | null,
  boundaryMs: number | null,
): Date | null {
  if (!Number.isFinite(nowMs) || typeof leadSec !== 'number' || !Number.isFinite(leadSec)) return null;
  const predicted = nowMs + (Math.max(0, leadSec) + PICK_SHOW_LOOKAHEAD_SEC) * 1000;
  if (typeof boundaryMs !== 'number' || !Number.isFinite(boundaryMs)) return new Date(predicted);
  const latest = boundaryMs + PICK_SHOW_LOOKAHEAD_SEC * 1000;
  return new Date(Math.min(predicted, latest));
}

// A final-track handoff belongs only to a track whose expected END reaches the
// real boundary. `showAt` deliberately includes the attribution window above,
// so using it here would arm a handoff for a track that actually finishes
// before the change.
export function handoffAnchorReachesBoundary(
  nowMs: number,
  leadSec: number | null,
  boundaryMs: number | null,
): boolean {
  return Number.isFinite(nowMs)
    && typeof leadSec === 'number'
    && Number.isFinite(leadSec)
    && typeof boundaryMs === 'number'
    && Number.isFinite(boundaryMs)
    && nowMs + Math.max(0, leadSec) * 1000 >= boundaryMs;
}

// The moment the pick — and its attached link — actually starts AIRING:
// `showAt` minus the attribution padding above. `showAt` deliberately probes
// past the start so show identity resolves right (#1205), but a link's spoken
// clock must not inherit that padding: ctx resolved at `showAt` put "Local
// time" exactly two minutes ahead of air on every pick-attached link (#1282,
// a regression from #864's own fix). Exact inverse of runPickCycle's
// `showAt = now + leadSec + PICK_SHOW_LOOKAHEAD_SEC`, kept here beside the
// constant so the two can't drift apart.
export function linkAirDate(showAt: Date): Date {
  return new Date(showAt.getTime() - PICK_SHOW_LOOKAHEAD_SEC * 1000);
}

// How much runway `linkAirDate(showAt)` needs before it is trustworthy enough
// to speak on air (#1314).
//
// That date is a FORECAST, made once at pick-decision time from the on-air
// track's remaining play, and nothing re-checks it afterwards. It only holds if
// the pick reaches Liquidsoap BEFORE that track ends. When the round outruns
// the runway, dj_queue is empty at the seam, auto.m3u fills the slot, and the
// pick airs at the END of that filler track — while its link still names the
// moment the filler STARTED, i.e. a whole track behind. #1282 removed a fixed
// +120s overshoot that had been masking this undershoot on average.
//
// Sized off the pick round itself, measured over 788 rounds: 27.7% ran longer
// than 45s, 18.3% longer than 60s, only 0.3% longer than 120s. The exposed
// population is maybeDeadlinePick's empty-queue backstop, which fires with
// DRAIN_DEADLINE_SEC..HARD_DEADLINE_SEC of runway on ANY station whatever its
// track lengths — so the floor is that same deadline: speak the clock only when
// the pick is made AHEAD of the endgame window, never inside it. Below the floor
// the link states no time, the pre-#864 behaviour for an unknowable air moment.
//
// The flip side is accepted, not accidental: a library whose tracks run under
// ~2 minutes never has this much runway even at track start, so its links never
// speak the clock — every one of its seams sits inside the risk window the floor
// exists to silence, and hourly checks still tell the time.
export const LINK_CLOCK_MIN_RUNWAY_SEC = DRAIN_DEADLINE_SEC;

// The instant a pick-attached link may claim to air at, or null when the
// forecast can't be trusted (no look-ahead at all, or too little runway left).
// Callers pass the LIVE clock, not the moment `showAt` was built: on the pool
// path the link is written after the pick call has already burned part of the
// runway, and that spend is exactly what makes a forecast go bad.
export function linkClockAt(showAt: Date | null | undefined, nowMs: number): Date | null {
  if (!showAt) return null;
  const airAt = linkAirDate(showAt);
  if ((airAt.getTime() - nowMs) / 1000 < LINK_CLOCK_MIN_RUNWAY_SEC) return null;
  return airAt;
}

// How far the real air moment may sit from the time a link was told to speak
// before the line is dropped instead of aired.
//
// The forecast is inherently loose by ~40s: the seam fires at the START of the
// crossfade (4-12s early), a jingle or bed can push it out (5-15s late), and
// every listener hears it a further `stream.bufferSeconds` (22s by default)
// behind the live edge at which it was stamped. 90s clears all of that with
// room to spare while staying far below a missed slot, which costs a whole
// filler track (3-5 min). With LINK_CLOCK_MIN_RUNWAY_SEC in front of it this
// is a backstop for the 0.3% tail, not a routine drop.
export const LINK_CLOCK_DRIFT_TOLERANCE_SEC = 90;

// Should airIntro drop this link because the clock it was written against no
// longer matches reality? Only items that were actually GIVEN a clock carry a
// `linkClockAt` stamp, so a link written under a clock ban is never dropped
// here. Same trade as shouldDropStaleLink: silence on one hand-off beats airing
// a wrong fact, and rendered audio can't be re-cut. Absolute, because a
// predecessor cueing out early moves the seam the other way.
//
// Deliberately NOT narrowed to lines that demonstrably state a time, the way
// shouldDropStaleLink narrows to lines naming their predecessor. That guard can
// afford `mentionsTrack` because it matches exact title/artist strings; a clock
// has no such handle — "18:38", "twenty to seven", or under a spell-out house
// rule "eighteen thirty-eight" — and a detector that misses one airs the wrong
// time, which is the whole failure. So the stamp records the clock being
// OFFERED, not used: a link that was given one and didn't use it can be dropped
// for nothing. Behind LINK_CLOCK_MIN_RUNWAY_SEC that costs a link in the 0.3%
// tail, cheaper than a regex that has to be right about every phrasing.
export function linkClockDrifted(clockAtMs: number | null | undefined, nowMs: number): boolean {
  if (typeof clockAtMs !== 'number' || !Number.isFinite(clockAtMs)) return false;
  return Math.abs(nowMs - clockAtMs) > LINK_CLOCK_DRIFT_TOLERANCE_SEC * 1000;
}

// The same drop, judged at the bed commit, where it is a forecast (#2525). A
// bed is committed at drain time, a track or more before its seam, and the
// link it carries is judged by linkClockDrifted only once the bed is on air:
// a link already drifted at the commit is dropped under its bed, which then
// airs with nobody talking. So the commit asks first, against the moment the
// link WOULD air over its bed: the item's running-order fade-start
// (`airsInSec`, which is when the bed's marker fires, since the bed takes the
// item's seam) plus the entry cross the link is held for (onBedStarted).
//
// Returns the signed drift in seconds (forecast air moment less the stamp,
// positive when the seam lands later) when it is past tolerance, else null,
// so the caller's verdict and its log line read one number. An unknown
// forecast (`airsInSec` null) or no stamp is not drift: the bed goes ahead and
// the air-time check stays the guard, as before. A seam that moves AFTER the
// commit (a fade or skip during the predecessor) is beyond this check; the
// bed then airs naked.
//
// A drifted answer is final for the link, not only for the bed: the caller
// drops the line there. Declining the bed alone would leave the line to
// linkClockDrifted at the item's own start, which is entryCrossSec earlier
// than the moment judged here, so a seam landing 90 - entryCross to 90 s late
// would pass that second look and air the line unbedded over the song's
// opening vocal, the trample the bed was wanted to prevent.
export function bedLinkClockDriftSec(
  clockAtMs: number | null | undefined,
  { nowMs, airsInSec, entryCrossSec }: { nowMs: number; airsInSec: number | null | undefined; entryCrossSec: number },
): number | null {
  if (typeof clockAtMs !== 'number' || !Number.isFinite(clockAtMs)) return null;
  if (typeof airsInSec !== 'number' || !Number.isFinite(airsInSec)) return null;
  const entry = Number.isFinite(entryCrossSec) && entryCrossSec > 0 ? entryCrossSec : 0;
  const airMs = nowMs + (Math.max(0, airsInSec) + entry) * 1000;
  if (!linkClockDrifted(clockAtMs, airMs)) return null;
  return Math.round((airMs - clockAtMs) / 1000);
}

// The other half of the rule above: what an enqueued item's `linkClockAt` may
// be set to. `linkClockDrifted` can only honour "a link written under a clock
// ban is never dropped" if the stamp is withheld at the point the item is
// queued, and BOTH pick paths have to agree about that — they reach the same
// `enqueuePick` from different code with different reasons to withhold.
//
// `clockOffered` is the question, and it is not the same as "we computed an
// air time". `airAt` says the air moment is FORECASTABLE; whether the model
// was actually handed a clock is a second decision on top of it: either path
// can be overruled by the station clock switch (broadcast/clock-policy.ts). Stamping
// on `airAt` alone is how a link written under a flat ban still got dropped for
// drifting away from a time it was never allowed to say.
//
// Kept as a named helper rather than a ternary at each call site because the
// two sites are 170 lines apart and the first one to be updated is the one that
// looks correct in isolation — which is exactly how they diverged.
export function linkClockStampFor(
  airAt: Date | null | undefined,
  clockOffered: boolean,
): Date | null {
  return airAt && clockOffered ? airAt : null;
}

// Seconds from NOW until the pick being made will start airing — the lead the
// show look-ahead adds to the wall clock (see runPickCycle).
//
// Measured from the on-air track's REMAINING time, never its full duration. The
// pick cycle doesn't only run at a track start — the pair-drain deadline
// backstop fires it ~2 min from the end, and boot recovery fires it part-way
// through a track. Full duration there overstates the lead by everything already
// elapsed, walking `showAt` across the next schedule boundary while the real
// next track still starts inside the current show: that aired a handoff
// five-plus minutes early, over the middle of a song, with the session flipped
// to a show `/now-playing` still reported as the old one (#1205).
//
//  - `heldSec` null → the pick follows the ON-AIR track: lead = its remaining.
//  - `heldSec` set  → the deadline path, where the pick follows a HELD track
//                     queued behind the on-air one: lead = remaining + held.
//
// Unknown clock (no start stamp, no duration) or a held track of unknown
// length → null, i.e. no look-ahead at all, the pre-look-ahead behaviour.
// Clamped at 0 so a track past its cue-out can't pull `showAt` backwards.
export function pickLeadSec(remainingSec: number | null, heldSec: number | null = null): number | null {
  if (typeof remainingSec !== 'number' || !Number.isFinite(remainingSec)) return null;
  const rem = Math.max(0, remainingSec);
  if (heldSec == null) return rem;
  if (!Number.isFinite(heldSec) || heldSec <= 0) return null;
  return rem + heldSec;
}

// The seconds a HELD (not yet drained) pick anchor will actually air, for
// pickLeadSec's `heldSec`. The drain only stamps the #447 length cap and the
// silence-trim tail when the item goes out, which is AFTER the pick that follows
// it is chosen — so its raw tagged duration overstates the lead by everything
// the cap will cut. A 2h35 continuous mix held behind the on-air track under a
// 600s cap walked `showAt` from 18:00 to 20:39, resolved the 20:00 show, and
// aired its handoff two hours early while /now-playing still showed the
// outgoing show. Composes the same cues the drain will: the cap (null for
// listener requests, which are exempt), the trim tail and any cue already
// stamped, earliest wins; then the head trim. Unknown length → null.
export function heldAnchorPlayableSec(input: {
  durationSec: number | null | undefined;
  maxTrackSec: number | null | undefined;
  cueOutSecs?: (number | null | undefined)[];
  cueInSec?: number | null;
}): number | null {
  const early = [input.maxTrackSec, ...(input.cueOutSecs ?? [])]
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  return playableDurationSec(
    input.durationSec,
    early.length ? Math.min(...early) : null,
    input.cueInSec ?? null,
  );
}

// Has this events-log play already been recorded by recordPlay? The old dedup
// keyed on `${endedAt}|${title}` — an EXACT timestamp match — but recordPlay's
// end-stamp never equals the event's start `t`, so it never fired and every
// play got a duplicate id-less copy, filling the 300-entry sidecar in ~5h
// instead of ~12h (halving the real anti-repeat window). Match on title|artist
// with an existing endedAt landing in [t, t + maxGapMs] instead: exactly the
// window a recordPlay end-stamp falls in for the SAME play. Pure + exported so
// the dedup logic is unit-pinned (scripts/recent-plays.test.ts) without disk.
export function playAlreadyRecorded(
  existing: { title: string | null; artist: string | null; endedAt: string }[],
  ev: { title?: string | null; artist?: string | null; t: string },
  maxGapMs: number,
): boolean {
  const keyOf = (title: string | null | undefined, artist: string | null | undefined) =>
    `${(title || '').toLowerCase().trim()}|${(artist || '').toLowerCase().trim()}`;
  const k = keyOf(ev.title, ev.artist);
  const t = new Date(ev.t).getTime();
  if (!Number.isFinite(t)) return false;
  for (const p of existing) {
    if (keyOf(p.title, p.artist) !== k) continue;
    const at = new Date(p.endedAt).getTime();
    if (Number.isFinite(at) && at >= t && at - t <= maxGapMs) return true;
  }
  return false;
}

// Duration ladder shared by the length-cap checks (applyMixTransition's
// auto-washout and the drain loop's stem-blend outCapped gate): the track
// object first (Subsonic picks carry it), the library row when it doesn't
// (agent picks resolve from the picker tools' slim projections, which omit
// length when the source tool didn't surface one). 0 = unknown. The two
// checks MUST agree — a 0 read as "uncapped" in one of them arms a stem
// blend on an ending the cap never lets air (and strips the auto-washout
// protecting the forced cut).
export function knownDurationSec(track: Track): number {
  return knownTrackLengthSeconds(track) ?? 0;
}


export function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

// Do two track refs point at the same song? Used by the stale back-announce
// guard, and by the held track-tied segment's (segment-position-policy.ts).
// Prefer the Subsonic id when both carry one (the reliable key); fall back to a
// normalised title match for auto-playlist tracks that reach the watcher
// without an id.
export function sameTrack(
  a: { id?: string | null; title?: string | null } | null,
  b: { id?: string | null; title?: string | null } | null,
): boolean {
  if (!a || !b) return false;
  if (a.id && b.id) return a.id === b.id;
  const norm = (s: string | null | undefined) => (s || '').toLowerCase().trim();
  return !!norm(a.title) && norm(a.title) === norm(b.title);
}

// Does this spoken line actually name `track` (by title or artist)? A coarse
// case-insensitive substring test — enough to tell a forward-looking link
// ("here's something new") from one that back-announces a specific track ("that
// was Blue Monday by New Order"). The ≥4-char floor keeps a tiny/common title
// ("OK", "Go", "Up") from matching incidental words in unrelated patter.
//
// `whole` asks for whole words instead, for the rows a request intro's prompt
// saw behind it (`linkSeen`, #2610): the line is judged against several of
// them at once, so a name inside a longer word would trip it far more often
// ("Home" in "homeward", "Rain" in "train"). The substring test stays for
// linkPrev, links and request intros alike, because it also catches a name
// said with an inflected ending ("Po Radioheadu", "После Сплина"), which a
// word test cannot tell from a longer word. A linkSeen row named that way airs.
// Neither test can tell a title that is itself a common word from that word
// ("welcome home" names "Home").
function mentionsTrack(
  text: string | null | undefined,
  track: { title?: string | null; artist?: string | null } | null,
  { whole = false }: { whole?: boolean } = {},
): boolean {
  const hay = (text || '').toLowerCase();
  if (!hay || !track) return false;
  const t = (track.title || '').toLowerCase().trim();
  const a = (track.artist || '').toLowerCase().trim();
  const names = (name: string) => (whole ? namesWhole(hay, name) : hay.includes(name));
  return (t.length >= 4 && names(t)) || (a.length >= 4 && names(a));
}

// Does `name` occur in `line` with a word edge on both sides? Both are lower
// case already. Every occurrence is tried, so "homeward home" still names
// "Home".
function namesWhole(line: string, name: string): boolean {
  const first = String.fromCodePoint(name.codePointAt(0)!);
  const last = codePointBefore(name, name.length);
  for (let at = line.indexOf(name); at !== -1; at = line.indexOf(name, at + 1)) {
    const end = at + name.length;
    if (at > 0 && joinsWord(codePointBefore(line, at), first)) continue;
    if (end < line.length && joinsWord(last, String.fromCodePoint(line.codePointAt(end)!))) continue;
    return true;
  }
  return false;
}

function codePointBefore(s: string, at: number): string {
  const low = s.charCodeAt(at - 1);
  return at >= 2 && low >= 0xdc00 && low <= 0xdfff ? s.slice(at - 2, at) : s.slice(at - 1, at);
}

// Do two adjacent characters sit inside one word? Only when both are letters,
// digits or marks, and neither belongs to a script written without spaces
// between words (Chinese, Japanese, Korean, Thai, …), where a name runs
// straight into the next word, a particle included («Goon Squadに», «Goon
// Squad를»). A change of script is an edge too: a Hebrew or Arabic particle
// glued in front of a Latin name («לRadiohead») and a Cyrillic case ending
// after one («Radioheadа») are grammar the station already keeps
// (util/script-leak-policy.ts), and the name is still said. A digit, a mark
// or a letter of an unknown script joins any other word character, as \b
// would, except a letter of a script written without spaces.
const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;

function joinsWord(a: string, b: string): boolean {
  if (!WORD_CHAR.test(a) || !WORD_CHAR.test(b)) return false;
  const sa = letterScript(a);
  const sb = letterScript(b);
  if (writtenWithoutSpaces(sa) || writtenWithoutSpaces(sb)) return false;
  return sa === sb || sa === null || sb === null;
}

// What the stale-link guard is handed about a line. Its rows, and the track
// that really played first, may be full Tracks; only a LinkRow's fields are
// read.
type StaleLinkItem = {
  linkPrev?: Partial<LinkRow> | null;
  linkSeen?: readonly (Partial<LinkRow> | null | undefined)[] | null;
  introScript?: string | null;
  track?: { title?: string | null; artist?: string | null } | null;
};

// Is this upcoming row one a listener request intro's prompt shows the model,
// so the line is judged against it (`linkSeen`, #2610)? The AI's own picks,
// whose notes the request agent's session window carries, and listener
// requests, whose words it carries. An operator's row is never described
// there: a track or a block queued by hand (a block alone can queue 30 rows),
// or a steer's opening track. Judging the line against titles it was never
// shown drops good intros on common words: "Hello Jas…" with Adele's "Hello"
// in a block, "tonight" with Kings of Leon's "Tonight", "request train" with
// Train. The track on air is always shown (the agent's tail names it), so
// queue.requestIntroAhead() takes it without asking this.
export function requestIntroSeesRow(
  item: Pick<QueueItem, 'aiPicked' | 'requestedBy' | 'operator' | 'block' | 'steer'> | null | undefined,
): boolean {
  if (!item || item.operator === true || item.block || item.steer) return false;
  return item.aiPicked === true || !!item.requestedBy;
}

// Should airIntro DROP this item's intro/link as a stale back-announce? Links
// are written forward-looking (introduce the pick, never name the just-played
// track), so the common case never trips this. It's a precise safety-net for
// the model disobeying that instruction: fire ONLY when the rendered line names
// a specific predecessor (`linkPrev`) AND that track is NOT what actually played
// just before it — the off-by-one a listener request causes when it slips ahead
// of the pick after the link was rendered. A forward-looking link (doesn't name
// the previous track) always airs, even if a request jumped ahead, so there's no
// silent hand-off. Items with no linkPrev always air too.
//
// A listener request's intro is covered the same way (#2595): push() stamps
// its linkPrev with the row it queued behind, because the model can name that
// row although it is told not to, and a queue move or remove can then take it
// away before the request airs. It is judged against the other rows its
// prompt showed it behind it as well (`linkSeen`, #2610): the track on air,
// and each queued AI pick and listener request (requestIntroSeesRow), so
// "that was X, and now…" written with Y and Z still to play first is caught.
// Each row is judged the same way, on whole words (mentionsTrack); the one
// that really plays first never trips it. An item without linkSeen (a link,
// or a request saved before #2610) is judged on linkPrev alone, as before.
//
// Naming a row's artist says nothing stale when that artist is this item's
// own ("here's more Elvis Costello"; a request for the same artist as the
// track ahead of it is common) or the true predecessor's ("Nick Lowe there,
// …" after Nick Lowe, with another of his tracks also seen): then only the
// row's TITLE names it. And a row that is another version of this item's own
// song (the same title: a cover queued ahead of the request) is never named,
// by title or artist: "Leonard Cohen's Hallelujah" over Jeff Buckley's is the
// song's credit, not a back-announce (util/request-claim.ts reads a cover the
// same way). The title is all it compares, so an unrelated song of the same
// name is skipped too, its artist included (Wilson Phillips' "Hold On" ahead
// of a request for Alabama Shakes'), which is the trade for not reading a
// cover's credit as stale.
//
// Returns the row the line names, for the booth log, else null. Pure +
// exported so the guard is unit-pinned (scripts/stale-link.test.ts) without
// touching disk or TTS.
export function staleLinkNamed(
  item: StaleLinkItem | null,
  predecessor: Partial<LinkRow> | null,
): Partial<LinkRow> | null {
  if (!item?.linkPrev) return null;
  const seen = Array.isArray(item.linkSeen) ? item.linkSeen : [];
  const rows = [
    { row: item.linkPrev, whole: false },
    ...seen.map(row => ({ row, whole: true })),
  ];
  for (const { row, whole } of rows) {
    if (!row) continue;
    if (sameTrack(row, predecessor)) continue;   // the track that really plays first
    if (sameTitle(row.title, item.track?.title)) continue;
    const titleOnly = sharesArtist(row.artist, item.track?.artist)
      || sharesArtist(row.artist, predecessor?.artist);
    if (mentionsTrack(item.introScript, titleOnly ? { title: row.title } : row, { whole })) return row;
  }
  return null;
}

export function shouldDropStaleLink(item: StaleLinkItem | null, predecessor: Partial<LinkRow> | null): boolean {
  return staleLinkNamed(item, predecessor) !== null;
}

function sameTitle(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = (a || '').toLowerCase().trim();
  return !!x && x === (b || '').toLowerCase().trim();
}

// Do two artist credits name the same act? One containing the other counts
// ("Elvis Costello" and "Elvis Costello & The Attractions"), on the same
// four-character floor mentionsTrack applies, so a short credit can't match
// incidentally.
function sharesArtist(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = (a || '').toLowerCase().trim();
  const y = (b || '').toLowerCase().trim();
  if (x.length < 4 || y.length < 4) return false;
  return x.includes(y) || y.includes(x);
}

// Ordinary speech explicitly owned by the live show's host becomes obsolete
// when that host epoch changes. Legacy AI links have no revision stamp, so only
// a known author mismatch within the same live show is safe to drop. Missing
// legacy identity fails open and independent/manual speech never opts in.
export function shouldDropObsoleteHostSpeech(
  item: Pick<QueueItem, 'introHostSpeech' | 'aiPicked' | 'introKind' | 'requestedBy' | 'introPersona' | 'introSessionKey'> | null,
  live: HostSpeechStamp | null,
): boolean {
  if (!item || !live) return false;
  if (item.introHostSpeech) {
    const stamp = item.introHostSpeech;
    if (stamp.showKey !== live.showKey) return false;
    return stamp.personaId !== live.personaId || stamp.revision !== live.revision;
  }
  const legacyOrdinaryLink = item.aiPicked === true
    && item.introKind === 'link'
    && !item.requestedBy;
  if (!legacyOrdinaryLink || !item.introPersona?.id) return false;
  if (item.introSessionKey && item.introSessionKey !== live.showKey) return false;
  return item.introPersona.id !== live.personaId;
}

// A link is editorially written for one show session. Its audio may remain
// queued until after the schedule rolls into another show, but it must not air
// there: it could introduce the outgoing DJ, or carry the previous show's
// context. Session keys, rather than persona IDs, matter here because adjacent
// shows can deliberately share a host.
export function shouldDropCrossSessionLink(
  item: { introKind?: string | null; introSessionKey?: string | null } | null,
  liveSessionKey: string | null | undefined,
): boolean {
  return item?.introKind === 'link'
    && !!item.introSessionKey
    && !!liveSessionKey
    && item.introSessionKey !== liveSessionKey;
}

// Does the track now starting already bring its OWN spoken line to this
// boundary — an auto-DJ link, or a listener request's intro? If so a
// boundary-deferred wall-clock segment (the station ident) must NOT also air
// here: the two are different kinds, so no per-kind cooldown sees the pair, and
// the airVoice serialiser only stops them OVERLAPPING — back to back with no
// music between is precisely what it produces (issue #1258).
//
// `introAired` is deliberately NOT consulted. An item still sitting in
// `upcoming` whose intro has already fired is the BED case: onBedStarted airs
// the link over the instrumental bed seconds before the song itself starts, so
// the ident would land right behind a link the listener just heard — the same
// collision with the order reversed.
//
// The one exception is a link airIntro is about to drop as a stale
// back-announce: that boundary ends up silent after all, so the ident is the
// only thing that would speak and it should. Pure + exported so the rule is
// unit-pinned (scripts/ident-link-collision.test.ts).
//
// The rule mirrors airIntro's own airing decision, and `opts` carries the
// runtime drop paths the item's fields alone can't predict — all of which leave
// the boundary silent, so the ident may take it after all:
//   - `voiceAllowed` — airIntro's station-voice backstop (settings.tts.enabled
//     off) drops the line outright. The pending segment itself may still air:
//     manual /dj/segment triggers are exempt from the voice switch.
//   - `wavExists` — a rendered WAV the voice reaper has already deleted, with
//     no script left on the item to re-render from, is a silent return in
//     airIntro. A surviving script always speaks (airIntro re-renders).
//   - `nowMs` — the live clock, against which a link whose spoken time has
//     drifted past tolerance is dropped (linkClockDrifted, #1314).
// Injected rather than read here so the rule stays pure; omitting them assumes
// voice on, the WAV present, and the clock still good.
export function boundaryCarriesTrackVoice(
  item: {
    introScript?: string | null;
    introWav?: string | null;
    // Part of the contract even though this rule never reads them: introAired
    // is deliberately ignored (the BED case above), and introKind doesn't
    // matter — links and request intros are both track-tied and unmovable.
    introKind?: string | null;
    introAired?: boolean;
    linkPrev?: Partial<LinkRow> | null;
    linkSeen?: readonly (Partial<LinkRow> | null | undefined)[] | null;
    track?: { title?: string | null; artist?: string | null } | null;
    linkClockAt?: number | null;
  } | null | undefined,
  predecessor: Partial<LinkRow> | null,
  opts: { voiceAllowed?: boolean; wavExists?: (path: string) => boolean; nowMs?: number } = {},
): boolean {
  if (!item) return false;
  if (opts.voiceAllowed === false) return false;
  const canSpeak = !!item.introScript
    || (!!item.introWav && (opts.wavExists ? opts.wavExists(item.introWav) : true));
  if (!canSpeak) return false;
  if (opts.nowMs != null && linkClockDrifted(item.linkClockAt, opts.nowMs)) return false;
  return !shouldDropStaleLink(item, predecessor);
}

// Which mixer channel a spoken clip takes: 'intro' → intro.txt → intro_queue →
// LIGHT duck (p=0.30, the music stays audible under the voice), 'say' →
// say.txt → voice_queue → HEAVY duck (p=0.22, the voice dominates).
//
// The rule is **what the clip plays OVER, not what kind it is**. A link talks
// up the song that just started, so the song stays up. Everything else — idents,
// the hourly clock, weather, a request intro — is meant to dominate.
//
// `overBed` is the #1465 case and it OVERRIDES the kind: a clip airing on an
// instrumental bed has no song to talk over, and the heavy duck would push the
// bed (put there for exactly this purpose) down to a hiss. It is the CALLER's
// observation that a bed is on air — `queue.onBedStarted` saw the marker —
// never `item.bedded`, which only means a bed URI reached next.txt. A pushed
// item is handed over, never playable: an unresolvable URI is dropped in
// silence and a marker missed by more than BED_MARKER_FRESH_MS never fires the
// event, and in both cases the SONG starts and the line airs over its opening,
// which is a song to talk over and takes the heavy duck like any other request
// intro. Reading the flag would hand that failure — the one this feature exists
// to prevent — a lighter duck than it had pre-#1465.
//
// Pure + exported so the rule is unit-pinned (scripts/voice-channel.test.ts)
// and stated once: `announce` and `airIntro` both reach it, and each had its own
// inline copy. `airPendingVoice` deliberately does NOT — a boundary-deferred
// ident is a say-kind clip forced onto the intro channel (#1382), which is an
// exception to this rule rather than an instance of it.
export function voiceChannelFor(
  kind: string | null | undefined,
  { overBed = false }: { overBed?: boolean } = {},
): 'intro' | 'say' {
  return (overBed || kind === 'link') ? 'intro' : 'say';
}

// Per-target-file write chain. Liquidsoap polls each handoff file (say.txt,
// intro.txt, sfx.txt, next.txt, jingle-now.txt) on a 0.5-1.0s interval and
// DELETES the file
// after reading it (see liquidsoap/radio.liq poll_voice/poll_intro/poll_sfx/
// poll_queue). Without serialisation, two writes inside one poll window
// silently lose the first one — exactly the failure in issue #140 where a
// station ID rendered + logged but never aired.
//
// writeHandoff() serialises writes per file and waits for the previous WAV/URI
// to be consumed (file deleted by liquidsoap) before releasing the lock. If
// liquidsoap is dead/stuck and never deletes, we time out after maxWaitMs and
// release anyway — better to overwrite a stuck file than block all future
// announces forever.

export function formatAgo(ms: number) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${Math.max(1, s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// The attribution a multi-voice exchange line carries off the mic.
//
// A rotated line is spoken by whoever holds the mic for it — a guest co-host,
// not the session's host — and TWO surfaces downstream depend on being told so.
// `logText` prefixes the booth log with the speaker; `meta.personaId` is what
// session.windowMessages() and broadcast/prompt-memory.ts both key off to name
// the real speaker instead of handing a guest's words to the host as their own.
// Lived inline in announceExchange, where the shape it owes those two readers
// could drift without anything noticing.
export function exchangeSegment(
  line: { persona?: { id?: string; name?: string } | null; text: string },
  kind: string,
): {
  kind: string; channel: 'say'; text: string;
  persona: { id?: string; name?: string } | null;
  logText: string;
  meta: { personaId?: string; personaName?: string };
  legacy: false;
} {
  const name = line.persona?.name;
  return {
    kind,
    channel: 'say',
    text: line.text,
    persona: line.persona ?? null,
    logText: `${name ? `${name}: ` : ''}${line.text}`,
    meta: { personaId: line.persona?.id, personaName: name },
    // The aggregate dj.say the exchange publishes covers the legacy channel for
    // the whole conversation; voice.start/voice.end still fire per line.
    legacy: false,
  };
}

// Below this, "coming up" is already an honest acknowledgement and the clause
// is noise. Five minutes is roughly one track: a request landing behind the
// on-air song and nothing else does not need a number.
export const REQUEST_WAIT_NOTICE_SEC = 5 * 60;

// How long a wait reads as, for a listener.
//
// Minutes to the nearest minute up to an hour and a half, then hours and
// minutes — because "about 95 minutes" is arithmetic rather than an answer,
// while "about 40 minutes" is exactly what somebody wants to know. Rounded, and
// hedged with "about", because it IS a forecast (queue.airForecastSec), but
// never rounded into vagueness: the whole point is that a listener sitting
// behind a queued album is told so in a number they can act on.
export function formatWait(sec: number): string {
  const mins = Math.max(1, Math.round(sec / 60));
  if (mins < 90) return `${mins} minute${mins === 1 ? '' : 's'}`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} hour${h === 1 ? '' : 's'} ${m} minute${m === 1 ? '' : 's'}` : `${h} hour${h === 1 ? '' : 's'}`;
}

// The sentence appended to a queued request's acknowledgement when it is a long
// way down the queue (#1622 FR 4).
//
// An operator block is the reason this exists: before it, a request joined a
// queue one or two picks deep and "coming up" was true within a track or two.
// One press can now put a whole album in front of it, and FIFO is not
// negotiable — `drain-policy.ts` states in as many words that a request IS the
// successor arriving and that FIFO is never inverted, so letting a request jump
// the block would both break that invariant and split the record, which is the
// one thing the block feature exists to prevent. The listener is told instead.
//
// Two ways this stays honest. It NAMES the block when one is ahead, because
// "there's an album playing first" is the difference between a wait that makes
// sense and a station that looks broken. And it returns '' rather than a hedge
// whenever the forecast is unknown or short — a caller with no answer says
// nothing, which is exactly the pre-block behaviour.
//
// Pure and separate from the LLM's own `ack` copy: this is a fact appended to
// whatever the DJ said, never something the model is asked to phrase.
export function requestWaitClause(input: {
  waitSec: number | null;
  /** The label of the operator block ahead of this request, if any. */
  blockLabel?: string | null;
}): string {
  const { waitSec, blockLabel } = input;
  if (waitSec == null || !Number.isFinite(waitSec) || waitSec < REQUEST_WAIT_NOTICE_SEC) return '';
  const wait = formatWait(waitSec);
  const label = (blockLabel || '').trim();
  return label
    ? ` We're playing ${label} right through first, so yours is about ${wait} away.`
    : ` There's a fair bit queued ahead of it — about ${wait} away.`;
}

// The running-order clock's seam rule: how the start of INCOMING relates to
// the end of the playable span before it (`outgoingEndSec`, seconds from now).
// A track's start is the moment its fade in begins, which is what the watcher
// later stamps as its startedAt (now-playing.json comes from `music_meta`, the
// pre-cross capture, so it flips as `cross` starts pulling the track in).
//
// What the mixer does at each seam:
//   * an ordinary seam, a show-change cut (#1574) and a pair blend overlap by
//     the OUTGOING track's own cross stamp, which governs its exit (radio.liq
//     CROSS STAMPS), else the station crossfade. A show cut is a plain fade on
//     that same stamp; the cut itself is already in the outgoing's cue out;
//   * a bed or a pause-and-talk silence REPLACES the seam: it is fed over the
//     outgoing's exit and the incoming fades in over its tail, and its stored
//     delay (bedDelaySec, pauseDelaySec) is already net of both overlaps, so
//     the incoming starts at the outgoing's end plus that delay. A bed's delay
//     nets the outgoing's own stamp (maybePushBed's entryCrossSec). A pause's
//     nets the STATION crossfade, which sizes the silence as a safe upper
//     bound (maybePushPauseTalk), while the mixer overlaps the silence by the
//     outgoing's own stamp, so the shortfall between the two is added back;
//   * a stem-blend clip carries the INCOMING track's own title and id
//     (subsonic.getClipUri), so the incoming is stamped as started when the
//     clip fades in: an ordinary overlap on the outgoing's stamp (the clip's
//     lead). The clip's own length is the incoming's, and `stemClipExtraSec`
//     adds it to that track's span.
//   * a DJ Hot Mix seam (queue.planHotMixSeam) overlaps by its planned lead,
//     the beat-matched seam's or the safe transition's (hotMixLeadSec), read
//     off the outgoing's mixOut / safeOut stamps. The tempo stretch on either
//     side is counted in each track's own span (queue.playableSecOf,
//     broadcast/hot-mix-airtime.ts), not here.
// Not counted, because the queue cannot see them: a jingle the mixer's rotate
// or an operator press puts between two songs (a jingle seam is a `sequence`,
// with no overlap), and a mixer whose crossfade differs from the saved one
// until /restart-mixer (a pause armed before a crossfade change is judged on
// the new figure too). And one the queue cannot see YET: an unsent outgoing
// track carries no cross stamp until its own drain writes one, so the seam
// behind it is judged on the station crossfade. Every stamp is capped at that
// figure (music/mix.ts), so a row behind an unsent track reads early by what
// its stamp turns out to fall short, never late.
//   * a whole-track grid cross (grid-transition-policy.ts, kind cross or loop)
//     shortens the outgoing's exit to start on a downbeat. The drain records
//     the proposal as `gridCrossSec`, and the overlap is the shorter of it and
//     the stamp, because the mixer takes the shorter (radio.liq cross_stamps).
//     The mixer applies it only after its hash proof, and reports what it
//     applied in now-playing.json as the track starts; the watcher drops a
//     proposal the mixer did not take, so the forecast follows the seam.
export function seamStartSec(
  outgoingEndSec: number,
  outgoing: Pick<QueueItem, 'track' | 'gridCrossSec' | 'mixOut' | 'safeOut'> | null | undefined,
  incoming: Pick<QueueItem, 'bedded' | 'pauseDelaySec' | 'bedDelaySec'>,
  stationCrossSec: number,
): number {
  const hidden = (Number(incoming.bedDelaySec) || 0) + (Number(incoming.pauseDelaySec) || 0);
  const overlap = exitOverlapSec(outgoing, stationCrossSec);
  if (incoming.pauseDelaySec != null) {
    return outgoingEndSec + hidden + Math.max(0, stationOverlapSec(stationCrossSec) - overlap);
  }
  if (incoming.bedded) return outgoingEndSec + hidden;
  return outgoingEndSec - overlap + hidden;
}

// How long OUTGOING's exit overlaps whatever follows it: its own stamp when it
// carries one, else the station crossfade. Unknown outgoing (an untracked
// auto.m3u play) carries no stamp, so the mixer uses its crossfade there too.
// A DJ Hot Mix seam planned out of it overlaps by its lead, whatever the cross
// stamp says (hotMixLeadSec).
export function exitOverlapSec(
  outgoing: Pick<QueueItem, 'track' | 'gridCrossSec' | 'mixOut' | 'safeOut'> | null | undefined,
  stationCrossSec: number,
): number {
  const planned = hotMixLeadSec(outgoing);
  if (planned != null) return planned;
  const own = outgoing?.track?.crossSec;
  const stamp = typeof own === 'number' && Number.isFinite(own) && own >= 0 ? own : stationOverlapSec(stationCrossSec);
  const grid = outgoing?.gridCrossSec;
  return typeof grid === 'number' && Number.isFinite(grid) && grid > 0 && grid < stamp ? grid : stamp;
}

// How long OUTGOING still sounds once INCOMING has started: what seamStartSec
// takes off that seam, read back from it so a drawing of the two can never
// disagree with the forecast. A bed or a pause-and-talk silence before INCOMING
// overlaps nothing, because INCOMING starts after OUTGOING has ended. An
// unknown INCOMING is an ordinary seam. The admin desk overlaps two tracks by
// this (routes/mixing-desk.ts, visual-events).
export function seamOverlapSec(
  outgoing: Pick<QueueItem, 'track' | 'gridCrossSec'> | null | undefined,
  incoming: Pick<QueueItem, 'bedded' | 'pauseDelaySec' | 'bedDelaySec'> | null | undefined,
  stationCrossSec: number,
): number {
  const next = incoming ?? {};
  const hidden = (Number(next.bedDelaySec) || 0) + (Number(next.pauseDelaySec) || 0);
  return Math.max(0, hidden - seamStartSec(0, outgoing, next, stationCrossSec));
}

// The overlap of a DJ Hot Mix seam planned out of OUTGOING, or null with none.
// The mixer starts the incoming track one lead before the outgoing end
// (radio.liq HOT MIX SEAMS: B waits d - lead; HOT MIX SAFE OUT: d - lead):
// the beat-matched seam's lead (mixOut.leadSec), or the safe transition's
// (safeOut.leadSec: one bar plus the incoming pre-roll). The safe transition's
// cross stamp is its BUFFER (two bars more, safe-out-policy.ts safeCrossSec),
// never its overlap, so the forecast reads the lead itself.
export function hotMixLeadSec(outgoing: Pick<QueueItem, 'mixOut' | 'safeOut'> | null | undefined): number | null {
  const lead = outgoing?.mixOut?.leadSec ?? outgoing?.safeOut?.leadSec;
  return typeof lead === 'number' && Number.isFinite(lead) && lead > 0 ? lead : null;
}

// The DJ Hot Mix stamps one handoff's annotation carries (subsonic.ts
// getAnnotatedUri, radio.liq HOT MIX SEAMS / SAFE OUT). `mixInNow` is the seam
// INTO the item as it still stands at its handoff (hot-mix-seam.ts
// incomingStamps), `landedLate` the probed landing of its live cue-in. A
// planned mixOut always rides with its safe fallback, so a partner that does
// not arrive gets the safe transition, never an unsynced crossfade over the
// whole lead; a seam that could not be beat-matched carries its safeOut.
export function hotMixAnnotation(
  item: Pick<QueueItem, 'mixOut' | 'safeOut'>,
  mixInNow: { mixIn: MixInStamps | null; cueLateSec: number | null },
  landedLate: number | null,
) {
  return {
    mixCueLateSec: mixInNow.cueLateSec,
    mixOut: item.mixOut ?? null,
    mixOutLateSec: item.mixOut ? landedLate : null,
    mixIn: mixInNow.mixIn ?? null,
    safeOut: item.safeOut ?? item.mixOut?.safeFallback ?? null,
  };
}

// The grid cross a started track keeps: the drain's proposal only when the
// mixer reported applying that same figure (now-playing.json gridCrossSec,
// written to three decimals). A failed proof reports 0 and an older mixer
// reports nothing; either way the exit falls back to the track's own stamp.
export function keptGridCrossSec(proposedSec: number | undefined, reported: unknown): number | undefined {
  if (proposedSec == null) return undefined;
  return typeof reported === 'number' && Math.abs(reported - proposedSec) < 0.002 ? proposedSec : undefined;
}

function stationOverlapSec(stationCrossSec: number): number {
  return Number.isFinite(stationCrossSec) && stationCrossSec > 0 ? stationCrossSec : 0;
}

// Seconds a stem-blend clip adds to the span of the track it leads into. The
// clip fades in over the outgoing's exit overlap (its stamp, the clip's lead;
// when the incoming is stamped as started) and the incoming's own file fades in
// over the clip's last `lead`, so the file starts `clipSec - lead` after that
// stamp. 0 without a measured clip length. The incoming's cue in skips what
// the clip played, but only once its own drain stamps it: until then
// `pendingStemCueInSec` is that part, still inside its playable span.
// The clip's outgoing-only lead belongs to the departing track for a split
// handoff. Older single-file clips still put the whole render on the incoming clock.
export function stemOutgoingLeadSec(item: Pick<QueueItem, 'stemBlend'> | null | undefined): number {
  const blend = item?.stemBlend;
  if (!blend?.leadPath || !blend.entryPath) return 0;
  const timing = blend.beatsPlayback?.timing;
  return timing ? timing.incomingEntryFrame / timing.sampleRate : blend.regular?.handover?.lineEndsSec ?? 0;
}

export function stemClipExtraSec(
  outgoing: Pick<QueueItem, 'track' | 'stemBlend'> | null | undefined,
  incoming: Pick<QueueItem, 'stemSeam'>,
  stationCrossSec: number,
): number {
  const clipSec = Number((outgoing?.stemBlend as { clipSec?: unknown } | null | undefined)?.clipSec);
  if (!incoming.stemSeam || !Number.isFinite(clipSec) || clipSec <= 0) return 0;
  return Math.max(0, clipSec - stemOutgoingLeadSec(outgoing) - exitOverlapSec(outgoing, stationCrossSec));
}

// The head of a stem-seam track the clip already plays, while its own cue in
// is unstamped. The pair's drain sets `stemCueInSec` when it arms the blend,
// and the track's own drain folds it into `cueInSec` (with the silence trim's);
// between the two, `playableSecOf` still counts the whole file, so a clock that
// also adds the clip must take this off or the seam is counted twice.
export function pendingStemCueInSec(
  incoming: Pick<QueueItem, 'stemSeam' | 'stemCueInSec' | 'cueInSec'>,
): number {
  if (!incoming.stemSeam || incoming.cueInSec != null) return 0;
  const cue = Number(incoming.stemCueInSec);
  return Number.isFinite(cue) && cue > 0 ? cue : 0;
}

// What stem clips add to ITEM's time on air beyond its own file's span: the clip
// it came in through, on air under its own title from its start stamp
// (`headSec`), and the part of the clip it leaves in before the next song is
// heard (`tailSec`). PRECEDING is the row that aired before it.
export interface StemClips { headSec: number; tailSec: number }
export function stemClips(
  preceding: Parameters<typeof stemClipExtraSec>[0],
  item: Pick<QueueItem, 'stemSeam' | 'stemBlend'>,
  stationCrossSec: number,
): StemClips {
  return { headSec: stemClipExtraSec(preceding, item, stationCrossSec), tailSec: stemOutgoingLeadSec(item) };
}

// Seconds ITEM is on air from its start stamp, or null when no clip adds to its
// playable span (or that is unknown). Published beside `duration`, never in
// place of it: consoles add the clips to `duration` themselves.
export function onAirSecWith(
  playableSec: number | null | undefined,
  item: Parameters<typeof pendingStemCueInSec>[0],
  clips: StemClips,
): number | null {
  const extra = clips.headSec + clips.tailSec;
  if (playableSec == null || !(extra > 0)) return null;
  return Math.max(0, playableSec - pendingStemCueInSec(item)) + extra;
}

// When a track after a between-tracks jingle is first HEARD, as ms past its
// start stamp (#2519). The mixer stamps the incoming track (now-playing.json,
// and the watcher's `startedAt` a tick later) as the outgoing track's closing
// seam is fed, but a jingle seam is a `sequence` with no overlap: the outgoing
// track's buffered tail plays out alone, then the jingle, and only then the
// track (skip-policy.ts records the order measured on Liquidsoap 2.4.6). So the
// track is first heard at the jingle marker's own feed stamp, plus how long it
// waited behind a jingle fed just before it (`queuedSec`; with several in a run
// the last marker carries the whole wait), plus the outgoing track's tail (its
// own `crossSec`, else the station crossfade), plus the jingle's length.
//
// Null, and so no shift, when the answer is unknown or implausible: an
// over-music ID (no item on the music timeline), an unmeasured jingle (the
// mixer's 0), a marker stamped more than HEARD_MARKER_SKEW_MS from the track's
// own stamp (a marker from another seam: the file is never deleted, and a
// controller restart re-stamps the track on air), or a delay outside
// (0, HEARD_DELAY_MAX_MS].
export const HEARD_MARKER_SKEW_MS = 5_000;
export const HEARD_DELAY_MAX_MS = 180_000;

export interface JingleSeamMarker {
  /** The marker's feed stamp, epoch ms. */
  startedAtMs: number;
  /** The clip's measured length; 0 or absent is the mixer's "unmeasured". */
  durationSec?: number | null;
  /** How long it waited behind a jingle fed just before it. */
  queuedSec?: number | null;
  placement?: 'between' | 'over';
}

export function heardDelayMs(
  stampMs: number,
  marker: JingleSeamMarker | null | undefined,
  outgoingCrossSec: number | null | undefined,
): number | null {
  if (!marker || marker.placement === 'over') return null;
  if (!Number.isFinite(stampMs) || !Number.isFinite(marker.startedAtMs) || marker.startedAtMs <= 0) return null;
  if (Math.abs(marker.startedAtMs - stampMs) > HEARD_MARKER_SKEW_MS) return null;
  const dur = Number(marker.durationSec);
  if (!Number.isFinite(dur) || dur <= 0) return null;
  if (outgoingCrossSec == null) return null;
  const cross = Number(outgoingCrossSec);
  if (!Number.isFinite(cross) || cross < 0) return null;
  const queued = Number(marker.queuedSec);
  const wait = Number.isFinite(queued) && queued > 0 ? queued : 0;
  const delay = Math.round(marker.startedAtMs + (wait + cross + dur) * 1000 - stampMs);
  return delay > 0 && delay <= HEARD_DELAY_MAX_MS ? delay : null;
}

// Effective start time of an on-air track after excluding idle-pause time
// (#2403). `startedAt` itself stays the original air timestamp (needed by
// show-change detection, seam checks, and history), while elapsed clocks and
// remaining-time forecasts read this shifted anchor so a 13-hour overnight
// pause does not show up as 796:18 elapsed on a 27-minute track.
//
// It also folds in `heardDelayMs` (#2519), the time between the stamp and the
// track first being heard after a between-tracks jingle. That anchor can sit in
// the future while the jingle plays, so it comes two ways: capped at now (the
// default) for anything published, since clients read a future startedAt as
// clock skew, and `uncapped` for the remaining-time clock, which must count
// the whole wait or every forecast behind it reads early.
export function effectiveStartedAtMs(
  item: Pick<QueueItem, 'startedAt' | 'pausedMs' | 'pausedAt' | 'heardDelayMs'> | null | undefined,
  nowMs = Date.now(),
  opts: { uncapped?: boolean } = {},
): number | null {
  if (!item?.startedAt) return null;
  const startedMs = Date.parse(item.startedAt);
  if (!Number.isFinite(startedMs)) return null;
  const completedMs = typeof item.pausedMs === 'number' && Number.isFinite(item.pausedMs) && item.pausedMs > 0
    ? item.pausedMs
    : 0;
  let activeMs = 0;
  if (item.pausedAt) {
    const pausedAtMs = Date.parse(item.pausedAt);
    if (Number.isFinite(pausedAtMs) && pausedAtMs < nowMs) {
      activeMs = nowMs - pausedAtMs;
    }
  }
  const totalPausedMs = completedMs + activeMs;
  const heardMs = heardDelayOf(item);
  if (totalPausedMs <= 0 && heardMs <= 0) return startedMs;
  // Never shift past `nowMs`: clients treat a future startedAt as clock skew.
  const paused = totalPausedMs > 0 ? Math.min(nowMs, startedMs + totalPausedMs) : startedMs;
  const anchor = paused + heardMs;
  return opts.uncapped ? anchor : Math.min(nowMs, anchor);
}

// The stored heard delay, or 0 when absent or unusable.
function heardDelayOf(item: Pick<QueueItem, 'heardDelayMs'>): number {
  const d = item.heardDelayMs;
  return typeof d === 'number' && Number.isFinite(d) && d > 0 ? d : 0;
}

// When the on-air track was first heard, as an ISO clock anchor for GET /state
// and the seam read: the uncapped anchor above, so it can sit a jingle's length
// in the future. Absent unless a heard delay is stamped: a client then reads
// `startedAt` as before.
export function heardAtMs(
  item: Pick<QueueItem, 'startedAt' | 'pausedMs' | 'pausedAt' | 'heardDelayMs'> | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!item || heardDelayOf(item) <= 0) return null;
  return effectiveStartedAtMs(item, nowMs, { uncapped: true });
}

// ISO projection of effectiveStartedAtMs for GET /state's `current.startedAt`.
// Unpaused tracks with no heard delay return `item.startedAt` unchanged.
export function effectiveStartedAtIso(
  item: Pick<QueueItem, 'startedAt' | 'pausedMs' | 'pausedAt' | 'heardDelayMs'> | null | undefined,
  nowMs = Date.now(),
): string | undefined {
  if (!item?.startedAt) return item?.startedAt;
  if (!(item.pausedMs && item.pausedMs > 0) && !item.pausedAt && heardDelayOf(item) <= 0) return item.startedAt;
  const ms = effectiveStartedAtMs(item, nowMs);
  return ms == null ? item.startedAt : new Date(ms).toISOString();
}
