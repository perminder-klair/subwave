'use client';

// The crate: every playlist on the music server as a sleeve, so the page opens
// on what exists instead of an empty builder. A sleeve says what the set is
// (covers, length, the shape of its energy), whether it follows a recipe, and
// which shows air it, and it carries the things done to a whole playlist:
// open, put on air, duplicate, rename, sync, delete.
//
// A sleeve reads its tracks (GET /playlists/:id, the same read Open makes) only
// once it scrolls into view, so a long crate costs one request per sleeve
// looked at, never one per playlist.

import { useMemo, useState } from 'react';
import { useIntersectionObserver } from 'usehooks-ts';
import {
  CalendarClock, Copy, FilePlus2, MoreHorizontal, Pencil, Radio, RefreshCw, Search, Shuffle, Trash2,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { adminJson, useAdminMutation, type AdminFetch } from '@/lib/admin-query';
import { errorMessage, notify } from '@/lib/notify';
import { PLAYLIST_NAME_MAX } from '@/lib/schemas.generated';
import { Button } from '../../ui/button';
import { V3AlertDialog } from '../../ui/alert-dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { useCoverThumb } from '../../../hooks/useCoverThumb';
import { cn } from '../../../lib/cn';
import { refreshPlaylistCatalogues, removePlaylistFromCatalogues } from '../playlist-cache';
import type { QueueBlockResult } from '../library/types';
import { energyColor, energyKnown } from './bits';
import { energyPct } from './generate';
import {
  fetchPlaylistDetail, playlistKeys, usePlaylistDetailQuery, usePlaylistIndexQuery,
} from './queries';
import type { RecipePreset } from './recipe';
import { PRESETS } from './recipe';
import type { PlaylistSummary, RawTrackRow } from './types';
import { API, fmtRun, relTime } from './types';

type Filter = 'all' | 'synced' | 'shows';
type Sort = 'recent' | 'name' | 'longest';

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'synced', label: 'Synced' },
  { id: 'shows', label: 'On a show' },
];
const SORTS: Array<{ id: Sort; label: string }> = [
  { id: 'recent', label: 'Recently changed' },
  { id: 'name', label: 'Name' },
  { id: 'longest', label: 'Longest' },
];

function CoverTile({ id, letter }: { id: string | null; letter: string }) {
  const cover = useCoverThumb(id ? `${API}/cover/${encodeURIComponent(id)}` : null);
  return cover.src ? (
    <img
      key={cover.src}
      src={cover.src}
      alt=""
      loading="lazy"
      onLoad={cover.onLoad}
      onError={cover.onError}
      className="size-full bg-[color-mix(in_oklab,var(--ink)_9%,var(--bg))] object-cover"
    />
  ) : (
    <span aria-hidden className="grid size-full place-items-center bg-[color-mix(in_oklab,var(--ink)_9%,var(--bg))] font-display text-2xl font-bold text-muted/70">{letter}</span>
  );
}

// Four covers from four different records where the set has them: a mosaic of
// one album four times says nothing about the set.
function mosaicOf(entries: RawTrackRow[]): Array<RawTrackRow | null> {
  const seen = new Set<string>();
  const picked: RawTrackRow[] = [];
  for (const e of entries) {
    const album = (e.album || e.id).toLowerCase();
    if (seen.has(album)) continue;
    seen.add(album);
    picked.push(e);
    if (picked.length === 4) break;
  }
  for (const e of entries) {
    if (picked.length === 4) break;
    if (!picked.includes(e)) picked.push(e);
  }
  return [0, 1, 2, 3].map(i => picked[i] ?? null);
}

function MiniEnergy({ entries }: { entries: RawTrackRow[] }) {
  const n = entries.length;
  if (!n || entries.every(e => !energyKnown(e.energy))) {
    return <div className="h-4 border-b border-dashed border-separator-strong" title="no energy tags yet" />;
  }
  return (
    <svg viewBox={`0 0 ${n} 100`} preserveAspectRatio="none" className="block h-4 w-full" aria-hidden>
      {entries.map((e, i) => {
        const pct = energyPct(e.energy);
        return (
          <rect
            key={`${e.id}-${i}`}
            x={i + 0.1}
            y={100 - pct}
            width={0.8}
            height={pct}
            fill={energyColor(e.energy)}
            className={cn(!energyKnown(e.energy) && 'opacity-35')}
          />
        );
      })}
    </svg>
  );
}

function Sleeve({ adminFetch, enabled, playlist: p, busy, onOpen, onQueue, onDuplicate, onRename, onSync, onDelete }: {
  adminFetch: AdminFetch;
  enabled: boolean;
  playlist: PlaylistSummary;
  busy: boolean;
  onOpen: () => void;
  onQueue: (order: 'natural' | 'shuffle') => void;
  onDuplicate: () => void;
  onRename: () => void;
  onSync: () => void;
  onDelete: () => void;
}) {
  const { ref, isIntersecting } = useIntersectionObserver({ freezeOnceVisible: true, rootMargin: '240px' });
  const detail = usePlaylistDetailQuery(adminFetch, p.id, enabled && isIntersecting && p.songCount > 0);
  const entries = detail.data?.entries ?? [];
  const tiles = mosaicOf(entries);
  const letter = (p.name.trim()[0] || '?').toUpperCase();
  const shows = p.usedBy ?? [];

  return (
    <article ref={ref} className={cn('group flex min-w-0 flex-col border border-ink bg-[var(--card-bg)] transition-opacity', busy && 'opacity-50')}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open ${p.name}`}
        className="relative block aspect-square w-full overflow-hidden border-b border-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
      >
        <span className="grid size-full grid-cols-2 grid-rows-2 gap-px bg-ink">
          {tiles.map((t, i) => <CoverTile key={t ? `${t.id}-${i}` : `blank-${i}`} id={t?.id ?? null} letter={i === 0 ? letter : ''} />)}
        </span>
        <span className="absolute inset-x-0 bottom-0 translate-y-full bg-ink px-3 py-2 text-left font-mono text-[10px] font-bold tracking-[0.16em] text-bg uppercase transition-transform group-focus-within:translate-y-0 group-hover:translate-y-0">
          Open in the editor →
        </span>
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-2 px-3 pt-2.5 pb-3">
        <div className="flex items-start justify-between gap-2">
          <button type="button" onClick={onOpen} className="min-w-0 text-left">
            <span className="block truncate font-display text-[17px] leading-tight font-bold hover:text-vermilion">{p.name}</span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Actions for ${p.name}`}
                className="-mt-0.5 -mr-1 grid size-7 flex-none place-items-center border border-transparent text-muted hover:border-separator-strong hover:text-ink"
              >
                <MoreHorizontal className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onQueue('natural')} disabled={!p.songCount}>
                <Radio className="size-3.5" /> Put on air, in order
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onQueue('shuffle')} disabled={!p.songCount}>
                <Shuffle className="size-3.5" /> Put on air, shuffled
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onDuplicate} disabled={!p.songCount}>
                <Copy className="size-3.5" /> Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onRename}>
                <Pencil className="size-3.5" /> Rename
              </DropdownMenuItem>
              {p.synced && (
                <DropdownMenuItem onSelect={onSync}>
                  <RefreshCw className="size-3.5" /> Sync now
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onDelete}>
                <Trash2 className="size-3.5" /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="font-mono text-[11px] text-muted">
          <b className="text-ink">{p.songCount}</b> track{p.songCount === 1 ? '' : 's'}
          {p.durationSec ? <> · <b className="text-ink">{fmtRun(p.durationSec)}</b></> : null}
          {p.changedAt ? <> · {relTime(p.changedAt)}</> : null}
        </div>
        {p.comment && <p className="line-clamp-2 text-[12px] leading-[1.45] text-muted italic">{p.comment}</p>}
        <MiniEnergy entries={entries} />
        {(p.synced || shows.length > 0 || p.public === false) && (
          <div className="mt-auto flex flex-wrap gap-1 pt-0.5">
            {p.synced && (
              <span
                className="flex items-center gap-1 border border-[var(--accent)] px-[5px] py-px font-mono text-[9px] font-bold tracking-[0.06em] text-vermilion uppercase"
                title={p.lastSyncedAt
                  ? `follows a recipe · last synced ${relTime(p.lastSyncedAt)}${p.lastAdded != null ? `, added ${p.lastAdded}` : ''}`
                  : 'follows a recipe · not synced yet'}
              >
                <RefreshCw className="size-2.5" /> synced
              </span>
            )}
            {shows.map(s => (
              <span
                key={s.id}
                className="flex max-w-full items-center gap-1 border border-ink px-[5px] py-px font-mono text-[9px] font-bold tracking-[0.06em] text-ink uppercase"
                title={`the show “${s.name}” picks from this playlist`}
              >
                <CalendarClock className="size-2.5 flex-none" /> <span className="truncate">{s.name}</span>
              </span>
            ))}
            {p.public === false && (
              <span className="border border-separator-strong px-[5px] py-px font-mono text-[9px] font-bold tracking-[0.06em] text-muted uppercase">private</span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

export interface CrateDraft { name: string; tracks: number; at: string | null }

export function Crate({ adminFetch, enabled, draft, onOpen, onNew, onResumeDraft, onDiscardDraft, onDeleted }: {
  adminFetch: AdminFetch;
  enabled: boolean;
  // The unsaved deck, when there is one.
  draft: CrateDraft | null;
  onOpen: (p: PlaylistSummary) => void;
  onNew: (preset?: RecipePreset) => void;
  onResumeDraft: () => void;
  onDiscardDraft: () => void;
  // The deck may be tied to the playlist that just went.
  onDeleted: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const index = usePlaylistIndexQuery(adminFetch, enabled);
  const playlists = index.data ?? null;

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('recent');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PlaylistSummary | null>(null);
  const [renaming, setRenaming] = useState<PlaylistSummary | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const shown = useMemo(() => {
    if (!playlists) return null;
    const q = query.trim().toLowerCase();
    const rows = playlists.filter(p =>
      (!q || p.name.toLowerCase().includes(q) || (p.comment || '').toLowerCase().includes(q))
      && (filter === 'all' || (filter === 'synced' ? !!p.synced : (p.usedBy?.length ?? 0) > 0)));
    const by: Record<Sort, (a: PlaylistSummary, b: PlaylistSummary) => number> = {
      recent: (a, b) => (b.changedAt || '').localeCompare(a.changedAt || '') || a.name.localeCompare(b.name),
      name: (a, b) => a.name.localeCompare(b.name),
      longest: (a, b) => (b.durationSec ?? 0) - (a.durationSec ?? 0) || a.name.localeCompare(b.name),
    };
    return [...rows].sort(by[sort]);
  }, [playlists, query, filter, sort]);

  const totals = useMemo(() => ({
    sets: playlists?.length ?? 0,
    seconds: (playlists ?? []).reduce((n, p) => n + (p.durationSec ?? 0), 0),
    synced: (playlists ?? []).filter(p => p.synced).length,
  }), [playlists]);

  const deleteMutation = useAdminMutation<unknown, PlaylistSummary>({
    adminFetch,
    request: (p, fetcher) => adminJson(fetcher, `/playlists/${encodeURIComponent(p.id)}`, { method: 'DELETE' }),
    onDone: (_result, p, client) => { removePlaylistFromCatalogues(client, p.id); },
  });
  const renameMutation = useAdminMutation<unknown, { id: string; name: string }>({
    adminFetch,
    request: ({ id, name }, fetcher) => adminJson(fetcher, `/playlists/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
    onDone: (_result, vars, client) => refreshPlaylistCatalogues(client, [vars.id]),
  });
  const syncMutation = useAdminMutation<{ added?: number }, PlaylistSummary>({
    adminFetch,
    request: (p, fetcher) => adminJson(fetcher, `/playlists/${encodeURIComponent(p.id)}/sync`, { method: 'POST' }),
    onDone: (_result, p, client) => refreshPlaylistCatalogues(client, [p.id]),
  });
  const duplicateMutation = useAdminMutation<unknown, PlaylistSummary>({
    adminFetch,
    request: async (p, fetcher) => {
      const detail = await queryClient.fetchQuery({
        queryKey: playlistKeys.detail(p.id),
        queryFn: ({ signal }) => fetchPlaylistDetail(fetcher, p.id, signal),
      });
      return adminJson(fetcher, '/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `${p.name} copy`.slice(0, PLAYLIST_NAME_MAX),
          songIds: detail.entries.map(e => e.id),
          comment: detail.comment || undefined,
          public: detail.public,
          keepInSync: false,
        }),
      });
    },
    onDone: (_result, _p, client) => refreshPlaylistCatalogues(client),
  });

  const run = async (p: PlaylistSummary, work: () => Promise<void>) => {
    setBusyId(p.id);
    try { await work(); } catch { /* the mutation toasted it */ } finally { setBusyId(null); }
  };

  // An operator command, not a cached read: nothing here changes a playlist.
  const queueOnAir = (p: PlaylistSummary, order: 'natural' | 'shuffle') => run(p, async () => {
    try {
      const j = await adminJson<QueueBlockResult>(adminFetch, '/dj/queue-block', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'playlist', id: p.id, order }),
      });
      const notes = [
        j.skipped?.length ? `${j.skipped.length} skipped (never-play)` : null,
        j.truncated ? `${j.truncated} over the 30-track limit` : null,
        j.runsPastShowChange
          ? `runs ~${Math.round(j.runsPastShowChange.bySec / 60)}min past ${j.runsPastShowChange.show || 'the next show'}`
          : null,
      ].filter(Boolean);
      notify.ok(`queued ${j.queued} track${j.queued === 1 ? '' : 's'} · ${j.label}${notes.length ? ` · ${notes.join(' · ')}` : ''}`);
    } catch (err) {
      notify.err(errorMessage(err));
    }
  });

  const filterBtn = (on: boolean) => cn(
    'border px-2.5 py-1 font-mono text-[10px] font-bold tracking-[0.08em] uppercase transition',
    on ? 'border-ink bg-ink text-bg' : 'border-separator-strong text-muted hover:border-ink hover:text-ink',
  );

  return (
    <div className="min-w-0 px-4 pt-2 pb-12 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-ink pb-4">
        <div className="min-w-0">
          <div className="mb-1 font-mono text-[10px] font-bold tracking-[0.2em] text-muted uppercase">The crate</div>
          <h1 className="font-display text-[34px] leading-none font-bold tracking-[-0.02em]">Playlists</h1>
          <p className="mt-2 font-mono text-[11px] text-muted">
            {playlists === null
              ? (index.isError ? 'the music server did not answer' : 'reading the music server…')
              : <><b className="text-ink">{totals.sets}</b> set{totals.sets === 1 ? '' : 's'} · <b className="text-ink">{fmtRun(totals.seconds)}</b> of music · <b className="text-ink">{totals.synced}</b> following a recipe</>}
          </p>
        </div>
        <Button variant="accent" className="h-10" onClick={() => onNew()}>
          <FilePlus2 data-icon="inline-start" />New set
        </Button>
      </div>

      {draft && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border border-[var(--accent)] bg-vermilion/5 px-4 py-3" role="status">
          <div className="min-w-0">
            <div className="font-mono text-[10px] font-bold tracking-[0.16em] text-vermilion uppercase">Unsaved draft</div>
            <div className="mt-0.5 truncate text-sm">
              <b>{draft.name || 'Untitled set'}</b>
              <span className="text-muted"> · {draft.tracks} track{draft.tracks === 1 ? '' : 's'}{draft.at ? ` · edited ${relTime(draft.at)}` : ''} · kept in this browser</span>
            </div>
          </div>
          <div className="flex flex-none gap-2">
            <Button variant="ghost" size="sm" className="h-8" onClick={onDiscardDraft}>Discard</Button>
            <Button variant="solid" size="sm" className="h-8" onClick={onResumeDraft}>Resume</Button>
          </div>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-2">
        <span className="font-mono text-[10px] text-muted">Start a set from</span>
        {PRESETS.map(p => (
          <button
            key={p.id}
            type="button"
            onClick={() => onNew(p)}
            title={p.hint}
            className="border border-separator-strong bg-bg px-2 py-1 font-mono text-[10px] font-semibold tracking-[0.03em] text-ink transition hover:border-ink"
          >
            {p.label}
          </button>
        ))}
      </div>

      {playlists !== null && playlists.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2">
          <label className="flex min-w-[200px] flex-1 items-center gap-2 border border-separator-strong bg-field px-2.5 focus-within:border-ink sm:max-w-[320px]">
            <Search className="size-3.5 flex-none text-muted" />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search playlists…"
              aria-label="Search playlists"
              className="w-full bg-transparent py-[7px] text-sm text-ink outline-none placeholder:text-muted/60"
            />
          </label>
          <div className="flex gap-1" role="group" aria-label="Filter playlists">
            {FILTERS.map(f => (
              <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} className={filterBtn(filter === f.id)}>
                {f.label}
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-1" role="group" aria-label="Sort playlists">
            <span className="mr-1 hidden font-mono text-[10px] text-muted sm:inline">sort</span>
            {SORTS.map(s => (
              <button key={s.id} type="button" aria-pressed={sort === s.id} onClick={() => setSort(s.id)} className={filterBtn(sort === s.id)}>
                {s.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {shown === null ? (
        index.isError ? (
          <div className="mt-8 border border-ink p-6">
            <div className="font-display text-xl font-bold">The music server did not answer.</div>
            <p className="mt-1.5 text-sm text-muted">Playlists live on Navidrome, so the crate is empty until it does. You can still build a set and save it once it is back.</p>
            <Button variant="secondary" className="mt-4 h-9" onClick={() => { void index.refetch(); }}>Try again</Button>
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-busy="true">
            {[0, 1, 2, 3, 4].map(i => <div key={i} className="aspect-[3/4] animate-pulse border border-separator-soft bg-ink-soft" />)}
          </div>
        )
      ) : playlists && playlists.length === 0 ? (
        <div className="mt-8 max-w-[560px] border border-ink p-6">
          <div className="mb-2 font-mono text-[10px] font-bold tracking-[0.2em] text-muted uppercase">Empty crate</div>
          <h2 className="font-display text-[26px] leading-tight font-bold">No playlists on the music server yet.</h2>
          <p className="mt-2 text-sm leading-[1.55] text-muted">
            Describe a vibe and the station reads its library and returns an ordered set you can reshape by hand, hear, and save to Navidrome. A saved set can anchor a show, or go straight on air.
          </p>
          <Button variant="accent" className="mt-4 h-10" onClick={() => onNew()}>Build the first set</Button>
        </div>
      ) : shown.length === 0 ? (
        <p className="mt-8 font-mono text-[12px] text-muted">No playlists match.</p>
      ) : (
        <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {shown.map(p => (
            <Sleeve
              key={p.id}
              adminFetch={adminFetch}
              enabled={enabled}
              playlist={p}
              busy={busyId === p.id}
              onOpen={() => onOpen(p)}
              onQueue={order => { void queueOnAir(p, order); }}
              onDuplicate={() => { void run(p, async () => { await duplicateMutation.mutateAsync(p); notify.ok(`Duplicated “${p.name}”`); }); }}
              onRename={() => { setRenameValue(p.name); setRenaming(p); }}
              onSync={() => {
                void run(p, async () => {
                  const j = await syncMutation.mutateAsync(p);
                  notify.ok(j.added ? `“${p.name}” synced · added ${j.added} new track${j.added === 1 ? '' : 's'}` : `“${p.name}” synced · nothing new`);
                });
              }}
              onDelete={() => setDeleting(p)}
            />
          ))}
        </div>
      )}

      <V3AlertDialog
        open={!!deleting}
        onOpenChange={open => { if (!open) setDeleting(null); }}
        title="Delete this playlist?"
        description={deleting ? `“${deleting.name}” is removed from the music server. Its tracks stay in the library.` : ''}
        details={deleting && (deleting.usedBy?.length ?? 0) > 0 ? (
          <p className="text-sm text-vermilion">
            {deleting.usedBy!.map(s => s.name).join(', ')} {deleting.usedBy!.length === 1 ? 'picks' : 'pick'} from it. A show cannot pick from a playlist that is gone, so check {deleting.usedBy!.length === 1 ? 'it' : 'them'} in Shows afterwards.
          </p>
        ) : undefined}
        confirmLabel="delete"
        danger
        onConfirm={() => {
          const p = deleting;
          if (!p) return;
          void run(p, async () => {
            await deleteMutation.mutateAsync(p);
            onDeleted(p.id);
            notify.ok(`Deleted “${p.name}” from the music server`);
          });
        }}
      />

      <V3AlertDialog
        open={!!renaming}
        onOpenChange={open => { if (!open) setRenaming(null); }}
        title="Rename playlist"
        details={(
          <input
            value={renameValue}
            onChange={e => setRenameValue(e.target.value)}
            maxLength={PLAYLIST_NAME_MAX}
            aria-label="Playlist name"
            className="w-full border border-separator-strong bg-field px-[11px] py-[9px] text-sm text-ink outline-none focus:border-ink"
          />
        )}
        confirmLabel="rename"
        onConfirm={() => {
          const p = renaming;
          const name = renameValue.trim();
          if (!p || !name || name === p.name) return;
          void run(p, async () => {
            await renameMutation.mutateAsync({ id: p.id, name });
            notify.ok(`Renamed to “${name}”`);
          });
        }}
      />
    </div>
  );
}
