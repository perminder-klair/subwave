// Queue editing (S2, subwave-pro#26): play next, move, clear upcoming. Every
// edit names the queue revision it was read at (`expectRev`), and the station
// refuses a stale one with 409 `queue-changed` and the order as it is now, so
// a console never moves the wrong row. The rules are broadcast/queue-edit-
// policy.ts; this file is only the shapes.
//
// Zod only: mirrored into the web bundle.
import { z } from 'zod';

/** Where a row goes. `next`: to the front (after the one row already on its
 *  way to air, if there is one). `up`/`down`: one place. A number: that index
 *  in the upcoming list, 0 first. */
export const QUEUE_MOVE_STEPS = ['next', 'up', 'down'] as const;
export type QueueMoveStep = (typeof QUEUE_MOVE_STEPS)[number];

const qidField = z.string({ error: 'qid is required' }).trim().min(1, 'qid is required').max(64, 'qid is too long');
const revField = z.string({ error: 'expectRev is required' }).trim().min(1, 'expectRev is required').max(64, 'expectRev is too long');

/** POST /dj/queue/move. */
export const queueMoveBodySchema = z.object({
  qid: qidField,
  to: z.union([
    z.enum(QUEUE_MOVE_STEPS),
    z.number().int().min(0, 'to must be 0 or more'),
  ], { error: "to must be 'next', 'up', 'down' or an index" }),
  expectRev: revField,
});
export type QueueMoveBody = z.infer<typeof queueMoveBodySchema>;

/** POST /dj/queue/clear. */
export const queueClearBodySchema = z.object({
  expectRev: revField,
});
export type QueueClearBody = z.infer<typeof queueClearBodySchema>;

/** Why an edit changed nothing (the `reason` of its refusal).
 *
 *   * `queue-changed`: the queue is not the one `expectRev` was read from.
 *     The answer carries the order now.
 *   * `not-queued`: no upcoming row has that qid (it aired or was removed).
 *   * `committed`: the row has left the mixer's queue on its way to air, or
 *     the move would put a row ahead of one that has. Nothing goes ahead of it.
 *   * `break-armed`: a pause-and-talk break is queued in the mixer ahead of the
 *     row, and the break cannot be taken back with it.
 *   * `ai-pick`: in Auto, the AI's own picks keep their places; the operator's
 *     rows and listener requests move around them.
 *   * `out-of-range`: up from the top, down from the bottom, or an index past
 *     the end.
 *   * `mixer-busy`: the station was handing a track to the mixer for longer
 *     than an edit waits. Nothing moved; try again.
 */
export const QUEUE_EDIT_REFUSALS = [
  'queue-changed', 'not-queued', 'committed', 'break-armed', 'ai-pick', 'out-of-range', 'mixer-busy',
] as const;
export type QueueEditRefusal = (typeof QUEUE_EDIT_REFUSALS)[number];

/** Why Clear upcoming left a row in place. `break-armed`: a pause-and-talk
 *  break is in the mixer ahead of it, and its silence cannot be taken back. */
export const QUEUE_CLEAR_KEPT_REASONS = ['committed', 'listener-request', 'mixer-refused', 'break-armed'] as const;
export type QueueClearKeptReason = (typeof QUEUE_CLEAR_KEPT_REASONS)[number];
