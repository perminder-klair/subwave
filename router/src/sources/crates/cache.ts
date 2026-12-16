// The crate's audio on disk. A track is downloaded once, in the background,
// and kept only when its size and SHA-256 match the crate file; from then on
// the station plays the local copy. Files are named by their hash, so a track
// whose audio is replaced upstream is a new file, never a stale one.
//
// Nothing here is awaited by a play: stream() proxies the track's URL until
// its copy has landed (index.ts), because a download can outlast the router's
// op timeout on a slow link.
//
// Several instances of this source can be open on one directory at once: the
// one on air, a Test the operator ran on an unsaved form, the next selection
// built before it is swapped in. A sweep is one instance's decision, but the
// disk is shared, so it keeps every file any open instance lists or is
// downloading, and it stands down while an open instance has no list yet.

import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { SourceLogger } from '../../sdk/index.js';
import type { CrateTrack } from './crate.js';

const CONCURRENCY = 2;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
// A failed download is not retried at once: a play every few seconds would
// otherwise hammer a host that is down, or a file that will never verify.
const RETRY_AFTER_MS = 10 * 60_000;
// What this cache writes, and so the only names it ever deletes.
const KEPT_RE = /^[0-9a-f]{64}\.[a-z0-9]{2,5}$/;
const PART_RE = /^[0-9a-f]{64}\.[a-z0-9]{2,5}\.part$/;

// The open instances on each directory, process-wide. On globalThis, not in
// module scope: an installed copy of this plugin is re-imported on Rescan, and
// two module copies must still see each other.
interface Holder {
  /** The hashes this instance's library lists; null until a list has loaded. */
  keep: ReadonlySet<string> | null;
  /** The hashes it is downloading. */
  inflight: ReadonlyMap<string, unknown>;
}
const HOLDERS_KEY = '__subwaveCrateAudioHolders';
const g = globalThis as typeof globalThis & { [HOLDERS_KEY]?: Map<string, Set<Holder>> };
const holdersByDir = (g[HOLDERS_KEY] ??= new Map<string, Set<Holder>>());

export interface AudioCache {
  /** The verified local file for this track, if it has landed. */
  path(track: CrateTrack): string | undefined;
  /** Ask for a local copy. Returns at once; settles when the attempt is over. */
  want(track: CrateTrack): Promise<void>;
  /** Record the hashes this instance's library lists, so another instance's sweep keeps them. */
  hold(keep: ReadonlySet<string>): void;
  /**
   * Delete every cached file no open instance lists, and every partial
   * download no open instance is writing: a track taken out of its crate
   * leaves the disk. Removes nothing while an open instance has no list yet.
   */
  sweep(): number;
  close(): void;
}

export function createAudioCache(dir: string, fetchFn: typeof fetch, log: SourceLogger): AudioCache {
  const inflight = new Map<string, Promise<void>>();
  const failedAt = new Map<string, number>();
  const waiting: (() => void)[] = [];
  const aborts = new Set<AbortController>();
  let running = 0;
  let closed = false;
  const key = resolve(dir);
  const holder: Holder = { keep: null, inflight };
  let holders = holdersByDir.get(key);
  if (!holders) holdersByDir.set(key, (holders = new Set()));
  holders.add(holder);

  const fileOf = (t: CrateTrack) => join(dir, `${t.sha256}.${t.suffix}`);

  async function slot(): Promise<void> {
    if (running >= CONCURRENCY) await new Promise<void>((go) => waiting.push(go));
    running++;
  }
  function release(): void {
    running--;
    waiting.shift()?.();
  }

  async function download(t: CrateTrack): Promise<void> {
    await slot();
    const file = fileOf(t);
    const part = `${file}.part`;
    const ctrl = new AbortController();
    aborts.add(ctrl);
    const timer = setTimeout(() => ctrl.abort(new Error('download timed out')), DOWNLOAD_TIMEOUT_MS);
    try {
      if (closed) return;
      mkdirSync(dir, { recursive: true });
      const res = await fetchFn(t.url, { redirect: 'follow', signal: ctrl.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const hash = createHash('sha256');
      let bytes = 0;
      await pipeline(
        Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>),
        async function* (source) {
          for await (const chunk of source) {
            bytes += chunk.length;
            // A body longer than the crate says is not the track; stop paying for it.
            if (bytes > t.size) throw new Error(`longer than the ${t.size} bytes the crate lists`);
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(part),
      );
      if (bytes !== t.size) throw new Error(`${bytes} bytes, the crate lists ${t.size}`);
      if (hash.digest('hex') !== t.sha256) throw new Error('SHA-256 does not match the crate');
      renameSync(part, file);
      failedAt.delete(t.sha256);
    } catch (err) {
      rmSync(part, { force: true });
      if (!closed) {
        failedAt.set(t.sha256, Date.now());
        log.warn(`could not keep a copy of '${t.title}' (${t.id}): ${(err as Error).message}; it plays from its URL meanwhile`);
      }
    } finally {
      clearTimeout(timer);
      aborts.delete(ctrl);
      release();
    }
  }

  return {
    path(t) {
      const file = fileOf(t);
      try {
        return statSync(file).size === t.size ? file : undefined;
      } catch {
        return undefined;
      }
    },

    want(t) {
      if (closed || this.path(t)) return Promise.resolve();
      const already = inflight.get(t.sha256);
      if (already) return already;
      if ((failedAt.get(t.sha256) ?? 0) > Date.now() - RETRY_AFTER_MS) return Promise.resolve();
      const job = download(t).finally(() => inflight.delete(t.sha256));
      inflight.set(t.sha256, job);
      return job;
    },

    hold(keep) {
      holder.keep = keep;
    },

    sweep() {
      if (closed || !existsSync(dir)) return 0;
      const open = [...(holdersByDir.get(key) ?? [])];
      if (open.some((h) => !h.keep)) return 0;
      const listed = (sha: string) => open.some((h) => h.keep!.has(sha));
      const writing = (sha: string) => open.some((h) => h.inflight.has(sha));
      let removed = 0;
      for (const name of readdirSync(dir)) {
        const sha = name.slice(0, 64);
        const stale = KEPT_RE.test(name) ? !listed(sha) && !writing(sha) : PART_RE.test(name) && !writing(sha);
        if (!stale) continue;
        try {
          rmSync(join(dir, name), { force: true });
          removed++;
        } catch (err) {
          log.warn(`could not remove ${name}: ${(err as Error).message}`);
        }
      }
      return removed;
    },

    close() {
      closed = true;
      const set = holdersByDir.get(key);
      set?.delete(holder);
      if (set && !set.size) holdersByDir.delete(key);
      for (const c of aborts) c.abort(new Error('source closed'));
      for (const go of waiting.splice(0)) go();
    },
  };
}
