// Beat Grids is the independent authorization switch on #2643.
export type HybridPermission = {
  stemsEnabled: boolean
  stemsStyle: 'legacy' | 'new-style'
  newStyleStemBeats: boolean
  wholeTrackBeatGrids: boolean
  pairDrain: boolean
}

export function hybridPermitted(settings: HybridPermission, analyzerUsable: boolean, evidenceCurrent: boolean): boolean {
  return settings.wholeTrackBeatGrids && analyzerUsable && evidenceCurrent
}

export function hybridApprovalCurrent(
  settings: HybridPermission, analyzerUsable: boolean, revision: string | null, approvedRevision: string | null,
): boolean {
  return hybridPermitted(settings, analyzerUsable, !!revision && revision === approvedRevision)
}
