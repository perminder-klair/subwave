// Queue editing (S2, subwave-pro#26): every decision about play next, move and
// clear upcoming, as pure functions over the queue's rows. queue.ts holds the
// state and does the mixer work; the routes only translate.
//
// The revision. Every queue read carries `queueRev`, and every edit sends the
// revision it was based on. It is a hash of the upcoming rows' ids (`qid`) in
// order, computed on read, so it changes with anything that changes the order
// (a pick lands, a track starts, another console edits, a row is removed) and
// with nothing else. Two reads of the same order agree, and an order that
// changed and came back is the same order, which is the right answer: the
// edit is about the order the console showed.
//
// Who may move what.
//   * In Manual (and Assist, which runs as Manual until it exists) any row:
//     the desk is the operator's, and nothing else is arranging it.
//   * In Auto, every row but the AI's own picks. A pick was chosen for its
//     place: its link back-announces the track before it, its crossfade and
//     any stem blend were sized for its neighbours, and the next pick builds
//     on the tail. The operator's rows (single tracks, blocks, a steer's
//     opening tracks) and listener requests move freely, around and past the
//     AI's picks, which shift by one as a row passes them.
//   * Nothing goes ahead of a row that has left the mixer's queue on its way
//     to air (`committed`); Play next lands right after it and says so. Only
//     the row the mixer takes next can have: it takes rows in order. A row
//     behind it the mixer will not give back just then is `mixer-busy`.
//
// A Sub/Flow is one unit. Its members are separate rows for display and
// history, but the mixer gets one prepared file, so a move may not pick up a
// member, may not put another row between members, and may not change the
// order at or after a Flow row already handed to the mixer (it cannot be taken
// back member by member). Moving the rows around an unsent Flow is fine.
//
// Clear upcoming removes every row that can still come back from the mixer.
// The one committed row plays. Listener requests stay in Auto, where nobody
// approved them and someone is waiting; in Manual they go with the rest (the
// desk is the operator's; the console says so before it clears).

import { createHash } from 'node:crypto';
import type { QueueEditRefusal, QueueMoveStep } from '../schemas/queue-edit.js';

export interface EditRow {
  qid: string;
  aiPicked?: boolean;
  requestedBy?: string | null;
  operator?: boolean;
  steer?: unknown;
}

/** The revision of an order of rows. Stable, short, opaque. */
export function queueRevision(qids: readonly string[]): string {
  return createHash('sha1').update(qids.join('\n')).digest('hex').slice(0, 12);
}

/** A listener's row: requested, and not pushed by the operator. */
export function isListenerRequest(row: Omit<EditRow, 'qid'>): boolean {
  return !!row.requestedBy && row.operator !== true;
}

/** The AI's own pick: what Auto keeps in place. */
export function isAiPick(row: Omit<EditRow, 'qid'>): boolean {
  return row.aiPicked === true && !isListenerRequest(row) && row.operator !== true && !row.steer;
}

/** May this row be moved in this mode? Null when it may. */
export function moveRefusal(runsAs: 'auto' | 'manual', row: Omit<EditRow, 'qid'>): QueueEditRefusal | null {
  return runsAs === 'auto' && isAiPick(row) ? 'ai-pick' : null;
}

export type MovePlan =
  | { ok: true; order: string[]; landedAfterCommitted: boolean; changed: boolean }
  | { ok: false; reason: QueueEditRefusal };

/**
 * The order after moving `qid` to `to`. `committedQid` is the row at the head
 * that has left the mixer's queue (or null): it cannot move, and nothing goes
 * ahead of it. `next` lands after it; any other move into its place refuses.
 */
export function planMove(input: {
  order: readonly string[];
  qid: string;
  to: QueueMoveStep | number;
  committedQid: string | null;
}): MovePlan {
  const { order, qid, to, committedQid } = input;
  const from = order.indexOf(qid);
  if (from < 0) return { ok: false, reason: 'not-queued' };
  if (committedQid && qid === committedQid) return { ok: false, reason: 'committed' };
  const floor = committedQid && order[0] === committedQid ? 1 : 0;

  let target: number;
  let landedAfterCommitted = false;
  if (to === 'next') {
    target = floor;
    landedAfterCommitted = floor === 1;
  } else if (to === 'up') {
    if (from === 0) return { ok: false, reason: 'out-of-range' };
    target = from - 1;
  } else if (to === 'down') {
    if (from === order.length - 1) return { ok: false, reason: 'out-of-range' };
    target = from + 1;
  } else {
    if (to > order.length - 1) return { ok: false, reason: 'out-of-range' };
    target = to;
  }
  if (target < floor) return { ok: false, reason: 'committed' };

  const next = order.filter((q) => q !== qid);
  next.splice(target, 0, qid);
  return { ok: true, order: next, landedAfterCommitted, changed: target !== from };
}

/** A row as the Flow rule reads it: its Flow occurrence, and whether sent. */
export interface FlowEditRow {
  qid: string;
  flowId?: string | null;
  sent?: boolean;
}

/**
 * Whether a planned move breaks a Sub/Flow, as `flow`, or null when it does
 * not. `rows` is the order before the move, `planned` the order after it.
 */
export function flowMoveRefusal(rows: readonly FlowEditRow[], qid: string, planned: readonly string[]): 'flow' | null {
  const byQid = new Map(rows.map(row => [row.qid, row]));
  if (byQid.get(qid)?.flowId) return 'flow';
  const lastIndex = new Map<string, number>();
  for (const [index, q] of planned.entries()) {
    const flowId = byQid.get(q)?.flowId;
    if (!flowId) continue;
    const previous = lastIndex.get(flowId);
    if (previous != null && previous !== index - 1) return 'flow';
    lastIndex.set(flowId, index);
  }
  const k = firstDivergence(rows.map(row => row.qid), planned);
  if (k >= 0 && rows.slice(k).some(row => row.flowId && row.sent)) return 'flow';
  return null;
}

/**
 * Does this move reach the head of the queue? Only then is the mixer asked
 * which row has left it (one telnet read): the committed row can only be the
 * head, so a move that neither starts at the head nor lands there cannot
 * touch it.
 */
export function moveReachesHead(order: readonly string[], qid: string, to: QueueMoveStep | number): boolean {
  const from = order.indexOf(qid);
  return to === 'next' || to === 0 || from === 0 || (to === 'up' && from === 1);
}

/**
 * The order an edit leaves once the queue has moved on under it. `planned` is
 * the order the edit chose from the rows it read; `now` is the rows as they
 * are after the edit's awaits. A planned row that aired or was removed
 * meanwhile is gone; a row pushed meanwhile keeps its place after them, as
 * push() appended it. Nothing an edit did not read is ever dropped.
 */
export function settleOrder(planned: readonly string[], now: readonly string[]): string[] {
  const present = new Set(now);
  const plannedSet = new Set(planned);
  return [...planned.filter(q => present.has(q)), ...now.filter(q => !plannedSet.has(q))];
}

/**
 * A pause-and-talk break is in the mixer ahead of this row: its silence has
 * no id to take back, so the row stays where it is (a move refuses it, a
 * clear and a checked remove keep it). Only a sent row can have one.
 */
export function breakArmedAhead(row: { sent?: boolean; pauseDelaySec?: number | null; micHoldAhead?: string }): boolean {
  // A live mic hold (S20) is the same: a silence in dj_queue ahead of the row.
  return !!row.sent && (row.pauseDelaySec != null || !!row.micHoldAhead);
}

/** The first index at which two orders differ, or -1 when they are equal. */
export function firstDivergence(before: readonly string[], after: readonly string[]): number {
  const n = Math.max(before.length, after.length);
  for (let i = 0; i < n; i++) if (before[i] !== after[i]) return i;
  return -1;
}

/**
 * Which rows Clear upcoming takes, and which it leaves and why, before the
 * mixer has its say (a row it will not give back is reported as committed by
 * the caller).
 */
export function planClear(runsAs: 'auto' | 'manual', rows: readonly EditRow[]): {
  remove: string[];
  keep: { qid: string; reason: 'listener-request' }[];
} {
  const remove: string[] = [];
  const keep: { qid: string; reason: 'listener-request' }[] = [];
  for (const row of rows) {
    if (runsAs === 'auto' && isListenerRequest(row)) keep.push({ qid: row.qid, reason: 'listener-request' });
    else remove.push(row.qid);
  }
  return { remove, keep };
}
