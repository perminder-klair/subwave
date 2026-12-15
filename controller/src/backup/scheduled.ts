// The scheduled backup run — the impure half of the feature (#1570). Every
// decision lives in ./pure.ts; this file reads the state dir, writes one zip and
// unlinks what retention retired.
//
// Driven by one HOURLY cron in broadcast/scheduler.ts, not a talk slot and not a
// nightly one: `backupDue` decides from elapsed time, so a station up an hour a
// day still gets its daily backup.
//
// Nothing here may throw at its caller's expense — failures come back as strings
// in `errors`, and one undeletable file does not abandon the rest of the prune.
// Two guards stop a failing run from filling the disk it protects: every run
// first sweeps its OWN half-written temps (a killed run gets no unlink), and a
// free-space watch stops a write that would not fit. The archive is streamed,
// so its size is not known until it is written: the watch measures the free
// space before the first byte and again every FREE_SPACE_CHECK_BYTES, and each
// measurement must cover everything written before the next one (the chunk in
// hand plus a whole FREE_SPACE_CHECK_BYTES) on top of the headroom, or the run
// stops and unlinks its temp. Asking only for the chunk in hand let the
// unchecked stretch after a passing check run the volume to zero.
// It FAILS OPEN — an unmeasurable filesystem still gets the write attempted.
import { randomBytes } from 'node:crypto';
import { open, readdir, rename, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { STATE_DIR } from '../config.js';
import * as settings from '../settings.js';
import { writeBackupZip } from './zip.js';
import {
  backupDue,
  backupsToPrune,
  isScheduledBackupTempName,
  lastScheduledBackupAt,
  scheduledBackupName,
  FREE_SPACE_HEADROOM_BYTES,
  freeSpaceShortfall,
} from './pure.js';

export interface ScheduledBackupResult {
  /** Why the tick did nothing, or null when it wrote a backup. */
  skipped: 'off' | 'not-due' | null;
  /** The file written, or null. */
  written: string | null;
  /** Bytes written, for the log line. */
  bytes: number;
  /** Files retention removed. */
  pruned: string[];
  /** Half-written temps from a killed earlier run, cleaned up on the way in. */
  sweptTemps: string[];
  /** Human-readable failures. Non-empty does not mean nothing was written. */
  errors: string[];
}

/** Nothing to do, and nothing went wrong: the schedule is off, or not yet due. */
const idle = (skipped: NonNullable<ScheduledBackupResult['skipped']>): ScheduledBackupResult => ({
  skipped, written: null, bytes: 0, pruned: [], sweptTemps: [], errors: [],
});

/** The run was due and did not produce a backup. `skipped` is null: it tried. */
const failed = (message: string): ScheduledBackupResult => ({
  skipped: null, written: null, bytes: 0, pruned: [], sweptTemps: [], errors: [message],
});

/**
 * Take a scheduled backup if one is due, then apply retention.
 *
 * `now` is injectable so a test can drive the cadence without waiting a day.
 */
export async function runScheduledBackup(now: Date = new Date()): Promise<ScheduledBackupResult> {
  const cfg = settings.get()?.backups;
  const cadence = cfg?.cadence;
  // Short-circuit before the readdir AND before the temp sweep: a station that
  // never asked for this feature must not unlink files or pay a readdir an hour.
  // Cost is a temp left by a run killed before the schedule was turned off
  // (documented in docs/updating.md); it is invisible to the restorable listing.
  if (!cadence || cadence === 'off') return idle('off');

  const errors: string[] = [];
  let names: string[];
  try {
    names = await readdir(STATE_DIR);
  } catch (err: any) {
    return failed(`could not read the state dir: ${err.message}`);
  }

  // Runs whether or not a backup is due, so a quiet schedule still tidies up
  // after the restart that interrupted an earlier run.
  const sweptTemps = await sweepStaleTemps(names, errors);

  const nowMs = now.getTime();
  if (!backupDue({ cadence, lastRunMs: lastScheduledBackupAt(names, nowMs), nowMs })) {
    // Still prune: a retention lowered between runs must take effect now, not on
    // the next cadence boundary.
    const p = await prune(names, cfg?.keep);
    return { ...idle('not-due'), sweptTemps, pruned: p.pruned, errors: [...errors, ...p.errors] };
  }

  const name = scheduledBackupName(now);
  let bytes = 0;
  try {
    // Streamed into a `<name>.<hex>.tmp` and renamed into place, so a
    // half-written archive is never listed by GET /backup/restorable and a
    // crash mid-write leaves no corrupt restore point (the sweep above removes
    // it on a later tick).
    bytes = await writeArchiveFile(join(STATE_DIR, name));
  } catch (err: any) {
    // No file was written, so no stamp was recorded and the next tick retries.
    const why = err instanceof DiskShortError ? err.message : `backup failed: ${err.message}`;
    return { ...failed(why), sweptTemps, errors: [...errors, why] };
  }

  // Re-list rather than appending to `names`: the write just changed the dir,
  // and the prune must count the file it just created.
  const after = await readdir(STATE_DIR).catch((err: any) => {
    errors.push(`retention skipped — could not re-read the state dir: ${err.message}`);
    return null;
  });
  const pruneResult = after ? await prune(after, cfg?.keep) : { pruned: [], errors: [] };

  return {
    skipped: null,
    written: name,
    bytes,
    pruned: pruneResult.pruned,
    sweptTemps,
    errors: [...errors, ...pruneResult.errors],
  };
}

const mb = (bytes: number) => Math.max(1, Math.round(bytes / 1_000_000));

/** Archive bytes written between two free-space measurements. */
export const FREE_SPACE_CHECK_BYTES = 64 * 1024 * 1024;

/** The free-space watch stopped the write; its message is the operator's. */
export class DiskShortError extends Error {}

// The watch's two inputs, swappable so a test can run a disk low part-way
// through a run without filling one.
let probeFreeSpace: () => Promise<number> = freeSpaceBytes;
let checkEveryBytes = FREE_SPACE_CHECK_BYTES;

export function _setFreeSpaceWatchForTests(
  patch: { probe?: () => Promise<number>; checkBytes?: number } | null,
): void {
  probeFreeSpace = patch?.probe ?? freeSpaceBytes;
  checkEveryBytes = patch?.checkBytes ?? FREE_SPACE_CHECK_BYTES;
}

/**
 * Stream the archive into `<target>.<hex>.tmp` (the grammar the sweep and
 * `isScheduledBackupTempName` know), fsync it, and rename it into place.
 * Returns the archive's size. Any failure, the free-space watch's included,
 * unlinks the temp and rethrows.
 */
async function writeArchiveFile(target: string): Promise<number> {
  const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`;
  let created = false;
  try {
    const fh = await open(tmp, 'wx', 0o666);
    created = true;
    let written = 0;
    let nextCheck = 0;
    try {
      await writeBackupZip(async (chunk) => {
        if (written >= nextCheck) {
          // Room for everything written before the next measurement (this
          // chunk, then up to a whole interval) plus the headroom.
          const shortfall = freeSpaceShortfall(await probeFreeSpace(), checkEveryBytes + chunk.length);
          if (shortfall !== null) {
            throw new DiskShortError(
              `backup skipped — the next ${mb(checkEveryBytes + chunk.length)} MB of the archive plus `
              + `${mb(FREE_SPACE_HEADROOM_BYTES)} MB headroom is ${mb(shortfall)} MB short on ${STATE_DIR} `
              + `after ${mb(written)} MB written`,
            );
          }
          nextCheck = written + checkEveryBytes;
        }
        // A FileHandle write may land short; loop until the chunk is down.
        for (let off = 0; off < chunk.length;) {
          const { bytesWritten } = await fh.write(chunk, off, chunk.length - off);
          off += bytesWritten;
        }
        written += chunk.length;
      });
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, target);
    return written;
  } catch (err) {
    if (created) await unlink(tmp).catch(() => {});
    throw err;
  }
}

/**
 * Free bytes on the state dir's volume, or NaN when `statfs` cannot answer. What
 * an unanswerable NaN means is `freeSpaceShortfall`'s decision, in pure.ts.
 */
async function freeSpaceBytes(): Promise<number> {
  try {
    const fs = await statfs(STATE_DIR);
    return Number(fs.bavail) * Number(fs.bsize);
  } catch {
    return Number.NaN;
  }
}

// Remove half-written archives from a run killed before its rename. Only names
// `isScheduledBackupTempName` recognises — every other `*.tmp` in the state dir
// is another writer's in-flight file.
async function sweepStaleTemps(names: readonly string[], errors: string[]): Promise<string[]> {
  const swept: string[] = [];
  for (const name of names.filter(isScheduledBackupTempName)) {
    try {
      await unlink(join(STATE_DIR, name));
      swept.push(name);
    } catch (err: any) {
      if (err?.code !== 'ENOENT') errors.push(`could not remove stale temp ${name}: ${err.message}`);
    }
  }
  return swept;
}

// Delete only what backupsToPrune names. Each unlink is guarded on its own: an
// unremovable file must not cost the rest of the sweep.
async function prune(
  names: readonly string[],
  keep: unknown,
): Promise<{ pruned: string[]; errors: string[] }> {
  const pruned: string[] = [];
  const errors: string[] = [];
  for (const name of backupsToPrune(names, keep)) {
    try {
      await unlink(join(STATE_DIR, name));
      pruned.push(name);
    } catch (err: any) {
      // ENOENT is not a failure: the file is gone either way.
      if (err?.code !== 'ENOENT') errors.push(`could not remove ${name}: ${err.message}`);
    }
  }
  return { pruned, errors };
}
