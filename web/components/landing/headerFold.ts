// When the site header folds its sections row away, and when it brings it back.
// The bar itself (the nameplate and the Listen button) never leaves the screen.
//
// Travel is counted since the reader last changed direction, so a slow scroll
// folds the row as surely as a flick does, and a thumb resting on the glass
// never flickers it. Bringing the row back takes a little more travel than
// folding it, since a small correction upwards is not a request for the menu.

export interface Fold {
  folded: boolean;
  y: number;
  /** Signed distance since the last change of direction; down is positive. */
  travel: number;
}

/** Above this the row is always out. */
export const FOLD_FROM = 120;
export const FOLD_TRAVEL = 24;
export const UNFOLD_TRAVEL = 40;
/** This close to the foot of the page the row comes back: the reader is done. */
export const FOOT = 48;

export const UNFOLDED: Fold = { folded: false, y: 0, travel: 0 };

/** The next state for a scroll position. `max` is the furthest the page scrolls. */
export function stepFold(prev: Fold, scrollY: number, max: number): Fold {
  // iOS reports the rubber band as positions past either end.
  const y = Math.min(Math.max(scrollY, 0), Math.max(max, 0));
  if (y <= FOLD_FROM || y >= max - FOOT) return { folded: false, y, travel: 0 };
  const dy = y - prev.y;
  if (dy === 0) return prev;
  const travel = Math.sign(dy) === Math.sign(prev.travel) ? prev.travel + dy : dy;
  const folded =
    travel >= FOLD_TRAVEL ? true : travel <= -UNFOLD_TRAVEL ? false : prev.folded;
  return { folded, y, travel };
}
