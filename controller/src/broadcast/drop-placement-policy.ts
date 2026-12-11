// Placed voice drops (S4, getsubwave/subwave-pro#56): where a drop goes when
// the row it waits on leaves the queue. Every decision is here; queue.ts moves
// the drops and deletes the files.
//
// A drop is tied to the gap, not the track: it airs at the change into the row
// it was placed before. So when that row leaves without airing, the gap is
// still there and the drop passes to the next row still queued (which gives
// up its link, as on placing). It goes, file and all, when:
//   * there is no next row, or the next row's change has already started;
//   * the operator cleared the queue (what a clear removes, it removes);
//   * the row was played while the controller could not see it (rows the
//     mixer consumed during a restart, or a confirmed row that left dj_queue):
//     its change has passed, and airing the drop a track later would put it in
//     a gap nobody chose.
//
// Every path that takes a row out of `upcoming` asks here, so no removal can
// lose a drop without a decision and a booth-log line.

/** Why a row left the queue, as far as its drops care. */
export type DropRemovalCause =
  /** The operator removed the row (`removeUpcomingItem`). */
  | 'operator'
  /** Clear upcoming. */
  | 'clear'
  /** The mixer never resolved the push (`onPushResolveFailed`). */
  | 'push-failed'
  /** A new never-play rule caught it (`purgeBlocked`). */
  | 'blocked'
  /** The mixer lost its queue (dj_queue read empty for several checks). */
  | 'mixer-lost'
  /** The mixer played it while the controller did not see it start. */
  | 'played-unseen';

/** Whether a removed row's drops pass to the next row. */
export function dropsFollow(cause: DropRemovalCause): boolean {
  return cause === 'operator' || cause === 'push-failed' || cause === 'blocked' || cause === 'mixer-lost';
}

interface DropHolder {
  drops?: readonly unknown[];
  introAired?: boolean;
  /** A Sub/Flow member: it airs inside one prepared file, never takes a drop. */
  flow?: unknown;
}

/** One removed row's drops: `to` is the row they pass to, `null` to delete. */
export interface DropFate<T> {
  from: T;
  to: T | null;
}

/** For each row in `before` that holds drops and is not in `after`, where its
 *  drops go: the first row after it in `before` still in `after`, when the
 *  cause lets drops follow and that row's change has not started; else
 *  nowhere. Returned in `before` order, so drops from consecutive removed rows
 *  keep their airing order. */
export function dropFates<T extends DropHolder>(
  before: readonly T[],
  after: readonly T[],
  cause: DropRemovalCause,
): DropFate<T>[] {
  const kept = new Set(after);
  const follow = dropsFollow(cause);
  const fates: DropFate<T>[] = [];
  before.forEach((item, i) => {
    if (kept.has(item) || !item.drops?.length) return;
    const next = follow ? before.slice(i + 1).find(r => kept.has(r)) : undefined;
    // A Flow member never takes a drop, so one that would pass to it goes.
    fates.push({ from: item, to: next && !next.introAired && !next.flow ? next : null });
  });
  return fates;
}

/** Whether a row's queued bed must be taken back, with the row and every sent
 *  row behind it, so the drain sends it again with a bed sized for its drops.
 *  A bed is sized for the speech the row held when it was sent (`bedVoiceMs`);
 *  drops that outlast it would run on into the song, and a bed with nothing
 *  left to carry would air bare. A longer bed than the drops need is kept: its
 *  extra is instrumental before the song, never talk over it. A row not yet
 *  sent gets its bed at its own drain, and one whose change has started is
 *  past helping. A bed with no recorded size is never trusted to fit. */
export function bedRefitNeeded(
  row: { bedded?: boolean; sent?: boolean; introAired?: boolean; bedVoiceMs?: number },
  dropsVoiceMs: number,
): boolean {
  if (!row.bedded || !row.sent || row.introAired) return false;
  if (!(dropsVoiceMs > 0)) return true;
  return !(typeof row.bedVoiceMs === 'number' && Number.isFinite(row.bedVoiceMs) && dropsVoiceMs <= row.bedVoiceMs);
}

/** Whether a drop can be placed before `item` (undefined: no such row).
 *  Never before a Sub/Flow member: the Flow airs as one prepared file, its
 *  joins are protected from speech, and its drain path airs no drops. */
export function placementRefusal(item: DropHolder | undefined): 'not-queued' | 'airing' | 'flow' | null {
  if (!item) return 'not-queued';
  if (item.introAired) return 'airing';
  if (item.flow) return 'flow';
  return null;
}
