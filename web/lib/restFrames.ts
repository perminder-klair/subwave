// The pace of a drawing that never stops but hardly moves, like a slow record.
// Drawn on every frame it keeps the whole page compositing at the screen's full
// rate, so it draws once a slot instead. The slots are cut from the frame's own
// timestamp, so every such drawing on a page lands in the same frame, and the
// frames between are free. Two of them on clocks of their own would alternate
// and fill every frame again.

export const REST_FPS = 30;

/** Which slot a frame falls in. Draw when it differs from the last one drawn. */
export const restSlot = (now: number): number => Math.floor((now * REST_FPS) / 1000);
