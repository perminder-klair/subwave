// The changelog's piano, synthesised with Web Audio so there is no file to
// fetch. Made on the Play press, which is the gesture browsers want before
// they let a page sound.
import type { Strike } from './score';

const MAX_VOICES = 28;
const LEVEL = 0.32;

export interface Pianola {
  /** Strike notes together, or `spread` seconds apart as a rolled chord. */
  strike(notes: Strike[], spread?: number): void;
  dispose(): void;
}

// The strings: a struck string's partials, falling away quickly.
function stringWave(ctx: AudioContext): PeriodicWave {
  const partials = [0, 1, 0.52, 0.3, 0.17, 0.1, 0.07, 0.03, 0.035, 0.015];
  return ctx.createPeriodicWave(new Float32Array(partials.length), new Float32Array(partials));
}

// The room: a second of decaying noise, a little darker as it goes.
function room(ctx: AudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * 1.3);
  const buf = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const smooth = 0.25 + 0.6 * t;
      last = last * smooth + (Math.random() * 2 - 1) * (1 - smooth);
      data[i] = last * (1 - t) ** 3;
    }
  }
  return buf;
}

/** Null when the browser has no Web Audio: the roll then turns in silence. */
export function createPianola(): Pianola | null {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return null;
  const ctx = new AudioContext();
  void ctx.resume().catch(() => {});
  const wave = stringWave(ctx);

  const out = ctx.createDynamicsCompressor();
  out.threshold.value = -16;
  out.ratio.value = 5;
  const level = ctx.createGain();
  level.gain.value = LEVEL;
  const verb = ctx.createConvolver();
  verb.buffer = room(ctx);
  const wet = ctx.createGain();
  wet.gain.value = 0.5;
  level.connect(out);
  level.connect(verb).connect(wet).connect(out);
  out.connect(ctx.destination);

  let voices = 0;

  const note = ({ midi, velocity, ring }: Strike, at: number) => {
    if (voices >= MAX_VOICES) return;
    voices++;
    const freq = 440 * 2 ** ((midi - 69) / 12);
    const end = at + ring + 0.05;

    const amp = ctx.createGain();
    const peak = velocity * (midi < 48 ? 0.5 : 0.34);
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.exponentialRampToValueAtTime(peak, at + 0.004);
    amp.gain.exponentialRampToValueAtTime(peak * 0.35, at + Math.min(0.25, ring * 0.4));
    amp.gain.exponentialRampToValueAtTime(0.0001, at + ring);

    // A hard strike is a bright one, and it dulls as it rings.
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.setValueAtTime(Math.min(9000, freq * (3 + velocity * 7)), at);
    tone.frequency.exponentialRampToValueAtTime(Math.max(300, freq * 1.8), at + ring);

    // Low notes to the left, high ones to the right, as the player hears it.
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-0.6, Math.min(0.6, (midi - 62) / 36));
    tone.connect(amp).connect(pan).connect(level);

    // Two strings, a hair out with each other: a pub piano, not a concert one.
    const strings = [-4, 4].map((cents) => {
      const osc = ctx.createOscillator();
      osc.setPeriodicWave(wave);
      osc.frequency.value = freq;
      osc.detune.value = cents;
      osc.connect(tone);
      osc.start(at);
      osc.stop(end);
      return osc;
    });
    strings[0]!.onended = () => {
      voices--;
      pan.disconnect();
    };
  };

  return {
    strike(notes, spread = 0) {
      const at = ctx.currentTime + 0.005;
      notes.forEach((n, i) => note(n, at + i * spread));
    },
    dispose() {
      // A short fade, so stopping mid-note doesn't click.
      level.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
      wet.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
      window.setTimeout(() => void ctx.close().catch(() => {}), 300);
    },
  };
}
