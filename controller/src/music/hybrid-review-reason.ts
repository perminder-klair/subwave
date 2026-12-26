// What a Hybrid tempo may do. The one place that decides it: preview,
// assessment, the listing and the transactional write guard all ask here.
export const MAX_HYBRID_INCREASE_BPM = 180
// The section check only says the grid fits better than a Basic reading that is
// already off, and a wrong multiple passes it too: with Basic 4% low, twice the
// true tempo passed on 19 of 19 measured songs and 1.5 times on 22 of 23. So
// only a correction the size of a Basic error is saved unasked, never a jump.
export const MAX_HYBRID_INCREASE_RATIO = 1.15
// Basic itself can be a few percent off, so its double rarely lands on exactly 2.
const NEAR_DOUBLE = 0.05

export function hybridDisposition(basic: number, proposed: number, reason: string) {
  if (reason === 'agreement') return 'agreement'
  if (reason === 'weak-grid') return 'weak'
  if (reason === 'insufficient-support') return 'unsupported'
  if (reason !== 'observed' || !Number.isFinite(proposed) || proposed <= 0 || proposed === basic) return 'deferred'
  if (proposed < basic) return 'decrease'
  if (Math.abs(proposed / basic / 2 - 1) <= NEAR_DOUBLE) return 'nearDouble'
  if (proposed > MAX_HYBRID_INCREASE_BPM) return 'aboveCeiling'
  return proposed > basic * MAX_HYBRID_INCREASE_RATIO ? 'largeIncrease' : 'increase'
}
