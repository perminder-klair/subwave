// The station's own playlists: state/playlists.db, two tables.
//
// A music server's playlist lives on that server, so a source without playlists
// (a folder of files) had none, a combined library could not mix two servers in
// one, and a source switch left them all behind. These belong to the station.
//
// Kept OUTSIDE library.db on purpose, as the blocklist is: a library reset wipes
// that file, and a playlist is the operator's work, not something a walk can
// rebuild. Only the controller writes it; the tagger child also opens it, to read
// seeds (seed-selector.ts). Writes are rare and each is one short synchronous
// transaction, so it stays in SQLite's default rollback journal: no -wal beside
// it, and a reader in the other process waits out a write.
//
// An item is a track id plus what the track was called when it was added. The id
// is what airs; the words are what re-links it when every id changes (settle, in
// music/playlists.ts) and what the editor shows for a track the library lost.
//
// This module only stores. What an item means now (airable, missing) and which
// playlists live here at all are music/playlists.ts.

import Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { STATION_PLAYLIST_PREFIX } from '../schemas/playlist.js';
import { setAsideUnreadable } from '../util/set-aside.js';

const FILE = `${config.stateDir}/playlists.db`;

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

/** Open the store. A file SQLite cannot read is set aside; any other failure (no space, no permission) is thrown. */
export async function load(): Promise<void> {
  if (db) return;
  opening ??= (async () => {
    try {
      db = openFile();
    } catch (err) {
      const code = String((err as { code?: unknown }).code ?? '');
      if (!/^SQLITE_(NOTADB|CORRUPT)/.test(code)) throw err;
      if (!(await setAsideUnreadable(FILE, '[station-playlists]', err))) throw err;
      db = openFile();
    }
  })().finally(() => { opening = null; });
  await opening;
}

export function close(): void {
  db?.close();
  db = null;
}

/** Whether the store is open: the backup reads it from here even when its file is gone. */
export function isOpen(): boolean {
  return db !== null;
}

function required(): Database.Database {
  if (!db) throw new Error('station playlists are not loaded: call load() first');
  return db;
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
  return required().prepare(`
    SELECT ${HEAD_COLS}, COUNT(i.track_id) AS songCount, COALESCE(SUM(i.duration_sec), 0) AS durationSec
    FROM playlists p LEFT JOIN playlist_items i ON i.playlist_id = p.id
    GROUP BY p.id ORDER BY p.name COLLATE NOCASE, p.id
  `).all() as StationPlaylistSummary[];
}

export function get(id: string): (StationPlaylist & { items: PlaylistItem[] }) | null {
  const head = required().prepare(`SELECT ${HEAD_COLS} FROM playlists p WHERE p.id = ?`).get(id) as StationPlaylist | undefined;
  if (!head) return null;
  const rows = required().prepare(`SELECT ${ITEM_COLS} FROM playlist_items WHERE playlist_id = ? ORDER BY position`).all(id) as ItemRow[];
  return { ...head, items: rows.map(toItem) };
}

function writeItems(id: string, from: number, items: readonly PlaylistItem[]): void {
  const put = required().prepare(`INSERT INTO playlist_items (playlist_id, position, ${ITEM_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  items.forEach((t, i) => put.run(id, from + i, t.trackId, t.title, t.artist, t.album, t.durationSec, t.addedAt, t.gone ? 1 : 0));
}

const touch = (id: string) =>
  required().prepare('UPDATE playlists SET changed_at = ? WHERE id = ?').run(new Date().toISOString(), id).changes > 0;

export function create(name: string, items: readonly PlaylistItem[], comment = ''): string {
  const id = `${STATION_PLAYLIST_PREFIX}${randomBytes(8).toString('hex')}`;
  const now = new Date().toISOString();
  required().transaction(() => {
    required().prepare('INSERT INTO playlists (id, name, comment, created_at, changed_at) VALUES (?, ?, ?, ?, ?)').run(id, name, comment, now, now);
    writeItems(id, 0, items);
  })();
  return id;
}

/** Each write below answers false when there is no such playlist, and changes nothing. */
export function replaceItems(id: string, items: readonly PlaylistItem[]): boolean {
  return required().transaction(() => {
    if (!touch(id)) return false;
    required().prepare('DELETE FROM playlist_items WHERE playlist_id = ?').run(id);
    writeItems(id, 0, items);
    return true;
  })();
}

export function appendItems(id: string, items: readonly PlaylistItem[]): boolean {
  return required().transaction(() => {
    if (!touch(id)) return false;
    const { next } = required().prepare('SELECT COALESCE(MAX(position) + 1, 0) AS next FROM playlist_items WHERE playlist_id = ?').get(id) as { next: number };
    writeItems(id, next, items);
    return true;
  })();
}

/** Remove by position, as the editor and Subsonic count them. */
export function removeAt(id: string, indexes: readonly number[]): boolean {
  return required().transaction(() => {
    const cur = get(id);
    if (!cur) return false;
    const drop = new Set(indexes);
    return replaceItems(id, cur.items.filter((_, i) => !drop.has(i)));
  })();
}

export function updateMeta(id: string, meta: { name?: string; comment?: string }): boolean {
  return required().prepare('UPDATE playlists SET name = COALESCE(?, name), comment = COALESCE(?, comment), changed_at = ? WHERE id = ?')
    .run(meta.name ?? null, meta.comment ?? null, new Date().toISOString(), id).changes > 0;
}

export function remove(id: string): boolean {
  return required().prepare('DELETE FROM playlists WHERE id = ?').run(id).changes > 0;
}

/** What the store already says about these tracks, for one the library cannot describe any more. */
export function knownItems(trackIds: readonly string[]): Map<string, PlaylistItem> {
  const one = required().prepare(`SELECT ${ITEM_COLS} FROM playlist_items WHERE track_id = ? ORDER BY added_at LIMIT 1`);
  const out = new Map<string, PlaylistItem>();
  for (const id of new Set(trackIds)) {
    const row = one.get(id) as ItemRow | undefined;
    if (row) out.set(id, toItem(row));
  }
  return out;
}

/** Every track any playlist holds, once each, under its latest `addedAt`. */
export function distinctItems(): PlaylistItem[] {
  // SQLite takes the bare columns from the row that holds the MAX.
  return (required().prepare(`
    SELECT track_id, title, artist, album, duration_sec, MAX(added_at) AS added_at, gone
    FROM playlist_items GROUP BY track_id
  `).all() as ItemRow[]).map(toItem);
}

/** Move items to their tracks' new ids. Not an edit: `changed_at` stands. Returns how many items moved. */
export function remapTrackIds(map: ReadonlyMap<string, string>): number {
  const move = required().prepare('UPDATE playlist_items SET track_id = ?, gone = 0 WHERE track_id = ?');
  return required().transaction(() => {
    let moved = 0;
    for (const [old, neu] of map) moved += move.run(neu, old).changes;
    return moved;
  })();
}

export function markGone(trackIds: Iterable<string>, gone: boolean): void {
  const set = required().prepare('UPDATE playlist_items SET gone = ? WHERE track_id = ? AND gone <> ?');
  const v = gone ? 1 : 0;
  required().transaction(() => { for (const id of trackIds) set.run(v, id, v); })();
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
  required().transaction(() => {
    const put = required().prepare('INSERT INTO playlists (id, name, comment, created_at, changed_at) VALUES (?, ?, ?, ?, ?)');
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
      writeItems(id, 0, items);
      restored++;
    }
  })();
  return { restored, dropped };
}
