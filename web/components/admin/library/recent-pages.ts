import type { RecentAlbumHead, RecentPage, Track } from './types';

/**
 * Flattens the loaded pages into one list. An import landing between two
 * pages shifts the server's newest-first list, so a later page can repeat an
 * album an earlier one holds: it is kept once, where it first appeared.
 */
export function mergeRecentPages(pages: RecentPage[]): { rows: Track[]; albums: RecentAlbumHead[] } {
  const seen = new Set<string>();
  const rows: Track[] = [];
  const albums: RecentAlbumHead[] = [];
  for (const p of pages) {
    const at = new Map(p.rows.map((t, i) => [t.id, i]));
    for (const a of p.albums) {
      const start = at.get(a.firstTrackId);
      if (seen.has(a.id) || start == null) continue;
      seen.add(a.id);
      const own = p.rows.slice(start, start + a.trackCount);
      albums.push({ ...a, trackCount: own.length });
      rows.push(...own);
    }
  }
  return { rows, albums };
}

/** "added 29 Nov 2026" for an album header; nothing when the server gave no date. */
export function addedLabel(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `added ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}
