// Treble percussion as audio, for the percussion phase tests.
import { PHASE_SR } from '../../src/music/percussion-phase.js';

/** Mono s16 at PHASE_SR: a 6 ms noise burst with a 1 ms attack at each time, over a noise floor. */
export function hats(times: readonly number[], lengthSec: number, noise = 800): Int16Array {
  const pcm = new Float64Array(Math.round(lengthSec * PHASE_SR));
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 - 0.5; };
  for (const at of times) {
    const i0 = Math.round(at * PHASE_SR);
    for (let i = 0; i < 0.006 * PHASE_SR; i++) {
      const t = i / PHASE_SR;
      if (i0 + i >= 0 && i0 + i < pcm.length) pcm[i0 + i] += 20000 * Math.min(1, t / 0.001) * Math.exp(-t / 0.002) * rnd();
    }
  }
  return Int16Array.from(pcm, (x) => Math.max(-32768, Math.min(32767, Math.round(x + noise * rnd()))));
}

/** The samples as a WAV file's bytes. */
export function wavOf(pcm: Int16Array, sr = PHASE_SR): Buffer {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + pcm.length * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(pcm.length * 2, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(b, 44);
  return b;
}
