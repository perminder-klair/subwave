// Tests for the Kagi web-search backend. The parser and request builder are
// pure and pinned directly; kagiSearch() and searchWeb() run against a stubbed
// fetch, so nothing reaches Kagi and the key is checked through the real
// settings + SEARCH_API_KEY resolution. Kagi publishes no key prefix, so the
// slot refuses another provider's known prefix and passes any other format
// (pinned in web-search-key-fit with every other provider's).
// Run: `npm test -- web-search-kagi`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test, type TestContext } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-kagi-'));
process.env.STATE_DIR = stateDir;
delete process.env.SEARCH_API_KEY;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
after(() => removeTempDir(stateDir));

const settings = await import('../src/settings.js');
const {
  buildKagiRequest, parseKagiResponse, kagiSearch,
  searchKeyProblem, searchReady, searchWeb,
} = await import('../src/skills/web-search.js');
const { checkCapabilities } = await import('../src/doctor/checks-station.js');
const { SEARCH_PROVIDER_CATALOG } = await import('../src/schemas/settings.js');
await settings.load();

const catalogEntry = () => SEARCH_PROVIDER_CATALOG.find((p) => p.id === 'kagi');
const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(here, 'fixtures', name), 'utf8'));

test('catalogue: the key link is the plain Kagi API keys page', () => {
  const entry = catalogEntry();
  assert.ok(entry && 'keyUrl' in entry);
  assert.equal(entry.keyUrl, 'https://kagi.com/api/keys');
});

// Stubs fetch for one test, records every outbound call, and puts the search
// settings and SEARCH_API_KEY back afterwards.
function stubSearch(t: TestContext) {
  const originalSearch = structuredClone(settings.get().search);
  const calls: Array<{ url: string; method: string; authorization: string | null; body: string }> = [];
  t.mock.method(globalThis, 'fetch', (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: String(init?.method),
      authorization: new Headers(init?.headers).get('authorization'),
      body: String(init?.body ?? ''),
    });
    return new Response(JSON.stringify(fixture('kagi-search.json')), { status: 200 });
  }) as typeof fetch);
  t.after(async () => {
    delete process.env.SEARCH_API_KEY;
    await settings.update({ search: originalSearch });
  });
  return calls;
}

test('parse: recorded response maps search rows into title and content', () => {
  const out = parseKagiResponse(fixture('kagi-search.json'));
  assert.equal(out.answer, '');
  // The third row has an empty snippet, so it is dropped.
  assert.equal(out.results.length, 3);
  assert.equal(out.results[0].title, 'Phoebe Bridgers - Wikipedia');
  assert.equal(out.results[1].title, 'Phoebe Bridgers - Albums, Songs, and News | Pitchfork');
  assert.equal(out.results[0].url, 'https://en.wikipedia.org/wiki/Phoebe_Bridgers');
  for (const r of out.results) {
    assert.ok(r.title.length > 0);
    assert.ok(r.content.length > 0 && r.content.length <= 300);
  }
});

test('parse: collapses whitespace, decodes entities and caps content at 300 chars', () => {
  const out = parseKagiResponse({
    data: { search: [{ title: ' Tour\n dates ', snippet: `line one &amp;\n\n  line two ${'x'.repeat(400)}`, url: 'https://example.com' }] },
  });
  assert.equal(out.results[0].title, 'Tour dates');
  assert.match(out.results[0].content, /^line one & line two x+$/);
  assert.equal(out.results[0].content.length, 300);
});

test('parse: direct_answer fills the answer slot as a string or a result row', () => {
  assert.equal(parseKagiResponse({ data: { direct_answer: '4' } }).answer, '4');
  assert.equal(parseKagiResponse({ data: { direct_answer: [{ title: '4', snippet: '  the answer  ' }] } }).answer, 'the answer');
  assert.equal(parseKagiResponse({ data: { search: [{ title: 'x', snippet: 'y' }] } }).answer, '');
});

test('parse: tolerates malformed input and drops untitled or empty rows', () => {
  assert.deepEqual(parseKagiResponse(null), { answer: '', results: [] });
  assert.deepEqual(parseKagiResponse({ data: 'nope' }), { answer: '', results: [] });
  assert.deepEqual(parseKagiResponse({ search: [{ title: 'top level', snippet: 'not under data' }] }), { answer: '', results: [] });
  assert.deepEqual(
    parseKagiResponse({ data: { search: [null, 42, { title: 'no text', snippet: '' }, { snippet: 'no title' }] } }),
    { answer: '', results: [] },
  );
});

test('request: POSTs /api/v1/search with query, limit and the key as a Bearer', () => {
  const { url, init } = buildKagiRequest({ query: 'Phoebe Bridgers', apiKey: ' kagi_abc ' });
  assert.equal(url, 'https://kagi.com/api/v1/search');
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json', Authorization: 'Bearer kagi_abc' });
  assert.deepEqual(JSON.parse(String(init.body)), { query: 'Phoebe Bridgers', limit: 5 });
  // Recency maps to the inline lens time_relative.
  const recent = buildKagiRequest({ query: 'q', apiKey: 'k', recency: 'week' });
  assert.deepEqual(JSON.parse(String(recent.init.body)), { query: 'q', limit: 5, lens: { time_relative: 'week' } });
  // The Test key probe asks for one result.
  const probe = buildKagiRequest({ query: 'test', apiKey: 'k', limit: 1 });
  assert.deepEqual(JSON.parse(String(probe.init.body)), { query: 'test', limit: 1 });
});

test('kagiSearch: sends the settings key; no key or HTTP errors throw', async () => {
  const realFetch = globalThis.fetch;
  const originalSearch = structuredClone(settings.get().search);
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let status = 200;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (status !== 200) return new Response('{"error":[{"message":"Unauthorized"}]}', { status });
    return new Response(JSON.stringify(fixture('kagi-search.json')), { status: 200 });
  }) as typeof fetch;
  try {
    await assert.rejects(kagiSearch('Phoebe Bridgers'), /Kagi API key not configured/);
    assert.equal(calls.length, 0);

    await settings.update({ search: { apiKey: 'kagi_test_key' } });
    const out = await kagiSearch('Phoebe Bridgers');
    assert.equal(out.results.length, 3);
    assert.equal(calls[0].url, 'https://kagi.com/api/v1/search');
    assert.equal(new Headers(calls[0].init?.headers).get('authorization'), 'Bearer kagi_test_key');

    status = 401;
    await assert.rejects(kagiSearch('Phoebe Bridgers'), /Kagi HTTP 401/);
    status = 429;
    await assert.rejects(kagiSearch('Phoebe Bridgers'), /Kagi HTTP 429/);
  } finally {
    globalThis.fetch = realFetch;
    await settings.update({ search: originalSearch });
  }
});

test('searchWeb: dispatches to Kagi and sends recency as lens.time_relative', async (t) => {
  const calls = stubSearch(t);
  await settings.update({ search: { provider: 'kagi', apiKey: 'kagi_test_key' } });

  const out = await searchWeb('kagi dispatch regression', { recency: 'week' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://kagi.com/api/v1/search');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].body), {
    query: 'kagi dispatch regression',
    limit: 5,
    lens: { time_relative: 'week' },
  });
  assert.equal(out.results.length, 3);
});

test("another provider's key in the slot is refused before anything is sent", async (t) => {
  const calls = stubSearch(t);
  await settings.update({ search: { provider: 'kagi', apiKey: 'fc-left-over' } });

  assert.equal(searchReady(), false);
  assert.equal(searchKeyProblem(), 'The key on file is a Firecrawl key, not a Kagi key');
  await assert.rejects(kagiSearch('Phoebe Bridgers'), /not a Kagi key/);
  await assert.rejects(searchWeb('Phoebe Bridgers'), /not a Kagi key/);
  assert.equal(calls.length, 0);
});

test('searchReady follows the key in the slot across both key sources', async (t) => {
  const calls = stubSearch(t);
  await settings.update({ search: { provider: 'kagi', apiKey: '' } });

  assert.equal(searchReady(), false, 'no key anywhere');

  process.env.SEARCH_API_KEY = 'tvly-left-over';
  assert.equal(searchReady(), false, "another provider's key in env");

  process.env.SEARCH_API_KEY = 'kagi-env-key';
  assert.equal(searchReady(), true);
  await kagiSearch('Phoebe Bridgers');
  assert.equal(calls[0].authorization, 'Bearer kagi-env-key');

  await settings.update({ search: { apiKey: 'tvly-saved' } });
  assert.equal(searchReady(), false, 'a saved Tavily key shadows the env Kagi key');

  await settings.update({ search: { apiKey: 'kagi-saved-key' } });
  assert.equal(searchReady(), true);
});

test('doctor says the key on file is the wrong one, and a missing key stays missing', async (t) => {
  const calls = stubSearch(t);

  await settings.update({ search: { provider: 'kagi', apiKey: 'tvly-left-over' } });
  const [foreign] = await checkCapabilities(settings.get());
  assert.equal(foreign.status, 'warn');
  assert.equal(foreign.detail, 'kagi selected but the key on file is a Tavily key, not a Kagi key');

  await settings.update({ search: { apiKey: '' } });
  const [missing] = await checkCapabilities(settings.get());
  assert.equal(missing.detail, 'kagi selected but no API key');

  assert.equal(calls.length, 0);
});
