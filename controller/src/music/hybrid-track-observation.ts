import { createHash } from 'node:crypto'
import { wholeTrackBeatGridSchema } from '../schemas/beat-grid.js'
import { fitGridTempo } from './grid-fit.js'

export type TrackObservation = {
  // Beat Grids is the authorization switch.
  permitted: boolean
  analyzerUsable: boolean
  control: number
  controlSource: 'legacy-head' | 'full' | 'other'
  sourceSha: string
  sourceBytes: number
  durationMs: number
  revision: string | null
  grid: unknown
  // Each score pair measures onset coherence at control and grid BPM.
  sectionSourceSha: string
  sectionRevision: string | null
  sections: [number, number][]
}

// Observation only. The caller must bind section measurements to this source and revision.
export function observeHybridTrack(input: TrackObservation) {
  const keep = (reason: string) => ({ bpm: input.control, reason, revision: null, token: null as string | null })
  if (input.controlSource !== 'legacy-head') return keep('control-protected')
  if (!input.permitted || !input.analyzerUsable || !input.revision) return keep('not-permitted')
  const parsed = wholeTrackBeatGridSchema.safeParse(input.grid)
  if (!parsed.success) return keep('invalid-grid')
  const g = parsed.data
  if (g.status !== 'ready' || g.model !== 'small0' || g.source.sha256 !== input.sourceSha
    || g.source.bytes !== input.sourceBytes || Math.abs(g.durationMs - input.durationMs) > 2000) {
    return keep('stale-grid')
  }
  const fit = fitGridTempo(g.beatsMs.filter(t => t < input.durationMs), input.durationMs)
  if (!fit || fit.coverage < .8 || fit.steadyShare < .6 || fit.bpm > 200) return keep('weak-grid')
  if (Math.abs(fit.bpm / input.control - 1) <= .020000001) return keep('agreement')
  if (input.sectionSourceSha !== input.sourceSha || input.sectionRevision !== input.revision) return keep('stale-sections')
  const sections = input.sections.filter(s => s.every(Number.isFinite))
  if (sections.length < 2 || 3 * sections.filter(([b, g]) => g > b).length < 2 * sections.length) {
    return keep('insufficient-support')
  }
  // The drop and the kicks (whole-beat-grid.ts, THE HALF-BAR DROP) are added to a
  // stored grid without touching a beat, so they never make a suggestion stale.
  const timing = { ...(input.grid as object), halfBarDrop: undefined, kickBeats: undefined }
  const token = createHash('sha256').update(JSON.stringify({ ...input, grid: timing })).digest('hex')
  return { bpm: fit.bpm, reason: 'observed', revision: input.revision, token: token as string | null }
}

// Preview and apply use the same observation. Applying requires a fresh snapshot.
export function confirmHybridObservation(input: TrackObservation, approved: ReturnType<typeof observeHybridTrack>) {
  if (!input.revision || input.revision !== approved.revision) return false
  const current = observeHybridTrack(input)
  return current.reason === 'observed' && current.bpm === approved.bpm && current.token === approved.token
}
