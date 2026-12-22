// Discogs as the original-year fallback (the year facet, original-year-policy.ts).
// Asked only when MusicBrainz has no year for an era-suspect track and the
// operator has set a personal access token (DISCOGS_TOKEN, Settings → Library →
// Enrichment). Discogs groups every pressing of a record under a master, whose
// year is the first release's, which is the year a reissue or compilation hides.
//
// One database search per track: the artist plus the title with its noise
// stripped, as `track` (a release containing that track). The answer is the
// earliest year among the artist's own masters and releases, capped by the
// file's year like MusicBrainz's. Results by any other artist (a "Various"
// compilation) never answer; artist and label results carry no " - " title.
//
// API etiquette (https://www.discogs.com/developers): a descriptive User-Agent,
// the token in the Authorization header (never the URL, which ends up in logs),
// 60 requests a minute authenticated, so requests are spaced like MusicBrainz's.
// The album tag lookup (discogs-tags.ts) sends its requests through the same
// spacing and the same refusal memory (discogsGet), so the two together stay
// under the one limit the token has. When Discogs reports the minute's budget
// spent (X-Discogs-Ratelimit-Remaining: 0, another client on the same token),
// the next request waits out a whole window.

import { fetchWithTimeout } from '../util/fetch-timeout.js';
import { primaryArtist, stripTitleNoise } from './musicbrainz.js';
import { retryWaitMs, yearErrorReason, type OriginalYearOutcome } from './original-year-policy.js';

const API = 'https://api.discogs.com/database/search';
const USER_AGENT = 'subwave/1.0 +https://github.com/perminder-klair/subwave';
const TIMEOUT_MS = 8000;
const MIN_YEAR = 1900;
// Discogs counts requests over a moving 60-second window.
const RATE_WINDOW_MS = 60_000;
let minGapMs = 1100;
let rateWindowMs = RATE_WINDOW_MS;
// Tests only: the spacing between request starts, and the spent-budget hold.
export function setDiscogsMinGapForTests(ms: number, windowMs: number = RATE_WINDOW_MS): void {
  minGapMs = ms;
  rateWindowMs = windowMs;
  holdUntil = 0;
}

export function discogsToken(): string {
  return (process.env.DISCOGS_TOKEN ?? '').trim();
}

let gate: Promise<void> = Promise.resolve();
let lastStart = 0;
let holdUntil = 0;
function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = gate.then(async () => {
    const wait = Math.max(lastStart + minGapMs, holdUntil) - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastStart = Date.now();
    return fn();
  });
  gate = run.then(() => undefined, () => undefined);
  return run;
}

// The minute's budget is spent: the next request waits a whole window.
function noteRateBudget(res: Response): void {
  const left = res.headers.get('x-discogs-ratelimit-remaining');
  if (left != null && /^\s*\d+\s*$/.test(left) && Number(left) <= 0) holdUntil = Date.now() + rateWindowMs;
}

// Artist names as Discogs writes them: "Wendy Rene (2)" disambiguates two
// artists of one name, "Name*" marks a name variation; "The" is dropped on
// both sides, accents are folded, and "&", "+" and the word "and" are one
// joining word, so none of them counts ("Rook & Wren" is "Rook and Wren").
export function artistKey(s: string): string {
  return s
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/\*+$/, '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/(?<![\p{L}\p{N}])and(?![\p{L}\p{N}])/gu, ' ')
    .replace(/[^a-z0-9]/g, '');
}

interface DiscogsResult {
  type?: string;
  title?: string;
  year?: string | number;
}

export function earliestDiscogsYear(results: DiscogsResult[], artist: string, maxYear: number | null): number | null {
  const want = new Set([artistKey(artist), artistKey(primaryArtist(artist))].filter(Boolean));
  const cap = maxYear ?? new Date().getFullYear();
  let earliest: number | null = null;
  for (const r of results) {
    const cut = (r.title ?? '').indexOf(' - ');
    if (cut <= 0 || !want.has(artistKey(r.title!.slice(0, cut)))) continue;
    const y = parseInt(String(r.year ?? ''), 10);
    if (!Number.isFinite(y) || y < MIN_YEAR || y > cap) continue;
    if (earliest == null || y < earliest) earliest = y;
  }
  return earliest;
}

// found / not-found / error, like musicbrainz.lookupOriginalYear. Without a
// token nothing is asked and the answer is not-found. A token Discogs refuses
// (401 or 403: mistyped, revoked) also answers not-found, i.e. "Discogs took
// no part": it is the operator's setting, not a question left unanswered, so
// it must not turn MusicBrainz's settled misses into failures that use up
// their retries. Never throws.
//
// A refused token is remembered for the rest of the process, so every later
// lookup skips Discogs without a request or its 1.1 s throttle gap (a re-ask
// of thousands of misses would otherwise spend an hour on refusals). Lookups
// already queued on the throttle when the refusal lands send nothing either,
// but each still waits out its slot (a one-off few seconds). It is
// keyed on the token's value: a different token is asked again, and saving
// one from the settings clears it (forgetDiscogsRefusal, routes/settings/core).
// The refusal is logged once per refused token.
const REFUSED = new Set([401, 403]);
let refusedToken: string | null = null;
export function forgetDiscogsRefusal(): void { refusedToken = null; }
// The configured token is the one Discogs refused: lookups skip Discogs.
export function discogsRefused(): boolean {
  const token = discogsToken();
  return token !== '' && token === refusedToken;
}
// One GET to the database search, spaced and retried like every Discogs
// request: `skipped` when the token was refused while this waited for its
// slot (no request), `refused` for a 401/403 (remembered, logged once per
// token), else the response after at most one retry of a 429/503. Throws on a
// network error or timeout.
export type DiscogsGet = { skipped: true } | { refused: number } | { res: Response };
export function discogsGet(url: URL, token: string): Promise<DiscogsGet> {
  const get = () => fetchWithTimeout(url, {
    timeoutMs: TIMEOUT_MS,
    bodyDeadline: true,
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', Authorization: `Discogs token=${token}` },
  });
  return throttled(async (): Promise<DiscogsGet> => {
    // Refused while this lookup waited for its slot: no request.
    if (token === refusedToken) return { skipped: true };
    let res = await get();
    noteRateBudget(res);
    const wait = retryWaitMs(res.status, res.headers.get('retry-after'));
    if (wait != null) {
      await new Promise((r) => setTimeout(r, wait));
      // The retry is a request too: the next one keeps a full gap from it.
      lastStart = Date.now();
      res = await get();
      noteRateBudget(res);
    }
    if (REFUSED.has(res.status)) {
      noteRefusal(token, res.status);
      return { refused: res.status };
    }
    return { res };
  });
}

function noteRefusal(token: string, status: number): void {
  if (refusedToken === token) return;
  refusedToken = token;
  console.warn(
    `[discogs] the token was refused (HTTP ${status}): Discogs is skipped from now on, ` +
      'until the token is changed or saved again (Settings → Library → Enrichment)',
  );
}

export async function lookupDiscogsYear(track: {
  title?: string | null;
  artist?: string | null;
  year?: number | null;
}): Promise<OriginalYearOutcome> {
  const token = discogsToken();
  const title = stripTitleNoise((track.title ?? '').trim());
  const artist = (track.artist ?? '').trim();
  if (!token || !title || !artist || token === refusedToken) return { kind: 'not-found' };
  const url = new URL(API);
  url.searchParams.set('artist', primaryArtist(artist));
  url.searchParams.set('track', title);
  url.searchParams.set('per_page', '100');
  try {
    const got = await discogsGet(url, token);
    if ('skipped' in got || 'refused' in got) return { kind: 'not-found' };
    if (!got.res.ok) throw new Error(`Discogs HTTP ${got.res.status}`);
    const body = (await got.res.json()) as { results?: DiscogsResult[] };
    const y = earliestDiscogsYear(Array.isArray(body.results) ? body.results : [], artist, track.year ?? null);
    return y != null ? { kind: 'found', year: y, source: 'discogs' } : { kind: 'not-found', source: 'discogs' };
  } catch (err) {
    return { kind: 'error', reason: yearErrorReason(err), source: 'discogs' };
  }
}
