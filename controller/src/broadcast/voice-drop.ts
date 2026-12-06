// A voice drop: the operator's own recording, aired through the voice path a
// typed line takes (S4, getsubwave/subwave-pro#56). The console records on its
// own machine and uploads the take; the station levels it and hands it to
// `queue.announce` as an already-rendered clip, so it ducks the music, waits
// its turn on the voice chain and is logged exactly like a RAW `/dj/say`.
//
// The words are the operator's, never a model's, so the clip is stamped
// verbatim and no prompt reads it back. Its booth text says only that a drop
// aired: nothing transcribes it (that is S22).
//
// A drop aired now is written beside the TTS clips in `config.piper.outDir`,
// so the hourly voice sweep removes it like any other spoken clip. A drop
// PLACED in the queue can wait longer than that sweep's hour, so it lives in
// its own folder, `PLACED_DIR`: it is deleted when it is removed, and
// `sweepPlacedDrops` deletes only an hour-old file no queued track holds.

import crypto from 'node:crypto';
import { readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { config, STATE_DIR } from '../config.js';
import { VOICE_TARGET_LUFS } from '../audio/clip-level.js';
import { ACCEPTED_AUDIO_EXTS, extOf, hasFfmpeg, isAcceptedAudio, probeDurationSec, transcodeAudio } from '../audio/audio-import.js';
import { VOICE_CLIP_MAX_MS } from './queue/voice-io.js';

/** The longest drop, 88.5 s. The voice chain holds for the clip plus its
 * lead-in and tail, at most VOICE_HOLD_MAX_MS (90 s), so a longer drop would
 * have the next speech start over its end. */
export const DROP_MAX_SEC = VOICE_CLIP_MAX_MS / 1000;
/** Shorter than this is a slip of the button, not a drop. */
export const DROP_MIN_SEC = 0.3;
/** 88.5 s of 48 kHz stereo 16-bit WAV is about 17 MB. */
export const DROP_MAX_BYTES = 20 * 1024 * 1024;
const DROP_SAMPLE_RATE = 44_100;
/** Where placed drops wait for their change. Under the state dir, which the
 * mixer mounts too. */
export const PLACED_DIR = path.join(STATE_DIR, 'voice-drops');
/** A placed drop's file no queued track holds is kept this long first, so a
 * drop being placed right now is never swept from under its own write. */
const PLACED_SWEEP_AGE_MS = 60 * 60 * 1000;

/** A drop the station turned down: `status` is the HTTP answer. */
export class DropRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** What a console reads before it offers drops (`GET /dj/drop`). */
export async function dropCapability() {
  const ffmpeg = await hasFfmpeg();
  return {
    available: ffmpeg,
    maxSec: DROP_MAX_SEC,
    formats: [...ACCEPTED_AUDIO_EXTS],
    ...(ffmpeg ? {} : { reason: 'this station needs ffmpeg to take voice drops' }),
  };
}

/** Levels an upload into a mono WAV the mixer reads, and measures it. Throws
 * `DropRefused` for anything that is not a drop; nothing is left behind. */
export async function importDrop(
  buffer: Buffer,
  originalName: string,
  { dir = config.piper.outDir }: { dir?: string } = {},
): Promise<{ wavPath: string; durationSec: number }> {
  if (!buffer?.length) throw new DropRefused(400, 'the drop is empty');
  if (!isAcceptedAudio(originalName)) {
    throw new DropRefused(400, `a drop must be ${ACCEPTED_AUDIO_EXTS.join(', ')}${extOf(originalName) ? `, not .${extOf(originalName)}` : ''}`);
  }
  if (!(await hasFfmpeg())) throw new DropRefused(503, 'this station needs ffmpeg to take voice drops');
  const wavPath = path.join(dir, `drop-${crypto.randomBytes(6).toString('hex')}.wav`);
  try {
    // A microphone's own level is anyone's guess, so it is levelled to where
    // voice levelling (clip-level.ts) puts a rendered voice: a drop airs at
    // gain 0 and levelling never measures it, so this is the level it airs at.
    await transcodeAudio(buffer, {
      outPath: wavPath, format: 'wav', loudnorm: true, loudnormLufs: VOICE_TARGET_LUFS,
      sampleRate: DROP_SAMPLE_RATE, channels: 1,
    });
  } catch (err) {
    await unlink(wavPath).catch(() => {});
    // A system error is the station's, not the take's: it goes to the route
    // as a 500. Only ffmpeg refusing the bytes is a 400.
    if (stationFault(err)) throw err;
    throw new DropRefused(400, 'the drop could not be read as audio');
  }
  const durationSec = await probeDurationSec(wavPath);
  const refusal = durationSec == null
    ? 'the length of the drop could not be measured'
    : durationSec < DROP_MIN_SEC
      ? 'the drop is too short to air'
      : durationSec > DROP_MAX_SEC
        ? `the drop is ${Math.ceil(durationSec * 10) / 10} s; the longest is ${DROP_MAX_SEC} s`
        : null;
  if (refusal) {
    await unlink(wavPath).catch(() => {});
    throw new DropRefused(400, refusal);
  }
  return { wavPath, durationSec: durationSec! };
}

// Node's own errors carry a code (the temp file's write, ffmpeg not there to
// spawn); ffmpeg reports a failed write of its output only in its stderr.
const STATION_FAULT_RE = /No space left on device|Permission denied|Read-only file system|Disk quota exceeded/i;
function stationFault(err: unknown): boolean {
  return Boolean((err as NodeJS.ErrnoException)?.code) || STATION_FAULT_RE.test((err as Error)?.message ?? '');
}

/** What the booth shows for a drop: that it aired and how long, never words. */
export function dropBoothText(durationSec: number): string {
  const s = Math.round(durationSec);
  return `Voice drop (${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')})`;
}

/** A new id for a placed drop. */
export function newDropId(): string {
  return crypto.randomBytes(6).toString('hex');
}

/** Deletes placed-drop files no queued track holds, once they are an hour
 *  old. Returns how many went. */
export async function sweepPlacedDrops(held: ReadonlySet<string>, nowMs = Date.now()): Promise<number> {
  let names: string[];
  try {
    names = await readdir(PLACED_DIR);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!/^drop-[0-9a-f]+\.wav$/.test(name)) continue;
    const file = path.join(PLACED_DIR, name);
    if (held.has(file)) continue;
    try {
      if (nowMs - (await stat(file)).mtimeMs < PLACED_SWEEP_AGE_MS) continue;
      await unlink(file);
      removed++;
    } catch { /* gone already */ }
  }
  return removed;
}
