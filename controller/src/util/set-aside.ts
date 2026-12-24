// Move a state file that would not load out of the way, so the store's next
// save lands beside the operator's data instead of over it. For a store that
// starts empty when its file cannot be read.

import { rename } from 'node:fs/promises';

/** Rename `path` to `<path>.corrupt-<ms>`; answers the new path, or null if it could not be moved. */
export async function setAsideUnreadable(path: string, tag: string, err: unknown): Promise<string | null> {
  const kept = `${path}.corrupt-${Date.now()}`;
  const why = err instanceof Error ? err.message : String(err);
  try {
    await rename(path, kept);
    console.error(`${tag} ${path} could not be read (${why}); kept as ${kept}, starting empty`);
    return kept;
  } catch (moveErr) {
    console.error(`${tag} ${path} could not be read (${why}) or set aside (${(moveErr as Error).message}); starting empty`);
    return null;
  }
}
