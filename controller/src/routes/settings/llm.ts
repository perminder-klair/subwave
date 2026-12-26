// Provider probing and model discovery. All read-only against the provider:
// nothing here writes settings. Part of the settings/ route split.

import express from 'express';
import { config } from '../../config.js';
import * as settings from '../../settings.js';
import * as llmProvider from '../../llm/provider.js';
import { probeEmbeddingConfig } from '../../music/embeddings.js';
import { requireAdmin } from '../../middleware/auth.js';
import { SECRET_ENV_KEYS, secretValueIssue } from '../../setup/secrets.js';
import { OPENAI_COMPATIBLE_GATEWAYS, openaiCompatibleGateway } from '../../schemas/providers.js';
import { applyCustomHeadersPatch } from '../../settings/vocab.js';
import type { EmbeddingCfg } from '../../llm/provider.js';
import { listenbrainzApiBase } from '../../broadcast/scrobble.js';
import { buildOutcrawlRequest, buildSpecStreamRequest, isFirecrawlKey, isKeenableKey } from '../../skills/web-search.js';
import { searchKeyMismatch } from '../../skills/search-key-policy.js';
import { generateText, createGateway } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { fetchWithTimeout } from '../../util/fetch-timeout.js';
import { checkDjBrain } from '../../llm/dj-brain.js';
import { elevenLabsTtsModelIds, probeFishKey } from '../../llm/speech.js';
import { elevenLabsKey } from '../../audio/elevenlabs.js';
import { lastfmKeyRefusal, lastfmKeyTestMessage } from '../../music/lastfm-tag-policy.js';
import { forgetLastfmRefusal } from '../../music/lastfm.js';
import { resolveLastfmApiKey } from '../../music/lastfm-shared.js';
import { unreachableLlmHint } from '../../setup/llm-reach-policy.js';

// Mounted onto the parent settings router in ../settings.ts.
export const router = express.Router();

// Distill a raw provider/SDK error into a one-line actionable message. With a
// `target` (a self-hosted server: Ollama, locca, openai-compatible), a
// connection that never opened is explained by its cause
// (setup/llm-reach-policy.ts) rather than as undici's bare "fetch failed".
function briefLlmError(err: unknown, target?: { url: string; name: string }): string {
  const hint = target ? unreachableLlmHint(err, target.url, target.name) : null;
  if (hint) return hint;
  const e = err as { message?: string; toString(): string } | null | undefined;
  const msg: string = (e?.message || e?.toString() || '').toLowerCase();
  if (msg.includes('401') || msg.includes('unauthorized') || msg.includes('invalid') && msg.includes('key') || msg.includes('incorrect api key')) {
    return 'Key rejected — check it\'s correct and hasn\'t expired';
  }
  if (msg.includes('403') || msg.includes('forbidden')) {
    return 'Access denied — your key may not have permission for this model';
  }
  if (msg.includes('429') || msg.includes('rate limit') || msg.includes('quota')) {
    return 'Rate limited or quota exceeded — try again shortly';
  }
  if (msg.includes('model') && (msg.includes('not found') || msg.includes('does not exist'))) {
    return 'Model not found — switch to a supported model in LLM settings';
  }
  if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('aborted')) {
    return 'Timed out — provider may be slow or unreachable';
  }
  const raw: string = (e?.message || '').trim();
  const sentence = raw.split(/[.\n]/)[0].trim();
  return sentence.slice(0, 80) || 'Request failed';
}

// Non-mutating probe of one secret; builds a one-off client and never writes
// process.env or secrets.env. `hint` disambiguates a key shared by several
// providers (SEARCH_API_KEY is Tavily, Brave, Keenable, Firecrawl, Outcrawl, SpecStream or SearchApi;
// DuckDuckGo, Parallel and SearXNG take none) because the UI tests before
// saving, so the stored provider can't be trusted mid-edit; it falls back to
// the saved provider, then Tavily. maxOutputTokens stays at 32: OpenAI's
// Responses API rejects anything below 16.
async function probeKey(
  key: (typeof SECRET_ENV_KEYS)[number],
  value: string,
  hint?: string,
): Promise<{ ok: boolean; message: string }> {
  const cfg = settings.get().llm || {};
  const activeModel = (provider: string) =>
    cfg.provider === provider ? (cfg.model || '') : '';

  switch (key) {
    case 'ANTHROPIC_API_KEY': {
      try {
        const model = activeModel('anthropic') || 'claude-haiku-4-5-20251001';
        const m = createAnthropic({ apiKey: value })(model);
        await generateText({ model: m, prompt: 'Reply with the single word OK.', maxOutputTokens: 32, abortSignal: AbortSignal.timeout(15000) });
        return { ok: true, message: `✓ Anthropic key valid · model responded` };
      } catch (err) { return { ok: false, message: briefLlmError(err) }; }
    }
    case 'OPENAI_API_KEY': {
      try {
        const model = activeModel('openai') || 'gpt-4o-mini';
        const m = createOpenAI({ apiKey: value })(model);
        await generateText({ model: m, prompt: 'Reply with the single word OK.', maxOutputTokens: 32, abortSignal: AbortSignal.timeout(15000) });
        return { ok: true, message: `✓ OpenAI key valid · model responded` };
      } catch (err) { return { ok: false, message: briefLlmError(err) }; }
    }
    case 'GOOGLE_GENERATIVE_AI_API_KEY': {
      try {
        const model = activeModel('google') || 'gemini-1.5-flash';
        const m = createGoogleGenerativeAI({ apiKey: value })(model);
        await generateText({ model: m, prompt: 'Reply with the single word OK.', maxOutputTokens: 32, abortSignal: AbortSignal.timeout(15000) });
        return { ok: true, message: `✓ Google key valid · model responded` };
      } catch (err) { return { ok: false, message: briefLlmError(err) }; }
    }
    case 'DEEPSEEK_API_KEY': {
      try {
        const model = activeModel('deepseek') || 'deepseek-chat';
        const m = createDeepSeek({ apiKey: value })(model);
        await generateText({ model: m, prompt: 'Reply with the single word OK.', maxOutputTokens: 32, abortSignal: AbortSignal.timeout(15000) });
        return { ok: true, message: `✓ DeepSeek key valid · model responded` };
      } catch (err) { return { ok: false, message: briefLlmError(err) }; }
    }
    case 'OPENROUTER_API_KEY': {
      try {
        const model = activeModel('openrouter') || 'openai/gpt-4o-mini';
        const m = createOpenRouter({ apiKey: value, headers: llmProvider.OPENROUTER_APP_HEADERS })(model);
        await generateText({ model: m, prompt: 'Reply with the single word OK.', maxOutputTokens: 32, abortSignal: AbortSignal.timeout(15000) });
        return { ok: true, message: `✓ OpenRouter key valid · model responded` };
      } catch (err) { return { ok: false, message: briefLlmError(err) }; }
    }
    case 'AI_GATEWAY_API_KEY': {
      return { ok: true, message: 'Key format looks valid — confirm via a live LLM call' };
    }
    case 'FISH_API_KEY': {
      try {
        await probeFishKey(value);
        return { ok: true, message: '✓ Fish Audio key valid' };
      } catch (err) {
        return { ok: false, message: briefLlmError(err) };
      }
    }
    case 'ELEVENLABS_API_KEY': {
      const r = await fetch('https://api.elevenlabs.io/v1/user', {
        headers: { 'xi-api-key': value },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({})) as { detail?: { message?: string } | string };
        const msg = typeof j?.detail === 'string' ? j.detail : j?.detail?.message || '';
        return { ok: false, message: r.status === 401 ? 'Key rejected — check it\'s correct and active' : (msg || `Request failed (${r.status})`) };
      }
      const u = await r.json() as { first_name?: string };
      return { ok: true, message: `✓ ElevenLabs key valid${u.first_name ? ` · account: ${u.first_name}` : ''}` };
    }
    case 'SEARCH_API_KEY': {
      const provider = hint || settings.get().search?.provider || 'tavily';
      // Brave and Tavily searches refuse a key carrying another provider's
      // prefix, so the probe refuses it too, before any request: a Firecrawl key
      // pasted under Tavily must not reach Tavily (search-key-policy.ts).
      const refused = (target: string) => {
        const mismatch = searchKeyMismatch(target, value);
        return mismatch ? { ok: false, message: mismatch.charAt(0).toUpperCase() + mismatch.slice(1) } : null;
      };
      if (provider === 'brave') {
        const refusal = refused('brave');
        if (refusal) return refusal;
        const url = new URL('https://api.search.brave.com/res/v1/web/search');
        url.searchParams.set('q', 'test');
        url.searchParams.set('count', '1');
        const r = await fetch(url, {
          headers: { Accept: 'application/json', 'X-Subscription-Token': value },
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) {
          // Brave signals a bad token as 422 SUBSCRIPTION_TOKEN_INVALID, not
          // 401/403, so the error code has to be checked too.
          const j = await r.json().catch(() => ({})) as { error?: { code?: string } };
          const rejected = r.status === 401 || r.status === 403
            || j?.error?.code === 'SUBSCRIPTION_TOKEN_INVALID';
          return { ok: false, message: rejected ? 'Key rejected — check it\'s correct and active' : `Request failed (${r.status})` };
        }
        return { ok: true, message: '✓ Brave Search key valid' };
      }
      if (provider === 'keenable') {
        // keenableSearch sends only a keen_ value and runs keyless otherwise,
        // so any other key is not a rejected key, just one that goes unused.
        if (!isKeenableKey(value)) {
          return { ok: false, message: 'Not a Keenable key (they start with keen_) — searches run keyless without one' };
        }
        const r = await fetch('https://api.keenable.ai/v1/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-Key': value, 'X-Keenable-Title': 'subwave' },
          body: JSON.stringify({ query: 'test', max_results: 1 }),
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) {
          return { ok: false, message: r.status === 401 || r.status === 403 ? 'Key rejected — check it\'s correct and active' : `Request failed (${r.status})` };
        }
        return { ok: true, message: '✓ Keenable key valid' };
      }
      if (provider === 'firecrawl') {
        // firecrawlSearch refuses anything but an fc- key, so another provider's
        // key is not sent here either.
        if (!isFirecrawlKey(value)) {
          return { ok: false, message: 'Not a Firecrawl key (they start with fc-)' };
        }
        // credit-usage rather than a search, which would spend credits on every
        // click. It answers a bad key with a 401 all the same.
        const r = await fetch('https://api.firecrawl.dev/v2/team/credit-usage', {
          headers: { Authorization: `Bearer ${value}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) {
          return { ok: false, message: r.status === 401 || r.status === 403 ? 'Key rejected — check it\'s correct and active' : `Request failed (${r.status})` };
        }
        // A 200 proves the key, not its balance, so the count goes in the message
        // and a drained key doesn't read as valid. A body without a count stays a
        // plain pass: the key itself was accepted.
        const j = await r.json().catch(() => ({})) as { data?: { remainingCredits?: unknown } };
        const left = j?.data?.remainingCredits;
        if (typeof left !== 'number' || !Number.isFinite(left)) {
          return { ok: true, message: '✓ Firecrawl key valid' };
        }
        if (left <= 0) return { ok: false, message: 'Firecrawl key valid, but it has no credits left' };
        return { ok: true, message: `✓ Firecrawl key valid · ${left} credit${left === 1 ? '' : 's'} left` };
      }
      if (provider === 'outcrawl') {
        // Outcrawl searches refuse anything but an ock_ key, so the probe does too.
        const refusal = refused('outcrawl');
        if (refusal) return refusal;
        // A one-result search, the cheapest call that proves the key.
        const { url, init } = buildOutcrawlRequest({ query: 'test', apiKey: value, limit: 1 });
        const r = await fetch(url, { ...init, signal: AbortSignal.timeout(10000) });
        if (!r.ok) {
          // Outcrawl's error body is { code, message, details }, and its docs map
          // no HTTP status to a code, so a documented code decides first.
          // `quota_exceeded` is a plan ceiling, either requests per minute or
          // monthly credits, so the message names both. A body without a code
          // falls back to the status.
          const j = await r.json().catch(() => ({})) as { code?: unknown };
          const code = typeof j?.code === 'string' ? j.code : '';
          if (code === 'unauthorized' || r.status === 401 || r.status === 403) {
            return { ok: false, message: 'Key rejected — check it\'s correct and active' };
          }
          if (code === 'quota_exceeded') {
            return { ok: false, message: 'Outcrawl key valid, but the account is over its plan limit (monthly credits or requests per minute)' };
          }
          if (r.status === 402) return { ok: false, message: 'Outcrawl key valid, but it has no credits left' };
          return { ok: false, message: `Request failed (${r.status})` };
        }
        return { ok: true, message: '✓ Outcrawl key valid' };
      }
      if (provider === 'specstream') {
        // SpecStream searches refuse anything but an ss_ key, so the probe does too.
        const refusal = refused('specstream');
        if (refusal) return refusal;
        // A one-result search, the cheapest call that proves the key.
        const { url, init } = buildSpecStreamRequest({ query: 'test', apiKey: value, limit: 1 });
        const r = await fetch(url, { ...init, signal: AbortSignal.timeout(10000) });
        if (!r.ok) {
          // SpecStream's public docs give no error body to read and no meaning
          // for a keyed 401/403; a 402 is documented only for a keyless call and
          // for a per-end-user cap this probe never sets. So the status alone
          // decides, and neither 402 nor 403 calls the key valid: each names
          // only what the status proves, a refused payment or a refused key.
          if (r.status === 401) return { ok: false, message: 'Key rejected — check it\'s correct and active' };
          if (r.status === 402) return { ok: false, message: 'SpecStream would not charge for the search (402) — check the account\'s balance and spending limits' };
          if (r.status === 403) return { ok: false, message: 'SpecStream refused this key (403) — check it\'s active and allowed to spend' };
          return { ok: false, message: `Request failed (${r.status})` };
        }
        return { ok: true, message: '✓ SpecStream key valid' };
      }
      if (provider === 'searchapi') {
        // SearchApi searches refuse a key carrying another provider's prefix, so
        // the probe does too.
        const refusal = refused('searchapi');
        if (refusal) return refusal;
        // The account endpoint rather than a search, which would spend a search
        // on every click. It answers a bad key with a 401 all the same.
        const r = await fetch('https://www.searchapi.io/api/v1/me', {
          headers: { Accept: 'application/json', Authorization: `Bearer ${value}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) {
          return { ok: false, message: r.status === 401 || r.status === 403 ? 'Key rejected — check it\'s correct and active' : `Request failed (${r.status})` };
        }
        // A 200 proves the key, not its balance, so the count goes in the message
        // and a drained key doesn't read as valid. A body without a count stays a
        // plain pass: the key itself was accepted.
        const j = await r.json().catch(() => ({})) as { account?: { remaining_searches?: unknown } };
        const left = j?.account?.remaining_searches;
        if (typeof left !== 'number' || !Number.isFinite(left)) {
          return { ok: true, message: '✓ SearchApi key valid' };
        }
        if (left <= 0) return { ok: false, message: 'SearchApi key valid, but it has no searches left' };
        return { ok: true, message: `✓ SearchApi key valid · ${left} search${left === 1 ? '' : 'es'} left` };
      }
      const refusal = refused('tavily');
      if (refusal) return refusal;
      const r = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${value}` },
        body: JSON.stringify({ query: 'test', max_results: 1 }),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) {
        return { ok: false, message: r.status === 401 || r.status === 403 ? 'Key rejected — check it\'s correct and active' : `Request failed (${r.status})` };
      }
      return { ok: true, message: '✓ Tavily key valid' };
    }
    case 'EMBEDDING_API_KEY': {
      const embCfg = settings.get().embedding || {};
      const r = await probeEmbeddingConfig({
        provider: embCfg.provider || undefined,
        model: embCfg.model || undefined,
        baseUrl: embCfg.baseUrl || undefined,
        ollamaUrl: embCfg.ollamaUrl || undefined,
        apiKey: value,
      });
      return {
        ok: r.code === 'ok',
        message: r.code === 'ok'
          ? `✓ Embeddings working${r.dim ? ` (${r.dim}-dim)` : ''}`
          : r.message,
      };
    }
    case 'LASTFM_API_KEY': {
      const url = `https://ws.audioscrobbler.com/2.0/?method=artist.getinfo&artist=Radiohead&api_key=${encodeURIComponent(value)}&format=json`;
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const j = await r.json().catch(() => null) as { error?: number; message?: string } | null;
      if (!r.ok || j?.error) {
        // A refused key reads as the tagging run reads it (lastfm-tag-policy.ts):
        // a valid key without Pro answers 33 here, and still scrobbles.
        const refusal = lastfmKeyRefusal(j);
        return { ok: false, message: refusal ? lastfmKeyTestMessage(refusal) : (j?.message || `Request failed (${r.status})`) };
      }
      // The configured key reading now is asked again by the next tagging run,
      // even if Last.fm refused it earlier in the process (lastfm.ts). Another
      // value passing says nothing about the key the runs send.
      if (value === resolveLastfmApiKey().trim()) forgetLastfmRefusal();
      return { ok: true, message: '✓ Last.fm API key valid' };
    }
    case 'LISTENBRAINZ_USER_TOKEN': {
      const r = await fetch(`${listenbrainzApiBase()}/validate-token`, {
        headers: { Authorization: `Token ${value}` },
        signal: AbortSignal.timeout(8000),
      });
      const j = await r.json().catch(() => ({})) as { valid?: boolean; user_name?: string; message?: string };
      if (!j.valid) {
        return { ok: false, message: 'Token not valid — check your ListenBrainz user token' };
      }
      return { ok: true, message: `✓ ListenBrainz token valid${j.user_name ? ` · user: ${j.user_name}` : ''}` };
    }
    case 'DISCOGS_TOKEN': {
      const r = await fetch('https://api.discogs.com/oauth/identity', {
        headers: { Authorization: `Discogs token=${value}`, 'User-Agent': 'subwave/1.0 +https://github.com/perminder-klair/subwave' },
        signal: AbortSignal.timeout(8000),
      });
      // 401 or 403 is the token refused, as the year lookup reads it (music/discogs.ts).
      if (!r.ok) {
        return { ok: false, message: r.status === 401 || r.status === 403 ? 'Token rejected — check your Discogs personal access token' : `Request failed (${r.status})` };
      }
      const j = await r.json().catch(() => ({})) as { username?: string };
      return { ok: true, message: `✓ Discogs token valid${j.username ? ` · user: ${j.username}` : ''}` };
    }
    default: {
      // A fixed-endpoint gateway's model list, with the key as a Bearer; no
      // model is called, as in the CLI's probeGatewayModels. Requesty's list is
      // public, but a bearer it can't verify is a 403 ("Invalid authorization
      // token"), so 401 and 403 both read as a rejected key.
      const gw = OPENAI_COMPATIBLE_GATEWAYS.find(g => g.envVar === key);
      if (!gw) return { ok: false, message: `No probe defined for ${key}` };
      const r = await fetch(`${gw.openaiCompatible.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${value}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) {
        return { ok: false, message: r.status === 401 || r.status === 403 ? 'Key rejected — check it\'s correct and active' : `Request failed (${r.status})` };
      }
      return { ok: true, message: `✓ ${gw.label} key valid` };
    }
  }
}

// Probe a key against its provider WITHOUT saving. Always 200s with
// { ok, message, latencyMs }: a bad key is a normal, actionable answer.
router.post('/settings/secrets/test', requireAdmin, async (req, res) => {
  const { key, value, provider } = req.body || {};
  if (!key || typeof key !== 'string') {
    return res.status(400).json({ ok: false, message: 'key is required', latencyMs: 0 });
  }
  if (!(SECRET_ENV_KEYS as readonly string[]).includes(key)) {
    return res.status(400).json({ ok: false, message: `Unknown key: ${key}`, latencyMs: 0 });
  }
  let targetValue = typeof value === 'string' ? value.trim() : '';
  if (!targetValue) {
    // No value supplied: fall back to the key already in the environment.
    const envValue = (process.env[key] || '').trim();
    if (!envValue) {
      return res.status(400).json({ ok: false, message: 'value is required when key is not set in environment', latencyMs: 0 });
    }
    targetValue = envValue;
  }
  const issue = secretValueIssue(targetValue);
  if (issue) return res.json({ ok: false, message: issue, latencyMs: 0 });
  const t0 = Date.now();
  try {
    const result = await probeKey(
      key as (typeof SECRET_ENV_KEYS)[number],
      targetValue,
      typeof provider === 'string' ? provider : undefined,
    );
    res.json({ ok: result.ok, message: result.message, latencyMs: Date.now() - t0 });
  } catch (err: unknown) {
    res.json({ ok: false, message: (err as { message?: string })?.message || 'probe failed', latencyMs: Date.now() - t0 });
  }
});


// Liveness + loaded model list for a locca / openai-compatible server, so the
// wizard can auto-fill the model field. `?baseUrl=` overrides the locca
// default. Always 200s with { reachable, models, baseUrl }.
router.get('/settings/llm/discover', requireAdmin, async (req, res) => {
  const baseUrl =
    String(req.query.baseUrl || '').trim().replace(/\/+$/, '') ||
    llmProvider.DEFAULT_LOCCA_BASE_URL;
  try {
    const r = await fetchWithTimeout(`${baseUrl}/models`, { timeoutMs: 3000, bodyDeadline: true });
    if (!r.ok) {
      return res.json({ reachable: false, models: [], baseUrl, error: `HTTP ${r.status}` });
    }
    const data = (await r.json()) as { data?: unknown };
    const models = Array.isArray(data?.data)
      ? (data.data as { id?: unknown }[]).map((m) => m?.id).filter((id): id is string => typeof id === 'string')
      : [];
    res.json({ reachable: true, models, baseUrl });
  } catch (err: unknown) {
    res.json({ reachable: false, models: [], baseUrl, error: (err as { message?: string })?.message || 'unreachable' });
  }
});

// 'set' is getRedacted()'s sentinel and means "the value already on file", read
// here exactly as applyLlmLegPatch reads it on the save path. Never throws.
function hasRedactedHeader(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  return Object.values(raw as Record<string, unknown>).some((v) => v === 'set');
}

function resolveProbeHeaders(raw: unknown, stored: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const onFile = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  for (const name of Object.keys(raw as Record<string, unknown>)) {
    const v = (raw as Record<string, unknown>)[name];
    const resolved = v === 'set' ? onFile[name.trim()] : v;
    if (typeof resolved === 'string' && resolved.trim()) out[name.trim()] = resolved.trim();
  }
  return out;
}

// Live probe for an openai-compatible key; always 200s and never saves the key.
// `headers` mirrors settings llm.headers (#1618) so the probe asks the same
// question the live path does: a gateway routing on a header rejects a call
// without it.
router.post('/settings/llm/probe-compat', requireAdmin, async (req, res) => {
  const { apiKey, baseUrl, model, headers, provider } = req.body || {};
  if (!baseUrl || typeof baseUrl !== 'string' || !baseUrl.trim()) {
    return res.status(400).json({ ok: false, message: 'baseUrl is required', latencyMs: 0 });
  }
  if (!model || typeof model !== 'string' || !model.trim()) {
    return res.status(400).json({ ok: false, message: 'model is required', latencyMs: 0 });
  }
  const t0 = Date.now();
  try {
    const typedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    // A 'set' header, like a blank key, means the stored leg must be read.
    const needsStored = !typedKey || hasRedactedHeader(headers);
    let resolvedApiKey = typedKey;
    let storedHeaders: unknown;
    if (needsStored) {
      await settings.load();
      const s = settings.get();
      const fallbackUrl = (s.llm?.fallback?.baseUrl || '').trim().replace(/\/+$/, '');
      const targetUrl = baseUrl.trim().replace(/\/+$/, '');
      // Match the target server to a leg, then read that leg's inline key
      // (#657) and stored headers (#1618), so the fallback editor resolves its
      // own sentinels. Defaults to the primary when no URL matches.
      const isFallback = Boolean(targetUrl) && targetUrl === fallbackUrl;
      const legProvider = isFallback ? s.llm?.fallback?.provider : s.llm?.provider;
      storedHeaders = isFallback ? s.llm?.fallback?.headers : s.llm?.headers;
      if (!resolvedApiKey) resolvedApiKey = settings.llmKeyFor(legProvider || 'openai-compatible');
    }

    const probeHeaders = llmProvider.customHeaders({
      headers: resolveProbeHeaders(headers, storedHeaders),
    });

    const m = createOpenAI({
      apiKey: resolvedApiKey || 'no-key',
      baseURL: baseUrl.trim().replace(/\/+$/, ''),
      ...(probeHeaders ? { headers: probeHeaders } : {}),
    }).chat(model.trim());
    await generateText({
      model: m,
      prompt: 'Reply with the single word OK.',
      maxOutputTokens: 32,
      abortSignal: AbortSignal.timeout(15000),
    });
    res.json({ ok: true, message: '✓ Model responded', latencyMs: Date.now() - t0 });
  } catch (err: unknown) {
    // `provider` is optional: only a locca leg names itself.
    const name = provider === 'locca' ? 'locca' : 'the server';
    res.json({ ok: false, message: briefLlmError(err, { url: baseUrl.trim(), name }), latencyMs: Date.now() - t0 });
  }
});

// What a DJ Brain key includes (brain only, or brain + studio voice), so the
// one-key setup wires the voice only for a plan that has one. A blank key reads
// the openai-compatible key on file. Always 200s; never saves.
router.post('/settings/dj-brain/check', requireAdmin, async (req, res) => {
  const { apiKey, baseUrl } = req.body || {};
  if (!baseUrl || typeof baseUrl !== 'string' || !baseUrl.trim()) {
    return res.status(400).json({ ok: false, voice: false, message: 'baseUrl is required', latencyMs: 0 });
  }
  let key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key) {
    await settings.load();
    key = settings.llmKeyFor('openai-compatible');
  }
  res.json(await checkDjBrain(baseUrl, key));
});

// Providers whose model API returns one mixed chat+embedding list with no type
// flag, so scope=embedding has to trim them by the name heuristic below. Every
// fixed-endpoint gateway is one: its {base}/models list is passed through whole.
const MIXED_MODEL_LIST_PROVIDERS = new Set([
  'ollama', 'openai-compatible', 'locca', ...OPENAI_COMPATIBLE_GATEWAYS.map(gw => gw.id),
]);

// Name heuristic: almost all embedding models carry "embed", the rest come from
// a short list of families. An unmatched model can still be typed by hand.
function looksLikeEmbeddingModel(id: string): boolean {
  const s = id.toLowerCase();
  if (s.includes('embed')) return true; // nomic-embed-text, mxbai-embed-large, text-embedding-3-*, *-arctic-embed
  return /(^|[/:_-])(bge|gte|e5|all-minilm|minilm|instructor)([/:_-]|$)/.test(s);
}

// Discover available models for any provider. Query: provider (required),
// baseUrl, ollamaUrl, scope. Always 200s with { ok, models, provider, error? }.
router.get('/settings/llm/models', requireAdmin, async (req, res) => {
  const provider = String(req.query.provider || '').trim();
  if (!provider) {
    return res.json({ ok: false, models: [], provider: '', error: 'provider is required' });
  }
  const baseUrl = String(req.query.baseUrl || '').trim().replace(/\/+$/, '');
  const ollamaUrl = String(req.query.ollamaUrl || '').trim().replace(/\/+$/, '');
  const scope = String(req.query.scope || '').trim(); // 'embedding' | '' (chat)
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);

  const resolveKey = (envName: string) => (process.env[envName] || '').trim() || '';
  // The self-hosted server asked, to explain a connection that fails
  // (setup/llm-reach-policy.ts); empty for a cloud API.
  let target = '';
  let targetName = 'the server';

  try {
    let models: string[] = [];

    switch (provider) {
      case 'ollama': {
        const url = ollamaUrl || config.ollama.url || 'http://localhost:11434';
        target = url;
        targetName = 'Ollama';
        const r = await fetch(`${url}/api/tags`, { signal: ctrl.signal });
        if (!r.ok) throw new Error(`Ollama HTTP ${r.status}`);
        const data = (await r.json()) as { models?: unknown };
        models = Array.isArray(data?.models)
          ? (data.models as { name?: unknown }[]).map((m) => m?.name).filter((n): n is string => typeof n === 'string')
          : [];
        break;
      }

      case 'openai-compatible':
      case 'locca': {
        const url = baseUrl
          || (provider === 'locca' ? llmProvider.DEFAULT_LOCCA_BASE_URL : '');
        if (!url) throw new Error('baseUrl is required for openai-compatible');
        target = url;
        if (provider === 'locca') targetName = 'locca';
        await settings.load();
        // Inline key from the per-provider map (#657): both legs of a provider
        // share one entry, so it resolves by provider id, not by baseUrl.
        const apiKey = settings.llmKeyFor(provider);
        const headers: Record<string, string> = {};
        if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
        const saved = settings.get().llm;
        const fallback = saved?.fallback;
        const isFallback = fallback?.provider === provider && fallback?.baseUrl === url;
        const configured = isFallback ? fallback?.headers : saved?.headers;
        if ((isFallback || (saved?.provider === provider && saved?.baseUrl === url)) && configured) {
          Object.assign(headers, llmProvider.customHeaders({ headers: configured }));
        }
        const r = await fetch(`${url}/models`, { signal: ctrl.signal, headers });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = (await r.json()) as { data?: unknown };
        models = Array.isArray(data?.data)
          ? (data.data as { id?: unknown }[]).map((m) => m?.id).filter((id): id is string => typeof id === 'string')
          : [];
        break;
      }

      case 'openai': {
        const apiKey = resolveKey('OPENAI_API_KEY');
        if (!apiKey) throw new Error('OPENAI_API_KEY not set');
        const r = await fetch('https://api.openai.com/v1/models', {
          signal: ctrl.signal,
          headers: { 'Authorization': `Bearer ${apiKey}` },
        });
        if (!r.ok) throw new Error(`OpenAI HTTP ${r.status}`);
        const data = (await r.json()) as { data?: unknown };
        models = Array.isArray(data?.data)
          ? (data.data as { id?: unknown }[])
              .map((m) => m?.id)
              .filter((id): id is string => typeof id === 'string')
              .filter((id: string) => scope === 'embedding' ? id.startsWith('text-embedding-') : !id.startsWith('text-embedding-'))
              .sort()
          : [];
        break;
      }

      case 'anthropic': {
        const apiKey = resolveKey('ANTHROPIC_API_KEY');
        if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set');
        const r = await fetch('https://api.anthropic.com/v1/models?limit=100', {
          signal: ctrl.signal,
          headers: {
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
        });
        if (!r.ok) throw new Error(`Anthropic HTTP ${r.status}`);
        const data = (await r.json()) as { data?: unknown };
        models = Array.isArray(data?.data)
          ? (data.data as { id?: unknown }[]).map((m) => m?.id).filter((id): id is string => typeof id === 'string').sort()
          : [];
        break;
      }

      case 'google': {
        const apiKey = resolveKey('GOOGLE_GENERATIVE_AI_API_KEY');
        if (!apiKey) throw new Error('GOOGLE_GENERATIVE_AI_API_KEY not set');
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`, {
          signal: ctrl.signal,
        });
        if (!r.ok) throw new Error(`Google HTTP ${r.status}`);
        const data = (await r.json()) as { models?: unknown };
        models = Array.isArray(data?.models)
          ? (data.models as { supportedGenerationMethods?: unknown; name?: unknown }[])
              .filter((m) => {
                const methods: string[] = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
                return scope === 'embedding'
                  ? methods.includes('embedContent')
                  : methods.includes('generateContent');
              })
              .map((m) => String(m?.name || '').replace(/^models\//, ''))
              .filter(Boolean)
              .sort()
          : [];
        break;
      }

      case 'deepseek': {
        const apiKey = resolveKey('DEEPSEEK_API_KEY');
        if (!apiKey) throw new Error('DEEPSEEK_API_KEY not set');
        const r = await fetch('https://api.deepseek.com/v1/models', {
          signal: ctrl.signal,
          headers: { 'Authorization': `Bearer ${apiKey}` },
        });
        if (!r.ok) throw new Error(`DeepSeek HTTP ${r.status}`);
        const data = (await r.json()) as { data?: unknown };
        models = Array.isArray(data?.data)
          ? (data.data as { id?: unknown }[]).map((m) => m?.id).filter((id): id is string => typeof id === 'string').sort()
          : [];
        break;
      }

      // Cloud TTS only: the model field under Settings → TTS.
      case 'elevenlabs': {
        // Same resolution as voice discovery and speech: a key saved in
        // Settings counts when ElevenLabs is the cloud provider, else the env.
        await settings.load();
        const apiKey = elevenLabsKey().trim();
        if (!apiKey) throw new Error('ElevenLabs API key not set');
        const r = await fetch('https://api.elevenlabs.io/v1/models', {
          signal: ctrl.signal,
          headers: { 'xi-api-key': apiKey },
        });
        if (!r.ok) throw new Error(`ElevenLabs HTTP ${r.status}`);
        models = elevenLabsTtsModelIds(await r.json());
        break;
      }

      case 'openrouter': {
        const url = scope === 'embedding'
          ? 'https://openrouter.ai/api/v1/models?output_modalities=embeddings'
          : 'https://openrouter.ai/api/v1/models';
        const r = await fetch(url, { signal: ctrl.signal });
        if (!r.ok) throw new Error(`OpenRouter HTTP ${r.status}`);
        const data = (await r.json()) as { data?: unknown };
        models = Array.isArray(data?.data)
          ? (data.data as { id?: unknown }[]).map((m) => m?.id).filter((id): id is string => typeof id === 'string').sort()
          : [];
        break;
      }

      case 'gateway': {
        // Use the SDK's getAvailableModels() rather than a hand-rolled URL, so
        // the key/OIDC resolves exactly as the registry's createGateway does.
        // No apiKey falls through to env / OIDC credentials.
        const apiKey = resolveKey('AI_GATEWAY_API_KEY');
        const gw = createGateway({
          ...(apiKey ? { apiKey } : {}),
          fetch: (u: string | URL | Request, init?: RequestInit) => fetch(u, { ...init, signal: ctrl.signal }),
        });
        const { models: gwModels } = await gw.getAvailableModels();
        models = (Array.isArray(gwModels) ? gwModels : [])
          .filter((m: { modelType?: unknown }) => {
            if (!scope) return true;
            const t = m?.modelType;
            return scope === 'embedding' ? t === 'embedding' : t !== 'embedding';
          })
          .map((m: { id?: unknown }) => m?.id)
          .filter((id): id is string => typeof id === 'string')
          .sort();
        break;
      }

      default: {
        // A fixed-endpoint OpenAI-compatible gateway: {base}/models with its key
        // as a Bearer.
        const gw = openaiCompatibleGateway(provider);
        if (!gw) return res.json({ ok: false, models: [], provider, error: `unknown provider: ${provider}` });
        const apiKey = resolveKey(gw.envVar);
        if (!apiKey) throw new Error(`${gw.envVar} not set`);
        const r = await fetch(`${gw.openaiCompatible.baseUrl}/models`, {
          signal: ctrl.signal,
          headers: { 'Authorization': `Bearer ${apiKey}` },
        });
        if (!r.ok) throw new Error(`${gw.label} HTTP ${r.status}`);
        const data = (await r.json()) as { data?: unknown };
        models = Array.isArray(data?.data)
          ? (data.data as { id?: unknown }[]).map((m) => m?.id).filter((id): id is string => typeof id === 'string').sort()
          : [];
        break;
      }
    }

    // Mixed-list providers only; the rest were already filtered by their API.
    if (scope === 'embedding' && MIXED_MODEL_LIST_PROVIDERS.has(provider)) {
      models = models.filter(looksLikeEmbeddingModel);
    }

    res.json({ ok: true, models, provider });
  } catch (err: unknown) {
    const hint = target ? unreachableLlmHint(err, target, targetName) : null;
    res.json({ ok: false, models: [], provider, error: hint || (err as { message?: string })?.message || 'discovery failed' });
  } finally {
    clearTimeout(timer);
  }
});

// Test whether the configured (or supplied) embedding endpoint can actually
// embed, before a long tagging run. Body overrides test unsaved form values;
// omitted fields fall back to settings.embedding then llm. POST rather than
// query params so the bearer token never rides a URL access logs capture.
// Always 200s with { ok, dim, code, message }.
router.post('/settings/embedding/probe', requireAdmin, async (req, res) => {
  const overrides: Partial<EmbeddingCfg> = {};
  for (const k of ['provider', 'model', 'baseUrl', 'ollamaUrl', 'apiKey'] as const) {
    const v = (req.body || {})[k];
    if (typeof v === 'string' && v.trim()) overrides[k] = v.trim();
  }
  const keyIssue = overrides.apiKey ? secretValueIssue(overrides.apiKey) : null;
  if (keyIssue) return res.json({ ok: false, dim: null, code: 'invalid', message: keyIssue });
  if ((req.body || {}).headers !== undefined) {
    try {
      const saved = settings.get().embedding?.headers || {};
      // An empty map inherits the chat leg's headers only when the probe
      // targets the same service — resolveEmbeddingCfg owns that rule.
      overrides.headers = applyCustomHeadersPatch(saved, req.body.headers, 'embedding');
    } catch (err: unknown) {
      return res.json({ ok: false, dim: null, code: 'invalid', message: (err as Error).message });
    }
  }
  try {
    const r = await probeEmbeddingConfig(overrides);
    let message = r.message;
    // Test-only: a not-yet-pulled Ollama model is auto-pulled on the next run.
    // Kept out of the shared actionableMessage, which the tagger reuses only
    // AFTER an auto-pull has already failed.
    if (r.code === 'not_found' && r.provider === 'ollama') {
      message += '\n  You can ignore this — the tagger pulls this model automatically when you start a run.';
    }
    res.json({ ok: r.code === 'ok', dim: r.dim ?? null, code: r.code, message });
  } catch (err: unknown) {
    res.json({ ok: false, dim: null, code: 'unknown', message: (err as { message?: string })?.message || 'probe failed' });
  }
});
