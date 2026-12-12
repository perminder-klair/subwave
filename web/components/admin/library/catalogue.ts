// The Library's Albums, Artists and Mixes tabs: their answers normalised for
// the cache, and their words. The routes are routes/library/catalogue.ts and
// mixes.ts; ranking, order and the never-play verdict are all theirs.
//
// An album's or artist's page and the Mixes list hold Tracks, so they cache in
// the `rows` family as { rows, total, ... } (queries.ts libraryKeys): a like
// or a block then patches them as it patches Browse (patchAllRows keeps the
// other fields). The listings hold catalogue rows, not Tracks, and stay out.

import type {
  AlbumPage,
  AlbumRow,
  ArtistPage,
  CatalogueTrack,
  MixesPage,
} from './types';

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});

export function parseAlbumPage(raw: unknown): AlbumPage {
  const o = obj(raw);
  const rows = list<CatalogueTrack>(o.tracks);
  return {
    album: o.album as AlbumRow,
    rows,
    total: rows.length,
    genres: list<string>(o.genres),
    moods: list<string>(o.moods),
  };
}

export function parseArtistPage(raw: unknown): ArtistPage {
  const o = obj(raw);
  const rows = list<CatalogueTrack>(o.tracks);
  return {
    artist: o.artist as ArtistPage['artist'],
    albums: list<AlbumRow>(o.albums),
    rows,
    total: typeof o.total === 'number' ? o.total : rows.length,
  };
}

export function parseMixes(raw: unknown): MixesPage {
  const o = obj(raw);
  const rows = list<MixesPage['rows'][number]>(o.rows);
  return {
    target: o.target as CatalogueTrack,
    analysed: o.analysed === true,
    missing: list<'bpm' | 'key'>(o.missing),
    against: (o.against as MixesPage['against']) ?? null,
    rows,
    total: rows.length,
  };
}

/** The listing's paging: `{ total, rows }`. */
export function parseListing<T>(raw: unknown): { total: number; rows: T[] } {
  const o = obj(raw);
  const rows = list<T>(o.rows);
  return { total: typeof o.total === 'number' ? o.total : rows.length, rows };
}

/** "1997 · 12 tracks · 54 min", leaving out what is unknown. */
export function albumMeta(a: Pick<AlbumRow, 'year' | 'trackCount' | 'durationSec' | 'blockedCount'>): string {
  return [
    a.year ? String(a.year) : null,
    `${a.trackCount} track${a.trackCount === 1 ? '' : 's'}`,
    a.durationSec != null ? `${Math.max(1, Math.round(a.durationSec / 60))} min` : null,
    a.blockedCount ? `${a.blockedCount} never play` : null,
  ].filter(Boolean).join(' · ');
}

/** Five pips, filled to the band: "●●●○○". */
export const fitPips = (fit: number): string => '●'.repeat(Math.max(0, Math.min(5, fit))) + '○'.repeat(5 - Math.max(0, Math.min(5, fit)));

/** What the Mixes tab mixes out of by default: the last track queued, else the
 *  one on air, from GET /state. Null with neither. */
export function defaultMixTarget(state: unknown): { id: string; title: string; artist: string; where: 'queued' | 'on air' } | null {
  const s = obj(state);
  const upcoming = list<Record<string, unknown>>(s.upcoming);
  const pick = (row: Record<string, unknown> | undefined, where: 'queued' | 'on air') => {
    const id = row && typeof row.subsonic_id === 'string' ? row.subsonic_id : '';
    if (!id) return null;
    return { id, title: String(row?.title ?? ''), artist: String(row?.artist ?? ''), where };
  };
  return pick(upcoming[upcoming.length - 1], 'queued') ?? pick(obj(s.current), 'on air');
}

/** Why the target can't be ranked against, in words. */
export function missingText(missing: readonly string[]): string {
  const words = missing.map(m => (m === 'bpm' ? 'a measured tempo' : 'a musical key'));
  return words.length ? `It has no ${words.join(' or ')} yet, so nothing can be ranked against it.` : '';
}
