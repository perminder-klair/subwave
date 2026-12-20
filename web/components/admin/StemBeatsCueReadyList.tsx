'use client';

import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeftToLine, ArrowRightToLine, ListPlus, RefreshCw } from 'lucide-react';
import { adminJson, useAdminQuery, type AdminFetch } from '../../lib/admin-query';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Card, Btn } from './ui';
import { fetchPlaylistDetail, playlistKeys, usePlaylistIndexQuery } from './playlist-builder/queries';
import { PreviewBar, PreviewButton, usePreviewControls } from './library/PreviewControls';
import { cueStatusLabel, MixingDeskStatusIcon } from './stems/MixingDeskStatusIcon';
import { refreshPlaylistCatalogues } from './playlist-cache';

const PAGE_SIZE = 25;
// Matches the backfill endpoint's explicit trackIds limit.
const MAX_PREP_TRACKS = 5000;
const NEW_PLAYLIST_TARGET = '__new__';
const selectClassName = 'h-10 w-full min-w-0 border border-input bg-field px-3 text-[13px] text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none';
type CueFilter = 'all' | 'incoming' | 'outgoing' | 'both' | 'missing-one-side' | 'none' | 'unscanned';

export type StemBeatsCandidate = {
  id: string;
  title: string;
  artist: string;
  album: string;
  scanned: boolean;
  incomingReady: boolean;
  outgoingReady: boolean;
};

export default function StemBeatsCueReadyList({ tracks, loading, error, scanDisabled, saveDisabled = false, adminFetch, onScanned, summary }: {
  tracks: StemBeatsCandidate[];
  loading: boolean;
  error: boolean;
  scanDisabled: boolean;
  saveDisabled?: boolean;
  adminFetch: AdminFetch;
  onScanned: () => Promise<unknown>;
  summary?: string;
}) {
  const [album, setAlbum] = useState('');
  const [artist, setArtist] = useState('');
  const [track, setTrack] = useState('');
  const [playlistId, setPlaylistId] = useState('');
  const [saveTarget, setSaveTarget] = useState(NEW_PLAYLIST_TARGET);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [cueFilter, setCueFilter] = useState<CueFilter>('all');
  const [showUnscanned, setShowUnscanned] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [scanBusy, setScanBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [queuing, setQueuing] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [requestedPage, setPage] = useState(0);
  const queryClient = useQueryClient();
  const { snap, player, linkFor } = usePreviewControls();
  const playlists = usePlaylistIndexQuery(adminFetch, true);
  const playlist = useAdminQuery({
    key: playlistKeys.detail(playlistId),
    adminFetch,
    enabled: Boolean(playlistId),
    request: (fetcher, signal) => fetchPlaylistDetail(fetcher, playlistId, signal),
    toastOnError: false,
  });
  const playlistLoading = Boolean(playlistId) && playlist.isPending;
  const playlistError = Boolean(playlistId) && playlist.isError;
  const available = useMemo(() => {
    if (playlistId) {
      if (!playlist.data || playlistError) return [];
      const playlistTracks = new Set(playlist.data.entries.map(item => item.id));
      return tracks.filter(item => playlistTracks.has(item.id));
    }
    return tracks.filter(item => item.incomingReady || item.outgoingReady
      || (cueFilter === 'none' && item.scanned) || ((showUnscanned || cueFilter === 'unscanned') && !item.scanned));
  }, [cueFilter, playlist.data, playlistError, playlistId, showUnscanned, tracks]);
  const filtered = useMemo(() => {
    const includes = (value: string, needle: string) => value.toLocaleLowerCase().includes(needle.trim().toLocaleLowerCase());
    return available.filter(item => includes(item.album, album) && includes(item.artist, artist) && includes(item.title, track)
      && (cueFilter === 'all'
        || (cueFilter === 'incoming' && item.incomingReady)
        || (cueFilter === 'outgoing' && item.outgoingReady)
        || (cueFilter === 'both' && item.incomingReady && item.outgoingReady)
        || (cueFilter === 'missing-one-side' && item.incomingReady !== item.outgoingReady)
        || (cueFilter === 'unscanned' && !item.scanned)
        || (cueFilter === 'none' && item.scanned && !item.incomingReady && !item.outgoingReady)));
  }, [album, artist, available, cueFilter, track]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const page = Math.min(requestedPage, pages - 1);
  const visible = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const selectedIds = filtered.filter(item => selected.has(item.id)).map(item => item.id);
  const pageSelected = visible.length > 0 && visible.every(item => selected.has(item.id));
  const filterSelected = filtered.length > 0 && selectedIds.length === filtered.length;
  const selectionDisabled = loading || error || playlistLoading || playlistError || scanBusy;
  const resetSelection = () => {
    setPage(0);
    setSelected(new Set());
  };
  const updateText = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    resetSelection();
  };
  const updateSelection = (items: StemBeatsCandidate[], checked: boolean) => {
    setSelected(current => {
      const next = new Set(current);
      for (const { id } of items) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const needsBatches = selectedIds.length > MAX_PREP_TRACKS;
  const cannotScan = selectionDisabled || scanDisabled || !selectedIds.length;
  const scanSelection = async () => {
    if (cannotScan) return;
    const batch = selectedIds.slice(0, MAX_PREP_TRACKS);
    setScanBusy(true);
    setFeedback('');
    try {
      await adminJson(adminFetch, '/library/beat-grids/backfill', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackIds: batch, refreshCues: true }),
      });
      setSelected(current => {
        const remaining = new Set(current);
        for (const id of batch) remaining.delete(id);
        return remaining;
      });
      setFeedback(needsBatches
        ? `Started prep for ${batch.length.toLocaleString()} tracks. Run the next batch after this job finishes.`
        : 'Selected tracks added to the preparation job.');
      await onScanned();
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : 'Selected tracks could not be scanned.');
    } finally {
      setScanBusy(false);
    }
  };

  const saveCueTestPlaylist = async () => {
    const name = saveTarget === NEW_PLAYLIST_TARGET ? newPlaylistName.trim() : '';
    if (saveBusy || loading || error || saveDisabled || !filtered.length || playlists.isError
      || (saveTarget === NEW_PLAYLIST_TARGET && !name)) return;
    const tracksToSave = filtered;
    setSaveBusy(true);
    setFeedback('');
    try {
      const latest = await playlists.refetch();
      if (latest.isError) throw new Error('Navidrome playlists could not be loaded.');
      const existing = saveTarget === NEW_PLAYLIST_TARGET
        ? latest.data?.find(item => item.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())
        : latest.data?.find(item => item.id === saveTarget);
      if (saveTarget !== NEW_PLAYLIST_TARGET && !existing) {
        throw new Error('That Navidrome playlist is no longer available. Refresh the page and choose it again.');
      }
      if (existing?.synced && saveTarget !== NEW_PLAYLIST_TARGET) {
        throw new Error(`“${existing.name}” is managed by a saved recipe and cannot be replaced here.`);
      }
      if (saveTarget === NEW_PLAYLIST_TARGET && existing) {
        throw new Error(`“${name}” already exists. Choose it from the playlist list to replace its contents.`);
      }
      const targetName = existing?.name || name;
      const result = await adminJson<{ playlist?: { id?: string } | null }>(adminFetch, '/playlists', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: targetName,
          songIds: tracksToSave.map(item => item.id),
          playlistId: saveTarget === NEW_PLAYLIST_TARGET ? undefined : existing?.id,
          keepInSync: false,
        }),
      });
      const savedPlaylistId = existing?.id || result.playlist?.id;
      await refreshPlaylistCatalogues(queryClient, savedPlaylistId ? [savedPlaylistId] : []);
      setFeedback(`Saved ${tracksToSave.length.toLocaleString()} filtered tracks to “${targetName}”.`);
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : 'The cue-ready playlist could not be saved.');
    } finally {
      setSaveBusy(false);
    }
  };

  const queueTrack = async (item: StemBeatsCandidate) => {
    setQueuing(item.id);
    setFeedback('');
    try {
      const result = await adminJson<{ queuePosition?: number; track: { title: string } }>(adminFetch, '/dj/queue-track', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, title: item.title, artist: item.artist, album: item.album }),
      });
      setFeedback(`Queued “${result.track.title}”${result.queuePosition == null ? '.' : ` · position ${result.queuePosition}`}`);
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : 'Track could not be added to the queue.');
    } finally {
      setQueuing(null);
    }
  };

  return <Card title={playlistId || showUnscanned || cueFilter === 'none' || cueFilter === 'unscanned' ? 'Stem Beats tracks' : 'Cue-ready tracks'}
    sub={`${filtered.length.toLocaleString()} shown · ${available.length.toLocaleString()} total`}
    right={<Button variant="outline" className="min-h-9" disabled={cannotScan} onClick={() => void scanSelection()}>
          <RefreshCw size={14} />
          {scanBusy ? 'Starting prep…' : needsBatches ? `Scan next ${MAX_PREP_TRACKS.toLocaleString()}`
            : `Scan selection${selectedIds.length ? ` (${selectedIds.length.toLocaleString()})` : ''}`}
        </Button>}>
    <div className="grid min-w-0 gap-3" aria-label="Stem Beats cue-ready tracks">
      {summary && <p className="text-xs text-muted" aria-live="polite">{summary}</p>}
      <details className="border-t border-dashed border-separator-strong pt-3">
        <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 text-xs font-semibold text-ink [&::-webkit-details-marker]:hidden">
          <ListPlus size={14} /> Save filtered tracks as a playlist
        </summary>
        <div className="grid gap-3 border-b border-dashed border-separator-strong pt-2 pb-3 sm:grid-cols-2">
          <label className="grid gap-1 text-[11px] text-muted">Save playlist to
            <select aria-label="Choose playlist to save filtered tracks to" className={selectClassName}
              value={saveTarget} onChange={event => setSaveTarget(event.target.value)}>
              <option value={NEW_PLAYLIST_TARGET}>Create a new playlist…</option>
              {playlists.data?.map(item => <option key={item.id} value={item.id} disabled={item.synced}>
                {item.name}{item.synced ? ' · recipe-managed' : ''}
              </option>)}
            </select>
          </label>
          {saveTarget === NEW_PLAYLIST_TARGET && <label className="grid gap-1 text-[11px] text-muted">New playlist name
            <Input aria-label="New playlist name" maxLength={120} value={newPlaylistName}
              onChange={event => setNewPlaylistName(event.target.value)} />
          </label>}
          <p className="text-xs text-muted sm:col-span-2">This replaces the destination playlist, or creates it if it does not exist. Choose “Both cues” to include only tracks with head and tail cues.</p>
          <div className="flex justify-end sm:col-span-2">
            <Btn sm tone="accent" disabled={saveBusy || loading || error || saveDisabled || !filtered.length || playlists.isPending || playlists.isError
              || (saveTarget === NEW_PLAYLIST_TARGET && !newPlaylistName.trim())}
              onClick={() => void saveCueTestPlaylist()}>
              <ListPlus size={13} /> {saveBusy ? 'Saving playlist…' : `Save ${filtered.length.toLocaleString()} tracks`}
            </Btn>
          </div>
        </div>
      </details>

    {!playlistId && <label className="flex w-fit items-center gap-2 text-xs text-muted">
      <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={showUnscanned}
        onChange={event => { setShowUnscanned(event.target.checked); resetSelection(); }} />
      Show tracks not yet scanned
    </label>}

    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      <label className="grid gap-1 text-[11px] text-muted">Track
        <Input aria-label="Filter by track" placeholder="Track title" value={track} onChange={event => updateText(setTrack)(event.target.value)} />
      </label>
      <label className="grid gap-1 text-[11px] text-muted">Artist
        <Input aria-label="Filter by artist" placeholder="Artist" value={artist} onChange={event => updateText(setArtist)(event.target.value)} />
      </label>
      <label className="grid gap-1 text-[11px] text-muted">Album
        <Input aria-label="Filter by album" placeholder="Album" value={album} onChange={event => updateText(setAlbum)(event.target.value)} />
      </label>
      <label className="grid min-w-0 gap-1 text-[11px] text-muted">Navidrome playlist
        <select className={selectClassName} value={playlistId} onChange={event => {
          setPlaylistId(event.target.value);
          resetSelection();
        }}>
          <option value="">{playlists.isPending ? 'Loading playlists…' : 'All playlists'}</option>
          {playlistId && !playlists.data?.some(item => item.id === playlistId) && <option value={playlistId}>Selected playlist</option>}
          {playlists.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-[11px] text-muted">Cue role
        <select aria-label="Filter by cue readiness" className={selectClassName}
          value={cueFilter} onChange={event => { setCueFilter(event.target.value as CueFilter); resetSelection(); }}>
          <option value="all">Any cue</option>
          <option value="incoming">Incoming cue</option>
          <option value="outgoing">Outgoing cue</option>
          <option value="both">Both cues</option>
          <option value="missing-one-side">Missing Head/Tail Cue</option>
          <option value="none">No Cues</option>
          <option value="unscanned">Not yet scanned</option>
        </select>
      </label>
    </div>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <label className="flex min-h-9 items-center gap-2 text-xs text-muted">
        <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={pageSelected}
          ref={input => { if (input) input.indeterminate = !pageSelected && visible.some(item => selected.has(item.id)); }}
          disabled={selectionDisabled || visible.length === 0}
          onChange={event => updateSelection(visible, event.target.checked)} />
        Select all on page
      </label>
      <Button variant="outline" className="min-h-9" disabled={selectionDisabled || filtered.length === 0}
        onClick={() => updateSelection(filtered, !filterSelected)}>
        {filterSelected ? 'Deselect all in filter' : 'Select all in filter'} ({filtered.length.toLocaleString()})
      </Button>
      {(album || artist || track || playlistId || cueFilter !== 'all') && <Button variant="ghost" onClick={() => {
        setAlbum(''); setArtist(''); setTrack(''); setPlaylistId(''); setCueFilter('all'); resetSelection();
      }}>Clear filters</Button>}
    </div>

    {playlists.isError && <p className="text-sm text-destructive" role="alert">Navidrome playlists could not be loaded.</p>}
    {playlistError && <p className="text-sm text-destructive" role="alert">Tracks from this playlist could not be loaded.</p>}
    {playlistLoading && <p className="text-sm text-muted" role="status">Loading playlist tracks…</p>}
    {error && <p className="text-sm text-destructive" role="alert">Stem Beats preparation results are unavailable.</p>}
    {loading && <p className="text-sm text-muted" role="status">Loading Stem Beats tracks…</p>}
    {!selectionDisabled && available.length === 0 && <p className="text-sm text-muted">
      {playlistId ? 'This playlist contains no eligible Stem Beats tracks.' : cueFilter === 'unscanned' ? 'No unscanned tracks to show.' : 'No tracks to show. Enable unscanned tracks to prepare eligible tracks.'}
    </p>}
    {!selectionDisabled && available.length > 0 && filtered.length === 0 && <p className="text-sm text-muted">No tracks match these filters.</p>}
    {needsBatches && <p className="text-xs text-muted" role="status">
      {selectedIds.length.toLocaleString()} tracks selected. Prep runs in batches of up to {MAX_PREP_TRACKS.toLocaleString()}.
    </p>}
    {feedback && <p className="text-xs text-muted" role="status">{feedback}</p>}

    {visible.length > 0 && <div className="max-h-[90rem] overflow-y-auto border border-ink/25" role="list" aria-label="Stem Beats tracks">
      {visible.map(item => <div key={item.id} role="listitem" className="min-w-0 border-b border-dashed border-[var(--separator-strong)] px-3 py-2 last:border-b-0 sm:px-4">
        <div className="flex min-w-0 items-center gap-3">
          <input type="checkbox" className="size-4 shrink-0 accent-[var(--accent)]" aria-label={`Select ${item.title} for Stem Beats scan`}
            checked={selected.has(item.id)} disabled={selectionDisabled}
            onChange={event => updateSelection([item], event.target.checked)} />
          <PreviewButton track={item} snap={snap} onPress={() => player?.toggle(item.id, linkFor(item.id))} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-ink">{item.title || 'Unknown track'}</div>
            <div className="truncate text-xs text-muted">{item.artist || 'Unknown artist'}{item.album ? ` · ${item.album}` : ''}{!item.scanned && <span className="ml-2">Not scanned</span>}</div>
          </div>
          <span className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Stem Beats cue roles">
            <MixingDeskStatusIcon icon={ArrowLeftToLine} cue state={item.incomingReady ? 'suitable' : 'unavailable'} label={cueStatusLabel('Incoming', item.incomingReady ? 'suitable' : 'unavailable')} />
            <MixingDeskStatusIcon icon={ArrowRightToLine} cue state={item.outgoingReady ? 'suitable' : 'unavailable'} label={cueStatusLabel('Outgoing', item.outgoingReady ? 'suitable' : 'unavailable')} />
          </span>
          <Button variant="outline" className="min-h-9 shrink-0 px-2.5" disabled={!!queuing} onClick={() => void queueTrack(item)}
            title="Add to queue" aria-label={`Add ${item.title} to queue`}>
            {queuing === item.id ? '…' : <><ListPlus size={13} /><span className="hidden sm:inline">Queue</span></>}
          </Button>
        </div>
        {snap.id === item.id && player && <PreviewBar track={item} snap={snap} player={player} />}
      </div>)}
    </div>}

    {filtered.length > PAGE_SIZE && <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
      <span>{(page * PAGE_SIZE + 1).toLocaleString()}–{Math.min((page + 1) * PAGE_SIZE, filtered.length).toLocaleString()} of {filtered.length.toLocaleString()}</span>
      <div className="flex items-center gap-2">
        <Button variant="outline" className="min-h-9" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
        <span>Page {page + 1} of {pages}</span>
        <Button variant="outline" className="min-h-9" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</Button>
      </div>
    </div>}
    </div>
  </Card>;
}
