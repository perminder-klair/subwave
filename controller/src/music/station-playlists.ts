// The station's own playlists: state/playlists.db, two tables.
//
// A music server's playlist lives on that server, so a source without playlists
// (a folder of files) had none, a combined library could not mix two servers in
// one, and a source switch left them all behind. These belong to the station.
//
// Kept OUTSIDE library.db on purpose, as the blocklist is: a library reset wipes
// that file, and a playlist is the operator's work, not something a walk can
// rebuild. Writes are rare and each is one short synchronous transaction, so it
// stays in SQLite's default rollback journal: no -wal beside it, and a reader in
// the other process waits out a write.
//
// Only the controller creates the file, writes it or sets an unreadable one
// aside: the process that claimed the library's creation (library-db/creator.ts,
// the rule in library-create-policy.ts), because a second process that made the
// file was how a running station lost its playlists (#2794). Any other process
// (the tagger child reading mood playlists as seeds, seed-selector.ts; a CLI)
// opens the file that is there read-only. A missing file is normal for it, since
// the controller opens the store on first use and a new station has none, and an
// unreadable one is the controller's to set aside: either reads as no station
// playlists, so the run keeps the music server's, and it creates and moves
// nothing. The controller's hourly check (library-file-watch.ts) reports a file
// that is no longer the one it has open, and a write refused for that reason
// says so (movedFileWriteMessage).
//
// An item is a track id plus what the track was called when it was added. The id
// is what airs; the words are what re-links it when every id changes (settle, in
// music/playlists.ts) and what the editor shows for a track the library lost.
//
// This module only stores. What an item means now (airable, missing) and which
// playlists live here at all are music/playlists.ts.

import Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { config } from '../config.js';
import { STATION_PLAYLIST_PREFIX } from '../schemas/playlist.js';
import { setAsideUnreadable } from '../util/set-aside.js';
import { fileIdAt, type FileId } from '../util/file-id.js';
import { libraryCreator } from './library-db/creator.js';
import { libraryOpenMode } from './library-create-policy.js';
import { PLAYLISTS_FILE, movedFileWriteMessage } from './library-file-policy.js';

export const FILE = `${config.stateDir}/playlists.db`;

export interface PlaylistItem {
  trackId: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  durationSec: number | null;
  /** ISO. A walk that began before this cannot say the track is gone. */
  addedAt: string;
  /** The last finished walk after it was added did not find it. */
  gone: boolean;
}

export interface StationPlaylist {
  id: string;
  name: string;
  comment: string;
  createdAt: string;
  changedAt: string;
}

export interface StationPlaylistSummary extends StationPlaylist {
  songCount: number;
  durationSec: number;
}

let db: Database.Database | null = null;
let opening: Promise<void> | null = null;
/** Opened by a process that does not create the store: it reads, and never writes. */
let readOnly = false;
/** Loaded by such a process with no file it could read: no station playlists. */
let absent = false;
/** The file the store opened, read at the path right after the open: what the
 *  controller's hourly check compares the path against. */
let openedFileId: FileId | null = null;

const DDL = `
  CREATE TABLE IF NOT EXISTS playlists (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    comment    TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    changed_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS playlist_items (
    playlist_id  TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    position     INTEGER NOT NULL,
    track_id     TEXT NOT NULL,
    title        TEXT,
    artist       TEXT,
    album        TEXT,
    duration_sec REAL,
    added_at     TEXT NOT NULL,
    gone         INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (playlist_id, position)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_playlist_items_track ON playlist_items(track_id);
`;

function openFile(): Database.Database {
  const d = new Database(FILE);
  try {
    d.pragma('foreign_keys = ON');
    d.exec(DDL);
    return d;
  } catch (err) {
    d.close();
    throw err;
  }
}

const unreadable = (err: unknown) => /^SQLITE_(NOTADB|CORRUPT)/.test(String((err as { code?: unknown })?.code ?? ''));

/** A process that does not create the store: the file that is there, read-only,
 *  or null when there is none it can read. Creates, migrates and moves nothing.
 *  Any failure reads as none, because this process only reads and a throw would
 *  cost its caller the music server's playlists too (getPlaylists): a damaged
 *  file, which the controller sets aside, or a crashed write's journal that only
 *  a writer may roll back. */
function openExisting(): Database.Database | null {
  let d: Database.Database | null = null;
  try {
    d = new Database(FILE, { readonly: true, fileMustExist: true });
    const { n } = d.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('playlists', 'playlist_items')",
    ).get() as { n: number };
    if (n === 2) return d;
    d.close();
    return null; // a file the controller did not make (an empty one): nothing to read
  } catch (err) {
    d?.close();
    // Gone between the check and the open: a missing file, said nothing about.
    if (existsSync(FILE)) {
      console.warn(`[station-playlists] ${FILE} could not be read (${(err as Error).message}); ` +
        'reading no station playlists and leaving the file to the controller');
    }
    return null;
  }
}

/**
 * Open the store. The controller (the process that claimed creation) makes the
 * file when there is none and sets aside one SQLite cannot read; any other
 * failure (no space, no permission) is thrown. Any other process opens the file
 * that is there read-only, and reads a missing or unreadable one as no station
 * playlists, asked again at its next load.
 */
export async function load(): Promise<void> {
  if (db) return;
  opening ??= (async () => {
    const mode = libraryOpenMode({ exists: existsSync(FILE), creator: libraryCreator() });
    if (mode === 'open-or-create') {
      try {
        db = openFile();
      } catch (err) {
        if (!unreadable(err)) throw err;
        if (!(await setAsideUnreadable(FILE, '[station-playlists]', err))) throw err;
        db = openFile();
      }
    } else {
      db = mode === 'open-existing' ? openExisting() : null;
    }
    readOnly = mode !== 'open-or-create';
    absent = db === null;
    const at = db ? fileIdAt(FILE) : null;
    openedFileId = at && typeof at === 'object' ? at : null;
  })().finally(() => { opening = null; });
  await opening;
}

export function close(): void {
  db?.close();
  db = null;
  readOnly = false;
  absent = false;
  openedFileId = null;
}

/** Whether the store is open: the backup reads it from here even when its file is gone. */
export function isOpen(): boolean {
  return db !== null;
}

export function getOpenedFileId(): FileId | null {
  return openedFileId;
}

/** The open store, or null where this process found none to read. */
function reader(): Database.Database | null {
  if (db) return db;
  if (absent) return null;
  throw new Error('station playlists are not loaded: call load() first');
}

/**
 * Every write goes through here. Only the creator writes, and a write SQLite
 * refuses because the file left its path (SQLITE_READONLY_DBMOVED: deleted,
 * moved or replaced while the store was open) says what happened and what to
 * do first, not "attempt to write a readonly database".
 */
function write<T>(fn: (d: Database.Database) => T): T {
  if (readOnly) throw new Error('station playlists are written only by the controller; this process only reads them');
  if (!db) throw new Error('station playlists are not loaded: call load() first');
  try {
    return fn(db);
  } catch (err) {
    if ((err as { code?: unknown })?.code !== 'SQLITE_READONLY_DBMOVED') throw err;
    throw Object.assign(new Error(movedFileWriteMessage(PLAYLISTS_FILE), { cause: err }), { code: 'PLAYLISTS_FILE_MOVED' });
  }
}

interface ItemRow {
  track_id: string; title: string | null; artist: string | null; album: string | null;
  duration_sec: number | null; added_at: string; gone: number;
}
const toItem = (r: ItemRow): PlaylistItem => ({
  trackId: r.track_id, title: r.title, artist: r.artist, album: r.album,
  durationSec: r.duration_sec, addedAt: r.added_at, gone: r.gone === 1,
});
const ITEM_COLS = 'track_id, title, artist, album, duration_sec, added_at, gone';
const HEAD_COLS = 'p.id, p.name, p.comment, p.created_at AS createdAt, p.changed_at AS changedAt';

export function list(): StationPlaylistSummary[] {
  const d = reader();
  if (!d) return [];
  return d.prepare(`
    SELECT ${HEAD_COLS}, COUNT(i.track_id) AS songCount, COALESCE(SUM(i.duration_sec), 0) AS durationSec
    FROM playlists p LEFT JOIN playlist_items i ON i.playlist_id = p.id
    GROUP BY p.id ORDER BY p.name COLLATE NOCASE, p.id
  `).all() as StationPlaylistSummary[];
}

export function get(id: string): (StationPlaylist & { items: PlaylistItem[] }) | null {
  const d = reader();
  if (!d) return null;
  const head = d.prepare(`SELECT ${HEAD_COLS} FROM playlists p WHERE p.id = ?`).get(id) as StationPlaylist | undefined;
  if (!head) return null;
  const rows = d.prepare(`SELECT ${ITEM_COLS} FROM playlist_items WHERE playlist_id = ? ORDER BY position`).all(id) as ItemRow[];
  return { ...head, items: rows.map(toItem) };
}

function writeItems(d: Database.Database, id: string, from: number, items: readonly PlaylistItem[]): void {
  const put = d.prepare(`INSERT INTO playlist_items (playlist_id, position, ${ITEM_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  items.forEach((t, i) => put.run(id, from + i, t.trackId, t.title, t.artist, t.album, t.durationSec, t.addedAt, t.gone ? 1 : 0));
}

const touch = (d: Database.Database, id: string) =>
  d.prepare('UPDATE playlists SET changed_at = ? WHERE id = ?').run(new Date().toISOString(), id).changes > 0;

export function create(name: string, items: readonly PlaylistItem[], comment = ''): string {
  const id = `${STATION_PLAYLIST_PREFIX}${randomBytes(8).toString('hex')}`;
  const now = new Date().toISOString();
  write((d) => d.transaction(() => {
    d.prepare('INSERT INTO playlists (id, name, comment, created_at, changed_at) VALUES (?, ?, ?, ?, ?)').run(id, name, comment, now, now);
    writeItems(d, id, 0, items);
  })());
  return id;
}

/** Each write below answers false when there is no such playlist, and changes nothing. */
export function replaceItems(id: string, items: readonly PlaylistItem[]): boolean {
  return write((d) => d.transaction(() => {
    if (!touch(d, id)) return false;
    d.prepare('DELETE FROM playlist_items WHERE playlist_id = ?').run(id);
    writeItems(d, id, 0, items);
    return true;
  })());
}

export function appendItems(id: string, items: readonly PlaylistItem[]): boolean {
  return write((d) => d.transaction(() => {
    if (!touch(d, id)) return false;
    const { next } = d.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS next FROM playlist_items WHERE playlist_id = ?').get(id) as { next: number };
    writeItems(d, id, next, items);
    return true;
  })());
}

/** Remove by position, as the editor and Subsonic count them. */
export function removeAt(id: string, indexes: readonly number[]): boolean {
  return write((d) => d.transaction(() => {
    const cur = get(id);
    if (!cur) return false;
    const drop = new Set(indexes);
    return replaceItems(id, cur.items.filter((_, i) => !drop.has(i)));
  })());
}

export function updateMeta(id: string, meta: { name?: string; comment?: string }): boolean {
  return write((d) => d.prepare('UPDATE playlists SET name = COALESCE(?, name), comment = COALESCE(?, comment), changed_at = ? WHERE id = ?')
    .run(meta.name ?? null, meta.comment ?? null, new Date().toISOString(), id).changes > 0);
}

export function remove(id: string): boolean {
  return write((d) => d.prepare('DELETE FROM playlists WHERE id = ?').run(id).changes > 0);
}

/** What the store already says about these tracks, for one the library cannot describe any more. */
export function knownItems(trackIds: readonly string[]): Map<string, PlaylistItem> {
  const out = new Map<string, PlaylistItem>();
  const d = reader();
  if (!d) return out;
  const one = d.prepare(`SELECT ${ITEM_COLS} FROM playlist_items WHERE track_id = ? ORDER BY added_at LIMIT 1`);
  for (const id of new Set(trackIds)) {
    const row = one.get(id) as ItemRow | undefined;
    if (row) out.set(id, toItem(row));
  }
  return out;
}

/** Every track any playlist holds, once each, under its latest `addedAt`. */
export function distinctItems(): PlaylistItem[] {
  const d = reader();
  if (!d) return [];
  // SQLite takes the bare columns from the row that holds the MAX.
  return (d.prepare(`
    SELECT track_id, title, artist, album, duration_sec, MAX(added_at) AS added_at, gone
    FROM playlist_items GROUP BY track_id
  `).all() as ItemRow[]).map(toItem);
}

/** Move items to their tracks' new ids. Not an edit: `changed_at` stands. Returns how many items moved. */
export function remapTrackIds(map: ReadonlyMap<string, string>): number {
  return write((d) => {
    const move = d.prepare('UPDATE playlist_items SET track_id = ?, gone = 0 WHERE track_id = ?');
    return d.transaction(() => {
      let moved = 0;
      for (const [old, neu] of map) moved += move.run(neu, old).changes;
      return moved;
    })();
  });
}

export function markGone(trackIds: Iterable<string>, gone: boolean): void {
  write((d) => {
    const set = d.prepare('UPDATE playlist_items SET gone = ? WHERE track_id = ? AND gone <> ?');
    const v = gone ? 1 : 0;
    d.transaction(() => { for (const id of trackIds) set.run(v, id, v); })();
  });
}

// --- backup ---------------------------------------------------------------------

export interface PlaylistsDocument {
  version: 1;
  playlists: Array<StationPlaylist & { items: PlaylistItem[] }>;
}

export function exportDocument(): PlaylistsDocument {
  return { version: 1, playlists: list().map((p) => get(p.id)!) };
}

export function isStoreDocument(raw: unknown): raw is { playlists: unknown[] } {
  return !!raw && typeof raw === 'object' && Array.isArray((raw as { playlists?: unknown }).playlists);
}

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const iso = (v: unknown, fallback: string): string => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : fallback);

/**
 * Bring back a backup's playlists. One the station still has goes back to how
 * the backup had it; one made since the backup is kept, because nothing else
 * holds a copy of it. `dropped` counts records that name no playlist or track.
 */
export function restore(raw: unknown): { restored: number; dropped: number } {
  if (!isStoreDocument(raw)) throw new Error('playlists.json must be an object with playlists');
  const now = new Date().toISOString();
  let dropped = 0;
  let restored = 0;
  write((d) => d.transaction(() => {
    const put = d.prepare('INSERT INTO playlists (id, name, comment, created_at, changed_at) VALUES (?, ?, ?, ?, ?)');
    for (const p of raw.playlists as Array<Record<string, unknown> | null>) {
      const id = text(p?.id);
      const name = text(p?.name)?.trim();
      if (!p || !id?.startsWith(STATION_PLAYLIST_PREFIX) || !name) { dropped++; continue; }
      const items: PlaylistItem[] = [];
      for (const t of (Array.isArray(p.items) ? p.items : []) as Array<Record<string, unknown> | null>) {
        const trackId = text(t?.trackId);
        if (!t || !trackId) { dropped++; continue; }
        items.push({
          trackId, title: text(t.title), artist: text(t.artist), album: text(t.album),
          durationSec: typeof t.durationSec === 'number' && Number.isFinite(t.durationSec) ? t.durationSec : null,
          addedAt: iso(t.addedAt, now), gone: t.gone === true,
        });
      }
      remove(id);
      put.run(id, name, text(p.comment) ?? '', iso(p.createdAt, now), iso(p.changedAt, now));
      writeItems(d, id, 0, items);
      restored++;
    }
  })());
  return { restored, dropped };
}
