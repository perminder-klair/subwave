// Show -> Navidrome playlist anchor resolver. A show's pinned playlists
// (show.playlistIds) union, identity-deduped, is its candidate pool, shared by the
// pool picker, the DJ agent's tools and the LLM-free fallback. getPlaylist already
// drops station-archive entries, so this is only union + dedupe.

import * as playlistStore from './playlists.js';
import * as db from './library-db.js';
import { trackKey } from './recency.js';

export type PlaylistPool = {
  ids: Set<string>; // SURVIVING ids only, so a rip collapsed by the identity
                    // dedupe is absent from the strict lock set (warned below).
  tracks: any[];     // deduped Subsonic song objects
  names: string[];   // resolved playlist names, for logging / debug
};

// Keeps the first occurrence of each id or normalised title|artist identity;
// entries without an id are dropped. Pure, the unit-test seam.
export function mergePlaylistTracks(lists: any[][]): any[] {
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const out: any[] = [];
  for (const list of lists) {
    for (const t of list || []) {
      const id = t?.id;
      if (!id || seenIds.has(id)) continue;
      const key = t?.title ? trackKey(t) : '';
      if (key && seenKeys.has(key)) continue;
      seenIds.add(id);
      if (key) seenKeys.add(key);
      out.push(t);
    }
  }
  return out;
}

// Same 30-min horizon the pool picker uses for its other Subsonic sources.
const CACHE_TTL_MS = 30 * 60 * 1000;
const cache = new Map<string, { val: any[]; at: number }>();
let cacheGeneration = 0;

// A playlist ID may survive an upgrade while every member's song ID changes.
export function clearPlaylistCache(): void {
  cacheGeneration++;
  cache.clear();
}

async function memoFetch(key: string, fn: () => Promise<any[]>): Promise<any[]> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.val;
  const generation = cacheGeneration;
  const val = await fn();
  if (generation === cacheGeneration) cache.set(key, { val, at: Date.now() });
  return val;
}

// null when the show pins none. A missing/deleted/empty id contributes nothing
// rather than throwing, so a stale anchor degrades instead of stranding the stream.
export async function resolveShowPlaylistPool(show: any, { includeBlocked = false }: { includeBlocked?: boolean } = {}): Promise<PlaylistPool | null> {
  const ids = Array.isArray(show?.playlistIds) ? show.playlistIds.filter(Boolean) : [];
  if (!ids.length) return null;

  // ids -> names for the log line; a failure drops the names, never the tracks.
  let index: any[] = [];
  try {
    index = await memoFetch('playlists-index', () => playlistStore.getPlaylists());
  } catch {}

  const lists: any[][] = [];
  const names: string[] = [];
  for (const id of ids) {
    try {
      const key = includeBlocked ? `playlist-raw:${id}` : `playlist:${id}`;
      const songs = await memoFetch(key, () => playlistStore.getPlaylist(id, { includeBlocked }));
      lists.push(songs || []);
      const meta = index.find((p: any) => p.id === id);
      if (meta?.name) names.push(meta.name);
    } catch (err) {
      // Degrade but say so: a silent stale id turns a strict playlist show into
      // an unanchored one.
      console.warn(`[show-playlist] anchor playlist ${id} failed to resolve: ${(err as Error)?.message}`);
    }
  }

  const tracks = mergePlaylistTracks(lists);
  if (!tracks.length) return null;
  // The identity dedupe shrinks the strict lock set below what the operator sees
  // in Navidrome, so say so. An id repeated across two pinned playlists is a
  // union, not a collapse.
  const distinctIds = new Set<string>();
  for (const list of lists) {
    for (const t of list || []) if (t?.id) distinctIds.add(t.id);
  }
  const collapsed = distinctIds.size - tracks.length;
  if (collapsed > 0) {
    const where = names.length ? names.join(', ') : `${ids.length} playlist(s)`;
    console.warn(`[show-playlist] ${collapsed} duplicate rip(s) in ${where} collapsed by title/artist — one id per song reaches the pick paths, so the show has ${tracks.length} playable entries, not ${distinctIds.size}.`);
  }
  return { ids: new Set<string>(tracks.map((t: any) => t.id)), tracks, names };
}

// Everything a playlist holds, for the two readers that keep its tracks off air.
// Under its own key: the filtered fetch drops never-play tracks, a rule's own
// members among them, and a station playlist's tracks the library does not vouch
// for yet, which the server may still serve.
function wholePlaylist(id: string): Promise<any[]> {
  return memoFetch(`playlist-raw:${id}`, () => playlistStore.getPlaylist(id, { includeBlocked: true }));
}

// Per-playlist member-id sets for the blocklist's `playlist` rules, which hold
// them in module state so matchOf stays synchronous. A failed id is absent from
// the map rather than fatal.
export async function resolvePlaylistMemberSets(ids: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const id of [...new Set(ids.filter(Boolean))]) {
    try {
      const songs = await wholePlaylist(id);
      out.set(id, new Set((songs || []).map((t: any) => t?.id).filter(Boolean)));
    } catch (err) {
      console.warn(`[show-playlist] rule playlist ${id} failed to resolve: ${(err as Error)?.message}`);
    }
  }
  return out;
}

// Two sources, one set, so every pick path that already honours an excluded
// playlist (agent tools, pool picker, coast, journeys, episodes, playlist
// order) also honours an excluded album KIND (Library → Era, e.g. 'dj-mix').
// Track ids to suppress before the LLM sees the pool; null when none are excluded.
export async function resolveExcludedPlaylistIds(show: any, { includeBlocked = false }: { includeBlocked?: boolean } = {}): Promise<Set<string> | null> {
  const ids = Array.isArray(show?.excludedPlaylistIds) ? show.excludedPlaylistIds.filter(Boolean) : [];
  const kinds = Array.isArray(show?.excludedAlbumKinds) ? show.excludedAlbumKinds.filter(Boolean) : [];
  if (!ids.length && !kinds.length) return null;

  const blocked = kinds.length ? excludedKindIds(kinds) : new Set<string>();
  for (const id of ids) {
    try {
      const key = includeBlocked ? `playlist-raw:${id}` : `playlist:${id}`;
      const songs = await memoFetch(key, () => playlistStore.getPlaylist(id, { includeBlocked }));
      for (const t of songs || []) {
        if (t?.id) blocked.add(t.id);
      }
    } catch (err) {
      console.warn(`[show-playlist] excluded playlist ${id} failed to resolve: ${(err as Error)?.message}`);
    }
  }
  return blocked.size ? blocked : null;
}

// A library-db failure costs the kind exclusion, never the pick.
function excludedKindIds(kinds: string[]): Set<string> {
  try {
    return db.albumKindTrackIds(kinds);
  } catch (err) {
    console.warn(`[show-playlist] excluded album kinds failed to resolve: ${(err as Error)?.message}`);
    return new Set();
  }
}
