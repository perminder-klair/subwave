// Shared streamed backup builder for the manual export and scheduled backup.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATE_DIR } from '../config.js';
import * as settings from '../settings.js';
import * as library from '../music/library.js';
import * as libraryDb from '../music/library-db.js';
import * as sleeveNotesDb from '../sleeve-notes/db.js';

export const BACKUP_FORMAT = 'subwave-backup';
export const BACKUP_VERSION = 1;
export const INCLUDE_FILES = ['jingles.json', 'jingles.m3u', 'sfx.json', 'blocklist.json'] as const;
export const INCLUDE_DIRS = ['persona-avatars', 'jingles', 'sfx', 'voices', 'themes', 'skills'] as const;

export const appVersion = (() => {
  const fromEnv = process.env.SUBWAVE_BUILD_VERSION;
  if (fromEnv) return fromEnv.replace(/^v/, '');
  try {
    const p = fileURLToPath(new URL('../../package.json', import.meta.url));
    return JSON.parse(readFileSync(p, 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
})();

export interface BackupArchiveFile {
  path: string;
  bytes: number;
  cleanup(): Promise<void>;
}

type ArchiveInput = {
  output: string;
  files: Array<{ path: string; name: string }>;
  directories: Array<{ path: string; name: string }>;
  manifest: { format: string; version: number; appVersion: string; createdAt: string };
};

async function writeZipInChild(input: ArchiveInput): Promise<void> {
  const worker = spawn('python3', [fileURLToPath(new URL('../../scripts/stream-backup-zip.py', import.meta.url))], {
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  worker.stderr.setEncoding('utf8');
  worker.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  const finished = new Promise<void>((resolve, reject) => {
    worker.once('error', reject);
    worker.once('close', code => code === 0 ? resolve() : reject(new Error(stderr.trim() || `Backup archive worker exited (${code})`)));
  });
  worker.stdin.end(JSON.stringify(input));
  await finished;
}

/** Build a streamed ZIP in a temporary directory; the caller owns its cleanup. */
export async function buildBackupZip(): Promise<BackupArchiveFile> {
  const tmpDir = await mkdtemp(join(tmpdir(), 'subwave-backup-'));
  const output = join(tmpDir, 'backup.zip');
  try {
    await settings.load();
    const files: ArchiveInput['files'] = [];
    const directories: ArchiveInput['directories'] = [];
    const settingsPath = join(tmpDir, 'settings.json');
    await writeFile(settingsPath, JSON.stringify(settings.getRedacted(), null, 2));
    files.push({ path: settingsPath, name: 'settings.json' });

    if (existsSync(join(STATE_DIR, 'library.db'))) {
      const dbTmp = join(tmpDir, 'library.db');
      await library.load();
      await libraryDb.backup(dbTmp);
      files.push({ path: dbTmp, name: 'library.db' });
    }
    if (existsSync(sleeveNotesDb.DB_PATH)) {
      const notesTmp = join(tmpDir, 'sleeve-notes.db');
      await sleeveNotesDb.backup(notesTmp);
      files.push({ path: notesTmp, name: 'sleeve-notes.db' });
    }
    for (const name of INCLUDE_FILES) {
      const path = join(STATE_DIR, name);
      if (existsSync(path)) files.push({ path, name });
    }
    for (const name of INCLUDE_DIRS) {
      const path = join(STATE_DIR, name);
      if (existsSync(path)) directories.push({ path, name });
    }

    await writeZipInChild({
      output, files, directories,
      manifest: { format: BACKUP_FORMAT, version: BACKUP_VERSION, appVersion, createdAt: new Date().toISOString() },
    });
    const bytes = (await stat(output)).size;
    let cleaned = false;
    return {
      path: output,
      bytes,
      cleanup: async () => {
        if (cleaned) return;
        cleaned = true;
        await rm(tmpDir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
