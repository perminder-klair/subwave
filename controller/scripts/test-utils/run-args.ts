// Argument parsing for scripts/run-tests.ts, kept apart so run-args.test.ts can
// drive it without starting a run.
import { availableParallelism } from 'node:os';

export const DEFAULT_JOBS = 4;

export function defaultJobs(): number {
  return Math.min(DEFAULT_JOBS, availableParallelism());
}

// How long one file's process may run before the watchdog kills it
// (test-utils/file-watchdog.ts). Five times the slowest file in a full run at 4
// jobs (stem-usage-orderings, 119 s; the next is 34 s), and past the 180 s
// per-test timeout, so a stuck test is named by that first.
export const DEFAULT_FILE_TIMEOUT_SECONDS = 600;

export interface RunArgs {
  jobs: number;
  filter: string | undefined;
  /** null when the watchdog is off. */
  fileTimeoutMs: number | null;
}

// --jobs N / -j N / --jobs=N, else TEST_CONCURRENCY, else DEFAULT_JOBS (4, or
// fewer on a host with fewer CPUs). 'auto' means one file per available CPU.
// The first remaining argument is the name filter.
//
// Why 4: a full run took 16.6 min serially, 8.7 min at 2 and 5.4 min at 4, all
// 8,589 tests passing at each. The whole run is still one heavy command
// (CLAUDE.md), and `--jobs 1` is the serial run when a timing failure needs
// ruling out.
//
// A bad value throws rather than being clamped or skipped: a flag given no
// value (`npm test -- picker -j` must not quietly run serially), a count that
// is not plain digits (Number() would read `0x10` or `1e1`), and an earlier
// flag a later one overrides. `-j4` is refused by name, since as a filter it
// would only report that no file matches. An empty TEST_CONCURRENCY is
// different — that reads as "not set", so it means the default.
//
// --file-timeout N / --file-timeout=N, else TEST_FILE_TIMEOUT, else
// DEFAULT_FILE_TIMEOUT_SECONDS: the seconds one file's process may run before
// the watchdog kills it, or 'off' (a debugger paused on a breakpoint). The
// same rules hold: no value, or anything but plain digits or 'off', throws.
export function parseRunArgs(args: readonly string[], env: NodeJS.ProcessEnv = process.env): RunArgs {
  let jobs: number | undefined;
  let fileTimeoutMs: number | null | undefined;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--jobs' || a === '-j') jobs = parseJobs(args[++i] ?? '', '--jobs');
    else if (a.startsWith('--jobs=')) jobs = parseJobs(a.slice('--jobs='.length), '--jobs');
    else if (a.startsWith('-j') || a.startsWith('--jobs')) {
      throw new Error(`Unknown option "${a}": give the count as its own argument (-j 4, --jobs 4) or as --jobs=4.`);
    } else if (a === '--file-timeout') fileTimeoutMs = parseFileTimeout(args[++i] ?? '', '--file-timeout');
    else if (a.startsWith('--file-timeout=')) fileTimeoutMs = parseFileTimeout(a.slice('--file-timeout='.length), '--file-timeout');
    else if (a.startsWith('--file-timeout')) {
      throw new Error(`Unknown option "${a}": give the seconds as their own argument (--file-timeout 600) or as --file-timeout=600.`);
    } else rest.push(a);
  }
  jobs ??= env.TEST_CONCURRENCY ? parseJobs(env.TEST_CONCURRENCY, 'TEST_CONCURRENCY') : defaultJobs();
  if (fileTimeoutMs === undefined) {
    fileTimeoutMs = env.TEST_FILE_TIMEOUT
      ? parseFileTimeout(env.TEST_FILE_TIMEOUT, 'TEST_FILE_TIMEOUT')
      : DEFAULT_FILE_TIMEOUT_SECONDS * 1000;
  }
  return { jobs, filter: rest[0], fileTimeoutMs };
}

function parseFileTimeout(raw: string, source: string): number | null {
  if (raw === 'off') return null;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`${source} must be a positive number of seconds or "off", got "${raw}".`);
  }
  return n * 1000;
}

function parseJobs(raw: string, source: string): number {
  if (raw === 'auto') return availableParallelism();
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`${source} must be a positive integer or "auto", got "${raw}".`);
  }
  return n;
}
