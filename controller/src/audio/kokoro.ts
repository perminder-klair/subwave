// Kokoro TTS client: supervises a persistent Python worker over stdio.
// kokoro_worker.py loads the ONNX model once (2-5s) and stays resident, one
// JSON request per line. The lifecycle (lazy spawn on first speak(),
// auto-restart on crash, request map keyed by id) is json-lines-worker.ts.
// While the programme is paused the worker is let go (kokoro-pause-release.ts).
//
// Or, with KOKORO_URL set, render on a shared Kokoro server instead
// (tts-light): same engine, same voices/language/speed, but no local child and
// no resident model, so a box running many stations holds one model, not one
// each. Versioned contract, so one server serves every controller version in a
// rollout: POST {url}/v1/speak { text, voice, lang, speed } -> WAV bytes;
// GET {url}/v1/health -> { ok: true }. It deliberately stays the `kokoro` engine (not `remote`):
// persona voice ids, the admin voice picker and onboarding all keep working,
// and an unreachable server rescues to Piper instead of loading the model.

import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { config } from '../config.js';
import { fetchWithTimeout } from '../util/fetch-timeout.js';
import { cachedHealthProbe } from '../util/health-probe.js';
import { resolveTtsOutPath } from './tts-out.js';
import { envInt } from '../util/env.js';
import { ResidentWorker } from './json-lines-worker.js';

const READY_TIMEOUT_MS = 60_000;        // first call may include model load
// Generous because Kokoro under Rosetta (amd64 image on an arm64 host) can take
// 30-120s per line; native x86 is 1-2s. KOKORO_REQUEST_TIMEOUT_MS clamps it.
const REQUEST_TIMEOUT_MS = envInt('KOKORO_REQUEST_TIMEOUT_MS', 180_000);

// Kokoro's ready limit fails the boot (the 'fails-boot' rule): model load is
// 2-5s against a 60s ceiling, and the model ships in the image, so a worker
// that misses it is stuck rather than slow (REQUEST_TIMEOUT_MS is the knob for
// slow inference). The child is reaped with it, or it stays blocked on stdin
// with the ONNX model resident, a few hundred MB per cycle. tts.ts falls back
// to Piper either way.
const local = new ResidentWorker({
  name: 'kokoro',
  spawn: () => ({
    python: config.kokoro.python,
    script: config.kokoro.workerScript,
    env: {
      KOKORO_MODEL: config.kokoro.model,
      KOKORO_VOICES: config.kokoro.voices,
      KOKORO_VOICE: config.kokoro.voice,
      KOKORO_LANG: config.kokoro.lang,
    },
  }),
  readyTimeoutMs: READY_TIMEOUT_MS,
  readyLimit: 'fails-boot',
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
});

// Reap the resident worker on shutdown. Only matters on the bare-process path
// (npm start / dev); Docker tears down the whole process group. Best-effort.
export function stop(): void {
  local.stop();
}

// Stop the local worker if it has had nothing to do for `quietMs`, giving back
// the ~590-700 MB it holds. True when one was stopped.
export function releaseIfQuiet(quietMs: number): boolean {
  return local.releaseIfQuiet(quietMs);
}

// Load the local model ahead of the next line. Total: a boot that fails here
// costs that line the load it would have paid anyway.
export async function warm(): Promise<void> {
  if (config.kokoro.url) return;
  await local.ensureWorker().catch(() => {});
}

// --- shared server (KOKORO_URL) ---------------------------------------------

const REMOTE_PROBE_MS = 30_000;

async function probeRemote(): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(`${config.kokoro.url}/v1/health`, { timeoutMs: 5_000, bodyDeadline: true });
    if (!res.ok) return false;
    return !!((await res.json()) as { ok?: boolean }).ok;
  } catch {
    return false;
  }
}

const remote = cachedHealthProbe<boolean>({
  probe: probeRemote,
  intervalMs: REMOTE_PROBE_MS,
  initial: false,
  onChange: (up) => console.log(`[kokoro] shared server ${up ? 'available' : 'unavailable'} (${config.kokoro.url})`),
});

// Start the shared server's /health probe (idempotent; no-op without
// KOKORO_URL). Called at boot; isAvailable() also starts it lazily.
export function start(): void {
  if (config.kokoro.url) remote.start();
}

// Probe the shared server now rather than on the next 30 s tick, as
// remoteTts.refresh() does for the Remote engine. Resolves to whether it is
// up; false, without a request, when KOKORO_URL is unset.
export async function refresh(): Promise<boolean> {
  return config.kokoro.url ? remote.refresh() : false;
}

async function speakRemote(text: string, outPath: string, payload: { voice: string; lang: string; speed: number }): Promise<string> {
  const res = await fetchWithTimeout(`${config.kokoro.url}/v1/speak`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: text.trim(), ...payload }),
    timeoutMs: REQUEST_TIMEOUT_MS,
    bodyDeadline: true, // the audio is the body: a stall there must reach the rescue chain
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`kokoro server ${res.status}: ${body || res.statusText}`);
  }
  // Same rule as the Remote engine: an empty body is a failure, so the
  // dispatcher rescues instead of handing Liquidsoap a zero-byte file.
  const audio = Buffer.from(await res.arrayBuffer());
  if (audio.length === 0) throw new Error('kokoro server returned an empty response body');
  await writeFile(outPath, audio);
  return outPath;
}

export async function speak(
  text: string,
  { outPath: customPath, voice, lang, speedScale }: { outPath?: string; voice?: string; lang?: string; speedScale?: number } = {},
): Promise<string> {
  const { id, outPath } = await resolveTtsOutPath(text, customPath);

  if (config.kokoro.url) {
    return speakRemote(text, outPath, {
      voice: voice || config.kokoro.voice,
      lang: lang || config.kokoro.lang,
      speed: config.kokoro.speed * (speedScale != null ? speedScale : 1),
    });
  }

  const w = await local.ensureWorker();
  const msg = await w.send(id, {
    text: text.trim(),
    voice: voice || config.kokoro.voice,
    lang: lang || config.kokoro.lang,
    // Per-call speedScale (persona + current programme pacing) composes on top
    // of the engine config speed.
    speed: config.kokoro.speed * (speedScale != null ? speedScale : 1),
    out: outPath,
  });
  return msg.path;
}

// existsSync the on-disk assets, not the config paths (which always have env
// defaults). The model + voices files are downloaded at image build, and a
// failed download would otherwise report `kokoro: true` while every segment
// silently fell back to Piper.
export function isAvailable() {
  // A shared server: available while its /health says so. Never falls back to
  // the local model, which is exactly what KOKORO_URL exists to avoid.
  if (config.kokoro.url) {
    start();
    return remote.get();
  }
  return existsSync(config.kokoro.python)
    && existsSync(config.kokoro.workerScript)
    && existsSync(config.kokoro.model)
    && existsSync(config.kokoro.voices);
}
