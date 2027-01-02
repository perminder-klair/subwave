// TTS_HEAVY_URL selects the sidecar; otherwise keep a local JSON-lines worker resident.
// A .wav voice clones from config.voices.dir, with legacy chatterbox-voices fallback (#213).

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
import { ResidentWorker } from './json-lines-worker.js';

// How long a line waits for the worker's boot, which imports torch and warms
// the Hugging Face cache: a download when the weights are not there yet (an
// HF_TOKEN set at runtime fetches the gated ones here). It bounds the wait,
// never the boot ('bounds-wait' in json-lines-worker.ts).
const READY_TIMEOUT_MS = 60_000;
// ~6x real-time on a modern CPU, so a DJ line finishes well under 10s. The 120s
// ceiling is the first-call-after-cold-boot, slow-disk budget.
const REQUEST_TIMEOUT_MS = envInt('POCKET_TTS_REQUEST_TIMEOUT_MS', 120_000);

// Local-spawn cloning capability (gated weights present); null until the worker
// reports it in its ready message. The sidecar path uses `remoteCloning`. #238.
let localCloning: boolean | null = null;

const local = new ResidentWorker({
  name: 'pocket-tts',
  spawn: () => ({
    python: config.pocketTts.python,
    script: config.pocketTts.workerScript,
    env: {
      POCKET_TTS_VOICE: config.pocketTts.defaultVoice,
    },
  }),
  readyTimeoutMs: READY_TIMEOUT_MS,
  readyLimit: 'bounds-wait',
  requestTimeoutMs: REQUEST_TIMEOUT_MS,
  onReady: (msg) => {
    if (typeof msg.voice_cloning === 'boolean') {
      localCloning = msg.voice_cloning;
      if (!localCloning) {
        console.warn(
          '[pocket-tts] voice cloning UNAVAILABLE — cloned .wav voices will fall '
            + 'back to a built-in. Set HF_TOKEN to enable cloning.',
        );
      }
    }
  },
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

  const w = await local.ensureWorker();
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
