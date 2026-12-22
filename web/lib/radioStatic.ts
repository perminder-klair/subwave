// The footer dial's sound (components/landing/DialFooter.tsx): radio static
// between stations, and a short heterodyne whistle as the needle locks onto
// one. Everything is synthesised with Web Audio, so there is no file to fetch.
//
// Browsers start audio only after the page has had a click or key press, so
// the engine makes its AudioContext on the first `set` after that and stays
// silent before it: a hover alone never makes a sound on a fresh page. The
// listener's own off switch is `radioStaticEnabled`, kept in localStorage.

export type DialSound = 'rest' | 'static' | 'tuned';

const STORE_KEY = 'sw-dial-static';
const LEVEL = 0.07; // static at full: quiet, under anything else playing
const FADE_IN = 0.12;
const FADE_OUT = 0.08;

export function radioStaticEnabled(): boolean {
  try {
    return localStorage.getItem(STORE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setRadioStaticEnabled(on: boolean): void {
  try {
    if (on) localStorage.removeItem(STORE_KEY);
    else localStorage.setItem(STORE_KEY, 'off');
  } catch {
    // Private mode: the switch holds for this page only.
  }
}

// Two seconds of static, baked once: white noise under a slow, uneven swell,
// with sparse crackles, the way a dial sounds between stations.
function bakeStatic(ctx: AudioContext): AudioBuffer {
  const seconds = 2;
  const buf = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let pop = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / ctx.sampleRate;
    const swell = 0.62 + 0.24 * Math.sin(t * 2 * Math.PI * 3.1) + 0.14 * Math.sin(t * 2 * Math.PI * 11.7);
    if (pop <= 0.001 && Math.random() < 0.0009) pop = 0.6 + Math.random() * 0.8;
    pop *= 0.985;
    data[i] = (Math.random() * 2 - 1) * swell * 0.55 + (Math.random() * 2 - 1) * pop;
  }
  return buf;
}

export interface RadioStatic {
  /** What the dial is doing now. */
  set(state: DialSound): void;
  /** Where the needle is, 0 to 1 across the scale: it tunes the static's colour. */
  tune(fraction: number): void;
  dispose(): void;
}

export function createRadioStatic(): RadioStatic {
  let ctx: AudioContext | null = null;
  let level: GainNode | null = null;
  let band: BiquadFilterNode | null = null;
  let state: DialSound = 'rest';

  const canStart = () =>
    radioStaticEnabled() &&
    typeof window !== 'undefined' &&
    'AudioContext' in window &&
    (navigator.userActivation?.hasBeenActive ?? true);

  const ensure = (): AudioContext | null => {
    if (ctx) return ctx;
    if (!canStart()) return null;
    ctx = new AudioContext();
    const src = ctx.createBufferSource();
    src.buffer = bakeStatic(ctx);
    src.loop = true;
    const low = ctx.createBiquadFilter();
    low.type = 'highpass';
    low.frequency.value = 280;
    band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1800;
    band.Q.value = 0.6;
    level = ctx.createGain();
    level.gain.value = 0;
    src.connect(low).connect(band).connect(level).connect(ctx.destination);
    src.start();
    return ctx;
  };

  // The whistle of a carrier coming into tune: a falling sine, gone in 0.2 s.
  const whistle = (c: AudioContext) => {
    const now = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1500 + Math.random() * 400, now);
    osc.frequency.exponentialRampToValueAtTime(380, now + 0.18);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.05, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
    osc.connect(g).connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.22);
  };

  return {
    set(next) {
      if (next === state) return;
      const was = state;
      state = next;
      if (!radioStaticEnabled()) {
        if (level && ctx) level.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
        return;
      }
      const c = next === 'rest' ? ctx : ensure();
      if (!c || !level) return;
      if (c.state === 'suspended') void c.resume().catch(() => {});
      const now = c.currentTime;
      level.gain.cancelScheduledValues(now);
      level.gain.setValueAtTime(level.gain.value, now);
      if (next === 'static') {
        level.gain.linearRampToValueAtTime(LEVEL, now + FADE_IN);
      } else {
        level.gain.linearRampToValueAtTime(0, now + FADE_OUT);
        if (next === 'tuned' && was === 'static') whistle(c);
      }
    },
    tune(fraction) {
      if (!ctx || !band) return;
      const f = Math.min(Math.max(fraction, 0), 1);
      band.frequency.setTargetAtTime(900 + f * 2600, ctx.currentTime, 0.05);
    },
    dispose() {
      void ctx?.close().catch(() => {});
      ctx = null;
      level = null;
      band = null;
    },
  };
}
