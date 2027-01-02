// The optional search objective (#2553): code-written, Keenable-only.
// - searchObjective() trims, folds whitespace, caps at 1,000 code points and
//   drops a blank value;
// - buildKeenableRequest() sends it beside the query, and a blank one leaves
//   the body exactly as before;
// - searchWeb() hands it to Keenable and keys its cache on it;
// - every other fetch-based provider sends a byte-identical request with or
//   without one (Parallel's dispatcher branch takes no objective at all);
// - the built-in web-search and now-playing-dig tools write it from the
//   library's artist/title, and a custom (agent-written) query goes without.
// The request agent's fixed objective is pinned in request-search-objective.test.ts.
// Run: `npm test -- web-search-objective`.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-search-objective-'));
process.env.STATE_DIR = stateDir;
delete process.env.SEARCH_API_KEY;
after(() => removeTempDir(stateDir));

const settings = await import('../src/settings.js');
const { buildKeenableRequest, searchWeb } = await import('../src/skills/web-search.js');
const { searchObjective, SEARCH_OBJECTIVE_MAX } = await import('../src/skills/search-objective.js');
const webSearchTool = (await import('../src/skills/builtins/web-search/tool.mjs')).default;
const nowPlayingDig = (await import('../src/skills/builtins/now-playing-dig/tool.mjs')).default;
await settings.load();

const urlOf = (input: string | URL | Request) =>
  input instanceof Request ? input.url : String(input);

test('searchObjective: trims, folds line breaks, and drops blank or non-string values', () => {
  assert.equal(searchObjective('  Find news.\n\n  About a band.\t'), 'Find news. About a band.');
  for (const blank of [undefined, null, '', '   ', '\n\t', 42, {}]) {
    assert.equal(searchObjective(blank), undefined, `blank: ${JSON.stringify(blank)}`);
  }
});

test('searchObjective: caps at 1,000 code points, never splitting one', () => {
  assert.equal(SEARCH_OBJECTIVE_MAX, 1000);
  const exact = 'a'.repeat(1000);
  assert.equal(searchObjective(exact), exact);
  // Astral characters are two UTF-16 units each; the cap counts code points.
  const long = '🎵'.repeat(1200);
  const capped = searchObjective(long)!;
  assert.equal(Array.from(capped).length, 1000);
  assert.equal(capped, '🎵'.repeat(1000));
});

test('buildKeenableRequest: an objective rides beside the query, normalised', () => {
  const body = (objective?: string) =>
    JSON.parse(String(buildKeenableRequest({ query: 'Sabrina Carpenter', objective }).init.body));
  assert.equal(body('  Find recent news\nabout her.  ').objective, 'Find recent news about her.');
  assert.equal(body('x'.repeat(1500)).objective.length, 1000);
});

test('buildKeenableRequest: no, empty or blank objective leaves the request exactly as before', () => {
  const now = new Date('2026-10-13T12:00:00Z');
  const before = buildKeenableRequest({ query: 'q', recency: 'week', now });
  for (const objective of [undefined, '', '   \n ']) {
    const after = buildKeenableRequest({ query: 'q', recency: 'week', now, objective });
    assert.deepEqual(after, before);
    assert.equal('objective' in JSON.parse(String(after.init.body)), false);
  }
});

test('searchWeb: Keenable receives the objective, and the cache keys on it', async (t) => {
  await settings.update({ search: { provider: 'keenable', apiKey: '' } });
  const bodies: any[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    assert.match(urlOf(input), /^https:\/\/api\.keenable\.ai\/v1\/search/);
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ results: [{ title: `answer ${bodies.length}`, url: 'https://a.example', snippet: 'text' }] });
  });

  const q = `keenable-objective-${Date.now()}`;
  const plain = await searchWeb(q);
  const first = await searchWeb(q, { objective: 'Find news about a band.' });
  const second = await searchWeb(q, { objective: 'Find the band\'s tour dates.' });
  assert.equal(bodies.length, 3, 'each objective is its own request');
  assert.equal('objective' in bodies[0], false);
  assert.equal(bodies[1].objective, 'Find news about a band.');
  assert.equal(bodies[2].objective, 'Find the band\'s tour dates.');
  assert.notDeepEqual(plain, first);
  assert.notDeepEqual(first, second);

  // Repeats hit the cache, and a blank objective is the plain search's entry.
  assert.deepEqual(await searchWeb(q, { objective: ' Find news about a band. ' }), first);
  assert.deepEqual(await searchWeb(q, { objective: '   ' }), plain);
  assert.equal(bodies.length, 3);
});

// Each fetch-based provider, with what it needs to send a request at all.
const OTHER_PROVIDERS: Array<{ provider: string; search: Record<string, string> }> = [
  { provider: 'duckduckgo', search: {} },
  { provider: 'searxng', search: { baseUrl: 'https://searx.example' } },
  { provider: 'tavily', search: { apiKey: 'tvly-fixture' } },
  { provider: 'brave', search: { apiKey: 'BSA-fixture' } },
  { provider: 'firecrawl', search: { apiKey: 'fc-fixture' } },
  { provider: 'outcrawl', search: { apiKey: 'ock_fixture' } },
  { provider: 'specstream', search: { apiKey: 'ss_fixture' } },
  { provider: 'searchapi', search: { apiKey: 'searchapi-fixture' } },
];

test('searchWeb: every other provider sends the same request with or without an objective', async (t) => {
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.stringify({
      url: urlOf(input),
      method: init?.method || 'GET',
      headers: init?.headers || null,
      body: init?.body ?? null,
    }));
    // Shape does not matter here: only the outgoing request is compared, and
    // a reply a parser refuses is a typed failure, which is never cached.
    return Response.json({});
  });

  for (const { provider, search } of OTHER_PROVIDERS) {
    await settings.update({ search: { provider, apiKey: '', baseUrl: '', ...search } } as never);
    const q = `other-provider-${provider}-${Date.now()}`;
    for (const recency of [undefined, 'week'] as const) {
      sent.length = 0;
      await searchWeb(q, { recency }).catch(() => {});
      await searchWeb(q, { recency, objective: 'Find recent news about the musician Fixture.' }).catch(() => {});
      assert.equal(sent.length, 2, `${provider}: both searches reach the provider`);
      assert.equal(sent[1], sent[0], `${provider} (${recency ?? 'no recency'}): the objective changes nothing sent`);
      assert.doesNotMatch(sent[1], /Fixture\./, `${provider}: the objective text is never sent`);
    }
  }
});

test('web-search tool: the default artist query sends an objective from the artist name', async () => {
  const calls: Array<{ query: string; opts: any }> = [];
  const services = {
    nowPlaying: () => ({ artist: 'Fixture Band', title: 'Fixture Song' }),
    searchWeb: async (query: string, opts: any) => {
      calls.push({ query, opts });
      return { answer: '', results: [{ title: 'Fixture Band tour', content: 'Fixture Band announced a tour.' }] };
    },
  };
  await webSearchTool({}, {}, services, {}, { query: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query, 'Fixture Band musician latest news');
  assert.equal(calls[0].opts.recency, 'week');
  assert.equal(
    calls[0].opts.objective,
    'Find recent news about the musician Fixture Band: a new release, a tour or press coverage from the past week.',
  );
});

test('web-search tool: a custom (agent-written) query goes without an objective', async () => {
  const calls: any[] = [];
  const services = {
    nowPlaying: () => ({ artist: 'Fixture Band', title: 'Fixture Song' }),
    searchWeb: async (_query: string, opts: any) => {
      calls.push(opts);
      return { answer: '', results: [{ title: 'r', content: 'c' }] };
    },
  };
  await webSearchTool({}, {}, services, {}, { query: 'what happened at the festival' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].recency, 'week');
  assert.equal(calls[0].objective, undefined);
});

test('now-playing-dig tool: sends an objective from the on-air title and artist', async () => {
  const calls: Array<{ query: string; opts: any }> = [];
  const services = {
    nowPlaying: () => ({ artist: 'Fixture Band', title: 'Fixture Song' }),
    searchWeb: async (query: string, opts: any) => {
      calls.push({ query, opts });
      return { answer: '', results: [] };
    },
  };
  await nowPlayingDig({}, {}, services);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query, 'Fixture Band "Fixture Song" song producer sample b-side chart story');
  assert.equal(
    calls[0].opts.objective,
    'Find a verifiable detail about the song "Fixture Song" by Fixture Band: its producer, a sample it uses, a B-side, its chart history or the story behind it.',
  );
  assert.equal(calls[0].opts.recency, undefined);
});
