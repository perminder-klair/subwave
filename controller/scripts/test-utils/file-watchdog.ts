// The per-file watchdog for scripts/run-tests.ts (#2576). `node --test` runs
// each file in its own process and prints a file's results only once that
// process exits, so a file that never exits stalled the whole run without a
// word. --test-timeout can't help there: it fails the test, but a handle the
// test left open (a ref'd timer, socket or child) keeps the process alive.
//
// The runner can't see which process runs which file through node's API, but
// the process table says: node starts each file as a direct child of the
// `node --test` process, with the file's path as its last argument. Past the
// limit, the file's whole process tree is killed (SIGKILL, descendants first,
// so a child it spawned can't outlive it holding the output pipe). node then
// reports the file as it reports any crashed file: its output so far, the tests
// it finished, a failure in the count, and the remaining files run on.
//
// The process table comes from `ps`, which Linux and macOS both have. On
// Windows there is no watchdog.
import { execFile } from 'node:child_process';

export interface ProcessRow {
  pid: number;
  ppid: number;
  args: string;
}

/** `ps -ww -A -o pid=,ppid=,args=` output, one row per process. */
export function parsePs(out: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] });
  }
  return rows;
}

/** The processes `node --test` (runnerPid) runs files in, each with its file. */
export function fileProcesses(rows: readonly ProcessRow[], runnerPid: number, files: readonly string[]): Map<number, string> {
  const found = new Map<number, string>();
  for (const row of rows) {
    if (row.ppid !== runnerPid) continue;
    const file = files.find(f => row.args === f || row.args.endsWith(` ${f}`));
    if (file) found.set(row.pid, file);
  }
  return found;
}

/** Every process below pid, deepest first, so killing in order leaves no orphan. */
export function descendants(rows: readonly ProcessRow[], pid: number): number[] {
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const list = children.get(row.ppid);
    if (list) list.push(row.pid);
    else children.set(row.ppid, [row.pid]);
  }
  const order: number[] = [];
  const queue = [...(children.get(pid) ?? [])];
  const seen = new Set<number>([pid]);
  while (queue.length > 0) {
    const next = queue.shift() as number;
    if (seen.has(next)) continue;
    seen.add(next);
    order.push(next);
    queue.push(...(children.get(next) ?? []));
  }
  return order.reverse();
}

export interface WatchdogOptions {
  /** The `node --test` process. */
  runnerPid: number;
  /** The file paths exactly as they were passed to `node --test`. */
  files: readonly string[];
  limitMs: number;
  pollMs?: number;
  onKill: (file: string, elapsedMs: number, pids: number[]) => void;
}

function readProcessTable(): Promise<ProcessRow[]> {
  return new Promise((resolve) => {
    execFile('ps', ['-ww', '-A', '-o', 'pid=,ppid=,args='], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      // A failed read skips one poll; the next one tries again.
      resolve(error ? [] : parsePs(stdout));
    });
  });
}

/**
 * Watch each file's process and kill its tree once it has run past the limit.
 * A file's clock starts the first time a poll sees its process, so it can run
 * up to one poll longer than the limit. Returns the stop function. A no-op on
 * Windows.
 */
export function startFileWatchdog({ runnerPid, files, limitMs, pollMs = 2000, onKill }: WatchdogOptions): () => void {
  if (process.platform === 'win32') return () => {};
  const since = new Map<number, { file: string; at: number }>();
  const killed = new Set<number>();
  let polling = false;
  let stopped = false;

  const poll = async () => {
    if (polling || stopped) return;
    polling = true;
    try {
      const rows = await readProcessTable();
      if (stopped || rows.length === 0) return;
      const running = fileProcesses(rows, runnerPid, files);
      for (const pid of since.keys()) {
        // Gone, or the pid now runs another file: its clock is over.
        if (running.get(pid) !== since.get(pid)?.file) since.delete(pid);
      }
      const now = Date.now();
      for (const [pid, file] of running) {
        const entry = since.get(pid) ?? { file, at: now };
        since.set(pid, entry);
        if (killed.has(pid) || now - entry.at < limitMs) continue;
        killed.add(pid);
        const tree = [...descendants(rows, pid), pid];
        for (const target of tree) {
          try { process.kill(target, 'SIGKILL'); } catch { /* already gone */ }
        }
        onKill(file, now - entry.at, tree);
      }
    } finally {
      polling = false;
    }
  };

  const timer = setInterval(() => { void poll(); }, pollMs);
  void poll();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
