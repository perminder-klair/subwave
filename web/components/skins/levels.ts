// What a skin's own frame loop hears of the music: the low end and the overall
// level from the shared analyser (lib/hooks useAnalyser), a stand-in pulse at
// the track's tempo where the analyser can't be read, and the easing both are
// smoothed with. Drift's unfocus picture and Glass's lens read these.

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
