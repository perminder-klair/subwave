// The enforcement layer around one plugin instance. Everything the station
// relies on but a plugin author could get wrong is applied here, once:
//
//   - ids are decoded on the way in and namespaced on the way out (ids.ts)
//   - every answer is normalised into the full Subsonic shape (normalize.ts)
//   - every op has a timeout, so a hung backend cannot stall a request forever
//   - streams and art pass the media guard (media.ts)
//   - optional ops degrade: a read the plugin lacks answers empty, a write it
//     lacks throws UnsupportedError, which the handlers turn into a Subsonic
//     error the controller already handles
//
// The router's op timeout sits under the controller's own 30s per-request cap
// (NAVIDROME_TIMEOUT_MS), so a slow backend surfaces as a router error the
// controller can log, rather than as the controller giving up first.

import { envInt } from '../env.js';
import type { AlbumListType, PlaylistPatch, SourceLogger, SourcePlugin } from '../sdk/types.js';
import type { IdCodec } from './ids.js';
import { resolveArt, resolveStream } from './media.js';
import {
  list,
  normAlbum,
  normArtist,
  normArtistInfo,
  normGenre,
  normLyrics,
  normPlaylist,
  normSong,
} from './normalize.js';
import { UnsupportedError, type Capabilities, type HostSource, type SubAlbum } from './types.js';

const OP_TIMEOUT_MS = envInt('ROUTER_OP_TIMEOUT_MS', 25_000);
const STARRED_TTL_MS = 30_000;
/** Calls one album page may take to fill. Reached only by a backend that answers a few rows at a time. */
const MAX_PAGE_CALLS = 100;
const WARN_WINDOW_MS = 60_000;

export interface WrapOptions {
  name: string;
  label: string;
  codec: IdCodec;
  log: SourceLogger;
  rawIds?: boolean;
  opTimeoutMs?: number;
}

// A plugin with no `sonicSimilar` op may still claim the extension through the
// older `capabilities.sonicSimilarity` flag, served by `similarSongs` (the
// mock does). The op wins when both are present.
const legacySonic = (plugin: SourcePlugin) =>
  typeof plugin.sonicSimilar !== 'function' && Boolean(plugin.capabilities?.sonicSimilarity) && typeof plugin.similarSongs === 'function';

function introspect(plugin: SourcePlugin): Capabilities {
  const has = (op: keyof SourcePlugin) => typeof plugin[op] === 'function';
  return {
    sonicSimilarity: has('sonicSimilar') || legacySonic(plugin),
    artists: has('artists'),
    artistInfo: has('artistInfo'),
    similarSongs: has('similarSongs'),
    topSongs: has('topSongs'),
    lyrics: has('lyrics'),
    stars: has('starred'),
    playlists: has('playlists'),
    scrobble: has('scrobble'),
    scanStatus: has('scanStatus'),
    stats: has('stats'),
  };
}

export function wrapPlugin(plugin: SourcePlugin, opts: WrapOptions): HostSource {
  const { name, codec, log } = opts;
  const timeoutMs = opts.opTimeoutMs ?? OP_TIMEOUT_MS;
  const caps = introspect(plugin);

  // One malformed row per page is common on a real library; one log line per
  // distinct problem per minute is enough to find it.
  const lastWarned = new Map<string, number>();
  const warn = (message: string) => {
    const now = Date.now();
    if ((lastWarned.get(message) ?? 0) > now - WARN_WINDOW_MS) return;
    lastWarned.set(message, now);
    log.warn(message);
  };

  async function timed<T>(op: string, run: () => Promise<T> | T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(run),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${name}.${op} timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const song = (raw: unknown) => normSong(raw, codec, warn);
  const album = (raw: unknown) => normAlbum(raw, codec, warn);
  const artist = (raw: unknown) => normArtist(raw, codec, warn);
  const playlist = (raw: unknown) => normPlaylist(raw, codec, warn);

  // Ids from the caller that this source cannot own are dropped, with a note:
  // the caller asked for something it is not getting.
  function natives(op: string, ids: string[]): string[] {
    const out: string[] = [];
    for (const id of ids) {
      const native = codec.decode(id);
      if (native !== undefined) out.push(native);
    }
    if (out.length !== ids.length) warn(`${op}: ignored ${ids.length - out.length} id(s) that are not ${name}'s`);
    return out;
  }

  function require<K extends keyof SourcePlugin>(op: K): NonNullable<SourcePlugin[K]> {
    const fn = plugin[op];
    if (typeof fn !== 'function') throw new UnsupportedError(name, String(op));
    return (fn as (...a: unknown[]) => unknown).bind(plugin) as NonNullable<SourcePlugin[K]>;
  }

  // Nearly every read asks for the favourites, to mark the songs it returns.
  // So readers share one backend call, a failure is remembered as long as an
  // answer is, and a star drops both: before the write, and after it, because
  // a read that began in between saw the old list (`starredGen`).
  let starredCache: { at: number; map: Map<string, string> } | null = null;
  let starredFailure: { at: number; error: unknown } | null = null;
  let starredRead: Promise<Map<string, string>> | null = null;
  let starredGen = 0;

  function forgetStarred(): void {
    starredGen++;
    starredCache = null;
    starredFailure = null;
    starredRead = null;
  }

  async function starredMap(): Promise<Map<string, string>> {
    if (!plugin.starred) return new Map();
    if (starredCache && Date.now() - starredCache.at < STARRED_TTL_MS) return starredCache.map;
    if (starredFailure && Date.now() - starredFailure.at < STARRED_TTL_MS) throw starredFailure.error;
    if (starredRead) return starredRead;
    const gen = starredGen;
    const read = readStarred();
    starredRead = read;
    try {
      const map = await read;
      if (gen === starredGen) {
        starredCache = { at: Date.now(), map };
        starredFailure = null;
      }
      return map;
    } catch (error) {
      if (gen === starredGen) starredFailure = { at: Date.now(), error };
      throw error;
    } finally {
      if (starredRead === read) starredRead = null;
    }
  }

  async function readStarred(): Promise<Map<string, string>> {
    const raw = await timed('starred', () => plugin.starred!());
    const entries = raw instanceof Map ? [...raw.entries()] : Object.entries(raw ?? {});
    const map = new Map<string, string>();
    for (const [native, at] of entries) {
      const id = codec.encode(String(native));
      if (!id) continue;
      const d = new Date(String(at));
      map.set(id, Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString());
    }
    return map;
  }

  async function writeStars(op: 'star' | 'unstar', ids: string[]): Promise<void> {
    const fn = require(op);
    const own = natives(op, ids);
    if (!own.length) return;
    forgetStarred();
    try {
      await timed(op, () => fn(own));
    } finally {
      forgetStarred();
    }
  }

  // A page shorter than `size` means "that was the last one" to whoever pages:
  // the controller's library walk stops there and prunes what it did not see.
  // The plugin's page can be short for other reasons (a row dropped for its id,
  // a backend that caps its page size), so a page is filled before it is
  // returned. Offsets count the plugin's rows, so after a dropped row the next
  // page repeats an album rather than skipping one. Each call asks for a whole
  // page and the surplus is trimmed (the next page starts at or before it):
  // asking for only what is missing crawls through a run of unusable rows.
  async function albumPage(type: AlbumListType, size: number, offset: number): Promise<SubAlbum[]> {
    const out = new Map<string, SubAlbum>();
    let at = offset;
    let firstRows: string | undefined;
    for (let calls = 0; out.size < size; calls++) {
      // Failing beats a short page, which would read as the end of the library.
      if (calls >= MAX_PAGE_CALLS) throw new Error(`${name}.albumList gave ${out.size} of ${size} albums in ${calls} calls`);
      const raw: unknown = await plugin.albumList(type, size, at);
      if (!Array.isArray(raw) || !raw.length) break;
      // The first page over again: a plugin that ignores `offset`. A page that
      // only brings nothing new is not that (an album listed once per artist
      // repeats), and stopping there would end the walk early.
      const rows = JSON.stringify(raw.map((a) => a?.id));
      if (rows === firstRows) break;
      firstRows ??= rows;
      at += raw.length;
      for (const a of list(raw, album)) if (!out.has(a.id)) out.set(a.id, a);
    }
    return [...out.values()].slice(0, size);
  }

  const source: HostSource = {
    name,
    label: opts.label,
    capabilities: caps,
    rawIds: opts.rawIds ?? false,
    owns: (id) => codec.owns(id),

    async song(id) {
      const native = codec.decode(id);
      if (native === undefined) return undefined;
      return song(await timed('song', () => plugin.song(native)));
    },

    async album(id) {
      const native = codec.decode(id);
      if (native === undefined) return undefined;
      const hit = await timed('album', () => plugin.album(native));
      const a = hit && album(hit.album);
      if (!a) return undefined;
      const songs = list(hit.songs, song);
      // The album object's counts are derived when the plugin did not send them.
      if (!a.songCount) a.songCount = songs.length;
      if (!a.duration) a.duration = songs.reduce((n, s) => n + s.duration, 0);
      return { album: a, songs };
    },

    async artist(id) {
      const native = codec.decode(id);
      if (native === undefined) return undefined;
      const hit = await timed('artist', () => plugin.artist(native));
      const a = hit && artist(hit.artist);
      if (!a) return undefined;
      const albums = list(hit.albums, album);
      if (!a.albumCount) a.albumCount = albums.length;
      return { artist: a, albums };
    },

    async artists() {
      if (!plugin.artists) throw new UnsupportedError(name, 'artists');
      return list(await timed('artists', () => plugin.artists!()), artist);
    },

    async artistInfo(id, count) {
      const native = codec.decode(id);
      if (native === undefined || !plugin.artistInfo) return undefined;
      return normArtistInfo(await timed('artistInfo', () => plugin.artistInfo!(native, count)), codec, warn);
    },

    async genres() {
      const genres = list(await timed('genres', () => plugin.genres()), normGenre);
      return genres.sort((a, b) => a.value.localeCompare(b.value));
    },

    async albumList(type, size, offset) {
      // A random page has no next one, so there is nothing to fill it from.
      if (type === 'random') return list(await timed('albumList', () => plugin.albumList(type, size, offset)), album);
      return timed('albumList', () => albumPage(type, size, offset));
    },

    async songsByGenre(genre, count, offset) {
      return list(await timed('songsByGenre', () => plugin.songsByGenre(genre, count, offset)), song);
    },

    async randomSongs(size, filter) {
      return list(await timed('randomSongs', () => plugin.randomSongs(size, filter)), song);
    },

    async search(query, limits) {
      const hit = await timed('search', () => plugin.search(query, limits));
      return {
        artists: list(hit?.artists, artist),
        albums: list(hit?.albums, album),
        songs: list(hit?.songs, song),
      };
    },

    async similarSongs(id, count) {
      const native = codec.decode(id);
      if (native === undefined || !plugin.similarSongs) return [];
      return list(await timed('similarSongs', () => plugin.similarSongs!(native, count)), song);
    },

    async sonicSimilar(id, count) {
      const native = codec.decode(id);
      if (native === undefined) return [];
      if (plugin.sonicSimilar) return list(await timed('sonicSimilar', () => plugin.sonicSimilar!(native, count)), song);
      if (legacySonic(plugin)) return list(await timed('similarSongs', () => plugin.similarSongs!(native, count)), song);
      return [];
    },

    async topSongs(artistName, count) {
      if (!plugin.topSongs) return [];
      return list(await timed('topSongs', () => plugin.topSongs!(artistName, count)), song);
    },

    starred: starredMap,

    async starredSongs() {
      // Here the favourites are the answer, not decoration, so a remembered
      // failure is tried again rather than repeated.
      starredFailure = null;
      if (!plugin.starredSongs) {
        if (!plugin.starred) return [];
        // A source that knows its starred ids but has no listing op still
        // answers getStarred2: resolve each id.
        const ids = [...(await starredMap()).keys()];
        const songs = await Promise.all(ids.map((id) => source.song(id).catch(() => undefined)));
        return songs.filter((s) => s !== undefined);
      }
      return list(await timed('starredSongs', () => plugin.starredSongs!()), song);
    },

    star: (ids) => writeStars('star', ids),
    unstar: (ids) => writeStars('unstar', ids),

    async playlists() {
      if (!plugin.playlists) return [];
      return list(await timed('playlists', () => plugin.playlists!()), playlist);
    },

    async playlist(id) {
      const native = codec.decode(id);
      if (native === undefined || !plugin.playlist) return undefined;
      return playlist(await timed('playlist', () => plugin.playlist!(native)));
    },

    async createPlaylist(name_, songIds) {
      const fn = require('createPlaylist');
      const created = playlist(await timed('createPlaylist', () => fn(name_, natives('createPlaylist', songIds))));
      if (!created) throw new Error(`${name} created a playlist it could not describe`);
      return created;
    },

    async overwritePlaylist(id, name_, songIds) {
      const fn = require('overwritePlaylist');
      const native = codec.decode(id);
      if (native === undefined) return undefined;
      return playlist(await timed('overwritePlaylist', () => fn(native, name_, natives('overwritePlaylist', songIds))));
    },

    async updatePlaylist(id, patch: PlaylistPatch) {
      const fn = require('updatePlaylist');
      const native = codec.decode(id);
      if (native === undefined) return undefined;
      const addIds = patch.addIds ? natives('updatePlaylist', patch.addIds) : undefined;
      return playlist(await timed('updatePlaylist', () => fn(native, { ...patch, addIds })));
    },

    async deletePlaylist(id) {
      const fn = require('deletePlaylist');
      const native = codec.decode(id);
      if (native === undefined) return false;
      return Boolean(await timed('deletePlaylist', () => fn(native)));
    },

    async stream(id, range) {
      const native = codec.decode(id);
      if (native === undefined) return undefined;
      const result = await timed('stream', () => plugin.stream(native, { range }));
      return result ? resolveStream(result, range) : undefined;
    },

    async coverArt(id, size) {
      const native = codec.decode(id);
      if (native === undefined) return undefined;
      const result = await timed('coverArt', () => plugin.coverArt(native, size));
      return result ? resolveArt(result) : undefined;
    },

    async lyrics(id) {
      const native = codec.decode(id);
      if (native === undefined) return undefined;
      if (!plugin.lyrics) return (await source.song(id)) ? null : undefined;
      return normLyrics(await timed('lyrics', () => plugin.lyrics!(native)));
    },

    async scrobble(id, o) {
      const native = codec.decode(id);
      // A scrobble is a courtesy signal; a source without one simply does not
      // record plays, the same as a Subsonic server with scrobbling off.
      if (native === undefined || !plugin.scrobble) return;
      await timed('scrobble', () => plugin.scrobble!(native, o));
    },

    async scanStatus() {
      if (!plugin.scanStatus) return null;
      const s = await timed('scanStatus', () => plugin.scanStatus!());
      // A backend that does not report a song total leaves `count` out. 0 would
      // read as "the library is empty" to the controller, which compares this
      // count against a baseline to see new arrivals (tag-schedule.ts).
      const n = Number(s?.count);
      const count = s?.count != null && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
      return { scanning: Boolean(s?.scanning), ...(count !== undefined ? { count } : {}) };
    },

    async stats() {
      if (!plugin.stats) throw new UnsupportedError(name, 'stats');
      const s = await timed('stats', () => plugin.stats!());
      const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
      return { artists: n(s?.artists), albums: n(s?.albums), songs: n(s?.songs), genres: n(s?.genres) };
    },

    async close() {
      try {
        await plugin.close?.();
      } catch (err) {
        log.warn(`close failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
  return source;
}

