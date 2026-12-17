import { cachedAsync, type CachedAsync } from '../util/ttl-cache.js';
import type { DisplayLyrics } from './lyrics-display.js';

const CACHE_TTL_MS = 10 * 60_000;
const MAX_TRACKS = 256;

const entries = new Map<string, CachedAsync<DisplayLyrics | null>>();

/**
 * Lyrics are identical for every listener hearing the same airing. Coalesce
 * concurrent Navidrome reads and retain answers briefly so the listener-facing
 * UI does not turn one track change into one upstream request per browser.
 * Failures are deliberately not cached by cachedAsync().
 */
export function getDisplayLyricsCached(
  songId: string,
  load: () => Promise<DisplayLyrics | null>,
): Promise<DisplayLyrics | null> {
  let entry = entries.get(songId);
  if (entry) {
    entries.delete(songId);
    entries.set(songId, entry);
  } else {
    entry = cachedAsync(load, { ttlMs: CACHE_TTL_MS });
    entries.set(songId, entry);
    if (entries.size > MAX_TRACKS) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
  }
  return entry.get();
}
