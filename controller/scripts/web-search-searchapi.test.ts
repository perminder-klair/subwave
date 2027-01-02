// Tests for the SearchApi web-search backend. The parser, the request builder
// and the 200-body verdict are pure and pinned directly; searchapiSearch() and
// searchWeb() run against a stubbed fetch, so nothing reaches SearchApi and the
// key is checked through the real settings + SEARCH_API_KEY resolution,
// including the refusal of a key carrying another provider's prefix. Which key
// fits is pinned in web-search-key-fit with every other provider's. The fixture
// is a recorded engine=google response with its inline images shortened.
// Run: `npm test -- web-search-searchapi`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test, type TestContext } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-searchapi-'));
process.env.STATE_DIR = stateDir;
delete process.env.SEARCH_API_KEY;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
after(() => removeTempDir(stateDir));

const settings = await import('../src/settings.js');
const {
  buildSearchApiRequest, parseSearchApiResponse, searchapiFailure, searchapiSearch,
  isWebSearchProviderError, searchKeyProblem, searchReady, searchWeb,
} = await import('../src/skills/web-search.js');
const { checkCapabilities } = await import('../src/doctor/checks-station.js');
const { SEARCH_PROVIDER_CATALOG } = await import('../src/schemas/settings.js');
await settings.load();

const catalogEntry = () => SEARCH_PROVIDER_CATALOG.find((p) => p.id === 'searchapi');

test('catalogue: the key link is a plain SearchApi page, with no tracking or referral query', () => {
  const entry = catalogEntry();
  assert.ok(entry && 'keyUrl' in entry);
  const url = new URL(entry.keyUrl);
  assert.equal(url.origin, 'https://www.searchapi.io');
  assert.equal(url.search, '', 'no query string on the key link');
  assert.equal(url.hash, '');
  assert.equal(entry.key, 'required');
});

// The hint says what the station gets (Google results, the recency window) in
// the tone of the other keyed hints, and claims nothing the station does not use.
test('catalogue: the hint names Google and the key, and claims nothing the station does not use', () => {
  const hint = catalogEntry()?.hint ?? '';
  assert.match(hint, /Google web results/);
  assert.match(hint, /Needs an API key/);
  assert.match(hint, /caches every search for 30 minutes/);
  assert.doesNotMatch(hint, /source URL/i);
  assert.doesNotMatch(hint, /engines/i);
});

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(here, 'fixtures', name), 'utf8'));

// Stubs fetch for one test, records every outbound call, answers with the
// fixture (or the given body and status), and puts the search settings and
// SEARCH_API_KEY back afterwards.
function stubSearch(t: TestContext, reply?: { status?: number; body?: unknown; delayMs?: number }) {
  const originalSearch = structuredClone(settings.get().search);
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  t.mock.method(globalThis, 'fetch', (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: String(init?.method),
      authorization: new Headers(init?.headers).get('authorization'),
    });
    if (reply?.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
    const body = reply && 'body' in reply ? reply.body : fixture('searchapi-artist.json');
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: reply?.status ?? 200 });
  }) as typeof fetch);
  t.after(async () => {
    delete process.env.SEARCH_API_KEY;
    await settings.update({ search: originalSearch });
  });
  return calls;
}

test('parse: recorded response maps organic results into title and content, five at most', () => {
  const out = parseSearchApiResponse(fixture('searchapi-artist.json'));
  assert.equal(out.answer, '');
  // Eight organic rows recorded; the station reads five.
  assert.equal(out.results.length, 5);
  assert.equal(out.results[1].title, 'Phoebe Bridgers - FLOOD Magazine');
  assert.equal(out.results[1].url, 'https://floodmagazine.com/t/phoebe-bridgers/');
  for (const r of out.results) {
    assert.ok(r.title.length > 0);
    assert.ok(r.content.length > 0 && r.content.length <= 320);
  }
});

// Google's date rides at the end of the snippet, as Google shows it, so the DJ
// can tell this week's news from an old page; a row without one is unchanged.
test('parse: the date is appended as Google shows it, and only when there is one', () => {
  const out = parseSearchApiResponse(fixture('searchapi-artist.json'));
  assert.match(out.results[2].content, / \(Oct 26, 2026\)$/);
  assert.doesNotMatch(out.results[1].content, /\(.*\)$/);
  const dated = parseSearchApiResponse({ organic_results: [{ title: 'T', link: 'https://example.com', snippet: `${'x'.repeat(400)}`, date: '3 days ago' }] });
  // The cap is on the snippet; the date never pushes it off the end.
  assert.equal(dated.results[0].content, `${'x'.repeat(300)} (3 days ago)`);
});

// Some Google results come as a google.com/goto redirect rather than the page
// address. The station reads only title and snippet, so those rows stay, with
// the site standing in for a missing title and no url to mislead a reader.
test('parse: redirect rows keep their title and snippet, take the site as a title when there is none, and carry no url', () => {
  const out = parseSearchApiResponse(fixture('searchapi-artist.json'));
  const [x, flood, still, insta, fader] = out.results;
  assert.ok(x.url && !x.url.includes('google.com/goto'));
  assert.ok(flood.url && !flood.url.includes('google.com/goto'));
  assert.equal(still.url, undefined);
  assert.equal(insta.url, undefined);
  assert.equal(fader.url, undefined);
  // The fifth recorded row has no title: its domain stands in.
  assert.equal(fader.title, 'www.thefader.com');
  for (const r of out.results) assert.doesNotMatch(JSON.stringify(r), /google\.com\/goto/);
  // A row with a page address but no title takes the address as its title.
  const bare = parseSearchApiResponse({ organic_results: [{ link: 'https://example.com/a', snippet: 'text' }] });
  assert.equal(bare.results[0].title, 'https://example.com/a');
  // A redirect with neither title nor domain has nothing to name it, and is dropped.
  const nameless = parseSearchApiResponse({ organic_results: [{ link: 'https://www.google.com/goto?url=x', snippet: 'text' }] });
  assert.deepEqual(nameless.results, []);
});

// engine=google rows carry `favicon` and `thumbnail` as inline base64 images,
// and the side blocks carry more. None of it may reach a prompt.
test('parse: no inline image data reaches the results', () => {
  const raw = readFileSync(join(here, 'fixtures', 'searchapi-artist.json'), 'utf8');
  assert.ok((raw.match(/data:image/g) ?? []).length >= 10, 'the fixture carries the images the live API sends');
  const out = parseSearchApiResponse(JSON.parse(raw));
  assert.equal(out.results.length, 5);
  assert.doesNotMatch(JSON.stringify(out), /data:image|base64/);
  // Also when the images sit in fields the parser is not expecting.
  const odd = parseSearchApiResponse({
    organic_results: [{ title: 'T', link: 'https://example.com', snippet: 'S', favicon: 'data:image/png;base64,AAAA', thumbnail: 'data:image/jpeg;base64,BBBB', images: ['data:image/png;base64,CCCC'] }],
    inline_images: { images: [{ thumbnail: 'data:image/png;base64,DDDD' }] },
  });
  assert.deepEqual(odd.results, [{ title: 'T', content: 'S', url: 'https://example.com' }]);
});

test('parse: collapses whitespace, decodes entities and caps content at 300 chars', () => {
  const out = parseSearchApiResponse({
    organic_results: [{ title: ' Tour\n dates ', snippet: `line one &amp;\n\n  line two ${'x'.repeat(400)}`, link: 'https://example.com' }],
  });
  assert.equal(out.results[0].title, 'Tour dates');
  assert.match(out.results[0].content, /^line one & line two x+$/);
  assert.equal(out.results[0].content.length, 300);
});

test('parse: tolerates malformed input and drops rows with no snippet', () => {
  assert.deepEqual(parseSearchApiResponse(null), { answer: '', results: [] });
  assert.deepEqual(parseSearchApiResponse({ organic_results: 'nope' }), { answer: '', results: [] });
  assert.deepEqual(parseSearchApiResponse({ results: [{ title: 'wrong key', snippet: 'text' }] }), { answer: '', results: [] });
  assert.deepEqual(
    parseSearchApiResponse({ organic_results: [null, 42, { title: 'no text', snippet: '' }, { title: 'no snippet', link: 'https://example.com' }] }),
    { answer: '', results: [] },
  );
});

test('request: GETs engine=google with q and the key as a Bearer, time_period only with a recency, never num', () => {
  const { url, init } = buildSearchApiRequest({ query: 'Phoebe Bridgers', apiKey: ' abc123 ' });
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, 'https://www.searchapi.io/api/v1/search');
  assert.equal(parsed.searchParams.get('engine'), 'google');
  assert.equal(parsed.searchParams.get('q'), 'Phoebe Bridgers');
  assert.deepEqual([...parsed.searchParams.keys()].sort(), ['engine', 'q']);
  assert.equal(init.method, 'GET');
  assert.deepEqual(init.headers, { Accept: 'application/json', Authorization: 'Bearer abc123' });
  for (const [recency, window] of [['day', 'last_day'], ['week', 'last_week'], ['month', 'last_month']] as const) {
    const r = new URL(buildSearchApiRequest({ query: 'q', apiKey: 'k', recency }).url);
    assert.equal(r.searchParams.get('time_period'), window, recency);
    assert.equal(r.searchParams.has('num'), false, recency);
    assert.equal(r.searchParams.has('tbs'), false, recency);
  }
});

// A 200 is not always a result page: SearchApi reports Google finding nothing
// as an `error` string, and any other `error` on a 200 is a failed search.
test('failure verdict: no-results is empty, any other error on a 200 fails, and a shapeless body is malformed', () => {
  assert.equal(searchapiFailure({ organic_results: [] }), null);
  assert.equal(searchapiFailure({ search_metadata: { status: 'Success' } }), null);
  assert.equal(searchapiFailure({ search_metadata: { status: 'Success' }, error: "Google didn't return any results." }), null);
  assert.equal(searchapiFailure({ error: 'Invalid API key.' }), 'SearchApi error: Invalid API key.');
  assert.equal(searchapiFailure({ search_metadata: { status: 'Error' }, error: 'Engine failed to fetch results.' }), 'SearchApi error: Engine failed to fetch results.');
  assert.equal(searchapiFailure({}), 'SearchApi returned malformed JSON');
  assert.equal(searchapiFailure([]), 'SearchApi returned malformed JSON');
  assert.equal(searchapiFailure('text'), 'SearchApi returned malformed JSON');
  assert.equal(searchapiFailure({ search_metadata: { status: 'Queued' } }), 'SearchApi returned malformed JSON');
});

test('searchapiSearch: sends the settings key; no key, HTTP errors and a 200 with an error throw, a no-results 200 is empty', async () => {
  const realFetch = globalThis.fetch;
  const originalSearch = structuredClone(settings.get().search);
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  let reply: { status: number; body: unknown } = { status: 200, body: fixture('searchapi-artist.json') };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), headers: init?.headers as Record<string, string> });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }) as typeof fetch;
  try {
    await assert.rejects(searchapiSearch('Phoebe Bridgers'), /SearchApi API key not configured/);
    assert.equal(calls.length, 0);

    await settings.update({ search: { apiKey: 'searchapi-test-key' } });
    const out = await searchapiSearch('Phoebe Bridgers', 'week');
    assert.equal(out.results.length, 5);
    assert.match(calls[0].url, /^https:\/\/www\.searchapi\.io\/api\/v1\/search\?/);
    assert.equal(new URL(calls[0].url).searchParams.get('time_period'), 'last_week');
    assert.equal(calls[0].headers.Authorization, 'Bearer searchapi-test-key');

    reply = { status: 401, body: { error: 'Invalid API key.' } };
    await assert.rejects(searchapiSearch('Phoebe Bridgers'), /SearchApi HTTP 401/);
    reply = { status: 429, body: { error: 'Too many requests.' } };
    await assert.rejects(searchapiSearch('Phoebe Bridgers'), /SearchApi HTTP 429/);
    reply = { status: 200, body: { search_metadata: { status: 'Error' }, error: 'Engine failed to fetch results.' } };
    await assert.rejects(searchapiSearch('Phoebe Bridgers'), /SearchApi error: Engine failed to fetch results\./);
    reply = { status: 200, body: { error: "Google didn't return any results." } };
    assert.deepEqual(await searchapiSearch('Phoebe Bridgers'), { answer: '', results: [] });
    reply = { status: 200, body: { search_metadata: { status: 'Success' }, search_parameters: { q: 'x' } } };
    assert.deepEqual(await searchapiSearch('Phoebe Bridgers'), { answer: '', results: [] });
    reply = { status: 200, body: {} };
    await assert.rejects(searchapiSearch('Phoebe Bridgers'), /malformed JSON/);
  } finally {
    globalThis.fetch = realFetch;
    await settings.update({ search: originalSearch });
  }
});

test('searchWeb: dispatches to SearchApi, sends the recency as time_period, and two searches at once both get their answer', async (t) => {
  const calls = stubSearch(t);
  await settings.update({ search: { provider: 'searchapi', apiKey: 'searchapi-test-key' } });

  const [a, b] = await Promise.all([
    searchWeb('searchapi dispatch regression one', { recency: 'week' }),
    searchWeb('searchapi dispatch regression two'),
  ]);

  assert.equal(calls.length, 2);
  for (const c of calls) assert.equal(c.method, 'GET');
  const sent = calls.map((c) => new URL(c.url));
  const one = sent.find((u) => u.searchParams.get('q') === 'searchapi dispatch regression one');
  const two = sent.find((u) => u.searchParams.get('q') === 'searchapi dispatch regression two');
  assert.ok(one && two);
  assert.deepEqual([...one.searchParams.keys()].sort(), ['engine', 'q', 'time_period']);
  assert.equal(one.searchParams.get('time_period'), 'last_week');
  assert.deepEqual([...two.searchParams.keys()].sort(), ['engine', 'q']);
  assert.equal(a.results.length, 5);
  assert.equal(b.results.length, 5);
  // What the skill reads: title and content, free of image data and redirects.
  const text = [...a.results, ...b.results].map((r) => `${r.title}: ${r.content}`).join('\n');
  assert.doesNotMatch(text, /data:image|google\.com\/goto/);
});

// A failure reaches the caller as a typed provider error, never as an empty
// result, so the segment director's fallback runs instead of airing silence.
test('searchWeb: a refused key, a 429 and a timeout are typed failures, and nothing is cached for them', async (t) => {
  const originalSearch = structuredClone(settings.get().search);
  t.after(async () => { await settings.update({ search: originalSearch }); });
  await settings.update({ search: { provider: 'searchapi', apiKey: 'searchapi-test-key' } });

  t.mock.method(globalThis, 'fetch', (async () => new Response('{"error":"Invalid API key."}', { status: 401 })) as typeof fetch);
  await assert.rejects(searchWeb(`searchapi typed 401 ${Date.now()}`), (err: unknown) => {
    assert.ok(isWebSearchProviderError(err));
    assert.equal(err.provider, 'searchapi');
    assert.equal(err.reason, 'unavailable');
    assert.match(err.message, /SearchApi HTTP 401/);
    assert.doesNotMatch(err.message, /searchapi-test-key|searchapi\.io\/api/);
    return true;
  });
  t.mock.restoreAll();

  t.mock.method(globalThis, 'fetch', (async () => new Response('{"error":"Too many requests."}', { status: 429 })) as typeof fetch);
  await assert.rejects(searchWeb(`searchapi typed 429 ${Date.now()}`), (err: unknown) => {
    assert.ok(isWebSearchProviderError(err));
    assert.equal(err.reason, 'rate-limit');
    return true;
  });
  t.mock.restoreAll();

  t.mock.method(globalThis, 'fetch', (async (_input: unknown, init?: RequestInit) => {
    await new Promise<void>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
    return new Response('{}');
  }) as typeof fetch);
  const controller = new AbortController();
  const query = `searchapi typed abort ${Date.now()}`;
  const pending = searchWeb(query, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending);
  t.mock.restoreAll();

  // The same query answered now is a fresh request, not a cached failure.
  const calls = stubSearch(t);
  const out = await searchWeb(query);
  assert.equal(calls.length, 1);
  assert.equal(out.results.length, 5);
});

test("another provider's key in the slot is refused before anything is sent", async (t) => {
  const calls = stubSearch(t);
  await settings.update({ search: { provider: 'searchapi', apiKey: 'ock_left.over' } });

  assert.equal(searchReady(), false);
  assert.match(searchKeyProblem() ?? '', /an Outcrawl key, not a SearchApi key/);
  await assert.rejects(searchapiSearch('Phoebe Bridgers'), /an Outcrawl key, not a SearchApi key/);
  await assert.rejects(searchWeb('Phoebe Bridgers'), /an Outcrawl key, not a SearchApi key/);
  assert.equal(calls.length, 0);
});

test('searchReady follows the key in the slot across both key sources', async (t) => {
  const calls = stubSearch(t);
  await settings.update({ search: { provider: 'searchapi', apiKey: '' } });

  assert.equal(searchReady(), false, 'no key anywhere');

  process.env.SEARCH_API_KEY = 'tvly-left-over';
  assert.equal(searchReady(), false, "another provider's key in env");

  process.env.SEARCH_API_KEY = 'searchapi-env-key';
  assert.equal(searchReady(), true);
  await searchapiSearch('Phoebe Bridgers');
  assert.equal(calls[0].authorization, 'Bearer searchapi-env-key');

  await settings.update({ search: { apiKey: 'ss_live_saved' } });
  assert.equal(searchReady(), false, 'a saved SpecStream key shadows the env SearchApi key');

  await settings.update({ search: { apiKey: 'searchapi-saved-key' } });
  assert.equal(searchReady(), true);
});

test('doctor says the key on file is the wrong one, and a missing key stays missing', async (t) => {
  const calls = stubSearch(t);

  await settings.update({ search: { provider: 'searchapi', apiKey: 'tvly-left-over' } });
  const [foreign] = await checkCapabilities(settings.get());
  assert.equal(foreign.status, 'warn');
  assert.equal(foreign.detail, 'searchapi selected but the key on file is a Tavily key, not a SearchApi key');

  await settings.update({ search: { apiKey: '' } });
  const [missing] = await checkCapabilities(settings.get());
  assert.equal(missing.detail, 'searchapi selected but no API key');

  assert.equal(calls.length, 0);
});
