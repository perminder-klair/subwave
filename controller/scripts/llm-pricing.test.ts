import assert from 'node:assert/strict';
import { readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import test, { type TestContext } from 'node:test';
import { listen } from './test-utils/http.js';

for (const k of ['OPENAI_BASE_URL', 'ANTHROPIC_BASE_URL']) delete process.env[k];

const {
  MAX_BYTES, REFRESH_MS, _setPricingClockForTests, cacheSource, loadLlmPricing, lookupPrice, parseCatalogue, pricingIndex, refreshPricing,
} = await import('../src/llm-pricing.js');
const { estimateCost, summarizeLlm } = await import('../src/stats.js');

const fixture = readFileSync(new URL('./fixtures/models-dev-api.json', import.meta.url), 'utf8');
const cacheFile = `${process.env.STATE_DIR}/llm-pricing.json`;
const OFFLINE = 'http://127.0.0.1:9/api.json';
const usage = { input: 1_000_000, output: 100_000 };

function haikuUsd() {
  const e = estimateCost('anthropic:claude-haiku-5-5', usage);
  return e.priced ? Math.round(e.usd * 1e6) / 1e6 : null;
}

function writeCache(haikuInput: number, mtimeSec: number, url: string) {
  writeFileSync(cacheFile, JSON.stringify({
    source: cacheSource(url),
    catalogue: { anthropic: { models: { 'claude-haiku-5-5': { cost: { input: haikuInput, output: 1 } } } } },
  }));
  utimesSync(cacheFile, mtimeSec, mtimeSec);
}

function call(model: string) {
  return { ok: true, model, usage: { ...usage, total: usage.input + usage.output } };
}

function summaryUsd(...models: string[]) {
  return Math.round(summarizeLlm(models.map(call)).cost!.usd * 1e6) / 1e6;
}

const DAY_OLD = (Date.now() - REFRESH_MS) / 1000 - 60;

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(done(), 'timed out waiting');
}

const settle = () => new Promise(r => setTimeout(r, 100));

async function catalogueServer(t: TestContext, handler = (res: ServerResponse) => { res.end(fixture); }) {
  let hits = 0;
  const server = await listen((_req, res) => {
    hits++;
    handler(res);
  });
  t.after(() => server.close());
  return { url: server.url, hits: () => hits };
}

test("the catalogue is cut to each priced model's input and output price", () => {
  const index = parseCatalogue(JSON.parse(fixture));
  assert.deepEqual([...index.keys()].sort(), ['anthropic', 'openai', 'openrouter', 'requesty', 'vercel']);
  assert.deepEqual(lookupPrice(index, 'anthropic', 'claude-haiku-5-5'), { input: 0.1, output: 0.5 });
  assert.equal(lookupPrice(index, 'anthropic', 'claude-unpriced'), null);
  assert.equal(lookupPrice(index, 'anthropic', 'claude-garbled'), null);
  assert.deepEqual(lookupPrice(index, 'openai', 'gpt-5-4-mini'), { input: 0.4, output: 1.6 });
  assert.equal(parseCatalogue(null).size, 0);
  assert.equal(parseCatalogue('<html>').size, 0);
});

test('a dot/dash spelling matches only on an exact miss, and only when one id has it', () => {
  const index = parseCatalogue({
    p: { models: { 'm-1.5': { cost: { input: 1, output: 1 } }, 'm-1-5': { cost: { input: 2, output: 2 } }, 'N-2.0': { cost: { input: 3, output: 3 } } } },
  });
  assert.deepEqual(lookupPrice(index, 'p', 'm-1.5'), { input: 1, output: 1 });
  assert.deepEqual(lookupPrice(index, 'p', 'm-1-5'), { input: 2, output: 2 });
  assert.equal(lookupPrice(index, 'p', 'm.1.5'), null);
  assert.deepEqual(lookupPrice(index, 'p', 'n-2-0'), { input: 3, output: 3 });
  assert.equal(lookupPrice(index, 'p', 'constructor'), null);
  assert.equal(lookupPrice(index, 'constructor', 'm-1.5'), null);
});

test('offline with no cache, calls are priced from the built-in table', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  await loadLlmPricing({ url: OFFLINE, cacheFile });
  assert.equal(await refreshPricing(OFFLINE, cacheFile), false);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /keeping the built-in table/);
  assert.equal(pricingIndex(), null);
  assert.equal(haikuUsd(), 1.5);
});

test('a fetched catalogue prices calls and is cached as the parsed subset', async (t) => {
  const server = await catalogueServer(t);
  assert.equal(await refreshPricing(`${server.url}/api.json`, cacheFile), true);
  assert.equal(haikuUsd(), 0.15);
  const cached = JSON.parse(readFileSync(cacheFile, 'utf8'));
  assert.equal(cached.source, cacheSource(`${server.url}/api.json`));
  assert.deepEqual(cached.catalogue.anthropic.models['claude-haiku-5-5'], { cost: { input: 0.1, output: 0.5 } });
  assert.deepEqual(parseCatalogue(cached.catalogue), parseCatalogue(JSON.parse(fixture)));
});

test('offline with prices loaded, they are kept', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  assert.equal(await refreshPricing(OFFLINE, cacheFile), false);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /keeping the cached prices/);
  assert.equal(haikuUsd(), 0.15);
});

test('a response that is not a whole 200 catalogue keeps the loaded prices and the cache', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const cacheBefore = readFileSync(cacheFile, 'utf8');
  const repriced = JSON.stringify({ anthropic: { models: { 'claude-haiku-5-5': { cost: { input: 9, output: 9 } } } } });
  let oversizeClosed = false;
  const responses: Record<string, (res: ServerResponse) => void> = {
    '/partial-content': (res) => { res.statusCode = 206; res.end(repriced); },
    '/no-content': (res) => { res.statusCode = 204; res.end(); },
    '/truncated': (res) => {
      res.setHeader('content-length', Buffer.byteLength(repriced) * 2);
      res.write(repriced, () => res.destroy());
    },
    '/html': (res) => { res.end('<html>maintenance</html>'); },
    '/oversize': (res) => {
      const chunk = Buffer.alloc(1024 * 1024, 0x20);
      res.on('close', () => { oversizeClosed = true; });
      const pump = () => {
        while (!res.destroyed && res.write(chunk));
        if (!res.destroyed) res.once('drain', pump);
      };
      pump();
    },
  };
  const server = await listen((req, res) => responses[req.url!](res));
  t.after(() => {
    server.server.closeAllConnections();
    return server.close();
  });

  for (const path of Object.keys(responses)) {
    assert.equal(await refreshPricing(`${server.url}${path}`, cacheFile), false, path);
    assert.equal(haikuUsd(), 0.15, path);
    assert.equal(readFileSync(cacheFile, 'utf8'), cacheBefore, path);
  }
  const lines = warn.mock.calls.map(c => String(c.arguments[0]));
  assert.match(lines[0], /\(HTTP 206\)/);
  assert.match(lines[4], /\(response over 32 MB\)/);
  for (let i = 0; i < 50 && !oversizeClosed; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(oversizeClosed, true);
});

test('the cache is loaded at boot unless it is unreadable or over the size cap', async () => {
  writeCache(0.2, Date.now() / 1000, OFFLINE);
  await loadLlmPricing({ url: OFFLINE, cacheFile });
  assert.equal(haikuUsd(), 0.3);

  writeFileSync(cacheFile, '{"anthropic": {"models": ');
  await loadLlmPricing({ url: OFFLINE, cacheFile });
  assert.equal(haikuUsd(), 1.5);

  writeFileSync(cacheFile, JSON.stringify({
    source: cacheSource(OFFLINE),
    catalogue: { anthropic: { models: { 'claude-haiku-5-5': { cost: { input: 9, output: 9 } } } } },
  }) + ' '.repeat(MAX_BYTES));
  await loadLlmPricing({ url: OFFLINE, cacheFile });
  assert.equal(haikuUsd(), 1.5);
});

test('a cache from another LLM_PRICING_URL, or from before the cache named its source, is not loaded', async () => {
  writeCache(0.2, Date.now() / 1000, 'https://mirror.example/api.json');
  await loadLlmPricing({ url: OFFLINE, cacheFile });
  assert.equal(pricingIndex(), null);
  assert.equal(haikuUsd(), 1.5);

  writeFileSync(cacheFile, JSON.stringify({ anthropic: { models: { 'claude-haiku-5-5': { cost: { input: 0.2, output: 1 } } } } }));
  await loadLlmPricing({ url: OFFLINE, cacheFile });
  assert.equal(pricingIndex(), null);
});

test('a fresh cache from another URL is replaced by the first cloud call', async (t) => {
  const server = await catalogueServer(t);
  const url = `${server.url}/api.json`;
  writeCache(0.2, Date.now() / 1000, 'https://mirror.example/api.json');
  await loadLlmPricing({ url, cacheFile });
  summaryUsd('anthropic:claude-haiku-5-5');
  await until(() => server.hits() === 1);
  await until(() => {
    if (haikuUsd() !== 0.15) return false;
    try {
      return JSON.parse(readFileSync(cacheFile, 'utf8')).source === cacheSource(url);
    } catch {
      return false;
    }
  });
  const cached = readFileSync(cacheFile, 'utf8');
  assert.equal(JSON.parse(cached).source, cacheSource(url));
  assert.doesNotMatch(cached, /127\.0\.0\.1|mirror/);
});

test('local, self-hosted and unknown providers never fetch, even without a cache', async (t) => {
  const server = await catalogueServer(t);
  rmSync(cacheFile, { force: true });
  await loadLlmPricing({ url: `${server.url}/api.json`, cacheFile });
  summaryUsd('ollama:qwen3:8b', 'locca:gemma-4', 'openai-compatible:claude-haiku-5-5', 'mystery:claude-haiku-5-5');
  await settle();
  assert.equal(server.hits(), 0);
});

test('an openai or anthropic call sent to a base-URL override never fetches', async (t) => {
  const server = await catalogueServer(t);
  rmSync(cacheFile, { force: true });
  await loadLlmPricing({ url: `${server.url}/api.json`, cacheFile });
  t.after(() => {
    delete process.env.OPENAI_BASE_URL;
    delete process.env.ANTHROPIC_BASE_URL;
  });
  process.env.OPENAI_BASE_URL = 'http://127.0.0.1:4000/v1';
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:4000';
  summaryUsd('openai:gpt-4o-mini', 'anthropic:claude-haiku-5-5');
  await settle();
  assert.equal(server.hits(), 0);

  delete process.env.OPENAI_BASE_URL;
  summaryUsd('openai:gpt-4o-mini');
  await until(() => server.hits() === 1);
  await until(() => pricingIndex() !== null);
  await settle();
  assert.equal(server.hits(), 1);
});

for (const [name, value, model] of [
  ['OPENAI_BASE_URL', 'https://api.openai.com/v1', 'openai:gpt-4o-mini'],
  ['OPENAI_BASE_URL', 'https://eu.api.openai.com/v1', 'openai:gpt-4o-mini'],
  ['ANTHROPIC_BASE_URL', 'https://api.anthropic.com', 'anthropic:claude-haiku-5-5'],
  ['ANTHROPIC_BASE_URL', 'https://API.anthropic.com/v1/', 'anthropic:claude-haiku-5-5'],
]) {
  test(`${name}=${value} still counts as cloud`, async (t) => {
    const server = await catalogueServer(t);
    rmSync(cacheFile, { force: true });
    await loadLlmPricing({ url: `${server.url}/api.json`, cacheFile });
    t.after(() => { delete process.env[name]; });
    process.env[name] = value;
    summaryUsd(model);
    await until(() => server.hits() === 1);
    await until(() => pricingIndex() !== null);
    await settle();
    assert.equal(server.hits(), 1);
  });
}

test('the summary returns before the refresh touches the network', async (t) => {
  const server = await catalogueServer(t);
  rmSync(cacheFile, { force: true });
  await loadLlmPricing({ url: `${server.url}/api.json`, cacheFile });
  const fetchSpy = t.mock.method(globalThis, 'fetch');
  summaryUsd('anthropic:claude-haiku-5-5');
  assert.equal(fetchSpy.mock.callCount(), 0);
  assert.equal(server.hits(), 0);
  await until(() => server.hits() === 1);
  assert.equal(fetchSpy.mock.callCount(), 1);
  await until(() => pricingIndex() !== null);
});

test('a pending refresh is the only one, even once the clock passes a day', async (t) => {
  let release = () => {};
  const server = await catalogueServer(t, (res) => { release = () => res.end(fixture); });
  rmSync(cacheFile, { force: true });
  await loadLlmPricing({ url: `${server.url}/api.json`, cacheFile });
  summaryUsd('anthropic:claude-haiku-5-5');
  await until(() => server.hits() === 1);

  // Only the refresh gate's clock moves: the HTTP client keeps reading the real one.
  const later = Date.now() + 2 * REFRESH_MS;
  _setPricingClockForTests(() => later);
  t.after(() => _setPricingClockForTests(null));
  summaryUsd('anthropic:claude-haiku-5-5');
  await settle();
  assert.equal(server.hits(), 1);
  release();
  await until(() => pricingIndex() !== null);
});

test('a cloud call without a cache fetches once in the background, however often the summary runs', async (t) => {
  let release = () => {};
  const server = await catalogueServer(t, (res) => { release = () => res.end(fixture); });
  rmSync(cacheFile, { force: true });
  await loadLlmPricing({ url: `${server.url}/api.json`, cacheFile });

  assert.equal(summaryUsd('ollama:qwen3:8b', 'anthropic:claude-haiku-5-5'), 1.5);
  summaryUsd('anthropic:claude-haiku-5-5');
  await until(() => server.hits() === 1);
  assert.equal(summaryUsd('openrouter:anthropic/claude-haiku-5-5'), 1.5);
  release();
  await until(() => summaryUsd('anthropic:claude-haiku-5-5') === 0.15);
  await settle();
  assert.equal(server.hits(), 1);
  assert.equal(JSON.parse(readFileSync(cacheFile, 'utf8')).catalogue.anthropic.models['claude-haiku-5-5'].cost.input, 0.1);
});

test('a cloud call with a day-old cache fetches once; a fresher cache never does', async (t) => {
  const server = await catalogueServer(t);
  const url = `${server.url}/api.json`;

  writeCache(0.2, Date.now() / 1000 - 3600, url);
  await loadLlmPricing({ url, cacheFile });
  summaryUsd('anthropic:claude-haiku-5-5');
  await settle();
  assert.equal(server.hits(), 0);
  assert.equal(summaryUsd('anthropic:claude-haiku-5-5'), 0.3);

  writeCache(0.2, DAY_OLD, url);
  await loadLlmPricing({ url, cacheFile });
  assert.equal(summaryUsd('gateway:anthropic/claude-haiku-5-5', 'anthropic:claude-haiku-5-5'), 0.6);
  await until(() => summaryUsd('anthropic:claude-haiku-5-5') === 0.15);
  await settle();
  assert.equal(server.hits(), 1);
});

test('`off` loads no cache and never fetches', async (t) => {
  const server = await catalogueServer(t);
  writeCache(0.2, DAY_OLD, `${server.url}/api.json`);
  await loadLlmPricing({ url: null, cacheFile });
  assert.equal(summaryUsd('anthropic:claude-haiku-5-5'), 1.5);
  await settle();
  assert.equal(server.hits(), 0);
});

test("a failed fetch keeps the cached prices, logs the URL's origin once, and waits a day", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const server = await catalogueServer(t, (res) => { res.statusCode = 503; res.end(); });
  const mirror = `${server.url}/mirror/api.json?sig=s3cret`;
  writeCache(0.2, DAY_OLD, mirror);
  await loadLlmPricing({ url: mirror, cacheFile });
  summaryUsd('anthropic:claude-haiku-5-5');
  await until(() => warn.mock.callCount() > 0);
  summaryUsd('anthropic:claude-haiku-5-5');
  await settle();
  assert.equal(server.hits(), 1);
  assert.equal(warn.mock.callCount(), 1);
  const line = String(warn.mock.calls[0].arguments[0]);
  assert.match(line, new RegExp(`from ${server.url} failed \\(HTTP 503\\), keeping the cached prices`));
  assert.doesNotMatch(line, /mirror|s3cret/);
  assert.equal(summaryUsd('anthropic:claude-haiku-5-5'), 0.3);
});

test('a refresh that throws is logged once without its URL', async (t) => {
  const server = await catalogueServer(t, (res) => { res.statusCode = 500; res.end(); });
  t.mock.method(console, 'warn', () => { throw new Error('log sink closed'); });
  const error = t.mock.method(console, 'error', () => {});
  rmSync(cacheFile, { force: true });
  await loadLlmPricing({ url: `${server.url}/api.json?sig=s3cret`, cacheFile });
  summaryUsd('anthropic:claude-haiku-5-5');
  await until(() => error.mock.callCount() > 0);
  assert.equal(server.hits(), 1);
  assert.equal(error.mock.callCount(), 1);
  assert.doesNotMatch(String(error.mock.calls[0].arguments[0]), /s3cret/);
});
