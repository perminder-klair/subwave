// The Dash's fire pads, the parts with no React in them (SegmentsCard.tsx draws
// them): which skills get a pad, and how many pads show before the fold.

import type { Skill } from '../skills/shared';

// Cells before the fold: two rows of two on a phone, ten from `sm` up (two
// rows where the strip is five pads wide; SegmentsCard's header says how wide
// that is).
export const FOLD_SMALL = 4;
export const FOLD_WIDE = 10;

// The skills worth a pad: enabled, with what they need (no missing or refused
// key, which reads `ready: false`; no tool held for review), in the Skills
// page's alphabetical order.
export function firableSkills(skills: readonly Skill[] | undefined): Skill[] {
  return (skills ?? [])
    .filter((s) => s.enabled !== false && s.ready !== false && !s.toolPending)
    .sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));
}

// How many of `total` pads show before the fold, in a strip of `cap` cells
// whose first `pinned` pads (the built-in segments) never fold. Equal to
// `total` when nothing folds.
// - All of them fit in the cap: no fold.
// - Otherwise the "N more" pad takes the cap's last cell, so one pad fewer
//   shows, but never fewer than the pinned ones.
// - A fold that would hide a single pad shows it instead: the "1 more" pad
//   would only take its place.
export function shownBeforeFold(total: number, cap: number, pinned: number): number {
  if (total <= cap) return total;
  const shown = Math.max(pinned, cap - 1);
  return total - shown < 2 ? total : shown;
}
