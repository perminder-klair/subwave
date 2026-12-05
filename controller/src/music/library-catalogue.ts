// The Library's albums and artists: one row per album and per artist the
// library mirror holds, for the operator Library's Albums and Artists views
// (routes/library/catalogue.ts).
//
// What an album and an artist are
// -------------------------------
// An album is a music-server album id (`tracks.album_id`), the id
// `POST /dj/queue-block { kind: 'album', id }` and an album never-play entry
// already take. An artist is a music-server artist id that leads a track
// (`artist_id`) or an album (`album_artist_id`): the two ids
// artist-credit.creditsArtist judges, so an artist's tracks here are the set a
// prepared artist episode calls theirs (#2333), and every track row's
// `artistId` has a page. A row a walk has not stamped with an id yet (see
// library-db/types.ts on both columns) belongs to no album or artist until the
// next walk: there is no name to group it under that the music server would
// resolve back.
//
// Every such artist has a page, but only one who leads an album is LISTED.
// A music server gives a joint track credit ("JAY-Z & Kanye West") an artist
// id of its own and leaves it out of its artist list, and so does this one:
// on the 10,381-track library this was first run against, listing every
// credited id gave 3,840 artists where the server's own list has 1,094, with
// 2,828 of them holding one track. The tracks are not lost: they are on the
// page of the album's artist, who leads the record. A row whose album artist
// no walk has stored yet lists its track artist, as before that column.
//
// Names come from the rows, not from a lookup: an album's is its tracks' album
// tag, its artist the album artist the walk stored (else the track artist when
// every track agrees, else unknown), and an artist's is the lead credit most
// of their rows carry (recency.leadCredit), so "Host feat. Guest" on the
// host's id reads "Host" even when it is the only row they have. The one
// exception: when another artist already goes by that lead name and this one
// never does, the id is the server's own entity for the whole credit (it
// split "Feat." but kept "Featuring" on that library), and shortening it
// would list two artists called "Kanye West". It keeps the credit as written.
//
// Like the Library counts line, the listing holds never-play tracks (counted,
// per album, as `blockedCount`) and leaves the station archive out.
//
// Cost (#1937): a `tracks` row carries kilobytes of analysis JSON, so the pass
// that builds this reads two covering indexes and never a wide row:
// idx_tracks_overview for most of a row, idx_tracks_catalogue for the four
// columns it lacks, joined by id here. It reads them a page of ids at a time
// and yields between pages, so on the controller's only thread no block is
// longer than one page (measured on a synthetic 150k-track library: 0.6 s
// for the pass in blocks of at most 60 ms; read in one go, the first index
// alone held the thread for 260 ms).
// The result is kept and paged from memory; "The cache the routes read" below
// says when it is rebuilt.

import * as db from './library-db.js';
import * as blocklist from './blocklist.js';
import { isStationArchive } from './subsonic.js';
import { leadCredit } from './recency.js';

/** One library row, as the catalogue pass reads it. Also what the never-play list is asked about. */
export interface CatalogueTrack {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  albumId: string | null;
  artistId: string | null;
  albumArtist: string | null;
  albumArtistId: string | null;
  genres: string[] | null;
  genre: string | null;
  moods: string[];
  audioMoods: string[];
  lastfmTags: string[];
  // The album's Discogs styles and genres (the opt-in), only on a row that has
  // them: show-filter.trackAllTags trusts a row carrying `lastfmTags`, so a
  // row without this key would hide them from a `tag` never-play rule.
  discogsTags?: string[];
  durationSec: number | null;
  year: number | null;
  taggedAt: string | null;
}

export interface AlbumRow {
  id: string;
  name: string | null;
  artist: string | null;
  artistId: string | null;
  /** The newest year its tracks carry, as the music server reports an album's. */
  year: number | null;
  trackCount: number;
  /** Null when any track's length is unknown, rather than a sum that reads short. */
  durationSec: number | null;
  /** One of its track ids: `GET /cover/:id` takes it. */
  coverId: string;
  /** How many of its tracks the never-play list keeps off air now. */
  blockedCount: number;
  /** The newest of its tracks' tag times; null while none is tagged. */
  taggedAt: string | null;
}

export interface ArtistRow {
  id: string;
  name: string | null;
  /** Albums holding at least one of their tracks. */
  albumCount: number;
  trackCount: number;
  /** Their tracks' most common genres, at most three. */
  genres: string[];
  /**
   * A cover of the album their tracks aired from most; with nothing aired, of
   * their newest own album, else of the newest album they appear on. Null only
   * with no track to name.
   */
  coverId: string | null;
}

/** As much of a track as ordering a page needs; the page reads its rows by id. */
export interface CatalogueEntryTrack {
  id: string;
  title: string | null;
  albumId: string | null;
}

export interface Catalogue {
  albums: AlbumRow[];
  /** The artists the listing shows: those who lead an album. Every artist is in `artistById`. */
  artists: ArtistRow[];
  albumTracks: Map<string, CatalogueEntryTrack[]>;
  artistTracks: Map<string, CatalogueEntryTrack[]>;
  /** An artist's albums, newest year first. */
  artistAlbums: Map<string, AlbumRow[]>;
  albumById: Map<string, AlbumRow>;
  artistById: Map<string, ArtistRow>;
  /** Sorted listings, kept per sort so a page turn does not sort the library again. */
  sorted: Map<string, readonly unknown[]>;
}

const TOP_GENRES = 3;

// Names sort the way a person files records: case and accents aside, "Vol. 2"
// before "Vol. 10", and by their first letter or digit, so "'G' Maane" files
// under G and "#Grindmode" under G rather than ahead of the whole alphabet. A
// name with no letter or digit at all sorts as written. One fixed locale, so
// the order does not move with the host's.
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const filed = (s: string) => s.replace(/^[^\p{L}\p{N}]+/u, '') || s;
// What a search compares: case and accents aside, so "beyonce" finds "Beyoncé"
// and "jay-z" finds "JAŸ-Z". Nobody types the diacritic a tag was written with.
const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** Nulls last, whichever way the values run. */
function cmpNullable<T>(a: T | null, b: T | null, cmp: (x: T, y: T) => number): number {
  if (a == null) return b == null ? 0 : 1;
  if (b == null) return -1;
  return cmp(a, b);
}
const byName = (a: string | null, b: string | null) => cmpNullable(a, b, (x, y) => collator.compare(filed(x), filed(y)));
const byNumber = (a: number | null, b: number | null) => cmpNullable(a, b, (x, y) => x - y);
const byNumberDesc = (a: number | null, b: number | null) => cmpNullable(a, b, (x, y) => y - x);

function count(tally: Map<string, number>, value: string | null | undefined): void {
  const v = typeof value === 'string' ? value.trim() : '';
  if (v) tally.set(v, (tally.get(v) ?? 0) + 1);
}

/** Most counted first; a tie goes to the shorter value, then the earlier one, so the answer is stable. */
function ranked(tally: Map<string, number>): string[] {
  return [...tally.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([value]) => value);
}

/** The most common values of a list field across rows, for an album's or an artist's summary. */
export function topValues(lists: Iterable<readonly string[] | null | undefined>, limit = TOP_GENRES): string[] {
  const tally = new Map<string, number>();
  for (const list of lists) for (const value of list ?? []) count(tally, value);
  return ranked(tally).slice(0, limit);
}

/** Albums newest year first: an artist's page, and the fallback order for their cover. */
export function compareAlbumsNewestFirst(a: AlbumRow, b: AlbumRow): number {
  return byNumberDesc(a.year, b.year) || byName(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

interface AlbumAcc {
  id: string;
  names: Map<string, number>;
  albumArtists: Map<string, number>;
  albumArtistIds: Map<string, number>;
  trackArtists: Set<string>;
  trackArtistIds: Set<string>;
  year: number | null;
  durationSec: number;
  durationUnknown: boolean;
  blocked: number;
  taggedAt: string | null;
  coverId: string;
  tracks: CatalogueEntryTrack[];
}

interface ArtistAcc {
  id: string;
  /** Their credits as written, and each credit's lead act (see the header on names). */
  credits: Map<string, number>;
  leads: Map<string, number>;
  genres: Map<string, number>;
  /** Their albums, each with how often THEIR tracks on it aired. */
  albumPlays: Map<string, number>;
  tracks: CatalogueEntryTrack[];
  /** Leads an album, so the listing shows them (see the header). */
  listed: boolean;
}

/**
 * Pure: the catalogue from projected rows, a never-play matcher and each
 * track's lifetime play count. Rows are taken as given; the caller leaves the
 * station archive out.
 */
export function buildCatalogue(
  rows: readonly CatalogueTrack[],
  hitOf: (row: CatalogueTrack) => unknown | null,
  plays: ReadonlyMap<string, number> = new Map(),
): Catalogue {
  const builder = catalogueBuilder(hitOf, plays);
  builder.add(rows);
  return builder.finish();
}

/** buildCatalogue a page of rows at a time: `add` each page, then `finish` once. */
export function catalogueBuilder(
  hitOf: (row: CatalogueTrack) => unknown | null,
  plays: ReadonlyMap<string, number> = new Map(),
): { add(rows: readonly CatalogueTrack[]): void; finish(): Catalogue } {
  const albumAcc = new Map<string, AlbumAcc>();
  const artistAcc = new Map<string, ArtistAcc>();
  const artistOf = (id: string): ArtistAcc => {
    let a = artistAcc.get(id);
    if (!a) {
      a = { id, credits: new Map(), leads: new Map(), genres: new Map(), albumPlays: new Map(), tracks: [], listed: false };
      artistAcc.set(id, a);
    }
    return a;
  };

  const add = (rows: readonly CatalogueTrack[]): void => {
    for (const r of rows) {
      const entry: CatalogueEntryTrack = { id: r.id, title: r.title, albumId: r.albumId };

      if (r.albumId) {
        let a = albumAcc.get(r.albumId);
        if (!a) {
          a = {
            id: r.albumId, names: new Map(), albumArtists: new Map(), albumArtistIds: new Map(),
            trackArtists: new Set(), trackArtistIds: new Set(), year: null, durationSec: 0,
            durationUnknown: false, blocked: 0, taggedAt: null, coverId: r.id, tracks: [],
          };
          albumAcc.set(r.albumId, a);
        }
        count(a.names, r.album);
        count(a.albumArtists, r.albumArtist);
        count(a.albumArtistIds, r.albumArtistId);
        // An absent credit is its own value: a record with one untagged track
        // is not "by" the artist of the others.
        a.trackArtists.add(r.artist?.trim() ?? '');
        a.trackArtistIds.add(r.artistId ?? '');
        if (r.year != null && (a.year == null || r.year > a.year)) a.year = r.year;
        if (r.durationSec != null && r.durationSec > 0) a.durationSec += r.durationSec;
        else a.durationUnknown = true;
        if (hitOf(r)) a.blocked++;
        if (r.taggedAt && (a.taggedAt == null || r.taggedAt > a.taggedAt)) a.taggedAt = r.taggedAt;
        // The smallest id, so the cover does not move with the order of a scan.
        if (r.id < a.coverId) a.coverId = r.id;
        a.tracks.push(entry);
      }

      // Once per row, even when the artist leads both the track and its album.
      const credited = new Set<string>();
      if (r.artistId) credited.add(r.artistId);
      if (r.albumArtistId) credited.add(r.albumArtistId);
      for (const id of credited) {
        const a = artistOf(id);
        for (const credit of [r.artistId === id ? r.artist : null, r.albumArtistId === id ? r.albumArtist : null]) {
          if (!credit) continue;
          count(a.credits, credit);
          count(a.leads, leadCredit(credit));
        }
        // The album's artist, or the track's where no walk has named one yet.
        if (r.albumArtistId === id || r.albumArtistId == null) a.listed = true;
        for (const g of r.genres ?? []) count(a.genres, g);
        if (r.albumId) a.albumPlays.set(r.albumId, (a.albumPlays.get(r.albumId) ?? 0) + (plays.get(r.id) ?? 0));
        a.tracks.push(entry);
      }
    }
  };

  const finish = (): Catalogue => {
    const albums: AlbumRow[] = [];
    const albumById = new Map<string, AlbumRow>();
    const albumTracks = new Map<string, CatalogueEntryTrack[]>();
    for (const a of albumAcc.values()) {
      const oneArtist = a.trackArtists.size === 1 ? [...a.trackArtists][0] || null : null;
      const oneArtistId = a.trackArtistIds.size === 1 ? [...a.trackArtistIds][0] || null : null;
      const row: AlbumRow = {
        id: a.id,
        name: ranked(a.names)[0] ?? null,
        artist: ranked(a.albumArtists)[0] ?? oneArtist,
        artistId: ranked(a.albumArtistIds)[0] ?? oneArtistId,
        year: a.year,
        trackCount: a.tracks.length,
        durationSec: a.durationUnknown ? null : a.durationSec,
        coverId: a.coverId,
        blockedCount: a.blocked,
        taggedAt: a.taggedAt,
      };
      albums.push(row);
      albumById.set(a.id, row);
      albumTracks.set(a.id, a.tracks);
    }

    // Who goes by each name outright: a credit with no feat. marker on their id.
    const goesBy = new Map<string, Set<string>>();
    for (const a of artistAcc.values()) {
      for (const credit of a.credits.keys()) {
        if (leadCredit(credit) !== credit) continue;
        const key = fold(credit);
        if (!goesBy.has(key)) goesBy.set(key, new Set());
        goesBy.get(key)!.add(a.id);
      }
    }
    const nameOf = (a: ArtistAcc): string | null => {
      const lead = ranked(a.leads)[0] ?? null;
      if (lead == null || a.credits.has(lead)) return lead;
      const others = goesBy.get(fold(lead));
      const taken = !!others && [...others].some(id => id !== a.id);
      return taken ? ranked(a.credits)[0] ?? lead : lead;
    };

    const artists: ArtistRow[] = [];
    const artistById = new Map<string, ArtistRow>();
    const artistTracks = new Map<string, CatalogueEntryTrack[]>();
    const artistAlbums = new Map<string, AlbumRow[]>();
    for (const a of artistAcc.values()) {
      const theirs = [...a.albumPlays.keys()]
        .map(id => albumById.get(id))
        .filter((row): row is AlbumRow => row !== undefined)
        .sort(compareAlbumsNewestFirst);
      // Most aired first, counting their own tracks only, so a compilation's
      // other acts do not choose this artist's cover. Then an album of their
      // own ahead of one they appear on, then the newest (the sort is stable).
      const cover = [...theirs].sort((x, y) =>
        (a.albumPlays.get(y.id) ?? 0) - (a.albumPlays.get(x.id) ?? 0)
        || Number(y.artistId === a.id) - Number(x.artistId === a.id))[0] ?? null;
      // No album to show (rows without an album id): any of their tracks' own art.
      const anyTrack = a.tracks.reduce<string | null>((min, t) => (min == null || t.id < min ? t.id : min), null);
      const row: ArtistRow = {
        id: a.id,
        name: nameOf(a),
        albumCount: theirs.length,
        trackCount: a.tracks.length,
        genres: ranked(a.genres).slice(0, TOP_GENRES),
        coverId: cover?.coverId ?? anyTrack,
      };
      if (a.listed) artists.push(row);
      artistById.set(a.id, row);
      artistTracks.set(a.id, a.tracks);
      artistAlbums.set(a.id, theirs);
    }

    return { albums, artists, albumTracks, artistTracks, artistAlbums, albumById, artistById, sorted: new Map() };
  };

  return { add, finish };
}

// ── Listing ─────────────────────────────────────────────────────────────────

export const ALBUM_SORTS = ['recent', 'name', 'artist', 'year'] as const;
export const ARTIST_SORTS = ['name', 'tracks'] as const;
export type AlbumSort = typeof ALBUM_SORTS[number];
export type ArtistSort = typeof ARTIST_SORTS[number];

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const ALBUM_ORDER: Record<AlbumSort, (a: AlbumRow, b: AlbumRow) => number> = {
  // "Recently tagged": the newest tag time first, untagged albums after them.
  recent: (a, b) => cmpNullable(a.taggedAt, b.taggedAt, (x, y) => (x < y ? 1 : x > y ? -1 : 0)) || byName(a.name, b.name) || byId(a, b),
  name: (a, b) => byName(a.name, b.name) || byName(a.artist, b.artist) || byId(a, b),
  // An artist's records in the order they came out.
  artist: (a, b) => byName(a.artist, b.artist) || byNumber(a.year, b.year) || byName(a.name, b.name) || byId(a, b),
  year: (a, b) => byNumberDesc(a.year, b.year) || byName(a.artist, b.artist) || byName(a.name, b.name) || byId(a, b),
};

const ARTIST_ORDER: Record<ArtistSort, (a: ArtistRow, b: ArtistRow) => number> = {
  name: (a, b) => byName(a.name, b.name) || byId(a, b),
  tracks: (a, b) => b.trackCount - a.trackCount || byName(a.name, b.name) || byId(a, b),
};

export interface ListOpts {
  /** Plain text, case-insensitive contains. */
  q?: string | null;
  /** Unchecked query input: an unknown value reads as the default. */
  sort?: string | null;
  limit?: number | null;
  offset?: number | null;
}

// The same clamps as the browse page (library-db filter()).
function page<T>(rows: readonly T[], opts: ListOpts): { total: number; rows: T[] } {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  const offset = Math.max(0, opts.offset ?? 0);
  return { total: rows.length, rows: rows.slice(offset, offset + limit) };
}

function sortedBy<T>(cat: Catalogue, key: string, rows: readonly T[], cmp: (a: T, b: T) => number): readonly T[] {
  let out = cat.sorted.get(key) as readonly T[] | undefined;
  if (!out) {
    out = [...rows].sort(cmp);
    cat.sorted.set(key, out);
  }
  return out;
}

const has = (hay: string | null, needle: string) => hay != null && fold(hay).includes(needle);

/** `q` searches the album's name and its artist's. Default sort: `recent`. */
export function listAlbums(cat: Catalogue, opts: ListOpts = {}): { total: number; rows: AlbumRow[] } {
  const sort: AlbumSort = (ALBUM_SORTS as readonly string[]).includes(opts.sort ?? '') ? opts.sort as AlbumSort : 'recent';
  const q = fold((opts.q ?? '').trim());
  const ordered = sortedBy(cat, `albums:${sort}`, cat.albums, ALBUM_ORDER[sort]);
  return page(q ? ordered.filter(a => has(a.name, q) || has(a.artist, q)) : ordered, opts);
}

/** `q` searches the artist's name. Default sort: `name`. */
export function listArtists(cat: Catalogue, opts: ListOpts = {}): { total: number; rows: ArtistRow[] } {
  const sort: ArtistSort = (ARTIST_SORTS as readonly string[]).includes(opts.sort ?? '') ? opts.sort as ArtistSort : 'name';
  const q = fold((opts.q ?? '').trim());
  const ordered = sortedBy(cat, `artists:${sort}`, cat.artists, ARTIST_ORDER[sort]);
  return page(q ? ordered.filter(a => has(a.name, q)) : ordered, opts);
}

/**
 * An artist's tracks in page order: their albums newest first (the order of
 * `artistAlbums`), then by title, since the mirror stores no track number.
 * Tracks with no album id come last.
 */
export function artistTrackIds(cat: Catalogue, artistId: string): string[] {
  const rank = new Map((cat.artistAlbums.get(artistId) ?? []).map((album, i) => [album.id, i]));
  const at = (t: CatalogueEntryTrack) => (t.albumId != null ? rank.get(t.albumId) : undefined) ?? Number.MAX_SAFE_INTEGER;
  return [...(cat.artistTracks.get(artistId) ?? [])]
    .sort((a, b) => at(a) - at(b) || byName(a.title, b.title) || byId(a, b))
    .map(t => t.id);
}

/** An album's tracks by title: the order when the music server cannot give the record's own. */
export function albumTrackIdsByTitle(cat: Catalogue, albumId: string): string[] {
  return [...(cat.albumTracks.get(albumId) ?? [])]
    .sort((a, b) => byName(a.title, b.title) || byId(a, b))
    .map(t => t.id);
}

// ── The row pass ────────────────────────────────────────────────────────────

/** A page of rows by id. Exactly columns of idx_tracks_overview, so SQLite walks that index (exported so a test can pin the plan). */
export function catalogueRowsSql(): string {
  return `SELECT id, album_id, artist_id, artist, album, title, genres, moods,
      audio_moods, lastfm_tags, duration_sec FROM tracks WHERE id > ? ORDER BY id LIMIT ?`;
}

/** The same page's four columns idx_tracks_overview lacks, from idx_tracks_catalogue. */
export function catalogueExtrasSql(): string {
  return 'SELECT id, year, tagged_at, album_artist, album_artist_id FROM tracks WHERE id > ? AND id <= ?';
}

/**
 * The same page's Discogs tags, from idx_tracks_discogs_tags: a partial index
 * holding only the rows the opt-in has tagged, so a station without it reads
 * nothing, and idx_tracks_overview stays the covering index of the main read.
 */
export function catalogueDiscogsSql(): string {
  return 'SELECT id, discogs_tags FROM tracks WHERE discogs_tags IS NOT NULL AND id > ? AND id <= ?';
}

/** Rows per page of the pass: what one block on the controller's thread reads. */
export const PASS_PAGE_ROWS = 10_000;

const yieldTurn = () => new Promise<void>(resolve => setImmediate(resolve));

interface BaseRow {
  id: string; album_id: string | null; artist_id: string | null; artist: string | null; album: string | null;
  title: string | null; genres: string | null; moods: string | null; audio_moods: string | null;
  lastfm_tags: string | null; duration_sec: number | null;
}
interface ExtraRow { id: string; year: number | null; tagged_at: string | null; album_artist: string | null; album_artist_id: string | null }

// The pass, a page of ids at a time, yielding between pages. Each page is one
// read of each index over the same id range. A commit between the two reads
// can leave a row in one and not the other: such a row keeps what the first
// read saw and waits for the next rebuild.
async function* readPages(): AsyncGenerator<CatalogueTrack[]> {
  const handle = db.requireDb();
  const baseStmt = handle.prepare(catalogueRowsSql());
  const extraStmt = handle.prepare(catalogueExtrasSql());
  const discogsStmt = handle.prepare(catalogueDiscogsSql());
  // A track's tag lists repeat across the library (Last.fm tags are one list
  // per artist), so each distinct list is parsed once per pass.
  const lists = new Map<string, string[] | null>();
  const parseList = (v: unknown): string[] | null => {
    if (typeof v !== 'string' || !v) return null;
    let out = lists.get(v);
    if (out === undefined) {
      try {
        const a = JSON.parse(v);
        out = Array.isArray(a) ? a.map(String) : null;
      } catch {
        out = null;
      }
      lists.set(v, out);
    }
    return out;
  };
  let after = '';
  while (true) {
    // A backup restore swaps the handle; a pass that straddles it is void.
    if (db.requireDb() !== handle) throw new Error('library-db reopened during the catalogue pass');
    const base = baseStmt.all(after, PASS_PAGE_ROWS) as BaseRow[];
    if (!base.length) return;
    const last = base[base.length - 1].id;
    const extras = new Map((extraStmt.all(after, last) as ExtraRow[]).map(r => [r.id, r]));
    const discogs = new Map(
      (discogsStmt.all(after, last) as Array<{ id: string; discogs_tags: string }>).map(r => [r.id, parseList(r.discogs_tags)]),
    );
    after = last;
    const out: CatalogueTrack[] = [];
    for (const r of base) {
      const x = extras.get(r.id);
      const genres = parseList(r.genres);
      const row: CatalogueTrack = {
        id: r.id,
        title: r.title ?? null,
        artist: r.artist ?? null,
        album: r.album ?? null,
        albumId: r.album_id ?? null,
        artistId: r.artist_id ?? null,
        albumArtist: x?.album_artist ?? null,
        albumArtistId: x?.album_artist_id ?? null,
        genres,
        genre: genres?.[0] ?? null,
        // Arrays, [] when unknown: a `mood` or `tag` never-play rule trusts a
        // row that carries them and looks anything else up by id, a wide-row
        // read per track (the row-mapper rule, docs/internals/music.md).
        moods: parseList(r.moods) ?? [],
        audioMoods: parseList(r.audio_moods) ?? [],
        lastfmTags: parseList(r.lastfm_tags) ?? [],
        ...(discogs.get(r.id)?.length ? { discogsTags: discogs.get(r.id)! } : {}),
        durationSec: typeof r.duration_sec === 'number' ? r.duration_sec : null,
        year: typeof x?.year === 'number' ? x.year : null,
        taggedAt: x?.tagged_at ?? null,
      };
      // Station-archive rows an old tagger may have written into the index (#273).
      if (!isStationArchive(row)) out.push(row);
    }
    yield out;
    await yieldTurn();
  }
}

// ── The cache the routes read ───────────────────────────────────────────────
//
// The pass reads every track on the controller's only thread, so it runs once
// and the routes page the result from memory. It is rebuilt when:
//  - the never-play list's state moves (an entry, a rule, the active-rule
//    set): at once, because `blockedCount` is what the operator just changed;
//  - library.db commits anything: at most once per MIN_REBUILD_MS. Every play
//    commits and a tagging run commits per track, so a rebuild per commit
//    would be a rebuild per request. A listing is at most that much behind.
// A request that finds it stale waits for the rebuild, which yields between
// its pages; requests that arrive meanwhile share it.
export const MIN_REBUILD_MS = 15_000;

interface Snapshot { value: Catalogue; token: string; context: string; at: number }
let snap: Snapshot | null = null;
let inflight: Promise<void> | null = null;

async function rebuild(now: () => number): Promise<void> {
  // Both read before the pass, so a change that lands during it leaves a key
  // the next request no longer matches.
  const token = db.changeToken();
  const context = blocklist.stateKey();
  const builder = catalogueBuilder(row => blocklist.hitOf(row), db.playCountsByTrack());
  await yieldTurn();
  for await (const rows of readPages()) builder.add(rows);
  const value = builder.finish();
  // Stamped after the pass: a large library can take longer than the floor.
  snap = { value, token, context, at: now() };
}

function fresh(now: number): boolean {
  if (!snap || snap.context !== blocklist.stateKey()) return false;
  return snap.token === db.changeToken() || now - snap.at < MIN_REBUILD_MS;
}

/** The catalogue, rebuilt first when it is stale. Throws when the library is not open. */
export async function getCatalogue(now: () => number = Date.now): Promise<Catalogue> {
  // Twice at most: a rebuild this request joined may have read the never-play
  // list before the change that made the snapshot stale.
  for (let i = 0; i < 2 && !fresh(now()); i++) {
    inflight ??= rebuild(now).finally(() => { inflight = null; });
    await inflight;
  }
  if (!snap) throw new Error('library catalogue unavailable');
  return snap.value;
}

/** Test hook. */
export function _resetCatalogueCache(): void {
  snap = null;
}
