'use client';

// The Library's Albums and Artists tabs (GET /library/albums, /library/artists
// and a page for each, routes/library/catalogue.ts). One component for both,
// because they open each other: an artist's page lists their albums, an album
// names its artist. The page open is this tab's own state, a stack the back
// button walks, so leaving the tab and coming back starts at the listing.
//
// An album page lists the record in the order `POST /dj/queue-block` queues it
// (the controller sorts it), and "Queue album" is that block. Track rows are
// Browse's rows, through RowsTable, so every row action works as it does there,
// ticking included: the panel's shared selection bar (`selectionBar`) sits
// directly above an album's or an artist's Tracks card, as it does on Browse.

import { useEffect, useState, type ReactNode } from 'react';
import { useDebounceValue } from 'usehooks-ts';
import { ArrowLeft, ListPlus, Search } from 'lucide-react';
import { Card, Btn, Seg } from '../../ui';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { EmptyState } from '@/components/ui/empty-state';
import { num } from '../../LibraryTaggingPanel';
import { Thumb } from '../bits';
import { RowsTable } from '../RowsTable';
import { useLibrary } from '../LibraryContext';
import { libraryKeys } from '../queries';
import { useAdminQuery } from '../useAdminQuery';
import { albumMeta, parseAlbumPage, parseArtistPage, parseListing } from '../catalogue';
import {
  ALBUM_SORTS,
  ARTIST_SORTS,
  type AlbumPage,
  type AlbumRow,
  type AlbumSort,
  type ArtistPage,
  type ArtistRow,
  type ArtistSort,
} from '../types';

const PAGE = 48;
const ARTIST_TRACKS_PAGE = 200;

type View = { kind: 'album'; id: string } | { kind: 'artist'; id: string };

const SORT_WORD: Record<string, string> = { recent: 'recently tagged', name: 'name', artist: 'artist', year: 'year', tracks: 'most tracks' };

export default function CatalogueTab({ mode, selectionBar }: {
  mode: 'albums' | 'artists';
  // The shared selection bar (LibraryPanel), rendered right before the list it acts on.
  selectionBar?: ReactNode;
}) {
  const [stack, setStack] = useState<View[]>([]);
  // A tab switch is a fresh start at the listing.
  useEffect(() => { setStack([]); }, [mode]);
  const open = (v: View) => setStack(s => [...s, v]);
  const back = () => setStack(s => s.slice(0, -1));
  const view = stack[stack.length - 1];

  return (
    <>
      {view ? (
        <div>
          <Btn sm onClick={back}><ArrowLeft size={12} /> back</Btn>
        </div>
      ) : null}
      {/* The listing stays mounted under a page, so back keeps its scroll,
          search and page. */}
      <div hidden={!!view}>
        {mode === 'albums' ? <AlbumListing onOpen={open} /> : <ArtistListing onOpen={open} />}
      </div>
      {view?.kind === 'album' ? <AlbumView key={view.id} id={view.id} onOpen={open} selectionBar={selectionBar} /> : null}
      {view?.kind === 'artist' ? <ArtistView key={view.id} id={view.id} onOpen={open} selectionBar={selectionBar} /> : null}
    </>
  );
}

function ListingControls<S extends string>({ q, setQ, sort, setSort, sorts, placeholder }: {
  q: string; setQ: (q: string) => void;
  sort: S; setSort: (s: S) => void;
  sorts: readonly S[];
  placeholder: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <InputGroup className="max-w-sm">
        <InputGroupAddon><Search /></InputGroupAddon>
        <InputGroupInput aria-label={placeholder} placeholder={placeholder} value={q} onChange={e => setQ(e.target.value)} />
      </InputGroup>
      <Seg
        aria-label="Sort"
        value={sort}
        options={sorts.map(s => ({ id: s, label: SORT_WORD[s] ?? s }))}
        onChange={id => setSort(id as S)}
      />
    </div>
  );
}

function Pager({ page, setPage, total }: { page: number; setPage: (fn: (p: number) => number) => void; total: number }) {
  const pages = Math.max(1, Math.ceil(total / PAGE));
  if (total <= PAGE) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-y-2 text-[11px] text-muted">
      <span className="mono-num">{page * PAGE + 1}–{Math.min((page + 1) * PAGE, total)} of {num(total)}</span>
      <span className="flex items-center gap-2">
        <Btn sm disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>‹ prev</Btn>
        <span className="mono-num">page {page + 1} of {pages}</span>
        <Btn sm disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>next ›</Btn>
      </span>
    </div>
  );
}

function AlbumTile({ album, onOpen }: { album: AlbumRow; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-w-0 items-center gap-3 p-2 text-left hover:bg-[var(--overlay)]"
    >
      <Thumb track={{ id: album.coverId, album: album.name ?? undefined }} />
      <span className="min-w-0">
        <span className="block truncate text-[12px] text-ink">{album.name || 'Untitled'}</span>
        <span className="block truncate text-[11px] text-muted">{album.artist || '—'}</span>
        <span className="block truncate text-[10px] text-muted">{albumMeta(album)}</span>
      </span>
    </button>
  );
}

function AlbumListing({ onOpen }: { onOpen: (v: View) => void }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<AlbumSort>('recent');
  const [page, setPage] = useState(0);
  const [debouncedQ] = useDebounceValue(q, 250);
  const term = debouncedQ.trim();
  useEffect(() => { setPage(0); }, [term, sort]);

  const query = useAdminQuery<{ total: number; rows: AlbumRow[] }>({
    key: libraryKeys.albums(term, sort, page),
    path: () => `/library/albums?${new URLSearchParams({ q: term, sort, limit: String(PAGE), offset: String(page * PAGE) })}`,
    toastOnError: true,
    parse: raw => parseListing<AlbumRow>(raw),
  });
  const data = query.data;

  return (
    <div className="grid gap-3">
      <ListingControls q={q} setQ={setQ} sort={sort} setSort={setSort} sorts={ALBUM_SORTS} placeholder="search albums or artists" />
      <Card title="Albums" sub={data ? `${num(data.total)} album${data.total === 1 ? '' : 's'}` : ''} bodyClass="!p-1">
        {data && data.rows.length === 0 ? (
          <EmptyState compact title="No albums match" />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
            {(data?.rows ?? []).map(a => <AlbumTile key={a.id} album={a} onOpen={() => onOpen({ kind: 'album', id: a.id })} />)}
          </div>
        )}
      </Card>
      {data ? <Pager page={page} setPage={setPage} total={data.total} /> : null}
    </div>
  );
}

function ArtistListing({ onOpen }: { onOpen: (v: View) => void }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<ArtistSort>('name');
  const [page, setPage] = useState(0);
  const [debouncedQ] = useDebounceValue(q, 250);
  const term = debouncedQ.trim();
  useEffect(() => { setPage(0); }, [term, sort]);

  const query = useAdminQuery<{ total: number; rows: ArtistRow[] }>({
    key: libraryKeys.artists(term, sort, page),
    path: () => `/library/artists?${new URLSearchParams({ q: term, sort, limit: String(PAGE), offset: String(page * PAGE) })}`,
    toastOnError: true,
    parse: raw => parseListing<ArtistRow>(raw),
  });
  const data = query.data;

  return (
    <div className="grid gap-3">
      <ListingControls q={q} setQ={setQ} sort={sort} setSort={setSort} sorts={ARTIST_SORTS} placeholder="search artists" />
      <Card title="Artists" sub={data ? `${num(data.total)} artist${data.total === 1 ? '' : 's'}` : ''} bodyClass="!p-1">
        {data && data.rows.length === 0 ? (
          <EmptyState compact title="No artists match" />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
            {(data?.rows ?? []).map(a => (
              <button
                key={a.id}
                type="button"
                onClick={() => onOpen({ kind: 'artist', id: a.id })}
                className="flex min-w-0 items-center gap-3 p-2 text-left hover:bg-[var(--overlay)]"
              >
                <Thumb track={{ id: a.coverId ?? '', artist: a.name ?? undefined }} />
                <span className="min-w-0">
                  <span className="block truncate text-[12px] text-ink">{a.name || 'Unknown artist'}</span>
                  <span className="block truncate text-[10px] text-muted">
                    {a.albumCount} album{a.albumCount === 1 ? '' : 's'} · {a.trackCount} track{a.trackCount === 1 ? '' : 's'}
                    {a.genres.length ? ` · ${a.genres.join(', ')}` : ''}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </Card>
      {data ? <Pager page={page} setPage={setPage} total={data.total} /> : null}
    </div>
  );
}

function AlbumView({ id, onOpen, selectionBar }: { id: string; onOpen: (v: View) => void; selectionBar?: ReactNode }) {
  const { queueBlock, queuing } = useLibrary();
  const query = useAdminQuery<AlbumPage>({
    key: libraryKeys.album(id),
    path: `/library/albums/${encodeURIComponent(id)}`,
    toastOnError: true,
    parse: parseAlbumPage,
  });
  const page = query.data;
  if (!page) return <Card title="Album" bodyClass="text-muted italic">{query.isError ? 'Could not load this album.' : 'loading…'}</Card>;
  const { album, rows } = page;
  const first = rows.find(r => !r.blockedBy);

  return (
    <div className="grid gap-3">
      <Card
        title={album.name || 'Untitled'}
        sub={albumMeta(album)}
        right={first ? (
          <Btn sm onClick={() => void queueBlock(first, 'album')} disabled={queuing === first.id} title="Queue the whole album as one block, in its running order">
            <ListPlus size={12} /> queue album
          </Btn>
        ) : undefined}
        bodyClass="flex flex-wrap items-center gap-3"
      >
        <Thumb track={{ id: album.coverId, album: album.name ?? undefined }} />
        <span className="grid gap-0.5 text-[11px]">
          {album.artistId ? (
            <button type="button" className="text-left text-ink hover:underline" onClick={() => onOpen({ kind: 'artist', id: album.artistId! })}>
              {album.artist || 'Unknown artist'}
            </button>
          ) : <span className="text-ink">{album.artist || 'Unknown artist'}</span>}
          {page.genres.length ? <span className="text-muted">{page.genres.join(', ')}</span> : null}
          {page.moods.length ? <span className="text-muted">{page.moods.join(', ')}</span> : null}
        </span>
      </Card>
      {selectionBar}
      <Card title="Tracks" sub={`${rows.length} in running order`} bodyClass="!p-0">
        <RowsTable tab="browse" rows={rows} loading={query.isFetching} />
      </Card>
    </div>
  );
}

function ArtistView({ id, onOpen, selectionBar }: { id: string; onOpen: (v: View) => void; selectionBar?: ReactNode }) {
  const { queueBlock, queuing } = useLibrary();
  const [page, setPage] = useState(0);
  const query = useAdminQuery<ArtistPage>({
    key: libraryKeys.artist(id, page),
    path: () => `/library/artists/${encodeURIComponent(id)}?${new URLSearchParams({ limit: String(ARTIST_TRACKS_PAGE), offset: String(page * ARTIST_TRACKS_PAGE) })}`,
    toastOnError: true,
    parse: parseArtistPage,
  });
  const data = query.data;
  if (!data) return <Card title="Artist" bodyClass="text-muted italic">{query.isError ? 'Could not load this artist.' : 'loading…'}</Card>;
  const { artist, albums, rows, total } = data;
  const first = rows.find(r => !r.blockedBy);
  const pages = Math.max(1, Math.ceil(total / ARTIST_TRACKS_PAGE));

  return (
    <div className="grid gap-3">
      <Card
        title={artist.name || 'Unknown artist'}
        sub={`${artist.albumCount} album${artist.albumCount === 1 ? '' : 's'} · ${num(total)} track${total === 1 ? '' : 's'}`}
        right={first ? (
          <Btn sm onClick={() => void queueBlock(first, 'artist')} disabled={queuing === first.id} title="Queue a run of this artist's tracks as one block">
            <ListPlus size={12} /> queue artist
          </Btn>
        ) : undefined}
        bodyClass="!p-1"
      >
        {albums.length ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
            {albums.map(a => <AlbumTile key={a.id} album={a} onOpen={() => onOpen({ kind: 'album', id: a.id })} />)}
          </div>
        ) : <div className="p-2 text-[11px] text-muted italic">no albums of their own: their tracks are on others&apos;</div>}
      </Card>
      {selectionBar}
      <Card title="Tracks" sub={total > rows.length ? `${page * ARTIST_TRACKS_PAGE + 1}–${page * ARTIST_TRACKS_PAGE + rows.length} of ${num(total)}` : `${num(total)}`} bodyClass="!p-0">
        <RowsTable tab="browse" rows={rows} loading={query.isFetching} />
      </Card>
      {total > ARTIST_TRACKS_PAGE ? (
        <div className="flex items-center justify-end gap-2 text-[11px] text-muted">
          <Btn sm disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>‹ prev</Btn>
          <span className="mono-num">page {page + 1} of {pages}</span>
          <Btn sm disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>next ›</Btn>
        </div>
      ) : null}
    </div>
  );
}
