'use client';

// The Library Observatory's server state, on the admin query bridge
// (lib/admin-query.ts). The page mounts its own AdminQueryProvider, keyed by
// the credential, because it lives outside AdminShell (app/observatory/page.tsx).
//
// Four reads:
// - the bulk map (GET /library/observatory?shape=columns), laid out in the
//   queryFn so the cache holds what the map draws. It revalidates every few
//   minutes behind an ETag, so the play counts and likes catch up without a
//   reload, and a changed map keeps the view, selection and filters;
// - one track's dossier;
// - the live layer (GET /library/observatory/live): on air, queue, recent
//   airings, polled like the dashboard;
// - the sound-map job's status, polled only while a run is live.

import {
  layoutTracks,
  buildMockLibrary,
  toneScaleOf,
  unpackObservatory,
  type LibraryData,
  type MapProjectionStatus,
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
  // One of the two: the packed columns this client asks for, or rows from a
  // controller that predates them.
  packed?: PackedNodes;
  tracks?: RawTrack[];
  truncated: boolean;
  sampled?: boolean;
  max: number;
  hardMax?: number;
  mapProjection?: MapProjectionStatus;
  moodVocab: string[];
  stats: ObservatoryStats;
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
    mock: false,
  };
}

// A large map is a long read on a NAS-class box; the bridge's 15 s default
// would fail it before the controller answers.
export const BULK_READ_TIMEOUT_MS = 120_000;
// How often an open map revalidates. Behind the ETag an unchanged library is a
// 304, and a playing station moves the token every track, so this is the
// cadence a map catches up at, not one per airing.
export const BULK_REFRESH_MS = 5 * 60_000;

export async function fetchObservatory(fetcher: AdminFetch, max: number | null, signal: AbortSignal): Promise<LibraryData> {
  const qs = new URLSearchParams({ shape: 'columns' });
  if (max != null) qs.set('max', String(max));
  const body = await adminJson<BulkResponse>(fetcher, `/library/observatory?${qs}`, undefined, signal);
  return libraryFromBulk(body);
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
