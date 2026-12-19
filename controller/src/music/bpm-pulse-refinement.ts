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

const agrees = (a: number, b: number) => Math.abs(a / b - 1) <= .020000001;

// The gap here compares the two best pulses, unlike the model's baseline margin.
export function reviewTrack(stored: number, proposed: number, result: LibrosaTempos, score: PulseScore) {
  if (!Array.isArray(score.scores) || score.scores.length < 2 || !score.scores.every(pair =>
    Array.isArray(pair) && pair.length === 2 && Number.isFinite(pair[0]) && pair[0] >= 30 && pair[0] <= 300
    && Number.isFinite(pair[1]) && pair[1] >= 0 && pair[1] <= 1)) return null;
  const [[winner, first], [runner, second]] = [...score.scores].sort((a, b) => b[1] - a[1]);
  const gap = first - second;
  if (agrees(winner, stored)) return null;
  if (agrees(proposed, stored)) {
    const octave = agrees(winner, proposed * 2) || agrees(winner, proposed / 2);
    if (first < .5 || gap < (octave ? .8 : .5)) return null;
  } else {
    if (gap < (winner === proposed ? .7 : .8)) return null;
    if (Math.abs(proposed / stored - 1) <= .1) {
      if (winner !== proposed || result.track?.bpm !== proposed) return null;
    } else if (winner !== proposed && !score.switched) return null;
    if (winner >= 120 && agrees(runner * 2, winner)) return null;
  }
  return { track: winner, gap };
}

// A missing Head normally follows Track. Preserve a distinct measured opening
// unless it is a common subdivision of the new Track.
export function fallbackHead(track: number, candidate?: number | null) {
  if (!candidate || !(candidate >= 30 && candidate <= 300) || agrees(candidate, track)) return null;
  const ratio = Math.max(track, candidate) / Math.min(track, candidate);
  return [4 / 3, 1.5, 2].some(f => near(ratio, f)) ? null : candidate;
}

export function exitTail(base: number | null, result: LibrosaTempos) {
  const pulse = result.exit_pulse;
  if (!base || !pulse || result.stale_tail_window) return null;
  const { fit, peak } = pulse;
  if (!(fit >= 30 && fit <= 300 && peak > 0 && Number.isFinite(peak))) return null;
  if (Math.abs(fit / base - 1) <= .04 || near(peak, base) || near(peak, base / 2)) return null;
  return Math.round(fit * 10) / 10;
}
