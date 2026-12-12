// The Discogs album pass of the enrich step (embedding.enrichment.discogsTags,
// opt-in): each album holding a track in the run's scope is asked once, and
// the answer is written to those tracks. See ../discogs-tags.ts for the asking
// and ../discogs-tags-policy.ts for what an answer means and which tracks a
// run takes (discogsTrackInScope). An album fragment (a cut or two of a
// compilation or DJ mix) the album search misses is asked per artist as a
// song, and each artist's tracks take their own record's answer
// (answerDiscogsAlbum, shared with Retag).
//
// Scope: the tracks the run enriches anyway (new rows), never the library the
// station already processed, so turning the source on adds no work to a run;
// the whole library is a --discogs-backfill run's, on request. The album is
// still the unit: it is asked only while none of its tracks carries an answer,
// and a scoped track of an album already answered (a new track of a known
// record) takes the stored answer with no request when that answer is the
// album's (discogs-tags-policy.inheritedDiscogsAnswer): a song-search answer
// is one artist's, so a new track by another act on the same compilation is
// asked as a song of its own instead. The tracks a run takes in are marked
// due before anything is asked, so a failure, an early end or the --limit cut
// leaves them to the next run. With --re-enrich, the albums of the run's own
// tracks are asked again, except under --rescan (discogs-tags-policy
// discogsReAsks, decided by the caller). --limit caps the albums asked.
//
// Rate: every request goes through discogs.ts's one spacing (60 a minute, the
// token's whole budget, shared with the year fallback). The pacer here adds the
// hold after a failure, doubling while failures run on (a 429 starts from a
// minute), and ends the pass after a run of them, so an outage costs a few
// requests, not a walk of the whole library. A failed album writes nothing and
// stays owed; a refused token ends the pass at once (Discogs takes no part
// until the token is changed). The order is new every pass, so an album that
// always fails can never hold the front of the queue.

import * as db from '../library-db.js';
import { lookupDiscogsAlbumTags, lookupDiscogsTrackTags } from '../discogs-tags.js';
import {
  albumIsFragment, albumSearchFor, discogsAlbumKey, discogsSongArtistKey, discogsTrackInScope, inheritedDiscogsAnswer,
  trackSearchFor, type AlbumSearch, type DiscogsVia, type TrackSearch,
} from '../discogs-tags-policy.js';
import { createLastfmPacer, type LastfmPacer } from '../lastfm-pacer.js';
import { reportProgress } from '../tagger-progress.js';
import { shuffle } from '../../util/shuffle.js';
import { logEvent } from './log.js';

export interface DiscogsAlbumJob {
  key: string;
  search: AlbumSearch;
  ids: string[];
  // The album's tracks, for the song fallback.
  tracks: Array<{ id: string; artist: string | null; title: string | null }>;
  // Only part of the album is in the library: a missed album falls back to
  // its songs (discogs-tags-policy.albumIsFragment).
  fragment: boolean;
  // The album search is known to miss (an earlier song-search answer on the
  // album says so): ask only the songs.
  songsOnly: boolean;
}

// `rows` are the tracks the answer is written to; `album` every track of the
// album in the library, which says whether the library holds only a fragment
// of it (a record's size does not depend on which of its tracks are asked).
export function discogsAlbumJob(
  key: string,
  search: AlbumSearch,
  rows: readonly db.DiscogsAlbumRow[],
  album: readonly db.DiscogsAlbumRow[] = rows,
  songsOnly = false,
): DiscogsAlbumJob {
  return {
    songsOnly,
    key,
    search,
    ids: rows.map((r) => r.id),
    tracks: rows.map((r) => ({ id: r.id, artist: r.artist, title: r.title })),
    fragment: albumIsFragment({
      trackCount: album.length, various: search.various, compilation: album.some((r) => r.isCompilation),
    }),
  };
}

// One answer for some tracks, with the search it came from.
export interface DiscogsWrite {
  ids: string[];
  tags: string[];
  ref: string | null;
  via: DiscogsVia;
}

export interface DiscogsAnswer {
  // What to write, each list for its own tracks: only answers (a match or a
  // settled miss), never a failure.
  writes: DiscogsWrite[];
  matched: boolean;
  error: { reason: string; rateLimited: boolean } | null;
  refused: boolean;
  requests: number;
}

// One album's whole question: the album search, then, for a fragment it
// missed, one song search per artist of the fragment. Tracks whose search
// failed get no write and stay owed; a refused token ends it.
export async function answerDiscogsAlbum(job: DiscogsAlbumJob): Promise<DiscogsAnswer> {
  const out: DiscogsAnswer = { writes: [], matched: false, error: null, refused: false, requests: 0 };
  if (!job.songsOnly) {
    const album = await lookupDiscogsAlbumTags(job.search);
    out.requests += album.requests;
    if (album.kind === 'skipped') return { ...out, refused: true };
    if (album.kind === 'error') return { ...out, error: { reason: album.reason, rateLimited: album.rateLimited } };
    if (album.kind === 'found') {
      out.writes.push({ ids: job.ids, tags: album.tags, ref: album.ref, via: 'album' });
      out.matched = true;
      return out;
    }
    if (!job.fragment) {
      out.writes.push({ ids: job.ids, tags: [], ref: null, via: 'album' });
      return out;
    }
  }
  // Per artist of the fragment: one song search, with the first of its tracks.
  const byArtist = new Map<string, { search: TrackSearch; ids: string[] }>();
  const unaskable: string[] = [];
  for (const t of job.tracks) {
    const search = trackSearchFor(t);
    if (!search) { unaskable.push(t.id); continue; }
    const k = discogsSongArtistKey(t);
    const g = byArtist.get(k);
    if (g) g.ids.push(t.id);
    else byArtist.set(k, { search, ids: [t.id] });
  }
  if (unaskable.length) out.writes.push({ ids: unaskable, tags: [], ref: null, via: 'track' });
  for (const g of byArtist.values()) {
    const song = await lookupDiscogsTrackTags(g.search);
    out.requests += song.requests;
    if (song.kind === 'skipped') { out.refused = true; break; }
    if (song.kind === 'error') { out.error ??= { reason: song.reason, rateLimited: song.rateLimited }; continue; }
    if (song.kind === 'found') {
      out.matched = true;
      out.writes.push({ ids: g.ids, tags: song.tags, ref: song.ref, via: 'track' });
    } else {
      out.writes.push({ ids: g.ids, tags: [], ref: null, via: 'track' });
    }
  }
  return out;
}

export interface DiscogsTagScope {
  // Albums to ask, in asking order.
  albums: DiscogsAlbumJob[];
  // Scoped tracks of answered albums that have no answer yet and may take one
  // the album holds (inheritedDiscogsAnswer): copied, no request.
  copies: DiscogsWrite[];
  // Tracks to mark due before asking: every scoped track waiting on a request,
  // --limit's cut included. Empty for a backfill, whose tracks no automatic
  // run takes over.
  due: string[];
}

// Who this pass asks about. Pure over the rows, so the scope can be tested and
// counted without a request. `ids` is the enrich step's scope, which
// discogsTrackInScope narrows to the tracks it enriches this run; `backfill`
// (--discogs-backfill) takes the whole library instead.
export function discogsTagScope(
  rows: readonly db.DiscogsAlbumRow[],
  opts: { reEnrich: boolean; ids: readonly string[]; limit: number; backfill?: boolean; order?: <T>(xs: T[]) => T[] },
): DiscogsTagScope {
  const order = opts.order ?? shuffle;
  const groups = new Map<string, { search: AlbumSearch; rows: db.DiscogsAlbumRow[] }>();
  for (const r of rows) {
    const search = albumSearchFor(r);
    if (!search) continue;
    const key = discogsAlbumKey(r);
    const g = groups.get(key);
    if (g) g.rows.push(r);
    else groups.set(key, { search, rows: [r] });
  }
  const run = { ids: new Set(opts.ids), reEnrich: opts.reEnrich, backfill: opts.backfill === true };
  const first: DiscogsAlbumJob[] = [];
  const rest: DiscogsAlbumJob[] = [];
  const copies: DiscogsTagScope['copies'] = [];
  for (const [key, g] of groups) {
    const scoped = g.rows.filter((r) => discogsTrackInScope(r, run));
    if (!scoped.length) continue;
    const ownRun = scoped.some((r) => run.ids.has(r.id));
    if (opts.reEnrich && ownRun) {
      first.push(discogsAlbumJob(key, g.search, scoped, g.rows));
      continue;
    }
    const owed = scoped.filter((r) => !r.discogsTagsAt);
    if (!owed.length) continue;
    if (!g.rows.some((r) => r.discogsTagsAt)) {
      (ownRun ? first : rest).push(discogsAlbumJob(key, g.search, owed, g.rows));
      continue;
    }
    // A new track of an answered album: the album's answer when there is one,
    // the same artist's song answer otherwise, else asked (only as a song
    // when the album search is known to miss).
    const bySource = new Map<db.DiscogsAlbumRow, string[]>();
    const ask: db.DiscogsAlbumRow[] = [];
    for (const r of owed) {
      const from = inheritedDiscogsAnswer(r, g.rows);
      if (!from) { ask.push(r); continue; }
      const ids = bySource.get(from);
      if (ids) ids.push(r.id);
      else bySource.set(from, [r.id]);
    }
    for (const [from, ids] of bySource) {
      copies.push({ ids, tags: from.discogsTags ?? [], ref: from.discogsRef, via: from.discogsVia ?? 'track' });
    }
    if (ask.length) {
      const songsOnly = g.rows.some((r) => r.discogsTagsAt && r.discogsVia === 'track');
      (ownRun ? first : rest).push(discogsAlbumJob(key, g.search, ask, g.rows, songsOnly));
    }
  }
  const albums = [...order(first), ...order(rest)];
  return {
    albums: opts.limit === Infinity ? albums : albums.slice(0, Math.max(0, opts.limit)),
    copies,
    due: run.backfill ? [] : albums.flatMap((a) => a.ids),
  };
}

export interface DiscogsPassStats {
  // Albums asked this pass (answered or failed), those matched, those failed.
  albums: number;
  matched: number;
  errors: number;
  tracks: number;
  missed: number;
  copied: number;
  requests: number;
  gaveUp: boolean;
  refused: boolean;
}

export async function backfillDiscogsTags(
  scope: DiscogsTagScope,
  pacer: LastfmPacer = createLastfmPacer({ minGapMs: 0, rateLimitBackoffMs: 60_000 }),
): Promise<DiscogsPassStats> {
  const stats: DiscogsPassStats = {
    albums: 0, matched: 0, missed: 0, errors: 0, tracks: 0, copied: 0, requests: 0, gaveUp: false, refused: false,
  };
  db.markDiscogsDue(scope.due);
  for (const c of scope.copies) {
    db.recordDiscogsTags(c.ids, { tags: c.tags, ref: c.ref, via: c.via });
    stats.copied += c.ids.length;
  }
  const total = scope.albums.length;
  if (!total) return stats;
  console.log(`[tag] Discogs: ${total} albums to look up (about ${Math.ceil(total / 60)} min at 60 a minute)`);
  reportProgress({ phase: 'enrich', label: 'Fetching Discogs genres and styles', done: 0, total });
  let lastError = '';
  for (const job of scope.albums) {
    if (!(await pacer.turn())) break;
    const answer = await answerDiscogsAlbum(job);
    stats.requests += answer.requests;
    // Whatever was answered is written, even when a later search of the same
    // album failed or was refused: only the failed tracks stay owed.
    for (const w of answer.writes) {
      db.recordDiscogsTags(w.ids, { tags: w.tags, ref: w.ref, via: w.via });
      stats.tracks += w.ids.length;
    }
    if (answer.refused) {
      stats.refused = true;
      break;
    }
    stats.albums += 1;
    if (answer.error) {
      stats.errors += 1;
      lastError = answer.error.reason;
      pacer.failed(answer.error.rateLimited);
    } else {
      pacer.answered();
      if (answer.matched) stats.matched += 1;
      else stats.missed += 1;
    }
    if (stats.albums % 100 === 0) console.log(`[tag] Discogs ${stats.albums}/${total} albums (${stats.matched} matched)`);
    reportProgress({ phase: 'enrich', label: 'Fetching Discogs genres and styles', done: stats.albums, total });
  }
  stats.gaveUp = pacer.gaveUp;
  logEvent(stats.refused || stats.gaveUp ? 'warning' : 'info', discogsPassSummary(stats, total, lastError));
  return stats;
}

const n = (x: number): string => x.toLocaleString('en-GB');
const count = (x: number, one: string, many = `${one}s`): string => `${n(x)} ${x === 1 ? one : many}`;

// The pass's scope, said before it asks: how many tracks on how many albums,
// and why the rest of the library is not asked. Pure, like the summary.
export function discogsScopeLine(scope: DiscogsTagScope, backfill: boolean): string {
  const tracks = scope.albums.reduce((t, a) => t + a.ids.length, 0);
  return `Discogs genres and styles: ${count(tracks, 'track')} on ${count(scope.albums.length, 'album')} to look up` +
    (backfill ? ' (the whole library, on request)'
      : ' (only tracks enriched this run; the rest of the library is looked up only on request)');
}

// The pass's one event line: what it found, and why albums are left owed when
// it ended early. Pure, so the wording is pinned by discogs-tags.test.ts.
export function discogsPassSummary(stats: DiscogsPassStats, total: number, lastError = ''): string {
  const left = total - stats.matched - stats.missed;
  const found = `Discogs genres and styles: ${n(stats.matched)} of ${count(stats.albums, 'album')} matched` +
    ` (${count(stats.tracks, 'track')} written, ${count(stats.requests, 'request')})`;
  if (stats.refused) {
    return `${found} — Discogs refused the token, so ${count(left, 'album')} ${left === 1 ? 'is' : 'are'} left: ` +
      'check it under Settings → Library → Enrichment (Test token), then run tagging again';
  }
  if (stats.gaveUp) {
    return `${found} — Discogs stopped answering (${lastError || 'no reply'}), so ${count(left, 'album')} ` +
      `${left === 1 ? 'is' : 'are'} left for the next run`;
  }
  if (left > 0) return `${found}, ${n(left)} left for the next run (${count(stats.errors, 'lookup')} failed)`;
  return found;
}
