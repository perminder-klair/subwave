'use client';

import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeftToLine, ArrowRightToLine, Blend, ListPlus, RefreshCw } from 'lucide-react';
import { adminJson, useAdminQuery, type AdminFetch } from '../../lib/admin-query';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Card, Btn, Pill } from './ui';
import { fetchPlaylistDetail, playlistKeys, usePlaylistIndexQuery } from './playlist-builder/queries';
import { PreviewBar, PreviewButton, usePreviewControls } from './library/PreviewControls';
import { CUE_FILTERS, cueCounts, filterCueTracks, type CueFilter } from './stems/cue-filter';
import { MixingDeskStatusIcon } from './stems/MixingDeskStatusIcon';
import { refreshPlaylistCatalogues } from './playlist-cache';
import { landedCount, leftOut, type PlaylistReceipt } from './playlist-receipt';

const PAGE_SIZE = 25;
// Matches the backfill endpoint's explicit trackIds limit.
const MAX_PREP_TRACKS = 5000;
const NEW_PLAYLIST_TARGET = '__new__';
const selectClassName = 'h-10 w-full min-w-0 border border-input bg-field px-3 text-[13px] text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none';

export type StemBeatsCandidate = {
  id: string;
  title: string;
  artist: string;
  album: string;
  /** Absent on a controller from before it was sent. */
  bpm?: number;
  scanned: boolean;
  incomingReady: boolean;
  outgoingReady: boolean;
};

export default function StemBeatsCueReadyList({ tracks, loading, error, scanDisabled, saveDisabled = false, adminFetch, onScanned, onFindMatch }: {
  tracks: StemBeatsCandidate[];
  loading: boolean;
  error: boolean;
  scanDisabled: boolean;
  saveDisabled?: boolean;
  adminFetch: AdminFetch;
  onScanned: () => Promise<unknown>;
  /** Look for a song this one can be mixed into. */
  onFindMatch: (track: StemBeatsCandidate) => void;
}) {
  const [search, setSearch] = useState('');
  const [playlistId, setPlaylistId] = useState('');
  const [saveTarget, setSaveTarget] = useState(NEW_PLAYLIST_TARGET);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [cueFilter, setCueFilter] = useState<CueFilter>('ready');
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
  // The songs the counts and the filters are about: one playlist's, or all.
  const scope = useMemo(() => {
    if (!playlistId) return tracks;
    if (!playlist.data || playlistError) return [];
    const playlistTracks = new Set(playlist.data.entries.map(item => item.id));
    return tracks.filter(item => playlistTracks.has(item.id));
  }, [playlist.data, playlistError, playlistId, tracks]);
  const counts = useMemo(() => cueCounts(scope), [scope]);
  const filtered = useMemo(() => filterCueTracks(scope, cueFilter, search), [scope, cueFilter, search]);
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
  const showOnly = (filter: CueFilter) => {
    setCueFilter(filter);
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
        ? `Checking ${batch.length.toLocaleString()} songs. Start the next batch when this one finishes.`
        : 'Checking the selected songs. Progress is shown near the top of the page.');
      await onScanned();
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : 'The selected songs could not be checked.');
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
      if (latest.isError) throw new Error('Playlists could not be loaded.');
      const existing = saveTarget === NEW_PLAYLIST_TARGET
        ? latest.data?.find(item => item.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())
        : latest.data?.find(item => item.id === saveTarget);
      if (saveTarget !== NEW_PLAYLIST_TARGET && !existing) {
        throw new Error('That playlist is no longer available. Refresh the page and choose it again.');
      }
      if (existing?.synced && saveTarget !== NEW_PLAYLIST_TARGET) {
        throw new Error(`“${existing.name}” is managed by a saved recipe and cannot be replaced here.`);
      }
      if (saveTarget === NEW_PLAYLIST_TARGET && existing) {
        throw new Error(`“${name}” already exists. Choose it from the playlist list to replace its contents.`);
      }
      const targetName = existing?.name || name;
      const result = await adminJson<PlaylistReceipt & { playlist?: { id?: string } | null }>(adminFetch, '/playlists', {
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
      const missed = leftOut(result);
      setFeedback(`Saved ${landedCount(result, tracksToSave.length).toLocaleString()} songs to “${targetName}”.${missed ? ` ${missed}` : ''}`);
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : 'The playlist could not be saved.');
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

  return <Card title="Songs for Stem Beats"
    sub={`${counts.ready.toLocaleString()} ready of ${scope.length.toLocaleString()}`}
    right={<Button variant="outline" className="min-h-9" disabled={cannotScan} onClick={() => void scanSelection()}>
          <RefreshCw size={14} />
          {scanBusy ? 'Starting…' : needsBatches ? `Check next ${MAX_PREP_TRACKS.toLocaleString()}`
            : `Check selected${selectedIds.length ? ` (${selectedIds.length.toLocaleString()})` : ''}`}
        </Button>}>
    <div className="grid min-w-0 gap-3" aria-label="Songs for Stem Beats">
      <p className="max-w-[72ch] text-sm leading-relaxed text-muted">
        The station listens to a song for places where another can join on the beat, called mix points. It does this for any
        song in the queue. Dance songs are listed here so you can check them ahead of time: tick some and press Check.
      </p>
    <div role="group" aria-label="Show songs that are" className="flex flex-wrap gap-1.5">
      {CUE_FILTERS.map(({ id, label }) => <Pill key={id} tone={cueFilter === id ? 'solid' : undefined} pressed={cueFilter === id}
        onClick={() => showOnly(id)}>{label} <span className="tabular-nums">{counts[id].toLocaleString()}</span></Pill>)}
    </div>
    <div className="grid gap-2 sm:grid-cols-2">
      <Input type="search" aria-label="Search songs" placeholder="Search title, artist or album" value={search}
        onChange={event => { setSearch(event.target.value); resetSelection(); }} />
      <select aria-label="Only songs from a playlist" className={selectClassName} value={playlistId} onChange={event => {
        setPlaylistId(event.target.value);
        resetSelection();
      }}>
        <option value="">{playlists.isPending ? 'Loading playlists…' : 'Songs from any playlist'}</option>
        {playlistId && !playlists.data?.some(item => item.id === playlistId) && <option value={playlistId}>Selected playlist</option>}
        {playlists.data?.map(item => <option key={item.id} value={item.id}>{item.name}{item.source === 'station' ? ' · station' : ''}</option>)}
      </select>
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
        {filterSelected ? 'Deselect all shown' : 'Select all shown'} ({filtered.length.toLocaleString()})
      </Button>
      {(search || playlistId || cueFilter !== 'ready') && <Button variant="ghost" onClick={() => {
        setSearch(''); setPlaylistId(''); showOnly('ready');
      }}>Clear filters</Button>}
      <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted sm:ml-auto">
        <span className="flex items-center gap-1.5"><ArrowLeftToLine size={14} aria-hidden />can come in</span>
        <span className="flex items-center gap-1.5"><ArrowRightToLine size={14} aria-hidden />can go out</span>
      </span>
    </div>

    {playlists.isError && <p className="text-sm text-destructive" role="alert">Playlists could not be loaded.</p>}
    {playlistError && <p className="text-sm text-destructive" role="alert">Tracks from this playlist could not be loaded.</p>}
    {playlistLoading && <p className="text-sm text-muted" role="status">Loading playlist tracks…</p>}
    {error && <p className="text-sm text-destructive" role="alert">The list of songs could not be loaded.</p>}
    {loading && <p className="text-sm text-muted" role="status">Loading songs…</p>}
    {!selectionDisabled && filtered.length === 0 && <div className="grid justify-items-start gap-2 border border-dashed border-separator-strong p-4 text-sm text-muted">
      {scope.length === 0 ? <p>{playlistId ? 'This playlist has no songs Stem Beats can use.' : 'No songs suit Stem Beats yet. It looks for dance genres between 90 and 180 BPM that the analyzer has measured.'}</p>
        : cueFilter === 'ready' && !search && counts.unchecked > 0 ? <>
          <p><strong className="text-ink">No songs are ready yet.</strong> {counts.unchecked.toLocaleString()} are waiting to be checked.</p>
          <Btn sm tone="accent" onClick={() => showOnly('unchecked')}>Show songs to check</Btn>
        </> : <p>No songs match these filters.</p>}
    </div>}
    {needsBatches && <p className="text-xs text-muted" role="status">
      {selectedIds.length.toLocaleString()} tracks selected. They are checked in batches of up to {MAX_PREP_TRACKS.toLocaleString()}.
    </p>}
    {feedback && <p className="text-xs text-muted" role="status">{feedback}</p>}

    {visible.length > 0 && <div className="max-h-[90rem] overflow-y-auto border border-ink/25" role="list" aria-label="Songs">
      {visible.map(item => <div key={item.id} role="listitem" className="min-w-0 border-b border-dashed border-[var(--separator-strong)] px-3 py-2 last:border-b-0 sm:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 sm:flex-nowrap">
          <input type="checkbox" className="size-4 shrink-0 accent-[var(--accent)]" aria-label={`Select ${item.title} to check`}
            checked={selected.has(item.id)} disabled={selectionDisabled}
            onChange={event => updateSelection([item], event.target.checked)} />
          <PreviewButton track={item} snap={snap} onPress={() => player?.toggle(item.id, linkFor(item.id))} />
          <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-7rem)]">
            <div className="truncate text-sm font-medium text-ink">{item.title || 'Unknown track'}</div>
            <div className="truncate text-xs text-muted">{item.artist || 'Unknown artist'}{item.album ? ` · ${item.album}` : ''}{item.bpm ? ` · ${Math.round(item.bpm)} BPM` : ''}{!item.scanned && ' · Not checked yet'}</div>
          </div>
          <span className="flex shrink-0 items-center gap-1.5 max-sm:ml-auto" role="group" aria-label="Mix points">
            <MixingDeskStatusIcon icon={ArrowLeftToLine} cue state={item.incomingReady ? 'suitable' : item.scanned ? 'unavailable' : 'unknown'} label={item.incomingReady ? 'Can come in' : item.scanned ? 'Can’t come in: no mix point near its start' : 'Not checked yet'} />
            <MixingDeskStatusIcon icon={ArrowRightToLine} cue state={item.outgoingReady ? 'suitable' : item.scanned ? 'unavailable' : 'unknown'} label={item.outgoingReady ? 'Can go out' : item.scanned ? 'Can’t go out: no mix point near its end' : 'Not checked yet'} />
          </span>
          {item.outgoingReady && <Button variant="outline" className="min-h-9 shrink-0 px-2.5" onClick={() => onFindMatch(item)}
            title="Find a song this one can be mixed into" aria-label={`Find a match for ${item.title}`}>
            <Blend size={13} /><span className="hidden sm:inline">Find a match</span>
          </Button>}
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
      <details className="border-t border-dashed border-separator-strong pt-3">
        <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 text-xs font-semibold text-ink [&::-webkit-details-marker]:hidden">
          <ListPlus size={14} /> Save the songs shown as a playlist
        </summary>
        <div className="grid gap-3 border-b border-dashed border-separator-strong pt-2 pb-3 sm:grid-cols-2">
          <label className="grid gap-1 text-[11px] text-muted">Save playlist to
            <select aria-label="Choose playlist to save the songs to" className={selectClassName}
              value={saveTarget} onChange={event => setSaveTarget(event.target.value)}>
              <option value={NEW_PLAYLIST_TARGET}>Create a new playlist…</option>
              {playlists.data?.map(item => <option key={item.id} value={item.id} disabled={item.synced}>
                {item.name}{item.source === 'station' ? ' · station' : ''}{item.synced ? ' · recipe-managed' : ''}
              </option>)}
            </select>
          </label>
          {saveTarget === NEW_PLAYLIST_TARGET && <label className="grid gap-1 text-[11px] text-muted">New playlist name
            <Input aria-label="New playlist name" maxLength={120} value={newPlaylistName}
              onChange={event => setNewPlaylistName(event.target.value)} />
          </label>}
          <p className="text-xs text-muted sm:col-span-2">This replaces the destination playlist, or creates it if it does not exist. A playlist of songs that are ready both ways gives a show the most stem mixes.</p>
          <div className="flex justify-end sm:col-span-2">
            <Btn sm tone="accent" disabled={saveBusy || loading || error || saveDisabled || !filtered.length || playlists.isPending || playlists.isError
              || (saveTarget === NEW_PLAYLIST_TARGET && !newPlaylistName.trim())}
              onClick={() => void saveCueTestPlaylist()}>
              <ListPlus size={13} /> {saveBusy ? 'Saving playlist…' : `Save ${filtered.length.toLocaleString()} songs`}
            </Btn>
          </div>
        </div>
      </details>
    </div>
  </Card>;
}
