import type { LibrosaTempos } from './analyzer.js'
import { fitGridTempo } from './grid-fit.js'
import { wholeTrackBeatGridSchema } from '../schemas/beat-grid.js'
import type { TrackObservation } from './hybrid-track-observation.js'

type Request = { source_sha: string; revision: string; basic: number; grid: number }
export function hybridSectionRequest(input: Omit<TrackObservation, 'sections' | 'sectionSourceSha' | 'sectionRevision'>): Request | null {
  const parsed = wholeTrackBeatGridSchema.safeParse(input.grid)
  if (!parsed.success || !input.revision || input.controlSource !== 'legacy-head') return null
  const g = parsed.data
  if (g.status !== 'ready' || g.model !== 'small0' || g.source.sha256 !== input.sourceSha
    || g.source.bytes !== input.sourceBytes || Math.abs(g.durationMs - input.durationMs) > 2000) return null
  const fit = fitGridTempo(g.beatsMs.filter(t => t < input.durationMs), input.durationMs)
  if (!fit || fit.coverage < .8 || fit.steadyShare < .6 || fit.bpm > 200) return null
  return { source_sha: input.sourceSha, revision: input.revision, basic: input.control, grid: fit.bpm }
}

export function bindHybridSections(request: Request, result: LibrosaTempos) {
  const e = result.hybrid_sections
  if (!e || result.source_sha256 !== request.source_sha || e.sectionSourceSha !== request.source_sha
    || e.sectionRevision !== request.revision || e.basic !== request.basic || e.grid !== request.grid) return null
  return { sections: e.sections, sectionSourceSha: e.sectionSourceSha, sectionRevision: e.sectionRevision }
}
