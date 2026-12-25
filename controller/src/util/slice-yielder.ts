// Long synchronous work in slices: between items, ask `due()`, and when the
// slice is used up, `await now()` lets the event loop run. By elapsed time, not
// by count, so an item that costs a hundred times another does not matter.
//
// Whatever was read before an await may be old after it: the caller checks
// again what must still be true.

import { setImmediate as turn, setTimeout as rest } from 'node:timers/promises';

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

// The reads of the whole library (the show editor's Hot Mix count, the
// bar-line job's search) take minutes the first time, on the one thread the
// picks also need: turn by turn, a pick's tools took half as long again beside
// one. So while the DJ is picking they rest after every slice. A rest, never a
// wait for the pick to end: whatever waits for a count still gets it.
// `broadcast/queue.ts` says when a pick runs. A pick's own reads use
// sliceYielder, or they would slow themselves.
export const PICK_REST_MS = 50;
let picking: () => boolean = () => false;
export function setPickProbe(probe: () => boolean): void { picking = probe; }

export function backgroundYielder(sliceMs = SLICE_MS): SliceYielder {
  let from = performance.now();
  return {
    due: () => performance.now() - from >= sliceMs,
    now: async () => {
      if (picking()) await rest(PICK_REST_MS);
      else await turn();
      from = performance.now();
    },
  };
}
