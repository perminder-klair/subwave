// What a Hybrid tempo may do. The one place that decides it: preview,
// assessment, the listing and the transactional write guard all ask here.
export const MAX_HYBRID_INCREASE_BPM = 180
// The section check compares the grid with a Basic reading that is already off,
// so it cannot tell a double from the true tempo: with Basic 4% low, twice the
// true tempo passed on 19 of 19 measured songs. From here up it is the
// operator's call. A smaller jump is usually Basic's own mistake, 1.5 times
// included: of 46 suggestions more than 15% up, 44 were within 2% of Rekordbox
// and all 46 were closer to it than Basic.
export const NEAR_DOUBLE_FROM = 1.9
const NEAR_DOUBLE_TO = 2.1

export function hybridDisposition(basic: number, proposed: number, reason: string) {
  if (reason === 'agreement') return 'agreement'
  if (reason === 'weak-grid') return 'weak'
  if (reason === 'insufficient-support') return 'unsupported'
  if (reason !== 'observed' || !Number.isFinite(proposed) || proposed <= 0 || proposed === basic) return 'deferred'
  if (proposed < basic) return 'decrease'
  const belowDouble = proposed < basic * NEAR_DOUBLE_FROM
  if (!belowDouble && proposed <= basic * NEAR_DOUBLE_TO) return 'nearDouble'
  if (proposed > MAX_HYBRID_INCREASE_BPM) return 'aboveCeiling'
  return belowDouble ? 'increase' : 'largeIncrease'
}

// Recovery may fill in an unchanged tempo or make a small upward correction.
// Larger changes and decreases retain the catalogue reading for explicit review.
export function safeRecoveryTempo(stored: number, measured: number | null) {
  return measured != null && (measured === stored ||
    (measured > stored && measured <= MAX_HYBRID_INCREASE_BPM && measured <= stored * 1.05));
}
