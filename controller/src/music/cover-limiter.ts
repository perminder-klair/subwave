// The one limiter every cover-art request to the music server goes through
// (the /cover/:id proxy and its placeholder fingerprint).
//
// Why: the admin Library page asks for a page of thumbnails at once, and
// Navidrome, asked for ~120 covers concurrently, answers some ids that have
// art with its no-art placeholder or an error document. Measured on one
// library, 120 requests each time on ids not asked before: all at once, 33 of
// 120 answers said "no art" and 11 of those were real images asked again
// alone; at 4 in flight, 0 false answers (wall 2.9 s, p95 220 ms); at 8,
// 0 false answers too, but each request took twice as long (p95 430 ms) for
// no faster burst (3.2 s). Hence 4.
//
// FIFO, so the thumbnails fill in page order. A request still waiting after
// COVER_QUEUE_DEADLINE_MS is answered 503 by the route rather than left
// hanging; the browser asks again on its next render.

import { createFifoLimiter } from '../util/fifo-limiter.js';

export const COVER_MAX_IN_FLIGHT = 4;
export const COVER_QUEUE_DEADLINE_MS = 10_000;

// Tests shorten the deadline to reach the 503 without waiting 10 s.
let queueDeadlineMs = COVER_QUEUE_DEADLINE_MS;

export function _setCoverQueueDeadlineForTests(ms: number | null): void {
  queueDeadlineMs = ms ?? COVER_QUEUE_DEADLINE_MS;
}

export const coverLimiter = createFifoLimiter({
  max: COVER_MAX_IN_FLIGHT,
  queueTimeoutMs: () => queueDeadlineMs,
});
