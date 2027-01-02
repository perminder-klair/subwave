// Exports omit host secrets and live state, using redacted settings (#404).
// Upload and disk restore share applyBackupZip; disk restore bypasses proxy caps (#612).
// Scheduled exports share the assembly path (#1570).
// Nothing here may hold library.db as one Buffer or read/write it in one call:
// Node refuses a file read or a single write past 2 GiB, and a station's DB
// passes that. The export streams, a stored file is sent as a stream, and the
// DB member is inflated into its temp file chunk by chunk (extractDbMember).
import express from 'express';
import AdmZip from 'adm-zip';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, open, rm, readdir, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';
import { STATE_DIR } from '../config.js';
import * as settings from '../settings.js';
import * as library from '../music/library.js';
import * as libraryDb from '../music/library-db.js';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  INCLUDE_DIRS,
  INCLUDE_FILES,
  PLAYLISTS_MEMBER,
  writeBackupZip,
} from '../backup/zip.js';
import { isScheduledBackupName } from '../backup/pure.js';
import { clearUserThemeCache, themeIdsAfterImport } from '../themes.js';
import { migrateImportedPersona } from '../personas/import-migration.js';
import { requireAdmin } from '../middleware/auth.js';
import * as jingles from '../broadcast/jingles.js';
import * as sfx from '../broadcast/sfx.js';
import * as subFlows from '../music/sub-flow.js';
import * as blocklist from '../music/blocklist.js';
import * as stationPlaylists from '../music/station-playlists.js';
import { clearWalk } from '../music/library-walk.js';
import {
  SKILL_BUNDLE_MAX_BYTES,
  restoreSkillMembers,
  skillMemberOf,
  type SkillMember,
} from '../skills/install.js';
import { isSafeZipEntry, readZipEntryCapped } from '../util/zip-entry.js';
import { stripManagedSettings } from '../setup/hosted.js';
import { forgetLibraryReport } from '../music/db-maintenance-state.js';

export const router = express.Router();

// Everything an import may write under STATE_DIR (settings.json / library.db
// are handled separately).
const RESTORABLE = new Set<string>([...INCLUDE_FILES, ...INCLUDE_DIRS]);

// Members that are never extracted as-is. The sidecars go through the module
// that owns them (jingles.restoreMeta / sfx.restoreMeta) — the same name rules
// those modules apply to a bundled or uploaded file — and jingles.m3u is not
// read at all: it is regenerated from the restored jingles.json. skills/** goes
// through the skill import's guards, so any tool.mjs arrives quarantined.
// blocklist.json goes through blocklist.restore (the boot parser, and the live
// in-memory list, which a file copy would leave stale until a restart).
const ROUTED_FILES = new Set<string>(['jingles.json', 'jingles.m3u', 'sfx.json', 'sub-flows.json', 'blocklist.json']);

// manifest.json, settings.json, a theme and a sidecar are read into memory, so
// each is bounded by its DECLARED size before it is inflated. Generous: a
// settings.json is tens of kilobytes.
const JSON_MEMBER_MAX_BYTES = 16 * 1024 * 1024;
// About 200 bytes a track, and too large a member refuses the whole restore.
const PLAYLISTS_MEMBER_MAX_BYTES = 128 * 1024 * 1024;

function topSegment(entryName: string): string {
  return entryName.replace(/\\/g, '/').split('/')[0];
}

// Parse a JSON member, or say why it can't be. `null` data = absent.
function readJsonMember(zip: AdmZip, name: string, maxBytes = JSON_MEMBER_MAX_BYTES): { data: unknown } | { error: string } | null {
  const entry = zip.getEntry(name);
  if (!entry) return null;
  const buf = readZipEntryCapped(entry, maxBytes);
  if (!buf) return { error: `${name} is too large` };
  try {
    return { data: JSON.parse(buf.toString('utf8')) };
  } catch {
    return { error: `corrupt ${name}` };
  }
}

// A sidecar's one structural requirement, checked before anything is written.
function isSidecar(data: unknown): boolean {
  const items = (data as any)?.items;
  return !!items && typeof items === 'object' && !Array.isArray(items);
}

// A sink that writes into a response, waiting on back-pressure. A client that
// goes away rejects the next write, which stops the archive.
//
// Each wait races 'drain' against 'close', then aborts the loser: a bare
// once() keeps its listener (and its 'error' listener) until the event fires,
// so every back-pressured chunk of a large export left two on the response,
// tens of thousands by the end, and a MaxListenersExceededWarning in the log.
export function responseSink(
  res: Pick<express.Response, 'headersSent' | 'destroyed' | 'writableEnded' | 'write'> & NodeJS.EventEmitter,
  onFirstChunk: () => void,
) {
  return async (chunk: Buffer) => {
    if (!res.headersSent) onFirstChunk();
    if (res.destroyed || res.writableEnded) throw new Error('the download was closed');
    if (!res.write(chunk)) {
      const settled = new AbortController();
      const { signal } = settled;
      try {
        await Promise.race([
          once(res, 'drain', { signal }),
          once(res, 'close', { signal }).then(() => { throw new Error('the download was closed'); }),
        ]);
      } finally {
        // The loser rejects with an AbortError the race has already observed.
        settled.abort();
      }
    }
  };
}

router.get('/backup/export', requireAdmin, async (req, res) => {
  const stamp = new Date().toISOString().slice(0, 10);
  try {
    await writeBackupZip(responseSink(res, () => {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="subwave-backup-${stamp}.zip"`,
      );
    }));
    res.end();
  } catch (err: any) {
    // Before the first byte the operator gets the reason; after it, the
    // archive is already half sent and only a dropped connection is honest
    // (a completed response would download as a corrupt zip).
    if (!res.headersSent) res.status(500).json({ error: err.message });
    else res.destroy(err);
  }
});

// The archive's DB member is unusable: the restore is refused (400). Anything
// else extractDbMember throws (a full disk) is the station's, not the file's.
class DamagedDbMember extends Error {}

// The DB member, inflated into `dest` chunk by chunk and checked against the
// CRC-32 and size its header declares. adm-zip's extractEntryTo inflates the
// member into one Buffer and writes it with one call, which Node refuses past
// 2 GiB. Throws DamagedDbMember when the member itself is at fault.
async function extractDbMember(entry: AdmZip.IZipEntry, dest: string): Promise<void> {
  const method = entry.header.method;
  if (method !== 0 && method !== 8) throw new DamagedDbMember(`library.db in backup uses an unsupported compression (${method})`);
  // A view of the archive's bytes, not a copy (adm-zip slices its input).
  const raw = entry.getCompressedData();
  let crc = 0;
  let size = 0;
  const source = Readable.from((function* () {
    for (let at = 0; at < raw.length; at += 1 << 20) yield raw.subarray(at, Math.min(raw.length, at + (1 << 20)));
  })());
  const count = async function* (src: AsyncIterable<Buffer>) {
    for await (const chunk of src) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      yield chunk;
    }
  };
  try {
    if (method === 8) await pipeline(source, createInflateRaw(), count, createWriteStream(dest));
    else await pipeline(source, count, createWriteStream(dest));
  } catch (err) {
    // An inflate error names zlib's internals; the operator needs the member.
    // A write failure (disk full) is said as it is.
    const why = err instanceof Error ? err.message : String(err);
    const zlibError = typeof (err as any)?.code === 'string' && (err as any).code.startsWith('Z_');
    if (zlibError) throw new DamagedDbMember(`library.db in backup is damaged (${why})`);
    throw new Error(`could not extract library.db: ${why}`);
  }
  if (size !== Number(entry.header.size) || (crc >>> 0) !== (Number(entry.header.crc) >>> 0)) {
    throw new DamagedDbMember('library.db in backup is damaged (its size or checksum does not match)');
  }
}

// Carries its own HTTP status so validation failures surface as 400s and only
// genuine surprises fall through to a 500. Both restore routes return it verbatim.
type RestoreOutcome =
  | {
    ok: true; status: 200; restored: string[]; requiresRestart: boolean;
    // Members left out by a guard, and skills whose code waits for review.
    skipped: string[]; skillsAwaitingReview: string[];
    // Hosted: settings paths the box agent owns, left as they were (setup/hosted.ts).
    managed: string[];
  }
  | { ok: false; status: number; error: string };

// Shared restore core. Validates the manifest before touching any state.
async function applyBackupZip(body: Buffer): Promise<RestoreOutcome> {
  if (!Buffer.isBuffer(body) || body.length === 0) {
    return { ok: false, status: 400, error: 'expected a zip file body' };
  }

  let zip: AdmZip;
  try {
    zip = new AdmZip(body);
  } catch {
    return { ok: false, status: 400, error: 'not a valid zip file' };
  }

  const manifestRead = readJsonMember(zip, 'manifest.json');
  if (!manifestRead) {
    return { ok: false, status: 400, error: 'missing manifest.json — not a SUB/WAVE backup' };
  }
  if ('error' in manifestRead) return { ok: false, status: 400, error: manifestRead.error };
  const manifest: any = manifestRead.data;
  if (manifest?.format !== BACKUP_FORMAT) {
    return { ok: false, status: 400, error: 'not a SUB/WAVE backup' };
  }
  if (manifest?.version !== BACKUP_VERSION) {
    return { ok: false, status: 400, error: `unsupported backup version: ${manifest?.version}` };
  }

  const settingsRead = readJsonMember(zip, 'settings.json');
  let settingsPatch: Record<string, unknown> | null = null;
  let managed: string[] = [];
  if (settingsRead) {
    if ('error' in settingsRead) return { ok: false, status: 400, error: `${settingsRead.error} in backup` };
    const parsed = settingsRead.data;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'settings.json must be a settings object' };
    }
    settingsPatch = { ...parsed };
    if (Array.isArray(settingsPatch.personas)) {
      settingsPatch.personas = settingsPatch.personas.map(migrateImportedPersona);
    }
    // Hosted: a backup from a self-hosted station carries its own LLM route,
    // voice engine, embedding route, persona engine pins and listener ceiling.
    // Those are the box agent's, so they stay as they are, as on any other save.
    ({ patch: settingsPatch, dropped: managed } = stripManagedSettings(settingsPatch, {
      defaultEngine: settings.get()?.tts?.defaultEngine,
    }));
    const themes = new Map<string, string>();
    for (const entry of zip.getEntries()) {
      const name = entry.entryName.replace(/\\/g, '/');
      if (!entry.isDirectory && name === `themes/${basename(name)}` && name.endsWith('.json')) {
        const buf = readZipEntryCapped(entry, JSON_MEMBER_MAX_BYTES);
        if (!buf) return { ok: false, status: 400, error: `${name} is too large` };
        themes.set(basename(name), buf.toString('utf8'));
      }
    }
    const themeIds = await themeIdsAfterImport(themes);
    // A hosted ceiling may switch off the backup's Alexa mount: that falls back
    // to MP3 rather than refusing the restore. The dry run and the apply below
    // pass the same option, so they reach the same answer.
    try {
      await settings.prepareUpdate(settingsPatch, { themeIds, alexaCeilingFallback: true });
    } catch (err) {
      return { ok: false, status: 400, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // The routed members, read and checked before anything is written, so a bad
  // one refuses the restore rather than landing half of it.
  const sidecars: { file: 'jingles.json' | 'sfx.json'; data: unknown }[] = [];
  const flowBackup = readJsonMember(zip, 'sub-flows.json');
  if (flowBackup && 'error' in flowBackup) return { ok: false, status: 400, error: `${flowBackup.error} in backup` };
  if (flowBackup && 'data' in flowBackup) {
    try { subFlows.validateBackup(flowBackup.data); }
    catch { return { ok: false, status: 400, error: 'invalid sub-flows.json in backup' }; }
  }
  for (const file of ['jingles.json', 'sfx.json'] as const) {
    const read = readJsonMember(zip, file);
    if (!read) continue;
    if ('error' in read) return { ok: false, status: 400, error: `${read.error} in backup` };
    if (!isSidecar(read.data)) return { ok: false, status: 400, error: `${file} in backup is not a sidecar` };
    sidecars.push({ file, data: read.data });
  }
  // The never-play list, checked here for the same reason. A backup made
  // before it was included has none, and the station's list is left alone.
  let blocklistDoc: unknown = undefined;
  const blocklistRead = readJsonMember(zip, 'blocklist.json');
  if (blocklistRead) {
    if ('error' in blocklistRead) return { ok: false, status: 400, error: `${blocklistRead.error} in backup` };
    if (!blocklist.isStoreDocument(blocklistRead.data)) {
      return { ok: false, status: 400, error: 'blocklist.json in backup is not a never-play list' };
    }
    blocklistDoc = blocklistRead.data;
  }
  // The station's own playlists, likewise.
  let playlistsDoc: unknown = undefined;
  const playlistsRead = readJsonMember(zip, PLAYLISTS_MEMBER, PLAYLISTS_MEMBER_MAX_BYTES);
  if (playlistsRead) {
    if ('error' in playlistsRead) return { ok: false, status: 400, error: `${playlistsRead.error} in backup` };
    if (!stationPlaylists.isStoreDocument(playlistsRead.data)) {
      return { ok: false, status: 400, error: `${PLAYLISTS_MEMBER} in backup is not a playlist list` };
    }
    playlistsDoc = playlistsRead.data;
  }
  const skillMembers: SkillMember[] = [];
  const skipped: string[] = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory || topSegment(entry.entryName) !== 'skills') continue;
    if (!isSafeZipEntry(entry.entryName)) continue;
    const member = skillMemberOf(entry.entryName);
    if ('reason' in member) {
      skipped.push(`${entry.entryName}: ${member.reason}`);
      continue;
    }
    const data = readZipEntryCapped(entry, SKILL_BUNDLE_MAX_BYTES);
    if (!data) return { ok: false, status: 400, error: `${entry.entryName} is too large for a skill file` };
    skillMembers.push({ ...member, data });
  }

  const restored: string[] = [];
  let requiresRestart = false;
  let tmpDir: string | null = null;
  let blocklistRestored = false;
  try {
    // 0) Tag DB, inflated to tmp and checked BEFORE anything is written, like
    //    every other member above: a damaged or unreadable DB refuses the
    //    restore rather than failing at step 3 with media and settings already
    //    replaced. It is swapped in at step 3, after settings.
    const dbEntry = zip.getEntry('library.db');
    let dbTmp: string | null = null;
    if (dbEntry) {
      tmpDir = await mkdtemp(join(tmpdir(), 'subwave-restore-'));
      dbTmp = join(tmpDir, 'library.db');
      try {
        await extractDbMember(dbEntry, dbTmp);
      } catch (err) {
        if (err instanceof DamagedDbMember) return { ok: false, status: 400, error: err.message };
        throw err;
      }
    }

    // 1) Media — must run BEFORE settings.update(): settings validation resolves
    //    theme.active / shows[].themeId against themes read from state/themes/,
    //    so a custom theme not yet on disk aborts the whole restore (#917).
    //    Clear the user-theme cache after extracting.
    const touched = new Set<string>();
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const name = entry.entryName;
      if (name === 'manifest.json' || name === 'settings.json' || name === 'library.db') continue;
      if (!isSafeZipEntry(name) || !RESTORABLE.has(topSegment(name))) continue;
      // Routed root files have no children; extraction collapses aliases like sfx.json/.
      if (ROUTED_FILES.has(topSegment(name)) || topSegment(name) === 'skills') continue;
      zip.extractEntryTo(entry, STATE_DIR, true, true);
      touched.add(topSegment(name));
    }
    if (touched.has('themes')) clearUserThemeCache();
    for (const t of touched) restored.push(t);

    // 1b) Sidecars through their owners; the playlist is rebuilt, never copied.
    for (const { file, data } of sidecars) {
      const { dropped } = file === 'jingles.json'
        ? await jingles.restoreMeta(data)
        : await sfx.restoreMeta(data);
      for (const name of dropped) skipped.push(`${file}: "${name}" is not a usable entry`);
      restored.push(file);
    }
    if (flowBackup && 'data' in flowBackup) {
      subFlows.restore(flowBackup.data);
      restored.push('sub-flows.json');
    }
    if (blocklistDoc !== undefined) {
      const { dropped } = await blocklist.restore(blocklistDoc);
      if (dropped) skipped.push(`blocklist.json: ${dropped} unusable record(s)`);
      restored.push('blocklist.json');
      blocklistRestored = true;
    }

    if (playlistsDoc !== undefined) {
      await stationPlaylists.load();
      const { dropped } = stationPlaylists.restore(playlistsDoc);
      if (dropped) skipped.push(`${PLAYLISTS_MEMBER}: ${dropped} unusable record(s)`);
      restored.push(PLAYLISTS_MEMBER);
    }

    // 1c) Skills through the import's guards: any tool.mjs not already live
    //     (or shipped in this image) waits as tool.mjs.pending for review.
    let skillsAwaitingReview: string[] = [];
    if (skillMembers.length) {
      const result = await restoreSkillMembers(skillMembers);
      skipped.push(...result.skipped);
      skillsAwaitingReview = result.quarantined;
      if (result.restored.length) restored.push('skills');
    }

    // 2) Settings — via update() so the 'set' apiKey sentinel keeps existing keys
    //    and liquidsoap_*.txt + schedule.json are regenerated.
    if (settingsPatch) {
      const result = await settings.update(settingsPatch, { alexaCeilingFallback: true });
      requiresRestart = Boolean(result.requiresRestart);
      for (const note of result.notes ?? []) skipped.push(`settings.json: ${note}`);
      restored.push('settings.json');
    }

    // 3) Tag DB — swap in the copy step 0 extracted and checked, reopen.
    if (dbTmp) {
      // The restored table is not the walk the stamp describes: hearts wait for
      // the next clean walk (music/library-walk.ts). Cleared before the swap, so
      // a swap that fails half-way still reads as unsettled.
      clearWalk();
      await libraryDb.restoreFromFile(dbTmp);
      await library.reload();
      // The maintenance card's report described the file just replaced.
      forgetLibraryReport(STATE_DIR);
      restored.push('library.db');
    }

    return { ok: true, status: 200, restored, requiresRestart, skipped, skillsAwaitingReview, managed };
  } finally {
    // As after any list edit, the queue and the coast playlist drop what the
    // restored list blocks. Last, so the coast rebuilds with the restored
    // settings and library.db, and in `finally`, so a later step that throws
    // cannot leave a restored list live with its blocked tracks still queued.
    // Loaded here, not at the top: blocklist-effects reaches the queue and the
    // scheduler, whose settings watcher rebuilds the coast on every policy
    // change, and a process that only loads this route must not start it
    // (scripts/backup-route-imports.test.ts). Boot loads both anyway.
    if (blocklistRestored) (await import('../broadcast/blocklist-effects.js')).applyBlocklistChange();
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Body is the raw zip; the global express.json parser caps at 600kb, hence the
// route-scoped raw parser. The 500mb cap here is not the only gate — proxies cap
// request bodies too, so oversized uploads go via /backup/import-file (#612).
router.post(
  '/backup/import',
  requireAdmin,
  express.raw({ type: () => true, limit: '500mb' }),
  async (req, res) => {
    try {
      const outcome = await applyBackupZip(req.body);
      if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
      res.json({
        ok: true,
        restored: outcome.restored,
        requiresRestart: outcome.requiresRestart,
        skipped: outcome.skipped,
        skillsAwaitingReview: outcome.skillsAwaitingReview,
        ...(outcome.managed.length ? { managed: outcome.managed } : {}),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  },
);

// Only top-level *.zip names, so the disk routes can never read outside STATE_DIR.
function isSafeBackupName(name: string): boolean {
  if (typeof name !== 'string' || !name) return false;
  if (basename(name) !== name) return false;
  return name.toLowerCase().endsWith('.zip');
}

// Lists every top-level zip in STATE_DIR, newest first, including ones the
// operator hand-copied there (#612). `auto` uses the same name grammar retention
// prunes by (#1570) so the list can't disagree with the sweep.
router.get('/backup/restorable', requireAdmin, async (_req, res) => {
  try {
    const names = await readdir(STATE_DIR).catch(() => [] as string[]);
    const files: { name: string; size: number; mtime: string; auto: boolean }[] = [];
    for (const name of names) {
      if (!isSafeBackupName(name)) continue;
      try {
        const st = await stat(join(STATE_DIR, name));
        if (!st.isFile()) continue;
        files.push({
          name,
          size: st.size,
          mtime: st.mtime.toISOString(),
          auto: isScheduledBackupName(name),
        });
      } catch {
        /* vanished between readdir and stat — skip */
      }
    }
    files.sort((a, b) => b.mtime.localeCompare(a.mtime));
    res.json({ stateDir: STATE_DIR, files });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Downloads an EXISTING zip rather than building a fresh one, so a scheduled
// backup can leave the disk it protects (#1570).
router.get('/backup/file/:name', requireAdmin, async (req, res) => {
  try {
    const name = req.params.name;
    if (!isSafeBackupName(name)) {
      return res.status(400).json({ error: 'invalid backup file name' });
    }
    const path = join(STATE_DIR, name);
    if (!existsSync(path)) {
      return res.status(404).json({ error: `no such backup in state dir: ${name}` });
    }
    const { size } = await stat(path);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Content-Length', String(size));
    // Streamed: a stored archive can be larger than one file read allows.
    await pipeline(createReadStream(path), res);
  } catch (err: any) {
    if (!res.headersSent) res.status(500).json({ error: err.message });
    else res.destroy(err);
  }
});

// A whole file into one Buffer, read in chunks: fs.readFile refuses a file
// past 2 GiB, which an archive of a large station can reach.
async function readWholeFile(path: string): Promise<Buffer> {
  const fh = await open(path, 'r');
  try {
    const { size } = await fh.stat();
    const buf = Buffer.allocUnsafe(size);
    let at = 0;
    while (at < size) {
      const { bytesRead } = await fh.read(buf, at, Math.min(size - at, 1 << 30), at);
      if (bytesRead === 0) break;
      at += bytesRead;
    }
    return at === size ? buf : buf.subarray(0, at);
  } finally {
    await fh.close();
  }
}

// Body is a tiny JSON `{ file }`; the zip is read off disk, sidestepping proxy
// request-body caps (#612).
router.post('/backup/import-file', requireAdmin, async (req, res) => {
  try {
    const file = (req.body && (req.body as any).file) as unknown;
    if (!isSafeBackupName(file as string)) {
      return res.status(400).json({ error: 'invalid backup file name' });
    }
    const path = join(STATE_DIR, file as string);
    if (!existsSync(path)) {
      return res.status(404).json({ error: `no such backup in state dir: ${file}` });
    }
    const body = await readWholeFile(path);
    const outcome = await applyBackupZip(body);
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    res.json({
      ok: true,
      restored: outcome.restored,
      requiresRestart: outcome.requiresRestart,
      skipped: outcome.skipped,
      skillsAwaitingReview: outcome.skillsAwaitingReview,
      ...(outcome.managed.length ? { managed: outcome.managed } : {}),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});
