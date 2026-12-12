import { librarySourceKey } from './local-identity.js';
import { runResearchDatabaseWork } from './db.js';
// Quiet-time Stage 2 matching. This intentionally has no timer or server
// wiring yet: the caller must supply the station's playback-critical quiet
// gate, so a future scheduler cannot accidentally turn it into a foreground
// collector.
import { sendResearchWrite } from './database-writer.js';
import * as musicbrainz from '../music/musicbrainz.js';
import * as settings from '../settings.js';
import * as repository from './research-repository.js';
import { gatedListenerCount } from '../broadcast/listeners.js';

export interface QuietGate {
  isQuiet(): boolean;
  /** True only for confirmed zero-listener background-maintenance windows. */
  isEmptyMaintenanceAllowed?(): boolean;
}

export interface CanonicalRecordingLookup {
  lookup(track: { title: string; artist: string | null; mbid: string | null }): Promise<musicbrainz.CanonicalMusicBrainzRecording | null>;
}

export class MusicBrainzMatchWorker {
  private running = false;

  constructor(
    private readonly quietGate: QuietGate,
    private readonly lookup: CanonicalRecordingLookup = { lookup: musicbrainz.lookupCanonicalRecording },
  ) {}

  async runOnce(): Promise<boolean> {
    return runResearchDatabaseWork(()=>this.runOnceInner());
  }
  private async runOnceInner(): Promise<boolean> {
    if (this.running || settings.get().djBehaviour.extendedSleeveNotes !== true || settings.get().djBehaviour.sleeveNotesCollectionPaused === true || !this.quietGate.isQuiet()) return false;
    this.running = true;
    const sourceKey = librarySourceKey();
    try {
      const prepared = await sendResearchWrite<{ progressed: boolean; releaseTitle?: string } & Partial<{
        job: repository.PendingResearchJob; attachment: repository.LocalAttachmentForMatch; requestId: string;
      }>>({ kind: 'musicbrainz-prepare' }, sourceKey);
      const { job, attachment, requestId } = prepared;
      if (prepared.releaseTitle) console.log(`[sleeve-notes] MusicBrainz release context retained: ${prepared.releaseTitle}`);
      if (!job || !attachment || !requestId) return prepared.progressed;
      const description = `${attachment.artist ? `${attachment.artist} — ` : ''}${attachment.title}`;
      try {
        console.log(`[sleeve-notes] MusicBrainz match: ${description}`);
        const result = await this.lookup.lookup({
          title: attachment.title, artist: attachment.artist, mbid: attachment.musicbrainzRecordingId,
        });
        if (sourceKey !== librarySourceKey()) {
          // The controller owns the real source transition.
          repository.finishProviderRequest(requestId, result ? 'ready' : 'no-match');
          return true;
        }
        const retained = await sendResearchWrite<boolean>({ kind: 'musicbrainz-match', job, requestId,
          attachment, result, listenerPresent: (gatedListenerCount() ?? 0) > 0 }, sourceKey);
        if (retained) {
          if (result) console.log(`[sleeve-notes] MusicBrainz matched: ${result.artist?.name ?? 'Unknown artist'} — ${result.title}`);
          else console.log(`[sleeve-notes] MusicBrainz no confident match: ${description}`);
        }
      } catch (error: unknown) {
        if (sourceKey !== librarySourceKey()) return true;
        const message = error instanceof Error ? error.message : String(error);
        const status = Number(message.match(/HTTP\s+(\d{3})/)?.[1]) || null;
        const deferred = await sendResearchWrite<number>({ kind: 'musicbrainz-failure', job, requestId, status }, sourceKey);
        if (status === 429 || status === 503) {
          const delay = repository.musicBrainzOutageDelay(job.attempts + 1);
          console.warn(`[sleeve-notes] MusicBrainz ${status}; deferred ${deferred} pending matches for ${Math.round(delay / 60_000)}m`);
        } else {
          console.warn(`[sleeve-notes] MusicBrainz match deferred: ${message}`);
        }
      }
      return true;
    } catch (error) {
      console.warn('[sleeve-notes] MusicBrainz matching deferred:', error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      this.running = false;
    }
  }

}

let timer: ReturnType<typeof setInterval> | null = null;

/** Start the deliberately slow, single-flight Stage-2 matcher. */
export function startMusicBrainzMatchWorker(quietGate: QuietGate): void {
  if (timer) return;
  const worker = new MusicBrainzMatchWorker(quietGate);
  timer = setInterval(() => { void worker.runOnce(); }, 5_000);
  timer.unref();
}
