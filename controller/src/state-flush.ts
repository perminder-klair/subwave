// The saves still waiting on a debounce, written as the process exits. Each
// store coalesces its writes (0.5 s for the queue, 20 s for the audience), so
// every restart used to drop whatever changed inside that window.
//
// Synchronous, because both exits (server.ts shutdown, the station switch in
// routes/stations.ts) end in process.exit. A store with nothing pending writes
// nothing: a stop before the stores have loaded must not save empty ones.

import { queue } from './broadcast/queue.js';
import * as session from './broadcast/session.js';
import * as likes from './broadcast/likes.js';
import * as audience from './broadcast/audience.js';
import { flushCuriosityOnExit } from './skills/curiosity.js';

export function flushPendingState(): void {
  // Session before queue: queue items carry the session's host epoch, and the
  // file naming a newer epoch must not be the only one that landed.
  for (const [name, flush] of [
    ['session', session.flushOnExit],
    ['queue', () => queue.flushOnExit()],
    ['likes', likes.flushOnExit],
    ['audience', audience.flushOnExit],
    ['curiosity', flushCuriosityOnExit],
  ] as const) {
    try {
      flush();
    } catch (err) {
      console.error(`[shutdown] ${name} save failed:`, err instanceof Error ? err.message : err);
    }
  }
}
