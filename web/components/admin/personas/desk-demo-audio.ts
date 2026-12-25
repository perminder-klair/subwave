// The sound of the DJ-mode demo, made in the browser with the Stems page's two
// songs and its synth. It plays to the operator only, never on air. Built on
// the Play press, the gesture browsers want before a page may sound.
import { STEM_NAMES } from '../mixing-desk/stem-preview';
import { demoNoise, PART_LEVEL, playDemoNote } from '../stems/stem-demo-audio';
import {
  DESK_SEC, ECHO_FEEDBACK, ECHO_SEC, LEAD_SEC, SEAM_SEC,
  deskNotes, dryLevel, sendLevel, washLevel, type DeskMove,
} from './desk-demo';

export interface DeskDemo {
  /** Seconds into the demo. */
  position(): number;
  dispose(): void;
}

// Fine enough that the chop's gate lands on its beat without clicking.
const STEP_SEC = 0.01;

function fader(ctx: AudioContext, start: number, level: (t: number) => number): GainNode {
  const node = ctx.createGain();
  const curve = Float32Array.from({ length: Math.round(DESK_SEC / STEP_SEC) }, (_, i) => level((i + 0.5) * STEP_SEC));
  node.gain.value = curve[0]!;
  node.gain.setValueCurveAtTime(curve, start, DESK_SEC);
  return node;
}

function filter(ctx: AudioContext, type: BiquadFilterType, at: number, from: number, to: number, sec: number) {
  const node = ctx.createBiquadFilter();
  node.type = type;
  // The value too: until `at` a filter sits at its own default, 350 Hz.
  node.frequency.value = from;
  node.frequency.setValueAtTime(from, at);
  node.frequency.exponentialRampToValueAtTime(to, at + sec);
  return node;
}

/** A second and a half of decaying hiss: a room, near enough. */
function room(ctx: AudioContext): AudioBuffer {
  const length = Math.round(ctx.sampleRate * 1.5);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 2.5;
  }
  return buffer;
}

/** Null when the browser has no Web Audio. */
export function playDeskDemo(move: DeskMove, onEnd: () => void): DeskDemo | null {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return null;
  const ctx = new AudioContext();
  void ctx.resume().catch(() => {});
  const out = ctx.createDynamicsCompressor();
  out.threshold.value = -14;
  const master = ctx.createGain();
  master.gain.value = 0.8;
  out.connect(master).connect(ctx.destination);

  const start = ctx.currentTime + 0.08;
  const seam = start + LEAD_SEC;
  const hiss = demoNoise(ctx);
  const songs = { a: ctx.createGain(), b: ctx.createGain() };
  for (const song of ['a', 'b'] as const) {
    for (const stem of STEM_NAMES) {
      const part = ctx.createGain();
      part.gain.value = PART_LEVEL[stem];
      part.connect(songs[song]);
      for (const n of deskNotes(move, song, stem)) playDemoNote(ctx, hiss, stem, n, start + n.at, part);
    }
  }

  const dry = {
    a: fader(ctx, start, t => dryLevel(move, 'a', t)),
    b: fader(ctx, start, t => dryLevel(move, 'b', t)),
  };
  songs.a.connect(dry.a);
  songs.b.connect(dry.b);
  if (move === 'sweep') {
    dry.a.connect(filter(ctx, 'lowpass', seam, 16000, 180, SEAM_SEC * 0.85)).connect(out);
    dry.b.connect(out);
  } else if (move === 'blend') {
    dry.a.connect(filter(ctx, 'highpass', seam, 20, 500, SEAM_SEC * 0.6)).connect(out);
    dry.b.connect(filter(ctx, 'highpass', seam, 500, 20, SEAM_SEC * 0.6)).connect(out);
  } else {
    dry.a.connect(out);
    dry.b.connect(out);
  }

  if (move === 'washout') {
    const echo = ctx.createDelay(1);
    echo.delayTime.value = ECHO_SEC;
    const feedback = ctx.createGain();
    feedback.gain.value = ECHO_FEEDBACK;
    songs.a.connect(fader(ctx, start, t => sendLevel(move, t))).connect(echo);
    echo.connect(feedback).connect(echo);
    echo.connect(out);
  }
  if (move === 'dissolve') {
    const reverb = ctx.createConvolver();
    reverb.buffer = room(ctx);
    songs.a.connect(fader(ctx, start, t => sendLevel(move, t))).connect(reverb);
    reverb.connect(fader(ctx, start, t => 1.6 * washLevel(t))).connect(out);
  }

  let ended = false;
  const finish = window.setTimeout(() => { if (!ended) onEnd(); }, (DESK_SEC + 0.2) * 1000);
  return {
    position: () => Math.max(0, Math.min(DESK_SEC, ctx.currentTime - start)),
    dispose() {
      ended = true;
      window.clearTimeout(finish);
      // A short fade, so stopping mid-note doesn't click.
      master.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
      window.setTimeout(() => void ctx.close().catch(() => {}), 200);
    },
  };
}
