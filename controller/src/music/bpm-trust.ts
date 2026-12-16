export const BPM_READINGS = ['track', 'head', 'tail'] as const;
export type BpmReading = typeof BPM_READINGS[number];
export type TrustKind = 'small' | 'large' | 'half' | 'double';
export type TrustCategory = `${BpmReading}:${TrustKind}`;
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
