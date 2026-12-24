// Where a spoken segment lands on the track on air, decided as it is written,
// and what that means for a segment about that track (#2756).
//
// A skill segment is written some seconds before it airs, and where it lands
// depends on its placement. On the default one (`immediate`) it airs as soon as
// it is rendered, ducking the song from wherever the segment row's five-minute
// tick fell. Under a `next-track` talk-air scope (djTalkOnlyBetweenTracks,
// broadcast/talk-air.ts) it waits for the change out of this track and airs on
// the next song's head. The prompt said "between-track" and "On air now"
// whichever it was, so a now-playing dig fired 32s before the end of "Hey Boy
// Hey Girl" aired "And now, … Hey Boy Hey Girl" over its last seconds. The
// writer is now told one of three positions:
//
//   mid     the track is still playing when the line ends. An unknown remaining
//           time is mid too: that is the prompt as it was, word for word.
//   ending  the line may land in the track's last seconds or just after it.
//   after   the line waits for the change out of the track.
//
// The one clock is queue.remainingSecOnAir() (the running-order walk's base),
// never startedAt + duration. The lead is how long a line takes from the
// decision to the end of its clip: the time to write it, plus
// RENDER_AND_LINE_SEC to render and speak it. The writing time is the segment
// deadline (llm.agentTimeoutMs), capped at its 45s default (MAX_WRITE_SEC), so
// the lead is at most 65s. A shorter deadline gives a shorter lead. Uncapped,
// a 300s deadline set for a slow homelab model made the lead 320s: the dig
// was almost never offered, and every line written in a track's last five
// minutes was told the track was ending although it usually landed with
// minutes to go. The tradeoff runs the other way past the cap: a station whose
// calls really take longer than 45s can still land a line worded mid-track
// over the next song, as can a backup leg after a timed-out primary
// (llm/internal/core/failover.ts).
//
// A pause-and-talk break is not a write-time fact: whether a segment takes one
// is decided from its rendered length (pause-talk.ts wantsPauseTalk), after the
// words are fixed. On a pauseTalk show an `immediate` segment is worded for now.
//
// A track-tied segment, one ABOUT the track on air (TRACK_TIED_KINDS), has two
// more rules:
//   * immediate and automatic with less than the lead left, it stands down
//     before anything is written (trackTiedStandDown): it would land over the
//     next song. A manual trigger is exempt from automatic gates and is worded
//     `ending` instead.
//   * held for a change, it airs only at the change out of the track it was
//     written about (trackLineOutOfPlace). One that waited past it, because a
//     link took that boundary, a vocal runway or an open mic held it, or the
//     track changed while it was written, is dropped, so "That was …" is never
//     said of an older song (#2275). A held segment that is about no track is
//     never dropped here. On a pauseTalk show, one that reaches that change
//     with no break armed airs there as ducked speech rather than holding for
//     a later push to arm one (pause-talk.ts unarmedBreakAtBoundary): any
//     later break would follow a later track.

import type { TalkAir } from './talk-scheduler.js';
import { sameTrack } from './queue/pure.js';

export type SegmentPosition = 'mid' | 'ending' | 'after';

/** Seconds to render a line and speak it, on top of the time to write it. */
export const RENDER_AND_LINE_SEC = 20;

/** The most writing time the lead counts: `llm.agentTimeoutMs`'s default. */
export const MAX_WRITE_SEC = 45;

/** How long a segment takes from the decision to the end of its clip on air:
 *  the segment deadline (`llm.agentTimeoutMs`), capped at MAX_WRITE_SEC, plus
 *  RENDER_AND_LINE_SEC, so never more than 65s. A missing or broken deadline
 *  counts as no writing time. */
export function segmentLeadSec(writeBudgetMs: number | null | undefined): number {
  const writeSec = typeof writeBudgetMs === 'number' && Number.isFinite(writeBudgetMs) && writeBudgetMs > 0
    ? Math.min(writeBudgetMs / 1000, MAX_WRITE_SEC)
    : 0;
  return writeSec + RENDER_AND_LINE_SEC;
}

/** Where a line written now lands on the track on air. `remainingSec` is
 *  queue.remainingSecOnAir(): null when unknown, negative once the track has
 *  run past its known end. */
export function segmentPosition({ talkAir, remainingSec, leadSec }: {
  talkAir: TalkAir;
  remainingSec: number | null | undefined;
  leadSec: number;
}): SegmentPosition {
  if (talkAir === 'next-track') return 'after';
  if (typeof remainingSec !== 'number' || !Number.isFinite(remainingSec)) return 'mid';
  return remainingSec < leadSec ? 'ending' : 'mid';
}

/** The skills whose segment is about the track on air. A kind, not a SKILL.md
 *  key: the built-ins are seeded once and never refreshed (skills/scaffold.ts),
 *  so a new key would never reach a station that already has the dig. */
export const TRACK_TIED_KINDS: ReadonlySet<string> = new Set(['now-playing-dig']);

export function isTrackTied(kind: string | null | undefined): boolean {
  return !!kind && TRACK_TIED_KINDS.has(kind);
}

/** Why a track-tied segment must not be written now, or null. Only an
 *  automatic run is stopped, and only when its line would land as the track
 *  ends (`ending` is reached only on the immediate placement). */
export function trackTiedStandDown({ kind, position, manual, remainingSec, title }: {
  kind: string | null | undefined;
  position: SegmentPosition;
  manual: boolean;
  remainingSec: number | null | undefined;
  title?: string | null;
}): string | null {
  if (!isTrackTied(kind) || manual || position !== 'ending') return null;
  const left = typeof remainingSec === 'number' && Number.isFinite(remainingSec)
    ? `only ${Math.max(0, Math.round(remainingSec))}s`
    : 'too little';
  return `${left} of ${title ? `"${title}"` : 'the track on air'} left, too little to write, render and air a line about it`;
}

/** What a segment was written about, stamped as it is held. */
export interface TrackRef {
  id?: string | null;
  title?: string | null;
  artist?: string | null;
}

/** A copy of the track a track-tied segment is written about, or null for any
 *  other segment. Taken before the words are written, never at air. */
export function aboutTrack(kind: string | null | undefined, track: TrackRef | null | undefined): TrackRef | null {
  if (!isTrackTied(kind) || !track) return null;
  return { id: track.id ?? null, title: track.title ?? null, artist: track.artist ?? null };
}

/** Why a held segment must not air at a change out of `ending`, or null. A
 *  segment about no track (`about` null) always may. One about a track may
 *  only at the change out of that track, judged as the stale back-announce
 *  guard judges a link (queue/pure.ts sameTrack): an unknown ending track
 *  cannot be shown to be it, so it may not. */
export function trackLineOutOfPlace(about: TrackRef | null | undefined, ending: TrackRef | null | undefined): string | null {
  if (!about) return null;
  if (sameTrack(about, ending ?? null)) return null;
  const was = about.title ? `"${about.title}"` : 'an earlier track';
  return ending?.title
    ? `it is about ${was}, and the track ending here is "${ending.title}"`
    : `it is about ${was}, and the track ending here is unknown`;
}
