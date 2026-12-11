// Discogs genres and styles for an album: the opt-in crowd tag source that
// stands in for Last.fm's (embedding.enrichment.discogsTags, off by default,
// needs DISCOGS_TOKEN). The rules live in discogs-tags-policy.ts (what a reply
// means, which result is the album) and crowd-tags-policy.ts (how the stored
// list joins Last.fm's for every reader); this module only asks.
//
// One album, at most two searches: the masters first (type=master, the
// record's own styles), then, only when no master is this album, the releases.
// An album fragment the library holds only a cut of (discogs-tags-policy.ts)
// that both miss is asked once more per artist, as a song (`track=`).
// The artist and the album title go in as separate fields (artist,
// release_title), without "&"/"+"/"and" (discogsQueryText), and the answer is
// checked by pickAlbumMatch, never taken on Discogs' relevance alone.
//
// It does not share a request with the original-year fallback (discogs.ts).
// That one asks per SONG (`track=`, the earliest release of the song by its
// artist) because a compilation's songs each have their own year, which the
// album's master never gives; this one asks per ALBUM, because that is where
// Discogs files styles. The two do share the token's limit: every request goes
// through discogsGet's one spacing (60 a minute), its 429 retry and its
// refused-token memory.
//
// Outcomes, kept apart like the year facet's: `found` and `not-found` are
// answers and may be stamped; `error` (a 5xx, a 429 after its retry, a timeout,
// an unreadable reply) stamps nothing; `skipped` (no token, or a refused one)
// means Discogs took no part, and stamps nothing either.

import { discogsGet, discogsRefused, discogsToken } from './discogs.js';
import {
  classifyDiscogsSearch, discogsQueryText, discogsRefOf, discogsTagList, pickAlbumMatch, pickTrackRecord,
  type AlbumSearch, type DiscogsSearchResult, type TrackSearch,
} from './discogs-tags-policy.js';
import { yearErrorReason } from './original-year-policy.js';

const API = 'https://api.discogs.com/database/search';

// The opt-in, a token, and a token Discogs has not refused in this process.
export function discogsTagsEnabled(enrichCfg: { discogsTags?: unknown } | null | undefined): boolean {
  return enrichCfg?.discogsTags === true && discogsToken() !== '' && !discogsRefused();
}

export type DiscogsAlbumOutcome =
  | { kind: 'found'; ref: string; title: string; tags: string[]; requests: number }
  | { kind: 'not-found'; requests: number }
  | { kind: 'error'; reason: string; rateLimited: boolean; requests: number }
  | { kind: 'skipped'; requests: number };

type SearchAnswer =
  | { results: DiscogsSearchResult[] }
  | { stop: DiscogsAlbumOutcome };

// One database search, classified: its results, or the outcome that ends the
// lookup (refused token, error). `requests` is counted by the caller.
async function search(token: string, params: Record<string, string>, requests: number): Promise<SearchAnswer> {
  const url = new URL(API);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const got = await discogsGet(url, token);
  if ('skipped' in got) return { stop: { kind: 'skipped', requests } };
  if ('refused' in got) return { stop: { kind: 'skipped', requests: requests + 1 } };
  const status = got.res.status;
  let body: unknown = null;
  try { body = await got.res.json(); } catch { body = null; }
  const verdict = classifyDiscogsSearch(status, body);
  if (verdict === 'refused') return { stop: { kind: 'skipped', requests: requests + 1 } };
  if (verdict !== 'answer') {
    return {
      stop: {
        kind: 'error',
        reason: verdict === 'rate-limited' ? 'Discogs rate limit (HTTP 429)' : `Discogs HTTP ${status}`,
        rateLimited: verdict === 'rate-limited',
        requests: requests + 1,
      },
    };
  }
  return { results: (body as { results: DiscogsSearchResult[] }).results };
}

function found(hit: DiscogsSearchResult, requests: number): DiscogsAlbumOutcome {
  return { kind: 'found', ref: discogsRefOf(hit), title: String(hit.title ?? ''), tags: discogsTagList(hit), requests };
}

// The album: masters, then releases (pickAlbumMatch).
export async function lookupDiscogsAlbumTags(want: AlbumSearch): Promise<DiscogsAlbumOutcome> {
  const token = discogsToken();
  if (!token) return { kind: 'skipped', requests: 0 };
  let requests = 0;
  try {
    for (const type of ['master', 'release'] as const) {
      const got = await search(token, {
        type, artist: discogsQueryText(want.artist), release_title: discogsQueryText(want.title), per_page: '50',
      }, requests);
      if ('stop' in got) return got.stop;
      requests += 1;
      const hit = pickAlbumMatch(got.results, { ...want });
      // A master search answers only masters, a release search only releases.
      if (hit && hit.type === type) return found(hit, requests);
    }
    return { kind: 'not-found', requests };
  } catch (err) {
    return { kind: 'error', reason: yearErrorReason(err), rateLimited: false, requests };
  }
}

// A song, for an album fragment the album search missed: one search by the
// track's artist and title, answered by the artist's own record of it
// (pickTrackRecord).
export async function lookupDiscogsTrackTags(want: TrackSearch): Promise<DiscogsAlbumOutcome> {
  const token = discogsToken();
  if (!token) return { kind: 'skipped', requests: 0 };
  try {
    const got = await search(token, {
      artist: discogsQueryText(want.artist), track: discogsQueryText(want.title), per_page: '100',
    }, 0);
    if ('stop' in got) return got.stop;
    const hit = pickTrackRecord(got.results, want);
    return hit ? found(hit, 1) : { kind: 'not-found', requests: 1 };
  } catch (err) {
    return { kind: 'error', reason: yearErrorReason(err), rateLimited: false, requests: 0 };
  }
}
