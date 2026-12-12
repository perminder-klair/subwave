import { fork, type ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { open, type ResearchWriterContext } from './db.js';
import { librarySourceKey } from './local-identity.js';
import { geniusProviderConfigured, geniusProviderEnabled } from './genius-token.js';
import type { GeniusAlbumPilotSource, LocalAttachmentForMatch, PendingResearchJob, ProviderRequestOutcome, RecordingForGenius } from './research-repository.js';
import type { PreparedGeniusJob } from './genius-jobs.js';
import type { SleeveProviderResult } from './provider.js';
import type { ConnectionLibraryTrack } from './library-connections.js';
import type { DefaultMusicBrainzSeries } from './musicbrainz-series-catalog.js';
import type { CanonicalMusicBrainzRecording, MusicBrainzSeriesSnapshot } from '../music/musicbrainz.js';

export type ResearchWriteRequest =
  | { kind: 'persist'; recording: RecordingForGenius; result: SleeveProviderResult }
  | { kind: 'expand'; recordingId: string }
  | { kind: 'connection-index' }
  | { kind: 'genius-prepare'; pilot: boolean }
  | { kind: 'genius-save'; work: Pick<PreparedGeniusJob, 'job' | 'recording' | 'local'>; result: SleeveProviderResult | null; cached: boolean }
  | { kind: 'genius-biography'; job: PendingResearchJob; album: GeniusAlbumPilotSource; biography: { url: string; text: string } | null }
  | { kind: 'genius-reserve'; capability: string }
  | { kind: 'genius-ledger'; idToFinish: string; outcome: ProviderRequestOutcome; status: number | null }
  | { kind: 'genius-job'; jobId: string; state: 'complete' | 'failed' | 'queued' | 'retry-at'; delay?: number }
  | { kind: 'musicbrainz-prepare' }
  | { kind: 'musicbrainz-failure'; job: PendingResearchJob; requestId: string; status: number | null }
  | { kind: 'musicbrainz-match'; job: PendingResearchJob; requestId: string; attachment: LocalAttachmentForMatch; result: CanonicalMusicBrainzRecording | null; listenerPresent: boolean }
  | { kind: 'connection-album'; album: { id: string; name?: string; musicBrainzId?: string }; songs: Array<{ id: string; musicBrainzId?: string }>; tracks: ConnectionLibraryTrack[]; generation: string; nextOffset: number }
  | { kind: 'finish-connection-scan'; generation: string; completedAt: string; runAfter: string }
  | { kind: 'series-album'; localAlbumId: string; releaseGroupMbid: string | null; songs: Array<{ id: string; musicBrainzId: string | null }>; album: { id: string; name?: string; musicBrainzId?: string }; albumSongs: Array<{ id: string; musicBrainzId?: string }>; scanOffset: number | null }
  | { kind: 'series-snapshot'; series: DefaultMusicBrainzSeries; snapshot: MusicBrainzSeriesSnapshot }
  | { kind: 'artist-repair'; cursor: string }
  | { kind: 'brain-artists'; artists: Array<{ id: string; name: string }>; completedAt: string };
type Reply = { id: number; result?: unknown; error?: string };
type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };

let worker: ChildProcess | null = null;
let sequence = 0;
const pending = new Map<number, Pending>();

function fail(proc: ChildProcess, error: Error): void {
  if (worker !== proc) return;
  worker = null;
  for (const call of pending.values()) {
    clearTimeout(call.timer);
    call.reject(error);
  }
  pending.clear();
}

function getWorker(): ChildProcess {
  if (worker) return worker;
  const proc = fork(fileURLToPath(new URL('./database-writer-worker.ts', import.meta.url)), [], {
    execArgv: ['--import', import.meta.resolve('tsx')],
    serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  worker = proc;
  proc.stderr?.on('data', (chunk: Buffer) => console.warn('[sleeve-notes] Database writer:', chunk.toString().trim()));
  (proc.stderr as Socket | null)?.unref();
  const failed = (error: Error) => fail(proc, error);
  proc.on('error', failed);
  proc.on('exit', code => failed(new Error(`Sleeve Notes database writer exited (${code})`)));
  proc.on('message', (reply: Reply) => {
    const call = pending.get(reply.id);
    if (!call) return;
    clearTimeout(call.timer);
    pending.delete(reply.id);
    if (reply.error) call.reject(new Error(reply.error)); else call.resolve(reply.result);
    if (!pending.size) proc.channel?.unref();
  });
  proc.unref();
  proc.channel?.unref();
  return proc;
}

export function researchWriteContext(fingerprint = librarySourceKey()): ResearchWriterContext {
  if (fingerprint !== librarySourceKey()) throw new Error('Music library changed before Sleeve Notes database work');
  open();
  return { fingerprint, geniusEnabled: geniusProviderEnabled(), geniusConfigured: geniusProviderConfigured() };
}

export async function sendResearchWrite<T>(request: ResearchWriteRequest, fingerprint?: string): Promise<T> {
  const context = researchWriteContext(fingerprint);
  const proc = getWorker();
  proc.channel?.ref();
  return new Promise<T>((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      const error = new Error('Sleeve Notes database writer timed out');
      fail(proc, error);
      proc.kill();
    }, 60_000).unref();
    pending.set(id, { resolve: value => resolve(value as T), reject, timer });
    proc.send({ ...request, id, context }, error => {
      if (!error) return;
      const call = pending.get(id);
      if (!call) return;
      clearTimeout(call.timer);
      pending.delete(id);
      call.reject(error);
      if (!pending.size) proc.channel?.unref();
    });
  });
}

const send = sendResearchWrite;

export function persistGeniusResultInBackground(recording: RecordingForGenius, result: SleeveProviderResult): Promise<void> {
  return send<void>({ kind: 'persist', recording, result });
}

export function expandGeniusSamplesInBackground(recordingId: string, fingerprint?: string): Promise<boolean> {
  return send<boolean>({ kind: 'expand', recordingId }, fingerprint);
}

export function persistConnectionLibraryAlbumInBackground(input: Omit<Extract<ResearchWriteRequest, { kind: 'connection-album' }>, 'kind'>): Promise<void> {
  return send<void>({ kind: 'connection-album', ...input });
}

export function finishConnectionLibraryScanInBackground(generation: string, completedAt: string, runAfter: string): Promise<void> {
  return send<void>({ kind: 'finish-connection-scan', generation, completedAt, runAfter });
}

export function persistSeriesLibraryAlbumInBackground(input: Omit<Extract<ResearchWriteRequest, { kind: 'series-album' }>, 'kind'>): Promise<number> {
  return send<number>({ kind: 'series-album', ...input });
}

export function persistMusicBrainzSeriesSnapshotInBackground(series: DefaultMusicBrainzSeries, snapshot: MusicBrainzSeriesSnapshot): Promise<{ members: number; claimsEnabled: number }> {
  return send<{ members: number; claimsEnabled: number }>({ kind: 'series-snapshot', series, snapshot });
}

export function reconcileProvisionalArtistsInBackground(cursor: string): Promise<string> {
  return send<string>({ kind: 'artist-repair', cursor });
}

export function persistBrainArtistsInBackground(artists: Array<{ id: string; name: string }>, completedAt: string): Promise<number> {
  return send<number>({ kind: 'brain-artists', artists, completedAt });
}

export function stopSleeveNotesDatabaseWriter(): void {
  const proc = worker;
  if (!proc) return;
  fail(proc, new Error('Sleeve Notes database writer stopped'));
  proc.kill();
}
