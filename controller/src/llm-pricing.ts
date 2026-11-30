// LLM list prices from models.dev's public catalogue, for the Stats page's cost
// estimate (stats.ts estimateCost). The catalogue is ~7 MB and covers every
// provider it knows; only each model's input and output USD per 1M tokens is
// kept, in memory and in state/llm-pricing.json. That file holds the subset in
// the catalogue's own shape, so one parser reads both, beside a SHA-256 of the
// URL it came from: a cache from another LLM_PRICING_URL is never loaded, and a
// mirror URL's signed query never lands on disk. Its mtime is when the prices
// were fetched.
//
// Context-tier prices are ignored: a recorded call's usage sums every step of
// an agent run, so it cannot tell whether one request crossed a tier.
//
// Fetched in the background, at most once a day, and only once the Stats
// summary has priced a cloud provider's call, so a station on local or
// self-hosted models never contacts models.dev. Only a whole 200 response of at
// most MAX_BYTES that parses to at least one price replaces the loaded prices;
// anything else logs one line naming the URL's origin (a mirror URL may carry a
// signed query) and keeps them. With nothing loaded, estimateCost uses its
// built-in table. LLM_PRICING_URL points at a mirror, or `off` uses only that table.

import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { writeFileAtomic } from './util/atomic-file.js';
import { fetchWithTimeout } from './util/fetch-timeout.js';

/** USD per 1M tokens. */
export interface ModelPrice { input: number; output: number }

/**
 * One provider's prices. `exact` is keyed by the lowercased model id; `alias`
 * by that id with dots as dashes, holding null where two ids share an alias.
 */
export interface ProviderPrices {
  exact: Map<string, ModelPrice>;
  alias: Map<string, ModelPrice | null>;
}

export type PriceIndex = Map<string, ProviderPrices>;

export const REFRESH_MS = 24 * 60 * 60 * 1000;
export const MAX_BYTES = 32 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;

let index: PriceIndex | null = null;
let source: { url: string; cacheFile: string } | null = null;
let lastFetchAt = -Infinity;
let refreshing = false;
let now = () => Date.now();

/** Test hook: read the refresh clock from `clock` (null restores Date.now). */
export function _setPricingClockForTests(clock: (() => number) | null): void {
  now = clock ?? (() => Date.now());
}

export function pricingIndex(): PriceIndex | null {
  return index;
}

// models.dev ids write one version two ways: Anthropic's own with dashes
// (claude-sonnet-4-5), gateways' with dots (anthropic/claude-sonnet-4.5).
function aliasKey(id: string): string {
  return id.replaceAll('.', '-');
}

/** The price `provider` lists for `id`, matched exactly, else by its unambiguous dot/dash alias. */
export function lookupPrice(prices: PriceIndex, provider: string, id: string): ModelPrice | null {
  const entry = prices.get(provider);
  if (!entry) return null;
  const key = id.toLowerCase();
  return entry.exact.get(key) ?? entry.alias.get(aliasKey(key)) ?? null;
}

function isPrice(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

function providerPrices(models: object): ProviderPrices | null {
  const exact = new Map<string, ModelPrice>();
  for (const [id, model] of Object.entries(models)) {
    const cost = (model as { cost?: { input?: unknown; output?: unknown } } | null)?.cost;
    if (isPrice(cost?.input) && isPrice(cost?.output)) {
      exact.set(id.toLowerCase(), { input: cost.input, output: cost.output });
    }
  }
  if (!exact.size) return null;
  const alias = new Map<string, ModelPrice | null>();
  for (const [id, price] of exact) {
    const key = aliasKey(id);
    alias.set(key, alias.has(key) ? null : price);
  }
  return { exact, alias };
}

export function parseCatalogue(raw: unknown): PriceIndex {
  const out: PriceIndex = new Map();
  if (!raw || typeof raw !== 'object') return out;
  for (const [provider, entry] of Object.entries(raw)) {
    const models = (entry as { models?: unknown } | null)?.models;
    if (!models || typeof models !== 'object') continue;
    const prices = providerPrices(models);
    if (prices) out.set(provider.toLowerCase(), prices);
  }
  return out;
}

function toCatalogue(prices: PriceIndex) {
  return Object.fromEntries([...prices].map(([provider, { exact }]) => [
    provider,
    { models: Object.fromEntries([...exact].map(([id, cost]) => [id, { cost }])) },
  ]));
}

/** What the cache records of the URL its prices came from. */
export function cacheSource(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

class LoggableRejection extends Error {}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    size += value.byteLength;
    if (size > MAX_BYTES) {
      reader.cancel().catch(() => {});
      throw new LoggableRejection(`response over ${MAX_BYTES / 2 ** 20} MB`);
    }
    chunks.push(value);
  }
}

async function fetchCatalogue(url: string): Promise<PriceIndex> {
  const res = await fetchWithTimeout(url, { timeoutMs: FETCH_TIMEOUT_MS, bodyDeadline: true });
  if (res.status !== 200) {
    res.body?.cancel().catch(() => {});
    throw new LoggableRejection(`HTTP ${res.status}`);
  }
  const text = await readCapped(res);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new LoggableRejection('response is not JSON');
  }
  const parsed = parseCatalogue(raw);
  if (!parsed.size) throw new LoggableRejection('no model prices in the response');
  return parsed;
}

function failureSummary(err: unknown): string {
  if (err instanceof LoggableRejection) return err.message;
  const e = err as { name?: unknown; cause?: { code?: unknown } } | null;
  if (e?.name === 'AbortError' || e?.name === 'TimeoutError') return 'timed out';
  const code = e?.cause?.code;
  return typeof code === 'string' ? `network error ${code}` : 'network error';
}

async function readCache(url: string, cacheFile: string): Promise<{ prices: PriceIndex; fetchedAt: number } | null> {
  try {
    const file = await open(cacheFile, 'r');
    try {
      const { size, mtimeMs } = await file.stat();
      if (size > MAX_BYTES) return null;
      const raw = JSON.parse(await file.readFile('utf8')) as { source?: unknown; catalogue?: unknown } | null;
      if (raw?.source !== cacheSource(url)) return null;
      const prices = parseCatalogue(raw.catalogue);
      return prices.size ? { prices, fetchedAt: mtimeMs } : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/** Loads the cached prices, or with `url` null (`off`) none. Never fetches. */
export async function loadLlmPricing({ url, cacheFile }: { url: string | null; cacheFile: string }): Promise<void> {
  const cached = url ? await readCache(url, cacheFile) : null;
  index = cached?.prices ?? null;
  lastFetchAt = cached ? Math.min(cached.fetchedAt, now()) : -Infinity;
  source = url ? { url, cacheFile } : null;
}

export async function refreshPricing(url: string, cacheFile: string): Promise<boolean> {
  let parsed: PriceIndex;
  try {
    parsed = await fetchCatalogue(url);
  } catch (err) {
    const kept = index ? 'the cached prices' : 'the built-in table';
    console.warn(`[llm-pricing] fetching prices from ${new URL(url).origin} failed (${failureSummary(err)}), keeping ${kept}`);
    return false;
  }
  index = parsed;
  await writeFileAtomic(cacheFile, JSON.stringify({ source: cacheSource(url), catalogue: toCatalogue(parsed) })).catch((err: Error) => {
    console.warn(`[llm-pricing] caching prices failed: ${err.message}`);
  });
  return true;
}

export function scheduleStalePriceRefresh(): void {
  const at = now();
  if (!source || refreshing || at - lastFetchAt < REFRESH_MS) return;
  lastFetchAt = at;
  refreshing = true;
  const { url, cacheFile } = source;
  setImmediate(() => {
    refreshPricing(url, cacheFile)
      .catch(() => {
        console.error(`[llm-pricing] refreshing prices from ${new URL(url).origin} failed unexpectedly`);
      })
      .finally(() => { refreshing = false; });
  });
}
