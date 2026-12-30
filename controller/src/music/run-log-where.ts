// Where a run's steps run, for the run log's "Runs on" lines and its banner: each
// machine named by the host the operator configured, never a credential, path or
// query string (run-log-format.ts hostOf). It reads config and the LLM legs, so
// it sits apart from the pure wording.

import { config } from '../config.js';
import {
  DEFAULT_LOCCA_BASE_URL, embeddingBaseUrl, embeddingProviderInfo, fallbackLeg, primaryLeg, resolveEmbeddingCfg, type Leg,
} from '../llm/provider.js';
import { TAG_CALL_KIND } from '../schemas/llm-call-models.js';
import { hostOf } from './run-log-format.js';

// A model id without its provider ("openai-compatible:qwen3" → "qwen3").
export function modelName(label: string): string {
  return label.slice(label.indexOf(':') + 1);
}

// "music server at music.local:4533": any Subsonic server, or the music router.
export function musicServerWhere(): string {
  const host = hostOf(config.navidrome.url);
  return host ? `music server at ${host}` : 'music server';
}

// The server a provider's calls go to. Only the self-hosted providers read a
// base URL: a hosted one ignores an address left over from an earlier choice.
function providerWhere(provider: string, selfHosted: string): string {
  const own = provider === 'ollama' || provider === 'openai-compatible' || provider === 'locca';
  return (own ? hostOf(selfHosted) : null) ?? `the ${provider} API`;
}

// "LLM qwen3 at llm.local:11434".
export function llmWhere(leg: Pick<Leg, 'cfg' | 'label'>): string {
  const { provider, ollamaUrl, baseUrl } = leg.cfg;
  const url = provider === 'ollama' ? ollamaUrl || config.ollama.url
    : provider === 'locca' ? baseUrl || DEFAULT_LOCCA_BASE_URL : baseUrl;
  return `LLM ${modelName(leg.label)} at ${providerWhere(provider, url)}`;
}

// The LLMs a run may ask, for its banner: a configured fallback counts, since a
// call can fail over to it even when it takes no share of the work.
export function taggingLlms(): string[] {
  const fb = fallbackLeg(TAG_CALL_KIND);
  return [llmWhere(primaryLeg(TAG_CALL_KIND)), ...(fb ? [`${llmWhere(fb)} (fallback)`] : [])];
}

// The LLMs that share a step's work (tag.ts resolveTagConsumers).
export function llmsSharing(consumers: ReadonlyArray<{ pin?: 'primary' | 'fallback' }>): string {
  const fb = consumers.some(c => c.pin === 'fallback') ? fallbackLeg(TAG_CALL_KIND) : null;
  return [llmWhere(primaryLeg(TAG_CALL_KIND)), ...(fb ? [llmWhere(fb)] : [])].join(' and ');
}

// "embeddings bge-m3 at embed.local:8090".
export function embeddingsWhere(): string {
  const cfg = resolveEmbeddingCfg();
  const info = embeddingProviderInfo();
  return `embeddings ${info.model} at ${providerWhere(cfg.provider, info.ollamaUrl || embeddingBaseUrl(cfg))}`;
}

// The analyzer a run plans to use, before any probe: the sidecar is tried first,
// then the worker inside this controller (analyzer.ts resolveBackend).
export function analyzerWhere(): string {
  const host = hostOf(config.analyzer.urls[0]);
  const local = config.analyzer.python ? 'the analysis worker inside this controller' : '';
  return [host ? `analyzer at ${host}` : '', local].filter(Boolean).join(', or ') || 'analyzer';
}
