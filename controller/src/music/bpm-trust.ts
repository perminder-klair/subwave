export const BPM_READINGS = ['track', 'head', 'tail'] as const;
export type BpmReading = typeof BPM_READINGS[number];
export type TrustKind = 'small' | 'large' | 'half' | 'double';
export type TrustCategory = `${BpmReading}:${TrustKind | 'unchanged'}`;
export const MIN_CONFIRMATIONS = 60;
export const MAX_ERROR_BOUND = 0.05;

export function correctionKind(before: number | null, after: number | null): TrustKind | null {
  if (before == null || after == null || before <= 0 || after <= 0 || before === after) return null;
  const ratio = after / before;
  if (Math.abs(ratio / 2 - 1) <= .05) return 'double';
  if (Math.abs(ratio / .5 - 1) <= .05) return 'half';
  return Math.abs(ratio - 1) > .10 ? 'large' : 'small';
}

// Exact one-sided 95% upper bound for zero errors. For other counts use
// the one-sided Wilson upper bound. Only individual decisions count.
export function errorUpperBound(total: number, errors: number): number {
  if (!total) return 1;
  if (!errors) return 1 - Math.pow(.05, 1 / total);
  const z = 1.6448536269514722;
  const p = errors / total;
  const z2 = z * z;
  return Math.min(1, (p + z2 / (2 * total) + z * Math.sqrt(p * (1 - p) / total + z2 / (4 * total * total))) / (1 + z2 / total));
}

export function trustLevel(total: number, errors: number) {
  const upper = errorUpperBound(total, errors);
  return { total, errors, upper, trusted: total >= MIN_CONFIRMATIONS && upper <= MAX_ERROR_BOUND };
}

export function categoryFor(reading: BpmReading, before: number | null, after: number | null): TrustCategory | null {
  const kind = correctionKind(before, after);
  return kind ? `${reading}:${kind}` : null;
}

type Pulses = Record<BpmReading, number | null>;
export type PulseHistory = Partial<Record<TrustCategory, { total: number; halves: number; doubles: number }>>;

// A station heuristic, not a maximum tempo. A fast reading alone does
// not tell us that the music is at half speed.
export const SUSPICIOUS_BPM = 185;
const near = (a: number | null, b: number) => a != null && Math.abs(a / b - 1) <= .05;

// Require three fresh readings. Keep the edge's local drift, changing only
// the pulse subdivision. A catalogue fallback must never cast a second vote.
export function edgeCorrection({ track, head, tail }: Pulses) {
  if (track == null || head == null || tail == null
    || ![track, head, tail].every(v => Number.isFinite(v) && v >= 30 && v <= 300)) return null;
  for (const edge of ['head', 'tail'] as const) {
    const rate = edge === 'head' ? head : tail;
    const other = edge === 'head' ? tail : head;
    if (!near(other, track)) continue;
    const factor = near(rate, track * 2) ? .5 : near(rate, track / 2) ? 2 : null;
    if (!factor) continue;
    const adjusted = rate * factor;
    if (factor === 2 && adjusted > SUSPICIOUS_BPM) continue;
    if (adjusted < 30 || adjusted > 300 || !near(adjusted, other)) continue;
    return { edge, original: rate, bpm: Math.round(adjusted * 10) / 10 };
  }
  return null;
}
