import { claimStemCacheGate } from './stem-cache-gate.js';
import { createHash } from 'node:crypto';
import { chmod, copyFile, lstat, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as settings from '../settings.js';
import { openStemRoot, stemRootIdentity } from './stem-root-identity.js';
import { bulkPassRunning } from './tagger-lock.js';
import { budgetBytes, measuredDirBytes, stemsRoot, StemDirWrites, STEM_NAMES, storedUsage, usage } from './stem-cache.js';

export type WindowCacheKey = {
  feature: 'stem-beats' | 'stem-blend';
  trackId: string;
  revision: string;
  sha256: string;
  bytes: number;
  side: 'head' | 'tail';
  startSample: number;
  endSample: number;
  edgeSamples: number;
};

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function pickWindowDirName(digest: string, model: string): string {
  return `.pick-window-v1-${digest}-${hash(model)}`;
}

export function windowCacheDigest(key: WindowCacheKey): string {
  return hash(JSON.stringify(key));
}

export function pickWindowCacheEnabled(): boolean {
  const transitions = settings.get().transitions;
  return transitions.stemsEnabled && transitions.stemsStyle === 'new-style' && transitions.cacheNewStyleStems;
}

export function pickWindowRootIdentity(): Promise<string> {
  return stemRootIdentity(stemsRoot());
}

export function pickWindowFiles(side: 'head' | 'tail', edgeSamples: number): string[] {
  const names = STEM_NAMES.map(stem => `${side}-${stem}.flac`);
  if (edgeSamples) names.push('original-edge.flac');
  return names;
}

let publishing = false;

/** Copy a completed window in the background. Rendering owns its own files. */
export async function retainPickWindows(
  windows: readonly { key: WindowCacheKey; directory: string; model: string }[],
  identity: string,
  stillCurrent: () => boolean,
): Promise<void> {
  if (publishing || !pickWindowCacheEnabled() || bulkPassRunning()) return;
  const release = claimStemCacheGate();
  if (!release) return;
  publishing = true;
  try {
    const root = await openStemRoot(stemsRoot());
    try {
      if (root.identity !== identity) return;
      const initialUsage = await storedUsage({ rootIdentity: identity });
      if (!initialUsage?.fresh) await usage({ rootIdentity: identity });
      for (const window of windows) {
        if (!pickWindowCacheEnabled() || !stillCurrent() || bulkPassRunning()) return;
        const digest = windowCacheDigest(window.key);
        const name = pickWindowDirName(digest, window.model);
        const destination = path.join(root.dir, name);
        if (await lstat(destination).then(() => true, () => false)) continue;
        const names = pickWindowFiles(window.key.side, window.key.edgeSamples);
        const source = path.join(root.dir, path.relative(stemsRoot(), window.directory));
        const manifest = JSON.stringify({ ...window.key, model: window.model });
        const files = await Promise.all(names.map(file => stat(path.join(source, file))));
        const requiredBytes = files.reduce((bytes, file) => bytes + file.size, Buffer.byteLength(manifest));
        const before = await storedUsage({ rootIdentity: identity });
        if (!before?.fresh || before.bytes + requiredBytes > budgetBytes()) continue;
        const stage = await mkdtemp(path.join(path.dirname(source), '.cache-stage-'));
        try {
          for (const file of names) await copyFile(path.join(source, file), path.join(stage, file));
          await writeFile(path.join(stage, 'window.json'), manifest);
          await chmod(stage, 0o755);
          const bytes = await measuredDirBytes(stage);
          const currentUsage = await storedUsage({ rootIdentity: identity });
          if (bytes == null || !currentUsage?.fresh || currentUsage.bytes + bytes > budgetBytes()) continue;
          const writes = new StemDirWrites();
          await writes.touch(name);
          try {
            const current = await pickWindowRootIdentity();
            if (current !== identity || !pickWindowCacheEnabled() || !stillCurrent() || bulkPassRunning()) return;
            await rename(stage, destination);
          } finally {
            const current = await pickWindowRootIdentity().catch(() => null);
            if (current === identity) await writes.settle();
            else await writes.abandon();
          }
        } finally {
          await rm(stage, { recursive: true, force: true });
        }
      }
    } finally {
      await root.handle.close();
    }
  } finally {
    publishing = false;
    release();
  }
}
