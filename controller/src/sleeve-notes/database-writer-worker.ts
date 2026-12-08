import { retainGeniusResultInBatches } from './research-repository.js';
import { advanceSeriesLibraryScan, observeSeriesLibraryAlbum, retainLibrarySeriesClaims, retainMusicBrainzSeriesSnapshot } from './research-repository.js';
import { reconcileProvisionalArtists } from './artist-identity.js';
import { expandGeniusSamples, registerGeniusTraversal } from './genius-traversal.js';
import { connectionNameKey } from './library-connections.js';
import { open, withResearchDatabaseWriter, type ResearchWriterContext } from './db.js';
import type { ResearchWriteRequest } from './database-writer.js';
import * as repository from './research-repository.js';
import { finishBrainAlbumMatchesInDatabase } from './brain-album-research.js';
import { queueBrainArtistInDatabase } from './brain-coverage.js';
import { completeConnectionLibraryScan, reconcileConnectionIndex, saveConnectionLibraryAlbum } from './connection-index.js';
import { prepareGeniusJob, saveGeniusJob } from './genius-jobs.js';

type Request = ResearchWriteRequest & { id: number; context: ResearchWriterContext };

process.on('disconnect', () => process.exit(0));
let queue = Promise.resolve();

process.on('message', (message: Request) => {
  queue = queue.then(() => withResearchDatabaseWriter(message.context, async () => {
    const started = performance.now();
    let result: unknown;
    let detail = '';
    if (message.kind === 'persist') {
      await retainGeniusResultInBatches(message.recording, message.result);
      registerGeniusTraversal(message.recording, message.result);
      detail = ` (${message.result.credits.length + message.result.relationships.length} facts)`;
    } else if (message.kind === 'expand') {
      result = expandGeniusSamples(message.recordingId);
    } else if (message.kind === 'genius-prepare') {
      result = prepareGeniusJob(message.pilot);
    } else if (message.kind === 'genius-save') {
      await saveGeniusJob(message.work, message.result, message.cached);
    } else if (message.kind === 'genius-biography') {
      open().transaction(() => {
        if (message.biography) {
          repository.retainSourceDocument({ entityType: 'release-group', entityId: message.album.releaseGroupId,
            provider: 'genius', sourceUrl: message.biography.url, revisionId: null, contentKind: 'bounded-text',
            content: message.biography.text, attribution: 'Album description from Genius' });
          repository.enqueueResearchJob({ provider: 'researcher', subjectType: 'release', subjectId: message.album.releaseGroupId,
            capability: 'extract-genius-album', priority: 325, originLocalTrackId: message.job.originLocalTrackId });
          repository.forwardOperatorResearchRequest(message.job, 'researcher', 'extract-genius-album');
        }
        repository.finishResearchJob(message.job.id, 'complete');
      }).immediate();
    } else if (message.kind === 'genius-reserve') {
      result = repository.reserveGeniusProviderRequest(new Date(), message.capability);
    } else if (message.kind === 'genius-ledger') {
      repository.finishGeniusProviderRequest(message.idToFinish, message.outcome, message.status);
    } else if (message.kind === 'genius-job') {
      const { jobId, state } = message;
      open().transaction(() => {
        if (!open().prepare("SELECT 1 FROM sleeve_research_jobs WHERE id=? AND state='running'").get(jobId)) return;
        if (state === 'queued') repository.requeueResearchJob(jobId);
        else if (state === 'retry-at') repository.retryResearchJob(jobId, message.delay);
        else repository.finishResearchJob(jobId, state);
      }).immediate();
    } else if (message.kind === 'connection-index') {
      result = await reconcileConnectionIndex(open);
    } else if (message.kind === 'musicbrainz-prepare') {
      const job = repository.nextPendingResearchJob('musicbrainz', { promotedOnly: true })
        ?? repository.nextPendingResearchJob('musicbrainz', { subjectType: 'local-track', capability: 'match' })
        ?? repository.nextPendingResearchJob('musicbrainz', { subjectType: 'release', capability: 'release-context' });
      if (job?.subjectType === 'release') {
        const release = repository.canonicalReleaseForResearch(job.subjectId);
        if (release) {
          open().transaction(() => {
            repository.markResearchJobRunning(job.id);
            repository.retainSourceDocument({ entityType: 'release', entityId: release.id,
              provider: 'musicbrainz', sourceUrl: `https://musicbrainz.org/release/${encodeURIComponent(release.musicbrainzReleaseId)}`,
              revisionId: null, contentKind: 'structured-json', attribution: 'MusicBrainz data, CC0',
              content: JSON.stringify({ title: release.title, date: release.date, country: release.country,
                primaryType: release.primaryType, status: release.status, releaseGroupId: release.releaseGroupId,
                selectionReason: release.selectionReason }) });
            repository.finishResearchJob(job.id, 'complete');
          }).immediate();
          result = { progressed: true, releaseTitle: release.title };
        } else {
          repository.finishResearchJob(job.id, 'failed');
          result = { progressed: true };
        }
      } else if (job) {
        const attachment = repository.localAttachmentForMatch(job.subjectId);
        if (attachment) {
          const requestId = open().transaction(() => {
            repository.markResearchJobRunning(job.id);
            return repository.startProviderRequest({ provider: 'musicbrainz', capability: 'match' });
          }).immediate();
          result = { progressed: true, job, attachment, requestId };
        } else {
          repository.finishResearchJob(job.id, 'failed');
          result = { progressed: true };
        }
      } else result = { progressed: false };
    } else if (message.kind === 'musicbrainz-failure') {
      result = open().transaction(() => {
        const { job, requestId, status } = message;
        repository.finishProviderRequest(requestId, status === 429 ? 'rate-limited' : 'failed', status);
        const isRunning = open().prepare("SELECT 1 FROM sleeve_research_jobs WHERE id=? AND state='running'").get(job.id);
        if (!isRunning) return 0;
        repository.retryResearchJob(job.id, repository.musicBrainzRetryDelay(job.attempts + 1));
        return status === 429 || status === 503
          ? repository.deferMusicBrainzMatches(repository.musicBrainzOutageDelay(job.attempts + 1)) : 0;
      }).immediate();
    } else if (message.kind === 'musicbrainz-match') {
      const db = open();
      result = db.transaction(() => {
        const { attachment, job, requestId } = message;
        const current = repository.localAttachmentForMatch(job.subjectId);
        repository.finishProviderRequest(requestId, message.result ? 'ready' : 'no-match');
        if (!current || current.title !== attachment.title || current.artist !== attachment.artist
          || current.musicbrainzRecordingId !== attachment.musicbrainzRecordingId) {
          if (current) repository.requeueResearchJob(job.id);
          return false;
        }
        if (message.result) repository.retainCanonicalMusicBrainzMatchInDatabase(db, attachment.localTrackId, message.result, message.listenerPresent);
        finishBrainAlbumMatchesInDatabase(db, attachment.localTrackId, !!message.result);
        if (message.result) {
          const requested = db.prepare('SELECT operator_requested AS requested FROM sleeve_research_jobs WHERE id=?').get(job.id) as { requested: number } | undefined;
          if (requested?.requested) {
            const artist = db.prepare(`SELECT recording.artist_id AS id FROM sleeve_local_attachments local
              JOIN sleeve_recordings recording ON recording.id=local.recording_id WHERE local.local_track_id=?`).get(attachment.localTrackId) as { id: string | null } | undefined;
            if (!artist?.id) {
              repository.finishResearchJob(job.id, 'failed');
              return false;
            }
            queueBrainArtistInDatabase(db, artist.id);
            db.prepare('UPDATE sleeve_research_jobs SET operator_requested=0 WHERE id=?').run(job.id);
          }
        }
        repository.finishResearchJob(job.id, message.result ? 'complete' : 'failed');
        return true;
      }).immediate();
    } else if (message.kind === 'connection-album') {
      saveConnectionLibraryAlbum(open(), message);
    } else if (message.kind === 'finish-connection-scan') {
      completeConnectionLibraryScan(open(), message.generation, message.completedAt, message.runAfter);
    } else if (message.kind === 'series-album') {
      const db = open();
      result = db.transaction(() => {
        const linked = retainLibrarySeriesClaims({ localAlbumId: message.localAlbumId,
          releaseGroupMbid: message.releaseGroupMbid, songs: message.songs });
        observeSeriesLibraryAlbum(db, message.album, message.albumSongs, true);
        if (message.scanOffset !== null) advanceSeriesLibraryScan(message.scanOffset);
        return linked;
      })();
    } else if (message.kind === 'series-snapshot') {
      result = retainMusicBrainzSeriesSnapshot(message.series, message.snapshot);
    } else if (message.kind === 'artist-repair') {
      result = reconcileProvisionalArtists(open(), message.cursor);
    } else {
      const db = open();
      const unique = new Map(message.artists.map(artist => [artist.id, artist]));
      if (unique.size !== message.artists.length) throw new Error('Navidrome returned duplicate artist identities. The previous map has been kept.');
      const existing = (db.prepare('SELECT COUNT(*) AS count FROM sleeve_connection_library_artists').get() as { count: number }).count;
      if (!unique.size && existing) throw new Error('Navidrome returned an empty artist index. The previous map has been kept.');
      db.transaction(() => {
        const remove = db.prepare('DELETE FROM sleeve_connection_library_artists WHERE local_artist_id = ?');
        for (const row of db.prepare('SELECT local_artist_id AS id FROM sleeve_connection_library_artists').all() as Array<{ id: string }>) {
          if (!unique.has(row.id)) remove.run(row.id);
        }
        const insert = db.prepare(`INSERT INTO sleeve_connection_library_artists (local_artist_id, name, name_key) VALUES (?, ?, ?)
          ON CONFLICT(local_artist_id) DO UPDATE SET name=excluded.name, name_key=excluded.name_key
          WHERE name IS NOT excluded.name OR name_key IS NOT excluded.name_key`);
        for (const artist of unique.values()) insert.run(artist.id, artist.name, connectionNameKey(artist.name));
        db.prepare(`INSERT INTO sleeve_connection_artist_population (id, completed_at) VALUES (1, ?)
          ON CONFLICT(id) DO UPDATE SET completed_at = excluded.completed_at`).run(message.completedAt);
      })();
      result = unique.size;
    }
    const elapsed = Math.round(performance.now() - started);
    if (elapsed >= 100) console.warn(`[sleeve-notes] Database writer ${message.kind}: ${elapsed}ms${detail}`);
    return result;
  })).then(result => {
    process.send?.({ id: message.id, result });
  }).catch(error => {
    process.send?.({ id: message.id, error: error instanceof Error ? error.message : String(error) });
  });
});
