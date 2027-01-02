// TTS_HEAVY_URL selects the sidecar; otherwise keep a local JSON-lines worker resident.
// Both modes return a WAV path and expose a boolean availability check.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { scan as scanVoices } from './voice-library.js';
import {
  isRemoteEnabled,
  speakRemote,
  startProbeLoop,
} from './ttsHeavyClient.js';
import { resolveTtsOutPath } from './tts-out.js';
import { envInt } from '../util/env.js';
import { ResidentWorker } from './json-lines-worker.js';

// How long a line waits for the worker's boot, which on a first start includes
// the model download (a few GB). It bounds the wait, never the boot
// ('bounds-wait' in json-lines-worker.ts).
const READY_TIMEOUT_MS = 120_000;
// 350M params: a sentence takes 1-3s on CPU, ~75ms on GPU. The 180s ceiling
// matches Kokoro's; CHATTERBOX_REQUEST_TIMEOUT_MS overrides it.
const REQUEST_TIMEOUT_MS = envInt('CHATTERBOX_REQUEST_TIMEOUT_MS', 180_000);

const local = new ResidentWorker({
  name: 'chatterbox',
  spawn: () => ({
    python: config.chatterbox.python,
    script: config.chatterbox.workerScript,
    env: {
      CHATTERBOX_DEVICE: config.chatterbox.device,
      CHATTERBOX_REFERENCE_WAV: config.chatterbox.referenceWav,
    },
  }),
  readyTimeoutMs: READY_TIMEOUT_MS,
  readyLimit: 'bounds-wait',
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
});

// Tests only: a shorter ready limit, or null for the real one.
export function _setReadyTimeoutForTests(ms: number | null): void {
  local.setReadyTimeoutForTests(ms);
}

// Reap the resident worker on shutdown. Only matters on the bare-process path
// (npm start / dev); Docker tears down the whole process group, and sidecar mode
// spawns nothing. Best-effort SIGTERM.
export function stop(): void {
  local.stop();
}

// `voice` is a reference-WAV filename, not a voice id. Resolved against the
// configured voice directory so the worker gets an absolute path (or '' for the
// built-in voice). The folder is shared with PocketTTS (#213): canonical
// `state/voices/` wins on a filename clash with legacy
// `state/chatterbox-voices/`, which is still probed for older installs.
function resolveReferenceWav(voice?: string): string {
  if (!voice) return '';
  if (path.isAbsolute(voice)) return voice;
  const primary = path.join(config.voices.dir, voice);
  if (existsSync(primary)) return primary;
  const legacy = path.join(config.voices.legacyDir, voice);
  if (existsSync(legacy)) return legacy;
  // Neither exists: return the canonical path so the worker surfaces a clear
  // error rather than silently using a stale legacy file.
  return primary;
}

export async function speak(
  text: string,
  { outPath: customPath, voice }: { outPath?: string; voice?: string } = {},
): Promise<string> {
  const { id, outPath } = await resolveTtsOutPath(text, customPath);

  if (isRemoteEnabled()) {
    return speakRemote({
      engine: 'chatterbox',
      text: text.trim(),
      out: outPath,
      referenceWav: resolveReferenceWav(voice),
    });
  }

  const w = await local.ensureWorker();
  const msg = await w.send(id, {
    text: text.trim(),
    reference_wav: resolveReferenceWav(voice),
    out: outPath,
  });
  return msg.path;
}

// Sidecar mode: the cached /health probe result (the dispatcher reads this
// synchronously, so it can't await). Local mode: existsSync on the venv
// interpreter and worker script, false in the default image, which is what lets
// the dispatcher fall back to Piper.
let remoteAvailable = false;
if (isRemoteEnabled()) {
  startProbeLoop('chatterbox', (avail) => {
    remoteAvailable = avail;
  });
}

export function isAvailable() {
  if (isRemoteEnabled()) return remoteAvailable;
  return existsSync(config.chatterbox.python) && existsSync(config.chatterbox.workerScript);
}

// Reference-WAV filenames in the shared voice directory, for the per-persona
// dropdown of both Chatterbox and PocketTTS (#213). [] (not an error) when the
// directories don't exist yet. The scan lives in audio/voice-library.ts, the
// single owner of those directories; legacy chatterbox-voices/ is deduped with
// canonical voices/ winning, matching resolveReferenceWav.
// Calls scan() and NOT list(): GET /settings publishes this on every 3s admin
// poll, and list() probes durations with an ffprobe subprocess per voice.
let legacyWarned = false;
export async function listReferenceVoices(): Promise<string[]> {
  const files = await scanVoices();
  const legacy = files.filter((f) => f.legacy);
  if (legacy.length > 0 && !legacyWarned) {
    legacyWarned = true;
    console.log(
      `[voices] reading ${legacy.length} legacy voice(s) from ${config.voices.legacyDir}`
      + ` — move them to ${config.voices.dir} when convenient`,
    );
  }
  return files.map((f) => f.file);
}

export function voiceDir(): string {
  return config.voices.dir;
}
