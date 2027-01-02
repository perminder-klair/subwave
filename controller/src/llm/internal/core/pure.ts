// Pure, side-effect-free LLM helpers — the unit-test seam
// (scripts/llm-pure.test.ts). No imports from `ai`, `settings` or `fs`; zod is
// the one allowed dependency. Keep it that way.

import { z } from 'zod';

// Duck-typed union of Error, AI SDK APICallError and the AI_RetryError wrapper.
// Every field is optional and narrowed before use.
interface ErrorLike {
  message?: unknown;
  statusCode?: unknown;
  status?: unknown;
  status_code?: unknown;
  code?: unknown;
  name?: unknown;
  cause?: ErrorLike;
  responseHeaders?: Record<string, string | undefined>;
  // AI_RetryError wrapper — the real APICallError lives here (see unwrapSdkError).
  lastError?: ErrorLike;
  errors?: ErrorLike[];
  // Parsed/raw upstream error body, carrying the machine-readable `error.code`.
  data?: unknown;
  responseBody?: unknown;
  // Diagnostics fields truncationError attaches / failureDiagnostics reads.
  text?: unknown;
  finishReason?: unknown;
  usage?: unknown;
  steps?: unknown;
  response?: { steps?: unknown; messages?: unknown };
}

// Providers populate different subsets (a local Ollama box often omits them
// entirely), so every field is optional.
export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  // The provider's own usage block, as the AI SDK passes it through (v7
  // `usage.raw`). Present on one model call's usage; the SDK drops it when it
  // sums several steps.
  raw?: unknown;
  // Flat detail counts. Pre-v7 SDK result shapes, and what
  // UsageMeter.attachTo puts on an error; never zero-filled.
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  reasoningTokens?: number;
}

// One record's token counts. input/output/total are always present (0 when the
// provider reported none, as before). The rest are present only when the
// provider REPORTED them, so an unmeasured count reads as absent, never as 0:
// - cachedInput: input tokens served from the provider's prompt cache (part
//   of `input`);
// - cacheWriteInput: input tokens written to it (Anthropic; part of `input`);
// - reasoning: thinking tokens (part of `output`);
// - calls / callInputs: how many billed model calls a metered record spans
//   (object and agent calls), and, when more than one, the input of each in
//   order (a multi-step agent re-sends its whole prompt on every step).
export interface UsageCounts {
  input: number;
  output: number;
  total: number;
  cachedInput?: number;
  cacheWriteInput?: number;
  reasoning?: number;
  calls?: number;
  callInputs?: number[];
}

type UsageDetails = Pick<UsageCounts, 'cachedInput' | 'cacheWriteInput' | 'reasoning'>;

// One step's tool call / result off an AI SDK agent result. The
// provider-varying `input`/`args` and `output`/`result` aliases stay `unknown`.
export interface ToolCallLike {
  toolName?: string;
  toolCallId?: string;
  input?: unknown;
  args?: unknown;
}
interface ToolResultLike {
  toolCallId?: string;
  output?: unknown;
  result?: unknown;
}
export interface StepLike {
  toolCalls?: ToolCallLike[];
  toolResults?: ToolResultLike[];
  usage?: TokenUsage;
  totalUsage?: TokenUsage;
}

// The flattened discovery-tool entry surfaced to /debug.
export interface ToolCallSummary {
  name: string | undefined;
  args: unknown;
  result: unknown;
  // One-based discovery round, retained for faithful native-shortlist replay.
  round: number;
}

// Reasoning is suppressed at the provider layer when `llm.reasoning` is off;
// leftover <think> tags are stripped here defensively.
const THINK_TAG_RE = /<think>[\s\S]*?<\/think>\s*/gi;
const CLOSE_THINK_RE = /<\/think>/i;
const ANY_THINK_TAG_RE = /<\/?think>/gi;

function normSeg(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

// Harmony / channel reasoning (gpt-oss, Gemma-4). Keep only the FINAL channel's
// message; with no final channel the whole reply is scaffolding. Some llama.cpp
// builds omit the trailing pipe, hence the optional `|` before `>`.
const FINAL_CHANNEL_RE = /<\|channel\|?>\s*final\s*<\|message\|?>/gi;
const ANY_CHANNEL_OPEN_RE = /<\|channel\|?>/i;
const HARMONY_TOKENS_RE = /<\|(?:start|end|return|message|channel)\|?>/gi;

export function stripThinking(s: string): string {
  if (!s || typeof s !== 'string') return s;
  let t = s.replace(THINK_TAG_RE, '');
  // Stray closing </think> with no opener: one close tag is a leak with the
  // answer after it (keep the LAST segment); three or more, or a repeat, is a
  // runaway loop whose tail is truncated (keep the FIRST).
  if (CLOSE_THINK_RE.test(t)) {
    const segs = t.split(/<\/think>/i).map((x) => x.trim()).filter(Boolean);
    if (segs.length) {
      const norm = segs.map(normSeg);
      const hasRepeat = norm.some((v, i) => norm.indexOf(v) !== i);
      t = segs.length >= 3 || hasRepeat ? segs[0] : segs[segs.length - 1];
    }
  }
  // Unterminated opener (#947): everything from it on is trapped reasoning.
  const openThink = t.search(/<think>/i);
  if (openThink !== -1) t = t.slice(0, openThink);
  let lastFinalEnd = -1;
  for (const m of t.matchAll(FINAL_CHANNEL_RE)) {
    lastFinalEnd = (m.index ?? 0) + m[0].length;
  }
  if (lastFinalEnd !== -1) {
    t = t.slice(lastFinalEnd);
  } else {
    const open = t.search(ANY_CHANNEL_OPEN_RE);
    if (open !== -1) t = t.slice(0, open);
  }
  // No stray think tag or harmony control token ever reaches TTS/booth.
  return t.replace(ANY_THINK_TAG_RE, '').replace(HARMONY_TOKENS_RE, '').trim();
}

// A 'length' finish means the reply was cut at the output-token cap, which for
// DJ free text is always a runaway generation (#947). Returns the Error to
// throw, or null when the reply finished normally. The message carries no digits
// so the transient/failover classifiers can't read it as a status.
export interface TruncationError extends Error {
  text?: string;
  finishReason: 'length';
  usage?: unknown;
}
export function truncationError(result: { finishReason?: string; text?: string; usage?: unknown }): TruncationError | null {
  if (result?.finishReason !== 'length') return null;
  const err = new Error('reply truncated at the output-token cap — refusing to air a runaway generation') as TruncationError;
  err.text = result.text;
  err.finishReason = 'length';
  err.usage = result.usage;
  return err;
}

// Pull a JSON object out of a free-text reply, for djObject's recovery path.
export function extractJson(s: string): string {
  if (!s) throw new Error('empty model response');
  const t = s.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('no JSON object in model response');
  return t.slice(start, end + 1);
}

// The arguments of a tool call a model wrote as TEXT in Gemma 4's own syntax,
// as JSON, or null when the reply holds no complete call to `name`:
//
//   <|tool_call>call:done{id:<|"|>tr-123<|"|>,reason:<|"|>lifts it<|"|>}<tool_call|>
//
// Keys are bare and strings sit between <|"|> marks, which JSON.parse refuses.
// Ollama normally parses this into a real call, but a reply missing its opening
// tag comes through as content (#2575). Only the named tool is read: a leaked
// discovery call is never an answer.
const GEMMA_QUOTE = '<|"|>';
export function leakedToolCallArgs(s: string, name: string): string | null {
  const call = `call:${name}`;
  for (let from = s.indexOf(call); from !== -1; from = s.indexOf(call, from + 1)) {
    const open = /^\s*(?=\{)/.exec(s.slice(from + call.length));
    if (!open || /[\w:]/.test(s[from - 1] ?? '')) continue;
    const args = gemmaArgsToJson(s, from + call.length + open[0].length);
    if (args !== null) return args;
  }
  return null;
}

// One Gemma 4 argument object, from its `{` to the matching `}`. Null when it
// never closes, as in a reply cut at the token cap.
function gemmaArgsToJson(s: string, start: number): string | null {
  let out = '';
  let depth = 0;
  for (let i = start; i < s.length;) {
    if (s.startsWith(GEMMA_QUOTE, i)) {
      const end = s.indexOf(GEMMA_QUOTE, i + GEMMA_QUOTE.length);
      if (end === -1) return null;
      out += JSON.stringify(s.slice(i + GEMMA_QUOTE.length, end));
      i = end + GEMMA_QUOTE.length;
      continue;
    }
    // A string already in JSON quotes, or a bare word: a key when a colon
    // follows, else a literal (true, null) copied as it is.
    const token = /^(?:"(?:[^"\\]|\\.)*"|[A-Za-z_][\w-]*)/.exec(s.slice(i))?.[0];
    if (token) {
      const isBareKey = token[0] !== '"' && /^\s*:/.test(s.slice(i + token.length));
      out += isBareKey ? JSON.stringify(token) : token;
      i += token.length;
      continue;
    }
    const c = s[i];
    out += c;
    i += 1;
    if (c === '{') depth += 1;
    else if (c === '}' && --depth === 0) return out;
  }
  return null;
}

const count = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
const field = (o: unknown, k: string): unknown =>
  o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined;

// The cache and reasoning counts ONE model call's provider reported. Read off
// the provider's raw usage block, because the SDK's normalised
// `inputTokenDetails` / `outputTokenDetails` zero-fill what a provider never
// sent (the OpenAI-compatible and DeepSeek converters write `?? 0`), which
// would log "0 cached" for a server with no prompt cache at all. Shapes:
// - DeepSeek: `prompt_cache_hit_tokens` (+ `prompt_cache_miss_tokens`, the
//   rest of the prompt), `completion_tokens_details.reasoning_tokens`;
// - OpenAI chat and compatible servers (vLLM, llama.cpp, OpenRouter):
//   `prompt_tokens_details.cached_tokens`,
//   `completion_tokens_details.reasoning_tokens`;
// - OpenAI responses: `input_tokens_details.cached_tokens`,
//   `output_tokens_details.reasoning_tokens`;
// - Anthropic: `cache_read_input_tokens`, `cache_creation_input_tokens`,
//   `output_tokens_details.thinking_tokens`;
// - Google: `cachedContentTokenCount`, `thoughtsTokenCount`;
// - Ollama: none of them, so nothing is recorded.
// With no raw block, only the flat fields (pre-v7 shapes, an error's attached
// sum) count.
export function usageDetailsOf(u: TokenUsage | null | undefined): UsageDetails {
  const raw = u?.raw && typeof u.raw === 'object' ? u.raw : null;
  const out: UsageDetails = {};
  const cachedInput = raw
    ? count(field(raw, 'prompt_cache_hit_tokens'))
      ?? count(field(field(raw, 'prompt_tokens_details'), 'cached_tokens'))
      ?? count(field(field(raw, 'input_tokens_details'), 'cached_tokens'))
      ?? count(field(raw, 'cache_read_input_tokens'))
      ?? count(field(raw, 'cachedContentTokenCount'))
    : count(u?.cachedInputTokens);
  const cacheWriteInput = raw ? count(field(raw, 'cache_creation_input_tokens')) : count(u?.cacheWriteInputTokens);
  const reasoning = raw
    ? count(field(field(raw, 'completion_tokens_details'), 'reasoning_tokens'))
      ?? count(field(field(raw, 'output_tokens_details'), 'reasoning_tokens'))
      ?? count(field(field(raw, 'output_tokens_details'), 'thinking_tokens'))
      ?? count(field(raw, 'thoughtsTokenCount'))
    : count(u?.reasoningTokens);
  if (cachedInput !== undefined) out.cachedInput = cachedInput;
  if (cacheWriteInput !== undefined) out.cacheWriteInput = cacheWriteInput;
  if (reasoning !== undefined) out.reasoning = reasoning;
  return out;
}

// Sum detail counts across calls. A count no call reported stays absent; one
// that some calls reported sums over those.
function addDetails(into: UsageDetails, d: UsageDetails): void {
  for (const k of ['cachedInput', 'cacheWriteInput', 'reasoning'] as const) {
    if (d[k] !== undefined) into[k] = (into[k] ?? 0) + (d[k] as number);
  }
}

// Normalise the AI SDK usage block. In v7 `usage` already sums across steps;
// `totalUsage` is the deprecated alias, kept for pre-v7-shaped fixtures. The
// SDK's sum drops each call's raw block, so the detail counts are summed from
// the steps when the result has them.
export function usageOf(
  result: { totalUsage?: TokenUsage; usage?: TokenUsage; steps?: unknown } | null | undefined,
): UsageCounts {
  const u: TokenUsage = result?.usage || result?.totalUsage || {};
  const input = u.inputTokens ?? u.promptTokens ?? 0;
  const output = u.outputTokens ?? u.completionTokens ?? 0;
  const total = u.totalTokens ?? (input + output);
  const details: UsageDetails = {};
  const steps = Array.isArray(result?.steps) ? (result.steps as StepLike[]) : [];
  if (steps.length) {
    for (const step of steps) addDetails(details, usageDetailsOf(step?.usage));
  } else {
    addDetails(details, usageDetailsOf(u));
  }
  return { input, output, total, ...details };
}

// Every billed provider call inside one per-leg attempt, summed as it ENDS
// rather than read off a result afterwards. A result only exists for a call
// that returned: a declined forced tool, an unparseable object, a step cap
// hit mid-exploration, a later leg's throw or a transient retry all leave
// billed calls with no result to read, and the daily token cap
// (telemetry/log.ts record()) only counts what reaches the record. Each
// generateText/ToolLoopAgent in the attempt registers `onLanguageModelCallEnd`;
// `usage()` is the success figure and `attachTo(err)` puts the same sum on a
// throw, where failureDiagnostics reads it. One meter per leg attempt, so a
// failover's backup leg records its own spend and nothing is counted twice.
export interface UsageMeter {
  readonly onLanguageModelCallEnd: (event: { usage?: TokenUsage }) => void;
  usage(): UsageCounts;
  attachTo(err: unknown): void;
}

export function createUsageMeter(): UsageMeter {
  const sum = { input: 0, output: 0, total: 0 };
  const details: UsageDetails = {};
  const callInputs: number[] = [];
  return {
    onLanguageModelCallEnd: (event) => {
      const u = usageOf({ usage: event?.usage });
      sum.input += u.input;
      sum.output += u.output;
      sum.total += u.total;
      // One event is one model call, so its raw block is still there.
      addDetails(details, usageDetailsOf(event?.usage));
      callInputs.push(u.input);
    },
    usage: () => ({
      ...sum,
      ...details,
      ...(callInputs.length ? { calls: callInputs.length } : {}),
      ...(callInputs.length > 1 ? { callInputs: [...callInputs] } : {}),
    }),
    attachTo(err) {
      // A metered zero says nothing, so it never overwrites usage an error
      // already carried; otherwise the meter saw every call the error did.
      if (!err || typeof err !== 'object' || sum.total <= 0) return;
      try {
        (err as ErrorLike).usage = {
          inputTokens: sum.input, outputTokens: sum.output, totalTokens: sum.total,
          ...(details.cachedInput !== undefined ? { cachedInputTokens: details.cachedInput } : {}),
          ...(details.cacheWriteInput !== undefined ? { cacheWriteInputTokens: details.cacheWriteInput } : {}),
          ...(details.reasoning !== undefined ? { reasoningTokens: details.reasoning } : {}),
        } satisfies TokenUsage;
      } catch { /* A frozen error keeps whatever it carried. */ }
    },
  };
}

// Per-step performance stats aggregated for /debug, in ms. undefined when the
// result carries none, so the record omits the field.
export function perfOf(result: any): { modelMs: number; stepMs: number; toolMs?: Record<string, number>; tokensPerSec?: number } | undefined {
  const steps = Array.isArray(result?.steps) ? result.steps : [];
  let found = false;
  let modelMs = 0;
  let stepMs = 0;
  const toolMs: Record<string, number> = {};
  for (const s of steps) {
    const p = s?.performance;
    if (!p) continue;
    found = true;
    if (Number.isFinite(p.responseTimeMs)) modelMs += p.responseTimeMs;
    if (Number.isFinite(p.stepTimeMs)) stepMs += p.stepTimeMs;
    for (const [callId, ms] of Object.entries(p.toolExecutionMs || {})) {
      if (!Number.isFinite(ms)) continue;
      const name = (s.toolCalls || []).find((c: any) => c?.toolCallId === callId)?.toolName || callId;
      toolMs[name] = (toolMs[name] || 0) + (ms as number);
    }
  }
  if (!found) return undefined;
  const out: { modelMs: number; stepMs: number; toolMs?: Record<string, number>; tokensPerSec?: number } = {
    modelMs: Math.round(modelMs),
    stepMs: Math.round(stepMs),
  };
  if (Object.keys(toolMs).length) {
    out.toolMs = Object.fromEntries(Object.entries(toolMs).map(([k, v]) => [k, Math.round(v)]));
  }
  const tps = result?.finalStep?.performance?.effectiveOutputTokensPerSecond;
  if (Number.isFinite(tps) && tps > 0) out.tokensPerSec = Math.round(tps * 10) / 10;
  return out;
}

// Result warnings flattened for the success record — the tripwire for a provider
// that ignores the `reasoning` param. undefined when there are none.
export function warningsOf(result: any): string[] | undefined {
  const list = Array.isArray(result?.warnings) ? result.warnings : [];
  const out = list.map((w: any) => {
    if (typeof w === 'string') return w;
    const head = [w?.type, w?.setting].filter(Boolean).join(':');
    const tail = w?.details || w?.message || '';
    return tail ? `${head || 'warning'} — ${tail}` : (head || JSON.stringify(w));
  }).filter(Boolean);
  return out.length ? out : undefined;
}

// Daily LLM token budget: 'soft' drops to the cheap picker and mutes optional
// segments, 'hard' stops calling the model at all. Caller owns count and cap.
// cap <= 0 disables (the default); softPct of 0 or 100 disables the soft tier.
export function budgetMode(
  { used, cap, softPct }: { used: number; cap: number; softPct: number },
): 'normal' | 'soft' | 'hard' {
  if (!Number.isFinite(cap) || cap <= 0) return 'normal';
  if (used >= cap) return 'hard';
  if (softPct > 0 && softPct < 100 && used >= cap * (softPct / 100)) return 'soft';
  return 'normal';
}

// Classifiers gating two recovery mechanisms:
//   isTransient          → retry the SAME leg (5xx / plain 429 / socket).
//   isUnreachable        → fail over to the BACKUP leg (host is down). Strict
//                          subset of isTransient, EXCLUDING 408/425/429/5xx —
//                          a host that answers with a status is reachable (#320).
//   isQuotaOrAuthError   → fail over; host up but refusing this leg, so retrying
//                          it is futile. Pulled OUT of the transient set (#438).
//   isUpstreamOverloaded → fail over, but deliberately LEFT IN the transient set
//                          (#671): a saturated route can clear in a second, so
//                          same-leg retry gets first crack and only a persistent
//                          overload reaches failover.
//   isModelUnavailable   → fail over; permanent even with a transient status.
//   isServerExhausted    → fail over; a 5xx that survived same-leg retries means
//                          this leg cannot serve the call (bare-500 servers have
//                          no wording for the message classifiers to match).
//   isConnectionRefused  → NOT transient in practice: withTransientRetry skips
//                          same-leg retries for it so failover decides at once.

// AI_RetryError is a wrapper with no statusCode/cause/responseHeaders of its
// own; the real APICallError lives in err.lastError / err.errors[]. Every
// classifier must unwrap first or an SDK-retried call classifies as nothing and
// never fails over. Duck-typed to keep this file `ai`-free.
export function unwrapSdkError(err: ErrorLike): ErrorLike;
export function unwrapSdkError(err: ErrorLike | null | undefined): ErrorLike | null | undefined;
export function unwrapSdkError(err: ErrorLike | null | undefined): ErrorLike | null | undefined {
  if (!err) return err;
  const inner = err.lastError
    ?? (Array.isArray(err.errors) && err.errors.length ? err.errors[err.errors.length - 1] : undefined);
  return inner ?? err;
}

// Stable control codes are checked before message/status heuristics, including
// SDK retry wrappers. Control errors are never a same-leg retry or a provider
// verdict; caller cancellation never fails over, the two call timeouts fail
// over once (isCallTimeout below, failover.ts).
export function isProviderRequestTimeout(err: ErrorLike | null | undefined): boolean {
  err = unwrapSdkError(err);
  return err?.code === 'PROVIDER_REQUEST_TIMEOUT';
}
export function isGenerationControlError(err: ErrorLike | null | undefined): boolean {
  err = unwrapSdkError(err);
  return isProviderRequestTimeout(err) || err?.code === 'GENERATION_CANCELLED' || err?.name === 'AgentDeadlineError';
}

// A local parse failure — JSON.parse's SyntaxError, a schema's ZodError — is
// built from the MODEL'S OWN output, and V8 quotes that output in the message
// ('Unexpected token \'F\', "Forbidden..." is not valid JSON'). So every
// message-reading branch below sees an empty message for one: a reply that
// happens to say "Forbidden", "quota" or "503" is not a provider verdict.
// Status and code checks are unaffected (these errors carry neither).
function isLocalParseError(err: ErrorLike | null | undefined): boolean {
  return err?.name === 'SyntaxError' || err?.name === 'ZodError';
}
function providerMessage(err: ErrorLike): string {
  if (isLocalParseError(err)) return '';
  const own = String(err.message || '');
  if (own) return own;
  return isLocalParseError(err.cause) ? '' : String(err.cause?.message || '');
}

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_CODE = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
]);

export function isTransient(err: ErrorLike | null | undefined): boolean {
  if (!err) return false;
  err = unwrapSdkError(err);
  if (isGenerationControlError(err)) return false;
  // Permanent for this leg — propagate to withFailover before considering
  // transient statuses or transport hints. A plain rate-limit stays transient.
  if (isModelUnavailable(err) || isQuotaOrAuthError(err)) return false;
  const status = err.statusCode ?? err.status ?? err.cause?.statusCode ?? err.cause?.status;
  if (typeof status === 'number' && TRANSIENT_STATUS.has(status)) return true;
  const code = err.code ?? err.cause?.code;
  if (typeof code === 'string' && TRANSIENT_CODE.has(code)) return true;
  const name = err.name ?? err.cause?.name;
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  const msg = providerMessage(err);
  if (/\b(408|425|429|500|502|503|504)\b/.test(msg)) return true;
  if (/socket hang up|fetch failed|network.*(error|timeout)/i.test(msg)) return true;
  return false;
}

// Host down, not merely busy. withDeadline's AgentDeadlineError deliberately
// does NOT match — a model that overthinks is not a host that is down. The
// failover path reads the deadline on its own (isCallTimeout below), and only
// a primary silent for its whole budget is marked down for it (failover.ts).
const UNREACHABLE_CODE = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT',
]);

export function isUnreachable(err: ErrorLike | null | undefined): boolean {
  if (!err) return false;
  err = unwrapSdkError(err);
  if (isProviderRequestTimeout(err)) return true;
  if (isGenerationControlError(err)) return false;
  const code = err.code ?? err.cause?.code;
  if (typeof code === 'string' && UNREACHABLE_CODE.has(code)) return true;
  const name = err.name ?? err.cause?.name;
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  const msg = providerMessage(err);
  if (/fetch failed|socket hang up|getaddrinfo|connect ECONNREFUSED|connect ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(msg)) {
    return true;
  }
  return false;
}

// A 5xx that SURVIVED same-leg retries: the leg answered but cannot serve this
// call. The canonical case is a server with no model loaded — it answers a bare
// 500 with no wording, so every message classifier (isModelUnavailable and
// friends) sees nothing to match, and the call dies with the configured backup
// sitting idle. Status-based by design: only the 5xx subset that isTransient
// retries ({500, 502, 503, 504}) can reach failover having burned its same-leg
// budget. The status code, when the error carries one, is the whole answer: a
// 400 whose MESSAGE happens to contain "500" ("max_tokens must be at most
// 500") is a bad request, not a server that cannot serve, and reading it as one
// would park a healthy primary for the whole sticky window. The message is
// consulted only for an error with no status at all (a transport that folds the
// status into its text), mirroring isTransient's wording band for that case.
const EXHAUSTED_STATUS = new Set([500, 502, 503, 504]);

export function isServerExhausted(err: ErrorLike | null | undefined): boolean {
  if (!err) return false;
  err = unwrapSdkError(err);
  if (isGenerationControlError(err)) return false;
  const status = err.statusCode ?? err.status ?? err.status_code
    ?? err.cause?.statusCode ?? err.cause?.status ?? err.cause?.status_code;
  if (typeof status === 'number') return EXHAUSTED_STATUS.has(status);
  const msg = providerMessage(err);
  return /\b(500|502|503|504)\b/.test(msg);
}

// A host that refuses the connection or cannot be resolved is not coming back
// within a retry backoff (0.5s + 1.5s): same-leg retries against it only add
// latency before failover gets to decide, and a service mid-restart is better
// served by the backup than by waiting out the port. EAI_AGAIN (temporary DNS
// failure) stays retryable — it can clear in a second.
//
// A connect timeout (undici's UND_ERR_CONNECT_TIMEOUT, "Connect Timeout
// Error") counts too: no TCP handshake within undici's 10 s means the host or
// its route is gone, and every retry re-pays the 10 s. The SDK's three
// attempts under withTransientRetry's three cost ~114 s per leg in a live
// outage before the backup was tried. A bare ETIMEDOUT (a socket that stalled
// after connecting) stays retryable.
const CONNECTION_REFUSED_CODE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT']);

export function isConnectionRefused(err: ErrorLike | null | undefined): boolean {
  const seen = new Set<ErrorLike>();
  while (err && typeof err === 'object' && !seen.has(err)) {
    seen.add(err);
    if (isGenerationControlError(err) || isLocalParseError(err)) return false;
    const inner = unwrapSdkError(err);
    if (inner !== err) { err = inner; continue; }
    if (typeof err.code === 'string' && CONNECTION_REFUSED_CODE.has(err.code)) return true;
    if (/connect ECONNREFUSED|ENOTFOUND|Connect Timeout Error|UND_ERR_CONNECT_TIMEOUT/i.test(providerMessage(err))) return true;
    err = err.cause;
  }
  return false;
}

// Quota / billing rejection or auth failure: host up but this leg cannot
// recover, so failover treats it like host-down (#438). Detected by MESSAGE
// because providers surface it differently; a bare 429 with no quota signature
// stays a plain transient rate-limit.
const QUOTA_RE = /usage limit|quota|exceeded your current|insufficient[ _]?(quota|funds|credit|balance)|requires more credits|can only afford|upgrade for higher|out of credit|payment required/i;
// DJ Brain's monthly cap: a 429 that does not move until the month rolls.
const BRAIN_CAP_CODE = 'monthly_cap';
const BRAIN_CAP_RE = /monthly [\w-]+ budget reached|overage runaway ceiling reached|no cloud-voice budget/i;

// The upstream's machine-readable error code, when the SDK preserved the body.
// Preferred over message-sniffing, which a reword would defeat.
function upstreamErrorCode(err: ErrorLike): string {
  const body = err.data ?? err.responseBody;
  const parsed = typeof body === 'string'
    ? (() => { try { return JSON.parse(body); } catch { return null; } })()
    : body;
  const code = (parsed as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === 'string' ? code : (typeof err.code === 'string' ? err.code : '');
}
// Model retired, removed, or never present on this leg: the host is up and the
// credentials are good, but THIS model will never answer again — no retry and no
// wait recovers it, so failover must treat it like host-down. A hosted provider
// retiring a model otherwise silences every generation until an operator
// notices, with the fallback leg sitting idle and correctly configured.
//
// Detected by the machine-readable code first and by MESSAGE second, the same
// way QUOTA_RE is, because providers word this very differently. Deliberately
// NOT by a bare 404: it may be a wrong URL or an unrelated missing resource.
// A bare HTTP 404 is not host-unreachable either. Google's `status: NOT_FOUND`
// is that bare 404 by another name (files, cached content and wrong paths use
// it too), so for Gemini the wording decides.
const MODEL_GONE_CODES = new Set(['model_not_found', 'model_not_available', 'model_terminated']);
// Require a model subject and a permanent verdict, not arbitrary intervening
// prose about another resource. Dots/colons/slashes are valid model-ID bytes.
// Plain "unavailable" is ambiguous (e.g. overload), so it is code-only.
// Gemini names the model as a resource and answers a mistyped or retired id
// with "models/<id> is not found for API version v1beta, or is not supported
// for generateContent" (#2101). The tail covers a model that exists but cannot
// generate (an embedding id), which this leg cannot serve either.
const MODEL_GONE_RE = /\b(?:unknown|no such|unsupported) model\b|\bmodel(?:s\/[\w.:/-]{1,60}|\s+[`'"]?[\w.:/-]{1,60}[`'"]?)?\s+(?:(?:was|is|has been) (?:retired|removed|decommissioned|deprecated)|(?:is )?not found|does not exist|(?:is )?no longer available|(?:is )?not available(?=$|[.,;]))\b/i;
// Ollama's incident wording omits "model". Bound it to a single model-ID token
// containing a digit, dot or colon, followed by the dated retirement sentence.
const MODEL_ID_RETIRED_RE = /^\s*(?=[\w.:/-]*[\d.:])[\w.:/-]{1,60} was retired at \d{4}-\d{2}-\d{2}\b/i;
// Anthropic answers a retired or unknown model id with a 404 whose error type is
// `not_found_error` and whose whole message is `model: <id>`. A proxy relays it
// as a tail inside its own error (CLIProxyAPI: "…; last upstream error:
// not_found_error: model: claude-3-5-haiku-20241022)"), often under a 429 with
// a day-long Retry-After, which is how it read as a rate limit and burned three
// SDK attempts per call. The type name anchors the relayed form; the bare form
// counts only on a 404, where the message IS the whole answer.
const ANTHROPIC_MODEL_NOT_FOUND_RE = /\bnot_found_error:?\s+model:\s*[`'"]?[\w.:/-]{1,60}[`'"]?(?=$|[\s;),])/i;
const BARE_MODEL_ID_RE = /^\s*model:\s*[`'"]?[\w.:/-]{1,60}[`'"]?\s*$/i;

export function isModelUnavailable(err: ErrorLike | null | undefined): boolean {
  if (!err) return false;
  err = unwrapSdkError(err);
  if (MODEL_GONE_CODES.has(upstreamErrorCode(err))) return true;
  const msg = providerMessage(err);
  if (MODEL_GONE_RE.test(msg) || MODEL_ID_RETIRED_RE.test(msg) || ANTHROPIC_MODEL_NOT_FOUND_RE.test(msg)) return true;
  const status = err.statusCode ?? err.status ?? err.cause?.statusCode ?? err.cause?.status;
  return status === 404 && BARE_MODEL_ID_RE.test(msg);
}

const AUTH_RE = /invalid[ _]?api[ _]?key|incorrect[ _]?api[ _]?key|unauthorized|authentication (failed|error)|forbidden|api key (not|is|was) /i;

export function isQuotaOrAuthError(err: ErrorLike | null | undefined): boolean {
  if (!err) return false;
  err = unwrapSdkError(err);
  const status = err.statusCode ?? err.status ?? err.cause?.statusCode ?? err.cause?.status;
  if (status === 401 || status === 403) return true;
  // A bare 429 is deliberately NOT enough — only one whose message names a
  // quota, via QUOTA_RE below.
  if (status === 402) return true;
  const msg = providerMessage(err);
  if (AUTH_RE.test(msg)) return true;
  if (QUOTA_RE.test(msg)) return true;
  // Monthly cap: by code first, message second.
  if (upstreamErrorCode(err) === BRAIN_CAP_CODE) return true;
  if (BRAIN_CAP_RE.test(msg)) return true;
  return false;
}

// A quota refusal that names the model it counts (Gemini's per-model free
// tier: "Quota exceeded for metric: …, limit: 50, model: gemini-2.5-pro"). It
// is that model's, not the key's: another model on the same key still
// answers, so hold.ts holds only the model (failureScope). Money is never a
// model's: an account out of credit or balance, or a 402, is refused on every
// model whichever one the message happens to name ("Insufficient credits for
// model: …").
const MODEL_QUOTA_RE = /\bmodel\s*[:=]|\bper[ _-]?model\b/i;
const ACCOUNT_FUNDS_RE = /\bcredits?\b|\bbalance\b|\bfunds\b|\bpayment\b|\bafford\b/i;

export function isModelQuota(err: ErrorLike | null | undefined): boolean {
  if (!err) return false;
  err = unwrapSdkError(err);
  const status = err.statusCode ?? err.status ?? err.cause?.statusCode ?? err.cause?.status;
  if (status === 401 || status === 402 || status === 403) return false;
  const msg = providerMessage(err);
  return QUOTA_RE.test(msg) && MODEL_QUOTA_RE.test(msg) && !ACCOUNT_FUNDS_RE.test(msg);
}

// A refusal of the key itself, which every model it reaches meets alike: a
// rejected key (401, or auth wording), an account that must pay (402), a
// quota that does not name its model, or the DJ Brain's monthly cap. A 403
// with none of that wording is not one: it is the model's or the request's
// (a moderation flag, a region-locked or gated model), so hold.ts holds only
// that model (failureScope) and a backup on the same key still takes the call.
export function isKeyRefusal(err: ErrorLike | null | undefined): boolean {
  if (!err) return false;
  err = unwrapSdkError(err);
  const status = err.statusCode ?? err.status ?? err.cause?.statusCode ?? err.cause?.status;
  if (status === 401 || status === 402) return true;
  const msg = providerMessage(err);
  if (AUTH_RE.test(msg)) return true;
  if (upstreamErrorCode(err) === BRAIN_CAP_CODE || BRAIN_CAP_RE.test(msg)) return true;
  return QUOTA_RE.test(msg) && !isModelQuota(err);
}

// A reachable gateway relayed a SATURATED upstream (#671). Kept tight so it
// can't steal plain rate-limit 429s: an explicit overload phrase or a 529 only.
const UPSTREAM_OVERLOAD_RE = /upstream error|resource[ _]?exhausted|overloaded|no instances?\b.*\bavailable|worker local total request limit/i;

export function isUpstreamOverloaded(err: ErrorLike | null | undefined): boolean {
  if (!err) return false;
  err = unwrapSdkError(err);
  const status = err.statusCode ?? err.status ?? err.cause?.statusCode ?? err.cause?.status;
  if (status === 529) return true; // Anthropic "Overloaded" — outside TRANSIENT_STATUS
  const msg = providerMessage(err);
  return UPSTREAM_OVERLOAD_RE.test(msg);
}

// A plain rate-limit 429 with no quota wording (#738): stays transient, so
// same-leg retries go first. Deliberately NOT any bare 429 — it must also carry
// rate-limit wording or a Retry-After header, so a self-hosted box answering 429
// on a concurrency spike doesn't switch to a paid cloud fallback.
const RATE_LIMIT_RE = /rate.?limit|too many requests|requests? per (?:minute|day|hour)|\b[rt]p[mdh]\b/i;

export function isRateLimited(err: ErrorLike | null | undefined): boolean {
  if (!err) return false;
  err = unwrapSdkError(err);
  const status = err.statusCode ?? err.status ?? err.cause?.statusCode ?? err.cause?.status;
  const msg = providerMessage(err);
  const is429 = status === 429 || (status == null && /\b429\b/.test(msg));
  if (!is429) return false;
  const headers = err.responseHeaders ?? err.cause?.responseHeaders;
  const hasRetryAfter = !!(headers?.['retry-after'] ?? headers?.['retry-after-ms']);
  return hasRetryAfter || RATE_LIMIT_RE.test(msg);
}

// The leg could not keep up with this call: a rate limit, an overload, a 5xx, a
// dropped or silent connection, or a provider request timeout. Never a refusal,
// which sending less does not cure. A caller with several calls in flight sends
// fewer on it (music/tag-library/tag.ts).
export function isLegBusy(err: ErrorLike | null | undefined): boolean {
  if (!err || isQuotaOrAuthError(err) || isModelUnavailable(err)) return false;
  return isProviderRequestTimeout(err) || isTransient(err) || isRateLimited(err)
    || isServerExhausted(err) || isUpstreamOverloaded(err);
}

// The agent's own wall-clock budget ran out (withDeadline in retry.ts).
function isAgentDeadline(err: ErrorLike | null | undefined): boolean {
  return unwrapSdkError(err)?.name === 'AgentDeadlineError';
}

// An agent deadline that ended a leg early because it had not answered once by
// its first-answer share (failover-policy.ts FIRST_ANSWER_SHARE): the leg
// stopped being waited for, which is not proof that it was silent for its whole
// budget, so it moves only this call (no 'hung' window, failover.ts). Set by
// withDeadline's first-answer timer and by the agent strategy's native cut on
// an unanswered leg of a two-leg call (strategy/agent.ts), the same moment.
export function markFirstAnswerCut<E>(err: E): E {
  if (err && typeof err === 'object') (err as { firstAnswerCut?: boolean }).firstAnswerCut = true;
  return err;
}

export function isFirstAnswerCut(err: ErrorLike | null | undefined): boolean {
  const inner = unwrapSdkError(err) as { firstAnswerCut?: unknown } | null | undefined;
  return isAgentDeadline(err) && inner?.firstAnswerCut === true;
}

// The call ran out of time: the provider request timeout or the agent deadline.
// Both fail over, at most once per call (see the timeout section in failover.ts).
export function isCallTimeout(err: ErrorLike | null | undefined): boolean {
  return isProviderRequestTimeout(err) || isAgentDeadline(err);
}

// Short reason string for logs. A transport failure surfaces as undici's opaque
// `TypeError: fetch failed` with the real errno on err.cause.code, not err.code.
export function errReason(err: ErrorLike | null | undefined): string {
  if (!err) return 'unknown';
  err = unwrapSdkError(err);
  const msg = String(err.message || err.cause?.message || '').trim();
  const code = err.code ?? err.cause?.code;
  const status = err.statusCode ?? err.status ?? err.cause?.statusCode ?? err.cause?.status;
  const detail = typeof code === 'string' ? code : typeof status === 'number' ? String(status) : '';
  if (msg && detail && !msg.includes(detail)) return `${msg.slice(0, 100)} (${detail})`;
  return msg.slice(0, 100) || detail || 'unknown';
}

// Flatten a tool-loop result's discovery trail for /debug. Excludes the
// synthetic `done` tool — that is the schema-emit signal, not a discovery action.
export function flattenToolCalls(result: { steps?: StepLike[] } | null | undefined): ToolCallSummary[] {
  return (result?.steps || []).flatMap((s, stepIndex) => {
    const results = s.toolResults || [];
    // Paired by call id where both carry one (the SDK always sets it): position
    // drifts once a step mixes `done` with a discovery call, or a call errors
    // (a refused one has no entry in toolResults), and would show `done`'s
    // result as a search's. Shapes without ids keep the positional pairing.
    const paired = results.some((r) => r.toolCallId);
    return (s.toolCalls || [])
      .filter((c) => c.toolName !== 'done')
      .map((c, i) => {
        const r = paired && c.toolCallId ? results.find((x) => x.toolCallId === c.toolCallId) : results[i];
        return {
          name: c.toolName,
          args: c.input ?? c.args ?? null,
          result: r?.output ?? r?.result ?? null,
          round: stepIndex + 1,
        };
      });
  });
}

// Terminal single-turn collapse (#1157): flatten an agent's chat window +
// discovery trail into ONE user message so a stalled tool loop can be finished
// by the single-turn forced-tool path. The findings block is load-bearing — the
// discovery results are the only place real candidate ids exist.

export interface TerminalMessageLike {
  role?: string;
  content?: unknown;
}

// Deliberately generous: this is the last resort before the pool picker, so a
// long prompt beats starving the model of the candidate it should have picked.
const TERMINAL_HISTORY_TURNS = 6;
const TERMINAL_TURN_CHARS = 600;
const TERMINAL_ARGS_CHARS = 300;
const TERMINAL_FINDING_CHARS = 4000;
const TERMINAL_FINDINGS_TOTAL = 24000;

// Text of one ModelMessage. Only `text` parts count — tool-call/result parts are
// covered by the findings block, and replaying them would reintroduce the turns
// this collapse exists to drop.
export function messageText(m: TerminalMessageLike | null | undefined): string {
  const c = m?.content;
  if (typeof c === 'string') return c.trim();
  if (!Array.isArray(c)) return '';
  return c
    .map((p) => {
      const part = p as { type?: string; text?: unknown } | null;
      return part && part.type === 'text' && typeof part.text === 'string' ? part.text : '';
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

function jsonish(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function renderFindings(toolCalls: ToolCallSummary[] | null | undefined): string {
  // flattenToolCalls already drops `done`, but this is also fed hand-built trails.
  const calls = (toolCalls || []).filter((c) => c && c.name !== 'done');
  if (!calls.length) return '';
  const lines = ['What your tools already found:'];
  let spent = 0;
  let dropped = 0;
  for (const c of calls) {
    const body = String(clipText(jsonish(c.result), TERMINAL_FINDING_CHARS));
    if (!body) continue;
    if (spent && spent + body.length > TERMINAL_FINDINGS_TOTAL) {
      dropped++;
      continue;
    }
    spent += body.length;
    const args = String(clipText(jsonish(c.args), TERMINAL_ARGS_CHARS));
    lines.push(`${c.name ?? 'tool'}(${args}) returned:`);
    lines.push(body);
  }
  if (dropped) lines.push(`(${dropped} further tool result${dropped === 1 ? '' : 's'} omitted for length.)`);
  return lines.length > 1 ? lines.join('\n') : '';
}

export function renderTerminalPrompt(
  messages: TerminalMessageLike[] | null | undefined,
  toolCalls: ToolCallSummary[] | null | undefined,
): string {
  const turns = (messages || [])
    .map((m) => ({ role: m?.role === 'assistant' ? 'assistant' : 'user', text: messageText(m) }))
    .filter((t) => t.text);
  // The last user turn IS the task, so it is restated on its own at the end,
  // out of a history block the model might read as already-handled.
  const lastUserIdx = turns.map((t) => t.role).lastIndexOf('user');
  const task = lastUserIdx >= 0 ? turns[lastUserIdx].text : '';
  const history = (lastUserIdx >= 0 ? [...turns.slice(0, lastUserIdx), ...turns.slice(lastUserIdx + 1)] : turns)
    .slice(-TERMINAL_HISTORY_TURNS);

  const out: string[] = [];
  if (history.length) {
    out.push('Earlier in this session:');
    for (const t of history) out.push(`${t.role}: ${String(clipText(t.text, TERMINAL_TURN_CHARS))}`);
    out.push('');
  }
  const findings = renderFindings(toolCalls);
  if (findings) {
    out.push(findings);
    out.push('');
  }
  if (task) {
    out.push('Your task:');
    out.push(task);
    out.push('');
  }
  out.push(findings
    ? 'Answer now, in one step, using only what is above — do not invent ids, titles or results that do not appear in it.'
    : 'Answer now, in one step.');
  return out.join('\n');
}

// Diagnostic info off an AI SDK structured-output error. Best-effort: every
// field is optional and missing ones are skipped.
export function failureDiagnostics(err: ErrorLike | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof err?.text === 'string') out.responseText = err.text;
  if (err?.finishReason) out.finishReason = err.finishReason;
  if (err?.usage) out.usage = usageOf({ usage: err.usage as TokenUsage });
  if (err?.cause?.message && err.cause.message !== err.message) {
    out.causeMessage = err.cause.message;
  }
  // Oversized string results are truncated: these live in the 120-entry /debug
  // ring for the process lifetime and one result can run to tens of KB.
  const clip = (v: unknown) => (typeof v === 'string' && v.length > 2000 ? `${v.slice(0, 2000)}… [truncated ${v.length - 2000} chars]` : v);
  const steps = err?.response?.steps || err?.steps;
  if (Array.isArray(steps) && steps.length) {
    out.toolCalls = steps.flatMap((s) => {
      const results = s.toolResults || [];
      return (s.toolCalls || []).map((c: ToolCallLike, i: number) => ({
        name: c.toolName,
        args: c.input ?? c.args ?? null,
        result: clip(results[i]?.output ?? results[i]?.result ?? null),
      }));
    });
    out.steps = steps.length;
  }
  return out;
}

// Levenshtein distance capped at `cap`; returns cap+1 for "farther".
function boundedLevenshtein(a: string, b: string, cap: number): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > cap) return cap + 1;
    prev = cur;
  }
  return prev[b.length];
}

// How many edits farther the runner-up must be for the best match to be
// accepted. On 22-char nanoids the intended id sits ~1-3 edits away and every
// other candidate ~18+, so a real near-miss clears it and a tie refuses.
const NEAREST_ID_MARGIN = 4;

// Resolve a model-returned id that is not in the candidate set to the one it
// meant, or null when no single safe match exists (#939 — small local models
// can't reproduce a 22-char nanoid verbatim). Prefix match first (exactly one
// candidate), then bounded Levenshtein within a length-scaled cap and clearly
// closer than the runner-up. Any ambiguity returns null and the caller falls
// back. Only consulted after an exact-id lookup misses.
export function nearestId(id: string, candidateIds: Iterable<string>): string | null {
  if (!id || typeof id !== 'string') return null;
  const ids = [...candidateIds];
  const prefix = ids.filter((c) =>
    c !== id
    && Math.min(c.length, id.length) >= 12
    && Math.abs(c.length - id.length) <= 3
    && (c.startsWith(id) || id.startsWith(c)));
  if (prefix.length === 1) return prefix[0];
  if (prefix.length > 1) return null;
  // Cap scales with the id's length so a short string can't fuzzy-match half
  // the set; 22-char nanoids get the full cap of 5.
  const cap = Math.min(5, Math.max(1, Math.floor(id.length / 4)));
  // Distances past cap + margin can affect neither the accept nor margin test.
  const bound = cap + NEAREST_ID_MARGIN;
  let best: string | null = null;
  let bestDist = bound + 1;
  let secondDist = bound + 1;
  for (const c of ids) {
    if (c === id) continue;
    const d = boundedLevenshtein(c, id, bound);
    if (d < bestDist) {
      secondDist = bestDist;
      bestDist = d;
      best = c;
    } else if (d < secondDist) {
      secondDist = d;
    }
  }
  if (!best || bestDist > cap) return null;
  return secondDist - bestDist >= NEAREST_ID_MARGIN ? best : null;
}

// ElevenLabs eleven_v3* family: `stability` is discrete (snapV3Stability).
// Lives here so cloud-speech's snap and the cue gate below share one place
// without an import cycle.
export function isElevenLabsV3(model: string): boolean {
  return /^eleven[_-]?v3/i.test(model || '');
}

// ElevenLabs families that render bracketed audio tags as expressive cues:
// eleven_v3* and eleven_v4* (v4 takes a continuous stability, so it is not a
// v3 for the snap). The family id below predates v4 and covers both. Named
// families only: a model that cannot render tags reads them aloud, so an
// unknown future id stays out until it is checked.
function isElevenLabsAudioTagModel(model: string): boolean {
  return /^eleven[_-]?v[34](?:[._-]|$)/i.test(model || '');
}

// Fish's natural-language bracket cues are an S2.1 capability. Custom model
// strings remain supported, but fail closed unless they identify that family.
export function isFishS21Model(model: string): boolean {
  return /^s2[._-]?1(?:[._-]|$)/i.test(model || '');
}

// Speech model ids from ElevenLabs' GET /v1/models, which also lists
// voice-changer and other non-speech models. Provider order is kept: it leads
// with the current generation.
export function elevenLabsTtsModelIds(data: unknown): string[] {
  if (!Array.isArray(data)) return [];
  return (data as { model_id?: unknown; can_do_text_to_speech?: unknown }[])
    .filter((m) => m?.can_do_text_to_speech === true)
    .map((m) => m.model_id)
    .filter((id): id is string => typeof id === 'string' && !!id);
}

export function cloudExpressionCueFamily(provider: string, model: string): 'fish-s21' | 'elevenlabs-v3' | null {
  if (provider === 'fish-audio' && isFishS21Model(model)) return 'fish-s21';
  if (provider === 'elevenlabs' && isElevenLabsAudioTagModel(model)) return 'elevenlabs-v3';
  return null;
}

// eleven_v3 only accepts stability ∈ {0, 0.5, 1}; any other value 400s the
// request. Snap a [0,1] slider value to the nearest rung; ties round to 0.5.
export function snapV3Stability(v: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0.5;
  return [0.5, 0, 1].reduce(
    (best, r) => (Math.abs(r - n) < Math.abs(best - n) ? r : best),
    0.5,
  );
}

// Malformed-payload rescue (observed on GLM/Zhipu): a `done` call failing Zod on
// one field is indistinguishable from never calling `done`, so it burns the whole
// recovery cascade. Repairs two shapes before validation: a nullable field sent
// as the string "null" or omitted → real null, and an object/array field
// double-encoded as a JSON string → parsed, then recursed into. Deliberately
// narrow — the JSON-string rescue fires only for object/array fields, since a
// genuine string value can look like JSON.
//
// MUST be applied at the OBJECT level (one z.preprocess over the whole schema),
// never per-field: the AI SDK renders tool inputSchemas with io:'input', where a
// per-field preprocess accepts `undefined` and so drops the field from the
// parent's `required` array in the schema every provider sees.
export function coerceModelPayload(raw: unknown, schema: z.ZodObject<z.ZodRawShape>): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out: Record<string, unknown> = { ...raw };
  for (const [key, field] of Object.entries(schema.shape) as [string, z.ZodTypeAny][]) {
    let v = out[key];
    if ((v === 'null' || v === undefined) && field.safeParse(null).success) {
      out[key] = null;
      continue;
    }
    if (v === undefined) continue; // missing non-nullable key — modelTolerant's fallbacks handle it
    // See through Nullable/Optional wrappers to the core type.
    let core: z.ZodTypeAny = field;
    while (core instanceof z.ZodNullable || core instanceof z.ZodOptional) core = core.unwrap() as z.ZodTypeAny;
    if ((core instanceof z.ZodObject || core instanceof z.ZodArray) && typeof v === 'string') {
      try {
        const parsed = JSON.parse(v);
        if (parsed && typeof parsed === 'object') v = parsed;
      } catch { /* not JSON — leave it, let normal validation reject it */ }
    }
    if (core instanceof z.ZodObject && v && typeof v === 'object' && !Array.isArray(v)) {
      v = coerceModelPayload(v, core);
    }
    out[key] = v;
  }
  return out;
}

// The schema wrapper call sites use: the plain object schema stays the wire
// contract, and this preprocess rides it so every parse path (done-tool args,
// text salvage, djObject recovery) gets the repair.
//
// `objectFallbacks` covers a REQUIRED object field — some providers drop a
// nullable nested object's `properties` entirely (#906), so such a field must
// stay non-nullable for them, yet a malformed value must degrade rather than
// throw. Only safe when the consumption site reads the placeholder as "nothing
// to do". A field-level .catch() is NOT equivalent: it drops the field from
// `required` under io:'input'.
//
// `onDiscard` fires when a fallback replaces a value that HAD content, so the
// operator can tell discarded output from the model choosing silence.
export function modelTolerant<T extends z.ZodObject<z.ZodRawShape>>(
  schema: T,
  opts?: {
    objectFallbacks?: Record<string, unknown>;
    onDiscard?: (field: string, value: unknown) => void;
  },
) {
  return z.preprocess((raw) => {
    const coerced = coerceModelPayload(raw, schema) as Record<string, unknown>;
    if (opts?.objectFallbacks && coerced && typeof coerced === 'object' && !Array.isArray(coerced)) {
      for (const [key, fallback] of Object.entries(opts.objectFallbacks)) {
        const fieldSchema: z.ZodTypeAny | undefined = schema.shape[key] as z.ZodTypeAny | undefined;
        if (!fieldSchema || fieldSchema.safeParse(coerced[key]).success) continue;
        const v = coerced[key];
        if (opts.onDiscard && v !== undefined && v !== null && v !== 'null') opts.onDiscard(key, v);
        coerced[key] = fallback;
      }
    }
    return coerced;
  }, schema);
}

// z.toJSONSchema() carries every .describe() through verbatim and some run to
// hundreds of words; schemaHint's recovery prompt needs only the structure.
function stripDescriptions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripDescriptions);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'description') continue;
      out[k] = stripDescriptions(v);
    }
    return out;
  }
  return value;
}

// JSON Schema for djObject's free-text recovery prompt, which is plain
// generateText with no schema on a provider channel. Swallows conversion
// failures rather than block the retry it exists to help.
export function schemaHint(schema: z.ZodTypeAny): string | null {
  try {
    return JSON.stringify(stripDescriptions(z.toJSONSchema(schema)));
  } catch {
    return null;
  }
}

// Trim `s` to at most `max` characters, on a word boundary where that keeps most
// of the budget (else a hard cut). Non-strings pass through untouched.
//
// A `.max(N)` on a model-generated field is a nudge, not a contract: a field a
// few chars over must not discard the whole object. Keep the `.max(N)` and clip
// the overflow from a TOP-LEVEL z.preprocess, same placement as modelTolerant.
export function clipText(s: unknown, max: number): unknown {
  if (typeof s !== 'string' || s.length <= max) return s;
  const cut = s.slice(0, max);
  const onWord = cut.replace(/\s+\S*$/, '');
  return (onWord.length >= max * 0.6 ? onWord : cut).trim();
}

// A persona `soul` gets SOUL_MAX (2000) where it is the seat's own prompt. Two
// consumers clamp to this shorter sketch instead: the multi-voice cast blocks
// (prompts/banter.ts, prompts/programme.ts) and the cloud-TTS delivery hint
// (speech/cloud-speech.ts). Whitespace is collapsed since a soul is multi-line.
export const SOUL_BRIEF_MAX = 320;
export function soulBrief(soul: unknown, max: number = SOUL_BRIEF_MAX): string {
  const s = String(soul ?? '').trim().replace(/\s+/g, ' ');
  if (s.length <= max) return s;
  return `${String(clipText(s, max)).replace(/[,;:.]+$/, '')}…`;
}

// The user turn a replayed conversation gets when it would otherwise END on the
// model's own turn. Wording mirrors the recovery agent's instruction.
export const RECOVERY_USER_TURN = 'Call the `done` tool now with your final answer.';

// A conversation handed back to a model must not end on an assistant turn.
// The done-only recovery replays the first run's trail, and when that run
// stopped with plain text instead of a tool call, the trail's last message is
// the model's own reply. Sending that is "assistant prefill", which current
// Claude generations refuse outright ("This model does not support assistant
// message prefill"), so the recovery threw and the segment was lost. Appending
// a user turn only in that case keeps strict role alternation (#555) intact:
// a conversation already ending on a user or tool message is returned as is.
export function endOnUserTurn<M extends { role?: string }>(messages: M[], text: string = RECOVERY_USER_TURN): M[] {
  const last = messages[messages.length - 1];
  if (last?.role !== 'assistant') return messages;
  return [...messages, { role: 'user', content: text } as unknown as M];
}

// Retry-After (seconds, or an HTTP-date) — RFC 9110 §10.2.3. Providers rate-
// limiting a 429 commonly tell the caller exactly how long to wait (OpenAI,
// Anthropic, Groq all send it); honouring it instead of a blind fixed delay
// (issue #738) means a same-leg retry actually lands after the window clears
// rather than guessing and burning the retry budget on another 429. Returns
// the RAW duration, uncapped — the caller compares it against
// MAX_RETRY_AFTER_MS and gives up on the leg (→ withFailover tries the backup)
// rather than clamping a per-day reset window down to something waitable.
// Unwraps AI_RetryError first: after the SDK's own retries the header lives on
// the wrapped APICallError, not the wrapper (PR #751 review). OpenAI also
// sends the ms-precision `retry-after-ms`; prefer it when present.
export function retryAfterMs(err: any): number | null {
  err = unwrapSdkError(err);
  const headers = err?.responseHeaders || err?.cause?.responseHeaders;
  if (!headers) return null;
  const rawMs = Number(headers['retry-after-ms']);
  if (Number.isFinite(rawMs) && rawMs > 0) return rawMs;
  const raw = headers['retry-after'];
  if (!raw) return null;
  const seconds = Number(raw);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return ms;
}

// The longest Retry-After worth sleeping on the SAME leg. Same-leg retry
// exists to smooth a blip, not to hold the DJ loop hostage for a provider's
// per-minute (or per-day) reset window — past this, the wait is the provider
// saying "come back much later", and the right move is to throw immediately so
// withFailover can try the configured backup leg NOW (issue #738). Kept well
// under the 45s default agent deadline (settings.llm.agentTimeoutMs) so an
// honoured wait can't blow the deadline: the backup should get the call while
// its budget is fresh, not after the primary slept through it (PR #751 review).
export const MAX_RETRY_AFTER_MS = 15_000;
