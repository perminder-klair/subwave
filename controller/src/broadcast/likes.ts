// Deduplicate likes per apparent listener and airing with a persisted HMAC secret; never store
// raw IPs. Operator hearts are exempt from the time window and survive record trimming. Routes
// own Navidrome star write-back. #991, #1253.

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { config } from '../config.js';
import { createSerialFileWriter, writeFileAtomicSync } from '../util/atomic-file.js';
import { setAsideUnreadable } from '../util/set-aside.js';

const STORE_FILE = join(config.stateDir, 'likes.json');
const writeStore = createSerialFileWriter(STORE_FILE);
// Hard cap on stored records, oldest trimmed first.
const MAX_RECORDS = 5000;
const FLUSH_DELAY_MS = 1500;

// Reserved listener key, not an HMAC: it cannot collide, since a real key is
// always 24 hex chars. Paired with a synthetic airing key so an operator like is
// idempotent per song through the same dedup a listener like uses.
const OPERATOR_KEY = 'operator';
const operatorAiringKey = (songId: string) => `${songId}|operator`;
const isOperator = (r: LikeRecord) => r.via === 'operator';

interface LikedTrack {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  genre?: string;
  year?: number;
  duration?: number;
}

interface LikeRecord {
  songId: string;
  track: LikedTrack;
  // `${songId}|${startedAt}` — one airing. A later airing is likeable again.
  airingKey: string;
  listenerKey: string; // HMAC of the client IP
  likedAt: string;     // ISO timestamp
  // Absent on a listener like, so pre-#1253 records need no backfill.
  via?: 'operator';
}

let records: LikeRecord[] = [];
let secret = '';
let loaded = false;
let loadPromise: Promise<void> | null = null;
let flushTimer: NodeJS.Timeout | null = null;
let writing = 0; // async saves in flight, which an exit would lose

function slimTrack(t: any): LikedTrack {
  const out: LikedTrack = { id: String(t.id), title: String(t.title || 'unknown') };
  if (t.artist) out.artist = String(t.artist);
  if (t.album) out.album = String(t.album);
  if (t.genre) out.genre = String(t.genre);
  if (t.year != null && Number.isFinite(Number(t.year))) out.year = Number(t.year);
  if (t.duration != null && Number.isFinite(Number(t.duration))) out.duration = Number(t.duration);
  return out;
}

function listenerKeyFor(ip: string): string {
  return createHmac('sha256', secret).update(ip).digest('hex').slice(0, 24);
}

function airingKeyFor(songId: string, startedAt?: string | null): string {
  return `${songId}|${startedAt || 'unknown'}`;
}

// Two starts this close are one airing. A play with no queue row yet is keyed on
// the mixer's timestamp and then on its row's start, which can land tens of
// seconds later when a slow render holds the drain. No song airs twice this fast.
const SAME_AIRING_MS = 60_000;

function likedThisAiring(songId: string, startedAt: string | null | undefined, listenerKey: string): boolean {
  const airingKey = airingKeyFor(songId, startedAt);
  const at = Date.parse(startedAt || '');
  // A key with no time in it ('unknown') parses to NaN and matches only itself.
  return records.some((r) => r.listenerKey === listenerKey && r.songId === songId
    && (r.airingKey === airingKey || Math.abs(Date.parse(r.airingKey.slice(songId.length + 1)) - at) < SAME_AIRING_MS));
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush().catch(() => {});
  }, FLUSH_DELAY_MS);
  flushTimer.unref?.();
}

// Persist now, surfacing a write failure. The debounced flush() below
// deliberately swallows one and retries on the next tick, which is right for a
// like arriving and wrong for a caller that is about to destroy the only record
// of what still needs writing — music/id-rotation.ts consumes the rotation
// manifest the moment its remap returns.
async function flushStrict(): Promise<void> {
  writing++;
  try {
    await writeStore(serialize());
  } finally {
    writing--;
  }
}

function serialize(): string {
  return JSON.stringify({ secret, likes: records }, null, 2);
}

/** Write a save still waiting on its debounce, at exit (state-flush.ts). */
export function flushOnExit(): void {
  if (!flushTimer && writing === 0) return;
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  writeFileAtomicSync(STORE_FILE, serialize());
}

async function flush(): Promise<void> {
  try {
    await flushStrict();
  } catch {
    scheduleFlush(); // retry on the next tick
  }
}

// `readOnly` is for a process that only READS the store — the tagger child
// (music/seed-selector.ts) filtering stars. It never mints and flushes a fresh
// secret: this file has one writer, the controller, and a second process
// writing `{ secret, likes: [] }` over it could discard likes recorded since.
export async function load({ readOnly = false }: { readOnly?: boolean } = {}): Promise<void> {
  if (loaded) return;
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    try {
      if (existsSync(STORE_FILE)) {
        const parsed = JSON.parse(await readFile(STORE_FILE, 'utf8')) as {
          secret?: string;
          likes?: LikeRecord[];
        };
        if (typeof parsed.secret === 'string' && parsed.secret) secret = parsed.secret;
        records = (parsed.likes || []).filter(
          (r) => r && typeof r.songId === 'string' && r.track?.id,
        );
      }
    } catch (err) {
      // A read-only process owns nothing here: the controller sets it aside.
      if (!readOnly) await setAsideUnreadable(STORE_FILE, '[likes]', err);
    }
    if (!secret && !readOnly) {
      secret = randomBytes(24).toString('hex');
      scheduleFlush(); // persist the fresh secret even before the first like
    }
    loaded = true;
  })();
  return loadPromise;
}

// Rewrite record ids through an old→new map, from its two callers: an id
// rotation (music/id-rotation.ts), with the walk's adoption-confirmed map, and a
// heart following its file (music/heart-follow.ts), with the moves its policy
// planned and Navidrome confirmed. Nothing else picks the ids. The airingKey
// keeps its `${songId}|${startedAt}` shape (split at the FIRST `|` — startedAt is an ISO
// timestamp and never contains one before the offset marker — which also keeps
// the operator heart's synthetic `${songId}|operator` key intact). Flushes
// through flushStrict: the caller deletes the rotation manifest right after, so
// the rewrite must be on disk first — not sitting in the debounce window, and
// not reported as written when the write actually failed.
export async function remapTrackIds(trackMap: ReadonlyMap<string, string>): Promise<number> {
  await load();
  // Counts RECORDS moved, not fields written — songId and the snapshot id are
  // normally the same value, so counting both would report twice the likes.
  let changed = 0;
  for (const r of records) {
    let touched = false;
    const bySong = trackMap.get(r.songId);
    if (bySong) {
      const rest = r.airingKey.startsWith(`${r.songId}|`)
        ? r.airingKey.slice(r.songId.length + 1)
        : null;
      r.songId = bySong;
      if (rest !== null) r.airingKey = `${bySong}|${rest}`;
      touched = true;
    }
    const byTrack = trackMap.get(r.track.id);
    if (byTrack && byTrack !== r.track.id) {
      // Marks the store dirty in its own right: the snapshot id normally equals
      // songId, but if it ever didn't, mutating it without setting the flag
      // would leave the rewrite in memory only — and the caller deletes the
      // manifest the moment this returns.
      r.track.id = byTrack;
      touched = true;
    }
    if (touched) changed++;
  }
  // Two old ids can land on one new id (hearts on two copies of a re-imported
  // song, music/heart-follow.ts): keep one operator heart per song, so
  // operatorLike stays idempotent and an unlike leaves no second heart behind.
  // Listener likes all stay, each its own airing.
  const operatorSongs = new Set<string>();
  records = records.filter((r) => {
    if (!isOperator(r)) return true;
    if (operatorSongs.has(r.songId)) return false;
    operatorSongs.add(r.songId);
    return true;
  });
  // Retry the write even when an earlier attempt already changed the cache.
  await flushStrict();
  return changed;
}

function countForSong(songId: string): number {
  let n = 0;
  for (const r of records) if (r.songId === songId) n++;
  return n;
}

// Evicts oldest LISTENER records first: listener volume must not evict curation.
// Exported for the unit test, which can't reach 5000 rows.
export function trimTo(max: number): void {
  if (records.length <= max) return;
  const operators = records.filter(isOperator);
  // More curation than the cap can hold: fall back to oldest-first.
  if (operators.length >= max) {
    records = records.slice(-max);
    return;
  }
  const keep = new Set<LikeRecord>(operators);
  const room = max - operators.length;
  const listeners = records.filter((r) => !isOperator(r));
  for (const r of listeners.slice(-room)) keep.add(r);
  // Filter rather than concat, so survivors keep insertion order (recent() reads
  // off the tail).
  records = records.filter((r) => keep.has(r));
}

export interface RecordLikeInput {
  track: any;               // Subsonic song (or now-playing shape with .id)
  startedAt?: string | null; // the airing's start — scopes the dedup window
  ip: string;
}

export interface RecordLikeResult {
  ok: boolean;
  duplicate: boolean;
  count: number; // total likes for this song, all airings
}

// A duplicate (same listener key, same airing) is a no-op that still reports the
// count, so the UI settles into the liked state.
export async function recordLike({ track, startedAt, ip }: RecordLikeInput): Promise<RecordLikeResult> {
  await load();
  const songId = String(track?.id || '');
  if (!songId) return { ok: false, duplicate: false, count: 0 };
  const listenerKey = listenerKeyFor(ip);
  if (likedThisAiring(songId, startedAt, listenerKey)) {
    return { ok: true, duplicate: true, count: countForSong(songId) };
  }
  records.push({
    songId,
    track: slimTrack(track),
    airingKey: airingKeyFor(songId, startedAt),
    listenerKey,
    likedAt: new Date().toISOString(),
  });
  trimTo(MAX_RECORDS);
  scheduleFlush();
  return { ok: true, duplicate: false, count: countForSong(songId) };
}

// Idempotent per song: a double-tap can never write two records.
export async function operatorLike(track: any): Promise<{ ok: boolean; added: boolean; count: number }> {
  await load();
  const songId = String(track?.id || '');
  if (!songId) return { ok: false, added: false, count: 0 };
  if (records.some((r) => r.songId === songId && isOperator(r))) {
    return { ok: true, added: false, count: countForSong(songId) };
  }
  records.push({
    songId,
    track: slimTrack(track),
    airingKey: operatorAiringKey(songId),
    listenerKey: OPERATOR_KEY,
    likedAt: new Date().toISOString(),
    via: 'operator',
  });
  trimTo(MAX_RECORDS);
  scheduleFlush();
  return { ok: true, added: true, count: countForSong(songId) };
}

// Removes ONLY the operator's own record; listener likes survive. The count lets
// the route decide whether unstarring Navidrome is safe.
export async function operatorUnlike(songId: string): Promise<{ removed: boolean; count: number }> {
  await load();
  const before = records.length;
  records = records.filter((r) => !(r.songId === songId && isOperator(r)));
  const removed = before !== records.length;
  if (removed) scheduleFlush();
  return { removed, count: countForSong(songId) };
}

// Decorates the heart on every admin library row, whatever its source.
export function index(): Record<string, { count: number; operator: boolean }> {
  const out: Record<string, { count: number; operator: boolean }> = Object.create(null);
  for (const r of records) {
    const cur = out[r.songId];
    if (cur) {
      cur.count++;
      if (isOperator(r)) cur.operator = true;
    } else {
      out[r.songId] = { count: 1, operator: isOperator(r) };
    }
  }
  return out;
}

// The same two facts stamped on admin listing rows, as blocklist.annotate stamps
// `blockedBy`: every like the song has, all airings, and whether one is the
// operator's own. Always both fields (0 and false when none), so one row shape.
// Admin listings only: a row bound for a pick or a public read never passes
// through here, so listener signal reaches the DJ by djFavourites alone.
// Sync, like index(): the store is loaded at boot, and a route that may be asked
// before that awaits load() first.
export function annotate<T extends { id: string }>(rows: T[]): Array<T & { likeCount: number; likedByOperator: boolean }> {
  const songs = index();
  return (rows || []).map((row) => {
    const liked = songs[row.id];
    return { ...row, likeCount: liked?.count ?? 0, likedByOperator: liked?.operator ?? false };
  });
}

export interface LikedSong {
  songId: string;
  track: LikedTrack;
  count: number;
  operator: boolean;
  lastLikedAt: string;
}

// One entry per liked song, newest snapshot wins. Unsorted (the route orders) and
// all-time, unlike topLiked().
export function likedSongs(): LikedSong[] {
  const bySong = new Map<string, LikedSong>();
  for (const r of records) {
    const cur = bySong.get(r.songId);
    if (cur) {
      cur.count++;
      if (isOperator(r)) cur.operator = true;
      if (r.likedAt > cur.lastLikedAt) {
        cur.lastLikedAt = r.likedAt;
        cur.track = r.track;
      }
    } else {
      bySong.set(r.songId, {
        songId: r.songId,
        track: r.track,
        count: 1,
        operator: isOperator(r),
        lastLikedAt: r.likedAt,
      });
    }
  }
  return [...bySong.values()];
}

// Liked-state + count for one airing, from one listener's point of view.
export async function status({ songId, startedAt, ip }: { songId: string; startedAt?: string | null; ip: string }) {
  await load();
  return {
    liked: likedThisAiring(songId, startedAt, listenerKeyFor(ip)),
    count: countForSong(songId),
  };
}

export interface TopLikedEntry {
  track: LikedTrack;
  count: number;
  lastLikedAt: string;
}

// Sync on purpose: favouritesClause and the pool picker read it after load() has
// run at boot; before that it returns [].
export function topLiked({ windowDays = 30, limit = 10 }: { windowDays?: number; limit?: number } = {}): TopLikedEntry[] {
  const cutoff = windowDays > 0 ? Date.now() - windowDays * 86_400_000 : 0;
  const bySong = new Map<string, TopLikedEntry>();
  for (const r of records) {
    // Operator likes never age out: a listener like ageing is a taste snapshot
    // expiring, an operator like ageing is curation being forgotten.
    if (cutoff && !isOperator(r) && Date.parse(r.likedAt) < cutoff) continue;
    const cur = bySong.get(r.songId);
    if (cur) {
      cur.count++;
      if (r.likedAt > cur.lastLikedAt) cur.lastLikedAt = r.likedAt;
    } else {
      bySong.set(r.songId, { track: r.track, count: 1, lastLikedAt: r.likedAt });
    }
  }
  return [...bySong.values()]
    .sort((a, b) => b.count - a.count || b.lastLikedAt.localeCompare(a.lastLikedAt))
    .slice(0, Math.max(1, limit));
}

export type DjFavouritesConfig = { enabled?: boolean; influenceDj?: boolean; windowDays?: number; maxTracks?: number } | null | undefined;

// The favourites the DJ may lean on, or [] when likes do not influence picks.
// One gate for every reader — the Agentic pick event's clause, the Shortlist's
// selection context, the pool's listener-liked source and the listenerFavourites
// discovery tool — so the selection routes cannot disagree about whether likes
// steer the DJ (#991).
export function djFavourites(cfg: DjFavouritesConfig): TopLikedEntry[] {
  if (!cfg?.enabled || !cfg?.influenceDj) return [];
  return topLiked({ windowDays: cfg.windowDays, limit: cfg.maxTracks });
}

// The listener-favourites clause for the pick EVENT turn (#991). Deliberately NOT
// part of pickSystem: the list changes as likes land, and re-rendering it there
// would break the byte-stable prefix prompt caching keys on. Returns '' when not
// opted in or nothing is liked, so the event turn stays byte-identical.
export function favouritesClause(cfg: DjFavouritesConfig): string {
  const favs = djFavourites(cfg);
  if (!favs.length) return '';
  return ` Listener favourites — the most-liked tracks on this station recently: ${favs
    .map((f) => `"${f.track.title}" by ${f.track.artist || 'unknown'} (${f.count})`)
    .join('; ')}. Treat these as a strong preference signal when they fit the moment — but keep variety, never loop the same favourites back-to-back.`;
}

// The starred list as OPERATOR curation. A listener like is mirrored to a
// Navidrome star (`likes.starInNavidrome`), so getStarred() alone cannot tell the
// operator's hand from one anonymous tap — and every consumer that presents
// stars as "the operator's favourites" would be letting listener signal steer
// picks with `influenceDj` off. Same gate as favouritesClause: with listener
// influence on, a liked star is welcome; otherwise a star whose only likes are
// listener likes is dropped, while one with an operator heart, or with no like
// record at all (starred in Navidrome by hand), stays. The store must be loaded
// (load()) for the filter to see anything.
export function operatorStarred<T extends { id?: unknown }>(
  songs: T[] | null | undefined,
  cfg: { enabled?: boolean; influenceDj?: boolean } | null | undefined,
): T[] {
  const list = Array.isArray(songs) ? songs : [];
  if (cfg?.enabled && cfg?.influenceDj) return [...list];
  const listenerOnly = new Set<string>();
  const operator = new Set<string>();
  for (const r of records) (isOperator(r) ? operator : listenerOnly).add(r.songId);
  return list.filter((s) => {
    const id = String(s?.id ?? '');
    return !listenerOnly.has(id) || operator.has(id);
  });
}

// Listener key truncated to a short handle: enough to spot "same listener",
// never reversible to an IP.
export function recent(limit = 30) {
  return records
    .slice(-Math.max(1, limit))
    .reverse()
    .map((r) => ({
      songId: r.songId,
      title: r.track.title,
      artist: r.track.artist || '',
      album: r.track.album || '',
      likedAt: r.likedAt,
      listener: r.listenerKey.slice(0, 8),
    }));
}

export function stats() {
  return { total: records.length, songs: new Set(records.map((r) => r.songId)).size };
}

export async function removeSong(songId: string): Promise<number> {
  await load();
  const before = records.length;
  records = records.filter((r) => r.songId !== songId);
  const removed = before - records.length;
  if (removed) scheduleFlush();
  return removed;
}

export async function clear(): Promise<number> {
  await load();
  const removed = records.length;
  records = [];
  if (removed) scheduleFlush();
  return removed;
}
