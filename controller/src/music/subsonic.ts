import { z } from 'zod';
// Subsonic API client for Navidrome. Salt+token auth, never plaintext.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { extname, isAbsolute, resolve, sep } from 'node:path';
import { config } from '../config.js';
import * as settings from '../settings.js';
import * as subLog from './subsonic-log.js';
import * as blocklist from './blocklist.js';
import * as sceneVocab from './scene-vocab.js';
import { trackEraYear } from './show-filter.js';
import { albumEraSuspect } from './era-suspect.js';
import { CUE_EARLY_MAX_SEC, CUE_LATE_MAX_SEC } from './cue-landing.js';
import { libraryMountProven } from './library-mount.js';
import { STALE_SOCKET_RETRY_MS } from '../util/fetch-timeout.js';
import { fileTitle, MAX_REPORTED_TITLE_BYTES, normalizeTitle, titleVerdict } from './tag-title.js';
import { firstAlbumArtistId } from './artist-credit.js';
import type { MixInStamps, MixOutStamps } from './hot-mix-seam.js';
import type { SafeOutStamps } from './safe-out-policy.js';

function buildAuth() {
  const salt = crypto.randomBytes(8).toString('hex');
  const token = crypto
    .createHash('md5')
    .update(config.navidrome.password + salt)
    .digest('hex');
  return { u: config.navidrome.user, t: token, s: salt };
}

function buildUrl(endpoint, params = {}) {
  const url = new URL(`${config.navidrome.url}/rest/${endpoint}`);
  const auth = buildAuth();
  url.searchParams.set('u', auth.u);
  url.searchParams.set('t', auth.t);
  url.searchParams.set('s', auth.s);
  url.searchParams.set('v', config.navidrome.apiVersion);
  url.searchParams.set('c', config.navidrome.clientName);
  url.searchParams.set('f', 'json');
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    // Subsonic repeats some params (songId, songIdToAdd, songIndexToRemove).
    if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, String(item));
    else url.searchParams.set(k, String(v));
  }
  return url.toString();
}

// Response paths whose elements are individual tracks — these feed
// subsonic-log's song-coverage map. Add an entry for a new song endpoint.
const SONG_PATHS = [
  ['searchResult3', 'song'], ['randomSongs', 'song'], ['songsByGenre', 'song'],
  ['similarSongs2', 'song'], ['starred2', 'song'], ['topSongs', 'song'],
  ['album', 'song'], ['playlist', 'entry'],
];

// Non-song paths — the log's `count` field only, never song coverage.
const OTHER_PATHS = [
  ['albumList2', 'album'], ['searchResult3', 'album'],
  ['searchResult3', 'artist'], ['genres', 'genre'],
  ['playlists', 'playlist'], ['artist', 'album'],
];

// `sonicSimilarity` wraps each song in a `sonicMatch` entry, sometimes nested
// under `sonicSimilarTracks`. Tolerate both, and an inlined Child.
function sonicSimilarSongs(sub: any): any[] {
  const matches = sub?.sonicMatch ?? sub?.sonicSimilarTracks?.sonicMatch ?? [];
  if (!Array.isArray(matches)) return [];
  return matches.map((m: any) => m?.entry ?? m?.song ?? m).filter(Boolean);
}

function extractSongs(sub) {
  for (const [a, b] of SONG_PATHS) {
    const v = sub[a]?.[b];
    if (Array.isArray(v)) return v;
  }
  const sonic = sonicSimilarSongs(sub);
  if (sonic.length) return sonic;
  return [];
}

function extractCount(sub, songs) {
  if (songs.length > 0) return songs.length;
  for (const [a, b] of OTHER_PATHS) {
    const v = sub[a]?.[b];
    if (Array.isArray(v)) return v.length;
  }
  return 0;
}

// A pooled keep-alive socket Navidrome has already closed fails the next request
// on it instantly, before a byte is written, and undici reports the bare
// `fetch failed`. ping() and pingWith() each already worked around it; this is
// the same mechanism at the one chokepoint every call goes through, so a walk of
// thousands of albums no longer dies on the first idle socket. A FAST failure is
// characteristic of the stale-socket case, but cannot prove a request did not
// reach Navidrome. Only explicitly safe operations may spend the retry. The
// window (STALE_SOCKET_RETRY_MS) is all it shares with fetchWithTimeout's
// retryStaleSocket; the rule differs. This one retries any fast transport
// failure (ECONNREFUSED included) once, after STALE_SOCKET_BACKOFF_MS; that one
// resends only UND_ERR_SOCKET/ECONNRESET/EPIPE, straight away, in up to
// STALE_SOCKET_ATTEMPTS attempts.
const STALE_SOCKET_BACKOFF_MS = 250;

type CallOptions = {
  retryFastTransport?: boolean;
  // The caller's own deadline (a picker tool's abortSignal), on top of the
  // per-request timeout. An abort ends the call; it is never retried.
  signal?: AbortSignal;
};

// Reads and operations that are explicitly idempotent opt in at their call
// site. An unknown/new endpoint gets no replay unless its safety is reviewed.
const RETRY_FAST_TRANSPORT: Readonly<CallOptions> = { retryFastTransport: true };

// undici collapses every connect/socket error into `TypeError: fetch failed`, so
// name the endpoint, the origin and the underlying code. Never the URL — it
// carries the auth token.
export function transportDetail(err: any): string {
  const cause = err?.cause;
  const code = cause?.code || cause?.errno || null;
  const detail = cause?.message && cause.message !== err?.message ? cause.message : null;
  return `${err?.message || 'fetch failed'}${code ? ` (${code})` : ''}${detail ? ` — ${detail}` : ''}`;
}

function describeTransportError(endpoint: string, err: any, url: string = config.navidrome.url): Error {
  let origin = url;
  try { origin = new URL(url).origin; } catch { /* keep as configured */ }
  return new Error(`Subsonic ${endpoint} could not reach ${origin}: ${transportDetail(err)}`);
}

// Bounded fetch: a hung Navidrome must not pin the admin routes behind it (#786).
async function boundedFetch(
  endpoint: string,
  url: string,
  { retryFastTransport = false, signal }: CallOptions = {},
) {
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    try {
      if (signal?.aborted) throw new Error(`Subsonic ${endpoint} cancelled`);
      subLog.recordHttpAttempt(endpoint, 'api');
      const timeout = AbortSignal.timeout(config.navidrome.timeoutMs);
      return await fetch(url, { signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
    } catch (err: any) {
      if (signal?.aborted) throw new Error(`Subsonic ${endpoint} cancelled`);
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new Error(
          `Subsonic ${endpoint} timed out after ${config.navidrome.timeoutMs}ms — is Navidrome responding?`,
        );
      }
      if (retryFastTransport && attempt === 0 && Date.now() - started < STALE_SOCKET_RETRY_MS) {
        console.warn(
          `[subsonic] ${endpoint}: ${err?.message || err} — retrying once (stale pooled socket)`,
        );
        await new Promise(resolve => setTimeout(resolve, STALE_SOCKET_BACKOFF_MS));
        continue;
      }
      throw describeTransportError(endpoint, err);
    }
  }
}

async function call(endpoint, params = {}, options: CallOptions = {}) {
  const started = Date.now();
  try {
    const url = buildUrl(endpoint, params);
    const res = await boundedFetch(endpoint, url, options);
    if (!res.ok) {
      // First 200 chars of the body, so triage sees the real server message.
      let body = '';
      try { body = (await res.text()).slice(0, 200); } catch {}
      const err = new Error(`Subsonic ${endpoint} failed: ${res.status}${body ? ` — ${body}` : ''}`) as Error & {
        httpStatus?: number;
      };
      err.httpStatus = res.status;
      throw err;
    }
    const data = await res.json() as any;
    const sub = data['subsonic-response'];
    if (sub.status !== 'ok') {
      const err = new Error(`Subsonic error: ${sub.error?.message || 'unknown'}`) as Error & {
        subsonicCode?: number;
      };
      const code = Number(sub.error?.code);
      if (Number.isFinite(code)) err.subsonicCode = code;
      throw err;
    }
    const songs = extractSongs(sub);
    subLog.record({
      t: new Date().toISOString(), endpoint, params, ms: Date.now() - started,
      ok: true, count: extractCount(sub, songs),
      songIds: songs
        .filter((i: any) => i?.id && i?.title)
        .map((i: any) => ({ id: i.id, title: i.title, artist: i.artist })),
    });
    return sub;
  } catch (err) {
    subLog.record({
      t: new Date().toISOString(), endpoint, params, ms: Date.now() - started,
      ok: false, count: 0, songIds: [], error: err.message,
    });
    throw err;
  }
}

// Connectivity + auth check against config.navidrome. Never throws. ping owns
// one retry across transport and HTTP/API failures instead of opting into the
// shared transport retry and nesting the two budgets. One ping therefore never
// sends more than two requests.
const PING_RETRY_IF_FASTER_THAN_MS = 2_000;

export async function ping(): Promise<{ ok: boolean; reason?: string }> {
  if (!config.navidrome.url || !config.navidrome.user || !config.navidrome.password) {
    return { ok: false, reason: 'Navidrome URL / username / password not configured' };
  }
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    try {
      await call('ping');
      return { ok: true };
    } catch (err: any) {
      const failedFast = Date.now() - started < PING_RETRY_IF_FASTER_THAN_MS;
      if (attempt === 0 && failedFast) {
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      return { ok: false, reason: err?.message || 'unreachable' };
    }
  }
}

// Probe with ARBITRARY creds — onboarding "Test connection" and the admin
// Music-source save. Never touches config.navidrome, never throws.
// Retries once on ANY first failure (broader than ping()): 5s-bounded, and the
// aborted teardown of a stalled attempt is what un-wedges a stale socket pool.
export async function pingWith(target: {
  url: string;
  user: string;
  pass: string;
  client?: string;
}): Promise<{ ok: boolean; serverVersion?: string; serverType?: string; serverSoftwareVersion?: string; error?: string }> {
  const first = await pingWithOnce(target);
  if (first.ok) return first;
  await new Promise(resolve => setTimeout(resolve, 500));
  return pingWithOnce(target);
}

async function pingWithOnce({
  url,
  user,
  pass,
  client = 'sub-wave-admin',
}: {
  url: string;
  user: string;
  pass: string;
  client?: string;
}): Promise<{ ok: boolean; serverVersion?: string; serverType?: string; serverSoftwareVersion?: string; error?: string }> {
  try {
    const probeUrl = probeRestUrl({ url, user, pass, client }, 'ping');

    subLog.recordHttpAttempt('ping', 'connection-test');
    const res = await fetch(probeUrl.toString(), { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return { ok: false, error: `Subsonic ping returned HTTP ${res.status}` };

    const body: any = await res.json();
    const sub = body?.['subsonic-response'];
    if (sub?.status !== 'ok') {
      return { ok: false, error: sub?.error?.message || 'Subsonic responded but auth failed' };
    }
    // `serverVersion` here is the Subsonic API version, kept for the existing
    // callers; OpenSubsonic servers also report their own release.
    return {
      ok: true,
      serverVersion: sub.version,
      serverType: sub.type || 'unknown',
      ...(typeof sub.serverVersion === 'string' && sub.serverVersion ? { serverSoftwareVersion: sub.serverVersion } : {}),
    };
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      return { ok: false, error: 'Navidrome did not respond within 5s' };
    }
    return { ok: false, error: describeTransportError('ping', err, url).message };
  }
}

// A one-off REST address for credentials that are not the station's own (the
// connection tests): salted token auth, as `call()` builds for the live ones.
function probeRestUrl(target: { url: string; user: string; pass: string; client: string }, endpoint: string): URL {
  const salt = crypto.randomBytes(8).toString('hex');
  const token = crypto.createHash('md5').update(target.pass + salt).digest('hex');
  const u = new URL(`${target.url.replace(/\/$/, '')}/rest/${endpoint}`);
  u.searchParams.set('u', target.user);
  u.searchParams.set('t', token);
  u.searchParams.set('s', salt);
  u.searchParams.set('v', '1.16.1');
  u.searchParams.set('c', target.client);
  u.searchParams.set('f', 'json');
  return u;
}

/** How many tracks the server at `target` holds, from its scan status. Null
 * when the server doesn't say (not every Subsonic server counts) or doesn't
 * answer in 4 s: the count is a courtesy, never a reason for a test to fail. */
async function trackCountWith(target: { url: string; user: string; pass: string; client?: string }): Promise<number | null> {
  try {
    const res = await fetch(probeRestUrl({ ...target, client: target.client ?? 'sub-wave-admin' }, 'getScanStatus').toString(), {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const body: any = await res.json();
    const sub = body?.['subsonic-response'];
    const count = sub?.status === 'ok' ? Number(sub.scanStatus?.count) : NaN;
    return Number.isInteger(count) && count >= 0 ? count : null;
  } catch {
    return null;
  }
}

/** Whether this login can reach any song, by asking for one. Null when the
 * server doesn't say, or doesn't answer in 4 s. */
async function hasSongsWith(target: { url: string; user: string; pass: string; client?: string }): Promise<boolean | null> {
  try {
    const u = probeRestUrl({ ...target, client: target.client ?? 'sub-wave-admin' }, 'getRandomSongs');
    u.searchParams.set('size', '1');
    subLog.recordHttpAttempt('getRandomSongs', 'connection-test');
    const res = await fetch(u.toString(), { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const body: any = await res.json();
    const sub = body?.['subsonic-response'];
    if (sub?.status !== 'ok' || !sub.randomSongs) return null;
    return [sub.randomSongs.song ?? []].flat().length > 0;
  } catch {
    return null;
  }
}

/** What is behind a connection that passed its test: the track count, when
 * the server says, or `empty` when this login gets no song at all. The count
 * alone never says empty: it covers the whole server, not the libraries this
 * user may open, and a server that counts only while scanning says 0. */
export async function libraryWith(target: { url: string; user: string; pass: string; client?: string }): Promise<{ tracks?: number; empty?: true }> {
  const [tracks, songs] = await Promise.all([trackCountWith(target), hasSongsWith(target)]);
  if (songs === false) return { empty: true };
  return tracks ? { tracks } : {};
}

// Station-archive guard: the station's own hourly mixdowns
// (`archive/YYYY-MM-DD/HH-00.mp3`) index as untagged songs when the Navidrome
// folder overlaps that directory (#273). Every song-returning function below
// filters through this; `call()` logging stays raw for /debug.
export function isStationArchive(song: any): boolean {
  if (!song) return false;
  const path = String(song.path ?? '');
  if (/(^|\/)archive\/\d{4}-\d{2}-\d{2}\/\d{2}-\d{2}\.mp3$/i.test(path)) return true;
  // Fallback when Navidrome omits `path`: an HH-00 title with no real artist/album.
  const title = String(song.title ?? '').trim();
  const blank = (s: any) => {
    const v = String(s ?? '').trim().toLowerCase();
    return v === '' || v.startsWith('[unknown') || v === 'unknown artist' || v === 'unknown album';
  };
  return /^\d{2}-00$/.test(title) && blank(song.artist) && blank(song.album);
}

// The blocklist rides the same chokepoint, so blocked tracks drop out of every
// picker source, agent tool and request path at once.
const rejectArchive = (arr: any[]) =>
  blocklist.rejectBlocked((arr || []).filter((s) => !isStationArchive(s)));

// `includeBlocked` is for the admin search surface only (/dj/search), so the
// operator can review a blocked track; queue.push still refuses it. Every
// airing path takes the default and never sees blocked songs.
export async function search(query, { songCount = 20, songOffset = 0, includeBlocked = false, signal }: { songCount?: number; songOffset?: number; includeBlocked?: boolean; signal?: AbortSignal } = {}) {
  return (await searchPage(query, { songCount, songOffset, includeBlocked, signal })).songs;
}

export async function searchAlbums(query: string) {
  const r = await call('search3', { query, artistCount: 0, songCount: 0, albumCount: 50 }, RETRY_FAST_TRANSPORT);
  return r.searchResult3?.album || [];
}

// search() plus `rawCount`: how many songs the server returned for the page
// BEFORE the archive and blocklist filters. A caller asking "was that a full
// page?" must ask this — a 25-row page with one blocked track is still a full
// page, not the end of a narrow result set.
export async function searchPage(
  query,
  { songCount = 20, songOffset = 0, includeBlocked = false, signal }: { songCount?: number; songOffset?: number; includeBlocked?: boolean; signal?: AbortSignal } = {},
): Promise<{ songs: any[]; rawCount: number }> {
  const r = await call(
    'search3',
    { query, songCount, songOffset, artistCount: 5, albumCount: 5 },
    { ...RETRY_FAST_TRANSPORT, signal },
  );
  const raw = r.searchResult3?.song || [];
  const songs = raw.filter((s) => !isStationArchive(s));
  return { songs: includeBlocked ? songs : blocklist.rejectBlocked(songs), rawCount: raw.length };
}

export async function getRandomSongs({ size = 20, genre, fromYear, toYear }: { size?: number; genre?: string; fromYear?: number; toYear?: number } = {}) {
  const r = await call('getRandomSongs', { size, genre, fromYear, toYear }, RETRY_FAST_TRANSPORT);
  return rejectArchive(r.randomSongs?.song || []);
}

export async function getSongsByGenre(genre, { count = 20, offset = 0, signal }: { count?: number; offset?: number; signal?: AbortSignal } = {}) {
  const r = await call('getSongsByGenre', { genre, count, offset }, { ...RETRY_FAST_TRANSPORT, signal });
  return rejectArchive(r.songsByGenre?.song || []);
}

// A random page of a genre — offset-less getSongsByGenre returns the same head
// every call. Offset is sized from the genre's songCount; an empty deep page
// falls back to page 0, so this can only widen the reach, never starve it.
export async function getSongsByGenreSampled(genre, { count = 20, signal }: { count?: number; signal?: AbortSignal } = {}) {
  let offset = 0;
  try {
    const genres = await getGenres({ signal });
    const norm = (s) => String(s ?? '').toLowerCase();
    const total = Number(genres.find((g) => norm(g.value) === norm(genre))?.songCount) || 0;
    const maxOffset = Math.max(0, total - count);
    if (maxOffset > 0) offset = Math.floor(Math.random() * (maxOffset + 1));
  } catch {}
  const page = await getSongsByGenre(genre, { count, offset, signal });
  if (page.length || offset === 0) return page;
  return getSongsByGenre(genre, { count, signal });
}

// Every genre tag on a song, deduped. OpenSubsonic `genres: [{name}]` is
// authoritative, the legacy scalar `genre` the fallback. The single normaliser
// for per-track genre ingest — everything downstream goes through it.
export function songGenres(song: { genres?: unknown; genre?: unknown } | null | undefined): string[] {
  const raw: string[] = [];
  if (Array.isArray(song?.genres)) {
    for (const g of song.genres) {
      raw.push(String((typeof g === 'string' ? g : (g as { name?: unknown })?.name) ?? ''));
    }
  }
  raw.push(String(song?.genre ?? ''));
  // Scene-consolidation applies here, at the one normaliser, so a merge
  // survives the next Navidrome walk rewriting `tracks.genres` (#1577).
  return sceneVocab.applyAliases(raw, sceneVocab.activeMap());
}

let genresCache: { genres: any[]; at: number } | null = null;
const GENRES_TTL_MS = 5 * 60 * 1000;

// All genre tags in the library, each { value, songCount, albumCount }. Cached
// 5 min (resolveGenreName is called once per value, per pool builder); the set
// only moves on a Navidrome rescan. Failures are NOT cached — they propagate.
export async function getGenres({ signal }: { signal?: AbortSignal } = {}) {
  if (genresCache && Date.now() - genresCache.at < GENRES_TTL_MS) return genresCache.genres;
  const r = await call('getGenres', {}, { ...RETRY_FAST_TRANSPORT, signal });
  const genres = r.genres?.genre || [];
  genresCache = { genres, at: Date.now() };
  return genres;
}

// Fuzzy-match free text ("hip hop") against a real genre tag ("Hip-Hop"):
// exact normalised match wins, then substring either way. null when no hit.
export async function resolveGenreName(name, { signal }: { signal?: AbortSignal } = {}) {
  if (!name) return null;
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const target = norm(name);
  if (!target) return null;
  const genres = await getGenres({ signal });
  let hit = genres.find(g => norm(g.value) === target);
  if (!hit) {
    hit = genres.find(g => {
      const gv = norm(g.value);
      return gv && (gv.includes(target) || target.includes(gv));
    });
  }
  return hit?.value || null;
}

// Fuzzy artist resolution: search3 matches exact tokens/substrings only, so a
// transliteration variance ("Sikandar"/"Sikander") returns zero artists.

function normArtist(s: string): string {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // strip diacritics
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')                       // punctuation → space
    .replace(/\s+/g, ' ')
    .trim();
}

// The fold for a name normArtist empties: one written wholly in another script
// ("坂本龍一", "Кино", "ਦਿਲਜੀਤ ਦੋਸਾਂਝ"). It keeps the letters, marks and numbers
// of every script. Only the diacritics of U+0300–036F come off, as above (Greek
// accents, Cyrillic breves). The vowel signs of Gurmukhi, Devanagari and Thai,
// the nukta, and the voiced mark NFD splits off Japanese kana are marks in
// their own scripts' blocks, and dropping them would make ਦਿਲਜੀਤ and ਦਲਜੀਤ, or
// ゆず and ゆす, one name. NFC puts kana and Hangul back together after the
// strip, so a per-word search sends each word as the library writes it.
//
// resolveArtist keeps normArtist for any name it folds to something, so a name
// that resolved before resolves the same way, searches included. A name mixing
// Latin with another script ("BTS (방탄소년단)") is still matched on its Latin
// part, as it always was.
function normArtistAnyScript(s: string): string {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N} ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// A name with no letter or number in any script ("!!!"): the name itself, case
// and spacing aside. Both folds above empty it, and an empty fold equals every
// other empty fold, so such a name is matched only by this, on the exact
// search, and never fuzzily.
function literalArtistName(s: string): string {
  return String(s || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Levenshtein, two-row. Inputs are short artist names.
function editDistance(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let cur = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

// 0..1 similarity (1 = identical), normalised by the longer string's length.
function similarity(a: string, b: string): number {
  const longer = Math.max(a.length, b.length);
  if (longer === 0) return 1;
  return 1 - editDistance(a, b) / longer;
}

// Tuned so "Sikandar Kahlon" (0.93) clears it but "Drake"/"Blake" (0.60) does
// not. Paired with the shared-token guard on multi-word names below.
const ARTIST_MATCH_THRESHOLD = 0.82;

// Per-token searches in resolveArtist's relax step. One search3 per word is
// sized for a NAME; a long query (free text, a whole sentence) would otherwise
// fan out into one Navidrome round trip per word. A name longer than this
// still gets its first words searched, and the fuzzy rank below compares
// against the whole query either way.
const RESOLVE_ARTIST_MAX_TOKEN_SEARCHES = 6;

export async function resolveArtist(name, { artistCount = 10, signal }: { artistCount?: number; signal?: AbortSignal } = {}) {
  // Both sides of every comparison below go through the same fold.
  const fold = normArtist(name) ? normArtist : normArtistAnyScript;
  const query = fold(name);
  if (!query) {
    const literal = literalArtistName(name);
    if (!literal) return null;
    const exact = await searchArtists(name, { artistCount, signal });
    return exact.find((a) => literalArtistName(a.name) === literal) ?? null;
  }

  // 1. Exact index search.
  const exact = await searchArtists(name, { artistCount, signal });
  const direct = exact.find((a: any) => fold(a.name) === query);
  if (direct) return direct;

  // 2. Relax — search per token ("Kahlon" finds "Sikander Kahlon"), unioned
  //    with the exact hits. Distinct tokens only, capped, and stopped as soon as
  //    the caller's deadline has passed. A token is at least two characters,
  //    counted as characters rather than UTF-16 units, so an ideograph outside
  //    the BMP is one. A lone ideograph or kana is left to the exact search, as
  //    a lone Latin letter always was.
  const tokens = query.split(' ').filter(t => [...t].length >= 2);
  const candidates = new Map<string, any>();
  for (const a of exact) candidates.set(a.id, a);
  for (const token of [...new Set(tokens)].slice(0, RESOLVE_ARTIST_MAX_TOKEN_SEARCHES)) {
    if (signal?.aborted) break;
    try {
      for (const a of await searchArtists(token, { artistCount, signal })) {
        candidates.set(a.id, a);
      }
    } catch {}
  }
  if (candidates.size === 0) return null;

  // 3. Fuzzy-rank against the full request. Multi-word names must share at
  //    least one token; single-token queries lean on the threshold alone.
  const queryTokens = new Set(tokens);
  const requireShared = queryTokens.size >= 2;
  let best: any = null;
  let bestScore = 0;
  for (const a of candidates.values()) {
    const cand = fold(a.name);
    if (requireShared && !cand.split(' ').some(t => queryTokens.has(t))) continue;
    const score = similarity(query, cand);
    if (score > bestScore) { bestScore = score; best = a; }
  }
  return bestScore >= ARTIST_MATCH_THRESHOLD ? best : null;
}

export async function getSimilarSongs(id, { count = 20 } = {}) {
  const r = await call('getSimilarSongs2', { id, count }, RETRY_FAST_TRANSPORT);
  return rejectArchive(r.similarSongs2?.song || []);
}

// OpenSubsonic `sonicSimilarity` (Navidrome >=0.62 + plugin): audio-based
// neighbours, a third similarity signal beside getSimilarSongs and the
// embedding KNN. Optional, so the picker must probe support first — the
// endpoint 404s when the plugin isn't installed.

let sonicExtCache: { ok: boolean; at: number } | null = null;
const EXT_PROBE_TTL_MS = 30 * 60 * 1000;

// True if the server advertises the `sonicSimilarity` extension. Cached 30 min
// so a just-upgraded Navidrome is picked up without a controller restart.
// Failures resolve to false and are cached the same way; never throws.
export async function supportsSonicSimilarity(): Promise<boolean> {
  if (sonicExtCache && Date.now() - sonicExtCache.at < EXT_PROBE_TTL_MS) return sonicExtCache.ok;
  let ok = false;
  try {
    const r = await call('getOpenSubsonicExtensions', {}, RETRY_FAST_TRANSPORT);
    const exts = r.openSubsonicExtensions || [];
    ok = exts.some((e: any) => (typeof e === 'string' ? e : e?.name) === 'sonicSimilarity');
  } catch {
    ok = false;
  }
  sonicExtCache = { ok, at: Date.now() };
  return ok;
}

// Both caches above describe ONE server. A music-source switch (#692) points
// this client at a different library, so they are dropped with it.
export function clearServerCaches(): void {
  genresCache = null;
  sonicExtCache = null;
}

export async function getSonicSimilarTracks(id, { count = 20 } = {}) {
  const r = await call('getSonicSimilarTracks', { id, count }, RETRY_FAST_TRANSPORT);
  return rejectArchive(sonicSimilarSongs(r));
}

export async function getStarred() {
  const r = await call('getStarred2', {}, RETRY_FAST_TRANSPORT);
  return rejectArchive(r.starred2?.song || []);
}

// Star write-back for the listener like feature (#991) — mirrors the player
// heart into Navidrome. Idempotent server-side.
export async function star(id) {
  await call('star', { id }, RETRY_FAST_TRANSPORT);
}

export async function unstar(id) {
  await call('unstar', { id }, RETRY_FAST_TRANSPORT);
}

// Play reporting for Navidrome (#1298). submission=false is the "now playing"
// ping (leaves playCount/lastPlayed alone); submission=true is the real
// scrobble that bumps them. `time` is MILLISECONDS since epoch (Subsonic's unit
// here, unlike Last.fm/ListenBrainz) and names when the play STARTED; omitted
// when unknown so the server stamps its own clock. Throws like every call();
// broadcast/scrobble.ts is the only caller and swallows it.
export async function scrobble(
  id: string,
  { submission = true, timeMs = null }: { submission?: boolean; timeMs?: number | null } = {},
) {
  await call('scrobble', {
    id,
    submission,
    time: Number.isFinite(timeMs as number) ? Math.floor(timeMs as number) : null,
  });
}

export async function getAlbumList(offset = 0, size = 500, { requireComplete = false } = {}) {
  const r = await call(
    'getAlbumList2',
    { type: 'alphabeticalByName', size, offset },
    RETRY_FAST_TRANSPORT,
  );
  if (requireComplete && (!r.albumList2 ||
      (r.albumList2.album != null && !Array.isArray(r.albumList2.album)))) {
    throw new Error('Incomplete Navidrome walk: malformed album listing');
  }
  return r.albumList2?.album || [];
}

// Whether Navidrome is scanning its library right now (Subsonic getScanStatus).
// null = unknown: the call failed or the server did not say.
export async function getScanStatus(): Promise<boolean | null> {
  try {
    const r = await call('getScanStatus', {}, RETRY_FAST_TRANSPORT);
    return typeof r.scanStatus?.scanning === 'boolean' ? r.scanStatus.scanning : null;
  } catch {
    return null;
  }
}

// The same call, read for its song count as well (Navidrome answers `count`,
// the tracks in its library). One cheap request where counting otherwise means
// walking every album. Each field is null when unknown.
export async function getScanSummary(): Promise<{ scanning: boolean | null; count: number | null }> {
  try {
    const r = await call('getScanStatus', {}, RETRY_FAST_TRANSPORT);
    const s = r.scanStatus;
    const count = Number(s?.count);
    return {
      scanning: typeof s?.scanning === 'boolean' ? s.scanning : null,
      count: s?.count != null && Number.isSafeInteger(count) && count >= 0 ? count : null,
    };
  } catch {
    return { scanning: null, count: null };
  }
}

export async function getRecentlyAddedAlbums({ size = 20, offset = 0, signal }: { size?: number; offset?: number; signal?: AbortSignal } = {}) {
  const r = await call('getAlbumList2', { type: 'newest', size, ...(offset > 0 ? { offset } : {}) }, { ...RETRY_FAST_TRANSPORT, signal });
  return r.albumList2?.album || [];
}

/** getScanStatus with Navidrome's `lastScan`, the time its last scan ended. */
export interface ScanState {
  scanning: boolean;
  /** null when the server does not report one (Gonic, plain Subsonic). */
  lastScan: string | null;
}

// The same call as getScanStatus, keeping `lastScan` too: two reads with the
// same `lastScan` prove no scan ended between them, which `scanning` alone
// cannot (a watcher scan of a small folder is true for under 100 ms). For
// heart-follow-policy.ts scanSettled. Navidrome (0.49 to 0.64 at least) moves
// it on every scan, a no-op one included, and answers Go's zero time
// ("0001-01-01T00:00:00Z") before its first. null = unknown, as getScanStatus.
export async function getScanState(): Promise<ScanState | null> {
  try {
    const r = await call('getScanStatus', {}, RETRY_FAST_TRANSPORT);
    const s = r.scanStatus;
    if (typeof s?.scanning !== 'boolean') return null;
    return { scanning: s.scanning, lastScan: typeof s.lastScan === 'string' && s.lastScan ? s.lastScan : null };
  } catch {
    return null;
  }
}

// Albums by play count. `offset` rotates the window — the top-N list barely
// moves, so an offset-less read pins the same albums forever.
export async function getFrequentAlbums({ size = 20, offset = 0, signal }: { size?: number; offset?: number; signal?: AbortSignal } = {}) {
  const r = await call('getAlbumList2', { type: 'frequent', size, offset }, { ...RETRY_FAST_TRANSPORT, signal });
  return r.albumList2?.album || [];
}

export async function getArtistInfo(id, { count = 10, signal }: { count?: number; signal?: AbortSignal } = {}) {
  const r = await call('getArtistInfo2', { id, count }, { ...RETRY_FAST_TRANSPORT, signal });
  return r.artistInfo2 || null;
}

// Last.fm "top songs" for an artist, intersected with the library. Keyed by
// artist NAME, not id.
export async function getTopSongs(artistName, { count = 10, signal }: { count?: number; signal?: AbortSignal } = {}) {
  const r = await call('getTopSongs', { artist: artistName, count }, { ...RETRY_FAST_TRANSPORT, signal });
  return rejectArchive(r.topSongs?.song || []);
}

// Sortable release timestamp, most precise signal first: `originalReleaseDate`
// → `releaseDate` → `year` → `created` (import time). Higher = newer, 0 when
// undated.
function albumReleaseRank(a: any): number {
  const ord = a?.originalReleaseDate;
  if (ord?.year) {
    return ord.year * 10000 + (ord.month || 0) * 100 + (ord.day || 0);
  }
  const rd = Date.parse(a?.releaseDate || '');
  if (!Number.isNaN(rd)) return Math.floor(rd / 86400000) + 30000000; // keep above year*10000
  if (a?.year) return a.year * 10000;
  const cr = Date.parse(a?.created || '');
  if (!Number.isNaN(cr)) return Math.floor(cr / 86400000);
  return 0;
}

// Songs from an artist's newest `albums` releases — the "play their latest"
// ask that popularity-ranked getTopSongs can't answer. Empty when the artist
// isn't in the library.
export async function getRecentSongsByArtist(
  artistName: string,
  { albums = 3, count = 20 }: { albums?: number; count?: number } = {},
) {
  const artist = await resolveArtist(artistName);
  if (!artist?.id) return [];
  const full = await getArtist(artist.id);
  const albumList = (full?.album || [])
    .map((a: any) => ({ ...a, _rank: albumReleaseRank(a) }))
    .sort((x: any, y: any) => y._rank - x._rank)
    .slice(0, albums);
  const songs: any[] = [];
  for (const a of albumList) {
    try { songs.push(...(await getAlbum(a.id))); } catch {}
    if (songs.length >= count) break;
  }
  return songs.slice(0, count);
}

// `includeBlocked` is for the admin album page only (/library/albums/:id),
// which lists a never-play track badged, as /dj/search does. Every airing path
// takes the default.
export async function getAlbum(id, { signal, includeBlocked = false }: { signal?: AbortSignal; includeBlocked?: boolean } = {}) {
  const r = await call('getAlbum', { id }, { ...RETRY_FAST_TRANSPORT, signal });
  const songs: any[] = (r.album?.song || []).filter((s) => !isStationArchive(s));
  return includeBlocked ? songs : blocklist.rejectBlocked(songs);
}

/** Album identity plus playable songs for background, source-backed matching. */
export async function getAlbumWithSongs(id: string, { requireComplete = false, signal }: { requireComplete?: boolean; signal?: AbortSignal } = {}): Promise<{ album: any; songs: any[] } | null> {
  const r = await call('getAlbum', { id }, { ...RETRY_FAST_TRANSPORT, signal });
  if (requireComplete && (!r.album || r.album.id !== id || !Array.isArray(r.album.song))) {
    throw new Error(`Incomplete Navidrome walk: malformed album ${id}`);
  }
  if (!r.album) return null;
  return { album: r.album, songs: rejectArchive(r.album.song || []) };
}

// The album exactly as Navidrome answers it, with no archive or blocklist
// filter, or null when the answer carries none. For heart-follow-policy.ts,
// which asks whether an id is still listed: a blocked song is still on the
// server. One attempt with the fast-transport retry, like getSong.
export async function getAlbumListing(id: string): Promise<unknown> {
  const r = await call('getAlbum', { id }, RETRY_FAST_TRANSPORT);
  return r.album ?? null;
}

// Single song lookup. The Child carries albumId, which is how manual album
// tagging resolves a whole album from one track id.
export async function getSong(id) {
  const r = await call('getSong', { id }, RETRY_FAST_TRANSPORT);
  return r.song || null;
}

export async function getArtist(id, { signal }: { signal?: AbortSignal } = {}) {
  const r = await call('getArtist', { id }, { ...RETRY_FAST_TRANSPORT, signal });
  return r.artist || null;
}

export async function searchArtists(query, { artistCount = 5, signal }: { artistCount?: number; signal?: AbortSignal } = {}) {
  const r = await call(
    'search3',
    { query, artistCount, albumCount: 0, songCount: 0 },
    { ...RETRY_FAST_TRANSPORT, signal },
  );
  return r.searchResult3?.artist || [];
}

// Last.fm crowd tags for an artist, lowercased and trimmed — enrichment for
// the embedding text (music/embeddings.ts). [] when the artist has no coverage.
export async function getArtistLastfmTags(id, { count = 20 } = {}) {
  try {
    const info = await getArtistInfo(id, { count: 0 });
    const tags = info?.tag || info?.tags?.tag || [];
    const arr = Array.isArray(tags) ? tags : [tags];
    return arr
      .map((t) => (typeof t === 'string' ? t : t?.name))
      .filter((s) => typeof s === 'string' && s.trim().length > 0)
      .map((s) => s.toLowerCase().trim())
      .slice(0, count);
  } catch {
    return [];
  }
}

// Plain-text lyrics, or '' when none are indexed. Both the modern and legacy
// response shapes normalise to a string.
export async function getLyrics(songId, { signal }: { signal?: AbortSignal } = {}) {
  try {
    const r = await call('getLyricsBySongId', { id: songId }, { ...RETRY_FAST_TRANSPORT, signal });
    // Modern: { lyricsList: { structuredLyrics: [{ line: [{ value }] }] } }
    const structured = r.lyricsList?.structuredLyrics;
    if (Array.isArray(structured) && structured.length) {
      const lines: string[] = [];
      for (const sl of structured) {
        const lineArr = Array.isArray(sl.line) ? sl.line : [];
        for (const l of lineArr) {
          if (typeof l?.value === 'string' && l.value.trim()) lines.push(l.value.trim());
        }
      }
      return lines.join(' ');
    }
    // Legacy: { lyrics: { value } }
    if (typeof r.lyrics?.value === 'string') return r.lyrics.value;
    return '';
  } catch (err) {
    if (signal?.aborted) throw err;
    return '';
  }
}

// Timed lyrics, preserving the per-line offsets getLyrics() drops (#1125) —
// raw material for lyric-derived vocal ranges. null when none are indexed.
// `startMs` is milliseconds from track start with the entry-level `offset`
// folded in (positive offset means lyrics appear sooner: start − offset,
// clamped at 0). synced=false means the line timings are absent.
//
// THROWS when the server could not answer (transport, HTTP or API failure),
// so a caller can tell "this track has no lyrics" from "the server is down".
// Three refusals are answers rather than failures: Subsonic's "data not found"
// (70), and an HTTP 404 or 501 for the endpoint itself, which is a server
// without the OpenSubsonic lyrics extension — it will never have lyrics, and
// asking again would not change that. The listener lyrics route needs the
// difference; the analyzer does not, and reads through getStructuredLyrics().
export async function fetchStructuredLyrics(
  songId,
): Promise<{ synced: boolean; lines: Array<{ startMs: number; text: string }> } | null> {
  let r;
  try {
    r = await call('getLyricsBySongId', { id: songId }, RETRY_FAST_TRANSPORT);
  } catch (err) {
    const { subsonicCode, httpStatus } = (err ?? {}) as { subsonicCode?: number; httpStatus?: number };
    if (subsonicCode === 70 || httpStatus === 404 || httpStatus === 501) return null;
    throw err;
  }
  const structured = r.lyricsList?.structuredLyrics;
  if (!Array.isArray(structured) || structured.length === 0) return null;
  // Several versions may exist (languages, synced + unsynced); only a synced
  // one carries timings.
  const chosen = structured.find((s) => s?.synced === true) ?? structured[0];
  const synced = chosen?.synced === true;
  const offset = Number.isFinite(chosen?.offset) ? Number(chosen.offset) : 0;
  const lineArr = Array.isArray(chosen?.line) ? chosen.line : [];
  const lines = lineArr.map((l) => {
    const text = typeof l?.value === 'string' ? l.value : '';
    const rawStart = Number(l?.start);
    const startMs = Number.isFinite(rawStart) ? Math.max(0, rawStart - offset) : NaN;
    return { startMs, text };
  });
  return { synced, lines };
}

// fetchStructuredLyrics with every failure read as "none indexed". The
// analyzer's vocal-range pass treats both the same way.
export async function getStructuredLyrics(
  songId,
): Promise<{ synced: boolean; lines: Array<{ startMs: number; text: string }> } | null> {
  try {
    return await fetchStructuredLyrics(songId);
  } catch {
    return null;
  }
}

// Async iterator over every song in the library, album batch by album batch.
// Each song carries the album-level era signals Navidrome only exposes on the
// album record (#842): `albumIsCompilation` and `albumOriginalYear` (the true
// first-release year on reissues). Raw fields only — tag-library.walkNavidrome
// turns them into per-track columns, so policy stays out of the client.
//
// `albumEraUntrusted` (#1418) is the one judgement made here, because deciding
// whether an album is a reissue anthology needs the album record AND its full
// track list together, which exists only in this loop. era-suspect.ts still
// owns the judgement; this only feeds it.
// `includeBlocked` is for the music-server COUNT only (library-coverage.ts):
// what the server holds, never-play list included, so it compares with the
// library mirror, which keeps blocked rows. The default rejects blocked songs
// only in a process that has loaded the blocklist (the main one). The tag and
// analyse walks run in child processes (broadcast/tagger.ts) that never load
// it, so they DO see blocked songs: that is why blocked rows stay in the
// mirror and pruneMissingTracks() keeps them (scripts/walk-keeps-blocked-rows
// .test.ts). Loading the blocklist in a walk child would prune every blocked
// row on the next run.
export async function* iterateAllSongs({ requireComplete = false, includeBlocked = false } = {}) {
  let offset = 0;
  const BATCH = 500;
  while (true) {
    const albums = await getAlbumList(offset, BATCH, { requireComplete });
    if (albums.length === 0) break;
    for (const album of albums) {
      try {
        const r = await call('getAlbum', { id: album.id }, RETRY_FAST_TRANSPORT);
        if (requireComplete && (!r.album || r.album.id !== album.id || !Array.isArray(r.album.song))) {
          throw new Error('Malformed album response');
        }
        const isCompilation = typeof r.album?.isCompilation === 'boolean' ? r.album.isCompilation : null;
        const ord = r.album?.originalReleaseDate?.year;
        const originalYear = Number.isFinite(ord) && ord > 0 ? ord : null;
        const songs = includeBlocked
          ? (r.album?.song || []).filter((s: any) => !isStationArchive(s))
          : rejectArchive(r.album?.song || []);
        const suspicion = albumEraSuspect({
          isCompilation,
          albumArtist: r.album?.artist ?? album.artist ?? null,
          title: r.album?.name ?? album.name ?? null,
          year: Number.isFinite(r.album?.year) ? r.album.year : null,
          // Raw strings, one per KEPT song: era-suspect owns the lead-artist
          // normalisation, and counting the kept set stops a dropped
          // station-archive entry inflating the album into a false anthology.
          trackArtists: songs.map((s) => s.artist),
        });
        // What decides whether the album is filed under a label (album-kind
        // labelOwner, applied by the walk with the library's artist index):
        // one object, shared by every song of the album.
        const albumOwner = suspicion.suspect
          ? {
              albumArtist: r.album?.artist ?? album.artist ?? null,
              path: songs.find((s) => s.path)?.path ?? null,
              trackArtists: songs.map((s) => s.artist),
            }
          : null;
        for (const s of songs) {
          yield {
            ...s,
            // A Child's albumId is optional in the spec; the album being
            // iterated is the authoritative fallback.
            albumId: s.albumId ?? r.album?.id ?? album.id ?? null,
            // The album artist the era judgement keyed on, stored per track
            // so the era review can key overrides without Navidrome.
            albumArtist: r.album?.artist ?? album.artist ?? null,
            // Its id, by the rule a prepared artist episode reads (#2333).
            albumArtistId: firstAlbumArtistId(s, r.album ?? album),
            albumIsCompilation: isCompilation,
            albumOriginalYear: originalYear,
            albumEraUntrusted: suspicion.suspect,
            albumEraReason: suspicion.reason,
            albumOwner,
          };
        }
      } catch (err) {
        console.error(`[subsonic] getAlbum(${album.id}) failed: ${err.message}`);
        // Counts and discovery may use a best-effort listing. A pruning walk
        // must abort instead: an omitted album is not evidence of deletion.
        if (requireComplete) throw new Error(`Incomplete Navidrome walk: album ${album.id} could not be read`, { cause: err });
      }
    }
    if (albums.length < BATCH) break;
    offset += albums.length;
  }
}

export async function getPlaylists({ signal }: { signal?: AbortSignal } = {}) {
  const r = await call('getPlaylists', {}, { ...RETRY_FAST_TRANSPORT, signal });
  return r.playlists?.playlist || [];
}

// `includeBlocked` is for the blocklist's OWN playlist-rule resolver: it builds
// the member set that `rejectBlocked` consults, so reading through the filter
// returned the playlist minus its own members on every refresh after the first
// (0 tracks, rule inert, flipping back each TTL). Airing paths take the default.
export async function getPlaylist(id, { signal, includeBlocked = false }: { signal?: AbortSignal; includeBlocked?: boolean } = {}) {
  const r = await call('getPlaylist', { id }, { ...RETRY_FAST_TRANSPORT, signal });
  const songs = (r.playlist?.entry || []).filter((s) => !isStationArchive(s));
  return includeBlocked ? songs : blocklist.rejectBlocked(songs);
}

// A playlist as the builder edits it: its own name, comment and visibility
// beside every song it holds. Never-play tracks stay in, because the editor
// saves the list it was shown and a filtered read would delete them from
// Navidrome on the next save; the caller flags them instead.
export async function getPlaylistDetail(id: string, { signal }: { signal?: AbortSignal } = {}) {
  const r = await call('getPlaylist', { id }, { ...RETRY_FAST_TRANSPORT, signal });
  const p = r.playlist || {};
  return {
    name: typeof p.name === 'string' ? p.name : '',
    comment: typeof p.comment === 'string' ? p.comment : '',
    public: !!p.public,
    songs: (p.entry || []).filter((s: any) => !isStationArchive(s)),
  };
}

// Playlist mutations: song-id lists ride the query string, so they are chunked
// to keep URLs under length limits.
const PLAYLIST_CHUNK = 100;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// Creates a playlist and returns it. Ids past the first chunk are appended;
// playlists are made public so the operator's own Navidrome login sees them.
// `opts.playlistId` OVERWRITES an existing playlist's songs wholesale (Subsonic
// createPlaylist with a playlistId replaces): first chunk replaces, rest append.
export async function createPlaylist(
  name: string,
  songIds: string[] = [],
  opts: { playlistId?: string } = {},
) {
  let [first = [], ...rest] = chunk(songIds, PLAYLIST_CHUNK);
  const target = opts.playlistId ? { playlistId: opts.playlistId, name } : { name };
  let r: any;
  for (;;) {
    try {
      r = await call('createPlaylist', { ...target, songId: first });
      break;
    } catch (err) {
      // The router judges the chunk it was sent, not the whole list. One with no
      // track this playlist can hold changed nothing, and would have added
      // nothing, so the next one starts the playlist. The last one's refusal
      // stands: then no track fits.
      if (!rest.length || !foreignLibrary(err)) throw err;
      [first = [], ...rest] = rest;
    }
  }
  // On overwrite Navidrome may not echo the playlist body — fall back to the id.
  const playlist = r.playlist || (opts.playlistId ? { id: opts.playlistId, name } : null);
  if (playlist?.id) {
    for (const ids of rest) {
      await call('updatePlaylist', { playlistId: playlist.id, songIdToAdd: ids });
    }
    await call('updatePlaylist', { playlistId: playlist.id, public: true });
  }
  return playlist;
}

// A write answers ok even when some of its songs did not land: a combined
// library keeps only the ids the playlist's own server can hold
// (router/src/host/composite.ts), and a server skips an id it does not know.
// So the ids sent are checked against the playlist as it now stands. Best
// effort, because the write has already happened: a read that fails or stalls
// answers null, "not known", and never fails or holds up a save that worked.
const PLAYLIST_READBACK_MS = 5_000;
export async function missingFromPlaylist(playlistId: string, songIds: string[]): Promise<Set<string> | null> {
  try {
    const r = await call('getPlaylist', { id: playlistId }, { signal: AbortSignal.timeout(PLAYLIST_READBACK_MS) });
    if (!r.playlist) return null;
    const held = new Set((r.playlist.entry || []).map((s: any) => s?.id));
    return new Set(songIds.filter((id) => !held.has(id)));
  } catch {
    return null;
  }
}

/** The server answered that this id does not exist, as opposed to not answering. */
export function isNotFound(err: unknown): boolean {
  return Number((err as { subsonicCode?: unknown } | null)?.subsonicCode) === 70;
}

/** The library a write was refused for, because none of the ids sent are in it; null for any other failure. */
function foreignLibrary(err: unknown): string | null {
  return /none of these tracks are in (.+), so its playlist cannot hold them$/.exec(String((err as Error | null)?.message ?? ''))?.[1] ?? null;
}

/**
 * Why the router refused a playlist write outright, in the operator's words, or
 * null when it failed some other way. It says nothing was saved, so it must only
 * answer for the write that comes first: a save's follow-up `updatePlaylist` can
 * be unsupported after its `createPlaylist` landed, and an append's cannot. The
 * router has no error code for these, so its two sentences are matched
 * (host/types.ts UnsupportedError, host/composite.ts playlistIds);
 * scripts/playlists-routes.test.ts and the router's composite test pin them.
 */
export function playlistRefusal(err: unknown, write: 'save' | 'append'): string | null {
  const message = String((err as Error | null)?.message ?? '');
  const op = /(\w+) is not supported by the .+ music source$/.exec(message)?.[1];
  if (op && (write === 'append' || op !== 'updatePlaylist')) {
    return "This music source can't save playlists, so nothing was saved.";
  }
  const library = foreignLibrary(err);
  return library ? `None of these tracks are in ${library}, so its playlist can't hold them. Nothing was saved.` : null;
}

// Appends songs to an existing playlist. Returns how many ids were sent.
export async function addToPlaylist(playlistId: string, songIds: string[]) {
  for (const ids of chunk(songIds, PLAYLIST_CHUNK)) {
    await call('updatePlaylist', { playlistId, songIdToAdd: ids });
  }
  return songIds.length;
}

// Removes entries by position (Subsonic removes by index, not song id).
export async function removeFromPlaylist(playlistId: string, indexes: number[]) {
  await call('updatePlaylist', { playlistId, songIndexToRemove: indexes });
}

// Rename / visibility. buildUrl drops undefined fields, so a caller can patch
// one attribute without touching the rest.
export async function updatePlaylistMeta(
  playlistId: string,
  meta: { name?: string; comment?: string; public?: boolean },
) {
  await call('updatePlaylist', {
    playlistId, name: meta.name, comment: meta.comment, public: meta.public,
  });
}

export async function deletePlaylist(id: string) {
  await call('deletePlaylist', { id });
}

// Authenticated `getCoverArt` URL. The controller proxies it through
// /cover/:id so listener browsers never see Subsonic creds.
export function getCoverArtUrl(id, size = 512) {
  return buildUrl('getCoverArt', { id, size });
}

export type GridTransition = {
  source: { sha256: string; bytes: number };
  seconds: number;
} & (
  | { kind: 'cross' }
  | { kind: 'loop'; barSec: number }
  | { kind: 'washout'; delaySec: number }
  | { kind: 'exit'; baselineSec: number }
  | { kind: 'chop'; periodSec: number; beatBeforeEndSec: number }
);

// Streamable URL for Liquidsoap. The `subhttp:` scheme routes the fetch
// through curl instead of Liquidsoap's http.get.stream, which returns spurious
// 522s against a Cloudflare-fronted Navidrome. format=raw streams the original
// bytes, avoiding a lossy transcode before Liquidsoap's own re-encode.
function getStreamUrl(songId, resolveProbeId: string | null = null, gridTransition?: GridTransition) {
  const url = buildUrl('stream', { id: songId, format: 'raw' });
  // The fragment stays in the mixer. The probe identifies this handoff, and
  // grid timing is conditional on the downloaded recording's digest.
  const fragments: string[] = [];
  if (resolveProbeId) fragments.push(`subwave_probe=${encodeURIComponent(resolveProbeId)}`);
  if (resolveProbeId && gridTransition) {
    const { kind, seconds, source } = gridTransition;
    const fields = [source.sha256, String(source.bytes), seconds.toFixed(3)];
    if (kind === 'loop') fields.push(kind, gridTransition.barSec.toFixed(3));
    if (kind === 'washout') fields.push(kind, gridTransition.delaySec.toFixed(6));
    if (kind === 'exit') fields.push(kind, String(gridTransition.baselineSec));
    if (kind === 'chop') fields.push(kind, gridTransition.periodSec.toFixed(6), gridTransition.beatBeforeEndSec.toFixed(3));
    fragments.push(`subwave_grid=${fields.join(':')}`);
  }
  return `subhttp:${url}${fragments.length ? `#${fragments.join('&')}` : ''}`;
}

// Plain HTTP stream URL (no `subhttp:` prefix), auth baked into the query
// string — for the analysis worker. `format=raw` avoids a transcode hop.
export function getRawStreamUrl(songId: string): string {
  return buildUrl('stream', { id: songId, format: 'raw' });
}

// Where a song's `path` could be on the library mount. Three shapes reach here:
// - relative: built from the tags, joined to the mount as it always was.
// - absolute and inside the mount: Report Real Path on a Navidrome that sees the
//   library at the same place. The path is the file.
// - absolute and outside it: Navidrome's root differs from the mount, and no
//   setting maps one to the other. So `mapped` holds guesses: the whole path
//   under the mount, for a mount above Navidrome's root, then leading segments
//   off one at a time, longest remainder first, stopping at three: artist, album
//   and file. Fewer can match another record (`Greatest Hits/01 - Intro.flac`).
// A path comes from the server, so any `..` segment rejects it outright, and
// every candidate must stay under the mount. Lexical on purpose: a symlink the
// operator put inside the library still plays.
function localPathCandidates(libRoot: string, songPath: string): { direct: string[]; mapped: string[] } {
  const segments = songPath.split('/');
  if (segments.includes('..')) return { direct: [], mapped: [] };
  const root = resolve(libRoot);
  const prefix = root.endsWith(sep) ? root : root + sep;
  const inside = (candidate: string) => resolve(candidate).startsWith(prefix);
  if (!isAbsolute(songPath)) return { direct: [`${libRoot}/${songPath}`].filter(inside), mapped: [] };
  if (inside(songPath)) return { direct: [songPath], mapped: [] };
  const parts = segments.filter(Boolean);
  return {
    direct: [],
    mapped: parts
      .slice(0, -2)
      .map((_, i) => `${libRoot}/${parts.slice(i).join('/')}`)
      .filter(inside),
  };
}

// The two ends of a file, where tags sit: ID3v2, FLAC's and Ogg's comments and a
// fast-start M4A's `moov` at the head, a late `moov`, APEv2 and ID3v1 at the
// tail. A title outside both is never read, so that track streams: cover art
// ahead of it (a FLAC PICTURE block, an ID3v2 APIC frame, an Ogg picture
// comment), or an M4A whose atoms leave both windows on the way to `ilst` (a
// late `moov` over 64 KiB, a fast-start one whose sample tables push `udta` out).
const TAG_WINDOW_BYTES = 64 * 1024;

// The same `song.size` a Subsonic server reports: the file's bytes, tags included.
function fileSizeOnDisk(file: string): number | null {
  try {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    return st?.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

// Does this file's title, as Navidrome reports it, equal the server's? tag-title.ts
// reads the file's tags the way stock Navidrome and its TagLib do: the format by
// the extension, one tag read whole, the subtitle appended, the 1,024-byte cut;
// so the same words in another field, the cover art or the audio don't count.
// `none` is a file whose tags give no title it can read in the two windows, or
// none it can be sure Navidrome reports the same way. One open, the head read,
// and the tail read only when the format keeps tags there and asks for it.
function titleInTags(file: string, size: number, title: string): 'same' | 'other' | 'none' {
  const length = Math.min(TAG_WINDOW_BYTES, size);
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const read = (from: number) => {
        const window = Buffer.alloc(length);
        return window.subarray(0, fs.readSync(fd, window, 0, length, from));
      };
      const head = read(0);
      let tail: Buffer | null = null;
      // A file that fits in the window has its tail in the head already.
      const readTail = () => (tail ??= size <= length ? head : read(size - length));
      return titleVerdict(fileTitle(extname(file).slice(1), head, readTail, size), title);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Unreadable: not proved.
    return 'none';
  }
}

// What a server's song offers as proof: its byte count and its title, or null
// when either is missing, which streams the right song: a server that sends no
// `size`, a shape that dropped it. A title longer than MAX_REPORTED_TITLE_BYTES,
// more than Navidrome can report, is no proof either, and is never normalised,
// whatever the server sends. Checked before any stat, so all of that costs nothing.
function proofOf(song): { size: number; title: string } | null {
  const size = Number(song.size);
  const raw = String(song.title ?? '');
  if (raw.length > MAX_REPORTED_TITLE_BYTES || Buffer.byteLength(raw, 'utf8') > MAX_REPORTED_TITLE_BYTES) return null;
  const title = normalizeTitle(raw);
  return Number.isSafeInteger(size) && size > 0 && title ? { size, title } : null;
}

// Is this mapped guess the track the server means? A file existing proves
// nothing: a second library, or a mount that holds part of the library, can have
// another song at the same folder and file name, and it would air under this
// song's title and id. So the file has to match two things the server read from
// the real one: its size, and the title its tags give it as Navidrome reports it.
// The size alone isn't enough: same-length CBR files with same-length tags come
// out byte for byte the same size. What's left is a different recording at the
// same folder and file name, with the same size and the same title as Navidrome
// reports it: the same album in two editions, two compilations' `Intro`. Nothing
// short of the audio tells those apart (tag-title.ts lists the narrower cases).
function isRequestedFile(file: string, proof: { size: number; title: string }): boolean {
  return fileSizeOnDisk(file) === proof.size && titleInTags(file, proof.size, proof.title) === 'same';
}

// The song's file as the CONTROLLER sees it on the MUSIC_LIBRARY_PATH mount, else
// null, for a reader in this container (the cue probe's ffprobe). Navidrome's
// `path` is usually synthetic (built from tags, not read off disk), so it
// routinely disagrees with the real layout; an unchecked guess resolves to
// nothing in Liquidsoap and kills the pick (#1405). A relative path or a real
// path inside the mount is checked for existence, as the plain join always was.
// A mapped guess has to prove it is this track. Anything else falls back to the
// stream URL. Stateless on purpose: a Doctor run or any other read can't change
// what the mixer gets next.
//
// Cost per call: one stat, or for a mapped path one stat per guess, which is
// path depth - 2 on a miss, and one open and at most two 64 KiB reads for each
// guess that matched the size. A `size` this can't use costs no stat at all. It
// is synchronous and nothing is cached: the coast build pays it for every pool
// track on every rebuild, and a push once (getLocalPath), twice when a stem
// seam's cue probe reads the file.
export function findLibraryFile(song) {
  const libRoot = process.env.MUSIC_LIBRARY_PATH;
  if (!libRoot || !song.path) return null;
  const { direct, mapped } = localPathCandidates(libRoot, String(song.path));
  const found = direct.find(p => fs.existsSync(p));
  if (found || !mapped.length) return found ?? null;
  // Once for every guess: the server's title is normalised here, not per guess.
  const proof = proofOf(song);
  return proof ? mapped.find(p => isRequestedFile(p, proof)) ?? null : null;
}

// The file to hand LIQUIDSOAP, else null so the pick streams. It opens the file
// in the broadcast container, which only a proof from the mixer speaks for
// (library-mount.ts): this reads the cached answer and never waits on one. The
// proof covers the mount, not this file, so the drain also asks about the file
// itself before a pick goes out local (mixerReadablePath, #2222).
export function getLocalPath(song) {
  const libRoot = process.env.MUSIC_LIBRARY_PATH;
  if (!libRoot || !libraryMountProven(libRoot)) return null;
  return findLibraryFile(song);
}

// The Doctor's reading of a track, as the controller sees it: whether the mixer can
// read the mount is the `library mount` line's to say. `proved` is the file
// findLibraryFile() finds at the size the server holds for it; a mapped guess has
// already passed the stricter test to get here. `unproved` plays anyway: a relative
// path or a real path inside the mount needs no proof to play, so a stale or
// different file there is not a miss. `unread` streams although a guess has the
// track's size, because its tags hold no title the check can read, or none it
// can be sure Navidrome reports the same way: the likely track, and a mount at
// Navidrome's own path would play it with no proof. `none`
// streams. The extra walk for `unread` is the Doctor's alone; the push path stops
// at findLibraryFile().
export function localFileState(song): 'proved' | 'unproved' | 'unread' | 'none' {
  const local = findLibraryFile(song);
  if (local) return fileSizeOnDisk(local) === Number(song.size) ? 'proved' : 'unproved';
  const libRoot = process.env.MUSIC_LIBRARY_PATH;
  const proof = proofOf(song);
  if (!libRoot || !song.path || !proof) return 'none';
  const { mapped } = localPathCandidates(libRoot, String(song.path));
  const unread = mapped.some(p => fileSizeOnDisk(p) === proof.size && titleInTags(p, proof.size, proof.title) === 'none');
  return unread ? 'unread' : 'none';
}

// Best URI for Liquidsoap — local file if available, otherwise stream URL
export function getPlayableUri(song, resolveProbeId: string | null = null) {
  return getLocalPath(song) || getStreamUrl(song.id, resolveProbeId);
}

// Liquidsoap `annotate:` URI — metadata up front, so on_track_change reports
// real artist/title/album without waiting on stream-level ID3. escAnnotate is
// exported for broadcast/beds.ts, which builds its own URI and must escape
// identically.
export function escAnnotate(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
export function getAnnotatedUri(song, opts: { maxDurationSec?: number | null; cueOutSec?: number | null; cueInSec?: number | null; resolveProbeId?: string | null; clipLeadSec?: number | null; clipCueLateSec?: number | null; localPath?: string | null; mixOut?: MixOutStamps | null; mixIn?: MixInStamps | null; mixCueLateSec?: number | null; mixOutLateSec?: number | null; safeOut?: Pick<SafeOutStamps, 'barSec' | 'leadSec'> | null; gridTransition?: GridTransition } = {}) {
  const fields = [
    `title="${escAnnotate(song.title)}"`,
    `artist="${escAnnotate(song.artist)}"`,
    `album="${escAnnotate(song.album)}"`,
    `subsonic_id="${escAnnotate(song.id)}"`,
  ];
  // Era year, never the raw `year` (#1418) — a reissue anthology carries the
  // reissue's date and every downstream surface inherits it. Unknown emits NO
  // year field rather than a wrong one.
  const eraYear = trackEraYear(song);
  if (eraYear) fields.push(`year="${escAnnotate(eraYear)}"`);
  const genres = songGenres(song);
  if (genres.length) fields.push(`genre="${escAnnotate(genres.join(', '))}"`);
  // Per-transition crossfade length (seconds). radio.liq runs cross with
  // persist_override=true, so a stamp LINGERS until the next one arrives —
  // every annotated track must carry an explicit value (falling back to the
  // configured crossfade) or a washout's 12s canvas outlives its transition.
  const crossSec = song.crossSec ?? settings.get()?.crossfadeDuration ?? null;
  if (crossSec != null) fields.push(`liq_cross_duration="${escAnnotate(crossSec)}"`);
  const gridTransition = opts.localPath === null && opts.resolveProbeId ? opts.gridTransition : undefined;
  if (gridTransition) fields.push(`subwave_grid_probe="${escAnnotate(opts.resolveProbeId)}"`);
  // The outgoing side of a stem-blend clip seam: how far its cue-out sits past
  // the clip's start (broadcast/stem-seam.ts). radio.liq buffers past it and
  // aligns the clip on it; an older mixer ignores the key.
  if (opts.clipLeadSec != null) fields.push(`liq_clip_lead="${escAnnotate(opts.clipLeadSec)}"`);
  // The incoming side of a stem-blend clip seam: how late Y's liq_cue_in will
  // really land, negative when early (music/cue-landing.ts, #2003, #2077).
  // radio.liq shifts Y by it at the clip -> Y seam only. Six decimals, NOT ms:
  // rounding to ms would bring back up to 22 samples of the comb filter this
  // removes. Bounded like the reader.
  if (opts.clipCueLateSec != null && Number.isFinite(opts.clipCueLateSec) && opts.clipCueLateSec !== 0
    && opts.clipCueLateSec > -CUE_EARLY_MAX_SEC && opts.clipCueLateSec < CUE_LATE_MAX_SEC) {
    fields.push(`liq_clip_cue_late="${opts.clipCueLateSec.toFixed(6)}"`);
  }
  // DJ Hot Mix seam (music/hot-mix-seam.ts, radio.liq HOT MIX SEAMS). The
  // outgoing track carries the pair id, the overlap and, on a split seam, its
  // end ramp; the incoming one the same id and its start stretch. Times are
  // output seconds since the track started, factors to six decimals. The
  // planner stamps them only on a mixer that built the stretch.
  if (opts.mixOut) {
    fields.push(`liq_mix_out="${escAnnotate(opts.mixOut.id)}"`);
    fields.push(`liq_mix_lead="${opts.mixOut.leadSec.toFixed(4)}"`);
    if (opts.mixOut.end) {
      fields.push(`liq_mix_end_tempo="${opts.mixOut.end.tempo.toFixed(6)}"`);
      fields.push(`liq_mix_end_from="${opts.mixOut.end.fromSec.toFixed(4)}"`);
      fields.push(`liq_mix_end_ramp="${opts.mixOut.end.rampSec.toFixed(4)}"`);
    }
    // Its OWN cue-in's landing: cue_out counts from where the cue-in was asked,
    // so the track ends that much early or late, and the incoming side's wait
    // moves with it (radio.liq, HOT MIX SEAM).
    if (opts.mixOutLateSec != null && Number.isFinite(opts.mixOutLateSec) && opts.mixOutLateSec !== 0
      && opts.mixOutLateSec > -CUE_EARLY_MAX_SEC && opts.mixOutLateSec < CUE_LATE_MAX_SEC) {
      fields.push(`liq_mix_out_late="${opts.mixOutLateSec.toFixed(6)}"`);
    }
    // The bass pots (music/bass-pot-policy.ts): the outgoing bass tamed over
    // the build, then swapped out. Without them both basses play through.
    if (opts.mixOut.bassBuild && Number.isFinite(opts.mixOut.bassBuild.buildSec) && opts.mixOut.bassBuild.buildSec >= 0) {
      fields.push('liq_mix_bass="build"');
      fields.push(`liq_mix_build="${opts.mixOut.bassBuild.buildSec.toFixed(4)}"`);
    }
  }
  // A Hot Mix safe transition (radio.liq HOT MIX SAFE OUT): the outgoing bar
  // and the lead from the incoming start to its end. Beside a Hot Mix seam's
  // own stamps it is that seam's fallback for a partner that does not arrive
  // (safe-out-policy.ts fallbackForPlannedCut): the mixer takes the mix when
  // the partner's id meets it, and the safe transition only when it does not.
  if (opts.safeOut && opts.safeOut.barSec > 0 && opts.safeOut.leadSec > 0) {
    fields.push(`liq_safe_out="${opts.safeOut.barSec.toFixed(4)}"`);
    fields.push(`liq_safe_lead="${opts.safeOut.leadSec.toFixed(4)}"`);
  }
  if (opts.mixIn) {
    fields.push(`liq_mix_in="${escAnnotate(opts.mixIn.id)}"`);
    fields.push(`liq_mix_tempo="${opts.mixIn.tempo.toFixed(6)}"`);
    fields.push(`liq_mix_hold="${opts.mixIn.holdSec.toFixed(4)}"`);
    fields.push(`liq_mix_glide="${opts.mixIn.glideSec.toFixed(4)}"`);
    // Its downbeat cue-in's landing, as the clip seam's (six decimals, the
    // reader's bounds), under its own key: radio.liq reads each key on its own
    // seam only.
    if (opts.mixCueLateSec != null && Number.isFinite(opts.mixCueLateSec) && opts.mixCueLateSec !== 0
      && opts.mixCueLateSec > -CUE_EARLY_MAX_SEC && opts.mixCueLateSec < CUE_LATE_MAX_SEC) {
      fields.push(`liq_mix_cue_late="${opts.mixCueLateSec.toFixed(6)}"`);
    }
    // Where its bass swaps in (the bass pots).
    if (opts.mixIn.punchSec != null && Number.isFinite(opts.mixIn.punchSec) && opts.mixIn.punchSec > 0) {
      fields.push(`liq_mix_punch="${opts.mixIn.punchSec.toFixed(4)}"`);
    }
  }
  // Per-track loudness gain offset, in the "<n> dB" form Liquidsoap's amplify
  // override parses. Applied before the ducking layers. Absent = unity.
  if (song.gainDb != null) fields.push(`liq_amplify="${escAnnotate(song.gainDb)} dB"`);
  // Transition gestures. sweep/dissolve/blend/chop ride the INCOMING pick and
  // act on the outgoing branch across the cross; washout/loop ride the ENDING
  // track and govern its own end. Absent = normal cross.
  if (song.sweep) fields.push('liq_sweep="true"');
  if (song.dissolve) fields.push('liq_dissolve="true"');
  if (song.washout) fields.push('liq_washout="true"');
  if (song.washoutDelay != null) fields.push(`liq_washout_delay="${escAnnotate(song.washoutDelay)}"`);
  // liq_loop_bar is one bar of THIS track's tempo (mix.loopBarFor).
  if (song.loop) fields.push('liq_loop="true"');
  if (song.loopBar != null) fields.push(`liq_loop_bar="${escAnnotate(song.loopBar)}"`);
  // Show-boundary fade (#1574): the track is cued out at a show change, so
  // radio.liq suppresses the exit gestures stamped for an ending that will not
  // happen (washout, loop) and leaves a plain full-buffer fade.
  if (song.showFade) fields.push('liq_show_fade="true"');
  if (song.blend) fields.push('liq_blend="true"');
  // The chop gate period is one beat of the OUTGOING track, stamped here
  // because the predecessor's own annotation has already been sent.
  if (song.chop) fields.push('liq_chop="true"');
  if (song.chopPeriod != null) fields.push(`liq_chop_period="${escAnnotate(song.chopPeriod)}"`);
  // Hard track-length cap (#447): a positive cap stamps `liq_cue_out` and
  // Liquidsoap stops the track there (cues apply at request resolution). Only
  // the capped paths set it (autonomous picks + auto.m3u); listener requests
  // pass null and play in full. Callers pass the cap only for a track that runs past it
  // (track-floor.capCueOutSec): a cue_out past the end is NOT a no-op when the
  // decoder cannot measure the stream, it defeats the crossfade. An explicit cueOutSec (a
  // stem blend's start in the OUTGOING track) competes with the cap and the
  // earlier cut wins, so a blend can't resurrect audio past the cap. cueInSec
  // skips the INCOMING track past the head its rendered clip already played.
  const cueOut = [opts.maxDurationSec, opts.cueOutSec]
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  if (cueOut.length) {
    fields.push(`liq_cue_out="${escAnnotate(Math.min(...cueOut))}"`);
  }
  if (opts.cueInSec != null && opts.cueInSec > 0) {
    fields.push(`liq_cue_in="${escAnnotate(opts.cueInSec)}"`);
  }
  // The drain has already decided local or stream for its handoff (#2222), so
  // its probe id and URI agree: it passes the file, or null to stream. Left out,
  // the choice is made here from the cached proof (the coast).
  const target = opts.localPath === undefined
    ? getPlayableUri(song, opts.resolveProbeId ?? null)
    : opts.localPath || getStreamUrl(song.id, opts.resolveProbeId ?? null, gridTransition);
  return `annotate:${fields.join(',')}:${target}`;
}

// Annotate URI for a pre-rendered stem-blend transition CLIP. It carries the
// INCOMING track's identity, so now-playing flips the moment the blend begins
// and the controller's lastSeenKey dedup swallows the identical second fire at
// cue-in. `subwave_clip="1"` stops the telnet rid helpers
// (liquidsoap-control.ts) mistaking the clip for the track itself.
export function getClipUri(song, clipPath: string, crossSec: number, leadIntoId?: string) {
  const fields = [
    `title="${escAnnotate(song.title)}"`,
    `artist="${escAnnotate(song.artist)}"`,
    `album="${escAnnotate(song.album)}"`,
    `subsonic_id="${escAnnotate(song.id)}"`,
    'subwave_clip="1"',
    ...(leadIntoId ? [`subwave_stem_lead_into="${escAnnotate(leadIntoId)}"`] : []),
    `liq_cross_duration="${escAnnotate(crossSec)}"`,
    // The cue lead both clip seams were cut with (broadcast/stem-seam.ts):
    // radio.liq aligns the clip on it rather than on what `cross` buffered.
    `liq_clip_lead="${escAnnotate(crossSec)}"`,
  ];
  // No liq_amplify: the render already gain-matched both sources, so a stamp
  // here would double-apply.
  return `annotate:${fields.join(',')}:${clipPath}`;
}

export async function getLibraryArtists(): Promise<Array<{ id: string; name: string }>> {
  const result = await call('getArtists', {}, RETRY_FAST_TRANSPORT);
  const schema = z.object({ artists: z.object({ index: z.array(z.object({ artist: z.array(z.object({ id: z.string(), name: z.string() })) })).default([]) }) });
  return schema.parse(result).artists.index.flatMap(index => index.artist);
}
