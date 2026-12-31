// Beats per bar of a measured grid, for the clip verifier's kick readings
// (controller/scripts/clip_qa.py, #2636). The verifier times each beat in a
// window one beat wide, so it needs to know how many beats a bar holds, and it
// refuses to assume 4/4: without a metre from the caller it leaves both kick
// readings absent (a bar-wide window over kick and snare returns a lag that
// belongs to neither).
//
// The metre here is the grid's own count, never a guess: the beats measured
// between consecutive downbeats. A librosa grid's bars are every 4th beat by
// construction, so it reads 4 and its beat windows are its own beats; a Beat
// This grid reads whatever its downbeats enclose. A window whose bars do not
// agree (a metre change, a dropped beat in most bars) has no metre, and the
// kick readings are absent for that clip rather than measured on a wrong beat.

/** A downbeat and a beat closer than this are the same instant: both lists
 *  are rounded milliseconds, and Beat This snaps its downbeats to its beats. */
const SAME_INSTANT_MS = 5;
/** Share of the window's bars that must hold the same count. */
const AGREEMENT = 0.75;
/** Fewer bars than this tell nothing about a metre. */
const MIN_BARS = 2;
/** clip_qa.py's MAX_BEATS_PER_BAR: anything above is not a bar. */
const MAX_BEATS_PER_BAR = 16;

/**
 * The grid's beats per bar over the bars that start inside [fromMs, toMs]
 * (every bar when the range is left out), or null when the grid cannot say.
 */
export function gridBeatsPerBar(
  beatsMs: readonly number[] | null | undefined,
  barsMs: readonly number[] | null | undefined,
  fromMs = -Infinity,
  toMs = Infinity,
): number | null {
  if (!beatsMs?.length || !barsMs || barsMs.length < MIN_BARS + 1) return null;
  const beats = beatsMs.filter(Number.isFinite).slice().sort((a, b) => a - b);
  const bars = barsMs.filter(Number.isFinite).slice().sort((a, b) => a - b);
  const counts = new Map<number, number>();
  let total = 0;
  for (let i = 0; i + 1 < bars.length; i++) {
    const start = bars[i]!;
    const end = bars[i + 1]!;
    if (start < fromMs || start > toMs) continue;
    const inside = beats.filter(t => t >= start - SAME_INSTANT_MS && t < end - SAME_INSTANT_MS).length;
    counts.set(inside, (counts.get(inside) ?? 0) + 1);
    total += 1;
  }
  if (total < MIN_BARS) return null;
  let best = 0;
  let bestBars = 0;
  for (const [beatCount, barCount] of counts) {
    if (barCount > bestBars) { best = beatCount; bestBars = barCount; }
  }
  if (best < 1 || best > MAX_BEATS_PER_BAR || bestBars < AGREEMENT * total) return null;
  return best;
}

// The incoming grid the clip verifier times the kicks against, for a render
// whose incoming window is [startMs, endMs] of the recording: the downbeats in
// it (absolute seconds; the worker moves them onto the clip) and the grid's own
// metre there. No metre, no grid: the verifier then leaves the kick readings
// absent rather than assume 4/4.
export function verifierGrid(
  grid: { beatsMs: readonly number[]; downbeatsMs: readonly number[] } | null | undefined,
  startMs: number,
  endMs: number,
): { bars_sec: number[]; beats_per_bar: number } | undefined {
  if (!grid) return undefined;
  const beatsPerBar = gridBeatsPerBar(grid.beatsMs, grid.downbeatsMs, startMs, endMs);
  if (beatsPerBar == null) return undefined;
  return {
    bars_sec: grid.downbeatsMs.filter(at => at >= startMs && at <= endMs).map(at => at / 1000),
    beats_per_bar: beatsPerBar,
  };
}

/** A grid's overall tempo: the mean of its ordinary beats, since one 20 ms-rounded
 *  interval is up to 4% off. For the log and the DJ's tempo lean, never to plan. */
export function gridBpm(grid: { beatsMs: readonly number[] }): number | null {
  const gaps = grid.beatsMs.slice(1).map((at, i) => at - grid.beatsMs[i]);
  if (gaps.length < 4) return null;
  const median = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  const usual = gaps.filter(gap => Math.abs(gap / median - 1) <= .1);
  return 60_000 / (usual.reduce((sum, gap) => sum + gap, 0) / usual.length);
}
