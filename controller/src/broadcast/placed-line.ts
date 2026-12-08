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
//   * the segments that are about the moment itself are refused before
//     anything is written (placement-policy, PLACEABLE_SEGMENTS).

import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import type { DjSegmentType } from '../schemas/dj.js';

export type PlaceRefusal = 'not-queued' | 'airing' | 'break-armed' | 'mixer-busy';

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
