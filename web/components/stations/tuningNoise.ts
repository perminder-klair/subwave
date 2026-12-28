// The hiss between stations: what a listener hears from pressing Listen until the
// station's stream arrives, so a slow connection sounds like tuning and not like
// a dead button. Quiet, and it fades out under the music rather than cutting.

const LEVEL = 0.035;
const FADE_S = 0.35;

export interface TuningNoise {
  start(): void;
  stop(): void;
  close(): void;
}

/** Make it inside the press, or the browser keeps the audio context suspended.
 *  Null where there is no Web Audio: the station still plays, without the hiss. */
export function createTuningNoise(): TuningNoise | null {
  let ctx: AudioContext;
  try {
    ctx = new AudioContext();
  } catch {
    return null;
  }

  const hiss = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const samples = hiss.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;

  // The middle of a small speaker's range, which is where a radio hisses.
  const band = ctx.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = 1700;
  band.Q.value = 0.6;
  const level = ctx.createGain();
  level.gain.value = 0;
  band.connect(level).connect(ctx.destination);

  let source: AudioBufferSourceNode | null = null;

  const ramp = (to: number) => {
    const t = ctx.currentTime;
    level.gain.cancelScheduledValues(t);
    level.gain.setValueAtTime(level.gain.value, t);
    level.gain.linearRampToValueAtTime(to, t + FADE_S);
  };

  return {
    start() {
      void ctx.resume();
      if (!source) {
        source = ctx.createBufferSource();
        source.buffer = hiss;
        source.loop = true;
        source.connect(band);
        source.start();
      }
      ramp(LEVEL);
    },
    stop() {
      if (!source) return;
      ramp(0);
      source.stop(ctx.currentTime + FADE_S);
      source = null;
    },
    close() {
      void ctx.close();
    },
  };
}
