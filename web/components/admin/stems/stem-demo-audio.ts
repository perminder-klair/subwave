// The sound of the Stems page's demo, synthesised with Web Audio so there is no
// file to fetch and no recording to license. Built on the Play press, which is
// the gesture browsers want before a page may sound.
//
// Eight faders, one per part of each song, drawn from stem-demo.ts, then one
// switch per part that both songs share: muting "Vocals" takes out both
// singers, which is what separated stems let the station do.
import { STEM_NAMES, type StemName } from '../mixing-desk/stem-preview';
import { DEMO_SCORE, DEMO_SEC, HAT, KICK, demoLevel, type DemoMode, type DemoNote } from './stem-demo';

export interface StemDemo {
  /** Seconds into the demo. */
  position(): number;
  setHeard(stem: StemName, heard: boolean): void;
  dispose(): void;
}

/** How loud each part sits in the mix. */
export const PART_LEVEL: Record<StemName, number> = { drums: 0.55, bass: 0.34, other: 0.085, vocals: 0.2 };
const FADER_STEP_SEC = 0.025;
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** The hiss the drums are cut from. One per context. */
export function demoNoise(ctx: AudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 0.3, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function drum(ctx: AudioContext, hiss: AudioBuffer, n: DemoNote, at: number, out: AudioNode) {
  const amp = ctx.createGain();
  const tail = n.midi === HAT ? 0.05 : n.midi === KICK ? 0.22 : 0.16;
  amp.gain.setValueAtTime(n.level, at);
  amp.gain.exponentialRampToValueAtTime(0.001, at + tail);
  amp.connect(out);
  if (n.midi === KICK) {
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(150, at);
    osc.frequency.exponentialRampToValueAtTime(45, at + 0.09);
    osc.connect(amp);
    osc.start(at);
    osc.stop(at + tail);
    return;
  }
  const source = ctx.createBufferSource();
  source.buffer = hiss;
  const tone = ctx.createBiquadFilter();
  tone.type = n.midi === HAT ? 'highpass' : 'bandpass';
  tone.frequency.value = n.midi === HAT ? 7500 : 1800;
  tone.Q.value = 0.6;
  source.connect(tone).connect(amp);
  source.start(at);
  source.stop(at + tail);
}

function tone(ctx: AudioContext, stem: StemName, n: DemoNote, at: number, out: AudioNode) {
  const end = at + n.len;
  const amp = ctx.createGain();
  const attack = stem === 'vocals' ? 0.06 : 0.012;
  amp.gain.setValueAtTime(0, at);
  amp.gain.linearRampToValueAtTime(n.level, at + attack);
  amp.gain.setValueAtTime(n.level, Math.max(at + attack, end - 0.08));
  amp.gain.linearRampToValueAtTime(0, end);
  amp.connect(out);
  const osc = ctx.createOscillator();
  osc.type = stem === 'other' ? 'triangle' : 'sawtooth';
  osc.frequency.value = hz(n.midi);
  if (stem === 'vocals') {
    // Two resonances of an "ah" and a slow wobble: enough to read as a voice.
    for (const [frequency, q, level] of [[750, 7, 1], [1250, 9, 0.7]] as const) {
      const formant = ctx.createBiquadFilter();
      formant.type = 'bandpass';
      formant.frequency.value = frequency;
      formant.Q.value = q;
      const share = ctx.createGain();
      share.gain.value = level * 3;
      osc.connect(formant).connect(share).connect(amp);
    }
    const wobble = ctx.createOscillator();
    const depth = ctx.createGain();
    wobble.frequency.value = 5.3;
    depth.gain.value = 14;
    wobble.connect(depth).connect(osc.detune);
    wobble.start(at);
    wobble.stop(end);
  } else {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = stem === 'bass' ? 420 : 2600;
    osc.connect(filter).connect(amp);
  }
  osc.start(at);
  osc.stop(end);
}

/** One note of the demo's songs, on the part that plays it. The persona desk
 *  demo (personas/desk-demo-audio.ts) plays the same two songs through this. */
export function playDemoNote(ctx: AudioContext, hiss: AudioBuffer, stem: StemName, n: DemoNote, at: number, out: AudioNode) {
  if (stem === 'drums') drum(ctx, hiss, n, at, out);
  else tone(ctx, stem, n, at, out);
}

/** Null when the browser has no Web Audio. */
export function playStemDemo(mode: DemoMode, heard: ReadonlySet<StemName>, onEnd: () => void): StemDemo | null {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return null;
  const ctx = new AudioContext();
  void ctx.resume().catch(() => {});
  const out = ctx.createDynamicsCompressor();
  out.threshold.value = -14;
  const master = ctx.createGain();
  master.gain.value = 0.8;
  out.connect(master).connect(ctx.destination);

  const start = ctx.currentTime + 0.08;
  const hiss = demoNoise(ctx);
  const switches = {} as Record<StemName, GainNode>;
  for (const stem of STEM_NAMES) {
    const part = ctx.createGain();
    part.gain.value = heard.has(stem) ? 1 : 0;
    part.connect(out);
    switches[stem] = part;
    for (const song of ['a', 'b'] as const) {
      const fader = ctx.createGain();
      // Sampled between the steps: the renderer's own faders touch zero for an
      // instant at each end of a clip, which is not a level to ramp towards.
      const curve = Float32Array.from({ length: Math.round(DEMO_SEC / FADER_STEP_SEC) }, (_, i) =>
        demoLevel(mode, song, stem, (i + 0.5) * FADER_STEP_SEC) * PART_LEVEL[stem]);
      fader.gain.value = curve[0]!;
      fader.gain.setValueCurveAtTime(curve, start, DEMO_SEC);
      fader.connect(part);
      for (const n of DEMO_SCORE[song][stem]) playDemoNote(ctx, hiss, stem, n, start + n.at, fader);
    }
  }

  let ended = false;
  const finish = window.setTimeout(() => { if (!ended) onEnd(); }, (DEMO_SEC + 0.2) * 1000);
  return {
    position: () => Math.max(0, Math.min(DEMO_SEC, ctx.currentTime - start)),
    setHeard: (stem, on) => switches[stem].gain.setTargetAtTime(on ? 1 : 0, ctx.currentTime, 0.02),
    dispose() {
      ended = true;
      window.clearTimeout(finish);
      // A short fade, so stopping mid-note doesn't click.
      master.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
      window.setTimeout(() => void ctx.close().catch(() => {}), 200);
    },
  };
}
