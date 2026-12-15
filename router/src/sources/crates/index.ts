// Starter crates: Creative Commons music picked for SUB/WAVE, so a new station
// plays real tracks before its operator has connected a library of their own.
//
// A crate is one JSON file (crate.ts) listing tracks and where their audio is.
// The whole crate is the library from the first request: a track that has not
// been downloaded yet is proxied from its URL, and a verified copy is fetched
// in the background for every play after that (cache.ts). The last crate file
// that parsed is kept on disk, so a station that has played once keeps playing
// what it has downloaded with the network gone.
//
// Track ids are the crate's own, so a track that sits in two crates, or stays
// when the operator picks another crate, is one row with its tags and likes.
// Two crates giving one id to different audio is a publishing mistake: the
// first crate listed keeps the id, and the load says so.

import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineSource, type Album, type Artist, type Song, type StreamResult } from '../../sdk/index.js';
import { createAudioCache } from './cache.js';
import { parseCrate, parseCrateList, type Crate, type CrateTrack } from './crate.js';
import { timing } from './timing.js';

const DEFAULT_BASE = 'https://raw.githubusercontent.com/getsubwave/community/main/crates';
// How many of a load's notes (dropped tracks, shared ids) reach the log.
const NOTES_SHOWN = 5;

const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 20);
const lower = (s: unknown) => String(s ?? '').toLowerCase();

// Fisher-Yates: every order equally likely, unlike sorting on a random key.
function shuffle<T>(xs: readonly T[]): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function logNotes(warn: (msg: string) => void, notes: readonly string[]): void {
  for (const note of notes.slice(0, NOTES_SHOWN)) warn(note);
  if (notes.length > NOTES_SHOWN) warn(`and ${notes.length - NOTES_SHOWN} more like it`);
}

interface Library {
  songs: Map<string, Song>;
  tracks: Map<string, CrateTrack>;
  albums: Map<string, { album: Album; songs: Song[]; cover?: string }>;
  artists: Map<string, { artist: Artist; albums: Album[] }>;
  genres: Map<string, { name: string; songs: Song[]; albums: Set<string> }>;
}

/** The library of these crates, and a note for each id two of them give to different audio. */
function build(crates: Crate[]): { lib: Library; clashes: string[] } {
  const lib: Library = { songs: new Map(), tracks: new Map(), albums: new Map(), artists: new Map(), genres: new Map() };
  const clashes: string[] = [];
  const crateOf = new Map<string, string>();
  for (const crate of crates) {
    for (const t of crate.tracks) {
      const held = lib.tracks.get(t.id);
      if (held) {
        // The same audio in two crates is one track, by design; different audio under one id is not.
        if (held.sha256 !== t.sha256) clashes.push(`track id '${t.id}' is in '${crateOf.get(t.id)}' and '${crate.id}' with different audio; playing the one in '${crateOf.get(t.id)}'`);
        continue;
      }
      crateOf.set(t.id, crate.id);
      // A track with no album is a single: an album of its own, named for it.
      const albumName = t.album ?? t.title;
      const artistId = hash(`artist:${lower(t.artist)}`);
      const albumId = hash(`album:${lower(t.artist)}/${lower(albumName)}`);
      const song: Song = {
        id: t.id,
        title: t.title,
        artist: t.artist,
        artistId,
        album: albumName,
        albumId,
        coverArt: albumId,
        size: t.size,
        suffix: t.suffix,
        contentType: t.contentType,
        ...(t.track !== undefined ? { track: t.track } : {}),
        ...(t.year !== undefined ? { year: t.year } : {}),
        ...(t.genres?.length ? { genres: t.genres } : {}),
        ...(t.duration !== undefined ? { duration: Math.round(t.duration) } : {}),
      };
      lib.tracks.set(t.id, t);
      lib.songs.set(t.id, song);
      let album = lib.albums.get(albumId);
      if (!album) {
        album = { album: { id: albumId, name: albumName, artist: t.artist, artistId, coverArt: albumId, ...(t.year !== undefined ? { year: t.year } : {}) }, songs: [] };
        lib.albums.set(albumId, album);
        let artist = lib.artists.get(artistId);
        if (!artist) lib.artists.set(artistId, (artist = { artist: { id: artistId, name: t.artist }, albums: [] }));
        artist.albums.push(album.album);
      }
      album.songs.push(song);
      album.cover ??= t.cover;
      for (const g of t.genres ?? []) {
        let genre = lib.genres.get(lower(g));
        if (!genre) lib.genres.set(lower(g), (genre = { name: g, songs: [], albums: new Set() }));
        genre.songs.push(song);
        genre.albums.add(albumId);
      }
    }
  }
  for (const a of lib.albums.values()) {
    a.songs.sort((x, y) => (x.track ?? 0) - (y.track ?? 0) || x.title.localeCompare(y.title));
    a.album.songCount = a.songs.length;
    a.album.duration = a.songs.reduce((sum, s) => sum + (s.duration ?? 0), 0);
    const genres = [...new Set(a.songs.flatMap((s) => s.genres ?? []))];
    if (genres.length) a.album.genres = genres;
  }
  for (const a of lib.artists.values()) a.artist.albumCount = a.albums.length;
  return { lib, clashes };
}

function fileStream(file: string, size: number, contentType: string, range: string | undefined): StreamResult {
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start <= end && start < size) {
      return {
        status: 206,
        body: createReadStream(file, { start, end }),
        headers: { 'content-type': contentType, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' },
      };
    }
  }
  return { body: createReadStream(file), headers: { 'content-type': contentType, 'content-length': String(size), 'accept-ranges': 'bytes' } };
}

export default defineSource((ctx) => {
  const base = String(ctx.config.baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  const wanted = parseCrateList(ctx.config.crates);
  const keptDir = join(ctx.dataDir, 'crates');
  const cache = createAudioCache(join(ctx.dataDir, 'audio'), ctx.fetch, ctx.log);
  let lib: Library | null = null;
  let nextLoadAt = 0;
  let loading: Promise<Library> | null = null;
  // Before the first list: the last load's error, answered again until nextLoadAt.
  let firstLoadError: Error | null = null;
  let firstLoadFailures = 0;
  let sweepTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  // One crate: the live file, else the copy kept from the last time it parsed.
  async function loadCrate(id: string): Promise<{ crate: Crate; fresh: boolean }> {
    const url = `${base}/${id}.json`;
    const kept = join(keptDir, `${id}.json`);
    try {
      const res = await ctx.fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(res.status === 404 ? 'no such crate' : `HTTP ${res.status}`);
      const body = await res.text();
      const crate = parseCrate(JSON.parse(body), url, id);
      logNotes((note) => ctx.log.warn(`crate '${id}': dropped ${note}`), crate.dropped);
      try {
        mkdirSync(keptDir, { recursive: true });
        writeFileSync(kept, body);
      } catch (err) {
        ctx.log.warn(`could not keep crate '${id}' for offline use: ${(err as Error).message}`);
      }
      return { crate, fresh: true };
    } catch (err) {
      let held: Crate;
      try {
        held = parseCrate(JSON.parse(readFileSync(kept, 'utf8')), url, id);
      } catch {
        throw new Error(`crate '${id}' (${url}): ${(err as Error).message}`);
      }
      ctx.log.warn(`crate '${id}' could not be refreshed (${(err as Error).message}); playing the copy on disk`);
      return { crate: held, fresh: false };
    }
  }

  async function load(): Promise<Library> {
    if (wanted.invalid.length) throw new Error(`not a crate id: ${wanted.invalid.join(', ')}`);
    if (!wanted.ids.length) throw new Error('no crate chosen');
    const loaded = await Promise.all(wanted.ids.map(loadCrate));
    const { lib: built, clashes } = build(loaded.map((l) => l.crate));
    logNotes((note) => ctx.log.warn(note), clashes);
    const fresh = loaded.every((l) => l.fresh);
    cache.hold(new Set([...built.tracks.values()].map((t) => t.sha256)));
    // Only a list that is wholly current may take audio off the disk: a crate
    // read from its kept copy may be behind, and a failed one names nothing.
    if (fresh) scheduleSweep();
    else cancelSweep();
    if (!lib) ctx.log.info(`${built.songs.size} tracks from ${wanted.ids.join(', ')}`);
    lib = built;
    nextLoadAt = Date.now() + (fresh ? timing.refreshMs : timing.retryMs);
    return built;
  }

  // Deferred, so an instance that is only being probed closes before it can
  // sweep (timing.ts); cache.sweep() also keeps whatever another open instance
  // lists or is downloading.
  function scheduleSweep(): void {
    if (closed || sweepTimer) return;
    sweepTimer = setTimeout(() => {
      sweepTimer = null;
      const removed = cache.sweep();
      if (removed) ctx.log.info(`removed ${removed} cached file(s) no longer in ${wanted.ids.join(', ')}`);
    }, timing.sweepDelayMs);
    sweepTimer.unref?.();
  }
  function cancelSweep(): void {
    if (sweepTimer) clearTimeout(sweepTimer);
    sweepTimer = null;
  }

  // One load at a time, and one outcome logged per load whoever is waiting on it.
  function startLoad(): Promise<Library> {
    const job = load()
      .then(
        (built) => {
          firstLoadError = null;
          firstLoadFailures = 0;
          return built;
        },
        (err: Error) => {
          if (lib) {
            nextLoadAt = Date.now() + timing.retryMs;
            ctx.log.warn(`refresh failed: ${err.message}; playing the ${lib.songs.size} tracks already listed`);
          } else {
            const steps = timing.firstLoadBackoffMs;
            nextLoadAt = Date.now() + steps[Math.min(firstLoadFailures, steps.length - 1)]!;
            firstLoadFailures++;
            firstLoadError = err;
          }
          throw err;
        },
      )
      .finally(() => {
        loading = null;
      });
    // A refresh runs behind the held library, with nobody awaiting it.
    job.catch(() => {});
    return job;
  }

  // The library, refreshed in the background once it is old: a play never
  // waits on the crate host once the station holds a list. Before the first
  // list, a failed load is answered again until its backoff ends.
  function library(): Promise<Library> {
    if (Date.now() < nextLoadAt) {
      if (lib) return Promise.resolve(lib);
      if (firstLoadError) return Promise.reject(firstLoadError);
    }
    loading ??= startLoad();
    return lib ? Promise.resolve(lib) : loading;
  }

  return {
    async song(id) {
      return (await library()).songs.get(id);
    },

    async album(id) {
      const hit = (await library()).albums.get(id);
      return hit && { album: hit.album, songs: hit.songs };
    },

    async artist(id) {
      const hit = (await library()).artists.get(id);
      return hit && { artist: hit.artist, albums: hit.albums };
    },

    async artists() {
      return [...(await library()).artists.values()].map((a) => a.artist);
    },

    async genres() {
      return [...(await library()).genres.values()].map((g) => ({ name: g.name, songCount: g.songs.length, albumCount: g.albums.size }));
    },

    async albumList(type, size, offset) {
      const all = [...(await library()).albums.values()].map((a) => a.album);
      if (type === 'random') return shuffle(all).slice(0, size);
      if (type === 'newest') all.sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.name.localeCompare(b.name));
      else all.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return all.slice(offset, offset + size);
    },

    async songsByGenre(genre, count, offset) {
      return ((await library()).genres.get(lower(genre))?.songs ?? []).slice(offset, offset + count);
    },

    async randomSongs(size, filter) {
      const l = await library();
      const pool = (filter.genre ? l.genres.get(lower(filter.genre))?.songs ?? [] : [...l.songs.values()]).filter((s) => {
        if (filter.fromYear !== undefined && (s.year ?? 0) < filter.fromYear) return false;
        if (filter.toYear !== undefined && (s.year ?? 0) > filter.toYear) return false;
        return true;
      });
      return shuffle(pool).slice(0, size);
    },

    async search(query, limits) {
      const l = await library();
      const q = lower(query).trim();
      const has = (...fields: unknown[]) => !q || fields.some((f) => lower(f).includes(q));
      return {
        artists: [...l.artists.values()].filter((a) => has(a.artist.name)).slice(0, limits.artistCount).map((a) => a.artist),
        albums: [...l.albums.values()].filter((a) => has(a.album.name, a.album.artist)).slice(0, limits.albumCount).map((a) => a.album),
        songs: [...l.songs.values()].filter((s) => has(s.title, s.artist, s.album)).slice(0, limits.songCount),
      };
    },

    async stream(id, { range }) {
      const track = (await library()).tracks.get(id);
      if (!track) return undefined;
      const local = cache.path(track);
      if (local) return fileStream(local, track.size, track.contentType, range);
      void cache.want(track);
      return { url: track.url };
    },

    // Asked with a song id or an album id.
    async coverArt(id) {
      const l = await library();
      const cover = l.albums.get(l.songs.get(id)?.albumId ?? id)?.cover;
      return cover ? { url: cover } : undefined;
    },

    async scanStatus() {
      return { scanning: false, count: (await library()).songs.size };
    },

    async stats() {
      const l = await library();
      return { artists: l.artists.size, albums: l.albums.size, songs: l.songs.size, genres: l.genres.size };
    },

    close() {
      closed = true;
      cancelSweep();
      cache.close();
    },
  };
});
