// All providers return { answer, results: [{ title, content }] } behind a 30-minute memo.
// DDG instant answers may be empty; Tavily/Brave need keys; SearXNG needs a base URL;
// Keenable is keyless, with an optional key that raises its rate limit; Firecrawl,
// Outcrawl, SpecStream and SearchApi need a key. Parallel uses anonymous MCP search.
// Brave supports artist-name queries (#623); searxngEngines pins only these calls (#1353).

import { parallelSearch } from './parallel-search.js';
import { config } from '../config.js';
import * as settings from '../settings.js';
import { fetchWithTimeout } from '../util/fetch-timeout.js';
import { BoundedKeyMap } from '../util/bounded-key-map.js';
import { cleanSnippet, type SearchResponse, type SearchResult } from './search-snippet.js';
import {
  searchKeyFits, searchKeyMismatch, searchKeyRequired, searchProvidersRefusing,
} from './search-key-policy.js';
import { searchObjective } from './search-objective.js';

const TAVILY_ENDPOINT = 'https://api.tavily.com/search';
const DDG_ENDPOINT = 'https://api.duckduckgo.com/';
const BRAVE_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';
const KEENABLE_ENDPOINT = 'https://api.keenable.ai/v1/search';
const FIRECRAWL_ENDPOINT = 'https://api.firecrawl.dev/v2/search';
const OUTCRAWL_ENDPOINT = 'https://api.outcrawl.ai/v1/search';
const SPECSTREAM_ENDPOINT = 'https://api.specstream.ai/v1/web-search';
const SEARCHAPI_ENDPOINT = 'https://www.searchapi.io/api/v1/search';

export type WebSearchFailureReason = 'timeout' | 'rate-limit' | 'captcha' | 'malformed' | 'unavailable';

export class WebSearchProviderError extends Error {
  readonly providerFailure = true;

  constructor(
    readonly provider: string,
    readonly reason: WebSearchFailureReason,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'WebSearchProviderError';
  }
}

export function isWebSearchProviderError(error: unknown): error is WebSearchProviderError {
  return error instanceof WebSearchProviderError || (error as { providerFailure?: unknown })?.providerFailure === true;
}

function typedProviderError(provider: string, error: unknown): WebSearchProviderError {
  if (isWebSearchProviderError(error)) return error;
  const message = error instanceof Error ? error.message : String(error);
  const reason: WebSearchFailureReason = (error as { name?: string })?.name === 'AbortError' || /tim(?:ed? out|eout)|aborted/i.test(message)
    ? 'timeout'
    : /\b429\b|rate.?limit|too many requests/i.test(message)
      ? 'rate-limit'
      : /captcha|challenge|verify you are human/i.test(message)
        ? 'captcha'
        : error instanceof SyntaxError || /invalid json|malformed/i.test(message)
          ? 'malformed'
          : 'unavailable';
  // The provider rides on the error, so the message stays the searcher's own: a
  // key refused before anything is sent reads the same through searchWeb (#2231).
  return new WebSearchProviderError(provider, reason, message, { cause: error });
}

// 30-min TTL cache keyed by provider, recency, objective and query. BOUNDED:
// the request path's identifyRequestedTrack searches on a listener's free-text
// description, so the key space is open-ended. Expired entries go first when the cap is reached, then
// the least recently written.
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_KEYS = 256;
const cache = new BoundedKeyMap<{ val: SearchResponse; at: number }>({
  maxKeys: CACHE_MAX_KEYS,
  isLive: (rec, now) => now - rec.at < CACHE_TTL_MS,
});
// Test seam.
export function searchCacheSize(): number {
  return cache.size;
}

async function memo(
  key: string,
  ttl: number,
  fn: () => Promise<SearchResponse>,
): Promise<SearchResponse> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.val;
  const val = await fn();
  cache.set(key, { val, at: Date.now() });
  return val;
}

// The one key slot every keyed backend reads: the saved settings.search.apiKey,
// else SEARCH_API_KEY from the environment. `source` says which, for the admin.
export function searchKeySlot(): { key: string; source: 'settings' | 'env' | null } {
  const saved = settings.get().search?.apiKey;
  if (saved) return { key: saved, source: 'settings' };
  const env = process.env.SEARCH_API_KEY || config.search.apiKey;
  return env ? { key: env, source: 'env' } : { key: '', source: null };
}

// The sentence for a key on file that `provider` refuses, or null when it
// doesn't (an empty key included). search-key-policy.ts decides.
function keyOnFileRefusal(provider: string, key: string): string | null {
  const mismatch = searchKeyMismatch(provider, key);
  return mismatch && `The key on file is ${mismatch}`;
}

// The slot may hold another provider's key, which is refused here before
// anything is sent (#2223).
export async function tavilySearch(query: string, signal?: AbortSignal): Promise<SearchResponse> {
  const apiKey = searchKeySlot().key;
  if (!apiKey) throw new Error('Tavily API key not configured');
  const refusal = keyOnFileRefusal('tavily', apiKey);
  if (refusal) throw new Error(refusal);
  const res = await fetchWithTimeout(TAVILY_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      query,
      search_depth: 'basic',
      topic: 'general',
      include_answer: true,
      max_results: 5,
    }),
    signal,
    timeoutMs: 30_000,
    bodyDeadline: true,
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const data: any = await res.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || (!Array.isArray(data.results) && typeof data.answer !== 'string')) {
    throw new Error('Tavily returned malformed JSON');
  }
  return {
    answer: String(data.answer || '').trim(),
    results: Array.isArray(data.results)
      ? data.results.map((r: any) => ({
          title: String(r.title || ''),
          content: String(r.content || ''),
          ...(r.url ? { url: String(r.url) } : {}),
        }))
      : [],
  };
}

// DuckDuckGo Instant Answer API. Returns sparse results — useful for well-known
// entities (artists with a Wikipedia infobox, common nouns) and silent for most
// other queries. We map `AbstractText` to the answer slot, and prefer
// `RelatedTopics[*].Text` for sources.
//
// Setting `no_html=1` strips HTML from AbstractText/RelatedTopics; `skip_disambig=1`
// avoids the "did you mean…" disambiguation pages, which never contain useful
// detail. We send a real User-Agent — DDG silently 200s with an empty body
// otherwise.
//
// The deadline matters more here than on the other backends: this is the
// DEFAULT provider (see searchWeb below), and DDG is known to accept a
// connection and then hold it, which without a timeout parks the request on
// undici's ~300s default.
export async function duckduckgoSearch(query: string, signal?: AbortSignal): Promise<SearchResponse> {
  const url = new URL(DDG_ENDPOINT);
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('no_html', '1');
  url.searchParams.set('skip_disambig', '1');
  url.searchParams.set('no_redirect', '1');
  const res = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': 'SUB-WAVE radio controller (https://github.com/perminder-klair/subwave)',
    },
    signal,
    timeoutMs: 30_000,
    bodyDeadline: true,
  });
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const data: any = await res.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('DuckDuckGo returned malformed JSON');
  }
  const answer = String(data.AbstractText || data.Abstract || '').trim();
  const topics = Array.isArray(data.RelatedTopics) ? data.RelatedTopics : [];
  const results: SearchResult[] = [];
  for (const t of topics) {
    if (!t) continue;
    if (Array.isArray(t.Topics)) {
      // Grouped category — flatten one level deep.
      for (const sub of t.Topics) {
        if (sub && typeof sub.Text === 'string' && sub.Text.trim()) {
          results.push({
            title: String(sub.Name || data.Heading || ''),
            content: sub.Text.trim(),
            ...(sub.FirstURL ? { url: String(sub.FirstURL) } : {}),
          });
        }
        if (results.length >= 5) break;
      }
    } else if (typeof t.Text === 'string' && t.Text.trim()) {
      results.push({
        title: String(t.Name || data.Heading || ''),
        content: t.Text.trim(),
        ...(t.FirstURL ? { url: String(t.FirstURL) } : {}),
      });
    }
    if (results.length >= 5) break;
  }
  return { answer, results: results.slice(0, 5) };
}

// SearXNG meta-search backend. Self-hosted, no API key — needs only a
// reachable base URL stored in settings.search.baseUrl. Threads optional
// recency through to SearXNG's time_range param (artist-news callsite
// passes 'week' to bias toward fresh content).
export async function searxngSearch(
  query: string,
  recency?: 'day' | 'week' | 'month',
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const baseUrl = (settings.get().search?.baseUrl || '').trim();
  if (!baseUrl) throw new Error('SearXNG baseUrl not configured');

  const url = buildSearxngUrl({
    baseUrl,
    query,
    recency,
    engines: settings.get().search?.searxngEngines || '',
  });

  const res = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': 'SUB-WAVE radio controller (https://github.com/perminder-klair/subwave)',
    },
    signal,
    timeoutMs: 30_000,
    bodyDeadline: true,
  });
  if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`);
  const data = await res.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('SearXNG returned malformed JSON');
  }
  const shape = data as Record<string, unknown>;
  if (!('results' in shape) && !('answers' in shape) && !('infoboxes' in shape)) {
    throw new Error('SearXNG returned malformed JSON');
  }
  return parseSearxngResponse(data);
}

// Pure URL builder for a SearXNG query. Exported alongside parseSearxngResponse
// so the query shape can be pinned without mocking fetch.
//
// `engines` is the optional operator pin (settings.search.searxngEngines, #1353):
// a comma-separated list of SearXNG `name:` fields, sent as SearXNG's per-request
// `engines=` param so one instance can serve a narrow, deterministic engine set
// to the controller while browser traffic keeps the instance-wide defaults.
// Empty means the param is omitted entirely — the pre-#1353 behaviour.
export function buildSearxngUrl(opts: {
  baseUrl: string;
  query: string;
  recency?: 'day' | 'week' | 'month';
  engines?: string;
}): URL {
  const url = new URL('/search', opts.baseUrl);
  url.searchParams.set('q', opts.query);
  url.searchParams.set('format', 'json');
  if (opts.recency) url.searchParams.set('time_range', opts.recency);
  const engines = (opts.engines || '').trim();
  if (engines) url.searchParams.set('engines', engines);
  return url;
}

// Pure parser for SearXNG's JSON response. Maps the SearXNG shape
// (results[], answers[], infoboxes[]) onto SubWave's SearchResponse contract.
// Exported separately from searxngSearch() so fixture-based tests can pin
// the mapping without mocking fetch. Tolerant of malformed input — any
// shape mismatch yields { answer: '', results: [] }.
export function parseSearxngResponse(data: unknown): SearchResponse {
  if (!data || typeof data !== 'object') return { answer: '', results: [] };
  const d = data as Record<string, unknown>;

  // answer slot: prefer first infobox content, else empty.
  let answer = '';
  const infoboxes = Array.isArray(d.infoboxes) ? d.infoboxes : [];
  if (infoboxes.length > 0 && infoboxes[0] && typeof infoboxes[0] === 'object') {
    const ib = infoboxes[0] as Record<string, unknown>;
    if (typeof ib.content === 'string') answer = ib.content.trim();
  }

  const rawResults = Array.isArray(d.results) ? d.results : [];
  const results: SearchResult[] = [];
  for (const r of rawResults) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const content = typeof rec.content === 'string' ? rec.content.trim().slice(0, 300) : '';
    if (!title || !content) continue;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    results.push({ title, content, ...(url ? { url } : {}) });
    if (results.length >= 10) break;
  }

  return { answer, results };
}

// Brave Search API backend (issue #623). Keyed like Tavily — the key lives in
// settings.search.apiKey with SEARCH_API_KEY as the env fallback, and another
// provider's key left there is refused before anything is sent. Threads
// optional recency through Brave's `freshness` param (pd/pw/pm), and asks for
// undecorated snippets (text_decorations=0) so descriptions arrive as plain
// text instead of <strong>-highlighted HTML.
export async function braveSearch(
  query: string,
  recency?: 'day' | 'week' | 'month',
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const apiKey = searchKeySlot().key;
  if (!apiKey) throw new Error('Brave Search API key not configured');
  const refusal = keyOnFileRefusal('brave', apiKey);
  if (refusal) throw new Error(refusal);

  const url = new URL(BRAVE_ENDPOINT);
  url.searchParams.set('q', query);
  url.searchParams.set('count', '10');
  url.searchParams.set('text_decorations', '0');
  if (recency) {
    url.searchParams.set('freshness', { day: 'pd', week: 'pw', month: 'pm' }[recency]);
  }

  const res = await fetchWithTimeout(url, {
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': apiKey,
    },
    signal,
    timeoutMs: 30_000,
    bodyDeadline: true,
  });
  if (!res.ok) throw new Error(`Brave Search HTTP ${res.status}`);
  const data = await res.json();
  if (!braveShapeFits(data)) throw new Error('Brave Search returned malformed JSON');
  return parseBraveResponse(data);
}

// Brave answers a search with no results as an object with none of web, news
// or infobox (scripts/fixtures/brave-empty.json), and that is an empty result.
// Only a body that isn't an object, or one of those fields present in another
// shape, is malformed.
function braveShapeFits(data: unknown): boolean {
  const object = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  if (!object(data)) return false;
  return (['web', 'news', 'infobox'] as const).every(key => {
    const field = data[key];
    if (field === undefined || field === null) return true;
    if (!object(field)) return false;
    const results = field.results;
    if (results === undefined || results === null) return true;
    // The infobox's results arrive as an object or a one-element array.
    return key === 'infobox' ? typeof results === 'object' : Array.isArray(results);
  });
}

// Pure parser for Brave's web-search JSON. Maps the Brave shape (web.results[],
// news.results[], infobox) onto SubWave's SearchResponse contract. News results
// lead — the artist-news callsite is the whole point of this provider — then
// web results fill the remainder. Exported separately from braveSearch() so
// fixture-based tests can pin the mapping without mocking fetch. Tolerant of
// malformed input — any shape mismatch yields { answer: '', results: [] }.
export function parseBraveResponse(data: unknown): SearchResponse {
  if (!data || typeof data !== 'object') return { answer: '', results: [] };
  const d = data as Record<string, unknown>;
  const sub = (v: unknown, key: string): unknown =>
    v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;

  // answer slot: the infobox's long description when Brave recognises the
  // entity. `infobox.results` has been observed as both an object and a
  // one-element array — accept either.
  const ibRaw = sub(d.infobox, 'results');
  const ib = Array.isArray(ibRaw) ? ibRaw[0] : ibRaw;
  const answer = cleanSnippet(sub(ib, 'long_desc') || sub(ib, 'description'));

  const results: SearchResult[] = [];
  const push = (r: unknown) => {
    if (!r || typeof r !== 'object' || results.length >= 10) return;
    const rec = r as Record<string, unknown>;
    const title = cleanSnippet(rec.title);
    const content = cleanSnippet(rec.description).slice(0, 300);
    if (!title || !content) return;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    results.push({ title, content, ...(url ? { url } : {}) });
  };
  const newsResults = sub(d.news, 'results');
  const webResults = sub(d.web, 'results');
  for (const r of Array.isArray(newsResults) ? newsResults : []) push(r);
  for (const r of Array.isArray(webResults) ? webResults : []) push(r);

  return { answer, results };
}

// Keenable backend. Keyless by default: without a key the call goes to the
// public endpoint, which is free and rate limited per IP. A Keenable key
// (`keen_…`) in the shared settings.search.apiKey / SEARCH_API_KEY slot moves
// it to the keyed endpoint and raises that limit. The slot may still hold a
// Tavily or Brave key from an earlier provider, so only a `keen_` value is
// sent; anything else keeps the call keyless rather than failing it.
export async function keenableSearch(
  query: string,
  recency?: 'day' | 'week' | 'month',
  signal?: AbortSignal,
  objective?: string,
): Promise<SearchResponse> {
  const apiKey = searchKeySlot().key;
  const { url, init } = buildKeenableRequest({ query, apiKey, recency, objective });
  const res = await fetchWithTimeout(url, { ...init, signal, timeoutMs: 30_000, bodyDeadline: true });
  if (!res.ok) throw new Error(`Keenable HTTP ${res.status}`);
  const data = await res.json();
  return parseKeenableResponse(data);
}

// "Is this a Keenable key": the request builder, the admin key probe and
// keenableKeySource all ask it. The rule is search-key-policy.ts's.
export function isKeenableKey(key: string): boolean {
  return searchKeyFits('keenable', key);
}

// Where the key a Keenable search would send comes from, or null when it runs
// keyless. SEARCH_API_KEY being set can't say whose key it is, so GET
// /settings serves this to show a Keenable key that lives only in .env.
export function keenableKeySource(): 'settings' | 'env' | null {
  const { key, source } = searchKeySlot();
  return isKeenableKey(key) ? source : null;
}

// Pure request builder for a Keenable search. Exported alongside
// parseKeenableResponse so endpoint, headers and body can be pinned without
// mocking fetch. `X-Keenable-Title` is required on the keyless endpoint (it
// answers 400 without it) and names the app on both. Recency becomes a
// `published_after` date; pages with no known publish date can still come back.
// An objective (search-objective.ts) rides beside the query once normalised,
// and is left out entirely when empty, so the body is then exactly as before.
export function buildKeenableRequest(opts: {
  query: string;
  apiKey?: string;
  recency?: 'day' | 'week' | 'month';
  objective?: string;
  now?: Date;
}): { url: string; init: RequestInit } {
  const apiKey = (opts.apiKey || '').trim();
  const keyed = isKeenableKey(apiKey);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Keenable-Title': 'subwave',
  };
  if (keyed) headers['X-API-Key'] = apiKey;

  const body: Record<string, unknown> = {
    query: opts.query,
    max_results: 5,
    snippet_max_length: 300,
  };
  if (opts.recency) {
    const days = { day: 1, week: 7, month: 30 }[opts.recency];
    const since = new Date((opts.now ?? new Date()).getTime() - days * 86_400_000);
    body.published_after = since.toISOString().slice(0, 10);
  }
  const objective = searchObjective(opts.objective);
  if (objective) body.objective = objective;

  return {
    url: keyed ? KEENABLE_ENDPOINT : `${KEENABLE_ENDPOINT}/public`,
    init: { method: 'POST', headers, body: JSON.stringify(body) },
  };
}

// Pure parser for Keenable's search JSON (results[] of title/url/snippet/
// description). The page text is in `snippet`; `description` is usually an
// empty string, so the pick is on emptiness, not presence. Snippets keep the
// page's line breaks, so whitespace is collapsed before the 300-char cap the
// other parsers use. There is no answer field. Tolerant of malformed input:
// any shape mismatch yields { answer: '', results: [] }.
export function parseKeenableResponse(data: unknown): SearchResponse {
  if (!data || typeof data !== 'object') return { answer: '', results: [] };
  const raw = (data as Record<string, unknown>).results;

  const text = (v: unknown): string =>
    typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  const results: SearchResult[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const title = text(rec.title);
    const content = (text(rec.snippet) || text(rec.description)).slice(0, 300);
    if (!title || !content) continue;
    results.push({ title, content });
    if (results.length >= 5) break;
  }

  return { answer: '', results };
}

// Firecrawl backend. Keyed via the shared settings.search.apiKey /
// SEARCH_API_KEY slot (same resolution as Tavily and Brave). The slot may still
// hold another provider's key, which must not reach Firecrawl, so anything but
// an `fc-` value is refused here and reads as not ready in searchReady(). Threads
// optional recency through Firecrawl's `tbs` param (qdr:d/w/m).
export async function firecrawlSearch(
  query: string,
  recency?: 'day' | 'week' | 'month',
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const apiKey = searchKeySlot().key;
  if (!apiKey) throw new Error('Firecrawl API key not configured');
  const refusal = keyOnFileRefusal('firecrawl', apiKey);
  if (refusal) throw new Error(refusal);
  const { url, init } = buildFirecrawlRequest({ query, apiKey, recency });
  const res = await fetchWithTimeout(url, { ...init, signal, timeoutMs: 30_000, bodyDeadline: true });
  if (!res.ok) throw new Error(`Firecrawl HTTP ${res.status}`);
  const data: any = await res.json();
  // A 200 can carry {success:false,error}, which is a failed search, not an empty one.
  if (!Array.isArray(data?.data?.web)) throw new Error('Firecrawl returned malformed JSON');
  return parseFirecrawlResponse(data);
}

// "Is this a Firecrawl key", with the rule in search-key-policy.ts. It matches
// Firecrawl's own CLI, which refuses any cloud key without the prefix. Their API
// still accepts a legacy key as a bare UUID, but that key also works as `fc-` +
// the UUID without its dashes, so nothing valid is locked out.
export function isFirecrawlKey(key: string): boolean {
  return searchKeyFits('firecrawl', key);
}

// Where the key a Firecrawl search would send comes from, or null when the slot
// holds none or holds another provider's. GET /settings serves this because the
// admin only sees a redacted key, and can't tell whose it is.
export function firecrawlKeySource(): 'settings' | 'env' | null {
  const { key, source } = searchKeySlot();
  return isFirecrawlKey(key) ? source : null;
}

// Why the selected provider refuses the key on file, or null when it doesn't.
// No key at all is null too: that one keeps its own "set a key" wording, which
// can't fix this state, because a saved key shadows SEARCH_API_KEY. Only a
// provider that needs a key has a problem: Keenable runs keyless instead.
export function searchKeyProblem(): string | null {
  const provider = settings.get().search?.provider || 'duckduckgo';
  if (!searchKeyRequired(provider)) return null;
  return keyOnFileRefusal(provider, searchKeySlot().key);
}

// The keyed providers that would refuse the key on file. GET /settings serves
// it because the admin only sees a redacted key, and the provider dropdown can
// change before a save.
export function searchKeyRefusedBy(): string[] {
  return searchProvidersRefusing(searchKeySlot().key);
}

// Pure request builder for a Firecrawl search, exported so endpoint, headers
// and body can be pinned without mocking fetch.
export function buildFirecrawlRequest(opts: {
  query: string;
  apiKey: string;
  recency?: 'day' | 'week' | 'month';
}): { url: string; init: RequestInit } {
  const body: Record<string, unknown> = { query: opts.query, limit: 5 };
  if (opts.recency) body.tbs = { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m' }[opts.recency];
  return {
    url: FIRECRAWL_ENDPOINT,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.apiKey.trim()}` },
      body: JSON.stringify(body),
    },
  };
}

// Pure parser for Firecrawl's search JSON (data.web[] of url/title/
// description). Descriptions can carry HTML entities, so they go through the
// same cleanup as Brave's, then whitespace is collapsed before the 300-char
// cap. There is no answer field. Any shape mismatch yields { answer: '', results: [] }.
export function parseFirecrawlResponse(data: unknown): SearchResponse {
  if (!data || typeof data !== 'object') return { answer: '', results: [] };
  const inner = (data as Record<string, unknown>).data;
  const raw = inner && typeof inner === 'object' ? (inner as Record<string, unknown>).web : undefined;

  const text = (v: unknown): string => cleanSnippet(v).replace(/\s+/g, ' ').trim();
  const results: SearchResult[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const title = text(rec.title);
    const content = text(rec.description).slice(0, 300);
    if (!title || !content) continue;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    results.push({ title, content, ...(url ? { url } : {}) });
    if (results.length >= 5) break;
  }

  return { answer: '', results };
}

// Outcrawl backend. Keyed via the shared settings.search.apiKey /
// SEARCH_API_KEY slot, like Firecrawl. The slot may still hold another
// provider's key, which must not reach Outcrawl, so anything but an `ock_`
// value is refused here and reads as not ready in searchReady(). Outcrawl's
// search takes no time window, so recency is not sent.
export async function outcrawlSearch(query: string, signal?: AbortSignal): Promise<SearchResponse> {
  const apiKey = searchKeySlot().key;
  if (!apiKey) throw new Error('Outcrawl API key not configured');
  const refusal = keyOnFileRefusal('outcrawl', apiKey);
  if (refusal) throw new Error(refusal);
  const { url, init } = buildOutcrawlRequest({ query, apiKey });
  const res = await fetchWithTimeout(url, { ...init, signal, timeoutMs: 30_000, bodyDeadline: true });
  if (!res.ok) throw new Error(`Outcrawl HTTP ${res.status}`);
  const data = await res.json();
  return parseOutcrawlResponse(data);
}

// Pure request builder for an Outcrawl search, exported so endpoint, headers
// and body can be pinned without mocking fetch. Keys are `ock_<keyId>.<secret>`
// (search-key-policy.ts holds the rule). A search asks for 5 results; the admin
// "Test key" probe asks for 1, because Outcrawl charges per result returned.
export function buildOutcrawlRequest(opts: {
  query: string;
  apiKey: string;
  limit?: number;
}): { url: string; init: RequestInit } {
  return {
    url: OUTCRAWL_ENDPOINT,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.apiKey.trim()}` },
      body: JSON.stringify({ query: opts.query, limit: opts.limit ?? 5 }),
    },
  };
}

// Pure parser for Outcrawl's search JSON (hits[] of url/title/snippet/rank).
// Snippets go through the same cleanup as Brave's and Firecrawl's, then
// whitespace is collapsed before the 300-char cap. There is no answer field.
// Any shape mismatch yields { answer: '', results: [] }.
export function parseOutcrawlResponse(data: unknown): SearchResponse {
  if (!data || typeof data !== 'object') return { answer: '', results: [] };
  const raw = (data as Record<string, unknown>).hits;

  const text = (v: unknown): string => cleanSnippet(v).replace(/\s+/g, ' ').trim();
  const results: SearchResult[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const title = text(rec.title);
    const content = text(rec.snippet).slice(0, 300);
    if (!title || !content) continue;
    results.push({ title, content });
    if (results.length >= 5) break;
  }

  return { answer: '', results };
}

// SpecStream backend. Keyed via the shared settings.search.apiKey /
// SEARCH_API_KEY slot, like Outcrawl. Anything but an `ss_` key is refused
// here and reads as not ready in searchReady(). recency is not sent:
// /v1/web-search takes no time-window parameter, only after:/before: date
// operators written into the query itself, and rewriting the caller's query
// would change what it asked for.
export async function specstreamSearch(query: string, signal?: AbortSignal): Promise<SearchResponse> {
  const apiKey = searchKeySlot().key;
  if (!apiKey) throw new Error('SpecStream API key not configured');
  const refusal = keyOnFileRefusal('specstream', apiKey);
  if (refusal) throw new Error(refusal);
  const { url, init } = buildSpecStreamRequest({ query, apiKey });
  const res = await fetchWithTimeout(url, { ...init, signal, timeoutMs: 30_000, bodyDeadline: true });
  if (!res.ok) throw new Error(`SpecStream HTTP ${res.status}`);
  const data = await res.json();
  return parseSpecStreamResponse(data);
}

// Pure request builder for a SpecStream search, exported so endpoint, headers
// and query can be pinned without mocking fetch. Keys are `ss_live_…` or
// `ss_test_…` (search-key-policy.ts holds the rule). speed=fast returns the
// ranked results with their snippets and no generated answer. A search asks for
// 5 results; the admin "Test key" probe asks for 1.
export function buildSpecStreamRequest(opts: {
  query: string;
  apiKey: string;
  limit?: number;
}): { url: string; init: RequestInit } {
  const url = new URL(SPECSTREAM_ENDPOINT);
  url.searchParams.set('q', opts.query);
  url.searchParams.set('num', String(opts.limit ?? 5));
  url.searchParams.set('speed', 'fast');
  return {
    url: url.toString(),
    init: {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${opts.apiKey.trim()}` },
    },
  };
}

// Pure parser for SpecStream's search JSON (data.sources[] of url/title/
// snippet). Snippets go through the same cleanup as Outcrawl's, then whitespace
// is collapsed before the 300-char cap. speed=fast has no answer. Any shape
// mismatch yields { answer: '', results: [] }.
export function parseSpecStreamResponse(data: unknown): SearchResponse {
  if (!data || typeof data !== 'object') return { answer: '', results: [] };
  const inner = (data as Record<string, unknown>).data;
  const raw = inner && typeof inner === 'object' ? (inner as Record<string, unknown>).sources : undefined;

  const text = (v: unknown): string => cleanSnippet(v).replace(/\s+/g, ' ').trim();
  const results: SearchResult[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const title = text(rec.title);
    const content = text(rec.snippet).slice(0, 300);
    if (!title || !content) continue;
    results.push({ title, content });
    if (results.length >= 5) break;
  }

  return { answer: '', results };
}

// SearchApi backend: Google web results through SearchApi's REST API. Keyed via
// the shared settings.search.apiKey / SEARCH_API_KEY slot, like Tavily and
// Brave: SearchApi publishes no key prefix, so only a key carrying another
// provider's known prefix is refused here (search-key-policy.ts), and it then
// reads as not ready in searchReady(). Threads optional recency through
// Google's `time_period` window (last_day / last_week / last_month).
//
// A 200 is not always a result page. SearchApi answers a search Google found
// nothing for with `error: "Google didn't return any results."` and no
// `organic_results`, which is an empty result; any other `error` on a 200 (a
// refused parameter, an engine failure) is a failed search and throws, so the
// caller's fallback runs instead of airing silence as "nothing found".
export async function searchapiSearch(
  query: string,
  recency?: 'day' | 'week' | 'month',
  signal?: AbortSignal,
): Promise<SearchResponse> {
  const apiKey = searchKeySlot().key;
  if (!apiKey) throw new Error('SearchApi API key not configured');
  const refusal = keyOnFileRefusal('searchapi', apiKey);
  if (refusal) throw new Error(refusal);
  const { url, init } = buildSearchApiRequest({ query, apiKey, recency });
  const res = await fetchWithTimeout(url, { ...init, signal, timeoutMs: 30_000, bodyDeadline: true });
  if (!res.ok) throw new Error(`SearchApi HTTP ${res.status}`);
  const data = await res.json();
  const failure = searchapiFailure(data);
  if (failure) throw new Error(failure);
  return parseSearchApiResponse(data);
}

// Pure request builder for a SearchApi search, exported so endpoint, headers
// and query can be pinned without mocking fetch. `engine=google` names the
// Google web search; `num` is not sent, because Google phased that parameter
// out and one page is up to 10 results, trimmed to 5 in the parser. Recency
// maps onto `time_period`, Google's own time window.
export function buildSearchApiRequest(opts: {
  query: string;
  apiKey: string;
  recency?: 'day' | 'week' | 'month';
}): { url: string; init: RequestInit } {
  const url = new URL(SEARCHAPI_ENDPOINT);
  url.searchParams.set('engine', 'google');
  url.searchParams.set('q', opts.query);
  if (opts.recency) {
    url.searchParams.set('time_period', { day: 'last_day', week: 'last_week', month: 'last_month' }[opts.recency]);
  }
  return {
    url: url.toString(),
    init: {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${opts.apiKey.trim()}` },
    },
  };
}

// The sentence SearchApi puts in `error` on a 200 when Google found nothing.
const SEARCHAPI_NO_RESULTS = /didn't return any results/i;

// Why a 200 body is a failed search, or null when it is a result page or an
// empty one. Exported for the doctor's live probe and the tests. A body that
// is not an object, or an object with neither `organic_results`, the no-results
// `error` nor a `search_metadata.status` of Success, is malformed: the parser
// would read it as empty, and an empty answer is never a failure's disguise.
export function searchapiFailure(data: unknown): string | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'SearchApi returned malformed JSON';
  const d = data as Record<string, unknown>;
  const error = typeof d.error === 'string' ? d.error.trim() : '';
  if (error && !SEARCHAPI_NO_RESULTS.test(error)) return `SearchApi error: ${error}`;
  if (error || Array.isArray(d.organic_results)) return null;
  const meta = d.search_metadata;
  const status = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).status : undefined;
  return status === 'Success' ? null : 'SearchApi returned malformed JSON';
}

// Pure parser for SearchApi's Google JSON (organic_results[] of title/link/
// domain/snippet/date). Only those text fields are read: the rows also carry
// `favicon` and `thumbnail` as inline base64 images, and side blocks (inline
// images, videos, "people also ask") carry more, none of which belongs in a
// prompt. Snippets go through the same cleanup as Brave's, then whitespace is
// collapsed before the 300-char cap, and Google's date, when it shows one, is
// appended as written ("3 days ago", "Oct 26, 2026") so the DJ can tell this
// week's news from last year's. A row with a snippet but no title takes its
// site as the title. `url` is the page's own address; some Google results come
// as a `google.com/goto` redirect instead, and those rows carry no `url`, since
// the station reads only the title and snippet. There is no answer field. Any
// shape mismatch yields { answer: '', results: [] }.
export function parseSearchApiResponse(data: unknown): SearchResponse {
  if (!data || typeof data !== 'object') return { answer: '', results: [] };
  const raw = (data as Record<string, unknown>).organic_results;

  const text = (v: unknown): string => cleanSnippet(v).replace(/\s+/g, ' ').trim();
  const results: SearchResult[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as Record<string, unknown>;
    const link = typeof rec.link === 'string' ? rec.link.trim() : '';
    const redirect = /^https?:\/\/(?:www\.)?google\.[a-z.]+\/goto\b/i.test(link);
    const site = text(rec.domain);
    const title = text(rec.title) || (redirect ? site : link);
    const snippet = text(rec.snippet).slice(0, 300);
    if (!title || !snippet) continue;
    const date = text(rec.date);
    const content = date ? `${snippet} (${date})` : snippet;
    results.push({ title, content, ...(link && !redirect ? { url: link } : {}) });
    if (results.length >= 5) break;
  }

  return { answer: '', results };
}

// Provider dispatcher — reads the active provider from live settings on every
// call so admin-UI changes take effect immediately. Wraps the backend in a
// 30-min memo. Cache key includes the provider, recency and objective so two
// callsites with different backends or hints don't share results. The
// objective (search-objective.ts) reaches Keenable only; every other backend
// is called exactly as without one.
export async function searchWeb(
  query: string,
  opts?: { recency?: 'day' | 'week' | 'month'; signal?: AbortSignal; objective?: string },
): Promise<SearchResponse> {
  const provider = settings.get().search?.provider || 'duckduckgo';
  const recency = opts?.recency;
  const objective = searchObjective(opts?.objective);
  // JSON, not a ':' join: an objective is free text and may hold the separator.
  const key = JSON.stringify([provider, recency || '', objective || '', query.toLowerCase()]);
  try {
    return await memo(key, CACHE_TTL_MS, () => {
      if (provider === 'searxng') return searxngSearch(query, recency, opts?.signal);
      if (provider === 'tavily') return tavilySearch(query, opts?.signal);
      if (provider === 'brave') return braveSearch(query, recency, opts?.signal);
      if (provider === 'keenable') return keenableSearch(query, recency, opts?.signal, objective);
      if (provider === 'parallel') return parallelSearch(query, recency);
      if (provider === 'firecrawl') return firecrawlSearch(query, recency, opts?.signal);
      if (provider === 'outcrawl') return outcrawlSearch(query, opts?.signal);
      if (provider === 'specstream') return specstreamSearch(query, opts?.signal);
      if (provider === 'searchapi') return searchapiSearch(query, recency, opts?.signal);
      return duckduckgoSearch(query, opts?.signal);
    });
  } catch (error) {
    if (opts?.signal?.aborted) throw error;
    throw typedProviderError(provider, error);
  }
}

// True when the active search provider is usable right now.
//   duckduckgo:   always ready (no key, no URL)
//   parallel:     always ready (anonymous MCP; no shared key is sent)
//   keenable:     always ready (keyless; a key only raises the rate limit)
//   tavily/brave: needs settings.search.apiKey, or SEARCH_API_KEY env, that
//                 isn't another provider's (search-key-policy.ts)
//   firecrawl:    the same, and it has to be an fc- key
//   outcrawl:     the same, and it has to be an ock_ key
//   specstream:   the same, and it has to be an ss_ key
//   searchapi:    as tavily/brave (SearchApi publishes no key prefix)
//   searxng:      needs settings.search.baseUrl (no env fallback by design)
export function searchReady(): boolean {
  const s = settings.get().search;
  const provider = s?.provider || 'duckduckgo';
  if (provider === 'duckduckgo' || provider === 'keenable' || provider === 'parallel') return true;
  if (provider === 'searxng') return !!(s?.baseUrl && s.baseUrl.trim());
  // tavily / brave / firecrawl / outcrawl / specstream / searchapi (and any future keyed provider)
  return searchKeyFits(provider, searchKeySlot().key);
}
