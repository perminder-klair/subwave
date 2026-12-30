// A line placed in the queue: an operator's say, segment or skill written and
// voiced now, waiting before a queued track and aired at the change into it,
// the way a placed voice drop is (voice-drop.ts). It rides the drop's own path:
// the rendered clips become entries on the row's `drops` (queue.placeVoice),
// share its bed refit, its sweep folder (PLACED_DIR), its take-back
// (DELETE /dj/drop/:id) and its fate when the row leaves the queue.
//
// The route runs its press inside withPlacement(). Wherever the station would
// have aired the words (queue.announce, queue.deliverExchange), it places them
// instead, under one id for the whole press, and records the outcome here for
// the route to answer with. Nothing threads a flag through the runners.
//
// A line written now airs later, so what it may be written from changes:
//   * the exact clock is withheld from every prompt written inside the scope
//     (buildContextLines, writingForLater): a time read at the press is wrong
//     by the change. The part of the day stays, stamped on the clip, and a
//     clip that waits across a daypart boundary is dropped at air, as a held
//     ident is (queue.ts holdForNextTrack);
//   * the track on air now is withheld from a skill (its situation's "On air
//     now" line, the services' nowPlaying()), since it will have changed. A
//     skill that has nothing to say without it stands down as it would with
//     nothing on air;
//   * the clip belongs to the session and host it was written in. One that
//     waits across a session roll (a show change) or a host change is dropped
//     at air (placedLineStale), whatever its words: it is in the old host's
//     voice, and appended to the new session it would reach the next show's
//     prompts as that show's own line;
//   * the segments that are about the moment itself are refused before
//     anything is written (SEGMENT_PLACEMENT).

import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import type { DjSegmentType, PlaceRefusalReason } from '../schemas/dj.js';
import { stationIdDaypartDrifted } from './clock-policy.js';

/** A refusal met as a press is placed; `not-placeable` is the route's own,
 *  decided before anything is written. */
export type PlaceRefusal = Exclude<PlaceRefusalReason, 'not-placeable'>;

export interface PlacementScope {
  /** The queued row's qid the press waits before. */
  before: string;
  /** Which press: a typed line, a segment or a skill. */
  press: 'say' | 'segment' | 'skill';
  /** One id for every clip the press places (an exchange is several). */
  id: string;
  /** A sound effect to play under the press's first clip when it airs. */
  sfx: string | null;
  /** What placing did: null while nothing was offered. */
  outcome: { ok: true; durationSec: number } | { ok: false; reason: PlaceRefusal } | null;
}

const scope = new AsyncLocalStorage<PlacementScope>();

/** A new placement before the row `before`, for withPlacement. Made apart
 *  from the run so a route still reads its outcome when the run throws. */
export function newPlacement(before: string, press: PlacementScope['press'], { sfx = null }: { sfx?: string | null } = {}): PlacementScope {
  return { before, press, id: crypto.randomBytes(6).toString('hex'), sfx, outcome: null };
}

/** Run a press whose words are placed (placement.before) rather than aired. */
export function withPlacement<T>(placement: PlacementScope, fn: () => Promise<T>): Promise<T> {
  return scope.run(placement, fn);
}

/** The open placement, when the words being written now are to be placed. */
export function currentPlacement(): PlacementScope | undefined {
  return scope.getStore();
}

/** Whether the open placement was refused as it was placed: a runner with a
 *  fallback line stops, since the fallback would be refused too. */
export function placementRefused(): boolean {
  return scope.getStore()?.outcome?.ok === false;
}

/** Whether the line being written now airs later than now: its prompt must
 *  not read the moment (the exact clock, the track on air). */
export function writingForLater(): boolean {
  return scope.getStore() != null;
}

/** The segments a press may place, and why each other one is refused: a
 *  segment written about the moment it is fired would air wrong at a later
 *  change. Keyed on the one list, so a new type must decide. */
export const SEGMENT_PLACEMENT: Record<DjSegmentType, { placeable: true } | { placeable: false; why: string }> = {
  'station-id': { placeable: true },
  hourly: { placeable: false, why: 'a time check speaks the time it is written at' },
  link: { placeable: false, why: 'a link announces the track on air when it is written' },
  banter: { placeable: false, why: 'banter is written around the track on air when it is written' },
  'programme-intro': { placeable: false, why: 'a programme intro opens the episode when it is written' },
  'programme-feature': { placeable: true },
  'programme-outro': { placeable: false, why: 'a programme outro closes the episode when it is written' },
};

/** The segment types a press may place, in list order. */
export function placeableSegments(types: readonly DjSegmentType[]): DjSegmentType[] {
  return types.filter(t => SEGMENT_PLACEMENT[t].placeable);
}

/** What a placed line was written under, stamped as it is placed. */
export interface PlacedLineStamp {
  /** The part of the day, or null when the words make no clock claim. */
  daypart: string | null;
  /** The DJ session it was written in. */
  sessionId: string | null;
  /** Absolute freshness deadline, for a time-bounded generated exchange. */
  notAfter?: number | null;
}

/** Why a placed line must not air at its change, or null when it may. `now`
 *  is the live daypart, session and whether the host epoch it was written in
 *  (session.isHostSpeechCurrent) still holds. A missing stamp fails open, as
 *  a line placed before the stamp existed has none. */
export function placedLineStale(
  line: Partial<PlacedLineStamp>,
  now: { daypart: string | null; sessionId: string | null; hostCurrent: boolean; nowMs?: number },
): string | null {
  if (line.notAfter != null && (now.nowMs ?? Date.now()) >= line.notAfter) {
    return 'it missed its voice-delivery deadline';
  }
  if (line.sessionId && now.sessionId && line.sessionId !== now.sessionId) {
    return 'it was written for a DJ session that has since ended';
  }
  if (!now.hostCurrent) return 'the host has changed since it was written';
  if (stationIdDaypartDrifted(line.daypart, now.daypart)) {
    return `it was written for the ${line.daypart} and it is now ${now.daypart}`;
  }
  return null;
}
