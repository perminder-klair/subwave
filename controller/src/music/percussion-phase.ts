// Where a track's on-beat percussion (hats, claps) is HEARD against its own
// grid. A stored grid places each beat where the beat tracker put it, and the
// ear does not lock to that point, nor to the kick's attack: in blind listening
// tests on on-air mixes it locked to the on-beat percussion, which sits a
// track-specific distance from the grid (here 0 to ~25 ms before or after it).
// So two grids aligned beat for beat sound right for some pairs and 15-20 ms
// off for others. Measured per side and differenced, this agreed with a
// listener's blind verdict on 13 of 15 mixes; a kick-attack correction (tried
// first, dropped) disagreed on 5 of 8, once by 27 ms on air.
//
// The measure: the audio above 2 kHz, its envelope's rises, folded over the
// track's own grid beats within FOLD_SEC either way (every beat weighs the
// same, whatever a fade does to its level). The fold's peak is where the
// percussion lands after its grid beat. Which folds to believe is
// percussion-phase-policy.ts.
//
// The decode is sequential with `-ss` as an OUTPUT option: an input seek on a
// VBR MP3 over HTTP is an estimate, and the mixer plays the track from its
// first sample, so this reads the same timeline. Never throws.
import { spawn } from 'node:child_process';

export const PHASE_SR = 22050;
export const FOLD_SEC = 0.12;
export const MIN_BEATS = 8;
const SMOOTH_SEC = 0.002;

export interface BeatOffset {
  offsetSec: number; // where the percussion lands after the grid beat (negative: before)
  share: number;     // the fold's peak height, 0-1: how many beats agree on it
  beats: number;
}

// The percussion's offset against the grid beats, from `pcm` (mono, high-passed,
// `sr`, sample 0 at `fromSec`). Null with too few whole beats or a silent signal.
export function beatOffset(pcm: Int16Array | Float64Array, sr: number, fromSec: number, beats: readonly number[]): BeatOffset | null {
  const n = pcm.length;
  if (n < 16 || beats.length < MIN_BEATS) return null;
  const k = Math.max(1, Math.round(SMOOTH_SEC * sr));
  // |x| smoothed over k samples, then its rises.
  const env = new Float64Array(n);
  let run = 0;
  for (let i = 0; i < n; i++) {
    run += Math.abs(pcm[i]);
    if (i >= k) run -= Math.abs(pcm[i - k]);
    env[i] = run / k;
  }
  const rise = new Float64Array(n);
  for (let i = 1; i < n; i++) rise[i] = Math.max(0, env[i] - env[i - 1]);
  const W = Math.round(FOLD_SEC * sr);
  const acc = new Float64Array(2 * W);
  let used = 0;
  for (const b of beats) {
    const c = Math.round((b - fromSec) * sr);
    if (c - W < 0 || c + W > n) continue;
    let max = 0;
    for (let j = 0; j < 2 * W; j++) if (rise[c - W + j] > max) max = rise[c - W + j];
    if (!(max > 0)) continue;
    for (let j = 0; j < 2 * W; j++) acc[j] += rise[c - W + j] / max;
    used++;
  }
  if (used < MIN_BEATS) return null;
  let best = 0;
  for (let j = 1; j < 2 * W; j++) if (acc[j] > acc[best]) best = j;
  return { offsetSec: (best - W) / sr, share: Math.round((acc[best] / used) * 100) / 100, beats: used };
}

// Decode [fromSec, toSec] of `source` (a file or an http URL) as mono s16 at
// PHASE_SR, above 2 kHz. Null on any failure, `reason` saying which, with any
// credential in a URL redacted. Aborting `signal` kills the decode at once.
export function decodeHighBand(source: string, fromSec: number, toSec: number, timeoutMs: number, signal?: AbortSignal):
  Promise<{ pcm: Int16Array | null; reason: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (pcm: Int16Array | null, reason: string) => {
      if (settled) return;
      settled = true;
      resolve({ pcm, reason: reason.replace(/([?&](?:t|s|p|u)=)[^&\s]+/g, '$1…') });
    };
    try {
      const proc = spawn('ffmpeg', [
        '-v', 'error', '-nostdin', '-i', source,
        '-ss', Math.max(0, fromSec).toFixed(4), '-t', Math.max(0.1, toSec - fromSec).toFixed(4),
        '-ac', '1', '-ar', String(PHASE_SR), '-af', 'highpass=f=2000,highpass=f=2000',
        '-f', 's16le', '-',
      ], { stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
      const chunks: Buffer[] = [];
      let err = '';
      proc.stdout.on('data', (d: Buffer) => chunks.push(d));
      proc.stderr.on('data', (d) => { if (err.length < 1000) err += d.toString(); });
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch { /* gone */ }
        done(null, `ffmpeg timed out after ${timeoutMs}ms`);
      }, timeoutMs);
      proc.on('error', (e) => { clearTimeout(timer); done(null, `ffmpeg unavailable: ${e.message}`); });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) return done(null, `ffmpeg exit ${code}: ${err.trim().slice(-200)}`);
        const buf = Buffer.concat(chunks);
        const pcm = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
        done(pcm, 'ok');
      });
    } catch (e) {
      done(null, `ffmpeg failed to start: ${(e as Error)?.message ?? e}`);
    }
  });
}
