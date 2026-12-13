import { isDeferredLlmCall } from './llm/internal/core/deferred.js';

// Usage-stats aggregation — feeds the admin /stats surface.
//
// Two in-memory ring buffers back the Stats page:
//   - the LLM call ring lives in llm/log.js (recentCalls)
//   - the TTS call ring lives here (ttsCalls), filled by audio/tts.js
// Both hold the last ~120 calls and are lost on controller restart by design
// — /stats reports activity since boot, nothing durable. The pure summarise*
// helpers below roll those rings (plus the DJ-log ring) into the shape the
// /stats route returns.

import { LLM_PROVIDER_CATALOG, llmProviderEntry } from './schemas/providers.js';
import { lookupPrice, pricingIndex, scheduleStalePriceRefresh, type ModelPrice, type PriceIndex } from './llm-pricing.js';
import { sentAwayFromVendor } from './llm/provider.js';

const MAX_TTS_CALLS = 120;
export const ttsCalls: any[] = [];
const MAX_SHORTLIST_PICKS = 40;
export const shortlistPicks: any[] = [];

// Recorded by audio/tts.js on every speak(): one entry per spoken segment,
// success or failure, including whether the engine fell back to a local one.
// Shape: { kind, engine, requested, fellBack, ok, ms, chars, text, persona, words?, audioMs?, error?, t }
// The raw ring is also exposed on /debug (tts.recentCalls) for the admin
// debug panel's per-call TTS log; summarizeTts() also rolls the measured
// word counts and audio lengths into recent throughput and speaking rates.
export function recordTts(call: any) {
  ttsCalls.unshift(call);
  if (ttsCalls.length > MAX_TTS_CALLS) ttsCalls.length = MAX_TTS_CALLS;
}

export function recordShortlistPick(call: any) {
  shortlistPicks.unshift(call);
  if (shortlistPicks.length > MAX_SHORTLIST_PICKS) shortlistPicks.length = MAX_SHORTLIST_PICKS;
}

// --- generic helpers ----------------------------------------------------

function avg(values: number[]) {
  return values.length ? values.reduce((a: number, b: number) => a + b, 0) / values.length : 0;
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}

function percentile(sorted: number[], p: number) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}

function latencyStats(values) {
  if (!values.length) return { avg: 0, p50: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    avg: Math.round(avg(sorted)),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1],
  };
}

export function summarizeShortlistPicks(calls: any[]) {
  const primary = calls.filter(call => call.primary && typeof call.ms === 'number');
  const latency = latencyStats(primary.map(call => call.ms));
  // Five completed primary picks avoids treating a cold-start outlier as a
  // station characteristic. 30s is deliberately conservative until then.
  const warningMs = primary.length >= 5
    ? Math.max(30_000, Math.ceil((latency.p95 * 1.5) / 1000) * 1000)
    : 30_000;
  return { count: primary.length, latency, warningMs, warmingUp: primary.length < 5 };
}

// --- cost estimation ----------------------------------------------------

// Rough per-1M-token USD pricing for the cloud providers SUB/WAVE can be
// pointed at (early-2026 list prices — treat the resulting figure as an
// estimate, not a bill). Local Ollama is free; anything unmatched is reported
// `priced: false` so the UI can flag the total as partial rather than imply $0.
const PRICING = [
  { provider: 'anthropic', match: 'opus',        input: 15,    output: 75 },
  { provider: 'anthropic', match: 'sonnet',      input: 3,     output: 15 },
  { provider: 'anthropic', match: 'haiku',       input: 1,     output: 5 },
  { provider: 'openai',    match: 'gpt-4o-mini', input: 0.15,  output: 0.6 },
  { provider: 'openai',    match: 'gpt-4o',      input: 2.5,   output: 10 },
  { provider: 'openai',    match: 'o3',          input: 2,     output: 8 },
  { provider: 'openai',    match: 'o1',          input: 15,    output: 60 },
  { provider: 'google',    match: 'flash',       input: 0.075, output: 0.3 },
  { provider: 'google',    match: 'pro',         input: 1.25,  output: 5 },
];

// A gateway serves someone else's model, so it is priced as the family its
// model id names. Only the model part is read: "openai-compatible" itself
// names no family. Every catalogue gateway counts, so a new one is priced
// without an edit here.
const GATEWAYS = new Set([
  'openai-compatible',
  ...LLM_PROVIDER_CATALOG.filter(p => p.group === 'gateway').map(p => p.id),
]);

function gatewayFamily(model: string): string | null {
  if (model.includes('claude')) return 'anthropic';
  if (model.includes('gemini')) return 'google';
  if (/gpt-|(^|[/:])o[13]($|-)/.test(model)) return 'openai';
  return null;
}

// A gateway's own entry may key a model as SUB/WAVE writes it
// (anthropic/claude-sonnet-4.5) or bare (Requesty's claude-sonnet-4-5), and
// may list a routing suffix (Requesty's @eu) at its own price. An id the
// gateway lacks is priced at its maker's, without the suffix.
//
// A self-hosted server (openai-compatible) has no catalogue entry of its own,
// and its maker is only ever the family gatewayFamily names, as in the
// built-in table: an id's org prefix (moonshotai/kimi-k2) can name a
// models.dev provider whose list price a model run on the operator's own box
// does not cost.
function withoutRoute(id: string): string {
  return id.replace(/@[^/@]*$/, '');
}

function cataloguePrice(index: PriceIndex, provider: string, model: string): ModelPrice | null {
  const entry = llmProviderEntry(provider);
  const own = entry?.modelsDevId ?? provider;
  if (!GATEWAYS.has(provider)) return lookupPrice(index, own, model);
  const cloud = entry?.kind === 'cloud';
  const slash = model.indexOf('/');
  const bare = model.slice(slash + 1);
  if (cloud) {
    for (const id of [model, bare, withoutRoute(model), withoutRoute(bare)]) {
      const price = lookupPrice(index, own, id);
      if (price) return price;
    }
  }
  const vendor = slash < 0 || !cloud ? gatewayFamily(model) : model.slice(0, slash);
  return vendor ? lookupPrice(index, vendor, withoutRoute(bare)) : null;
}

const CLOUD = new Set(LLM_PROVIDER_CATALOG.filter(p => p.kind === 'cloud').map(p => p.id));

function isCloud(modelLabel): boolean {
  const provider = (modelLabel || '').toLowerCase().split(':')[0];
  return CLOUD.has(provider) && !sentAwayFromVendor(provider);
}

function tablePrice(provider: string, model: string): ModelPrice | null {
  const family = GATEWAYS.has(provider) ? gatewayFamily(model) : provider;
  return (family && PRICING.find(p => p.provider === family && model.includes(p.match))) || null;
}

// modelLabel is "<provider>:<model>[:…]" as built by llm/provider.js.
export function estimateCost(modelLabel, usage, index: PriceIndex | null = pricingIndex()) {
  const label = (modelLabel || '').toLowerCase();
  const [provider, ...rest] = label.split(':');
  const model = rest.join(':');
  if (provider === 'ollama') return { usd: 0, priced: true };
  const price = (index && cataloguePrice(index, provider, model)) || tablePrice(provider, model);
  if (!price) return { usd: 0, priced: false };
  const usd = (usage.input / 1e6) * price.input + (usage.output / 1e6) * price.output;
  return { usd, priced: true };
}

// --- LLM summary --------------------------------------------------------

// A failed call that ran for the whole agent deadline: what the Dash redline
// means by "hitting fallbacks" (#392). djAgent's own deadline is recorded at or
// past it. A cancellation is a failure record too, carrying
// GenerationCancelledError's message, and it counts only when its cause names
// a deadline: the simple-segment and co-hosted pool paths cancel their djObject
// call AT the agent deadline (it has none of its own), and their timer starts
// before withFailover's clock, so the record can land a few ms short of it.
// Any other cancellation is the caller walking away, not the model running slow.
// The Leanings review has the same skew without the cancellation: it wraps its
// djObject in withDeadline at the agent deadline, whose AgentDeadlineError is
// recorded as-is and names the budget it enforced ("… exceeded 45000ms
// deadline"), so a named budget at least the agent's counts as well.
const CANCELLED_RE = /cancelled by caller/i;
const DEADLINE_CAUSE_RE = /deadline/i;
const NAMED_BUDGET_RE = /exceeded (\d+)ms deadline/;

export function isDeadlineHit(c, agentTimeoutMs: number): boolean {
  if (!c || c.ok !== false || typeof c.ms !== 'number') return false;
  if (CANCELLED_RE.test(String(c.error ?? ''))) return DEADLINE_CAUSE_RE.test(String(c.causeMessage ?? ''));
  if (c.ms >= agentTimeoutMs) return true;
  const budget = NAMED_BUDGET_RE.exec(String(c.error ?? ''));
  return budget != null && Number(budget[1]) >= agentTimeoutMs;
}

// Roll the LLM call ring (llm/log.js recentCalls) into success/latency/token
// /cost totals plus per-kind and per-model breakdowns. `calls` is newest-first.
// `agentTimeoutMs` is the live agent deadline; without it `deadlineHits` is null.
export function summarizeLlm(calls, { agentTimeoutMs }: { agentTimeoutMs?: number } = {}) {
  const completed = calls.filter(c => !isDeferredLlmCall(c));
  const deferred = calls.length - completed.length;
  const ok = completed.filter(c => c.ok);
  const tokens = { input: 0, output: 0, total: 0 };
  let cost = 0;
  let allPriced = true;
  let anyTokens = false;
  let anyCloud = false;

  for (const c of ok) {
    const u = c.usage;
    if (u && u.total) {
      anyTokens = true;
      anyCloud ||= isCloud(c.model);
      tokens.input += u.input || 0;
      tokens.output += u.output || 0;
      tokens.total += u.total || 0;
      const e = estimateCost(c.model, u);
      cost += e.usd;
      if (!e.priced) allPriced = false;
    }
  }
  if (anyCloud) scheduleStalePriceRefresh();

  const kinds = new Map();
  for (const c of calls) {
    const k = c.kind || 'unknown';
    let g = kinds.get(k);
    if (!g) { g = { kind: k, count: 0, ok: 0, deferred: 0, ms: [], tokens: 0 }; kinds.set(k, g); }
    g.count++;
    if (isDeferredLlmCall(c)) g.deferred++;
    else {
      if (c.ok) g.ok++;
      if (typeof c.ms === 'number') g.ms.push(c.ms);
    }
    if (c.usage?.total) g.tokens += c.usage.total;
  }
  const byKind = [...kinds.values()]
    .map(g => ({ kind: g.kind, count: g.count, ok: g.ok, deferred: g.deferred, avgMs: Math.round(avg(g.ms)), tokens: g.tokens }))
    .sort((a, b) => b.count - a.count);

  const models = new Map();
  for (const c of ok) {
    const m = c.model || 'unknown';
    let g = models.get(m);
    if (!g) { g = { model: m, count: 0, tokens: 0, cost: 0, priced: true }; models.set(m, g); }
    g.count++;
    if (c.usage?.total) {
      g.tokens += c.usage.total;
      const e = estimateCost(m, c.usage);
      g.cost += e.usd;
      if (!e.priced) g.priced = false;
    }
  }
  const byModel = [...models.values()]
    .map(g => ({ model: g.model, count: g.count, tokens: g.tokens, costUsd: g.cost, priced: g.priced }))
    .sort((a, b) => b.count - a.count);

  const agentCalls = calls.filter(c => c.via === 'ai-sdk:agent' && c.ok);
  const agent = {
    calls: agentCalls.length,
    avgSteps: round1(avg(agentCalls.map(c => c.steps || 0))),
    avgTools: round1(avg(agentCalls.map(c => c.toolCalls?.length || 0))),
  };

  return {
    window: 120,
    count: calls.length,
    ok: ok.length,
    deferred,
    failed: completed.length - ok.length,
    successRate: completed.length ? ok.length / completed.length : null,
    latency: latencyStats(completed.map(c => c.ms).filter(n => typeof n === 'number')),
    // Successful calls only, for the Dash DJ Latency needle: a failed call's
    // duration is how long it took to give up (a timeout, a retry budget), not
    // how long the DJ takes to answer. On a ring of 20 calls or fewer (just
    // after a restart) one such failure IS the all-calls p95; on a full ring it
    // takes 5% of calls. `latency` above stays all-calls for Stats.
    okLatency: latencyStats(ok.map(c => c.ms).filter(n => typeof n === 'number')),
    // The needle above can no longer reach the deadline on the agent path (a
    // successful agent run finishes under it by construction), so the Dash
    // redlines on this count instead.
    deadlineHits: typeof agentTimeoutMs === 'number' && agentTimeoutMs > 0
      ? completed.filter(c => isDeadlineHit(c, agentTimeoutMs)).length
      : null,
    tokens: anyTokens ? tokens : null,
    cost: anyTokens ? { usd: cost, complete: allPriced } : null,
    byKind,
    byModel,
    agent,
  };
}

// --- TTS summary --------------------------------------------------------

function groupCalls(calls, keyFn, keyName) {
  const m = new Map();
  for (const c of calls) {
    const k = keyFn(c) || 'unknown';
    let g = m.get(k);
    if (!g) { g = { key: k, count: 0, ok: 0, ms: [], chars: 0 }; m.set(k, g); }
    g.count++;
    if (c.ok) g.ok++;
    if (typeof c.ms === 'number') g.ms.push(c.ms);
    g.chars += c.chars || 0;
  }
  return [...m.values()]
    .map(g => ({ [keyName]: g.key, count: g.count, ok: g.ok, avgMs: Math.round(avg(g.ms)), chars: g.chars }))
    .sort((a, b) => b.count - a.count);
}

// Roll the TTS call ring into success/latency/fallback totals plus per-engine
// and per-kind breakdowns. `calls` is newest-first.
interface TtsRateSample {
  ok?:boolean;ms?:number;words?:number|null;audioMs?:number|null;engine?:string;persona?:string|null;
}
const TTS_RATE_WINDOW=20;

/** Recent throughput is total words / total seconds, not a mean of per-call ratios.
 * Calls are newest first. Generation time includes processing and fallback waits;
 * speaking time is measured audio only, without broadcast lead-in or duck tail. */
export function summarizeTtsRates(calls:readonly TtsRateSample[]) {
  const samples=calls.filter((call):call is TtsRateSample&{words:number;ms:number}=>
    call.ok===true && typeof call.words==='number' && Number.isFinite(call.words) && call.words>0
      && typeof call.ms==='number' && Number.isFinite(call.ms) && call.ms>0).slice(0,TTS_RATE_WINDOW);
  const measured=samples.filter((call):call is typeof call&{audioMs:number}=>
    typeof call.audioMs==='number' && Number.isFinite(call.audioMs) && call.audioMs>0);
  const words=samples.reduce((sum,call)=>sum+call.words,0);
  const generationMs=samples.reduce((sum,call)=>sum+call.ms,0);
  const spokenWords=measured.reduce((sum,call)=>sum+call.words,0);
  const audioMs=measured.reduce((sum,call)=>sum+call.audioMs,0);
  return {window:TTS_RATE_WINDOW,samples:samples.length,audioSamples:measured.length,
    words,generationMs,spokenWords,audioMs,
    generationWordsPerSecond:generationMs?words*1000/generationMs:null,
    spokenWordsPerSecond:audioMs?spokenWords*1000/audioMs:null};
}

export function summarizeTts(calls) {
  const ok = calls.filter(c => c.ok);
  const fellBack = calls.filter(c => c.fellBack);
  const voices=new Map<string,{engine:string;persona:string|null;calls:TtsRateSample[]}>();
  for(const call of calls) {
    const engine=call.engine||'unknown',persona=call.persona||null;
    const key=JSON.stringify([engine,persona]);
    const row: {engine:string;persona:string|null;calls:TtsRateSample[]}=voices.get(key)??{engine,persona,calls:[]};
    row.calls.push(call);voices.set(key,row);
  }
  // The one slowest render and what it was, so the page can name it.
  let slowest: { ms: number; kind: string | null } | null = null;
  for (const c of calls) {
    if (typeof c.ms === 'number' && (!slowest || c.ms > slowest.ms)) slowest = { ms: c.ms, kind: c.kind || null };
  }
  return {
    window: 120,
    count: calls.length,
    ok: ok.length,
    failed: calls.length - ok.length,
    fellBack: fellBack.length,
    fallbackRate: calls.length ? fellBack.length / calls.length : null,
    latency: latencyStats(calls.map(c => c.ms).filter(n => typeof n === 'number')),
    chars: calls.reduce((a, c) => a + (c.chars || 0), 0),
    recentPace:summarizeTtsRates(calls),
    paceByVoice:[...voices.values()].map(({engine,persona,calls:voiceCalls})=>({engine,persona,...summarizeTtsRates(voiceCalls)}))
      .filter(row=>row.samples>0).sort((a,b)=>b.samples-a.samples),
    slowest,
    byEngine: groupCalls(calls, c => c.engine, 'engine'),
    byKind: groupCalls(calls, c => c.kind, 'kind'),
  };
}

// --- DJ-log summary -----------------------------------------------------

// Count the DJ-log ring (broadcast/queue.js djLog) by event kind — the raw
// list is on /debug, but never rolled up by kind.
export function summarizeDjLog(djLog) {
  const m = new Map();
  for (const e of djLog) m.set(e.kind || 'unknown', (m.get(e.kind || 'unknown') || 0) + 1);
  return {
    count: djLog.length,
    byKind: [...m.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count),
  };
}

// --- Requests summary ---------------------------------------------------

// Roll the listener-request ring (broadcast/request-log.js recentRequests) into
// success/latency totals plus resolution-path, pick-source and requester
// breakdowns. The Dash carries the per-request review (what was asked + the full
// trace); this is the aggregate the Stats page shows. `requests` is newest-first,
// each entry the durable record written by routes/request.ts recordOutcome —
// terminal `status` is 'resolved' or 'failed'.
export function summarizeRequests(requests) {
  const resolved = requests.filter(r => r.status === 'resolved');
  const misses = requests.filter(r => r.artistMiss);

  // Group by a key, dropping empty keys; `withOk` also carries the resolved
  // count per group (used by the by-path breakdown).
  const tally = (keyFn, keyName, withOk = false) => {
    const m = new Map();
    for (const r of requests) {
      const k = keyFn(r);
      if (!k) continue;
      let g = m.get(k);
      if (!g) { g = { key: k, count: 0, ok: 0 }; m.set(k, g); }
      g.count++;
      if (r.status === 'resolved') g.ok++;
    }
    return [...m.values()]
      .map(g => (withOk ? { [keyName]: g.key, count: g.count, ok: g.ok } : { [keyName]: g.key, count: g.count }))
      .sort((a, b) => b.count - a.count);
  };

  return {
    window: 150,
    count: requests.length,
    resolved: resolved.length,
    failed: requests.length - resolved.length,
    successRate: requests.length ? resolved.length / requests.length : null,
    latency: latencyStats(requests.map(r => r.ms).filter(n => typeof n === 'number')),
    artistMiss: {
      count: misses.length,
      rate: requests.length ? misses.length / requests.length : null,
    },
    byPath: tally(r => r.path, 'path', true),
    byPickSource: tally(r => r.pickSource, 'source'),
    topRequesters: tally(r => r.requester, 'requester').slice(0, 8),
  };
}
