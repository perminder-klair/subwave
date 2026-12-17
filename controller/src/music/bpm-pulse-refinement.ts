import type { LibrosaTempos, PulseScore } from './analyzer.js';

type Values = { track: number | null; head: number | null; tail: number | null };
const ratios = [1, .5, 2, 2 / 3, 1.5, .75, 4 / 3];
const near = (a: number, b: number) => Math.abs(a / b - 1) <= .03;

// Preserve local drift when a fresh edge supports a subdivision of the new Track.
export function refinedPulseReadings(
  base: number, after: Values, result: LibrosaTempos, score: PulseScore,
): Values {
  const track = score.bpm;
  const edges = { head: after.head, tail: after.tail };
  if (score.switched) {
    for (const edge of ['head', 'tail'] as const) {
      const value = edges[edge];
      if (!value || !result[edge]?.candidate || near(value, track)) continue;
      if (!ratios.some(r => near(value, base * r))) continue;
      const factor = ratios.slice(1).reduce((best, r) =>
        Math.abs(value / r / track - 1) < Math.abs(value / best / track - 1) ? r : best);
      if (near(value / factor, track)) edges[edge] = Math.round(value / factor * 10) / 10;
    }
  }
  return { track, ...edges };
}
