// The original-year facet's rules (#842, #1418): what a MusicBrainz answer
// means for a track, and when a failed lookup may be asked again. Pure; the
// lookup is music/musicbrainz.ts, the write is library-db/tracks.ts
// recordOriginalYearOutcome, and the row is derived in library-db/facets.ts.
//
// Three answers, kept apart because they mean different things:
//   found      a source (MusicBrainz, then Discogs when a token is set) gave
//              a confident original year → stored with its source, facet ok
//   not-found  every source answered and none had a confident match → the track is
//              checked (original_year_checked_at) and the facet is
//              'unmeasurable / not-found'. An observation with a date, not a
//              property of the track (#2681): it expires, and yearDue says when
//   error      the question was never answered (timeout, network, HTTP 5xx or
//              a 503 rate limit) → nothing is stamped on the track, the facet
//              is 'failed' and the lookup is retried on a widening schedule
//
// Folding an error into "not found" (the old behaviour) made a network blip a
// permanent miss: the checked stamp kept every later pass off the track.

// Where a found year came from (tracks.original_year_source). Per-track:
// MusicBrainz is asked first; Discogs only when MusicBrainz has no year and a
// token is set. The album-level release-group lookup writes its own source.
export type YearSource = 'musicbrainz' | 'discogs' | 'musicbrainz-release-group';

// The MusicBrainz release group's first release year. It answers an album's
// original year directly, once per album, even when the album is not an
// era-suspect anthology.
export const RELEASE_GROUP_YEAR_SOURCE: YearSource = 'musicbrainz-release-group';
// A release group that reissued a record one year after its tagged year is
// usually a promo or pre-release date; only a gap of at least this many years
// overrides the tagged year.
export const RELEASE_GROUP_YEAR_MARGIN = 2;

// Per-track years the library walk never overwrites with its album-tag year:
// one a lookup found (either source) or one the operator typed. The walk's
// upsert (library-db/tracks.ts) and an id adoption (id-adoption.ts) both keep
// them; the SQL form is the same list, for the upsert's CASE.
export const KEPT_YEAR_SOURCES: readonly string[] = ['musicbrainz', 'discogs', 'manual', 'musicbrainz-release-group'];
export const SQL_KEPT_YEAR_SOURCES = `(${KEPT_YEAR_SOURCES.map((s) => `'${s}'`).join(', ')})`;
export function yearSourceKept(source: string | null | undefined): boolean {
  return source != null && KEPT_YEAR_SOURCES.includes(source);
}

// Is this release group a compilation? Its first-release-date is then the
// compilation's own date, not any recording's, so it never answers the album.
export function isCompilationReleaseGroup(secondaryTypes: readonly string[] | null | undefined): boolean {
  return (secondaryTypes ?? []).some((t) => String(t).trim().toLowerCase() === 'compilation');
}

// Does a release group's first year apply to this track's tagged year? Needs a
// plausible release year, a tagged year, a non-compilation release group, and
// the release year at least RELEASE_GROUP_YEAR_MARGIN years earlier.
// Stable identity for an album's release-group lookup: the release-group id
// when the server supplied one, else the release MBID, else none.
export function releaseGroupAlbumKey(
  releaseGroupId: string | null | undefined,
  releaseMbid: string | null | undefined,
): string | null {
  const g = String(releaseGroupId ?? '').trim();
  if (g) return `rg:${g}`;
  const r = String(releaseMbid ?? '').trim();
  return r ? `rel:${r}` : null;
}

export function releaseGroupYearApplies(input: {
  firstYear: number | null | undefined;
  taggedYear: number | null | undefined;
  secondaryTypes?: readonly string[] | null;
  margin?: number;
}): boolean {
  const first = Number(input.firstYear);
  const tagged = Number(input.taggedYear);
  if (!Number.isFinite(first) || first < 1900 || first > new Date().getUTCFullYear() + 1) return false;
  if (!Number.isFinite(tagged) || tagged <= 0) return false;
  if (isCompilationReleaseGroup(input.secondaryTypes)) return false;
  return tagged - first >= (input.margin ?? RELEASE_GROUP_YEAR_MARGIN);
}

// `source` is the source that gave this answer (for not-found and error, the
// last host asked; Discogs is asked only after a MusicBrainz miss, so
// `discogs` on a miss means both missed). A Discogs that took no part (no
// token, a refused one) answers not-found with no source, and the combined
// lookup keeps MusicBrainz's answer. The year row records it
// (track_facet_status.source), so a failure names the host that failed.
export type OriginalYearOutcome =
  | { kind: 'found'; year: number; source?: YearSource }
  | { kind: 'not-found'; source?: YearSource }
  | { kind: 'error'; reason: string; source?: YearSource };

// A failed lookup is retried after these delays, measured from the failed
// attempt: the first retry an hour later (a blip), then a day (an outage),
// then a week (a long one). YEAR_MAX_ATTEMPTS counts the first failure plus
// one per delay, so the week-long retry does run; after that many failures the
// track waits out the expiry a not-found answer has (`retryDays`), then starts
// the same schedule again. With expiry off it waits for an explicit run
// (`--facets year --where failed`, `--where all`, or `--re-enrich` over it).
const YEAR_RETRY_DELAYS_MS: readonly number[] = [
  60 * 60_000,
  24 * 60 * 60_000,
  7 * 24 * 60 * 60_000,
];
export const YEAR_MAX_ATTEMPTS = YEAR_RETRY_DELAYS_MS.length + 1;

// May a track whose lookup failed `attempts` times, the last at `lastAt`, be
// asked again automatically at `now`? An unreadable timestamp is not a reason
// to wait forever: the track is due.
export function yearRetryDue(
  attempts: number,
  lastAt: string | null | undefined,
  now: number,
  retryDays = 0,
): boolean {
  if (!Number.isFinite(attempts) || attempts <= 0) return true;
  if (attempts >= YEAR_MAX_ATTEMPTS && !(retryDays > 0)) return false;
  const step = attempts % YEAR_MAX_ATTEMPTS;
  return elapsed(lastAt, step === 0 ? retryDays * DAY_MS : YEAR_RETRY_DELAYS_MS[step - 1], now);
}

const DAY_MS = 24 * 60 * 60_000;

function elapsed(at: string | null | undefined, ms: number, now: number): boolean {
  const t = at ? Date.parse(at) : NaN;
  return !Number.isFinite(t) || now - t >= ms;
}

// The year row's source on a miss stamped before #2288, when a network error
// was stored as "not found" (library-db/year-reasks.ts marks them, once). The
// next answer overwrites it, so each is asked again once, expiry on or off.
export const LEGACY_MISS_SOURCE = 'legacy';

// The most settled answers ('reask' below) the automatic passes ask again in
// one station day, together: thousands can expire at once, and MusicBrainz
// allows one request a second. New tracks and failed lookups are not counted.
export const YEAR_REASKS_PER_DAY = 200;

// A year row (track_facet_status) plus the track's original_year_checked_at.
export interface YearRowFacts {
  status: string;
  version: number;
  attempts: number;
  at?: string | null;
  source?: string | null;
  checkedAt?: string | null;
}

// Why an era-suspect track with no year is owed a lookup, in the order the
// automatic passes ask: never asked, a failure past its delay, then an answer
// that is asked again (expired, legacy, from an older facet version, or a
// failure that had used up its retries).
export type YearDue = 'new' | 'failed' | 'reask';
export const YEAR_DUE_ORDER: readonly YearDue[] = ['new', 'failed', 'reask'];

// The one rule for which lookups are due: the due query (library-db/facets.ts
// yearLookupDueIds) and the planner (acoustics-plan.ts) both ask it. null = not
// owed. A miss's age is the track's checked stamp, never the row's `at`: an
// upgrade or an era verdict that rewrites the row would restart the clock.
export function yearDue(
  row: YearRowFacts | null | undefined,
  o: { now: number; version: number; retryDays?: number },
): YearDue | null {
  if (!row) return 'new';
  const retryDays = o.retryDays ?? 0;
  if (row.status === 'failed') {
    if (row.version < o.version) return 'failed';
    if (!yearRetryDue(row.attempts, row.at, o.now, retryDays)) return null;
    return row.attempts > 0 && row.attempts % YEAR_MAX_ATTEMPTS === 0 ? 'reask' : 'failed';
  }
  if (row.status !== 'unmeasurable') return null;
  if (row.version < o.version || row.source === LEGACY_MISS_SOURCE) return 'reask';
  return retryDays > 0 && elapsed(row.checkedAt, retryDays * DAY_MS, o.now) ? 'reask' : null;
}

// How long to wait before asking a rate-limited request once more, or null
// when the answer is not worth a retry. Only a rate-limit answer (429, or the
// 503 MusicBrainz sends when it is busy) is retried, once, after Retry-After
// (in seconds), capped so one busy server never parks the whole pass.
const RETRY_DEFAULT_MS = 2000;
const RETRY_MAX_MS = 10_000;
export function retryWaitMs(status: number, retryAfter: string | null | undefined): number | null {
  if (status !== 429 && status !== 503) return null;
  const s = retryAfter != null && /^\s*\d+\s*$/.test(retryAfter) ? Number(retryAfter) * 1000 : RETRY_DEFAULT_MS;
  return Math.min(s, RETRY_MAX_MS);
}

// Short, single-line reason for a failed lookup, safe to store and log.
export function yearErrorReason(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  const msg = err instanceof Error ? err.message : String(err ?? 'error');
  return (msg || 'error').replace(/\s+/g, ' ').slice(0, 200);
}
