// A resident worker's stdin is a stream of its own. The child's 'error'
// listener covers a failed spawn, never a failed write: a request written to a
// worker that has died before Node reaped it, or to one that closed its stdin,
// fails with EPIPE, and that stream's 'error' event with no listener is an
// uncaught exception that takes the whole controller down (#2711). A write
// after the exit is reaped only fails its own callback, so the window is short,
// but a worker that dies as it turns ready falls in it every time.
//
// A worker whose stdin failed can take no more requests, so it is stopped: its
// own 'exit' handler then fails what it holds at once, instead of each request
// waiting out its timeout behind a worker that may never exit by itself. Only
// the child handed in is touched, never the module's current worker, so a late
// error from a worker already replaced cannot stop or clear its replacement.

import type { ChildProcess } from 'node:child_process';

export function stopWorkerOnStdinError(child: ChildProcess, tag: string): void {
  child.stdin?.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`[${tag}] worker stdin failed (${err.code ?? err.message}), stopping the worker`);
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  });
}
