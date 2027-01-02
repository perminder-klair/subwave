// A leg contains config, model and log label. withFailover owns primary/fallback
// error eligibility; see core/failover.ts and discussion #320.

import * as settings from '../../../settings.js';
import { languageModel, resolveModelId, ollamaBaseUrl, chatBaseUrl, llmCfg, activeModelLabel } from './registry.js';
import { capabilitiesFor, discoveryStepsFor, DISCOVERY_STEPS_MIN } from './capabilities.js';
import { resolveCompatibleMode, detectCompatibleMode, type CompatDetection } from './compat-detect.js';
import { callModelFor, pickCallKind } from '../../../schemas/llm-call-models.js';

export interface Leg {
  cfg: any;       // the resolved llm config for this leg
  model: any;     // AI SDK LanguageModel — honours the operator reasoning toggle
  // Reasoning-disabled variant for forced-tool / structured legs (picker, done-
  // tool, objectViaToolCall). Identical to `model` for every provider that can
  // suppress thinking per-call; a separate instance where the no-think body is
  // bound at construction (OpenRouter, local openai-compatible/locca, and a leg
  // with tool-call overrides, #2296). Lets the DJ's free-text keep reasoning
  // while the picker runs no-think — no operator knowledge required.
  noThinkModel: any;
  label: string;  // `provider:modelId` for /debug records
  // The server this leg's calls go to, set by withFailover on the leg it hands
  // an attempt: what core/on-air-priority.ts tells two calls apart by.
  targetId?: string;
}

// The `provider:modelId` label a leg's telemetry rows carry (`model` on every
// recentCalls row), resolved the same way the call itself resolves its model —
// so a reader matching rows to a leg compares like with like (a blank Ollama
// model is config.ollama.model here too).
export function legLabel(cfg: any): string {
  try {
    return `${cfg.provider}:${resolveModelId(cfg)}`;
  } catch {
    return `${cfg.provider}:(unset)`;
  }
}

// The map of per-call models a stored leg routes by: its `callModels` while
// its `callRouting` switch is on, else none (the map is kept for later).
function routedModels(stored: any): Record<string, string> | undefined {
  return stored?.callRouting === true ? stored.callModels as Record<string, string> | undefined : undefined;
}

// The model a call of `kind` runs on instead of the stored leg's own, or
// undefined. It goes onto the RAW stored leg, before resolveCompatibleMode:
// an Auto-detect openai-compatible leg's mode is detected per model id, so a
// routed `claude-…` behind a LAN proxy is hosted even when the leg's own
// local model is not.
function callModelOf(stored: any, kind?: string): string | undefined {
  return kind ? callModelFor(routedModels(stored), kind) : undefined;
}

// Every primary leg a call can run on now, the leg's own model and each
// per-call model, for the failover's sticky window (a window judged on one of
// them stays while any of them is current).
export function currentPrimaryLegs(): Leg[] {
  const legs: Leg[] = [];
  try { legs.push(primaryLeg()); } catch { /* misconfigured: none */ }
  for (const kind of Object.keys(routedModels(settings.get().llm) ?? {})) {
    try { legs.push(primaryLeg(kind)); } catch { /* skip */ }
  }
  return legs;
}

// The active primary leg. Throws on a misconfigured primary (empty model on a
// cloud provider) exactly as languageModel() does today — that's a hard error
// the caller surfaces, not something to silently route around.
// `kind` (the call's telemetry kind) picks the leg's per-call model when
// its `callModels` names one (schemas/llm-call-models.ts); everything else
// about the leg, provider and credentials included, stays the leg's.
export function primaryLeg(kind?: string): Leg {
  const cfg = llmCfg(callModelOf(settings.get().llm, kind));
  return { cfg, model: languageModel(cfg), noThinkModel: languageModel(cfg, { forceNoThink: true }), label: legLabel(cfg) };
}

// The label of the model a track pick runs on now: the primary's per-call
// model for the active Music selection route, else the leg's own. Doctor's
// model checks and /stats name this, never the leg's own model alone.
export function pickModelLabel(): string {
  try { return primaryLeg(pickCallKind(settings.get().llm?.trackSelection)).label; } catch { return activeModelLabel(); }
}

// The optional backup leg, or null when no usable fallback is configured.
// Built lazily — only after a primary failure — so a disabled or misconfigured
// fallback never affects healthy calls. A bad config (e.g. cloud provider with
// no model) degrades to "no fallback" rather than throwing over the primary's
// own error. `kind` picks the backup leg's own per-call model, as above.
export function fallbackLeg(kind?: string): Leg | null {
  const stored = settings.get().llm?.fallback;
  if (!stored || !stored.enabled) return null;
  // Resolve the fallback's inline key per-provider (issue #657) — the stored
  // fallback.apiKey slot is legacy/empty now. Empty → its env var, as before.
  const model = callModelOf(stored, kind);
  const cfg = resolveCompatibleMode({ ...stored, ...(model ? { model } : {}), apiKey: settings.llmKeyFor(stored.provider) });
  try {
    return { cfg, model: languageModel(cfg), noThinkModel: languageModel(cfg, { forceNoThink: true }), label: legLabel(cfg) };
  } catch {
    return null;
  }
}

// The discovery budget a PROMPT may honestly promise the model.
//
// The system prompt is built once, before withFailover has chosen a leg, so a
// station whose fallback runs a different provider can have its prompt written
// against the primary's budget and then executed on the backup's. Take the
// MINIMUM across every leg that could run, because the two directions are not
// equally safe: under-promising costs a round the model could have used, while
// over-promising tells it to plan a second look it will never get and leaves it
// cornered at the forced commit — the exact failure the narrow wording exists
// to prevent.
//
// Non-throwing: a misconfigured leg falls to the floor rather than taking down
// a prompt build.
export function promptDiscoverySteps(): number {
  let steps: number;
  try {
    steps = discoveryStepsFor(llmCfg());
  } catch {
    return DISCOVERY_STEPS_MIN;
  }
  const stored = settings.get().llm?.fallback;
  if (stored?.enabled) {
    try {
      steps = Math.min(steps, discoveryStepsFor(resolveCompatibleMode(stored)));
    } catch {
      return DISCOVERY_STEPS_MIN;
    }
  }
  return steps;
}

// Cheap liveness check for a leg's host, used by the dual-LLM tagger to decide
// whether to spin up a second consumer before committing a long run to it
// (discussion #320). A self-hosted box that's switched off should fail fast here
// rather than after a batch of connect timeouts. Any HTTP answer — even 401/404
// — means the host is up; only a connection/DNS/timeout failure is "down". Cloud
// providers can't be cheaply probed and are assumed reachable; an outage there
// surfaces mid-run and the consumer is dropped then. Which providers are
// probed, and how, is a capability fact (`reachabilityProbe`).
export async function probeLegReachable(leg: Leg, timeoutMs = 3000): Promise<boolean> {
  const cfg = leg?.cfg;
  if (!cfg) return false;
  let url: string;
  const probe = capabilitiesFor(cfg.provider).reachabilityProbe;
  if (probe === 'ollama-version') {
    url = `${ollamaBaseUrl(cfg).replace(/\/$/, '')}/api/version`;
  } else if (probe === 'openai-models') {
    // chatBaseUrl resolves the server the leg actually talks to, locca's
    // default included.
    const base = chatBaseUrl(cfg);
    if (!base) return false;
    url = `${base.replace(/\/$/, '')}/models`;
  } else {
    // Hosted provider — no cheap local probe; assume up.
    return true;
  }
  try {
    await fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
    return true;
  } catch {
    return false;
  }
}

// Probe every leg set to `auto` now and wait for the answers, so the first
// model call after boot or a settings save already runs in the detected mode
// instead of spending one call as `local` while a background probe finishes.
// The mode is detected per model id (compat-detect.ts keys on base URL +
// model), so each per-call model a leg routes to (schemas/llm-call-models.ts)
// is probed too, as itself: a routed `claude-…` behind a LAN proxy would
// otherwise spend its first call driven as the leg's local model. Such an
// entry names its `model`; the leg's own does not. Never throws; a leg that
// cannot be read is skipped.
export interface CompatWarmResult { leg: 'primary' | 'fallback'; model?: string; detection: CompatDetection }

export async function warmCompatDetection(): Promise<CompatWarmResult[]> {
  const llm = settings.get().llm;
  const legs: Array<['primary' | 'fallback', any]> = [['primary', llm]];
  if (llm?.fallback?.enabled) legs.push(['fallback', llm.fallback]);
  const probes: Array<Promise<CompatWarmResult | null>> = [];
  for (const [leg, cfg] of legs) {
    if (cfg?.provider !== 'openai-compatible' || cfg.compatibleMode !== 'auto') continue;
    const apiKey = settings.llmKeyFor(cfg.provider);
    const own = String(cfg.model || '').trim();
    const routed = [...new Set(Object.values(routedModels(cfg) ?? {}).map((m) => String(m).trim()))]
      .filter((m) => m && m !== own);
    for (const model of [undefined, ...routed]) {
      probes.push(
        detectCompatibleMode({ ...cfg, ...(model ? { model } : {}), apiKey })
          .then((detection) => ({ leg, ...(model ? { model } : {}), detection }))
          .catch(() => null), // detectCompatibleMode never rejects; belt and braces
      );
    }
  }
  return (await Promise.all(probes)).filter((r): r is CompatWarmResult => r != null);
}

