// A resident Python worker over stdio, one JSON request per line. The local
// Kokoro, Chatterbox and PocketTTS engines each keep one (kokoro_worker.py,
// chatterbox_worker.py, pocket_tts_worker.py) because each loads its model
// once and then renders line after line. Lifecycle: lazy spawn on the first
// line, a fresh spawn on the next line after a crash or a failed boot (never
// on its own), requests keyed by the caller's id. It has no idle stop of its
// own; an engine that wants one asks for it (releaseIfQuiet: Kokoro's, while
// the programme is paused).
//
// The worker prints {"ready": true, ...} once its model is loaded, or
// {"fatal": true, "error": "..."} when it cannot load it. Each request is
// {"id", ...payload}, answered by {"id", "ok": true, ...} or
// {"id", "ok": false, "error"}.
//
// Each engine keeps one ResidentWorker and gives it only what is its own
// (WorkerSpec): its name, its interpreter, script and env, its two time limits,
// what its ready limit does, and anything it reads from the ready line. The
// three used to carry a copy each of everything below, and the copies drifted:
// the Chatterbox and PocketTTS ones never reaped a failed boot (#2942).

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { stopWorkerOnStdinError } from '../util/worker-stdin.js';

type PendingRequest = {
  resolve: (msg: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
};

// What the ready limit does, the one rule the engines differ on.
//
// 'fails-boot' (Kokoro): the limit is the boot's own, counted from the spawn.
// A boot that misses it has failed, and failReady() reaps its child; every line
// waiting on it rejects then.
//
// 'bounds-wait' (Chatterbox, PocketTTS): the limit bounds how long a line waits
// for the boot, never the boot itself. A first start can be downloading the
// model, and huggingface_hub downloads into a temporary file of the process's
// own, so a child killed part-way starts again from nothing: reaped at the
// limit, a download slower than it would restart with every line and never
// finish. So a boot past the limit keeps going and the next line waits on the
// same child. A boot that fails is reaped in failReady() and the next line
// spawns afresh.
//
// Either way at most one Python child is ever resident.
export type ReadyLimit = 'fails-boot' | 'bounds-wait';

export interface WorkerSpec {
  // In every log line (`[kokoro] ...`), every error message
  // (`kokoro worker exited (1)`) and the stdin-error label.
  name: string;
  // Read at each spawn. `env` is laid over process.env, which is read then too.
  spawn: () => { python: string; script: string; env: NodeJS.ProcessEnv };
  readyTimeoutMs: number;
  readyLimit: ReadyLimit;
  requestTimeoutMs: number;
  // The ready line, before any line waiting on the boot goes on.
  onReady?: (msg: any) => void;
}

export class JsonLinesWorker {
  owner: ResidentWorker;
  proc: ChildProcessWithoutNullStreams | null = null;
  ready = false;
  readyResolve: (() => void) | null = null;
  readyReject: ((err: Error) => void) | null = null;
  readyPromise: Promise<void>;
  readyTimer: NodeJS.Timeout | null = null;       // 'fails-boot' only
  requests = new Map<string, PendingRequest>();   // id → { resolve, reject, timer }
  buffer = '';
  fatalError: Error | null = null;

  constructor(owner: ResidentWorker) {
    this.owner = owner;
    this.readyPromise = new Promise<void>((res, rej) => {
      this.readyResolve = res;
      this.readyReject = rej;
    });
    // A boot can fail after every line waiting on it has given up, or before
    // the line that started it waits on it (a spawn that throws).
    this.readyPromise.catch(() => {});
  }

  start() {
    const { name, readyLimit } = this.owner.spec;
    const { python, script, env } = this.owner.spec.spawn();
    this.proc = spawn(python, [script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...env,
      },
    });

    if (readyLimit === 'fails-boot') {
      this.readyTimer = setTimeout(() => {
        this.failReady(new Error(`${name} worker ready timeout`));
      }, this.owner.readyTimeoutMs);
    }

    // A spawn that never starts emits 'error', not 'exit', and an unhandled
    // 'error' event takes the whole controller down. An engine's interpreter
    // is absent whenever its venv install did not happen, and
    // POST /settings/tts/preview bypasses isAvailable() on purpose. Route it
    // into failReady() like every other boot failure: the caller's promise
    // rejects, the dispatcher falls back, the station keeps making sound.
    this.proc.on('error', (err: Error) => {
      console.error(`[${name}] worker spawn failed: ${err.message}`);
      this.fatalError = err;
      // No pending requests can exist yet: speak() awaits readyPromise first.
      this.failReady(err);
    });

    stopWorkerOnStdinError(this.proc, name);
    this.proc.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
    this.proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trimEnd();
      if (text) console.error(`[${name}] ${text}`);
    });
    this.proc.on('exit', (code, signal) => this.onExit(code, signal));
  }

  onStdout(chunk: Buffer) {
    this.buffer += chunk.toString('utf8');
    let nl;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let msg: any;
      try { msg = JSON.parse(line); }
      catch { console.error(`[${this.owner.spec.name}] bad json from worker:`, line); continue; }
      this.handleMessage(msg);
    }
  }

  handleMessage(msg: any) {
    const { name } = this.owner.spec;
    if (msg.ready) {
      this.ready = true;
      this.owner.touch();
      if (this.readyTimer) clearTimeout(this.readyTimer);
      this.owner.spec.onReady?.(msg);
      this.readyResolve?.();
      return;
    }
    if (msg.fatal) {
      this.fatalError = new Error(msg.error || `${name} worker fatal`);
      this.failReady(this.fatalError);
      return;
    }
    const pending = this.requests.get(msg.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.requests.delete(msg.id);
    this.owner.touch();
    if (msg.ok) pending.resolve(msg);
    else pending.reject(new Error(msg.error || `${name} request failed`));
  }

  // SIGTERM the child and drop the handle. Idempotent and safe on an already
  // exited process; guarded so a race can't throw out of an exit handler.
  reap() {
    const p = this.proc;
    this.proc = null;
    if (!p || p.exitCode !== null || p.signalCode !== null) return;
    try {
      p.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }

  // The boot failed for good (a fatal line, an exit, a spawn error, or a
  // 'fails-boot' ready limit). Kill the child too: rejecting alone leaves the
  // Python process blocked on stdin with its model resident, and the next
  // line's worker would start beside it, orphaning it with a model loaded for
  // every failed boot. The next line spawns afresh.
  failReady(err: Error) {
    if (this.ready) return;
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyReject?.(err);
    this.reap();
    if (this.owner.worker === this) this.owner.worker = null;
  }

  onExit(code: number | null, signal: NodeJS.Signals | null) {
    const { name } = this.owner.spec;
    console.error(`[${name}] worker exited code=${code} signal=${signal}`);
    const err = this.fatalError || new Error(`${name} worker exited (${code ?? signal})`);
    for (const { reject, timer } of this.requests.values()) {
      clearTimeout(timer);
      reject(err);
    }
    this.requests.clear();
    this.failReady(err);
    if (this.owner.worker === this) this.owner.worker = null;
  }

  send(id: string, payload: Record<string, unknown>): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        reject(new Error(`${this.owner.spec.name} request ${id} timed out`));
      }, this.owner.spec.requestTimeoutMs);
      this.requests.set(id, { resolve, reject, timer });
      this.proc?.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
    });
  }
}

// One engine's resident worker: the one it has, or none.
export class ResidentWorker {
  readonly spec: WorkerSpec;
  worker: JsonLinesWorker | null = null;
  readyTimeoutMs: number;
  private lastUsedAt = 0;   // performance.now(), so a clock step never reads as quiet

  constructor(spec: WorkerSpec) {
    this.spec = spec;
    this.readyTimeoutMs = spec.readyTimeoutMs;
  }

  // The ready worker, or the one booting once it is ready, or a fresh one.
  // Lines that arrive during a boot wait on that boot; a failed boot has
  // already cleared itself (failReady), so the next line spawns afresh.
  async ensureWorker(): Promise<JsonLinesWorker> {
    this.touch();
    if (this.worker && this.worker.ready) return this.worker;
    if (!this.worker) {
      const fresh = new JsonLinesWorker(this);
      this.worker = fresh;
      try {
        fresh.start();
      } catch (err) {
        fresh.failReady(err as Error);
        throw err;
      }
    }
    const w = this.worker;
    if (this.spec.readyLimit === 'fails-boot') {
      await w.readyPromise;
      return w;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        w.readyPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${this.spec.name} worker ready timeout`)), this.readyTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    return w;
  }

  touch(): void {
    this.lastUsedAt = performance.now();
  }

  // Stop a worker that has been ready with nothing to do for `quietMs`, and say
  // whether one was stopped. Never one with a line in it, and never one still
  // booting, which a line may be waiting on. The next line spawns afresh.
  releaseIfQuiet(quietMs: number): boolean {
    const w = this.worker;
    if (!w?.ready || w.requests.size > 0) return false;
    if (performance.now() - this.lastUsedAt < quietMs) return false;
    this.stop();
    return true;
  }

  // Reap the resident worker. Best-effort, and safe with none.
  stop(): void {
    const w = this.worker;
    this.worker = null;
    w?.reap();
  }

  // Tests only: a shorter ready limit, or null for the engine's own.
  setReadyTimeoutForTests(ms: number | null): void {
    this.readyTimeoutMs = ms ?? this.spec.readyTimeoutMs;
  }
}
