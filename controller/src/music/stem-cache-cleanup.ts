import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { constants, lstat, open, readdir, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import * as settings from '../settings.js';
import { mapPool } from '../util/async-pool.js';
import { claimStemCacheGate } from './stem-cache-gate.js';
import * as cache from './stem-cache.js';
import { openStemRoot, stemMountId, stemRootIdentity } from './stem-root-identity.js';
import { bulkPassRunning } from './tagger-lock.js';
import { isStemDirListing, NAME_SIDECAR, ORPHANED_AT } from './orphan-purge-pure.js';
import { pickWindowDirName, pickWindowFiles, windowCacheDigest } from './pick-window-cache.js';
import { allTrackIdsOrdered, isOpen } from './library-db.js';
import { stemPriorityFactsFor } from './library-db/stem-scan.js';
import { cachedWholeBeatGridEvidence } from './whole-beat-grid.js';

export const cleanupStyle = z.enum(['legacy', 'new-style']);
export const cleanupChoice = z.enum(['all', 'rarely-played', 'stale']);
type Style = z.infer<typeof cleanupStyle>;
type Choice = z.infer<typeof cleanupChoice>;
type Root = Awaited<ReturnType<typeof openStemRoot>>;
type FileEvidence = { name: string; bytes: number; fingerprint: string };
type Entry = { name: string; identity: string; trackId: string; files: FileEvidence[]; key?: Omit<z.infer<typeof windowManifest>, 'model'> };

const windowManifest = z.object({
  feature: z.enum(['stem-beats', 'stem-blend']),
  trackId: z.string().min(1),
  revision: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive(),
  side: z.enum(['head', 'tail']),
  startSample: z.number().int().nonnegative(),
  endSample: z.number().int().positive(),
  edgeSamples: z.number().int().nonnegative(),
  model: z.string().min(1),
}).strict();

const PLAN_TTL_MS = 10 * 60_000;

export class CleanupConflict extends Error {}

const freshRun = 'The cache, Stem mixes or the mount changed. Check the space used again.';
// The cache in use, which is never cleaned up: New Style's while stem mixes
// are on, none while they are off. Legacy's is never in use, so it can always go.
function currentStyle(): Style | null {
  return settings.get().transitions.stemMixes ? 'new-style' : null;
}

async function assertCurrent(style: Style, identity: string): Promise<void> {
  if (await stemRootIdentity(cache.stemsRoot()).catch(() => null) !== identity || currentStyle() === style) {
    throw new CleanupConflict(freshRun);
  }
}

function online() {
  return cache.stemsRootStatus({ readOnly: true });
}

async function openEntry(root: Root, name: string) {
  const handle = await open(path.join(root.dir, name), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (await stemMountId(handle.fd) !== root.mount) throw new Error('Stem directory is on another mount');
    return { handle, dir: `/proc/self/fd/${handle.fd}` };
  } catch (err) {
    await handle.close();
    throw err;
  }
}

function fingerprint(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

function knownTracks(): ReadonlySet<string> {
  return new Set(isOpen() ? allTrackIdsOrdered() : []);
}

async function inspectEntry(root: Root, style: Style, name: string, known: ReadonlySet<string>): Promise<Entry | null> {
  const entry = await openEntry(root, name).catch(() => null);
  if (!entry) return null;
  try {
    const listing = (await readdir(entry.dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    const owned = style === 'legacy' && known.has(name)
      ? listing.filter(file => file.isFile() && (isStemDirListing([{ name: file.name, isDirectory: false }])
        || file.name === NAME_SIDECAR || file.name === ORPHANED_AT))
      : listing;
    if (!owned.length || owned.some(file => !file.isFile())) return null;
    if (style === 'legacy' && !known.has(name)
        && !isStemDirListing(owned.map(file => ({ name: file.name, isDirectory: false })))) return null;
    const files: FileEvidence[] = [];
    for (const file of owned) {
      const info = await lstat(path.join(entry.dir, file.name), { bigint: true });
      const bytes = Number(info.size);
      if (!info.isFile() || info.nlink !== 1n || !Number.isSafeInteger(bytes)) return null;
      files.push({ name: file.name, bytes, fingerprint: fingerprint(info) });
    }
    const identity = fingerprint(await entry.handle.stat({ bigint: true }));
    if (style === 'legacy') {
      if (!files.some(file => /^(head|tail)-[a-z0-9_]+\.flac$/.test(file.name))) return null;
      return { name, identity, trackId: name, files };
    }
    const manifest = files.find(file => file.name === 'window.json');
    if (!manifest || manifest.bytes > 8192) return null;
    const metaFile = await open(path.join(entry.dir, 'window.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
    let saved: z.infer<typeof windowManifest>;
    try {
      if (fingerprint(await metaFile.stat({ bigint: true })) !== manifest.fingerprint) return null;
      saved = windowManifest.parse(JSON.parse(await metaFile.readFile('utf8')));
    } finally {
      await metaFile.close();
    }
    const { model, ...key } = saved;
    if (pickWindowDirName(windowCacheDigest(key), model) !== name) return null;
    const allowed = new Set(['window.json', ...pickWindowFiles(key.side, key.edgeSamples)]);
    if (files.some(file => !allowed.has(file.name))) return null;
    return { name, identity, trackId: key.trackId, key, files };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || err instanceof SyntaxError || err instanceof z.ZodError) return null;
    throw err;
  } finally {
    await entry.handle.close();
  }
}

function eligible(entries: readonly Entry[], style: Style, choice: Choice, protectedIds: ReadonlySet<string>, now: number) {
  const available = style === 'legacy' ? entries.filter(entry => !protectedIds.has(entry.trackId)) : entries;
  if (choice === 'all') return available;
  if (choice === 'rarely-played') {
    if (!isOpen()) return [];
    const facts = stemPriorityFactsFor(available.map(entry => entry.trackId), { nowMs: now });
    return available.filter(entry => facts.get(entry.trackId)?.recentPlays === 0);
  }
  return available.filter(entry => {
    if (!entry.key) return false;
    const current = cachedWholeBeatGridEvidence(entry.trackId);
    return current?.revision && (current.revision !== entry.key.revision
      || current.grid.source.sha256 !== entry.key.sha256 || current.grid.source.bytes !== entry.key.bytes);
  });
}

type Plan = {
  identity: string;
  style: Style;
  choice: Choice;
  entries: readonly Entry[];
  createdAt: number;
  acknowledged: boolean;
};

export function createStemCleanup(protectedIds: () => ReadonlySet<string>) {
  let plan: (Plan & { id: string }) | null = null;

  function lookup(id: string) {
    if (plan?.id !== id || Date.now() - plan.createdAt > PLAN_TTL_MS) {
      throw new CleanupConflict('This dry run has expired or been replaced. Run a new dry run.');
    }
    return plan;
  }

  return {
    async preview(style: Style, choice: Choice) {
      if (style === currentStyle()) throw new CleanupConflict('Stem mixes are using this cache. Turn them off to delete it.');
      if (style === 'legacy' && choice === 'stale') throw new CleanupConflict('Only stems kept for stem mixes can be stale.');
      const status = await online();
      if (!status.online) throw new CleanupConflict(status.message ?? 'The stems mount is offline.');
      const root = await openStemRoot(cache.stemsRoot());
      try {
        const dirs = (await readdir(root.dir, { withFileTypes: true })).filter(entry => entry.isDirectory()
          && (style === 'new-style' ? cache.PICK_WINDOW_DIR.test(entry.name)
            : !entry.name.startsWith('.') && !cache.STEM_FEATURE_DIRS.has(entry.name)));
        const known = style === 'legacy' ? knownTracks() : new Set<string>();
        const found = (await mapPool(dirs, cache.SCAN_CONCURRENCY, entry => inspectEntry(root, style, entry.name, known)))
          .filter((entry): entry is Entry => entry !== null);
        await assertCurrent(style, root.identity);
        const createdAt = Date.now();
        const entries = eligible(found, style, choice, protectedIds(), createdAt);
        const id = randomUUID();
        plan = { id, identity: root.identity, style, choice, entries, createdAt, acknowledged: false };
        setTimeout(() => { if (plan?.id === id) plan = null; }, PLAN_TTL_MS).unref();
        return {
          id, style, choice, count: entries.length,
          bytes: entries.reduce((sum, entry) => sum + entry.files.reduce((n, file) => n + file.bytes, 0), 0),
        };
      } finally {
        await root.handle.close();
      }
    },

    async acknowledge(id: string) {
      const pending = lookup(id);
      if (pending.style !== 'legacy') throw new CleanupConflict('This dry run does not require a Legacy acknowledgement.');
      await assertCurrent(pending.style, pending.identity);
      lookup(id).acknowledged = true;
    },

    async apply(id: string) {
      const pending = lookup(id);
      if (pending.style === 'legacy' && !pending.acknowledged) throw new CleanupConflict('Acknowledge permanent deletion first.');
      const release = claimStemCacheGate(true);
      if (!release) throw new CleanupConflict('Stem analysis, rendering, or cache maintenance is active. Try again when it finishes.');
      try {
        if (bulkPassRunning()) throw new CleanupConflict('A library maintenance pass is active. Try again when it finishes.');
        await assertCurrent(pending.style, pending.identity);
        const status = await online();
        if (!status.online) throw new CleanupConflict(status.message ?? 'The stems mount is offline.');
        const root = await openStemRoot(cache.stemsRoot());
        try {
          if (root.identity !== pending.identity) throw new CleanupConflict(freshRun);
          const known = pending.style === 'legacy' ? knownTracks() : new Set<string>();
          const current = (await mapPool(pending.entries, cache.SCAN_CONCURRENCY,
            entry => inspectEntry(root, pending.style, entry.name, known))).filter((entry): entry is Entry => entry !== null);
          const stillEligible = eligible(current, pending.style, pending.choice, protectedIds(), Date.now());
          if (JSON.stringify(stillEligible) !== JSON.stringify(pending.entries)) throw new CleanupConflict(freshRun);
          await assertCurrent(pending.style, root.identity);
          lookup(id);
          plan = null;
          return await removeEntries(root, pending, protectedIds);
        } finally {
          await root.handle.close();
        }
      } finally {
        release();
      }
    },
  };
}

async function removeEntries(root: Root, plan: Plan, protectedIds: () => ReadonlySet<string>) {
  const writes = new cache.StemDirWrites();
  const result = { removed: 0, freedBytes: 0, error: undefined as string | undefined };
  try {
    for (const entry of plan.entries) {
      await writes.touch(entry.name);
      await assertCurrent(plan.style, root.identity);
      if (bulkPassRunning() || (plan.style === 'legacy' && protectedIds().has(entry.trackId))) {
        throw new CleanupConflict('A library pass or an active track changed during cleanup. Run a new dry run.');
      }
      const dir = await openEntry(root, entry.name);
      try {
        if (fingerprint(await dir.handle.stat({ bigint: true })) !== entry.identity) throw new CleanupConflict(freshRun);
        // Remove the manifest last so a partial cleanup can be retried.
        const ordered = [...entry.files].sort((a, b) => Number(a.name === 'window.json') - Number(b.name === 'window.json'));
        for (const file of ordered) {
          const target = path.join(dir.dir, file.name);
          if (fingerprint(await lstat(target, { bigint: true })) !== file.fingerprint) throw new CleanupConflict(freshRun);
          await unlink(target);
          result.freedBytes += file.bytes;
        }
        const original = path.join(root.dir, entry.name);
        const [located, pinned] = await Promise.all([lstat(original, { bigint: true }), dir.handle.stat({ bigint: true })]);
        if (located.dev !== pinned.dev || located.ino !== pinned.ino) throw new CleanupConflict(freshRun);
        if (!(await readdir(dir.dir)).length) await rmdir(original);
        result.removed += 1;
      } finally {
        await dir.handle.close();
      }
    }
  } catch (err) {
    writes.unknown();
    result.error = err instanceof CleanupConflict ? err.message : 'Cleanup stopped after a filesystem error. Check the stems folder and run a new dry run.';
  } finally {
    try {
      if (await stemRootIdentity(cache.stemsRoot()).catch(() => null) === root.identity) await writes.settle();
      else await writes.abandon();
    } catch {
      await cache.markUsageStale().catch(() => {});
      result.error ??= 'The files were removed, but the cache usage total could not be updated.';
    }
  }
  return result;
}
