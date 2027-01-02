// TTS_HEAVY_URL selects the sidecar; otherwise keep a local JSON-lines worker resident.
// A .wav voice clones from config.voices.dir, with legacy chatterbox-voices fallback (#213).

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import {
  isRemoteEnabled,
  speakRemote,
  startProbeLoop,
} from './ttsHeavyClient.js';
import { resolveTtsOutPath } from './tts-out.js';
import { envInt } from '../util/env.js';
import { stopWorkerOnStdinError } from '../util/worker-stdin.js';

// How long a line waits for the worker's boot, which imports torch and warms
// the Hugging Face cache: a download when the weights are not there yet (an
// HF_TOKEN set at runtime fetches the gated ones here). It bounds the wait,
// never the boot (ensureWorker).
const READY_TIMEOUT_MS = 60_000;
let readyTimeoutMs = READY_TIMEOUT_MS;
// ~6x real-time on a modern CPU, so a DJ line finishes well under 10s. The 120s
// ceiling is the first-call-after-cold-boot, slow-disk budget.
const REQUEST_TIMEOUT_MS = envInt('POCKET_TTS_REQUEST_TIMEOUT_MS', 120_000);

type PendingRequest = {
  resolve: (msg: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
};

let worker: PocketTtsWorker | null = null;
// Local-spawn cloning capability (gated weights present); null until the worker
// reports it in its ready message. The sidecar path uses `remoteCloning`. #238.
let localCloning: boolean | null = null;

class PocketTtsWorker {
  proc: ChildProcessWithoutNullStreams | null = null;
  ready = false;
  readyResolve: (() => void) | null = null;
  readyReject: ((err: Error) => void) | null = null;
  readyPromise: Promise<void>;
  requests = new Map<string, PendingRequest>();
  buffer = '';
  fatalError: Error | null = null;

  constructor() {
    this.readyPromise = new Promise<void>((res, rej) => {
      this.readyResolve = res;
      this.readyReject = rej;
    });
    // A boot can fail after every line waiting on it has given up.
    this.readyPromise.catch(() => {});
  }

  start() {
    this.proc = spawn(config.pocketTts.python, [config.pocketTts.workerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        POCKET_TTS_VOICE: config.pocketTts.defaultVoice,
      },
    });

    // A spawn that never starts emits 'error', not 'exit', and an unhandled
    // 'error' event takes the whole controller down. This engine's interpreter
    // is absent whenever its venv install did not happen, and
    // POST /settings/tts/preview bypasses isAvailable() on purpose. Route it
    // into failReady() like every other boot failure: the caller's promise
    // rejects, the dispatcher falls back, the station keeps making sound.
    this.proc.on('error', (err: Error) => {
      console.error(`[pocket-tts] worker spawn failed: ${err.message}`);
      this.fatalError = err;
      // No pending requests can exist yet: speak() awaits readyPromise first.
      this.failReady(err);
    });

    stopWorkerOnStdinError(this.proc, 'pocket-tts');
    this.proc.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
    this.proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trimEnd();
      if (text) console.error(`[pocket-tts] ${text}`);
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
      catch { console.error('[pocket-tts] bad json from worker:', line); continue; }
      this.handleMessage(msg);
    }
  }

  handleMessage(msg: any) {
    if (msg.ready) {
      this.ready = true;
      if (typeof msg.voice_cloning === 'boolean') {
        localCloning = msg.voice_cloning;
        if (!localCloning) {
          console.warn(
            '[pocket-tts] voice cloning UNAVAILABLE — cloned .wav voices will fall '
              + 'back to a built-in. Set HF_TOKEN to enable cloning.',
          );
        }
      }
      this.readyResolve?.();
      return;
    }
    if (msg.fatal) {
      this.fatalError = new Error(msg.error || 'pocket-tts worker fatal');
      this.failReady(this.fatalError);
      return;
    }
    const pending = this.requests.get(msg.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.requests.delete(msg.id);
    if (msg.ok) pending.resolve(msg);
    else pending.reject(new Error(msg.error || 'pocket-tts request failed'));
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

  // The boot failed for good (a fatal line, an exit, a spawn error). Kill the
  // child too: rejecting alone leaves it resident with its model loaded, and
  // the next line's worker would start beside it. The next line spawns afresh.
  failReady(err: Error) {
    if (this.ready) return;
    this.readyReject?.(err);
    this.reap();
    if (worker === this) worker = null;
  }

  onExit(code: number | null, signal: NodeJS.Signals | null) {
    console.error(`[pocket-tts] worker exited code=${code} signal=${signal}`);
    const err = this.fatalError || new Error(`pocket-tts worker exited (${code ?? signal})`);
    for (const { reject, timer } of this.requests.values()) {
      clearTimeout(timer);
      reject(err);
    }
    this.requests.clear();
    this.failReady(err);
    if (worker === this) worker = null;
  }

  send(id: string, payload: Record<string, unknown>): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        reject(new Error(`pocket-tts request ${id} timed out`));
      }, REQUEST_TIMEOUT_MS);
      this.requests.set(id, { resolve, reject, timer });
      this.proc?.stdin.write(JSON.stringify({ id, ...payload }) + '\n');
    });
  }
}

// The ready limit bounds how long a line waits for the boot, never the boot
// itself. A boot can be downloading weights, and huggingface_hub downloads
// into a temporary file of the process's own, so a child killed part-way
// starts again from nothing: reaped at the limit, a download slower than it
// would restart with every line and never finish. So a boot past the limit
// keeps going and the next line waits on the same child. A boot that fails is
// reaped in failReady() and the next line spawns afresh. Either way at most
// one Python child is ever resident.
async function ensureWorker(): Promise<PocketTtsWorker> {
  if (worker && worker.ready) return worker;
  if (!worker) {
    const fresh = new PocketTtsWorker();
    worker = fresh;
    try {
      fresh.start();
    } catch (err) {
      fresh.failReady(err as Error);
      throw err;
    }
  }
  const w = worker;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      w.readyPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('pocket-tts worker ready timeout')), readyTimeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  return w;
}

// Tests only: a shorter ready limit, or null for the real one.
export function _setReadyTimeoutForTests(ms: number | null): void {
  readyTimeoutMs = ms ?? READY_TIMEOUT_MS;
}

// Reap the resident worker on shutdown. Only matters on the bare-process path
// (npm start / dev); Docker tears down the whole process group, and sidecar mode
// spawns nothing. Best-effort SIGTERM.
export function stop(): void {
  const w = worker;
  worker = null;
  w?.proc?.kill('SIGTERM');
}

const WAV_RE = /^[A-Za-z0-9_.-]{1,80}\.wav$/i;

// Split a persona's `tts.voice` into the two fields the worker needs: a `.wav`
// filename or absolute path is reference cloning (base voice falls back to the
// configured default so a failed reference load still has a speaker prior),
// anything else is a built-in voice id.
function resolveVoice(value?: string): { voice: string; referenceWav: string } {
  const v = (value || '').trim();
  if (!v) return { voice: config.pocketTts.defaultVoice, referenceWav: '' };
  if (path.isAbsolute(v)) return { voice: config.pocketTts.defaultVoice, referenceWav: v };
  if (WAV_RE.test(v)) {
    const primary = path.join(config.voices.dir, v);
    if (existsSync(primary)) {
      return { voice: config.pocketTts.defaultVoice, referenceWav: primary };
    }
    const legacy = path.join(config.voices.legacyDir, v);
    if (existsSync(legacy)) {
      return { voice: config.pocketTts.defaultVoice, referenceWav: legacy };
    }
    // File missing: let the worker surface the failure and fall back to the
    // default voice, like chatterbox does. The canonical path goes on the wire
    // so the error message points at the right place.
    return { voice: config.pocketTts.defaultVoice, referenceWav: primary };
  }
  return { voice: v, referenceWav: '' };
}

export async function speak(
  text: string,
  { outPath: customPath, voice, modelLanguage }: {
    outPath?: string;
    voice?: string;
    modelLanguage?: string;
  } = {},
): Promise<string> {
  const { id, outPath } = await resolveTtsOutPath(text, customPath);

  const { voice: resolvedVoice, referenceWav } = resolveVoice(voice);

  if (isRemoteEnabled()) {
    return speakRemote({
      engine: 'pocket-tts',
      text: text.trim(),
      out: outPath,
      voice: resolvedVoice,
      referenceWav,
      modelLanguage,
    });
  }

  const w = await ensureWorker();
  const msg = await w.send(id, {
    text: text.trim(),
    voice: resolvedVoice,
    model_language: modelLanguage || 'english',
    reference_wav: referenceWav,
    out: outPath,
  });
  // Make a silent voice substitution visible (#238), like speakRemote() does.
  if (msg.fell_back) {
    console.warn(
      `[pocket-tts] requested voice "${referenceWav || resolvedVoice}" not honoured`
        + ` (${msg.fell_back_reason || 'fell back'}); rendered "${msg.voice_used ?? 'default'}"`,
    );
  }
  return msg.path;
}

// Sidecar mode: the cached /health probe result (the dispatcher reads this
// synchronously, so it can't await). Local mode: existsSync on the venv
// interpreter and worker script, false in the default image, which is what lets
// the dispatcher fall back to Piper.
let remoteAvailable = false;
let remoteCloning: boolean | null = null;
if (isRemoteEnabled()) {
  startProbeLoop('pocket-tts', (avail, meta) => {
    remoteAvailable = avail;
    remoteCloning = meta?.voiceCloning ?? null;
  });
}

export function isAvailable() {
  if (isRemoteEnabled()) return remoteAvailable;
  return existsSync(config.pocketTts.python) && existsSync(config.pocketTts.workerScript);
}

// Whether zero-shot cloning is possible (gated weights loaded); null when not
// yet known (sidecar booting, or no worker spawned yet). Surfaced so the admin
// UI can warn instead of letting a cloned voice silently revert (#238).
export function cloningAvailable(): boolean | null {
  if (isRemoteEnabled()) return remoteCloning;
  return localCloning;
}
