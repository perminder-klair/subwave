/** Runtime layout arithmetic only; no transcript measurement participates. */
export function presentationHeight(normal: number, available: number, progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  const eased = p * p * (3 - 2 * p);
  return normal + (available - normal) * eased;
}

/** Anchor the middle of the active line, keeping tall wrapped lines readable. */
export function lyricFollowOffset(viewportHeight: number, lineHeight: number, ratio = 1 / 3): number {
  const height = Math.max(0, viewportHeight);
  return Math.max(0, Math.min(height * ratio - lineHeight / 2, height - lineHeight));
}
