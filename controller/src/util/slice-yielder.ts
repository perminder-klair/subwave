// Long synchronous work in slices: between items, ask `due()`, and when the
// slice is used up, `await now()` lets the event loop run. By elapsed time, not
// by count, so an item that costs a hundred times another does not matter.
//
// Whatever was read before an await may be old after it: the caller checks
// again what must still be true.

import { setImmediate as turn } from 'node:timers/promises';

// Well under the 25 ms a hold may last: a garbage collection of ~20 ms can land
// in the same turn.
export const SLICE_MS = 5;

export interface SliceYielder { due(): boolean; now(): Promise<void> }

export function sliceYielder(sliceMs = SLICE_MS): SliceYielder {
  let from = performance.now();
  return {
    due: () => performance.now() - from >= sliceMs,
    now: async () => {
      await turn();
      from = performance.now();
    },
  };
}
