'use client';

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { notify, errorMessage } from '../../../lib/notify';
import type { PlaylistSummary } from './types';
import type { Coverage, TaggerState } from '../LibraryTaggingPanel';
import {
  applyEraYearEvent, applyLikeChange, applyTagEvent, libraryKeys,
} from './queries';
import {
  adminJson,
  useQueryErrorToast,
  type AdminFetch,
} from '../../../lib/admin-query';
import type {
  BlockRef, BlockType, BrowseResponse, LikeIndex, QueueBlockKind, QueueBlockResult, Track,
} from './types';
import { refreshPlaylistCatalogues } from '../playlist-cache';
import { landedCount, leftOut, type PlaylistReceipt } from '../playlist-receipt';
import { blockSettle, coveragePollMs } from './coverage-poll';
import {
  deleteBlockEntry, liftedText, notifyBlockedWithUndo, postBlock, reconcileBlockCaches,
  restampCachedBlockMarks,
} from './block-actions';

// Stable fallbacks for the two queries whose absent data has a meaning. A fresh
// literal per render would change the context value's identity every time.
const EMPTY_LIKES: LikeIndex = {};
const EMPTY_PLAYLISTS: PlaylistSummary[] = [];

export interface LibraryShared {
  // Passed down from the page owner so every Library resource shares one
  // feature boundary.
  adminFetch: AdminFetch;
  ready: boolean;

  // The two page-wide polls live here, not in useTaggerControls: the coverage
  // cadence depends on the tagger snapshot and both are read outside the
  // Tagging panel, so one owner keeps them off two different intervals.
  coverage: Coverage | null;
  reloadCoverage: () => Promise<void>;
  tagger: TaggerState | null;

  // Re-stamp blockedBy across every cached list.
  restampBlockMarks: () => Promise<void>;

  likeIndex: LikeIndex;
  liking: string | null;
  // The track whose likes Clear all likes is dropping: its own state, so a heart
  // toggle (which sets `liking`) never reads as a clear.
  clearingLikes: string | null;
  toggleLike: (track: Track, isLiked: boolean) => Promise<void>;
  clearLikes: (track: Track) => Promise<void>;

  selected: Set<string>;
  toggleSelect: (id: string) => void;
  toggleAllRows: (rows: Track[]) => void;
  clearSelection: () => void;
  playlists: PlaylistSummary[] | null;
  plBusy: boolean;
  addSelectedToPlaylist: (t: { playlistId?: string; name?: string }) => Promise<void>;

  // Mood vocabulary for the inline editor. Only the browse response carries it.
  vocab: string[];
  seedVocab: (v: string[]) => void;
  ensureVocab: () => Promise<void>;

  queuing: string | null;
  retagging: string | null;
  flashId: string | null;
  editingId: string | null;
  manualBusy: string | null;
  languageBusy: string | null;
  eraBusy: string | null;
  blocking: string | null;
  queueTrack: (t: Track) => Promise<void>;
  queueBlock: (t: Track, kind: QueueBlockKind) => Promise<void>;
  retagTrack: (t: Track) => Promise<void>;
  onEditTrack: (t: Track) => void;
  cancelEdit: () => void;
  saveManualTag: (
    t: Track, moods: string[], energy: string | null, applyToAlbum: boolean,
  ) => Promise<void>;
  saveManualLanguage: (t: Track, language: string | null, applyToAlbum: boolean) => Promise<void>;
  saveEraYear: (t: Track, originalYear: number | null, applyToAlbum: boolean) => Promise<void>;
  blockTrack: (t: Track, type: BlockType) => Promise<void>;
  unblockRow: (t: Track, ref: BlockRef) => Promise<void>;
  removeBlockEntry: (
    e: { type: BlockType; id: string; name?: string | null },
    opts?: { quiet?: boolean },
  ) => Promise<void>;
}

const Ctx = createContext<LibraryShared | null>(null);

export function useLibrary(): LibraryShared {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLibrary must be used inside <LibraryProvider>');
  return v;
}

export function LibraryProvider({
  adminFetch, ready, children,
}: {
  adminFetch: AdminFetch;
  ready: boolean;
  children: ReactNode;
}) {
  const qc = useQueryClient();

  // Two queries, not one: the fast loop carries only the tagger snapshot so a 3s
  // poll doesn't drag the heavy /settings body across each time. Both stay
  // silent on failure -- a 3s poll that toasts on a blip would bury the console.
  const taggerQuery = useQuery({
    queryKey: libraryKeys.tagger(),
    queryFn: async ({ signal }) => {
      const j = await adminJson<{ tagger?: TaggerState }>(
        adminFetch, '/library/tagger', undefined, signal,
      );
      return j.tagger ?? null;
    },
    enabled: ready,
    staleTime: 0,
    refetchInterval: q => (q.state.data?.running ? 3_000 : 10_000),
  });
  const tagger = taggerQuery.data ?? null;

  // GET /library/coverage is a cheap read (DB counts plus the last-known
  // Navidrome total), so it runs on mount. It must NOT run on an idle timer:
  // the total behind it is a full album-by-album walk of Navidrome (#1570). The
  // count is now the operator's own press (useTaggerControls' countLibrary).
  // When it does poll is coverage-poll.ts (a run, a count, a cold controller).
  // No `staleTime` key on purpose: an explicit `staleTime: 0` made this refetch
  // on every remount, so the client's 30s default is left alone.
  const coverageQuery = useQuery({
    queryKey: libraryKeys.coverage(),
    queryFn: ({ signal }) => adminJson<Coverage>(
      adminFetch, '/library/coverage', undefined, signal,
    ),
    enabled: ready,
    refetchInterval: q => coveragePollMs({
      taggerRunning: !!tagger?.running,
      data: q.state.data,
      reads: q.state.dataUpdateCount,
      settle: blockSettle(q.state.dataUpdateCount),
    }),
  });
  const coverage = coverageQuery.data ?? null;
  const reloadCoverage = useCallback(
    () => qc.invalidateQueries({ queryKey: libraryKeys.coverage() }).then(() => undefined),
    [qc],
  );

  // A finished tagger run has just written its tags AND kicked a fresh count
  // server-side, but `running` going false is what stops the poll -- so refetch
  // once here or the final figures sit unread until the next mount.
  const wasRunning = useRef(false);
  useEffect(() => {
    const now = !!tagger?.running;
    if (wasRunning.current && !now) {
      void reloadCoverage();
      // A language-only run changes membership in both Needs-tags lists, while
      // a normal run can change mood membership too. Refresh every cached row
      // family once the child has committed its final DB writes.
      void qc.invalidateQueries({ queryKey: libraryKeys.rows });
    }
    wasRunning.current = now;
  }, [tagger?.running, reloadCoverage, qc]);

  // Re-marks the loaded rows after a block write; block-actions has why.
  const restampBlockMarks = useCallback(
    () => restampCachedBlockMarks(qc, adminFetch),
    [adminFetch, qc],
  );

  const [liking, setLiking] = useState<string | null>(null);
  const [clearingLikes, setClearingLikes] = useState<string | null>(null);
  // Declared here, ahead of clearLikes, which closes a cleared track's editor.
  const [editingId, setEditingId] = useState<string | null>(null);

  const likeIndexQuery = useQuery({
    queryKey: libraryKeys.likeIndex(),
    queryFn: async ({ signal }) => {
      const j = await adminJson<{ songs?: LikeIndex }>(
        adminFetch, '/likes/index', undefined, signal,
      );
      return j.songs || {};
    },
    enabled: ready,
  });
  // A missing index just means no hearts are lit -- never toast, and never let a
  // failed fetch read as "some hearts unknown". Memoised so the fallback doesn't
  // invalidate the context value every render.
  const likeIndex = useMemo(() => likeIndexQuery.data ?? EMPTY_LIKES, [likeIndexQuery.data]);

  // Patches the index without a refetch so the heart responds immediately.
  const patchLike = useCallback((
    id: string, next: { count: number; operator: boolean } | null,
  ) => {
    qc.setQueryData<LikeIndex>(libraryKeys.likeIndex(), prev => {
      const out = { ...(prev || {}) };
      if (next && next.count > 0) out[id] = next; else delete out[id];
      return out;
    });
    applyLikeChange(qc, id, next && next.count > 0 ? next : null);
  }, [qc]);

  const toggleLike = useCallback(async (track: Track, isLiked: boolean) => {
    const before = likeIndex[track.id]
      ?? { count: track.likeCount ?? 0, operator: !!track.likedByOperator };
    setLiking(track.id);
    // Optimistic: the operator's own heart is +1/-1 on the total.
    patchLike(track.id, {
      count: Math.max(0, before.count + (isLiked ? -1 : 1)),
      operator: !isLiked,
    });
    try {
      const j = isLiked
        ? await adminJson<{ count?: number }>(
          adminFetch,
          `/likes/song/${encodeURIComponent(track.id)}/operator`,
          { method: 'DELETE' },
        )
        : await adminJson<{ count?: number }>(
          adminFetch,
          `/likes/song/${encodeURIComponent(track.id)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title: track.title, artist: track.artist, album: track.album,
              genre: track.genre, year: track.year, duration: track.duration,
            }),
          },
        );
      // Settle on the server's count: it folds in listener likes that landed
      // between render and click.
      patchLike(track.id, { count: j.count ?? 0, operator: !isLiked });
    } catch (err) {
      patchLike(track.id, before);
      notify.err(errorMessage(err));
    } finally {
      setLiking(null);
    }
  }, [adminFetch, likeIndex, patchLike]);

  // Wraps DELETE /likes/song/:id -- drops LISTENER likes too, which the heart
  // deliberately never does.
  const clearLikes = useCallback(async (track: Track) => {
    setLiking(track.id);
    setClearingLikes(track.id);
    try {
      const j = await adminJson<{ removed?: number }>(
        adminFetch, `/likes/song/${encodeURIComponent(track.id)}`, { method: 'DELETE' },
      );
      patchLike(track.id, null);
      // The button lives in the track's editor, and on the Liked list the row
      // leaves with the clear: close the editor so it does not reopen, stale, on
      // the same track in another tab (editingId outlives the tab switch).
      setEditingId(curr => (curr === track.id ? null : curr));
      notify.ok(`Cleared ${j.removed ?? 0} like${j.removed === 1 ? '' : 's'} on “${track.title || track.id}”`);
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setLiking(null);
      setClearingLikes(null);
    }
  }, [adminFetch, patchLike]);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [plBusy, setPlBusy] = useState(false);

  // Fetched lazily, only once a row is selected: the Add-to-playlist bar is the
  // only consumer and does not exist before then.
  const playlistsQuery = useQuery({
    queryKey: libraryKeys.playlists(),
    queryFn: async ({ signal }) => {
      const j = await adminJson<{ playlists?: PlaylistSummary[] }>(
        adminFetch, '/playlists', undefined, signal,
      );
      return j.playlists || [];
    },
    enabled: ready && selected.size > 0,
  });
  useQueryErrorToast(playlistsQuery.error, true);
  // An errored fetch reads as "no playlists", not "still loading", so the bar
  // offers the create-new path rather than spinning forever.
  const playlists = useMemo(
    () => playlistsQuery.data ?? (playlistsQuery.error ? EMPTY_PLAYLISTS : null),
    [playlistsQuery.data, playlistsQuery.error],
  );
  // Selection is per-view: ids from another tab would be invisible. The panel
  // calls this on every tab change -- the provider cannot see `tab`.
  const clearSelection = useCallback(() => { setSelected(new Set()); }, []);

  const toggleSelect = useCallback((id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAllRows = useCallback((rows: Track[]) => {
    setSelected(prev => {
      const all = rows.length > 0 && rows.every(r => prev.has(r.id));
      const next = new Set(prev);
      if (all) rows.forEach(r => next.delete(r.id));
      else rows.forEach(r => next.add(r.id));
      return next;
    });
  }, []);

  const addSelectedToPlaylist = useCallback(async (target: { playlistId?: string; name?: string }) => {
    const songIds = Array.from(selected);
    if (songIds.length === 0) return;
    setPlBusy(true);
    try {
      let detailId: string | undefined;
      let receipt: PlaylistReceipt;
      if (target.playlistId) {
        receipt = await adminJson<PlaylistReceipt>(adminFetch, `/playlists/${encodeURIComponent(target.playlistId)}/tracks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ songIds }),
        });
        detailId = target.playlistId;
      } else {
        const result = await adminJson<PlaylistReceipt & { playlist?: { id?: string } }>(adminFetch, '/playlists', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: target.name, songIds }),
        });
        detailId = result.playlist?.id;
        receipt = result;
      }
      await refreshPlaylistCatalogues(qc, detailId ? [detailId] : []);
      const plName = target.name
        || playlists?.find(p => p.id === target.playlistId)?.name
        || 'playlist';
      const added = landedCount(receipt, songIds.length);
      const missed = leftOut(receipt);
      const text = `added ${added} track${added === 1 ? '' : 's'} to “${plName}”`;
      if (missed) notify.info(`${text}. ${missed}`);
      else notify.ok(text);
      setSelected(new Set());
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setPlBusy(false);
    }
  }, [adminFetch, selected, playlists, qc]);

  const vocabQuery = useQuery({
    queryKey: libraryKeys.moodVocab(),
    queryFn: async ({ signal }) => {
      const response = await adminJson<BrowseResponse>(
        adminFetch, '/library/browse?limit=1', undefined, signal,
      );
      return response.moodVocab ?? [];
    },
    enabled: false,
  });
  const vocab = useMemo(() => vocabQuery.data ?? [], [vocabQuery.data]);
  const seedVocab = useCallback((v: string[]) => {
    if (v.length) qc.setQueryData<string[]>(
      libraryKeys.moodVocab(),
      previous => previous?.length ? previous : v,
    );
  }, [qc]);
  const ensureVocab = useCallback(async () => {
    if (vocab.length) return;
    await vocabQuery.refetch();
  }, [vocab.length, vocabQuery]);

  const [queuing, setQueuing] = useState<string | null>(null);
  const [retagging, setRetagging] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [manualBusy, setManualBusy] = useState<string | null>(null);
  const [languageBusy, setLanguageBusy] = useState<string | null>(null);
  // Separate from manualBusy: one spinner covering both would grey out the tag
  // chips while a year is saving.
  const [eraBusy, setEraBusy] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<string | null>(null);

  const flash = useCallback((id: string) => {
    setFlashId(id);
    setTimeout(() => setFlashId(curr => (curr === id ? null : curr)), 1100);
  }, []);

  const queueTrack = useCallback(async (track: Track) => {
    setQueuing(track.id);
    try {
      const j = await adminJson<{ queuePosition?: number }>(adminFetch, '/dj/queue-track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(track),
      });
      notify.ok(`queued “${track.title}” · position ${j.queuePosition}`);
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setQueuing(null);
    }
  }, [adminFetch]);

  // Queue the whole record, or a set by the artist, in one press (#1622 FR 4).
  //
  // Only the track id goes over the wire: the server resolves the album/artist
  // off it, exactly as POST /library/blocklist does, because a row never sees
  // either id.
  //
  // The toast reports every caveat the response carries rather than just the
  // count. A block does NOT bypass the never-play list, so a skipped track is
  // the operator's own rule firing and must be visible; and
  // `runsPastShowChange` is a warning, not a refusal — the block was queued in
  // full and the operator decides what to do about the overrun.
  const queueBlock = useCallback(async (track: Track, kind: QueueBlockKind) => {
    setQueuing(track.id);
    try {
      const j = await adminJson<QueueBlockResult>(adminFetch, '/dj/queue-block', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, trackId: track.id }),
      });
      const notes = [
        j.skipped?.length ? `${j.skipped.length} skipped (never-play)` : null,
        j.truncated ? `${j.truncated} over the 30-track limit` : null,
        j.runsPastShowChange
          ? `runs ~${Math.round(j.runsPastShowChange.bySec / 60)}min past ${j.runsPastShowChange.show || 'the next show'}`
          : null,
      ].filter(Boolean);
      notify.ok(
        `queued ${j.queued} track${j.queued === 1 ? '' : 's'} · ${j.label}`
        + (notes.length ? ` · ${notes.join(' · ')}` : ''),
      );
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setQueuing(null);
    }
  }, [adminFetch]);

  const retagTrack = useCallback(async (track: Track) => {
    setRetagging(track.id);
    try {
      const j = await adminJson<{ moods?: string[]; energy?: string | null; untaggable?: boolean }>(
        adminFetch, '/library/retag', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(track),
        },
      );
      flash(track.id);
      if (j.untaggable) {
        // No usable mood (#2283): the server left the track untagged, so it stays
        // in Needs tags.
        notify.info(`the model couldn't tag “${track.title}” · left untagged`);
        applyTagEvent(qc, {
          track, moods: [], energy: null, cleared: true, applyToAlbum: false, source: 'llm',
        });
      } else {
        const tagStr = j.moods?.length ? j.moods.join(', ') : '—';
        notify.ok(`retagged · ${tagStr} [${j.energy || '?'}]`);
        // The server stamps retagged rows source='llm'.
        applyTagEvent(qc, {
          track, moods: j.moods || [], energy: j.energy ?? null,
          cleared: false, applyToAlbum: false, source: 'llm',
        });
      }
      reloadCoverage();
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setRetagging(null);
    }
  }, [adminFetch, qc, flash, reloadCoverage]);

  const saveManualLanguage = useCallback(async (
    track: Track, language: string | null, applyToAlbum: boolean,
  ) => {
    setLanguageBusy(track.id);
    try {
      const j = await adminJson<{ updated?: number; cleared?: boolean; language?: string | null }>(
        adminFetch,
        '/library/manual-language',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: track.id, language, applyToAlbum }),
        },
      );
      const n = j.updated ?? 1;
      const scope = applyToAlbum ? `${n} album track${n === 1 ? '' : 's'}` : 'track';
      notify.ok(j.cleared ? `cleared language override · ${scope}` : `language set to ${j.language || language} · ${scope}`);
      setEditingId(null);
      flash(track.id);
      // Language is shared by browse, search, recent, liked, and untagged
      // projections. Refresh the whole Track-row family after an override.
      void qc.invalidateQueries({ queryKey: libraryKeys.rows });
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setLanguageBusy(null);
    }
  }, [adminFetch, qc, flash]);

  const onEditTrack = useCallback((t: Track) => {
    setEditingId(curr => {
      if (curr === t.id) return null;
      ensureVocab();
      return t.id;
    });
  }, [ensureVocab]);

  const cancelEdit = useCallback(() => { setEditingId(null); }, []);

  const saveManualTag = useCallback(async (
    track: Track, moods: string[], energy: string | null, applyToAlbum: boolean,
  ) => {
    setManualBusy(track.id);
    try {
      const j = await adminJson<{ ok?: boolean; updated?: number; cleared?: boolean }>(
        adminFetch,
        '/library/manual-tag',
        {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: track.id, moods, energy, applyToAlbum }),
        },
      );
      const cleared = !!j.cleared;
      const n = j.updated ?? 1;
      const scope = applyToAlbum ? `${n} album track${n === 1 ? '' : 's'}` : 'track';
      notify.ok(cleared ? `cleared tags · ${scope}` : `tagged ${scope} · ${moods.join(', ') || '—'}`);
      setEditingId(null);
      flash(track.id);
      applyTagEvent(qc, { track, moods, energy, cleared, applyToAlbum, source: 'manual' });
      reloadCoverage();
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setManualBusy(null);
    }
  }, [adminFetch, qc, flash, reloadCoverage]);

  // The manual era override (#1418). Does NOT touch coverage or the untagged
  // list -- an original year is not a tag. The editor stays OPEN afterwards
  // because a year is often the first of several corrections on the same row.
  const saveEraYear = useCallback(async (
    track: Track, originalYear: number | null, applyToAlbum: boolean,
  ) => {
    setEraBusy(track.id);
    try {
      const j = await adminJson<{ ok?: boolean; updated?: number; cleared?: boolean; tracks?: Array<{ id: string }> }>(
        adminFetch,
        '/library/original-year',
        {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: track.id, originalYear, applyToAlbum }),
        },
      );
      const n = j.updated ?? 1;
      const scope = applyToAlbum ? `${n} album track${n === 1 ? '' : 's'}` : 'track';
      notify.ok(originalYear == null
        ? `cleared the year override · ${scope}`
        : `era year ${originalYear} · ${scope}`);
      flash(track.id);
      applyEraYearEvent(qc, {
        originalYear,
        // Current controllers return the authoritative target set; the fallback
        // keeps a newer web build safe against an older controller.
        trackIds: j.tracks?.map((t) => t.id) ?? [track.id],
      });
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setEraBusy(null);
    }
  }, [adminFetch, qc, flash]);

  // Shared by the Blocked tab's Unblock, the row-level unblock and the block
  // toast's Undo, so all three get the same list update and re-mark.
  const removeBlockEntry = useCallback(async (
    e: { type: BlockType; id: string; name?: string | null },
    { quiet = false }: { quiet?: boolean } = {},
  ) => {
    await deleteBlockEntry(adminFetch, e);
    if (!quiet) notify.ok(liftedText(e));
    await reconcileBlockCaches(qc, adminFetch);
  }, [adminFetch, qc]);

  const blockTrack = useCallback(async (track: Track, type: BlockType) => {
    setBlocking(track.id);
    try {
      const j = await postBlock(adminFetch, type, track.id);
      const what = type === 'track' ? `“${track.title}”` : type === 'album' ? `album “${track.album}”` : track.artist;
      const entry = j.entry;
      // Undo rather than a confirm dialog: the row badge keeps a wrong scope
      // visible even after the toast goes.
      const msg = `${what} will never air${j.purged ? ` · ${j.purged} dropped from queue` : ''}`;
      if (entry) {
        notifyBlockedWithUndo(msg, entry, e => removeBlockEntry(e, { quiet: true }));
      } else {
        notify.ok(`${msg} — manage in the Blocked tab`);
      }
      await reconcileBlockCaches(qc, adminFetch);
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setBlocking(null);
    }
  }, [adminFetch, qc, removeBlockEntry]);

  // Lifts whichever entry matched this row, possibly an album or artist block
  // made from a different row. Rule refs never reach here, so the guard is a
  // type-level formality.
  const unblockRow = useCallback(async (track: Track, ref: BlockRef) => {
    if (ref.kind === 'rule') return;
    setBlocking(track.id);
    try {
      await removeBlockEntry(ref);
    } catch (err) {
      notify.err(errorMessage(err));
    } finally {
      setBlocking(null);
    }
  }, [removeBlockEntry]);

  const value = useMemo<LibraryShared>(() => ({
    adminFetch, ready, coverage, reloadCoverage, tagger, restampBlockMarks,
    likeIndex, liking, clearingLikes, toggleLike, clearLikes,
    selected, toggleSelect, toggleAllRows, clearSelection,
    playlists, plBusy, addSelectedToPlaylist,
    vocab, seedVocab, ensureVocab,
    queuing, retagging, flashId, editingId, manualBusy, languageBusy, eraBusy, blocking,
    queueTrack, queueBlock, retagTrack, onEditTrack, cancelEdit, saveManualTag, saveManualLanguage, saveEraYear,
    blockTrack, unblockRow, removeBlockEntry,
  }), [
    adminFetch, ready, coverage, reloadCoverage, tagger, restampBlockMarks,
    likeIndex, liking, clearingLikes, toggleLike, clearLikes,
    selected, toggleSelect, toggleAllRows, clearSelection,
    playlists, plBusy, addSelectedToPlaylist,
    vocab, seedVocab, ensureVocab,
    queuing, retagging, flashId, editingId, manualBusy, languageBusy, eraBusy, blocking,
    queueTrack, queueBlock, retagTrack, onEditTrack, cancelEdit, saveManualTag, saveManualLanguage, saveEraYear,
    blockTrack, unblockRow, removeBlockEntry,
  ]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
