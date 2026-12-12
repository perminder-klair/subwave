import { open } from './db.js';
import { enqueueNextGeniusLibrarySeed, librarySeedRecording, associateCachedLibrarySeed } from './genius-seeding.js';
import { cachedGeniusSong, traversalHasSource, traversalRecording, geniusTraversalArtistAllowed,
  knownGeniusSongId, associateCachedGeniusSong, registerGeniusTraversal } from './genius-traversal.js';
import { connectionArtistNames } from './library-connections.js';
import * as repository from './research-repository.js';
import type { SleeveProviderResult } from './provider.js';

export interface PreparedGeniusJob {
  job: repository.PendingResearchJob;
  recording: repository.RecordingForGenius | null;
  album: repository.GeniusAlbumPilotSource | null;
  local: repository.LocalAttachmentForMatch | null;
  cached: SleeveProviderResult | null;
  songId: string | null;
}

export function prepareGeniusJob(pilot: boolean): { work: PreparedGeniusJob | null; progressed: boolean; pilotQueued: number } {
  const pilotQueued = pilot ? repository.enqueueGeniusAlbumPilotJobs() : 0;
  let job = repository.nextPendingResearchJob('genius', { promotedOnly: true })
    ?? repository.nextPendingResearchJob('genius', { subjectType: 'local-track', capability: 'connections' })
    ?? repository.nextPendingResearchJob('genius', { subjectType: 'recording', capability: 'connections' })
    ?? repository.nextPendingResearchJob('genius', { subjectType: 'release', capability: 'album-biography' })
    ?? repository.nextPendingResearchJob('genius', { capability: 'expand-samples' })
    ?? repository.nextPendingResearchJob('genius', { capability: 'sample-traversal' });
  if (!job) {
    job = repository.nextPendingResearchJob('genius', { capability: 'library-seed' });
    if (!job && enqueueNextGeniusLibrarySeed()) job = repository.nextPendingResearchJob('genius', { capability: 'library-seed' });
  }
  const finished = { work: null, progressed: !!job, pilotQueued };
  if (!job) return finished;
  let cached: SleeveProviderResult | null = null;
  const recording = job.subjectType === 'local-track' ? repository.localRecordingForGenius(job.subjectId, metadata => {
    const result = cachedGeniusSong(metadata);
    if (!result || !associateCachedGeniusSong(job.subjectId, result.identity.providerId)) return null;
    const saved = open().prepare('SELECT recording_id AS id FROM sleeve_genius_local_tracks WHERE local_track_id=?')
      .get(job.subjectId) as { id: string };
    cached = result;
    return { ...metadata, id: saved.id, geniusSongId: result.identity.providerId };
  })
    : job.subjectType === 'recording' ? repository.recordingForGenius(job.subjectId) ?? traversalRecording(job.subjectId)
      ?? (job.capability === 'library-seed' ? librarySeedRecording(job.subjectId) : null) : null;
  if (job.capability === 'sample-traversal' && recording
    && (traversalHasSource(job.subjectId) || !geniusTraversalArtistAllowed(recording.artist))) {
    repository.finishResearchJob(job.id, 'complete');
    return finished;
  }
  const album = job.subjectType === 'release' ? repository.geniusAlbumPilotSource(job.subjectId) : null;
  if (job.subjectType === 'release' && (!album || (album.songIds?.length ?? 1) < 3)
    && repository.geniusAlbumConnectionsPending(job.subjectId)) {
    repository.retryResearchJob(job.id, 60_000);
    return finished;
  }
  if (job.subjectType === 'release' ? !album : !recording) {
    repository.finishResearchJob(job.id, 'failed');
    return finished;
  }
  const local = job.subjectType === 'local-track' ? repository.localAttachmentForMatch(job.subjectId) : null;
  let songId: string | null = null;
  if (recording && !cached && job.capability !== 'expand-samples') {
    const names = connectionArtistNames(open());
    cached = cachedGeniusSong(recording, names);
    if (!cached) songId = recording.geniusSongId ?? knownGeniusSongId(recording, names);
  }
  repository.markResearchJobRunning(job.id);
  return { progressed: true, pilotQueued, work: { job, recording, album, local, cached, songId } };
}

export async function saveGeniusJob(
  work: Pick<PreparedGeniusJob, 'job' | 'recording' | 'local'>,
  result: SleeveProviderResult | null,
  cached: boolean,
): Promise<void> {
  const { job, recording, local } = work;
  const db = open();
  const retain = db.transaction(() => {
    if (job.subjectType === 'local-track') {
      const current = repository.localAttachmentForMatch(job.subjectId);
      if (!current || !local || current.title !== local.title || current.artist !== local.artist
        || current.musicbrainzRecordingId !== local.musicbrainzRecordingId) {
        if (current) repository.requeueResearchJob(job.id);
        return false;
      }
    }
    if (job.capability === 'library-seed' && !librarySeedRecording(job.subjectId)) {
      repository.finishResearchJob(job.id, 'failed');
      return false;
    }
    if (result) {
      const localTrackId = job.subjectType === 'local-track' ? job.subjectId : job.originLocalTrackId;
      const reused = cached && localTrackId && (job.capability === 'library-seed'
        ? associateCachedLibrarySeed(localTrackId, result.identity.providerId)
        : associateCachedGeniusSong(localTrackId, result.identity.providerId));
      if (!reused) return true;
    }
    repository.finishResearchJob(job.id, 'complete');
    return false;
  }).immediate();
  if (retain && result && recording) {
    await repository.retainGeniusResultInBatches(recording, result);
    registerGeniusTraversal(recording, result);
    // An encounter may invalidate and requeue the job between claim batches.
    if (open().prepare("SELECT 1 FROM sleeve_research_jobs WHERE id=? AND state='running'").get(job.id))
      repository.finishResearchJob(job.id, 'complete');
  }
}
