// How a Dash widget travels when the layout changes: from the box it was last
// drawn in to the box it now has (Glide.tsx plays it).

export interface Box { left: number; top: number; width: number; height: number }

const NEAR = 0.5;

/** The frames from one box to the other, or null when it did not move.
 *
 *  A new size is the real width and height at each step, never a scale, which
 *  would squash the words. The margins give back the difference, so the space it
 *  takes on the page is its new size from the first frame and nothing around it
 *  is laid out twice. */
export function glideFrames(from: Box, to: Box): [Keyframe, Keyframe] | null {
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  const dw = to.width - from.width;
  const dh = to.height - from.height;
  const sized = Math.abs(dw) > NEAR || Math.abs(dh) > NEAR;
  if (!sized && Math.abs(dx) <= NEAR && Math.abs(dy) <= NEAR) return null;
  const start: Keyframe = { transform: `translate(${dx}px, ${dy}px)` };
  const end: Keyframe = { transform: 'translate(0px, 0px)' };
  if (!sized) return [start, end];
  return [
    { ...start, width: `${from.width}px`, height: `${from.height}px`, marginRight: `${dw}px`, marginBottom: `${dh}px`, clipPath: 'inset(0px)' },
    { ...end, width: `${to.width}px`, height: `${to.height}px`, marginRight: '0px', marginBottom: '0px', clipPath: 'inset(0px)' },
  ];
}

/** Whether any of the way is on screen: a widget that starts and lands off it is
 *  put there at once. */
export function onScreen(from: Box, to: Box, viewport: number): boolean {
  return Math.min(from.top, to.top) < viewport && Math.max(from.top + from.height, to.top + to.height) > 0;
}
