'use client';

// The Library Observatory's server state, on the admin query bridge
// (lib/admin-query.ts). The page mounts its own AdminQueryProvider, keyed by
// the credential, because it lives outside AdminShell (app/observatory/page.tsx).
//
// Four reads:
// - the map, in two halves read together: the rows (GET /library/observatory
//   ?shape=map) and the station's history of them (GET /library/observatory/
//   history). The rows are laid out in the queryFn, so the cache holds what the
//   map draws. It revalidates every few minutes: rows that have not changed are
//   a 304 and keep the sky already laid out, so an airing costs the small half;
// - one track's dossier;
// - the live layer (GET /library/observatory/live): on air, queue, recent
//   airings, polled like the dashboard;
// - the sound-map job's status, polled only while a run is live.

import {
  layoutTracks,
  buildMockLibrary,
  toneScaleOf,
  unpackObservatory,
  withHistory,
  type LibraryData,
  type MapProjectionStatus,
  type PackedHistory,
  type PackedNodes,
  type RawTrack,
  type ObservatoryStats,
  type TrackDetail,
} from '../components/observatory/data';
import { AdminResponseError, adminJson, type AdminFetch } from './admin-query';
import { errorMessage } from './notify';

// What a failed read or write says to the operator: the controller's own
// sentence when it gave one, without the request path the bridge prefixes.
export function actionError(e: unknown): string {
  if (e instanceof AdminResponseError) {
    const said = (e.body as { error?: unknown } | null)?.error;
    if (typeof said === 'string' && said.trim()) return said;
  }
  return errorMessage(e);
}

export const observatoryKeys = {
  all: ['observatory'] as const,
  library: (max: number | null) => ['observatory', 'library', max ?? 'default'] as const,
  track: (id: string) => ['observatory', 'track', id] as const,
  live: () => ['observatory', 'live'] as const,
  projection: () => ['observatory', 'projection'] as const,
  soundSearch: (q: string) => ['observatory', 'sound-search', q] as const,
  playlists: () => ['observatory', 'playlists'] as const,
};

export interface BulkResponse {
  // The rows this map holds, which the history half names. Absent from a
  // controller before the split, which answers with `tracks` and the history,
  // job status and moods in the one body.
  rev?: string;
  packed?: PackedNodes;
  tracks?: RawTrack[];
  truncated: boolean;
  sampled?: boolean;
  max: number;
  hardMax?: number;
  mapProjection?: MapProjectionStatus;
  moodVocab?: string[];
  stats: ObservatoryStats;
}

export interface HistoryResponse extends PackedHistory {
  mapProjection: MapProjectionStatus;
  moodVocab: string[];
}

// The bulk answer as the map draws it. An empty library shows the sample sky.
export function libraryFromBulk(body: BulkResponse, now = Date.now()): LibraryData {
  const raw = body.packed ? unpackObservatory(body.packed) : (body.tracks ?? []);
  if (!raw.length) return buildMockLibrary();
  const { tracks, genres, centers, soundMap } = layoutTracks(raw);
  return {
    tracks,
    genres,
    centers,
    soundMap,
    stats: body.stats,
    moodVocab: body.moodVocab || [],
    truncated: !!body.truncated,
    sampled: !!body.sampled,
    max: body.max ?? null,
    hardMax: body.hardMax ?? 50000,
    mapProjection: body.mapProjection ?? null,
    toneScale: toneScaleOf(raw, now),
    hasHistory: raw.some((t) => typeof t.plays === 'number'),
    rev: body.rev ?? null,
    mock: false,
  };
}

// A large map is a long read on a NAS-class box; the bridge's 15 s default
// would fail it before the controller answers.
export const BULK_READ_TIMEOUT_MS = 120_000;
// How often an open map revalidates: the cadence its play counts catch up at.
export const BULK_REFRESH_MS = 5 * 60_000;

// The history answers for the map the controller built last, so a library that
// changes between the two reads can leave them naming different rows. By then
// the new map is the last one built, and asking again settles it.
const HISTORY_ASKS = 3;

/** `have` is the map on screen: rows it already holds are not laid out again. */
export async function fetchObservatory(
  fetcher: AdminFetch,
  max: number | null,
  signal: AbortSignal,
  have?: LibraryData,
): Promise<LibraryData> {
  const size = max != null ? `max=${max}` : '';
  const readHistory = () =>
    adminJson<HistoryResponse>(fetcher, `/library/observatory/history${size && `?${size}`}`, undefined, signal);
  // Both at once, so the first sky waits for one round trip, and the map first,
  // so the history answers for it. A failed history is only this read's failure
  // if the map needs one.
  const rows = adminJson<BulkResponse>(fetcher, `/library/observatory?shape=map${size && `&${size}`}`, undefined, signal);
  const first = readHistory().then((value) => ({ value }), (error: unknown) => ({ error }));
  const body = await rows;
  if (!body.rev) return libraryFromBulk(body);

  const map = have?.rev === body.rev ? have : libraryFromBulk(body);
  if (map.mock) return map;
  const asked = await first;
  if ('error' in asked) throw asked.error;
  let history = asked.value;
  for (let ask = 1; history.rev !== body.rev && ask < HISTORY_ASKS; ask++) history = await readHistory();
  if (history.rev !== body.rev) throw new Error('The library kept changing while the map was being read. Reload it in a moment.');
  return {
    ...withHistory(map, history, Date.now()),
    mapProjection: history.mapProjection,
    moodVocab: history.moodVocab,
  };
}

export async function fetchTrackDetail(fetcher: AdminFetch, id: string, signal: AbortSignal): Promise<TrackDetail> {
  return adminJson<TrackDetail>(fetcher, `/library/observatory/track/${encodeURIComponent(id)}`, undefined, signal);
}

export interface LiveState {
  onAir: { id: string; title: string | null; artist: string | null; startedAt: string | null } | null;
  upcoming: Array<{ id: string; title: string | null; artist: string | null; requestedBy: string | null }>;
  recent: Array<{ id: string; playedAt: string; requestedBy: string | null }>;
}

export const LIVE_POLL_MS = 5_000;

export async function fetchLive(fetcher: AdminFetch, signal: AbortSignal): Promise<LiveState> {
  const body = await adminJson<Partial<LiveState>>(fetcher, '/library/observatory/live', undefined, signal);
  return {
    onAir: body.onAir ?? null,
    upcoming: Array.isArray(body.upcoming) ? body.upcoming : [],
    recent: Array.isArray(body.recent) ? body.recent : [],
  };
}

export async function fetchProjection(fetcher: AdminFetch, signal: AbortSignal): Promise<MapProjectionStatus> {
  return adminJson<MapProjectionStatus>(fetcher, '/library/observatory/projection', undefined, signal);
}

export interface SoundHit {
  id: string;
  similarity: number | null;
}
// The controller's own deadline for the CLAP text embed is 20 s.
export const SOUND_SEARCH_TIMEOUT_MS = 30_000;
const SOUND_SEARCH_LIMIT = 60;

export async function fetchSoundSearch(fetcher: AdminFetch, q: string, signal: AbortSignal): Promise<SoundHit[]> {
  const qs = new URLSearchParams({ q, limit: String(SOUND_SEARCH_LIMIT) });
  const body = await adminJson<{ results?: Array<{ id: string; similarity?: number | null }> }>(
    fetcher,
    `/library/search-sound?${qs}`,
    undefined,
    signal,
  );
  return (body.results ?? []).map((r) => ({ id: r.id, similarity: r.similarity ?? null }));
}

export interface PlaylistSummary {
  id: string;
  name: string;
  source?: string;
  songCount: number;
}

export async function fetchPlaylists(fetcher: AdminFetch, signal: AbortSignal): Promise<PlaylistSummary[]> {
  const body = await adminJson<{ playlists?: PlaylistSummary[] }>(fetcher, '/playlists', undefined, signal);
  return body.playlists ?? [];
}
