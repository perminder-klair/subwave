import type { IncreaseBatch } from './hybrid-upgrade.js';
import { compareLibrosaTempos, isAvailable } from './analyzer.js'
import { cachedWholeBeatGridEvidence } from './whole-beat-grid.js'
import { getDb, getDbNonce } from './library-db/handle.js'
import { anyAnalyzerJobActive, analyzerJobWaiting, claimAnalyzerJob, releaseAnalyzerJob } from './analyzer-job-slot.js'
import { HYBRID_POLICY, readHybridObservation, saveHybridObservation } from './library-db/hybrid-observations.js'
import { get as settings } from '../settings/store.js'
import { hybridSectionRequest, bindHybridSections } from './hybrid-section-evidence.js'
import { commitHybridIncrease } from './hybrid-upgrade.js'
import { confirmHybridObservation, observeHybridTrack } from './hybrid-track-observation.js'
import { hybridDisposition } from './hybrid-review-reason.js'

// The worker rounds duration_s to 0.01 s but keeps the sample-accurate head end.
function matchesHeadWindow(end: number | undefined, duration: number) {
  if (end == null || !(end > 0 && end <= 40)) return false
  return duration > 40 ? end === 40 : Math.abs(end - duration) <= 0.005000001
}

function permission() {
  return settings().audio.wholeTrackBeatGrids === true
}

const runtime = { getDb, getDbNonce, permission, grid: cachedWholeBeatGridEvidence, isAvailable, compareLibrosaTempos }

function hybridObserver(env = runtime) {
  function snapshot(id: string) {
    const db = env.getDb()
    const permitted = env.permission()
    if (!db || !permitted) return null
    const row = db.prepare(`SELECT track_bpm AS control, decoded_duration_ms AS durationMs, file_size AS sourceBytes
      FROM tracks WHERE id=? AND track_bpm_estimate='legacy-head' AND track_bpm>0 AND decoded_duration_ms>0`)
      .get(id) as { control: number; durationMs: number; sourceBytes: number } | undefined
    if (!row) return null
    const cached = env.grid(id)
    if (!cached?.revision || cached.grid.source.bytes !== row.sourceBytes) return null
    const sourceSha = cached.grid.source.sha256
    const key = { trackId: id, revision: cached.revision, sourceSha, control: row.control, policy: HYBRID_POLICY }
    const nonce = env.getDbNonce()
    return { db, key, stamp: JSON.stringify([nonce,key,row,cached.grid.modelSha256,cached.filePath]),
      context: { ...row, ...cached, sourceSha, permitted, controlSource: 'legacy-head' as const } }
  }

  async function run(id: string, job: { increaseBatch?: IncreaseBatch; allowed: () => boolean }) {
    const initial = snapshot(id)
    if (!initial || !job.allowed()) return { reason: 'ineligible' }
    const { db, key, context, stamp } = initial
    const current = () => {
      const fresh = snapshot(id)
      return !!fresh && fresh.db === db && fresh.stamp === stamp && job.allowed()
    }
    const empty = { sections: [], sectionSourceSha: '', sectionRevision: null }
    const metadata = { durationMs: context.durationMs, sourceBytes: context.sourceBytes,
      filePath: context.filePath ?? null, model: context.grid.model, modelSha256: context.grid.modelSha256 }
    let preview: ReturnType<typeof observeHybridTrack> | undefined
    const saved = readHybridObservation(db, key) as (typeof metadata & {
      decision: ReturnType<typeof observeHybridTrack>; disposition: string; undone?: number
    }) | null
    if (saved && saved.durationMs === metadata.durationMs && saved.sourceBytes === metadata.sourceBytes
      && saved.filePath === metadata.filePath && saved.modelSha256 === metadata.modelSha256) {
      // Judged by today's limits, not by the word it was saved under.
      if (typeof job.increaseBatch !== 'string' || saved.undone
        || hybridDisposition(key.control, saved.decision?.bpm, saved.decision?.reason) !== 'increase') return { reason: 'cached' }
      // A cached proposal can select a track, never authorize the write.
      if (!saved.decision?.token) return { reason: 'stale' }
      preview = saved.decision
    }
    // Avoid probing the backend on every retry while a higher priority job owns the slot.
    if (anyAnalyzerJobActive() || analyzerJobWaiting('pick-time-grid')) return { reason: 'busy' }
    const analyzerUsable = await env.isAvailable()
    if (!analyzerUsable || !current()) return { reason: 'unavailable' }
    const input = { ...context, analyzerUsable }
    const request = hybridSectionRequest(input)
    function finish(evidence: typeof empty | NonNullable<ReturnType<typeof bindHybridSections>>) {
      const decision = observeHybridTrack({ ...input, ...evidence })
      const disposition = hybridDisposition(key.control, decision.bpm, decision.reason)
      if (disposition !== 'deferred') {
        const saved = db.transaction(() => {
          if (!current()) return false
          const increase = disposition === 'increase' ? job.increaseBatch : undefined
          if (preview && (!increase || preview.token !== decision.token || preview.bpm !== decision.bpm)) {
            // Dropped, or it would be measured and refused again on every scan.
            db.prepare(`DELETE FROM hybrid_observations WHERE track_id=? AND grid_revision=? AND policy=? AND control=? AND source_sha=?`)
              .run(id, key.revision, key.policy, key.control, key.sourceSha)
            return false
          }
          if (increase) {
            const fresh = snapshot(id)
            if (!fresh || !decision.token || !confirmHybridObservation(
              { ...fresh.context, analyzerUsable: true, ...evidence }, decision)) return false
          }
          // The same grid revision can be revisited after a duration or path change.
          db.prepare(`DELETE FROM hybrid_observations WHERE track_id=? AND grid_revision=? AND policy=? AND control=? AND source_sha=?`)
            .run(id, key.revision, key.policy, key.control, key.sourceSha)
          if (!saveHybridObservation(db, key, { ...metadata, decision, disposition, request,
            sections: evidence.sections, window: 'whole-track' })) throw new Error('Hybrid observation conflict')
          if (increase && decision.token) commitHybridIncrease(increase, key, decision.bpm, decision.token, metadata.modelSha256)
          return true
        }).immediate()
        if (!saved) return { reason: 'stale' }
        if (job.increaseBatch && disposition === 'increase') return { reason: 'applied' }
      }
      return decision
    }
    if (!request || Math.abs(request.grid / request.basic - 1) <= .020000001) return finish(empty)
    if (!claimAnalyzerJob('hybrid-observation')) return { reason: 'busy' }
    try {
      const measured = await env.compareLibrosaTempos(id, null, false, undefined, true, request)
      // An analyzer that knows the request always answers it, with null when it
      // could not measure. No answer at all is an image from before Hybrid.
      if (!measured.reason && measured.hybrid_sections === undefined) return { reason: 'outdated' }
      const evidence = bindHybridSections(request, measured)
      if (!current() || !evidence || measured.reason || measured.track?.bpm || measured.legacy_head !== key.control
        || measured.bytes !== context.sourceBytes || !measured.duration_s
        || Math.abs(measured.duration_s * 1000 - context.durationMs) > 2000
        || !matchesHeadWindow(measured.windows?.headEnd, measured.duration_s)) return { reason: 'stale' }
      return finish(evidence)
    } finally { releaseAnalyzerJob('hybrid-observation') }
  }

  return run
}
const observe = hybridObserver()
export function assessSavedHybrid(id: string, allowed: () => boolean, increaseBatch?: IncreaseBatch) {
  return observe(id, { allowed, increaseBatch })
}
