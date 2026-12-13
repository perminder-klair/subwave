import { librarySourceKey } from './local-identity.js';
import { runResearchDatabaseWork } from './db.js';
import { expandGeniusSamplesInBackground, sendResearchWrite } from './database-writer.js';
import type { prepareGeniusJob } from './genius-jobs.js';
import * as settings from '../settings.js';
import { GeniusProvider, GeniusRequestError } from './genius.js';
import { geniusAccessToken } from './genius-token.js';
import type { FetchLike } from './genius.js';
import type { QuietGate } from './musicbrainz-worker.js';
import type { ProviderRequestReservation } from './research-repository.js';

// A search followed by song detail must survive the shared ten-second spacing.
const REQUEST_WAIT_LIMIT_MS = 12_000;
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 60 * 60 * 1000;

class GeniusWorkPaused extends Error {}
class GeniusBudgetWait extends Error {
  constructor(readonly waitMs: number) { super('Genius request budget is currently full'); }
}

function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

export class GeniusResearchWorker {
  private running = false;
  private notBefore = 0;
  private pilotQueued = false;

  constructor(private readonly quietGate: QuietGate) {}

  async runOnce(): Promise<boolean> {
    return runResearchDatabaseWork(()=>this.runOnceInner());
  }
  status() { return { running: this.running, quiet: this.quietGate.isQuiet() }; }

  private async runOnceInner(): Promise<boolean> {
    const token = geniusAccessToken();
    if (this.running || Date.now() < this.notBefore || !this.isEnabled() || !token || !this.quietGate.isQuiet()) return false;
    this.running = true;
    const sourceKey = librarySourceKey();
    const abort = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let work: ReturnType<typeof prepareGeniusJob>['work'] = null;
    try {
      const prepared = await sendResearchWrite<ReturnType<typeof prepareGeniusJob>>({
        kind: 'genius-prepare', pilot: !this.pilotQueued,
      }, sourceKey);
      this.pilotQueued = true;
      if (prepared.pilotQueued) console.log(`[sleeve-notes] Queued ${prepared.pilotQueued} encountered albums for the Genius biography pilot`);
      work = prepared.work;
      if (!work) {
        if (!prepared.progressed) this.notBefore = Date.now() + 10_000;
        return prepared.progressed;
      }
      if (!this.isEnabled() || !this.quietGate.isQuiet()) throw new GeniusWorkPaused();

      const { job, album, recording, local, cached, songId } = work;
      timeout = setTimeout(() => abort.abort(), album ? 180_000 : 45_000);
      if (job.capability === 'expand-samples') {
        const done = await expandGeniusSamplesInBackground(job.subjectId, sourceKey);
        await sendResearchWrite({ kind: 'genius-job', jobId: job.id, state: done ? 'complete' : 'retry-at', delay: 60_000 }, sourceKey);
        return true;
      }
      const provider = new GeniusProvider(token, this.budgetedFetch(abort.signal, album ? 'album-biography' : 'connections', sourceKey));
      if (album) {
        const lookup = await provider.fetchAlbumBiography(album.songIds ?? [album.songId],
          { title: album.title, artist: album.artist }, abort.signal);
        if (!this.isEnabled() || !this.quietGate.isQuiet()) throw new GeniusWorkPaused();
        await sendResearchWrite({ kind: 'genius-biography', job, album, biography: lookup.biography }, sourceKey);
        if (lookup.biography) console.log(`[sleeve-notes] Genius album biography retained: ${lookup.biography.artist} — ${lookup.biography.title}`);
        else console.log(`[sleeve-notes] Genius album biography skipped: ${album.artist} — ${album.title} (${lookup.reason})`);
      } else if (recording) {
        const entity = { kind: 'track' as const, title: recording.title, artist: recording.artist ?? undefined };
        const result = cached ?? (songId ? await provider.fetchSong(songId, entity, abort.signal) : await provider.fetch(entity, abort.signal));
        if (!this.isEnabled() || !this.quietGate.isQuiet()) throw new GeniusWorkPaused();
        await sendResearchWrite({ kind: 'genius-save', work: { job, recording, local }, result, cached: !!cached }, sourceKey);
      }
      return true;
    } catch (error) {
      const job = work?.job;
      if (!job || sourceKey !== librarySourceKey()) {
        if (!job) console.warn('[sleeve-notes] Genius preparation deferred:', error instanceof Error ? error.message : String(error));
        return false;
      }
      let state: 'complete' | 'failed' | 'queued' | 'retry-at' = 'retry-at';
      let delay = retryDelayMs(job.attempts + 1);
      if (error instanceof GeniusBudgetWait) {
        delay = error.waitMs;
        this.notBefore = Date.now() + delay;
      } else if (error instanceof GeniusWorkPaused) {
        state = 'queued';
      } else if (error instanceof GeniusRequestError && (error.status === 401 || error.status === 403)) {
        state = 'failed';
        console.warn(`[sleeve-notes] Genius ${job.capability} request was denied (HTTP ${error.status})`);
      } else if (error instanceof GeniusRequestError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        state = 'complete';
        console.log(`[sleeve-notes] Genius ${job.capability} returned HTTP ${error.status}; no source retained`);
      } else if (!(error instanceof GeniusRequestError)) {
        console.warn('[sleeve-notes] Genius work deferred:', error instanceof Error ? error.message : String(error));
      }
      await sendResearchWrite({ kind: 'genius-job', jobId: job.id, state, delay }, sourceKey).catch(cause => {
        console.warn('[sleeve-notes] Could not update Genius job:', cause instanceof Error ? cause.message : String(cause));
      });
      return true;
    } finally {
      clearTimeout(timeout);
      this.running = false;
    }
  }

  private isEnabled(): boolean {
    return settings.get().djBehaviour.extendedSleeveNotes === true && settings.get().djBehaviour.sleeveNotesCollectionPaused !== true
      && settings.get().sleeveNotes.providers.genius.enabled === true;
  }

  private budgetedFetch(signal: AbortSignal, capability: string, sourceKey: string): FetchLike {
    return async (input, init) => {
      const requestSignal = init?.signal ?? signal;
      let requestId: string | null = null;
      while (!requestId) {
        if (!this.isEnabled() || !this.quietGate.isQuiet()) throw new GeniusWorkPaused();
        if (requestSignal.aborted) throw requestSignal.reason ?? new Error('Genius request aborted');
        const reservation = await sendResearchWrite<ProviderRequestReservation>({ kind: 'genius-reserve', capability }, sourceKey);
        if ('requestId' in reservation) requestId = reservation.requestId;
        else if (reservation.waitMs > (capability === 'album-biography' ? 65_000 : REQUEST_WAIT_LIMIT_MS)) {
          throw new GeniusBudgetWait(reservation.waitMs);
        }
        else await abortableDelay(reservation.waitMs, requestSignal);
      }
      let response: Response;
      try {
        response = await fetch(input, init);
      } catch (error) {
        await sendResearchWrite({ kind: 'genius-ledger', idToFinish: requestId, outcome: 'failed', status: null }, sourceKey);
        throw error;
      }
      const outcome = response.status === 429 ? 'rate-limited' : response.ok ? 'ready' : 'failed';
      await sendResearchWrite({ kind: 'genius-ledger', idToFinish: requestId, outcome, status: response.status }, sourceKey);
      return response;
    };
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let activeWorker: GeniusResearchWorker | null = null;
export function geniusWorkerStatus() { return activeWorker?.status() ?? null; }

/** Start the explicitly enabled, lyrics-free Genius metadata worker. */
export function startGeniusResearchWorker(quietGate: QuietGate): void {
  if (timer) return;
  const worker = new GeniusResearchWorker(quietGate);
  activeWorker = worker;
  timer = setInterval(() => { void worker.runOnce(); }, 2_000);
  timer.unref();
}
