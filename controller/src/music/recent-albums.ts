// Recently added, page by album: the admin Tracks > All list.
//
// Navidrome sorts only ALBUMS by when they were added (getAlbumList2
// type=newest, newest first), so a page is a run of whole albums expanded into
// their songs. A page never cuts an album: an operator who adds a few albums at
// once must see each one complete, in its own track order, under a header
// saying when it arrived. The older `GET /dj/recent?limit=N` (N songs, cut
// mid-album) stays as it is for the Connect catalog and MCP clients;
// `recentAlbumsQuery` says which shape a request asked for.
//
// Paging is by offset into Navidrome's list. An import landing between two
// pages shifts that list, so a later page can repeat the album that ended the
// one before: the web hook skips an album id it already holds. A deletion does
// the opposite: the list shifts up, so the album that would have opened the
// next page lands at the end of one already loaded and is skipped until a
// Refresh, which starts again from the newest page.

export const RECENT_ALBUMS_PAGE = 20;
export const RECENT_ALBUMS_MAX = 50;

export interface RecentAlbumsQuery { size: number; offset: number }

/** null: the request uses the legacy `limit` shape (no `albums` param). */
export function recentAlbumsQuery(q: Record<string, unknown> | undefined): RecentAlbumsQuery | null {
  if (q?.albums == null) return null;
  const size = parseInt(String(q.albums), 10);
  const offset = parseInt(String(q.offset ?? ''), 10);
  return {
    size: Math.min(Math.max(Number.isFinite(size) ? size : RECENT_ALBUMS_PAGE, 1), RECENT_ALBUMS_MAX),
    offset: Number.isFinite(offset) && offset > 0 ? offset : 0,
  };
}

/** The bits of a getAlbumList2 entry the header uses. */
export interface ListedAlbum {
  id: string;
  name?: string | null;
  artist?: string | null;
  year?: number | null;
  created?: string | null;
}

/** One album's header line: the rows from `firstTrackId` on, `trackCount` of them, belong to it. */
export interface RecentAlbumHead {
  id: string;
  name: string | null;
  artist: string | null;
  year: number | null;
  /** When the music server added it (ISO), or null when it does not say. */
  addedAt: string | null;
  trackCount: number;
  firstTrackId: string;
}

export interface RecentAlbumsPage<Row> {
  rows: Row[];
  albums: RecentAlbumHead[];
  /** The offset of the next page, or null once the server's list ran out. */
  nextOffset: number | null;
}

export async function recentAlbumsPage<Song extends { id: string }, Row>(
  { size, offset }: RecentAlbumsQuery,
  deps: {
    listAlbums: (size: number, offset: number) => Promise<ListedAlbum[]>;
    albumSongs: (albumId: string) => Promise<Song[]>;
    /** Bounded fan-out over the albums (mapPool in the route). */
    mapAlbums: <T>(albums: ListedAlbum[], fn: (a: ListedAlbum) => Promise<T>) => Promise<T[]>;
    toRow: (s: Song) => Row;
  },
): Promise<RecentAlbumsPage<Row>> {
  const listed = await deps.listAlbums(size, offset);
  // An album that fails to load, or that holds nothing listable (the station
  // archive), is left out; the page still counts it so the next offset is right.
  const songLists = await deps.mapAlbums(listed, a => deps.albumSongs(a.id).catch(() => [] as Song[]));
  const rows: Row[] = [];
  const albums: RecentAlbumHead[] = [];
  listed.forEach((a, i) => {
    const songs = songLists[i] || [];
    if (!songs.length) return;
    albums.push({
      id: a.id,
      name: a.name ?? null,
      artist: a.artist ?? null,
      year: typeof a.year === 'number' ? a.year : null,
      addedAt: a.created || null,
      trackCount: songs.length,
      firstTrackId: songs[0].id,
    });
    for (const s of songs) rows.push(deps.toRow(s));
  });
  return { rows, albums, nextOffset: listed.length < size ? null : offset + size };
}
