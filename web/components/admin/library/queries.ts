'use client';

import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { adminJson, type AdminFetch } from '../../../lib/admin-query';
import type { BlockRef, Energy, LikedSort, SearchMode, Sort, TagEvent, Track, Vocal } from './types';

// Query-key factory plus the cache-wide row operations. Imports nothing from
// LibraryContext: that would be a context → queries → context cycle.

export interface BrowseKeyFilters {
  moods: string[]; energy: Energy; vocal: Vocal; genre: string; language: string;
  yearFrom: string; yearTo: string; q: string; sort: Sort; page: number;
}

export type UntaggedScope = 'mood' | 'language' | 'needs';

// Keys nest so a filter matches a family. Every cached list of Tracks sits under
// ['library','rows'], so one setQueriesData reaches all of them. Never file a
// non-Track list there (history rows are PlayEntry, blocklist rows BlockEntry).
export const libraryKeys = {
  all: ['library'] as const,
  rows: ['library', 'rows'] as const,
  browse: (f: BrowseKeyFilters) => ['library', 'rows', 'browse', f] as const,
  browseAll: ['library', 'rows', 'browse'] as const,
  search: (q: string, mode: SearchMode) => ['library', 'rows', 'search', q, mode] as const,
  untagged: (scope: UntaggedScope = 'mood') => ['library', 'rows', 'untagged', scope] as const,
  recent: () => ['library', 'rows', 'recent'] as const,
  liked: (sort: LikedSort, page: number) => ['library', 'rows', 'liked', sort, page] as const,
  likedAll: ['library', 'rows', 'liked'] as const,
  history: (page: number) => ['library', 'history', page] as const,
  trackFile: (id: string) => ['library', 'track-file', id] as const,
  blocked: () => ['library', 'blocked'] as const,
  blockRules: () => ['library', 'block-rules'] as const,
  likeIndex: () => ['library', 'likeIndex'] as const,
  coverage: () => ['library', 'coverage'] as const,
  tagger: () => ['library', 'tagger'] as const,
  // The run log read by sequence number, and the kept run-log files. Outside
  // the `tagger` family so a snapshot refresh never refetches the log.
  taggerLog: () => ['library', 'tagger-log'] as const,
  taggerLogFiles: () => ['library', 'tagger-log-files'] as const,
  analysisFailures: () => ['library', 'analysis-failures'] as const,
  moodVocab: () => ['library', 'mood-vocab'] as const,
  genres: () => ['library', 'genres'] as const,
  // The curatable genre vocabulary with its consolidation rules (#1577). Unlike
  // `genres`, it excludes Navidrome's own index: only what the mirror holds.
  scenes: () => ['library', 'scenes'] as const,
  // Era review: the suspect-album listing + summary.
  era: () => ['library', 'era'] as const,
  // One album's tracks in the Era tab's year editor; under `era`, so a
  // decision's invalidation of the listing refreshes it too.
  eraAlbum: (albumKey: string) => ['library', 'era', 'album', albumKey] as const,
  // What a staged merge would orphan (#1593). Keyed on the merge itself.
  sceneReferences: (from: readonly string[], to: string) =>
    ['library', 'scene-references', [...from].sort().join('\u0000'), to] as const,
  playlists: () => ['library', 'playlists'] as const,
  // Albums and Artists listings: catalogue rows, not Tracks, so outside the
  // `rows` family patchAllRows walks.
  albums: (q: string, sort: string, page: number) => ['library', 'catalogue', 'albums', q, sort, page] as const,
  artists: (q: string, sort: string, page: number) => ['library', 'catalogue', 'artists', q, sort, page] as const,
  // An album's or artist's page and the Mixes list hold Tracks, normalised to
  // { rows, total, ... }, so a like or a block patches them with the rest.
  album: (id: string) => ['library', 'rows', 'album', id] as const,
  artist: (id: string, page: number) => ['library', 'rows', 'artist', id, page] as const,
  mixes: (after: string) => ['library', 'rows', 'mixes', after] as const,
  // The on-air order, for the Mixes tab's default target.
  mixTarget: () => ['library', 'mix-target'] as const,
  // A track's preview waveform: one stored curve, never re-read.
  peaks: (id: string) => ['library', 'peaks', id] as const,
  rulePlaylists: () => ['library', 'rule-playlists'] as const,
};

/** A track's preview waveform (GET /library/track/:id/peaks): bars 0–1, or
 *  null when the whole-file pass has not read it yet (the plain seek bar). */
export async function fetchTrackPeaks(fetcher: AdminFetch, id: string, signal: AbortSignal): Promise<number[] | null> {
  const body = await adminJson<{ peaks?: unknown }>(fetcher, `/library/track/${encodeURIComponent(id)}/peaks?n=${PEAK_BARS}`, undefined, signal);
  return normalisePeaks(body?.peaks);
}

/** How many bars the preview bar draws. */
const PEAK_BARS = 120;

/** Bars as the station sent them, each held to 0–1; null for none. */
function normalisePeaks(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  return raw.map(v => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0));
}

// Row lists cache in two shapes and both must be handled here: { rows, total }
// (browse, liked) and useInfiniteQuery's { pages } (search, untagged, recent).
// Miss one and a cross-list update silently no-ops. A bare Track[] is still
// read and patched, though no list has cached one since recent moved to pages.

type PagedRows = InfiniteData<{ rows: Track[] }>;

function hasKey(v: unknown, k: string): boolean {
  return typeof v === 'object' && v !== null && k in v;
}

/** Read every Track out of one cached list. The read-side twin of patchAllRows. */
export function rowsOf(data: unknown): Track[] {
  if (!data) return [];
  if (Array.isArray(data)) return data as Track[];
  if (hasKey(data, 'pages')) return (data as PagedRows).pages.flatMap(p => p.rows || []);
  if (hasKey(data, 'rows')) return (data as { rows: Track[] }).rows || [];
  return [];
}

/** Patches every cached list of Tracks, in all three shapes, in one call. */
function patchAllRows(qc: QueryClient, fn: (t: Track) => Track) {
  qc.setQueriesData<unknown>({ queryKey: libraryKeys.rows }, (prev: unknown) => {
    if (!prev) return prev;
    if (Array.isArray(prev)) return (prev as Track[]).map(fn);
    if (hasKey(prev, 'pages')) {
      const inf = prev as PagedRows;
      return { ...inf, pages: inf.pages.map(p => ({ ...p, rows: (p.rows || []).map(fn) })) };
    }
    if (hasKey(prev, 'rows')) {
      const o = prev as { rows: Track[] };
      return { ...o, rows: (o.rows || []).map(fn) };
    }
    return prev;
  });
}

/** Stamp blockedBy marks across every cached list; ids absent from the map are left alone. */
export function applyBlockMarks(qc: QueryClient, marks: Record<string, BlockRef | null>) {
  patchAllRows(qc, t => (t.id in marks ? { ...t, blockedBy: marks[t.id] } : t));
}

/**
 * A manual era-year override landed (#1418). Targets the ids the endpoint
 * updated, never album titles, which are not identities. `originalYear: null`
 * clears the override, so the source goes back to null too.
 */
export function applyEraYearEvent(qc: QueryClient, ev: {
  originalYear: number | null;
  trackIds: string[];
}) {
  const trackIds = new Set(ev.trackIds);

  patchAllRows(qc, r => (!trackIds.has(r.id) ? r : {
    ...r,
    originalYear: ev.originalYear,
    originalYearSource: ev.originalYear == null ? null : 'manual',
  }));

  // The Era tab's per-album track lists show the same year. Without this the
  // line read its OLD year between the save and the refetch: the typed draft
  // is cleared on success, so the field fell back to its placeholder (the
  // album's year) and looked as if that had been saved. A clear is left to the
  // refetch: the year the lookups give back is not known here.
  if (ev.originalYear == null) return;
  const year = ev.originalYear;
  qc.setQueriesData<{ tracks: EraAlbumTrack[] }>({ queryKey: [...libraryKeys.era(), 'album'] }, prev => (
    prev?.tracks
      ? { ...prev, tracks: prev.tracks.map(t => (!trackIds.has(t.id) ? t : {
          ...t, originalYear: year, originalYearSource: 'manual', yearState: 'resolved',
        })) }
      : prev
  ));
}

/** The fields of an Era album track line that a year save touches. */
interface EraAlbumTrack {
  id: string;
  originalYear: number | null;
  originalYearSource: string | null;
  yearState?: string;
}

/**
 * A manual tag save or single-track retag landed; two lists need more than the
 * plain patch. `source` mirrors the server stamp: 'manual' inline, 'llm' retag.
 */
export function applyTagEvent(qc: QueryClient, ev: TagEvent) {
  const hits = (r: Track) =>
    r.id === ev.track.id || (ev.applyToAlbum && !!ev.track.album && r.album === ev.track.album);

  patchAllRows(qc, r => (!hits(r) ? r
    : ev.cleared
      ? { ...r, moods: [], energy: null, source: null }
      : { ...r, moods: ev.moods, energy: ev.energy, source: ev.source }));

  // Needs-tags: a newly tagged track is no longer untagged; a cleared one stays.
  if (!ev.cleared) {
    qc.setQueriesData<InfiniteData<{ rows: Track[]; nextCursor: string | null }>>(
      { queryKey: libraryKeys.untagged() },
      prev => (prev
        ? { ...prev, pages: prev.pages.map(p => ({ ...p, rows: p.rows.filter(r => !hits(r)) })) }
        : prev),
    );
  }
  // Browse refetches rather than patches: a tag edit can change its membership.
  void qc.invalidateQueries({ queryKey: libraryKeys.browseAll });
}

/**
 * A song's like state settled server-side; `next` null means none remain.
 * Inline like fields outrank the shared index in likeStateFor, and every admin
 * listing stamps them in its route (Browse, search, an album or artist page,
 * Mixes, Liked), so each cached row that carries them takes the new state, or
 * its heart would hold the snapshot until a refetch. A row without them is left
 * alone: it reads the index, and stamping it would pin it to this answer.
 * Liked then drops a track nobody likes any more.
 */
export function applyLikeChange(
  qc: QueryClient, songId: string, next: { count: number; operator: boolean } | null,
) {
  patchAllRows(qc, t => (t.id === songId && (t.likeCount != null || t.likedByOperator != null)
    ? { ...t, likeCount: next?.count ?? 0, likedByOperator: next?.operator ?? false }
    : t));
  qc.setQueriesData<{ rows: Track[]; total: number }>({ queryKey: libraryKeys.likedAll }, prev => {
    if (!prev) return prev;
    if (next) {
      return {
        ...prev,
        rows: prev.rows.map(t => (t.id === songId
          ? { ...t, likeCount: next.count, likedByOperator: next.operator } : t)),
      };
    }
    // A track nobody likes any more is no longer in this list.
    if (!prev.rows.some(t => t.id === songId)) return prev;
    return { rows: prev.rows.filter(t => t.id !== songId), total: Math.max(0, prev.total - 1) };
  });
}
