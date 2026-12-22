// The arithmetic behind every knob, fader and thumbwheel a skin draws
// (useDial.ts binds it to a drawn control). Steps, bounds and keys come from
// UI SDK; it ships no rotary knob, so the drag and the wheel are read here.

import { clamp, scrubTo, stepBy, stepFromKey } from '@ui-sdk/core/number';

export interface DialRange {
  /** Leave both ends out for a wheel that goes round for ever. */
  min?: number;
  max?: number;
  step: number;
  /** What an arrow key moves; `step` when left out. */
  keyStep?: number;
  /** What Page Up, Page Down and Shift with an arrow move. */
  pageStep?: number;
}

const bounds = (r: DialRange) => ({ min: r.min ?? -Infinity, max: r.max ?? Infinity });

/** On the step grid and inside the bounds. */
export const settle = (value: number, r: DialRange): number =>
  scrubTo(value, { ...bounds(r), step: r.step }).value;

export type DialAxis = 'x' | 'y';

/** The way a drag set off. It keeps that axis to its end, so a thumb's arc
 *  can't cancel the turn half way. */
export const dragAxis = (dx: number, dy: number): DialAxis => (Math.abs(dx) > Math.abs(dy) ? 'x' : 'y');

/** The unrounded value after `px` more pixels of travel (right or up is more).
 *  Clamped as it goes: a drag that overshoots an end turns back at once
 *  instead of first working off the overshoot. */
export const dragBy = (exact: number, px: number, pxPerStep: number, r: DialRange): number => {
  const { min, max } = bounds(r);
  return clamp(exact + (px / pxPerStep) * r.step, min, max);
};

interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
}

// Firefox reports a mouse wheel in lines, three to a notch; Chrome and Safari
// in pixels, about a hundred.
const LINE_PX = 33;
const PAGE_PX = 400;

/** How far a wheel event turns a dial, in pixels: away from you, or right, is
 *  more. Shift makes a plain wheel report sideways, so there it still reads as
 *  up and down. */
export function wheelTravel(e: WheelLike): number {
  const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1;
  const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
  const px = sideways ? (e.shiftKey ? -e.deltaX : e.deltaX) : -e.deltaY;
  // `|| 0` so a level turn is 0, never -0.
  return px * unit || 0;
}

/** Whole steps in the travel so far, and what is left over. A mouse sends one
 *  big delta a notch and a touchpad a stream of small ones; carrying the rest
 *  makes both turn the dial by distance rather than by event count. */
export function takeSteps(rest: number, travel: number, pxPerStep: number): { steps: number; rest: number } {
  // Turning back starts afresh.
  const total = rest * travel < 0 ? travel : rest + travel;
  const steps = Math.trunc(total / pxPerStep) || 0;
  return { steps, rest: total - steps * pxPerStep };
}

/** Longer than this between wheel events and it is a new gesture. A touchpad's
 *  glide leaves gaps well under it. */
export const WHEEL_GAP_MS = 220;

/** Where a key takes the dial, or null for a key that isn't the dial's. */
export function keyTo(
  value: number,
  e: Parameters<typeof stepFromKey>[0] & { ctrlKey?: boolean; metaKey?: boolean },
  r: DialRange,
): number | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const move = stepFromKey(e);
  if (!move) return null;
  const { min, max } = bounds(r);
  // A wheel that goes round for ever has no end to jump to.
  if (move.bound && !Number.isFinite(move.bound === 'min' ? min : max)) return null;
  const step = r.keyStep ?? r.step;
  return settle(stepBy(value, move, { min, max, step, largeStep: r.pageStep ?? step * 2 }), r);
}
