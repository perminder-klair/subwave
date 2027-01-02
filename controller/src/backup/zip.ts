// The backup ZIP builder — the half of routes/backup.ts that has two callers.
//
// `GET /backup/export` streams the bytes into an HTTP response; the scheduled
// backup (backup/scheduled.ts) writes the same bytes into STATE_DIR. Both must
// produce the SAME archive — a scheduled zip that differed from a hand-pressed
// one would restore differently, and `POST /backup/import-file` cannot tell
// them apart. Hence one builder rather than a second assembly next to the cron.
//
// What goes in (and what deliberately does not) is documented on the route.
// The short version: settings from the REDACTED view so API keys never leave
// the box, a WAL-safe libraryDb.backup() rather than a raw file copy, and the
// operator media dirs. Host-specific and secret files stay put.
//
// The archive is STREAMED (util/zip-stream.ts), entry by entry, into the
// caller's sink: no member and no archive is ever one Buffer. adm-zip built it
// in memory, reading each source into a Buffer, and Node refuses to read a file
// past 2 GiB, so a station whose library.db grew past that could not back up at
// all ("File size (…) is greater than 2 GiB"). Every member is deflated, as
// adm-zip did, and the media folders are walked the way adm-zip's
// addLocalFolder walks them (same names, directory entries included, a symlink
// that escapes the folder skipped), so a restore sees the same members.
import { createReadStream, existsSync, readFileSync, type Stats } from 'node:fs';
import { lstat, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATE_DIR } from '../config.js';
import * as settings from '../settings.js';
import * as library from '../music/library.js';
import * as libraryDb from '../music/library-db.js';
import * as stationPlaylists from '../music/station-playlists.js';
import { StoreZipWriter, type ZipSink } from '../util/zip-stream.js';

export const BACKUP_FORMAT = 'subwave-backup';
export const BACKUP_VERSION = 1;

// Top-level state files copied verbatim (settings.json + library.db are handled
// specially; manifest.json is generated).
export const INCLUDE_FILES = ['jingles.json', 'jingles.m3u', 'sfx.json', 'sub-flows.json', 'blocklist.json', 'dash-layout.json'] as const;
/** The station's own playlists (state/playlists.db), written as a document. */
export const PLAYLISTS_MEMBER = 'playlists.json';
// Top-level state directories copied whole.
export const INCLUDE_DIRS = [
  'persona-avatars',
  'jingles',
  'sfx',
  'voices',
  'themes',
  'skills',
] as const;

export const appVersion = (() => {
  // Build-arg wins (set from `git describe` by scripts/update.sh and the
  // publish-images CI) so an image built off `develop` reports its true version
  // rather than the stale package.json number, which only bumps on `main`.
  // Mirrors web/next.config.js.
  const fromEnv = process.env.SUBWAVE_BUILD_VERSION;
  if (fromEnv) return fromEnv.replace(/^v/, '');
  try {
    const p = fileURLToPath(new URL('../../package.json', import.meta.url));
    return JSON.parse(readFileSync(p, 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
})();

/** What one written archive came to. */
export interface BackupWriteResult {
  /** Bytes handed to the sink. */
  bytes: number;
  /** Members written, manifest.json included. */
  entries: number;
}

// Chunks read from a source file at a time: large enough to keep zlib busy,
// small enough that a backup's memory never tracks the database's size.
const READ_CHUNK_BYTES = 1 << 20;

/** One member of a media folder, in the order adm-zip's addLocalFolder adds it. */
interface FolderMember {
  name: string;
  path: string;
  stat: Stats;
}

/**
 * Walks `root` like adm-zip's `findFiles` + `addLocalFolder`: readdir order,
 * each directory listed (with a trailing '/') before its contents, symlinks
 * followed only while they resolve inside the folder (GHSA-wx42-xcp7-pgr4), and
 * a directory reached twice through a link walked once.
 */
async function folderMembers(root: string, zipDir: string): Promise<FolderMember[]> {
  const rootReal = await realpath(root);
  const visited = new Set<string>([rootReal]);
  const out: FolderMember[] = [];
  const escapes = async (p: string): Promise<boolean> => {
    if (!(await lstat(p)).isSymbolicLink()) return false;
    const real = await realpath(p).catch(() => null);
    if (real === null) return true; // dangling or unresolvable: not followed
    return !(real === rootReal || real.startsWith(rootReal + sep));
  };
  const walk = async (dir: string): Promise<void> => {
    for (const file of await readdir(dir)) {
      const p = join(dir, file);
      if (await escapes(p)) continue;
      const st = await stat(p);
      const rel = relative(root, p).split(sep).join('/');
      out.push({ name: `${zipDir}/${rel}${st.isDirectory() ? '/' : ''}`, path: p, stat: st });
      if (st.isDirectory()) {
        const real = await realpath(p);
        if (!visited.has(real)) {
          visited.add(real);
          await walk(p);
        }
      }
    }
  };
  await walk(root);
  return out;
}

/** A file's bytes as a stream of bounded chunks; empty for anything not a file. */
function fileBody(path: string, st: Stats): AsyncIterable<Uint8Array> | Iterable<Uint8Array> {
  return st.isFile() ? createReadStream(path, { highWaterMark: READ_CHUNK_BYTES }) : [];
}

/**
 * Write the station snapshot into `sink`, one member at a time.
 *
 * The sink is awaited per chunk, so a slow consumer (an HTTP download, a disk)
 * paces the read. A failure part-way rejects: the bytes already sent are not a
 * valid archive, so the caller must discard them (unlink the temp, drop the
 * connection), never finish them.
 *
 * The tmp dir the WAL-safe DB copy lands in is managed here and gone by the
 * time this settles.
 */
export async function writeBackupZip(sink: ZipSink): Promise<BackupWriteResult> {
  let tmpDir: string | null = null;
  try {
    await settings.load();
    // keepNames: a media file is restored under exactly the name settings and
    // the sidecars point at, as adm-zip kept it, never a normalised one.
    const zip = new StoreZipWriter(sink, { keepNames: true });
    const names: string[] = [];
    const addBuffer = async (name: string, data: Buffer) => {
      await zip.add(name, [data], { size: data.length, deflate: true });
      names.push(name);
    };
    const addPath = async (name: string, path: string, st: Stats) => {
      await zip.add(name, fileBody(path, st), { size: st.isFile() ? st.size : 0, mtime: st.mtime, deflate: true });
      names.push(name);
    };

    // Settings — redacted so API keys / webhook auth never leave the box. This
    // object also carries shows + schedule, so they round-trip too.
    await addBuffer('settings.json', Buffer.from(JSON.stringify(settings.getRedacted(), null, 2)));

    // Tag DB — consistent online backup (WAL-safe), not a raw file copy, taken
    // through the open handle whenever there is one, file at the path or not: a
    // library.db deleted under a running controller is held only by that handle,
    // and this is the backup the library file watch asks for before a restart
    // (music/library-file-watch.ts). With the handle closed, no file means no
    // library, and none is created just to back it up.
    if (libraryDb.isOpen() || existsSync(join(STATE_DIR, 'library.db'))) {
      tmpDir = await mkdtemp(join(tmpdir(), 'subwave-backup-'));
      const dbTmp = join(tmpDir, 'library.db');
      await library.load(); // ensure the DB handle is open before backing up
      await libraryDb.backup(dbTmp);
      await addPath('library.db', dbTmp, await stat(dbTmp));
    }

    // The station's own playlists, as a document rather than the database file:
    // it restores through its owner (music/station-playlists.ts). From the open
    // store when there is one, like the library above, and never created.
    if (stationPlaylists.isOpen() || existsSync(join(STATE_DIR, 'playlists.db'))) {
      await stationPlaylists.load();
      await addBuffer(PLAYLISTS_MEMBER, Buffer.from(JSON.stringify(stationPlaylists.exportDocument())));
    }

    for (const f of INCLUDE_FILES) {
      const p = join(STATE_DIR, f);
      if (existsSync(p)) await addPath(f, p, await stat(p));
    }
    for (const d of INCLUDE_DIRS) {
      const p = join(STATE_DIR, d);
      if (!existsSync(p)) continue;
      for (const m of await folderMembers(p, d)) await addPath(m.name, m.path, m.stat);
    }

    // Listed BEFORE the manifest is added, so `contents` never names itself.
    const manifest = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      appVersion,
      createdAt: new Date().toISOString(),
      contents: [...names],
    };
    await addBuffer('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
    await zip.finish();

    return { bytes: zip.bytes, entries: zip.count };
  } finally {
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The whole archive as one Buffer. For tests and small fixtures only: holding
 * the archive in memory is exactly what a large station cannot do, so no
 * route or job calls this.
 */
export async function backupZipBuffer(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  await writeBackupZip(async (chunk) => { chunks.push(chunk); });
  return Buffer.concat(chunks);
}
