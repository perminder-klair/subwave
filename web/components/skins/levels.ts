// What a skin's own frame loop hears of the music: the low end and the overall
// level from the shared analyser (lib/hooks useAnalyser), a stand-in pulse at
// the track's tempo where the analyser can't be read, and the easing both are
// smoothed with. Drift's unfocus picture, Glass's lens and the classic skin's
// record read these.

/** Frame-rate independent easing toward a target; `rate` is per second. */
export function ease(from: number, to: number, rate: number, dt: number): number {
  return from + (to - from) * (1 - Math.exp(-rate * dt));
}

export interface Levels {
  /** The low end, 0..1. */
  bass: number;
  /** Everything, 0..1. */
  level: number;
}

/** Bass and overall level from one getByteFrequencyData frame. */
export function levelsFromBins(bins: Uint8Array): Levels {
  const n = bins.length;
  if (n === 0) return { bass: 0, level: 0 };
  // The analyser's bins are linear in frequency, so the kick lives in the
  // first few and most of the rest is air: weigh the lower half for "level".
  const low = Math.max(2, n >> 5);
  const body = Math.max(low, n >> 1);
  let b = 0;
  let l = 0;
  for (let i = 0; i < body; i++) {
    const v = bins[i] ?? 0;
    if (i < low) b += v;
    l += v;
  }
  return { bass: b / (low * 255), level: Math.min(1, (l / (body * 255)) * 1.6) };
}

/** Where the analyser can't be read (iOS, a WebKit build that returns zeros):
 *  a pulse at the track's tempo, so the picture still moves to a song. */
export function syntheticLevels(seconds: number, bpm: number | null | undefined): Levels {
  const tempo = bpm && bpm >= 40 && bpm <= 240 ? bpm : 96;
  const phase = (seconds * tempo) / 60;
  const kick = Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * phase), 6);
  return { bass: 0.15 + 0.4 * kick, level: 0.4 + 0.08 * Math.sin(seconds * 0.7) };
}

// The kick is an onset, not a level. A loud track holds its low end high all
// the way through, so a picture driven by the bass itself would only sit
// swollen; the kick is how far the bass has just jumped above its own recent
// average, measured against the biggest such jump of the last few seconds, so a
// soft track's kick fills the picture as a hard one's does.

export interface Pulse {
  /** The low end, followed closely. */
  fast: number;
  /** The low end's recent average. */
  slow: number;
  /** The biggest recent jump of `fast` over `slow`: what a kick is on this
   *  track. It fades over a few seconds, so a breakdown finds its own scale. */
  peak: number;
  /** 0..1: a kick just landed. Up at once, gone in a fraction of a beat. */
  kick: number;
  /** 0..1: how loud the passage is, slow enough to breathe with. */
  level: number;
}

export const restPulse = (): Pulse => ({ fast: 0, slow: 0, peak: 0, kick: 0, level: 0 });

/* A jump smaller than this is the analyser's own ripple, never a kick. */
const ONSET_FLOOR = 0.05;

/** One frame of the pulse, in place. */
export function stepPulse(p: Pulse, want: Levels, dt: number): Pulse {
  p.fast = ease(p.fast, want.bass, want.bass > p.fast ? 40 : 9, dt);
  p.slow = ease(p.slow, want.bass, 1.4, dt);
  const onset = Math.max(0, p.fast - p.slow);
  p.peak = Math.max(onset, ease(p.peak, 0, 0.5, dt));
  // Squared, so the ripple between two kicks stays down.
  const hit = Math.min(1, onset / Math.max(p.peak, ONSET_FLOOR)) ** 2;
  p.kick = ease(p.kick, hit, hit > p.kick ? 45 : 7, dt);
  p.level = ease(p.level, want.level, want.level > p.level ? 5 : 1.2, dt);
  return p;
}
