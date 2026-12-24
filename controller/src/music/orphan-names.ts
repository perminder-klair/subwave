// Giving orphan stem dirs their names back.
//
// An orphan dir is named by its track id, and by the time a purge looks, that
// id is GONE from `tracks` (a refresh deletes rows for files the music server
// dropped) and usually gone from the music server itself. The name still
// exists in three places, each older than the last, so resolution walks them
// in order and takes the first hit:
//
//   1. a `.track-meta.json` sidecar — written into the dir when it is
//      quarantined (and read eagerly, so it also survives a controller
//      restart between report and press);
//   2. the library db — a row that came back (released edge), then the
//      `plays` table, which stores title/artist/album as air snapshots and
//      outlives the track;
//   3. `recent-plays.json`, then the rolling `logs/events-*.jsonl` files,
//      whose navidrome events embed {id,title,artist} triples — no album, and
//      only ~two weeks of retention, which is exactly why step 1 exists.
//
// The log scan is lazy (only ids nothing else resolved) and cached: the daily
// event files are tens of MB each, so it must never run per-row or on every
// panel paint. A refresh re-reads only the files whose size or mtime moved
// (past days never change: on a station with 1.6 GB of logs a full read took
// 9 s, today's file alone well under one), and a caller with a budget
// (`logBudgetMs`, the panel's list) is answered without the log names when
// the read outlasts it, the read finishing in the background for the next
// call: the panel's read once ran 20 s, past the web's 15 s deadline, for 20
// quarantined ids no log knew. Every source is optional — a resolver that
// cannot read the db or the logs still answers, with fewer names.

import { createReadStream } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { config } from '../config.js';
import { mapPool } from '../util/async-pool.js';
import { storedTrackNames } from './library-db.js';
import { SCAN_CONCURRENCY, stemsRoot } from './stem-cache.js';
import { NAME_SIDECAR, QUARANTINE_DIR } from './orphan-purge-pure.js';

export { NAME_SIDECAR };

export interface OrphanTrackName {
  title: string;
  artist?: string;
  album?: string;
  /** Which source answered — the UI does not show it, tests and logs do. */
  source: 'sidecar' | 'library' | 'plays' | 'recent' | 'log';
}

export interface ResolveOpts {
  stemsRootDir?: string;
  logDir?: string;
  stateDir?: string;
  now?: number;
  /** At most this long waiting on an event-log read that is not cached yet;
   *  past it, the answer leaves the log names out and the read carries on.
   *  Absent: wait for it (a quarantine stamping names it will keep). */
  logBudgetMs?: number;
}

// ---- event-log scan ---------------------------------------------------------

const LOG_TTL_MS = 10 * 60_000;
interface LogCache {
  at: number;
  dir: string;
  map: Map<string, OrphanTrackName>;
  /** Each file read in full, by its `size:mtimeMs` when it was. */
  files: Map<string, string>;
}
let logCache: LogCache | null = null;
let scanning: { dir: string; done: Promise<void> } | null = null;
let generation = 0;

/** Drop the cached log-name map (tests; after anything that truncates logs). */
export function invalidateLogNames(): void { logCache = null; scanning = null; generation++; }

/** Tests: settles when the log read now running (if any) has finished. */
export function logReadSettled(): Promise<void> { return scanning?.done ?? Promise.resolve(); }

/** One `{id,title,artist}` triple as the navidrome event logger writes it.
 *  22-char ids only — the Subsonic id shape — so the regex never claims a
 *  random json field. */
const TRIPLE_RE = /\{"id":"([0-9A-Za-z_-]{22})","title":"((?:[^"\\]|\\.)*)","artist":"((?:[^"\\]|\\.)*)"\}/g;

function unjsonString(raw: string): string {
  try { return JSON.parse(`"${raw}"`) as string; } catch { return raw; }
}

/** Pure: append every `{id,title,artist}` triple in one log line to `out`.
 *  With `wanted`, only those ids are recorded; without it, every triple is —
 *  which is how the cache is built (one scan serving all later lookups).
 *  First hit wins per id: names rarely change and any hit beats no hit. */
export function parseNameHits(line: string, out: Map<string, OrphanTrackName>, wanted?: ReadonlySet<string>): void {
  if (!line.includes('"title"')) return;
  TRIPLE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TRIPLE_RE.exec(line)) !== null) {
    const id = m[1];
    if (wanted && !wanted.has(id)) continue;
    if (!out.has(id)) out.set(id, { title: unjsonString(m[2]), artist: unjsonString(m[3]), source: 'log' });
  }
}

// One refresh of the cache: every file not read at its current size and
// mtime is read (oldest first, so the first hit per id stays the oldest
// file's), the rest kept. A name from a file since rotated away stays: a name
// is still the name. A refresh that could not read every file is cached due
// at once, so the next call retries the files it missed. Never rejects.
async function refreshLogNames(logDir: string, now: number): Promise<void> {
  const gen = generation;
  const prev = logCache && logCache.dir === logDir ? logCache : null;
  const map = new Map(prev?.map ?? []);
  const files = new Map<string, string>();
  let complete = true;
  let names: string[] = [];
  try { names = (await readdir(logDir)).filter(f => f.startsWith('events-') && f.endsWith('.jsonl')).sort(); } catch { /* no logs dir: fine */ }
  for (const file of names) {
    const full = path.join(logDir, file);
    let sig: string;
    try {
      const st = await stat(full);
      sig = `${st.size}:${st.mtimeMs}`;
    } catch { complete = false; continue; }
    if (prev?.files.get(file) === sig) { files.set(file, sig); continue; }
    // Line by line: a day's events file runs to tens of MB.
    try {
      const lines = createInterface({ input: createReadStream(full, 'utf8'), crlfDelay: Infinity });
      for await (const line of lines) {
        if (line) parseNameHits(line, map); // every triple: the cache serves later calls too
      }
      files.set(file, sig);
    } catch { complete = false; }
  }
  if (gen !== generation) return; // invalidated mid-read: this read answers no one
  logCache = { at: complete ? now : 0, dir: logDir, map, files };
}

async function namesFromLogs(
  missing: ReadonlySet<string>, logDir: string, now: number, budgetMs?: number,
): Promise<Map<string, OrphanTrackName>> {
  if (missing.size === 0) return new Map();
  const cached = () => (logCache && logCache.dir === logDir ? logCache : null);
  const current = cached();
  if (!current || now - current.at > LOG_TTL_MS) {
    if (!scanning || scanning.dir !== logDir) {
      const run = { dir: logDir, done: refreshLogNames(logDir, now) };
      run.done = run.done.finally(() => { if (scanning === run) scanning = null; });
      scanning = run;
    }
    const { done } = scanning;
    if (budgetMs == null) {
      await done;
    } else {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const inTime = await Promise.race([
        done.then(() => true),
        new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, budgetMs)); }),
      ]);
      clearTimeout(timer);
      // Past the budget: what an earlier read already knows, the rest next call.
      if (!inTime) return pick(cached()?.map ?? new Map(), missing);
    }
  }
  return pick(cached()?.map ?? new Map(), missing);
}

function pick(map: ReadonlyMap<string, OrphanTrackName>, missing: ReadonlySet<string>): Map<string, OrphanTrackName> {
  const hit = new Map<string, OrphanTrackName>();
  for (const id of missing) {
    const n = map.get(id);
    if (n) hit.set(id, n);
  }
  return hit;
}

// ---- recent-plays sidecar ---------------------------------------------------

async function namesFromRecent(missing: ReadonlySet<string>, stateDir: string): Promise<Map<string, OrphanTrackName>> {
  const out = new Map<string, OrphanTrackName>();
  if (missing.size === 0) return out;
  let arr: unknown;
  try { arr = JSON.parse(await readFile(path.join(stateDir, 'recent-plays.json'), 'utf8')); } catch { return out; }
  if (!Array.isArray(arr)) return out;
  for (const e of arr as Array<Record<string, unknown>>) {
    const id = typeof e.id === 'string' ? e.id : '';
    if (!missing.has(id) || out.has(id) || typeof e.title !== 'string') continue;
    out.set(id, {
      title: e.title,
      artist: typeof e.artist === 'string' ? e.artist : undefined,
      album: typeof e.album === 'string' ? e.album : undefined,
      source: 'recent',
    });
  }
  return out;
}

// ---- sidecars ---------------------------------------------------------------

async function readSidecar(dir: string): Promise<OrphanTrackName | null> {
  try {
    const v = JSON.parse(await readFile(path.join(dir, NAME_SIDECAR), 'utf8')) as Record<string, unknown>;
    if (typeof v.title !== 'string') return null;
    return {
      title: v.title,
      artist: typeof v.artist === 'string' ? v.artist : undefined,
      album: typeof v.album === 'string' ? v.album : undefined,
      source: 'sidecar',
    };
  } catch { return null; }
}

/** Best-effort stamp into a quarantine dir; the name is a courtesy and never
 *  fails a quarantine that already moved. */
export async function writeNameSidecar(dir: string, name: OrphanTrackName | undefined, now: number): Promise<void> {
  if (!name?.title) return;
  try {
    await (await import('node:fs/promises')).writeFile(path.join(dir, NAME_SIDECAR), JSON.stringify({
      title: name.title,
      ...(name.artist ? { artist: name.artist } : {}),
      ...(name.album ? { album: name.album } : {}),
      orphanedAt: now,
    }));
  } catch { /* unresolved stays unresolved */ }
}

// ---- the resolver -----------------------------------------------------------

/** Resolve display names for stem dir ids (orphans at the cache root and/or
 *  quarantine entries). Missing names are simply absent from the map. */
export async function resolveOrphanNames(ids: readonly string[], opts: ResolveOpts = {}): Promise<Map<string, OrphanTrackName>> {
  const now = opts.now ?? Date.now();
  const root = opts.stemsRootDir ?? stemsRoot();
  const logDir = opts.logDir ?? path.join(config.stateDir, 'logs');
  const stateDir = opts.stateDir ?? config.stateDir;
  const out = new Map<string, OrphanTrackName>();
  if (ids.length === 0) return out;

  // 1. Sidecars — live dir first, then quarantine (a dir exists in exactly one).
  // Several at a time: on a network share each read is a round trip.
  const sidecars = await mapPool(ids, SCAN_CONCURRENCY, async id =>
    (await readSidecar(path.join(root, id))) ?? (await readSidecar(path.join(root, QUARANTINE_DIR, id))));
  ids.forEach((id, i) => { const n = sidecars[i]; if (n) out.set(id, n); });

  // 2. Library db (rows that came back; then plays snapshots).
  let missing = ids.filter(id => !out.has(id));
  if (missing.length > 0) {
    for (const [id, n] of storedTrackNames(missing)) out.set(id, n);
  }

  // 3. recent-plays.json.
  missing = ids.filter(id => !out.has(id));
  if (missing.length > 0) {
    for (const [id, n] of await namesFromRecent(new Set(missing), stateDir)) out.set(id, n);
  }

  // 4. Event logs — the lazy, cached, expensive tail.
  missing = ids.filter(id => !out.has(id));
  if (missing.length > 0) {
    for (const [id, n] of await namesFromLogs(new Set(missing), logDir, now, opts.logBudgetMs)) out.set(id, n);
  }
  return out;
}
