// DJ Hot Mix: what a show's `hotMix` block switches on. The one place a show
// is judged a Hot Mix show, for every reader: the planner at the pair drain
// (broadcast/queue.ts planHotMixSeam), the drain's hold (pairDrainActive), the
// grid-timing refusal (broadcast/grid-transition-policy.ts) and the mixer
// file (settings/liquidsoap.ts, liquidsoap_hotmix.txt). Pure.
//
// The block is read through the load path's own repair (schemas/show.ts
// repairHotMix), so a malformed block reads as off here exactly as it loads.
//
// Off is the default everywhere: no show carries the block until an operator
// turns it on, and with none on nothing here answers true, so the drain, the
// stamps and every state file stay as they were.

import { repairHotMix, type HotMixConfig } from '../schemas/show.js';

// The show's Hot Mix settings while it is on, else null.
export function hotMixOf(show: object | null | undefined): HotMixConfig | null {
  const hm = repairHotMix((show as { hotMix?: unknown } | null | undefined)?.hotMix);
  return hm.enabled ? hm : null;
}

// Whether the mixer should build its tempo stretch: any saved show has Hot Mix
// on. radio.liq reads the answer once, at startup (liquidsoap_hotmix.txt).
export function hotMixStretchWanted(s: { shows?: unknown } | null | undefined): boolean {
  return Array.isArray(s?.shows) && s.shows.some((show) => hotMixOf(show as object | null) != null);
}
