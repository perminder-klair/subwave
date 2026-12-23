// Every playlist the station can use, whichever place it lives in: the music
// server's (music/subsonic.ts) or the station's own (music/station-playlists.ts).
// The id says which, so a caller never asks. Read and write playlists through
// here; subsonic.ts's playlist calls are the server half alone, and the one
// caller that wants only those is id-rotation.ts, which checks the SERVER's ids.
//
// A station playlist answers the same rows a server's does, so shows, the picker,
// the blocklist, the queue and the coast need nothing for it.

import * as subsonic from './subsonic.js';
import * as store from './station-playlists.js';
import type { PlaylistItem } from './station-playlists.js';
import * as library from './library.js';
import * as db from './library-db.js';
import * as blocklist from './blocklist.js';
import { heldIds, servedFilter } from './held-rows.js';
import { matchByMetadata, type TrackIdentityRow } from './source-switch.js';
import { isStationPlaylistId, type PlaylistStore } from '../schemas/playlist.js';
import { currentSelection, routerServing } from '../setup/music-source.js';
import { mapPool } from '../util/async-pool.js';

export { isStationPlaylistId };

/** The same "no such playlist" a server answers, so subsonic.isNotFound reads both. */
function notFound(): Error {
  return Object.assign(new Error('Playlist not found'), { subsonicCode: 70 });
}

// --- where a new playlist goes ----------------------------------------------------

export interface PlaylistStores {
  /** The music source can hold playlists. */
  server: boolean;
  /** Where a playlist is saved when the caller names no place. */
  default: PlaylistStore;
}

/**
 * The server, as it always was, unless it cannot hold playlists at all or the
 * station plays several libraries as one: a set there is routinely a mix, and
 * one server's playlist only keeps its own tracks.
 *
 * A router that does not answer reads as "can": the write itself then says so,
 * and a caller that named no place falls back to the station (createPlaylist).
 */
export async function playlistStores(): Promise<PlaylistStores> {
  if (currentSelection().mode !== 'router') return { server: true, default: 'server' };
  const serving = await routerServing().catch(() => null);
  if (!serving) return { server: true, default: 'server' };
  return { server: serving.playlists, default: serving.playlists && serving.sources < 2 ? 'server' : 'station' };
}

// --- reading ------------------------------------------------------------------------

/**
 * What each item is now. A track with a library row airs as that row. One without
 * is the walk's business: added since the last finished walk (or before any walk
 * at all), it airs on what was stored beside it; not found by one, it is missing.
 * A row the source does not serve now (held-rows.ts) is missing too, until it does.
 */
async function resolveItems(items: readonly PlaylistItem[]): Promise<Array<Record<string, unknown> & { id: string; missing: boolean }>> {
  await library.load();
  const rows = new Map(library.rowsByIds(items.map((t) => t.trackId)).map((r) => [r.id as string, r]));
  const served = servedFilter();
  return items.map((t) => {
    const row = rows.get(t.trackId);
    const missing = (!row && t.gone) || (served !== null && !served(t.trackId));
    // `duration` is what a Subsonic row calls it, and what the queue reads.
    if (row) return { ...row, duration: row.durationSec ?? t.durationSec, missing };
    return { id: t.trackId, title: t.title, artist: t.artist, album: t.album, duration: t.durationSec, durationSec: t.durationSec, missing };
  });
}

/** Both places' playlists. Throws when the server does not answer: a short list would read as "those playlists are gone". */
export async function getPlaylists(opts: { signal?: AbortSignal } = {}): Promise<any[]> {
  await store.load();
  const server = await subsonic.getPlaylists(opts);
  const own = store.list().map((p) => ({
    id: p.id, name: p.name, comment: p.comment, owner: '', public: true,
    songCount: p.songCount, duration: Math.round(p.durationSec), created: p.createdAt, changed: p.changedAt,
  }));
  return [...own, ...(Array.isArray(server) ? server : [])];
}

/**
 * The tracks a playlist can air now, in order. `includeBlocked` is for a reader
 * that keeps tracks OFF air (a never-play rule, a show's exclusion): it answers
 * everything the playlist holds, missing tracks too. Missing only says the
 * library does not vouch for the id yet: right after a source is added every
 * track is, while the server goes on serving it, and a rule read through that
 * filter would block nothing.
 */
export async function getPlaylist(id: string, opts: { signal?: AbortSignal; includeBlocked?: boolean } = {}): Promise<any[]> {
  if (!isStationPlaylistId(id)) return subsonic.getPlaylist(id, opts);
  await store.load();
  const p = store.get(id);
  if (!p) throw notFound();
  const items = await resolveItems(p.items);
  const songs = (opts.includeBlocked ? items : items.filter((s) => !s.missing)).map(({ missing: _, ...song }) => song);
  return opts.includeBlocked ? songs : blocklist.rejectBlocked(songs);
}

/** A playlist as the editor shows it: whole. A missing track stays, flagged, because the editor saves back this list. */
export async function getPlaylistDetail(id: string): Promise<{ name: string; comment: string; public: boolean; songs: any[] }> {
  if (!isStationPlaylistId(id)) return subsonic.getPlaylistDetail(id);
  await store.load();
  const p = store.get(id);
  if (!p) throw notFound();
  return { name: p.name, comment: p.comment, public: true, songs: await resolveItems(p.items) };
}

// --- writing ------------------------------------------------------------------------

/**
 * The items for a list of track ids, in order. The library describes most; a
 * track it lost keeps what the store already said about it, and one it has never
 * seen (added before a walk) is asked of the server. An id nobody knows is left
 * out, which `missingFromPlaylist` then reports. A server that does not answer
 * throws, so an outage never drops a track.
 */
async function itemsFor(trackIds: readonly string[]): Promise<PlaylistItem[]> {
  await library.load();
  const now = new Date().toISOString();
  const known = store.knownItems(trackIds);
  const rows = new Map(library.rowsByIds(trackIds).map((r) => [r.id as string, r]));
  const strangers = [...new Set(trackIds)].filter((id) => !rows.has(id) && !known.has(id));
  const asked = new Map<string, any>();
  await mapPool(strangers, 4, async (id: string) => {
    try {
      const song = await subsonic.getSong(id);
      if (song) asked.set(id, song);
    } catch (err) {
      if (!subsonic.isNotFound(err)) throw err;
    }
  });
  const out: PlaylistItem[] = [];
  for (const id of trackIds) {
    const seen = known.get(id);
    const s = rows.get(id) ?? asked.get(id);
    if (!s && !seen) continue;
    out.push({
      trackId: id,
      title: s?.title ?? seen?.title ?? null,
      artist: s?.artist ?? seen?.artist ?? null,
      album: s?.album ?? seen?.album ?? null,
      durationSec: s?.durationSec ?? s?.duration ?? seen?.durationSec ?? null,
      addedAt: seen?.addedAt ?? now,
      gone: seen?.gone ?? false,
    });
  }
  return out;
}

/**
 * Create a playlist, or replace the tracks of the one `playlistId` names. With no
 * `store`, playlistStores() decides, and a server that then refuses the write
 * leaves it to the station; a caller that asked for the server gets the refusal.
 */
export async function createPlaylist(
  name: string,
  songIds: string[] = [],
  opts: { playlistId?: string; store?: PlaylistStore } = {},
): Promise<any> {
  if (opts.playlistId) {
    if (!isStationPlaylistId(opts.playlistId)) return subsonic.createPlaylist(name, songIds, { playlistId: opts.playlistId });
    await store.load();
    if (!store.replaceItems(opts.playlistId, await itemsFor(songIds))) throw notFound();
    return { id: opts.playlistId, name };
  }
  if ((opts.store ?? (await playlistStores()).default) === 'server') {
    try {
      return await subsonic.createPlaylist(name, songIds);
    } catch (err) {
      if (opts.store || !subsonic.playlistRefusal(err, 'save')) throw err;
    }
  }
  await store.load();
  return { id: store.create(name, await itemsFor(songIds)), name };
}

export async function addToPlaylist(id: string, songIds: string[]): Promise<void> {
  if (!isStationPlaylistId(id)) { await subsonic.addToPlaylist(id, songIds); return; }
  await store.load();
  if (!store.appendItems(id, await itemsFor(songIds))) throw notFound();
}

export async function missingFromPlaylist(id: string, songIds: string[]): Promise<Set<string> | null> {
  if (!isStationPlaylistId(id)) return subsonic.missingFromPlaylist(id, songIds);
  await store.load();
  const p = store.get(id);
  if (!p) return null;
  const held = new Set(p.items.map((t) => t.trackId));
  return new Set(songIds.filter((s) => !held.has(s)));
}

export async function removeFromPlaylist(id: string, indexes: number[]): Promise<void> {
  if (!isStationPlaylistId(id)) return subsonic.removeFromPlaylist(id, indexes);
  await store.load();
  if (!store.removeAt(id, indexes)) throw notFound();
}

/** `public` is a server's idea; a station playlist has one owner, the station. */
export async function updatePlaylistMeta(id: string, meta: { name?: string; comment?: string; public?: boolean }): Promise<void> {
  if (!isStationPlaylistId(id)) return subsonic.updatePlaylistMeta(id, meta);
  await store.load();
  if (!store.updateMeta(id, meta)) throw notFound();
}

export async function deletePlaylist(id: string): Promise<void> {
  if (!isStationPlaylistId(id)) return subsonic.deletePlaylist(id);
  await store.load();
  if (!store.remove(id)) throw notFound();
}

// --- keeping up with the library ------------------------------------------------------

/** Follow the ids an adoption moved (id-rotation.ts applyRotation, beside the likes and the blocklist). */
export async function remapTrackIds(map: ReadonlyMap<string, string>): Promise<number> {
  await store.load();
  return store.remapTrackIds(map);
}

/**
 * After a finished walk: which playlist tracks the library still has. One it lost
 * is matched to the same recording under another id by the source switch's own
 * strict rule, and flagged missing when there is none. Flagged, never removed: the
 * file may come back, or the station may switch back. `walkStartedAt` spares a
 * track added while the walk ran, which it may have passed already.
 */
export async function settleStationPlaylists(walkStartedAt: string): Promise<{ relinked: number; missing: number }> {
  await store.load();
  await library.load();
  const items = store.distinctItems();
  if (!items.length) return { relinked: 0, missing: 0 };
  const present = db.existingTrackIds(items.map((t) => t.trackId));
  const orphans = items.filter((t) => !present.has(t.trackId) && t.addedAt < walkStartedAt);
  let relinked = 0;
  let lost = orphans.map((t) => t.trackId);
  if (orphans.length) {
    const held = heldIds();
    const live = (db.requireDb().prepare('SELECT id, title, artist, album, duration_sec FROM tracks').all() as TrackIdentityRow[])
      .filter((r) => !held.has(r.id));
    const pairs = new Map(matchByMetadata(
      orphans.map((t) => ({ id: t.trackId, title: t.title, artist: t.artist, album: t.album, duration_sec: t.durationSec })),
      live,
      new Set(),
    ));
    relinked = store.remapTrackIds(pairs);
    lost = lost.filter((id) => !pairs.has(id));
  }
  store.markGone(present, false);
  store.markGone(lost, true);
  return { relinked, missing: lost.length };
}
