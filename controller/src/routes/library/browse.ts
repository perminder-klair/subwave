import express from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import * as library from '../../music/library.js';
import * as blocklist from '../../music/blocklist.js';
import * as likes from '../../broadcast/likes.js';
import * as db from '../../music/library-db.js';
import * as analyzer from '../../music/analyzer.js';
import * as subsonic from '../../music/subsonic.js';
import * as settings from '../../settings.js';
import { isInstrumental } from '../../music/lyric-vocal.js';
import { soundKnnWidth } from '../../util/similar-tracks.js';
import { genreSuggest } from '../../music/genre-suggest.js';
import { parseList, parseIntSafe } from './params.js';
import { compileSearch } from '../../music/search-query.js';
import { LIKED_SORTS } from '../../schemas/library-download.js';

export const router = express.Router();

// The Browse list's filters, read from its query string. One reading for the
// list and for the Library download of "everything the list shows"
// (routes/library/download.ts), so the two can never disagree on a row.
export function browseFilterFromQuery(q: Record<string, unknown>) {
  const sort = (typeof q.sort === 'string' ? q.sort : 'artist') as
    | 'artist' | 'title' | 'year' | 'taggedAt' | 'bpm' | 'loudness' | 'pace';
  const vocal: 'instrumental' | 'vocal' | null =
    q.vocal === 'instrumental' || q.vocal === 'vocal' ? q.vocal : null;
  // The search box speaks the query language (music/search-query). Text that
  // is not a valid query is searched as plain text, and the reason rides along
  // for the box to show.
  const search = typeof q.q === 'string' && q.q.trim() ? compileSearch(q.q) : null;
  return {
    search,
    opts: {
      moods: parseList(q.moods),
      energy: typeof q.energy === 'string' && q.energy ? q.energy : null,
      genre: typeof q.genre === 'string' && q.genre ? q.genre : null,
      vocal,
      yearFrom: parseIntSafe(q.yearFrom, null),
      yearTo: parseIntSafe(q.yearTo, null),
      query: search?.query ?? null,
      sort,
    },
  };
}

router.get('/library/browse', requireAdmin, async (req, res) => {
  try {
    await library.load();
    const q = req.query || {};
    const limit = parseIntSafe(q.limit, 50);
    const offset = parseIntSafe(q.offset, 0);
    const wantsTempos = q.byBpm === '1' || q.byBpm === 'true';
    const { search, opts } = browseFilterFromQuery(q);

    const result = library.filter({ ...opts, limit, offset });
    // Drop station-archive rows an old tagger may have written into the index (#273).
    const cleanRows = result.rows.filter((row) => !subsonic.isStationArchive(row));
    const removed = result.rows.length - cleanRows.length;
    // Blocked rows stay listed, annotated so the UI can mark and unblock them,
    // and every row says how well liked it is (0 and false when not).
    await likes.load();
    result.rows = likes.annotate(blocklist.annotate(cleanRows));
    result.total = Math.max(0, result.total - removed);
    const stats = library.stats();
    res.json({
      ...result,
      // Set when the search text was not a valid query and ran as plain text.
      queryError: search?.error ? { message: search.error.message, offset: search.error.offset, kind: search.error.kind } : null,
      // The query read back in plain words, for the box to confirm, and the text
      // it was read from, so the box never shows feedback for older keystrokes.
      readsAs: search?.readsAs ?? '',
      searched: typeof q.q === 'string' ? q.q.trim() : '',
      // True while a bulk change is still being re-keyed: the search's answer
      // may be missing tracks, so the box says so and asks again until it is whole.
      reindexing: result.reindexing ?? false,
      moodVocab: settings.moodVocab(),
      stats: {
        total: stats.total,
        byMood: stats.byMood,
        byEnergy: stats.byEnergy,
        byGenre: stats.byGenre,
        // Only when asked for (`byBpm=1`): it is one more pass over the matches
        // on the controller's one thread, and the console's own pages never draw
        // it. Unlike its neighbours, which count the whole library, it follows
        // the request: the tempos of the tracks these filters and this search
        // find, with the search's own tempo term taken out (search-query
        // `anyTempo`), so the histogram behind a BPM range shows what the range
        // narrows.
        ...(wantsTempos && { byBpm: library.bpmHistogram({ ...opts, query: search?.anyTempo ?? null }) }),
        updatedAt: stats.updatedAt,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/library/history', requireAdmin, async (req, res) => {
  try {
    await library.load();
    const limit = Math.min(Math.max(parseIntSafe(req.query?.limit, 50), 1), 200);
    const offset = Math.max(parseIntSafe(req.query?.offset, 0), 0);
    const { total, rows } = db.listPlays({ limit, offset });
    res.json({ total, rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The Liked view's parameters, read from its query string. One reading for
// the list and for the Library download of every liked track
// (routes/library/download.ts), so the two can never disagree on a row or
// its place. The sorts are the download schema's LIKED_SORTS; an unknown sort
// reads as the default, most recent first.
export type LikedSort = typeof LIKED_SORTS[number];
const isLikedSort = (v: unknown): v is LikedSort => (LIKED_SORTS as readonly unknown[]).includes(v);
export function likedViewFromQuery(q: Record<string, unknown>): { sort: LikedSort; q: string } {
  const sort: LikedSort = isLikedSort(q.sort) ? q.sort : 'recent';
  return { sort, q: (typeof q.q === 'string' ? q.q : '').trim().toLowerCase() };
}

// Every row of the Liked view, in its order, paging aside. Needs the library
// and the likes store loaded.
export function likedRows({ sort, q }: { sort: LikedSort; q: string }) {
  const rows = likes.likedSongs().map((entry) => {
    let rec: any = null;
    try { rec = db.getTrack(entry.songId); } catch { /* index unavailable */ }
    const snap = entry.track;
    return {
      id: entry.songId,
      title: rec?.title ?? snap.title ?? null,
      artist: rec?.artist ?? snap.artist ?? null,
      album: rec?.album ?? snap.album ?? null,
      year: rec?.year ?? snap.year ?? null,
      originalYear: rec?.originalYear ?? null,
      originalYearSource: rec?.originalYearSource ?? null,
      isCompilation: rec?.isCompilation ?? null,
      eraUntrusted: rec?.eraUntrusted ?? null,
      genre: rec?.genre ?? snap.genre ?? null,
      duration: snap.duration ?? rec?.durationSec ?? null,
      moods: rec?.moods ?? [],
      energy: rec?.energy ?? null,
      source: rec?.source ?? null,
      taggedAt: rec?.taggedAt ?? null,
      bpm: rec?.bpm ?? null,
      musicalKey: rec?.musicalKey ?? null,
      loudnessLufs: rec?.loudnessLufs ?? null,
      instrumental: isInstrumental(rec),
      explicitStatus: rec?.explicitStatus ?? null,
      likeCount: entry.count,
      likedByOperator: entry.operator,
      lastLikedAt: entry.lastLikedAt,
    };
  });

  // As in Browse: a blocked track still lists, annotated so the row can offer the lift.
  const annotated = blocklist.annotate(
    rows.filter((row) => !subsonic.isStationArchive(row)),
  );

  const matched = q
    ? annotated.filter((r) =>
      `${r.title ?? ''} ${r.artist ?? ''} ${r.album ?? ''}`.toLowerCase().includes(q))
    : annotated;

  const byName = (r: typeof annotated[number]) =>
    `${(r.artist ?? '').toLowerCase()} ${(r.album ?? '').toLowerCase()} ${(r.title ?? '').toLowerCase()}`;
  matched.sort((a, b) => {
    if (sort === 'artist') return byName(a).localeCompare(byName(b));
    // Equal counts tie-break on recency so the order is stable.
    if (sort === 'count' && b.likeCount !== a.likeCount) return b.likeCount - a.likeCount;
    return b.lastLikedAt.localeCompare(a.lastLikedAt);
  });
  return matched;
}

// Liked mode of the admin Library Tracks tab. Sourced from the likes store,
// not library.db: a liked track may never have been tagged.
router.get('/library/liked', requireAdmin, async (req, res) => {
  try {
    await library.load();
    await likes.load();
    const limit = Math.min(Math.max(parseIntSafe(req.query?.limit, 50), 1), 200);
    const offset = Math.max(parseIntSafe(req.query?.offset, 0), 0);
    const matched = likedRows(likedViewFromQuery(req.query ?? {}));
    res.json({ total: matched.length, rows: matched.slice(offset, offset + limit) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Natural-language "sounds like" search: CLAP text embed, KNN over track audio
// vectors. 503 when the capability is missing.
router.get('/library/search-sound', requireAdmin, async (req, res) => {
  const q = (typeof req.query?.q === 'string' ? req.query.q : '').trim();
  if (!q) return res.status(400).json({ error: 'q is required' });
  const limit = Math.min(Math.max(parseIntSafe(req.query?.limit, 30), 1), 60);
  try {
    await library.load();
    // Short deadline: a bulk pass may hold the analyzer's single worker.
    const vecs = await analyzer.embedTexts([q], { timeoutMs: 20_000 });
    if (!vecs || !vecs[0]) {
      return res.status(503).json({
        error: 'sound search unavailable — needs the heavy analyzer (CLAP text tower) and audio-analysed tracks',
      });
    }
    // Wide KNN, capped after the archive filter. Same width rule as /similar-tracks.
    const hits = library.tracksByAudioVector(vecs[0], soundKnnWidth(limit));
    const results = hits
      .filter((t) => !subsonic.isStationArchive(t))
      .slice(0, limit)
      .map((t) => ({
        id: t.id,
        title: t.title ?? null,
        artist: t.artist ?? null,
        album: t.album ?? null,
        year: t.year ?? null,
        originalYear: t.originalYear ?? null,
        originalYearSource: t.originalYearSource ?? null,
        isCompilation: t.isCompilation ?? null,
        eraUntrusted: t.eraUntrusted ?? null,
        genre: t.genre ?? null,
        duration: t.durationSec ?? null,
        moods: t.moods ?? [],
        energy: t.energy ?? null,
        source: t.source ?? null,
        bpm: t.bpm ?? null,
        musicalKey: t.musicalKey ?? null,
        loudnessLufs: t.loudnessLufs ?? null,
        instrumental: isInstrumental(t),
        explicitStatus: t.explicitStatus ?? null,
        similarity: typeof t._similarity === 'number' ? t._similarity : null,
      }));
    await likes.load();
    res.json({ results: likes.annotate(blocklist.annotate(results)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// One track's file (path, format, size, bitrate), read when the operator opens
// its editor: the path is what tells duplicate copies apart.
router.get('/library/track/:id/file', requireAdmin, (req, res) => {
  try {
    const file = db.trackFile(String(req.params.id));
    if (!file) return res.status(404).json({ error: 'this track is not in the library' });
    res.json(file);
  } catch (err) {
    console.error('[library] track file read failed:', err.message);
    res.status(500).json({ error: 'Could not read the track file' });
  }
});

// Distinct genres for the filter dropdown: Navidrome's getGenres() merged with
// the tagged index, cached at the Subsonic layer.
router.get('/library/genres', requireAdmin, async (req, res) => {
  try {
    await library.load();
    const tagged = library.stats().byGenre || {};
    let navidromeGenres: { value: string; songCount?: number }[] = [];
    try { navidromeGenres = await subsonic.getGenres(); } catch {}
    const merged: Record<string, number> = { ...tagged };
    for (const g of navidromeGenres || []) {
      if (!g?.value) continue;
      if (merged[g.value] == null) merged[g.value] = g.songCount || 0;
    }
    const list = Object.entries(merged)
      .map(([value, songCount]) => ({ value, songCount }))
      .sort((a, b) => b.songCount - a.songCount);
    res.json({ genres: list });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Genres by track count plus, per genre, its nearest genres by embedding cosine.
// Answered from the last walk; a changed library is re-read behind the response,
// or before it once that walk is past the max age (music/genre-suggest.ts).
router.get('/library/genres/related', requireAdmin, async (_req, res) => {
  try {
    await library.load();
    res.json(await genreSuggest());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
