'use client';

import { adminJson, type AdminFetch } from '@/lib/admin-query';
import type { PlaylistStore } from '@/lib/schemas.generated';
import { useAdminQuery } from '@/lib/admin-query';
import type { DraftTrack, PlaylistSummary, RawTrackRow, Seam, SeedChip, ShowRef, SyncRun } from './types';
import { rowToDraft } from './types';

export type PlaylistSearchPurpose = 'seed' | 'add' | 'artist';

export interface PlaylistSync {
  recipe: unknown;
  seeds: SeedChip[];
  perSyncCap: number;
  lastSyncedAt: string | null;
  history: SyncRun[];
}

export interface PlaylistDetail {
  name: string;
  comment: string;
  public: boolean;
  entries: RawTrackRow[];
  synced: boolean;
  // The stored recipe of a synced playlist. Absent from an older controller,
  // where opening one leaves the rail as it was.
  sync: PlaylistSync | null;
  usedBy: ShowRef[];
}

export interface DeckFlow {
  // Positions into the ids sent: the order asked for, or an arranged one.
  order: number[];
  // seams[i] is the pair at i and i + 1 of `order`; null where unmeasured.
  seams: Array<Seam | null>;
  facts: Array<{ bpm: number | null; key: string | null }>;
}

export interface SimilarTrack extends DraftTrack { seam: Seam | null }

export const playlistKeys = {
  all: ['playlists'] as const,
  index: () => ['playlists', 'index'] as const,
  stores: () => ['playlists', 'stores'] as const,
  detail: (id: string) => ['playlists', 'detail', id] as const,
  genres: () => ['playlists', 'genres'] as const,
  flow: (ids: readonly string[]) => ['playlists', 'flow', ids.join(',')] as const,
  similar: (trackId: string, afterId: string, exclude: readonly string[]) =>
    ['playlists', 'similar', trackId, afterId, exclude.join(',')] as const,
  match: (knobs: string) => ['playlists', 'match', knobs] as const,
  search: (purpose: PlaylistSearchPurpose, term: string) =>
    ['playlists', 'search', purpose, term] as const,
};

const SEARCH_LIMITS: Record<PlaylistSearchPurpose, number> = {
  seed: 8,
  add: 10,
  artist: 20,
};

export function usePlaylistSearchQuery(
  adminFetch: AdminFetch,
  purpose: PlaylistSearchPurpose,
  term: string,
) {
  return useAdminQuery<RawTrackRow[]>({
    key: playlistKeys.search(purpose, term),
    adminFetch,
    enabled: Boolean(term),
    request: async (fetcher, signal) => {
      const body = await adminJson<{
        results?: RawTrackRow[];
        songs?: RawTrackRow[];
        tracks?: RawTrackRow[];
      }>(
        fetcher,
        `/dj/search?q=${encodeURIComponent(term)}&limit=${SEARCH_LIMITS[purpose]}`,
        undefined,
        signal,
      );
      const rows = body.results ?? body.songs ?? body.tracks;
      return Array.isArray(rows) ? rows : [];
    },
    toastOnError: false,
  });
}

export function usePlaylistGenresQuery(adminFetch: AdminFetch, enabled: boolean) {
  return useAdminQuery<Array<{ value: string; songCount: number }>>({
    key: playlistKeys.genres(),
    adminFetch,
    enabled,
    request: async (fetcher, signal) => {
      const body = await adminJson<{
        genres?: Array<{ value: string; songCount: number }>;
      }>(fetcher, '/library/genres', undefined, signal);
      return Array.isArray(body.genres) ? body.genres : [];
    },
    toastOnError: false,
  });
}

export function usePlaylistIndexQuery(adminFetch: AdminFetch, enabled: boolean) {
  return useAdminQuery<PlaylistSummary[]>({
    key: playlistKeys.index(),
    adminFetch,
    enabled,
    request: async (fetcher, signal) => {
      const body = await adminJson<{ playlists?: PlaylistSummary[] }>(
        fetcher, '/playlists', undefined, signal,
      );
      return Array.isArray(body.playlists) ? body.playlists : [];
    },
    toastOnError: false,
  });
}

export interface PlaylistStores {
  /** The music source can hold playlists. */
  server: boolean;
  /** Where a new playlist goes when nobody chooses. */
  default: PlaylistStore;
}

/** Where a new playlist can be kept. No data from an older controller, which has the server alone. */
export function usePlaylistStoresQuery(adminFetch: AdminFetch, enabled: boolean) {
  return useAdminQuery<PlaylistStores>({
    key: playlistKeys.stores(),
    adminFetch,
    enabled,
    request: async (fetcher, signal) => {
      const body = await adminJson<Partial<PlaylistStores>>(fetcher, '/playlists/stores', undefined, signal);
      if (body.default !== 'station' && body.default !== 'server') throw new Error('/playlists/stores named no place');
      return { server: body.server !== false, default: body.default };
    },
    toastOnError: false,
  });
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const seamOf = (raw: unknown): Seam | null => {
  const s = raw as { fit?: unknown; why?: unknown } | null;
  return s && typeof s.fit === 'number' ? { fit: s.fit, why: typeof s.why === 'string' ? s.why : '' } : null;
};

export function fetchPlaylistDetail(
  adminFetch: AdminFetch,
  id: string,
  signal: AbortSignal,
): Promise<PlaylistDetail> {
  return adminJson<Partial<PlaylistDetail>>(
    adminFetch, `/playlists/${encodeURIComponent(id)}`, undefined, signal,
  ).then(body => ({
    name: typeof body.name === 'string' ? body.name : '',
    comment: typeof body.comment === 'string' ? body.comment : '',
    // An older controller says nothing: a playlist it made is public.
    public: typeof body.public === 'boolean' ? body.public : true,
    entries: Array.isArray(body.entries) ? body.entries : [],
    synced: !!body.synced,
    sync: body.sync && typeof body.sync === 'object'
      ? {
        recipe: body.sync.recipe,
        seeds: Array.isArray(body.sync.seeds) ? body.sync.seeds : [],
        perSyncCap: typeof body.sync.perSyncCap === 'number' ? body.sync.perSyncCap : 25,
        lastSyncedAt: body.sync.lastSyncedAt ?? null,
        history: Array.isArray(body.sync.history) ? body.sync.history : [],
      }
      : null,
    usedBy: Array.isArray(body.usedBy) ? body.usedBy : [],
  }));
}

/** One playlist's tracks, for a crate card: read only once the card is on screen. */
export function usePlaylistDetailQuery(adminFetch: AdminFetch, id: string, enabled: boolean) {
  return useAdminQuery<PlaylistDetail>({
    key: playlistKeys.detail(id),
    adminFetch,
    enabled,
    request: (fetcher, signal) => fetchPlaylistDetail(fetcher, id, signal),
    toastOnError: false,
  });
}

export async function fetchDeckFlow(
  adminFetch: AdminFetch,
  body: { songIds: string[]; arrange?: boolean; arc?: string },
  signal?: AbortSignal,
): Promise<DeckFlow> {
  const raw = await adminJson<Partial<DeckFlow>>(adminFetch, '/playlists/flow', post(body), signal);
  return {
    order: Array.isArray(raw.order) ? raw.order : [],
    seams: Array.isArray(raw.seams) ? raw.seams.map(seamOf) : [],
    facts: Array.isArray(raw.facts) ? raw.facts : [],
  };
}

/** The deck's seams in its current order. A stored read per track: no decode. */
export function useDeckFlowQuery(adminFetch: AdminFetch, ids: readonly string[], enabled: boolean) {
  return useAdminQuery<DeckFlow>({
    key: playlistKeys.flow(ids),
    adminFetch,
    enabled: enabled && ids.length > 0,
    // The analysis behind a seam moves only with a library pass.
    staleTime: 5 * 60_000,
    // The seams of the order before a move stay up while the new ones load.
    placeholderData: previous => previous,
    request: (fetcher, signal) => fetchDeckFlow(fetcher, { songIds: [...ids] }, signal),
    toastOnError: false,
  });
}

export function useSimilarTracksQuery(
  adminFetch: AdminFetch,
  target: { trackId: string; afterId: string; exclude: readonly string[] } | null,
) {
  return useAdminQuery<SimilarTrack[]>({
    key: playlistKeys.similar(target?.trackId ?? '', target?.afterId ?? '', target?.exclude ?? []),
    adminFetch,
    enabled: !!target,
    staleTime: 5 * 60_000,
    request: async (fetcher, signal) => {
      const raw = await adminJson<{ tracks?: Array<RawTrackRow & { seam?: unknown }> }>(
        fetcher,
        '/playlists/similar',
        post({ trackId: target?.trackId, afterId: target?.afterId || undefined, excludeTrackIds: target?.exclude ?? [] }),
        signal,
      );
      return (Array.isArray(raw.tracks) ? raw.tracks : []).map(t => ({ ...rowToDraft(t), seam: seamOf(t.seam) }));
    },
    toastOnError: false,
  });
}

/** How many library tracks the rail's countable filters leave. `knobs` is the JSON sent. */
export function usePlaylistMatchQuery(adminFetch: AdminFetch, knobs: string, enabled: boolean) {
  return useAdminQuery<{ total: number; library: number }>({
    key: playlistKeys.match(knobs),
    adminFetch,
    enabled,
    staleTime: 60_000,
    placeholderData: previous => previous,
    request: async (fetcher, signal) => {
      const raw = await adminJson<{ total?: unknown; library?: unknown }>(
        fetcher,
        '/playlists/match',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: `{"knobs":${knobs}}` },
        signal,
      );
      return {
        total: typeof raw.total === 'number' ? raw.total : 0,
        library: typeof raw.library === 'number' ? raw.library : 0,
      };
    },
    toastOnError: false,
  });
}
