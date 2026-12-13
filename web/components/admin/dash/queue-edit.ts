// The Dash's queue editing (S2, subwave-pro#26): play next, one place up or
// down, Clear upcoming, and a remove that names its row. Every rule is the
// controller's (broadcast/queue-edit-policy.ts); this module only decides
// which buttons to offer and how to say a refusal.
//
// Every edit sends the `queueRev` it read from GET /state. A stale one moves
// nothing and answers 409 `queue-changed` WITH the order now, as every edit
// answer does, success or refusal. So the Dash writes that order straight into
// the status cache (`withOrder`) instead of waiting for the next 3 s poll: a
// second press then reads the revision the station just answered with.
//
// The controls offered are a courtesy, never the gate. In Auto the AI's own
// picks keep their places (`ai-pick`), so their arrows are not drawn; a row
// that can't move for a reason only the mixer knows (the committed head, a
// break armed ahead) is refused by the station and the toast says why.

import type { QueueEditRefusal, QueueMoveStep } from '../../../lib/schemas.generated';
import type { QueueEntry } from '../../../lib/types';
import type { DashStatus } from './types';

/** What a queue edit answers, success or refusal: the order now. */
export interface QueueEditAnswer {
  ok?: boolean;
  moved?: boolean;
  landedAfterCommitted?: boolean;
  removed?: number | boolean;
  kept?: { qid: string; reason: string }[];
  error?: string;
  reason?: QueueEditRefusal | string;
  queueRev?: string;
  upcoming?: QueueEntry[];
}

/** A row's own id, as the station names it. Absent on an older controller,
 *  which can't take a queue edit at all. */
export function qidOf(row: QueueEntry): string | null {
  return typeof row.qid === 'string' && row.qid ? row.qid : null;
}

/** In Auto, is this one of the AI's own picks, which keep their places? A
 *  steer's opening tracks are the operator's (the station's `steer` flag),
 *  though they air as `source: 'ai'`. */
export function isAutoPinned(
  row: QueueEntry,
  runsAs: string | undefined,
  steerQueued: ReadonlySet<string>,
): boolean {
  if (runsAs !== 'auto') return false;
  if (row.source !== 'ai') return false;
  return !(typeof row.subsonic_id === 'string' && steerQueued.has(row.subsonic_id));
}

export interface RowControls {
  /** The row can be edited at all (it has a qid and no break is armed ahead). */
  editable: boolean;
  /** Play next, up and down are offered. False in Auto for an AI pick. */
  movable: boolean;
  next: boolean;
  up: boolean;
  down: boolean;
  /** Why the arrows are missing, for the row's title. */
  why?: string;
}

/** The controls a row offers, from the order as the Dash last read it. */
export function rowControls(
  upcoming: readonly QueueEntry[],
  index: number,
  opts: { queueRev?: string | null; runsAs?: string; steerQueued: ReadonlySet<string> },
): RowControls {
  const row = upcoming[index];
  const none = { editable: false, movable: false, next: false, up: false, down: false };
  if (!row || !qidOf(row) || !opts.queueRev) return none;
  if (row.locked) return { ...none, why: 'A pause-and-talk break is queued ahead of this track, so it cannot move' };
  // A Sub/Flow moves only as one sequence; its remove cancels the whole Flow.
  if (row.flow) return { ...none, editable: true, why: 'Part of a Sub/Flow: its tracks stay together. Move the tracks around it instead' };
  if (isAutoPinned(row, opts.runsAs, opts.steerQueued)) {
    return { ...none, editable: true, why: 'In Auto the DJ\'s own picks keep their places: switch to Manual to move them' };
  }
  const last = upcoming.length - 1;
  return {
    editable: true,
    movable: true,
    next: index > 0,
    up: index > 0,
    down: index < last,
  };
}

const REFUSAL_WORDS: Record<QueueEditRefusal, string> = {
  'queue-changed': 'the queue changed first, so nothing moved. Here is the order now',
  'not-queued': 'that track is no longer in the queue',
  committed: 'that track has already left for the mixer: nothing can move it or go ahead of it',
  'break-armed': 'a pause-and-talk break is queued ahead of that track',
  'ai-pick': 'in Auto the DJ\'s own picks keep their places',
  'out-of-range': 'there is no place there to move it to',
  'mixer-busy': 'the mixer was busy just then, so nothing moved. Try again in a moment',
  flow: 'a Sub/Flow moves only as one sequence: its tracks stay together and nothing goes between them',
};

/** What a remove says where a move's words would not fit. */
const REMOVE_WORDS: Partial<Record<QueueEditRefusal, string>> = {
  committed: 'too late to remove: that track has already left for the mixer',
  'break-armed': 'a pause-and-talk break is queued ahead of that track, so it stays',
  'queue-changed': 'the queue changed first, so nothing was removed. Here is the order now',
};

/** A refusal in the Dash's words; the station's own message otherwise. */
export function refusalText(
  answer: QueueEditAnswer | null | undefined,
  status: number,
  edit: 'move' | 'remove' | 'clear' = 'move',
): string {
  const reason = answer?.reason as QueueEditRefusal | undefined;
  if (reason && edit === 'remove' && REMOVE_WORDS[reason]) return REMOVE_WORDS[reason]!;
  if (reason && reason in REFUSAL_WORDS) return REFUSAL_WORDS[reason];
  return answer?.error || `failed (${status})`;
}

/** The toast for a move that landed. */
export function movedText(row: QueueEntry, to: QueueMoveStep, answer: QueueEditAnswer): string {
  const title = row.title || 'track';
  if (answer.moved === false) return `${title} is already there`;
  if (to === 'next') {
    return answer.landedAfterCommitted
      ? `${title} plays next after the track already on its way to air`
      : `${title} plays next`;
  }
  return `moved ${title} ${to}`;
}

/** The toast for a clear that landed. */
export function clearedText(answer: QueueEditAnswer): string {
  const removed = typeof answer.removed === 'number' ? answer.removed : 0;
  const kept = answer.kept ?? [];
  const parts = [`cleared ${removed} track${removed === 1 ? '' : 's'}`];
  const count = (reason: string) => kept.filter(k => k.reason === reason).length;
  const requests = count('listener-request');
  const committed = count('committed');
  const held = count('break-armed');
  const refused = kept.length - requests - committed - held;
  if (committed) parts.push('the track on its way to air plays');
  if (requests) parts.push(`${requests} listener request${requests === 1 ? '' : 's'} kept`);
  if (held) parts.push(`${held} held behind a pause-and-talk break`);
  if (refused) parts.push(`${refused} the mixer would not give back`);
  return parts.join(' · ');
}

/** The status with the order an edit answered with, or as it was when the
 *  answer carries none (an older controller, a transport error). */
export function withOrder(status: DashStatus | undefined, answer: QueueEditAnswer | null | undefined): DashStatus | undefined {
  if (!status || !answer || typeof answer.queueRev !== 'string' || !Array.isArray(answer.upcoming)) return status;
  return {
    ...status,
    queue: { ...(status.queue || {}), queueRev: answer.queueRev, upcoming: answer.upcoming },
  };
}
