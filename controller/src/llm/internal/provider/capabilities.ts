// Keep provider quirks here; strategy code uses capabilities rather than provider branches.
// AI SDK reasoning and reasoning-related providerOptions do not merge; the latter win.
// OpenRouter/compat/locca use construction-time controls in registry.ts instead.
// Pure cfg mappings are pinned by controller/scripts/llm-pure.test.ts.

import type { ProviderOptions } from '@ai-sdk/provider-utils';
import { OPENAI_COMPATIBLE_GATEWAYS, openaiCompatibleGateway, type GatewayReasoningRule, type OpenAICompatibleGateway } from '../../../schemas/providers.js';
import { llmBodyParamsBody } from '../../../settings/compat-params.js';
import {
  MANUAL_THINKING_BUDGETS, MANUAL_THINKING_DEFAULT_BUDGET, claudeModelId, geminiModelId, gemmaModelId, manualThinkingClaudeModel, normalizeReasoningEffort,
  openaiModelId, openaiReasoningModelId, reasoningEffortOffered, type ReasoningEffort,
} from '../../../schemas/reasoning.js';

interface ThinkingArgs {
  modelId: string;
  reasoning: boolean;
  forceNoThink: boolean;
  // The operator's level (llm.reasoningEffort, #2296), already 'default' on a
  // leg that can't express one (reasoningEffortOffered). Read only while
  // reasoning is on; 'default' is today's "On" on every descriptor.
  effort: ReasoningEffort;
}

// The subset of the SDK's reasoning levels SUB/WAVE emits: 'medium' is the
// balanced "on", 'low'/'high' the operator's levels, 'minimal' the floor for
// models that can't turn it off, 'none' disables, undefined leaves the
// provider/model default alone.
export type ReasoningLevel = 'none' | 'minimal' | 'low' | 'medium' | 'high';

// What "on" sends at the operator's level: their level, or under 'default' the
// level this descriptor sent before the field existed (`today`).
const onLevel = (effort: ReasoningEffort, today: ReasoningLevel | undefined): ReasoningLevel | undefined =>
  (effort === 'default' ? today : effort);

export interface ProviderCapabilities {
  // Ollama-served models ignore JSON-schema constrained decoding and emit prose,
  // so Output.object throws — they need the forced-tool path.
  objectStrategy: 'native' | 'tool';
  // True when a per-call repeat_penalty actually reaches the wire. Currently
  // false for everyone: ai-sdk-ollama v4 dropped the per-call channel, and the
  // body-injection providers go through appliedRepeatPenalty() instead.
  repeatPenaltyApplies: boolean;
  // llama.cpp / vLLM / LM Studio take sampling + thinking controls via a
  // request-body injection in the fetch wrapper (openAICompatibleFetch), because
  // the openai provider validates providerOptions and drops the rest.
  samplingViaBody?: boolean;
  // Top-level `reasoning` value for this provider. undefined = omit the param.
  reasoningLevel(a: ThinkingArgs): ReasoningLevel | undefined;
  // True when the provider reads `reasoning` ONLY from model-construction
  // settings (OpenRouter); the registry then builds a separate reasoning-disabled
  // instance for forced-tool legs instead of honouring forceNoThink here.
  reasoningConstructionOnly?: boolean;
  // FREE discovery steps the tool-loop agent gets before `done` is forced.
  // Absent → DISCOVERY_STEPS_MIN. Per-provider because the ceiling that keeps a
  // local GGUF model compliant is not the one a frontier model needs: forced-tool
  // providers emit schema-valid objects without exploring and ignore toolChoice
  // with several tools visible, so they keep a single cornered call.
  //
  // Widening this does NOT widen the number of `done` attempts — the step cap is
  // derived as discoverySteps + 1, so a run always makes exactly one forced-done
  // attempt before the recovery cascade. Extra done steps make compliance worse.
  discoverySteps?: number;
  // Where this provider's EMBEDDING leg sends requests, relative to its chat
  // leg — which decides whether the chat key may follow it there.
  //   'vendor'     — the vendor's own fixed endpoint serves both legs.
  //   'configured' — an operator-set server; the same service only when both
  //                  legs resolve to the same base URL.
  //   absent       — never the chat leg's service (anthropic embeds via OpenAI;
  //                  ollama takes no key; deepseek/gateway have no embeddings).
  embeddingEndpoint?: 'vendor' | 'configured';
  // Env var holding this provider's key, declared only where a builder must
  // read it itself: the createOpenAI transport on another vendor's endpoint
  // would otherwise look up OPENAI_API_KEY. A key read here is captured at
  // construction, so it has to key the client cache (registry.pinnedApiKey).
  apiKeyEnv?: string;
  // Env var the vendor SDK reads as a base-URL override (the registry passes it
  // no baseURL).
  baseUrlEnv?: { name: string; vendorHost: string };
  // How legs.probeLegReachable checks this provider's host is up, for a
  // provider that runs on the operator's own box:
  //   'ollama-version' — GET <ollama base>/api/version
  //   'openai-models'  — GET <chat base url>/models (llama.cpp, vLLM, LM Studio)
  // Absent = a hosted provider with no cheap probe, assumed reachable.
  reachabilityProbe?: 'ollama-version' | 'openai-models';
  // True when a done-tool run on this leg should declare every tool on every
  // step, in one fixed order, and enforce the commit point on the model's
  // answer (strategy/commit-gate-policy.ts) instead of narrowing activeTools
  // per step (#2483). Within one pick a local llama.cpp runner then reuses the
  // previous step's cached prompt; with the list changing per step it could
  // reuse only the system text. The next pick's first step still diverges after
  // the tools, so this is within-pick reuse only. Absent → the pinned gate.
  // Read through declaresStableToolList, never directly.
  stableToolList?: (leg: { model: string; ollamaUrl: string; baseUrl: string }) => boolean;
  // True when toolChoice 'none' reaches this leg's model as "call no tool"
  // beside the tool list it already sends (#2795). An agent that opts in
  // (djAgent answerOnLastStep) then closes the native pass's last step with
  // it, so a model that would search again answers from what it found. Absent
  // → the last step stays open, as before. Read through
  // nativeLastStepToolChoice, never directly.
  //
  // Read in the installed SDK packages: @ai-sdk/openai (chat and Responses),
  // @ai-sdk/deepseek, @openrouter/ai-sdk-provider and every createOpenAI
  // `.chat()` leg send tool_choice "none" with the tools; @ai-sdk/google sends
  // functionCallingConfig NONE with the declarations; @ai-sdk/anthropic sends
  // NO tools and no tool_choice, which changes the cached prompt prefix and
  // leaves tool_use blocks with no tools declared, so it gets none; and
  // @ai-sdk/gateway posts the options unmapped, leaving the mapping to its
  // server. ai@7 enforces only 'required' and 'tool', so a model that calls a
  // tool anyway is run as before. Inferred, not read: what a server in front
  // of a Claude model does with "none" (OpenRouter, the Vercel gateway, a
  // multi-vendor gateway), so Claude ids there keep the open step; one proxy
  // in front of Claude was probed honouring it, tools kept.
  noneKeepsTools?: (modelId: string) => boolean;
}

const ALWAYS = (): boolean => true;
// A gateway that routes a Claude id on to a server we cannot read. A routed
// gateway may also name Claude as Bedrock does (`anthropic.claude-…`, with a
// region prefix such as `us.anthropic.claude-…`), which claudeModelId does not
// match. The Bedrock spelling is matched here only: claudeModelId's other
// callers choose reasoning levels for ids a Claude proxy serves.
const BEDROCK_CLAUDE_RE = /(?:^|[/.])anthropic\.claude-/i;
const UNLESS_ROUTED_CLAUDE = (modelId: string): boolean => !claudeModelId(modelId) && !BEDROCK_CLAUDE_RE.test(modelId);

// Floor is the historical global value and what every forced-tool provider keeps.
// The ceiling exists because each step is a billable call against
// settings.llm.dailyTokenCap and all legs share one wall-clock deadline
// (settings.llm.agentTimeoutMs) — a tall budget would starve the recovery legs.
export const DISCOVERY_STEPS_MIN = 1;
export const DISCOVERY_STEPS_MAX = 5;

// Budget for providers that honour tool_choice and reason across tool results:
// seed, refine, then cross-check a second axis before committing.
const NATIVE_DISCOVERY_STEPS = 3;

const NONE = (): ReasoningLevel | undefined => undefined;

// Claude generations whose thinking cannot be switched off: Sonnet 5.5, Opus
// 5.5 and the Fable/Mythos 5 line 400 on `thinking:{type:"disabled"}`, and
// 5.5/5.1 additionally 400 on forced tool use (`tool_choice` any/tool —
// "tool_choice: type "tool" and "any" are not supported for this model"). Fable
// 5.0 still accepts tool_choice, but forced tools need thinking off, which it
// cannot do — so one predicate covers both consequences: never send 'none',
// never force a tool. One gateway is the exception to the first:
// openaiModelsElseNone (Cheaper Inference) sends them 'none', because that
// gateway answered it with a 200 on Sonnet and Opus 5.5 where 'minimal' was
// never tried (#2564). Matched on the model id rather than the provider, because
// these ids reach us through the native provider, OpenRouter/gateway
// (`anthropic/claude-sonnet-5.5`) and OpenAI-compatible proxies alike.
// Separators may be `-` or `.` (gateways spell versions with dots).
const THINKING_MANDATORY_CLAUDE_RE = /claude-(?:(?:opus|sonnet)-5[-.]5|(?:fable|mythos)-5)\b/i;

export function thinkingMandatoryModel(modelId: string): boolean {
  return THINKING_MANDATORY_CLAUDE_RE.test(String(modelId || ''));
}

// Reasoning rules shared by name. A fixed-endpoint gateway names one in the
// catalogue (`openaiCompatible.reasoning`) instead of copying a lambda, which is
// how a gateway serving bare OpenAI ids came to inherit a `vendor/model`
// gateway's rule (#2097). A gateway whose service needs something else adds a
// named rule here.
export const REASONING_RULES: Record<GatewayReasoningRule, ProviderCapabilities['reasoningLevel']> = {
  // OpenAI's own ids, forwarded as reasoning_effort verbatim. gpt-5 and o-series
  // floor at 'minimal' ('none' is rejected); dotted GPT-5 generations (5.1+)
  // replaced 'minimal' with 'none'. Keep the model-id gate — gpt-4-class models
  // 400 on any reasoning effort. forceNoThink is not factored: forced tools are
  // permitted while reasoning.
  openaiModels: ({ modelId, reasoning, effort }) =>
    openaiReasoningModelId(modelId)
      ? (reasoning ? onLevel(effort, 'medium') : /^gpt-5\.\d/i.test(modelId) ? 'none' : 'minimal')
      : undefined,
  // 'none' when reasoning is off or a tool is forced, for every model id.
  // Requesty's. Its router validates the field before it routes: it takes
  // none/min/low/medium/high/xhigh/max for every `vendor/model` id and maps
  // 'none' to each vendor's off (or its floor on a model that must think,
  // a 1,024-token budget on Claude), but answers 400 "Invalid request" to
  // OpenAI's 'minimal', whatever the model.
  noneWhenOff: ({ reasoning, forceNoThink, effort }) =>
    (reasoning && !forceNoThink ? onLevel(effort, undefined) : 'none'),
  // A gateway serving many vendors' bare ids (Cheaper Inference's). OpenAI
  // ids keep OpenAI's rule exactly. Every other id is sent 'none' when
  // reasoning is off or a tool is forced, because a model that thinks by
  // default (DeepSeek v4.1 Flash: up to ~7k thinking tokens, 70 s, on a
  // one-line review) otherwise thinks with the switch off; probed: DeepSeek,
  // Claude, GLM, Kimi, Qwen, Mistral, Grok, MiniMax, Llama and Gemini 2.x take
  // it. Gemini 3+ cannot stop thinking (400 on 'none') and Gemma 400s on any
  // reasoning field (#1044), so both keep no field. A Claude that cannot stop
  // thinking (thinkingMandatoryModel) keeps 'none' too, not vendorRouted's
  // 'minimal': that floor is for a proxy that turns 'none' into disabled
  // thinking, which those models refuse, and Cheaper Inference answers 'none'
  // on Sonnet 5.5 and Opus 5.5 with a 200 (probed, #2564), where 'minimal' was
  // never tried.
  openaiModelsElseNone: (args) => {
    const { modelId, reasoning, forceNoThink, effort } = args;
    if (openaiModelId(modelId)) return REASONING_RULES.openaiModels(args);
    if (gemmaModelId(modelId)) return undefined;
    if (reasoning && !forceNoThink) return onLevel(effort, undefined);
    return cheaperInferenceGeminiRefusesNone(modelId) ? undefined : 'none';
  },
  // A gateway that serializes the level to whatever vendor the `provider/model`
  // id resolves to. Gemma downstreams are the exception, same 400 as the google
  // entry (#1044), so omit the param for them. A thinking-mandatory Claude
  // downstream gets 'minimal' instead of 'none'. Vercel AI Gateway's.
  vendorRouted: ({ modelId, reasoning, forceNoThink, effort }) => {
    if (gemmaModelId(modelId)) return undefined;
    if (reasoning && !forceNoThink) return onLevel(effort, undefined);
    return thinkingMandatoryModel(modelId) ? 'minimal' : 'none';
  },
};

// The one descriptor every fixed-endpoint OpenAI-compatible gateway gets. Built
// via createOpenAI, so it takes native objects and reasoning_effort; its key is
// read at construction, so apiKeyEnv; its embeddings, when it has them, come
// from the same endpoint as its chat. Only the reasoning rule differs.
function gatewayCapabilities(gw: OpenAICompatibleGateway): ProviderCapabilities {
  return {
    objectStrategy: 'native',
    repeatPenaltyApplies: false,
    reasoningLevel: REASONING_RULES[gw.openaiCompatible.reasoning],
    discoverySteps: NATIVE_DISCOVERY_STEPS,
    noneKeepsTools: UNLESS_ROUTED_CLAUDE,
    ...(gw.embedding ? { embeddingEndpoint: 'vendor' as const } : {}),
    apiKeyEnv: gw.envVar,
  };
}

const CAPS: Record<string, ProviderCapabilities> = {
  ollama: {
    objectStrategy: 'tool',
    repeatPenaltyApplies: false,
    // v4 maps the per-call level onto Ollama's `think` param: 'none' →
    // think:false (a safe no-op on non-thinking models), undefined → the model
    // default. Reads the RAW reasoning toggle — Ollama permits forced tools while
    // thinking. Never emit a level string: 'medium' → think:'medium', which 400s
    // models that only accept a boolean.
    reasoningLevel: ({ reasoning }) => (reasoning ? undefined : 'none'),
    reachabilityProbe: 'ollama-version',
    // Ollama is sent no tool_choice, so the commit gate is enforced on the
    // answer. Local models only: a cloud model (isOllamaCloudLeg) runs on
    // hardware whose cache we don't drive, and the cloud models are the ones
    // that ignore everything but activeTools.
    stableToolList: ({ model, ollamaUrl }) => !isOllamaCloudLeg(model, ollamaUrl),
  },
  openai: {
    objectStrategy: 'native',
    repeatPenaltyApplies: false,
    reasoningLevel: REASONING_RULES.openaiModels,
    discoverySteps: NATIVE_DISCOVERY_STEPS,
    noneKeepsTools: ALWAYS,
    embeddingEndpoint: 'vendor',
    baseUrlEnv: { name: 'OPENAI_BASE_URL', vendorHost: 'api.openai.com' },
  },
  // openai-compatible and locca serve the same local GGUF model class as ollama:
  // under native Output.object they emit a schema-valid object without exploring,
  // so the native leg is a wasted call. Forced done-tool path for both, with
  // no-think handled in transport.
  'openai-compatible': {
    objectStrategy: 'tool',
    repeatPenaltyApplies: false,
    // Self-hosted llama.cpp/vLLM read chat_template_kwargs, not reasoning_effort,
    // so the top-level param stays unset and the knobs ride the body.
    samplingViaBody: true,
    reasoningLevel: NONE,
    embeddingEndpoint: 'configured',
    reachabilityProbe: 'openai-models',
  },
  // No stableToolList for openai-compatible or locca (#2483): they are sent
  // tool_choice, so pinning `done` through a named tool_choice would keep the
  // list whole on the commit step, but llama.cpp parses a named tool_choice
  // only since ggml-org/llama.cpp#31564 (2026-11-25) and an older build
  // answers it with a 400 ("Invalid tool_choice"). They keep the pinned gate.
  //
  // locca is the self-hosted llama.cpp transport (same builder as
  // openai-compatible, its own default base URL), so it is probed like one.
  locca: {
    objectStrategy: 'tool',
    repeatPenaltyApplies: false,
    samplingViaBody: true,
    reasoningLevel: NONE,
    embeddingEndpoint: 'configured',
    reachabilityProbe: 'openai-models',
  },
  anthropic: {
    objectStrategy: 'native',
    repeatPenaltyApplies: false,
    // Extended thinking is off by default; 'medium' opts in. 'none' is required
    // on forced-tool legs because Claude rejects toolChoice while thinking.
    // Thinking-mandatory generations 400 on 'none' and never get a forced tool
    // (forcedToolChoice), so their floor is 'minimal' — adaptive thinking at
    // effort low, the cheapest setting they accept.
    // A level replaces 'medium' wherever "on" sends it. On a manual-thinking
    // id every level, Default included (#2357), goes out as a fixed budget
    // instead (anthropicThinkingBudget), never alongside this.
    reasoningLevel: ({ modelId, reasoning, forceNoThink, effort }) => {
      if (thinkingMandatoryModel(modelId)) return reasoning ? onLevel(effort, 'medium') : 'minimal';
      return reasoning && !forceNoThink ? onLevel(effort, 'medium') : 'none';
    },
    discoverySteps: NATIVE_DISCOVERY_STEPS,
    baseUrlEnv: { name: 'ANTHROPIC_BASE_URL', vendorHost: 'api.anthropic.com' },
  },
  google: {
    objectStrategy: 'native',
    repeatPenaltyApplies: false,
    // Gemini thinks by default and chews maxOutputTokens; 'none' suppresses.
    // Gemma has no thinking mode, yet @ai-sdk/google routes every non-gemini-3 id
    // through the gemini-2.5 path, so 'none' becomes thinkingBudget:0 and the API
    // 400s (#1044) — omit the param for Gemma. The gemma- test mirrors
    // @ai-sdk/google's own guard. Forced tools are permitted while reasoning.
    // A level maps to thinkingLevel (Gemini 3) or a thinkingBudget share (2.5).
    reasoningLevel: ({ modelId, reasoning, effort }) => {
      if (gemmaModelId(modelId)) return undefined;
      return reasoning ? onLevel(effort, undefined) : 'none';
    },
    discoverySteps: NATIVE_DISCOVERY_STEPS,
    noneKeepsTools: ALWAYS,
    embeddingEndpoint: 'vendor',
  },
  deepseek: {
    objectStrategy: 'native',
    repeatPenaltyApplies: false,
    // V4 hybrids think by default and thinking mode rejects tool_choice, so a
    // forced-tool leg must explicitly disable it. Reasoning on → undefined: the
    // hybrid default already thinks, and DeepSeek coerces 'medium' up to 'high'.
    // A level becomes reasoning_effort (the SDK sends medium as high).
    reasoningLevel: ({ reasoning, forceNoThink, effort }) =>
      (reasoning && !forceNoThink ? onLevel(effort, undefined) : 'none'),
    discoverySteps: NATIVE_DISCOVERY_STEPS,
    noneKeepsTools: ALWAYS,
  },
  // OpenRouter reads `reasoning` only from model-construction settings (verified
  // on @openrouter/ai-sdk-provider v3.0.0), so the knob is wired in registry.ts
  // and forced-tool legs get a separate reasoning-disabled instance. A request
  // the routed model refuses to run with reasoning off ("Reasoning is mandatory
  // for this endpoint") is retried once at minimal effort by registry.ts
  // openRouterFetch (#2092). So is one the routed model refuses because it sets
  // top_p itself ("top_p is controlled by reasoning_effort", #2632): sent again
  // once without top_p, the answer marked with DROPPED_TOP_P_HEADER so the call
  // record leaves out the top_p the model never got.
  openrouter: {
    objectStrategy: 'native',
    repeatPenaltyApplies: false,
    reasoningLevel: NONE,
    reasoningConstructionOnly: true,
    discoverySteps: NATIVE_DISCOVERY_STEPS,
    noneKeepsTools: UNLESS_ROUTED_CLAUDE,
    embeddingEndpoint: 'vendor',
    apiKeyEnv: 'OPENROUTER_API_KEY',
  },
  // Vercel AI Gateway: createGateway, not the generic createOpenAI path.
  gateway: {
    objectStrategy: 'native',
    repeatPenaltyApplies: false,
    reasoningLevel: REASONING_RULES.vendorRouted,
    discoverySteps: NATIVE_DISCOVERY_STEPS,
    noneKeepsTools: UNLESS_ROUTED_CLAUDE,
  },
  // Requesty and every other fixed-endpoint OpenAI-compatible gateway.
  ...Object.fromEntries(OPENAI_COMPATIBLE_GATEWAYS.map((gw) => [gw.id, gatewayCapabilities(gw)])),
};

// Unknown provider id → native objects, no repeat penalty, provider-default
// reasoning (the historical fall-through).
const DEFAULT_CAPS: ProviderCapabilities = {
  objectStrategy: 'native',
  repeatPenaltyApplies: false,
  reasoningLevel: NONE,
};

export function capabilitiesFor(provider: string | undefined): ProviderCapabilities {
  return (provider && CAPS[provider]) || DEFAULT_CAPS;
}

export function sentAwayFromVendor(provider: string | undefined): boolean {
  const override = capabilitiesFor(provider).baseUrlEnv;
  const value = override && process.env[override.name]?.trim();
  if (!override || !value) return false;
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host !== override.vendorHost && !host.endsWith(`.${override.vendorHost}`);
  } catch {
    return true;
  }
}

// A hosted OpenAI-compatible endpoint gets a plain body (#1693): strict APIs
// such as Mistral reject fields they do not know, so no reasoning level is
// sent, leaving the service's default. The exceptions are Claude and Gemini
// models behind a proxy (CLIProxyAPI, LiteLLM): those translate
// `reasoning_effort` into the vendor's thinking setting, and left unset the
// model thinks before every answer. Measured on a proxied Claude Track
// Shortlist call: 1,700–2,000 hidden output tokens and ~9s, against ~135
// tokens and ~1.5s with reasoning off. #2450 reports the same shape on Gemini
// 4 behind LiteLLM (1,000–3,100+ hidden reasoning tokens per DJ call with
// reasoning off). A proxied Claude or Gemini model is therefore driven like
// its native provider, through `reasoning_effort` alone, with a floor for the
// generations whose thinking cannot be disabled: 'minimal' for Claude (they
// 400 on 'none' through the proxy too), 'low' for Gemini
// (thinkingMandatoryGeminiModel).
const HOSTED_COMPAT_CAPS: ProviderCapabilities = {
  ...DEFAULT_CAPS,
  // The operator's own server, Claude included: the proxy probed for #2795
  // honoured "none". One that ignores it costs the done-tool rescue, as
  // before; one that refuses it falls through to the same rescue.
  noneKeepsTools: ALWAYS,
  // Claude and Gemini ids (only ever served by their vendors or a proxy in
  // front of them, which is what makes a level safe) take the operator's level
  // as reasoning_effort; a proxy can't take a thinking budget.
  reasoningLevel: (a) => {
    if (claudeModelId(a.modelId)) return CAPS.anthropic.reasoningLevel(a);
    if (thinkingMandatoryGeminiModel(a.modelId)) return a.reasoning ? onLevel(a.effort, undefined) : 'low';
    if (geminiModelId(a.modelId)) return CAPS.google.reasoningLevel(a);
    return undefined;
  },
};

// Gemini generations that cannot switch thinking off: 2.5 Pro (its budget
// floor is 128) and the 3 Pro line (thinking_level low or high). A proxy turns
// 'none' into a zero budget, which they refuse, so with reasoning off they get
// 'low', the cheapest level both accept, as a thinking-mandatory Claude gets
// 'minimal'. Separators may be `-` or `.`, as gateways spell versions.
const THINKING_MANDATORY_GEMINI_RE = /gemini-(?:2[-.]5|3(?:[-.]\d+)?)-pro\b/i;

export function thinkingMandatoryGeminiModel(modelId: string): boolean {
  return THINKING_MANDATORY_GEMINI_RE.test(String(modelId || ''));
}

// Cheaper Inference's own Gemini quirk, wider than the list above: it answers
// 'none' with 400 "Gemini 3 thinking cannot be disabled" on every Gemini from
// 3 on, Flash included, while 2.x takes it (probed, #2564). So
// openaiModelsElseNone sends these ids no field with reasoning off. An id with
// no generation number (gemini-exp-1206) counts too, which also sends nothing.
const CHEAPER_INFERENCE_GEMINI_REFUSES_NONE_RE = /(?:^|\/)gemini-(?![12][.-])/i;

function cheaperInferenceGeminiRefusesNone(modelId: string): boolean {
  return CHEAPER_INFERENCE_GEMINI_REFUSES_NONE_RE.test(String(modelId || ''));
}

// Body fields through which an operator already says how a hosted model
// thinks (Request parameters, #2296), top level or inside `extra_body` (how
// LiteLLM takes Gemini's thinking_config). The transport never overwrites a
// field the SDK set (operatorBodyFetch), so a level of ours would silently
// beat the operator's own; where one of these is set, ours is not sent.
const OPERATOR_REASONING_FIELDS = ['reasoning_effort', 'thinking_config', 'thinking'];

function setsReasoningField(o: unknown): boolean {
  return !!o && typeof o === 'object' && !Array.isArray(o)
    && OPERATOR_REASONING_FIELDS.some((k) => Object.hasOwn(o, k));
}

// Whether the operator's fields on the client this call uses (the no-think
// client, with the tool-call overrides laid over, for a forced call) already
// set the model's thinking.
export function operatorSetsReasoning(cfg: any, forceNoThink = false): boolean {
  const body = forceNoThink
    ? llmBodyParamsBody(cfg?.bodyParams, cfg?.toolCallBodyParams)
    : llmBodyParamsBody(cfg?.bodyParams);
  if (setsReasoningField(body)) return true;
  const extra = body.extra_body as Record<string, unknown> | undefined;
  return setsReasoningField(extra) || setsReasoningField(extra?.google);
}

// Hosted OpenAI-compatible APIs can provide native structured output and do not
// understand llama.cpp's chat_template_kwargs / repeat_penalty extensions.
// The historical local mode remains the default for existing stations.
function capabilitiesForCfg(cfg: any): ProviderCapabilities {
  if (cfg?.provider === 'openai-compatible' && cfg?.compatibleMode === 'hosted') {
    return HOSTED_COMPAT_CAPS;
  }
  return capabilitiesFor(cfg?.provider);
}

// An Ollama leg that runs on Ollama's cloud: a cloud model tag (`glm-4.6:cloud`,
// `gpt-oss:120b-cloud`) pulled through a local daemon, or ollama.com itself as
// the leg's own server URL. The one test for it (#2513): the stable tool list
// and num_ctx both ask here, so a model is never cloud for one and local for
// the other. `serverUrl` is the leg's `ollamaUrl` (registry.ts ollamaBaseUrl),
// never `baseUrl`, which may hold a stale value from an earlier
// OpenAI-compatible setup; a blank one is the env default, read as local.
//
// Not compat-detect.ts isCloudModelId, which asks a different question: whether
// an OpenAI-compatible server fronts a hosted model family (claude, gpt-…).
export function isOllamaCloudLeg(model: string, serverUrl: string): boolean {
  if (/[:-]cloud$/i.test(model)) return true;
  try {
    const host = new URL(serverUrl).hostname.toLowerCase();
    return host === 'ollama.com' || host.endsWith('.ollama.com');
  } catch {
    return false;
  }
}

// Whether an openai-compatible leg on Auto-detect was detected as Ollama's /v1
// (#2575). Ollama's OpenAI layer reads exactly one thinking switch,
// `reasoning_effort` (or `reasoning.effort`), and reads `reasoning` FIRST: the
// llama.cpp/OpenRouter `reasoning: {enabled:false}` the local injection sends
// parses there as an empty effort, which means "the model's default", so a
// thinking model thought with Chain-of-thought Off and an operator's own
// `reasoning_effort: "none"` was cancelled. `chat_template_kwargs`,
// `reasoning_format`, `thinking` and `think` are ignored on /v1. So this leg
// gets `reasoning_effort: 'none'` instead of that set (registry.ts
// openAICompatibleFetch). Auto only: an explicit Local choice keeps the
// historical body, and `compatServer` is set only by resolveCompatibleMode.
// `tool_choice` is not in Ollama's /v1 schema at all, so it is left as it is.
export function ollamaBehindCompatible(cfg: any): boolean {
  return cfg?.provider === 'openai-compatible'
    && cfg?.compatibleModeSetting === 'auto'
    && cfg?.compatibleMode === 'local'
    && cfg?.compatServer === 'ollama';
}

// Whether this leg's calls run on the operator's own model server, where two
// calls share one machine and the second slows or waits for the first. A cloud
// model behind Ollama and an OpenAI-compatible proxy to a hosted family answer
// calls side by side, so neither counts.
export function sharesOneServer(cfg: any): boolean {
  if (!capabilitiesFor(cfg?.provider).reachabilityProbe) return false;
  if (cfg?.provider === 'ollama') return !isOllamaCloudLeg(String(cfg.model || ''), String(cfg.ollamaUrl || ''));
  return !(cfg?.provider === 'openai-compatible' && cfg?.compatibleMode === 'hosted');
}

// Whether this leg's done-tool runs declare a stable tool list (#2483). Pure in
// the leg's cfg, so the primary and the fallback decide independently.
export function declaresStableToolList(cfg: any): boolean {
  const rule = capabilitiesForCfg(cfg).stableToolList;
  return typeof rule === 'function' && rule({
    model: String(cfg?.model || ''),
    ollamaUrl: String(cfg?.ollamaUrl || ''),
    baseUrl: String(cfg?.baseUrl || ''),
  });
}

// True when the active provider needs the tool-call structured-output path.
export function needsToolCallObject(cfg: any): boolean {
  return capabilitiesForCfg(cfg).objectStrategy === 'tool';
}

// Free discovery steps this leg gets before `done` is forced.
//
// `settings.llm.discoverySteps` wins when set: the descriptor knows the PROVIDER
// but not which model it serves, and the two failure directions are opposite (a
// capable local model wants more than 1; a wandering cloud model wants fewer
// than 3). `0` (the default) means follow the descriptor.
//
// Read off the leg's cfg, never from settings, so this stays pure and primary
// and fallback resolve independently. Clamped to [MIN, MAX] on both paths —
// never zero, which would force `done` at step 0 with an empty `seen` map and
// leave the model able only to fabricate an id.
export function discoveryStepsFor(cfg: any): number {
  const override = cfg?.discoverySteps;
  if (Number.isFinite(override as number) && (override as number) > 0) {
    return clampDiscoverySteps(override as number);
  }
  const declared = cfg?.provider === 'openai-compatible' && cfg?.compatibleMode === 'hosted'
    ? NATIVE_DISCOVERY_STEPS : capabilitiesForCfg(cfg).discoverySteps;
  if (!Number.isFinite(declared as number)) return DISCOVERY_STEPS_MIN;
  return clampDiscoverySteps(declared as number);
}

function clampDiscoverySteps(n: number): number {
  return Math.min(DISCOVERY_STEPS_MAX, Math.max(DISCOVERY_STEPS_MIN, Math.floor(n)));
}

// Step cap for a gated discovery run: every discovery step plus the ONE forced-
// done step after them. Derived rather than taken from the caller, which keeps
// "exactly one forced-done attempt per run" true at any budget.
export function gatedMaxStepsFor(cfg: any): number {
  return discoveryStepsFor(cfg) + 1;
}

// The budget in force for ONE djAgent run. followProvider is the agent's own
// opt-in (providerDiscoveryBudget); every other caller keeps the historical
// single cornered step, because a caller's pinned cap can itself be load-bearing
// (the segment director's maxSteps: 2 in skills/_agent.ts).
export function runDiscoverySteps(cfg: any, followProvider: boolean): number {
  return followProvider ? discoveryStepsFor(cfg) : DISCOVERY_STEPS_MIN;
}

// tool_choice for the paths that force a tool call. Defaults to 'required';
// llm.toolChoice = 'auto' per leg downgrades it, because some vLLM images crash
// in the guided-decoding backend 'required' engages (#570). On 'auto' the
// done-tool harness keeps its activeTools pinning, and misses fall through to
// the stateless pool picker. Any value other than 'auto' means 'required'.
//
// A thinking-mandatory Claude model is 'auto' whatever the setting says: it
// 400s on a forced tool, and on an OpenAI-compatible proxy 'required' arrives
// as tool_choice:any. With one tool visible and EMIT_ANSWER_INSTRUCTION the
// model still answers through it.
export function forcedToolChoice(cfg: any): 'required' | 'auto' {
  if (cfg?.toolChoice === 'auto' || thinkingMandatoryModel(cfg?.model)) return 'auto';
  return 'required';
}

// tool_choice for step 0 of the native pass, which also carries the output
// schema. A hosted OpenAI-compatible endpoint stays open: Mistral rejects
// json_schema with a forced tool (#1693 case D), so that leg keeps the old
// behaviour.
export function nativeFirstStepToolChoice(cfg: any): 'required' | 'auto' {
  if (cfg?.provider === 'openai-compatible' && cfg?.compatibleMode === 'hosted') return 'auto';
  return forcedToolChoice(cfg);
}

// tool_choice for the LAST step of the native pass (#2795), or undefined to
// leave it open as before: 'none' only where it keeps the tools declared
// (noneKeepsTools). Pure in the leg's cfg, so primary and fallback decide
// independently.
export function nativeLastStepToolChoice(cfg: any): 'none' | undefined {
  const rule = capabilitiesForCfg(cfg).noneKeepsTools;
  return typeof rule === 'function' && rule(String(cfg?.model || '')) ? 'none' : undefined;
}

// Per-call safety thresholds for the native `google` provider, as ai-sdk
// providerOptions. Model-construction arguments are ignored by the SDK;
// `safetySettings` is resolved from the per-call providerOptions when the
// request body is built. Checked = block that category; unchecked/absent =
// allow (BLOCK_NONE). Every other provider gets {} (no-op spread), so call
// sites never name one.
export function googleSafetyOptions(cfg: any): Record<string, unknown> {
  if (!cfg || cfg.provider !== 'google') return {};
  const g = (cfg as any).geminiSafety || {};
  const setting = (v: unknown) => (v ? 'BLOCK_MEDIUM_AND_ABOVE' : 'BLOCK_NONE');
  return {
    providerOptions: {
      google: {
        safetySettings: [
          { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: setting(g.hateSpeech) },
          { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: setting(g.dangerousContent) },
          { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: setting(g.sexuallyExplicit) },
          { category: 'HARM_CATEGORY_HARASSMENT', threshold: setting(g.harassment) },
        ],
      },
    },
  };
}

// Gates the sampling log so /debug doesn't claim a repeat_penalty was applied
// when the provider dropped it. Currently false everywhere; kept as the
// chokepoint for when the Ollama per-call channel is restored.
export function repeatPenaltyApplies(cfg: any): boolean {
  return capabilitiesForCfg(cfg).repeatPenaltyApplies;
}

// The repeat_penalty a body-injection provider will send this leg, or null.
// llama.cpp defaults to 1.0 = OFF, so without this the configured floor is
// dropped and the tool-loop agent can run away repeating a token block until the
// output cap, never emitting `done`. 1.0 or below is a no-op and is skipped.
export function appliedRepeatPenalty(cfg: any): number | null {
  if (!capabilitiesForCfg(cfg).samplingViaBody) return null;
  const rp = Number(cfg?.repeatPenalty);
  return Number.isFinite(rp) && rp > 1.0 ? rp : null;
}

// The num_ctx that will be sent for this leg, or null. Local Ollama only:
// Ollama's 4096 default truncates the front of a ~8k+ DJ prompt — dropping the
// system instructions and tool defs — so the model never calls `done` (#291).
// A cloud leg (isOllamaCloudLeg: a `:cloud` or `-cloud` tag, or ollama.com as
// the server) manages its own context. 0 → don't send it.
export function appliedNumCtx(cfg: any): number | null {
  const llm = cfg || {};
  const numCtx = Number(llm.numCtx);
  if (llm.provider === 'ollama' && !isOllamaCloudLeg(String(llm.model || ''), String(llm.ollamaUrl || ''))
    && Number.isFinite(numCtx) && numCtx > 0) {
    return numCtx;
  }
  return null;
}

// Stamp a sampling record with the local-only knobs the call actually ran with,
// so /admin/debug reflects them.
export function samplingWithLocalKnobs(cfg: any, sampling: any): any {
  const n = appliedNumCtx(cfg);
  if (n != null) sampling.num_ctx = n;
  const rp = appliedRepeatPenalty(cfg);
  if (rp != null) sampling.repeat_penalty = rp;
  return sampling;
}

// The level this leg asks for while reasoning is on: llm.reasoningEffort where
// the leg can express one (the same predicate the admin picker uses), else
// 'default'. A level saved for another provider is kept but never read here.
function effectiveReasoningEffort(cfg: any): ReasoningEffort {
  const rule = openaiCompatibleGateway(cfg?.provider)?.openaiCompatible.reasoning;
  return reasoningEffortOffered(cfg, rule) ? normalizeReasoningEffort(cfg?.reasoningEffort) : 'default';
}

// The single chokepoint translating `llm.reasoning` into a portable per-call
// level. undefined = omit the param.
//
// forceNoThink marks a leg that forces a tool call. Anthropic and DeepSeek reject
// forced tool use while thinking, so their descriptors factor it in; OpenAI
// o-series/gpt-5 and Gemini permit it and leave it unchanged.
//
// Never reintroduce reasoning-related providerOptions alongside this — the SDK
// does not merge them and the provider-specific block silently wins. The one
// providerOptions form (a manual Claude budget) goes out through llmCallOptions
// with this unset.
//
// A hosted OpenAI-compatible leg whose Request parameters already set the
// model's thinking (operatorSetsReasoning) gets no level from us at all: the
// operator's field is the one that reaches the server.
export function reasoningFor(
  cfg: any,
  { forceNoThink = false }: { forceNoThink?: boolean } = {},
): ReasoningLevel | undefined {
  const caps = capabilitiesForCfg(cfg);
  if (caps === HOSTED_COMPAT_CAPS && operatorSetsReasoning(cfg, forceNoThink)) return undefined;
  return caps.reasoningLevel({
    modelId: cfg?.model || '',
    reasoning: cfg?.reasoning === true,
    forceNoThink,
    effort: effectiveReasoningEffort(cfg),
  });
}

// The fixed thinking budget for a native-Anthropic, manual-thinking Claude leg
// (manualThinkingClaudeModel) at the operator's level, or null. Only while
// reasoning is on and the call isn't forcing a tool (forceNoThink wins, as
// Claude rejects a forced tool while thinking). 'default' gets
// MANUAL_THINKING_DEFAULT_BUDGET, not the SDK's medium (19,200 tokens on a 64k
// model): the one place Default is not today's "On" (#2357). Never for an
// adaptive id, which answers a budget with a 400, nor through a proxy, which
// only takes reasoning_effort.
export function anthropicThinkingBudget(
  cfg: any,
  { forceNoThink = false }: { forceNoThink?: boolean } = {},
): number | null {
  if (cfg?.provider !== 'anthropic' || cfg?.reasoning !== true || forceNoThink) return null;
  if (!manualThinkingClaudeModel(cfg?.model)) return null;
  const effort = effectiveReasoningEffort(cfg);
  return effort === 'default' ? MANUAL_THINKING_DEFAULT_BUDGET : MANUAL_THINKING_BUDGETS[effort];
}

// The construction-time reasoning effort for an OpenRouter leg with reasoning
// on and a level set, or null (the model's default, as before the field). The
// value is fixed at model build, so registry.ts keys the client cache on it.
export function openRouterReasoningEffort(cfg: any): Exclude<ReasoningEffort, 'default'> | null {
  if (cfg?.provider !== 'openrouter' || cfg?.reasoning !== true) return null;
  const effort = effectiveReasoningEffort(cfg);
  return effort === 'default' ? null : effort;
}

/**
 * The per-call options every strategy call site spreads: the top-level
 * `reasoning` level plus any providerOptions (Google safety thresholds, a
 * manual Claude thinking budget). One helper, so two providerOptions spreads
 * can never overwrite each other, and a budget never travels with a top-level
 * level (the SDK would let the providerOptions block win silently).
 * `reasoning` is always present, possibly undefined, as the call sites have
 * always sent it.
 */
export function llmCallOptions(
  cfg: any,
  { forceNoThink = false }: { forceNoThink?: boolean } = {},
): { reasoning: ReasoningLevel | undefined; providerOptions?: ProviderOptions } {
  const providerOptions: ProviderOptions = {};
  const merge = (block: ProviderOptions | undefined) => {
    for (const [provider, opts] of Object.entries(block || {})) {
      providerOptions[provider] = { ...(providerOptions[provider] || {}), ...opts };
    }
  };
  merge(googleSafetyOptions(cfg).providerOptions as ProviderOptions | undefined);
  const budget = anthropicThinkingBudget(cfg, { forceNoThink });
  if (budget != null) merge({ anthropic: { thinking: { type: 'enabled', budgetTokens: budget } } });
  const reasoning = budget != null ? undefined : reasoningFor(cfg, { forceNoThink });
  return Object.keys(providerOptions).length ? { reasoning, providerOptions } : { reasoning };
}

const trimBaseUrl = (u: unknown): string => String(u || '').trim().replace(/\/+$/, '');

// May the embedding leg reuse the chat leg's credentials (inline key, custom
// headers)? Only when it talks to the same service: the same provider, and for
// an operator-configured server the same resolved base URL. A credential that
// follows the provider id alone reaches whichever server the embedding leg
// points at — another vendor's API, or a separate self-hosted box. Callers pass
// RESOLVED base URLs (registry.chatBaseUrl / embedding.embeddingBaseUrl), so a
// blank field and its default compare as the same server.
export function embeddingSharesChatCredential(
  chat: { provider?: string; baseUrl?: string },
  embed: { provider?: string; baseUrl?: string },
): boolean {
  if (!embed.provider || embed.provider !== chat.provider) return false;
  switch (capabilitiesFor(embed.provider).embeddingEndpoint) {
    case 'vendor':
      return true;
    case 'configured': {
      const a = trimBaseUrl(chat.baseUrl);
      return !!a && a === trimBaseUrl(embed.baseUrl);
    }
    default:
      return false;
  }
}

// Set by registry.ts openRouterFetch on an answer it got only by sending the
// request again without top_p (#2632). The SDK passes response headers through
// (lowercased), so a strategy can tell the top_p it asked for never arrived.
export const DROPPED_TOP_P_HEADER = 'x-subwave-dropped-top-p';

export function topPDropped(headers: Record<string, string> | undefined): boolean {
  return headers?.[DROPPED_TOP_P_HEADER] === '1';
}
