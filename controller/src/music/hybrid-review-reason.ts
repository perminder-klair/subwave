// Preview annotation only. This does not change the Hybrid decision.
export function hybridReviewReason(basic: number, proposed: number) {
  if (!Number.isFinite(basic) || !Number.isFinite(proposed) || basic <= 0 || proposed <= 0) return null
  const ratio = proposed / basic
  if (Math.abs(ratio / 0.5 - 1) <= 0.020000001) return 'possible-half-time'
  if (Math.abs(ratio / 2 - 1) <= 0.020000001) return 'possible-double-time'
  return null
}

// Shared by preview, assessment and the transactional write guard.
export const MAX_HYBRID_INCREASE_BPM = 180

export function hybridDisposition(basic: number, proposed: number, reason: string) {
  if (reason === 'agreement') return 'agreement'
  if (reason === 'weak-grid') return 'weak'
  if (reason === 'insufficient-support') return 'unsupported'
  if (reason !== 'observed' || !Number.isFinite(proposed) || proposed <= 0 || proposed === basic) return 'deferred'
  if (proposed < basic) return 'decrease'
  if (hybridReviewReason(basic, proposed) === 'possible-double-time') return 'nearDouble'
  return proposed > MAX_HYBRID_INCREASE_BPM ? 'aboveCeiling' : 'increase'
}
