// Unit tests for the pure LLM helpers. Run: `npm run test:llm`.
// Side-effect-free, so a wiring slip (wrong provider path, a flipped thinking
// knob, a widened failover gate) fails an assert before it reaches a model.

import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { generateText, APICallError, ToolChoiceViolationError } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { stripThinking, truncationError, extractJson, leakedToolCallArgs, usageOf, perfOf, warningsOf, budgetMode, isGenerationControlError, isProviderRequestTimeout, isUnreachable, isTransient, isQuotaOrAuthError, isUpstreamOverloaded, isRateLimited, isModelUnavailable, isServerExhausted, isConnectionRefused, errReason, nearestId, isElevenLabsV3, isFishS21Model, cloudExpressionCueFamily, elevenLabsTtsModelIds, snapV3Stability, modelTolerant, schemaHint, clipText, soulBrief, SOUL_BRIEF_MAX, renderTerminalPrompt, messageText } from '../src/llm/internal/core/pure.js';
import { withDeadline, withTransientRetry } from '../src/llm/internal/core/retry.js';
import { retryAfterMs } from '../src/llm/internal/core/pure.js';
import { reasoningFor, needsToolCallObject, repeatPenaltyApplies, appliedNumCtx, appliedRepeatPenalty, isOllamaCloudLeg, declaresStableToolList, forcedToolChoice, nativeFirstStepToolChoice, thinkingMandatoryModel, discoveryStepsFor, gatedMaxStepsFor, runDiscoverySteps, DISCOVERY_STEPS_MIN, DISCOVERY_STEPS_MAX } from '../src/llm/internal/provider/capabilities.js';
import { agentPlan } from '../src/llm/internal/strategy/plan.js';
import { objectViaToolCall, emitInstructions, EMIT_ANSWER_INSTRUCTION } from '../src/llm/internal/strategy/object-via-tool.js';
import { NATIVE_JSON_INSTRUCTION } from '../src/llm/internal/strategy/object.js';
import { introBudgetPhrase, enforceIntroBudget } from '../src/llm/internal/prompts/intro-budget.js';
import { embeddingBaseUrl } from '../src/llm/internal/provider/embedding.js';
import { DEFAULT_LOCCA_EMBED_BASE_URL, openAICompatibleFetch } from '../src/llm/internal/provider/registry.js';
import { personaToneDirectives, validatePersonasStrict, clampTtsSpeed, TTS_SPEED_DEFAULT, clampMaxOutputTokens, resolveMaxOutputTokens, MAX_OUTPUT_TOKENS_MIN, MAX_OUTPUT_TOKENS_MAX, effectiveFrequency, SCRIPT_LENGTHS } from '../src/settings.js';
import { lengthMode, lengthPhrase } from '../src/llm/internal/prompts/system.js';
import { showMusicLean } from '../src/llm/internal/prompts/picker.js';
import { planSchema } from '../src/llm/internal/prompts/programme.js';
import { deliveryHint, modelForCloudRequest, resolveCloudModel, resolveCloudProvider, sharedCloudApiKeyForRequest, speedDirective } from '../src/llm/internal/speech/cloud-speech.js';

async function main() {
  console.log('isUnreachable vs isTransient (the failover gate):');
  await test('500 is transient but NOT unreachable', () => {
    assert.equal(isTransient({ statusCode: 500 }), true);
    assert.equal(isUnreachable({ statusCode: 500 }), false);
  });
  await test('bare 429 (no quota signature) is transient, NOT unreachable, NOT quota/auth', () => {
    assert.equal(isTransient({ statusCode: 429 }), true);
    assert.equal(isUnreachable({ statusCode: 429 }), false);
    assert.equal(isQuotaOrAuthError({ statusCode: 429 }), false);
  });
  await test('ECONNREFUSED is both transient and unreachable', () => {
    assert.equal(isTransient({ code: 'ECONNREFUSED' }), true);
    assert.equal(isUnreachable({ code: 'ECONNREFUSED' }), true);
  });
  await test('ENOTFOUND is unreachable (DNS down)', () => {
    assert.equal(isUnreachable({ code: 'ENOTFOUND' }), true);
  });
  await test('cause.code is unwrapped', () => {
    assert.equal(isUnreachable({ cause: { code: 'ECONNREFUSED' } }), true);
  });
  await test('AgentDeadlineError is NOT unreachable (model overthinking ≠ host down)', async () => {
    const e: any = new Error('x exceeded 1000ms deadline');
    e.name = 'AgentDeadlineError';
    assert.equal(isUnreachable(e), false);
    assert.equal(isTransient(e), false);
    // And the real withDeadline produces exactly that error.
    const thrown = await withDeadline(20, 'race', () => new Promise<never>(() => {})).catch((x) => x);
    assert.equal(thrown.name, 'AgentDeadlineError');
    assert.equal(isUnreachable(thrown), false);
  });

  await test('provider timeout and cancellation codes survive SDK wrappers before generic heuristics', () => {
    for (const code of ['PROVIDER_REQUEST_TIMEOUT', 'GENERATION_CANCELLED']) {
      const wrapped = { lastError: { code, name: 'AbortError', message: 'fetch failed 503' } };
      assert.equal(isGenerationControlError(wrapped), true);
      assert.equal(isProviderRequestTimeout(wrapped), code === 'PROVIDER_REQUEST_TIMEOUT');
      assert.equal(isTransient(wrapped), false);
      assert.equal(isUnreachable(wrapped), code === 'PROVIDER_REQUEST_TIMEOUT');
    }
  });
  await test('pre-aborted caller never invokes a retry attempt', async () => {
    const controller = new AbortController();
    const reason = new Error('caller budget');
    controller.abort(reason);
    let calls = 0;
    const thrown = await withTransientRetry('test', async () => { calls++; return 'ok'; }, controller.signal).catch((e) => e);
    assert.equal(thrown.code, 'GENERATION_CANCELLED');
    assert.equal(thrown.cause, reason);
    assert.equal(calls, 0);
  });

  console.log('isQuotaOrAuthError (quota/usage-limit/auth → fail over, not retry):');
  await test('Ollama Cloud weekly usage-limit 429 → quota/auth, NOT transient', () => {
    // The exact shape from issue #438: status 429 + a usage-limit message.
    const e: any = { statusCode: 429, message: 'you (acct) have reached your weekly usage limit, upgrade for higher limits: https://ollama.com/upgrade (ref: abc)' };
    assert.equal(isQuotaOrAuthError(e), true);
    assert.equal(isTransient(e), false);   // pulled OUT of same-leg retry
    assert.equal(isUnreachable(e), false);  // host is up, just refusing
  });
  await test('quota message with no status still classifies (AI SDK flattens status)', () => {
    const e: any = new Error('Insufficient quota — upgrade for higher limits');
    assert.equal(isQuotaOrAuthError(e), true);
    assert.equal(isTransient(e), false);
  });
  await test('401/403 are quota/auth (bad/missing API key never recovers on this leg)', () => {
    assert.equal(isQuotaOrAuthError({ statusCode: 401 }), true);
    assert.equal(isQuotaOrAuthError({ statusCode: 403 }), true);
    assert.equal(isQuotaOrAuthError({ message: 'Incorrect API key provided' }), true);
    assert.equal(isTransient({ statusCode: 401 }), false);
  });
  await test('cause.statusCode / cause.message are unwrapped', () => {
    assert.equal(isQuotaOrAuthError({ cause: { statusCode: 402 } }), true);
    assert.equal(isQuotaOrAuthError({ cause: { message: 'quota exceeded' } }), true);
  });
  await test('OpenRouter out-of-credit 402 classifies by message when status is flattened', () => {
    // Canonical 402 — caught by the existing insufficient-credit branch.
    assert.equal(isQuotaOrAuthError(Object.assign(new Error('Your account or API key has insufficient credits. Add more credits and retry the request.'), { cause: undefined })), true);
    // Per-request affordability 402 — no "insufficient"/"quota" token, so it used
    const afford: any = new Error('This request requires more credits, or fewer max_tokens. You requested up to 4096 tokens, but can only afford 118.');
    assert.equal(isQuotaOrAuthError(afford), true);
    assert.equal(isTransient(afford), false);    // fail over, not same-leg retry
    assert.equal(isUnreachable(afford), false);   // host answered — not a network outage
  });
  await test('plain 5xx / socket errors are NOT quota/auth (still same-leg retry)', () => {
    assert.equal(isQuotaOrAuthError({ statusCode: 503 }), false);
    assert.equal(isQuotaOrAuthError({ code: 'ECONNRESET' }), false);
  });

  await test('DJ Brain monthly token cap 429 → quota/auth, NOT transient', () => {
    const e: any = { statusCode: 429, message: 'Monthly token budget reached (783/500).' };
    assert.equal(isQuotaOrAuthError(e), true);
    assert.equal(isTransient(e), false);    // no same-leg retry
    assert.equal(isUnreachable(e), false);   // the brain answered
  });
  await test('the other three brain cap wordings classify too', () => {
    for (const msg of [
      'Monthly spoken-character budget reached (1,200,000/1,200,000).',
      'Overage runaway ceiling reached (40,000,000 tokens, 2x the plan budget).',
      'This key has no cloud-voice budget — the plan is LLM-only.',
    ]) {
      assert.equal(isQuotaOrAuthError({ statusCode: 429, message: msg }), true, msg);
      assert.equal(isTransient({ statusCode: 429, message: msg }), false, msg);
    }
  });
  await test('the machine-readable code wins when the message is reworded', () => {
    // Parsed body (SDK `data`) and raw JSON string (`responseBody`) both work,
    // so a future rewording cannot silently switch the retries back on.
    const parsed: any = { statusCode: 429, message: 'nothing quota-shaped here', data: { error: { code: 'monthly_cap' } } };
    assert.equal(isQuotaOrAuthError(parsed), true);
    assert.equal(isTransient(parsed), false);
    const raw: any = { statusCode: 429, message: 'nothing quota-shaped here', responseBody: '{"error":{"code":"monthly_cap"}}' };
    assert.equal(isQuotaOrAuthError(raw), true);
    const garbage: any = { statusCode: 429, message: 'slow down', responseBody: 'not json' };
    assert.equal(isQuotaOrAuthError(garbage), false);
  });
  await test('an ORDINARY rate-limit 429 stays transient — the whole point', () => {
    const plain: any = { statusCode: 429, message: 'Rate limit exceeded, please slow down' };
    assert.equal(isQuotaOrAuthError(plain), false);
    assert.equal(isTransient(plain), true);   // still worth a same-leg retry
    const bare: any = { statusCode: 429, message: 'Too Many Requests' };
    assert.equal(isQuotaOrAuthError(bare), false);
    assert.equal(isTransient(bare), true);
  });
  await test('the cap 429 survives the AI_RetryError wrapper (unwrapSdkError)', () => {
    const wrapped: any = { message: 'AI_RetryError', lastError: { statusCode: 429, message: 'Monthly token budget reached (783/500).' } };
    assert.equal(isQuotaOrAuthError(wrapped), true);
    assert.equal(isTransient(wrapped), false);
  });

  console.log('isUpstreamOverloaded (reachable gateway relays a saturated upstream → retry, then fail over):');
  await test('OpenRouter "Upstream error from <provider>: ResourceExhausted" → upstream-overload', () => {
    // The exact shape from issue #671: OpenRouter relaying a saturated Nvidia upstream.
    const e: any = { statusCode: 429, message: 'Upstream error from Nvidia: ResourceExhausted: Worker local total request limit reached (32/32)' };
    assert.equal(isUpstreamOverloaded(e), true);
    assert.equal(isTransient(e), true);          // stays transient — a brief blip clears on the chosen model
    assert.equal(isUnreachable(e), false);        // gateway answered, host is up
    assert.equal(isQuotaOrAuthError(e), false);   // not the user's quota — the upstream is saturated
  });
  await test('Anthropic 529 "Overloaded" → upstream-overload (529 is outside the transient status set)', () => {
    assert.equal(isUpstreamOverloaded({ statusCode: 529 }), true);
    assert.equal(isUpstreamOverloaded({ message: 'Overloaded' }), true);
  });
  await test('gRPC RESOURCE_EXHAUSTED / "no instances available" → upstream-overload', () => {
    assert.equal(isUpstreamOverloaded({ message: 'RESOURCE_EXHAUSTED: model is overloaded' }), true);
    assert.equal(isUpstreamOverloaded({ message: 'No instances available for this model' }), true);
  });
  await test('cause.message / cause.statusCode are unwrapped', () => {
    assert.equal(isUpstreamOverloaded({ cause: { message: 'Upstream error from Together: overloaded' } }), true);
    assert.equal(isUpstreamOverloaded({ cause: { statusCode: 529 } }), true);
  });
  await test('plain 503 / quota / socket errors are NOT upstream-overload (no false failover)', () => {
    assert.equal(isUpstreamOverloaded({ statusCode: 503 }), false);
    assert.equal(isUpstreamOverloaded({ statusCode: 429, message: 'rate limit exceeded, slow down' }), false);
    assert.equal(isUpstreamOverloaded({ code: 'ECONNRESET' }), false);
    assert.equal(isUpstreamOverloaded(null), false);
  });

  console.log('isRateLimited (rate-limit 429 → retry, then fail over to keep a free tier on air):');
  await test('a 429 with a plain "rate limit" message → rate-limited, stays transient, not quota/auth', () => {
    const e: any = { statusCode: 429, message: 'rate limit exceeded, slow down' };
    assert.equal(isRateLimited(e), true);
    assert.equal(isTransient(e), true);
    assert.equal(isQuotaOrAuthError(e), false);
    assert.equal(isUnreachable(e), false);
  });
  await test('real provider shapes: OpenAI RPM / Gemini per-day / Groq TPM messages classify', () => {
    assert.equal(isRateLimited({ statusCode: 429, message: 'Rate limit reached for gpt-4o in organization org-x on requests per min (RPM): Limit 3, Used 3' }), true);
    assert.equal(isRateLimited({ statusCode: 429, message: 'Resource has been exhausted (e.g. check quota): too many requests per day' }), true);
    assert.equal(isRateLimited({ statusCode: 429, message: 'Rate limit exceeded for requests per minute' }), true);
  });
  await test('a bare 429 with a Retry-After header but no wording → rate-limited', () => {
    assert.equal(isRateLimited({ statusCode: 429, responseHeaders: { 'retry-after': '20' } }), true);
    assert.equal(isRateLimited({ statusCode: 429, responseHeaders: { 'retry-after-ms': '500' } }), true);
  });

  console.log('isServerExhausted (a 5xx that survived same-leg retries → fail over, no wording needed):');
  await test('a bare 500 with no wording classifies by status alone (the locca model-off case)', () => {
    const e: any = { statusCode: 500, message: 'Internal Server Error' };
    assert.equal(isServerExhausted(e), true);
    assert.equal(isUnreachable(e), false);        // the host answered — not a network outage
    assert.equal(isModelUnavailable(e), false);   // no wording to match — which is why this exists
    assert.equal(isQuotaOrAuthError(e), false);
    assert.equal(isTransient(e), true);           // still retried on the same leg first
  });
  await test('the exhausted statuses are exactly the 5xx subset that same-leg retry burns', () => {
    for (const status of [500, 502, 503, 504]) assert.equal(isServerExhausted({ statusCode: status }), true);
    for (const status of [408, 425, 429, 501, 529]) assert.equal(isServerExhausted({ statusCode: status }), false);
  });
  await test('a wording-only 5xx in the message classifies when the SDK flattened the status', () => {
    assert.equal(isServerExhausted({ message: 'HTTP 503: Service Unavailable' }), true);
    assert.equal(isServerExhausted({ message: 'request failed with 502' }), true);
    // …but a 4xx mention or a number inside prose does not.
    assert.equal(isServerExhausted({ message: 'HTTP 429: too many requests' }), false);
    assert.equal(isServerExhausted({ message: 'processed 5001 tokens in 5 seconds' }), false);
  });
  await test('a status code is the whole answer: a 4xx that mentions 500 is a bad request, not an exhausted server', () => {
    assert.equal(isServerExhausted({ statusCode: 400, message: 'max_tokens must be at most 500' }), false);
    assert.equal(isServerExhausted({ statusCode: 422, message: 'upstream said 503' }), false);
    assert.equal(isServerExhausted({ cause: { statusCode: 404 }, message: 'route /v1/502 not found' }), false);
  });
  await test('cause.statusCode is unwrapped and SDK retry wrappers survive', () => {
    assert.equal(isServerExhausted({ cause: { statusCode: 502 } }), true);
    const inner = { statusCode: 500, message: 'Internal Server Error' };
    for (const wrapped of [{ lastError: inner }, { errors: [inner] }]) {
      assert.equal(isServerExhausted(wrapped), true);
    }
  });
  await test('generation control errors and local parse failures never exhaust', () => {
    const deadline: any = new Error('pick exceeded 45000ms deadline');
    deadline.name = 'AgentDeadlineError';
    assert.equal(isServerExhausted(deadline), false);
    // A model reply that happens to contain "500" is quoted in a SyntaxError's
    // message — providerMessage blanks it, so neither status nor wording matches.
    const parse: any = new SyntaxError('Unexpected token \'I\', "Internal Server Error (500)" is not valid JSON');
    assert.equal(isServerExhausted(parse), false);
  });

  console.log('isConnectionRefused (a refused/unresolvable host → skip same-leg retries):');
  await test('ECONNREFUSED and ENOTFOUND classify by code, cause, or message', () => {
    assert.equal(isConnectionRefused({ code: 'ECONNREFUSED' }), true);
    assert.equal(isConnectionRefused({ code: 'ENOTFOUND' }), true);
    assert.equal(isConnectionRefused({ cause: { code: 'ECONNREFUSED' } }), true);
    assert.equal(isConnectionRefused(new Error('connect ECONNREFUSED 127.0.0.1:11434') as any), true);
    assert.equal(isConnectionRefused({ lastError: { code: 'ENOTFOUND' } }), true);
  });
  await test('temporary failures stay retryable (EAI_AGAIN can clear in a second)', () => {
    assert.equal(isConnectionRefused({ code: 'EAI_AGAIN' }), false);
    assert.equal(isConnectionRefused({ code: 'ETIMEDOUT' }), false);
    assert.equal(isConnectionRefused({ code: 'ECONNRESET' }), false);
  });
  await test('a connect timeout counts as a refusal (each retry re-pays undici\'s 10 s)', () => {
    assert.equal(isConnectionRefused({ code: 'UND_ERR_CONNECT_TIMEOUT' }), true);
    assert.equal(isConnectionRefused({ message: 'fetch failed', cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }), true);
    assert.equal(isConnectionRefused(new Error('Cannot connect to API: Connect Timeout Error (attempted address: api.example.com:443, timeout: 10000ms)') as any), true);
    assert.equal(isConnectionRefused({ lastError: { code: 'UND_ERR_CONNECT_TIMEOUT' } }), true);
  });
  await test('a refused host is still transient+unreachable for the failover gate', () => {
    const e: any = { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:11434' };
    assert.equal(isTransient(e), true);
    assert.equal(isUnreachable(e), true);
  });

  console.log('isModelUnavailable (model gone for good → fail over, never retry):');
  await test('permanent model 503s propagate once, including SDK wrappers', async () => {
    const permanent = { statusCode: 503, data: { error: { code: 'model_terminated' } }, message: 'model qwen3.5 has been retired' };
    for (const error of [permanent, { lastError: permanent }, { errors: [{ statusCode: 503 }, permanent] }]) {
      let calls = 0;
      const thrown = await withTransientRetry('retired-model-test', async () => { calls++; throw error; }).catch((err) => err);
      assert.equal(thrown, error);
      assert.equal(calls, 1, 'a retired model must not spend controller retries');
      assert.equal(isTransient(error), false);
    }
    assert.equal(isTransient({ ...permanent, message: '503 overloaded, retry later', code: 'ECONNRESET', name: 'TimeoutError' }), false);
  });
  await test('a hosted model retired mid-flight classifies, and only as this', () => {
    // Verbatim shape seen from Ollama Cloud on 2026-09-25, which silenced every
    // generation for hours while a correctly configured fallback leg sat idle.
    const e: any = { message: 'qwen3.5:397b was retired at 2026-09-25 00:00:00 -0700 PDT (ref: 60fa9ec9)' };
    assert.equal(isModelUnavailable(e), true);
    assert.equal(isUnreachable(e), false);
    assert.equal(isQuotaOrAuthError(e), false);
    assert.equal(isRateLimited(e), false);
    assert.equal(isTransient(e), false);
  });
  await test('provider wordings: not found / does not exist / no longer available / unknown model', () => {
    assert.equal(isModelUnavailable({ message: "model 'llama3.1:8b' not found, try pulling it first" }), true);
    assert.equal(isModelUnavailable({ message: 'The model `gpt-4-vision-preview` does not exist or you do not have access to it.' }), true);
    assert.equal(isModelUnavailable({ message: 'model claude-2 is no longer available' }), true);
    assert.equal(isModelUnavailable({ message: 'unknown model: mistral-tiny' }), true);
    assert.equal(isModelUnavailable({ message: 'this model has been deprecated' }), true);
  });
  // The APICallError @ai-sdk/google builds: Google's message, the raw body, and
  // the parsed body whose `error.code` is the numeric HTTP status.
  const geminiError = (message: string, code = 404, status = 'NOT_FOUND') => {
    const body = { error: { code, message, status } };
    return { statusCode: code, message, responseBody: JSON.stringify(body), data: body, isRetryable: false };
  };
  await test('Gemini names the model as a resource: "models/<id> is not found" (#2101)', () => {
    for (const message of [
      'models/gemini-test-bad is not found for API version v1beta, or is not supported for generateContent.',
      'models/gemini-test-bad is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.',
      // An id that exists but cannot generate (an embedding model) gets the same sentence.
      'models/text-embedding-004 is not found for API version v1beta, or is not supported for streamGenerateContent.',
    ]) {
      const e = geminiError(message);
      for (const error of [e, { lastError: e }, { cause: { message } }]) {
        assert.equal(isModelUnavailable(error), true, message);
        assert.equal(isTransient(error), false, message);
      }
      assert.equal(isUnreachable(e), false);
      assert.equal(isQuotaOrAuthError(e), false);
    }
    // The resource form takes the branch's other verdicts, and the spaced form "is not found".
    assert.equal(isModelUnavailable({ message: 'models/gemini-1.5-pro has been deprecated' }), true);
    assert.equal(isModelUnavailable({ message: 'model gpt-x is not found' }), true);
  });
  await test('a Gemini NOT_FOUND or a 400 naming models/<id> without a gone verdict does NOT classify', () => {
    for (const message of [
      // Google's generic NOT_FOUND: the bare 404 by another name.
      'Requested entity was not found.',
      'cachedContents/abc123 is not found', 'File files/abc123 is not found',
      'the models/ directory is not found',
      'model gemini-2.5-flash: cached content cachedContents/abc is not found',
    ]) assert.equal(isModelUnavailable(geminiError(message)), false, message);
    // Gemma on the Gemini API: a feature this call asked for, not a missing model.
    for (const message of [
      'Developer instruction is not enabled for models/gemma-3-27b-it',
      'Function calling is not enabled for models/gemma-3-27b-it',
      'JSON mode is not enabled for models/gemma-3-27b-it',
    ]) assert.equal(isModelUnavailable(geminiError(message, 400, 'INVALID_ARGUMENT')), false, message);
  });
  await test('retirement/removal wording requires model context, not another missing resource', () => {
    for (const message of [
      'The requested API endpoint has been removed',
      'The file has been removed', 'This resource is retired',
      'The service was retired at 2026-09-25 00:00:00',
      'model qwen3.5 is temporarily unavailable',
      'model qwen3.5 is unavailable due to overload',
      'model qwen3.5 is not available right now',
      'model request failed: endpoint has been removed',
      '503 Service Unavailable', 'schema validation failed',
    ]) assert.equal(isModelUnavailable({ message }), false, message);
    for (const message of [
      'model qwen3.5 has been retired', 'model llama3.1:8b has been removed',
      'The model `claude-2` is retired', 'this model has been decommissioned',
      'no such model: missing', 'unsupported model: missing',
    ]) assert.equal(isModelUnavailable({ message }), true, message);
  });
  await test('the machine-readable code wins over wording', () => {
    assert.equal(isModelUnavailable({ data: { error: { code: 'model_not_found' } }, message: 'Not Found' }), true);
    assert.equal(isModelUnavailable({ responseBody: '{"error":{"code":"model_not_available"}}', message: '' }), true);
  });
  await test('supported codes classify in parsed/raw/direct forms and SDK wrappers', () => {
    for (const code of ['model_not_found', 'model_not_available', 'model_terminated']) {
      for (const body of [
        { data: { error: { code } } },
        { responseBody: JSON.stringify({ error: { code } }) },
        { code },
      ]) {
        const inner = { ...body, statusCode: 503, message: 'provider error' };
        for (const error of [inner, { lastError: inner }, { errors: [{}, inner] }]) {
          assert.equal(isModelUnavailable(error), true, code);
          assert.equal(isTransient(error), false, code);
        }
      }
    }
    assert.equal(isModelUnavailable({ cause: { message: 'model llama3.1:8b has been removed' } }), true);
    for (const error of [
      {}, { responseBody: 'not json' }, { responseBody: 'null' },
      { data: { error: { code: 404 } } }, { code: 'not_found' },
      { data: { error: { code: 'service_unavailable' } } },
    ]) assert.equal(isModelUnavailable(error), false);
  });
  await test('the gate stays narrow: neighbouring failures must NOT classify', () => {
    // A bare 404 identifies neither a missing model nor an unreachable host.
    assert.equal(isModelUnavailable({ statusCode: 404, message: 'Not Found' }), false);
    assert.equal(isUnreachable({ statusCode: 404, message: 'Not Found' }), false);
    assert.equal(isModelUnavailable({ statusCode: 429, message: 'rate limit exceeded, slow down' }), false);
    assert.equal(isModelUnavailable({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:11434' }), false);
    assert.equal(isModelUnavailable({ statusCode: 401, message: 'invalid api key' }), false);
    assert.equal(isModelUnavailable({ message: 'the model retired the previous track from rotation' }), false);
    assert.equal(isModelUnavailable(null), false);
    assert.equal(isModelUnavailable(undefined), false);
  });
  await test('a bare 429 with NO wording and NO header (self-hosted concurrency spike) does NOT fail over', () => {
    // llama.cpp/vLLM/LiteLLM answering 429 on a momentary slot conflict stays a
    // same-leg transient retry, never a silent switch to a paid cloud fallback.
    assert.equal(isRateLimited({ statusCode: 429 }), false);
    assert.equal(isTransient({ statusCode: 429 }), true);
  });
  await test('an AI_RetryError wrapper (SDK maxRetries spent) is unwrapped to the real 429', () => {
    // What djText/djObject/djAgent receive: the SDK retried internally, then threw
    // a wrapper with no statusCode of its own; the real error is in errors[]/lastError.
    const inner: any = { statusCode: 429, message: 'Rate limit reached for gpt-4o', responseHeaders: { 'retry-after': '20' } };
    const wrapper: any = new Error('Failed after 3 attempts. Last error: Rate limit reached for gpt-4o');
    wrapper.reason = 'maxRetriesExceeded';
    wrapper.errors = [inner, inner];
    wrapper.lastError = inner;
    assert.equal(isRateLimited(wrapper), true);
    assert.equal(isTransient(wrapper), true);
    assert.equal(isQuotaOrAuthError(wrapper), false);
  });
  await test('a wrapped quota/auth error still classifies as quota/auth through the wrapper', () => {
    const inner: any = { statusCode: 429, message: 'you have reached your weekly usage limit' };
    const wrapper: any = new Error('Failed after 3 attempts. Last error: weekly usage limit');
    wrapper.errors = [inner];
    wrapper.lastError = inner;
    assert.equal(isQuotaOrAuthError(wrapper), true);
    assert.equal(isTransient(wrapper), false);
  });
  await test('cause.statusCode is unwrapped', () => {
    assert.equal(isRateLimited({ cause: { statusCode: 429, message: 'too many requests' } }), true);
  });
  await test('non-429 errors are NOT rate-limited', () => {
    assert.equal(isRateLimited({ statusCode: 503 }), false);
    assert.equal(isRateLimited({ code: 'ECONNRESET' }), false);
    assert.equal(isRateLimited(null), false);
  });

  console.log('retryAfterMs (Retry-After header sets the same-leg retry delay; raw, uncapped):');
  await test('a numeric Retry-After (seconds) converts to ms', () => {
    assert.equal(retryAfterMs({ responseHeaders: { 'retry-after': '1' } }), 1000);
    assert.equal(retryAfterMs({ responseHeaders: { 'retry-after': '5' } }), 5000);
  });
  await test('returns the RAW duration uncapped — the caller decides to wait or fail over', () => {
    assert.equal(retryAfterMs({ responseHeaders: { 'retry-after': '3600' } }), 3_600_000);
  });
  await test('OpenAI retry-after-ms takes precedence over retry-after', () => {
    assert.equal(retryAfterMs({ responseHeaders: { 'retry-after-ms': '250', 'retry-after': '2' } }), 250);
  });
  await test('an AI_RetryError wrapper is unwrapped to reach the header', () => {
    const inner: any = { statusCode: 429, responseHeaders: { 'retry-after': '20' } };
    const wrapper: any = new Error('Failed after 3 attempts');
    wrapper.errors = [inner];
    wrapper.lastError = inner;
    assert.equal(retryAfterMs(wrapper), 20_000);
  });
  await test('cause.responseHeaders is unwrapped', () => {
    assert.equal(retryAfterMs({ cause: { responseHeaders: { 'retry-after': '2' } } }), 2000);
  });
  await test('missing header, zero, or garbage value → null (falls back to the default delay)', () => {
    assert.equal(retryAfterMs({}), null);
    assert.equal(retryAfterMs({ responseHeaders: {} }), null);
    assert.equal(retryAfterMs({ responseHeaders: { 'retry-after': '0' } }), null);
    assert.equal(retryAfterMs({ responseHeaders: { 'retry-after': 'not-a-date' } }), null);
    assert.equal(retryAfterMs(null), null);
  });

  console.log('withTransientRetry (waits out a short Retry-After; gives up the leg on a long one):');
  await test('a 429 with Retry-After: 1 waits ~1000ms instead of the default 500ms', async () => {
    let calls = 0;
    const started = Date.now();
    await withTransientRetry('test', async () => {
      calls++;
      if (calls === 1) {
        const err: any = new Error('rate limit exceeded, slow down');
        err.statusCode = 429;
        err.responseHeaders = { 'retry-after': '1' };
        throw err;
      }
      return 'ok';
    });
    const elapsed = Date.now() - started;
    assert.equal(calls, 2);
    assert.ok(elapsed >= 950, `expected a ~1000ms wait, got ${elapsed}ms`);
  });
  await test('a Retry-After beyond the same-leg budget throws IMMEDIATELY (→ withFailover tries the backup)', async () => {
    let calls = 0;
    const started = Date.now();
    const err: any = new Error('rate limit exceeded');
    err.statusCode = 429;
    err.responseHeaders = { 'retry-after': '3600' };
    const thrown = await withTransientRetry('test', async () => { calls++; throw err; }).catch((x) => x);
    const elapsed = Date.now() - started;
    assert.equal(thrown, err);
    assert.equal(calls, 1);                        // no second same-leg attempt
    assert.ok(elapsed < 500, `expected an immediate throw, got ${elapsed}ms`);
  });
  await test('an aborted signal stops the backoff sleep and further attempts', async () => {
    let calls = 0;
    const controller = new AbortController();
    const started = Date.now();
    const err: any = new Error('service unavailable');
    err.statusCode = 503;
    const run = withTransientRetry('test', async () => { calls++; throw err; }, controller.signal).catch((x) => x);
    setTimeout(() => controller.abort(), 50);       // fire mid-backoff (first delay is ~500ms)
    const thrown = await run;
    const elapsed = Date.now() - started;
    assert.equal(thrown.code, 'GENERATION_CANCELLED');
    assert.equal(thrown.cause, controller.signal.reason);
    assert.equal(isTransient(thrown), false);
    assert.equal(isUnreachable(thrown), false);
    assert.equal(calls, 1);
    assert.ok(elapsed < 400, `expected the abort to cut the ~500ms sleep short, got ${elapsed}ms`);
  });
  await test('no Retry-After header falls back to the default jittered delay', async () => {
    let calls = 0;
    await withTransientRetry('test', async () => {
      calls++;
      if (calls === 1) {
        const err: any = new Error('service unavailable');
        err.statusCode = 503;
        throw err;
      }
      return 'ok';
    });
    assert.equal(calls, 2);
  });

  // A real generateText call retries internally and throws AI_RetryError, a
  // wrapper with no status of its own — the classifiers must see through it.
  console.log('real AI SDK shapes (generateText throws AI_RetryError wrapping APICallError):');
  await test('a real 429 APICallError from generateText classifies through the RetryError wrapper', async () => {
    const rateLimit429 = new APICallError({
      message: 'Rate limit reached for gpt-4o on requests per min (RPM): Limit 3, Used 3',
      url: 'https://api.openai.com/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 429,
      // retry-after: 0 keeps the SDK's own honoured waits at 0ms so the test is fast.
      responseHeaders: { 'retry-after': '0' },
    });
    const model = new MockLanguageModelV3({
      doGenerate: () => { throw rateLimit429; },
    });
    const thrown: any = await generateText({ model, prompt: 'hi' }).catch((x) => x);
    assert.equal(thrown?.name, 'AI_RetryError');            // proves the wrapper shape
    assert.equal(thrown?.statusCode, undefined);            // …with no status of its own
    assert.equal(isRateLimited(thrown), true);              // unwrap finds the real 429
    assert.equal(isTransient(thrown), true);
    assert.equal(isQuotaOrAuthError(thrown), false);
    assert.equal(isUnreachable(thrown), false);
    assert.equal(retryAfterMs(thrown), null);               // '0' → no forced wait, default delay
  });
  await test('a real quota 429 through the wrapper still routes to quota/auth (issue #438 preserved)', async () => {
    const quota429 = new APICallError({
      message: 'you have reached your weekly usage limit, upgrade for higher limits',
      url: 'https://ollama.com/api/chat',
      requestBodyValues: {},
      statusCode: 429,
      responseHeaders: { 'retry-after': '0' },
    });
    const model = new MockLanguageModelV3({ doGenerate: () => { throw quota429; } });
    const thrown: any = await generateText({ model, prompt: 'hi' }).catch((x) => x);
    assert.equal(thrown?.name, 'AI_RetryError');
    assert.equal(isQuotaOrAuthError(thrown), true);
    assert.equal(isTransient(thrown), false);
  });

  console.log('errReason (log-friendly cause; digs the errno out of err.cause):');
  await test('undici "fetch failed" surfaces the errno from err.cause.code, not "unknown"', () => {
    // No HTTP status: the real reason (ECONNRESET/ENOTFOUND/ETIMEDOUT) is on the cause.
    const e: any = new TypeError('fetch failed');
    e.cause = { code: 'ECONNRESET' };
    assert.equal(errReason(e), 'fetch failed (ECONNRESET)');
    const dns: any = new TypeError('fetch failed');
    dns.cause = { code: 'ENOTFOUND' };
    assert.equal(errReason(dns), 'fetch failed (ENOTFOUND)');
  });
  await test('prefers a status when there is no errno, and never double-prints', () => {
    assert.equal(errReason({ statusCode: 503 }), '503');
    assert.equal(errReason({ message: '503 Service Unavailable', statusCode: 503 }), '503 Service Unavailable');
    assert.equal(errReason(Object.assign(new Error('Insufficient credits. Add more credits and retry.'), { cause: undefined })), 'Insufficient credits. Add more credits and retry.');
    assert.equal(errReason(null), 'unknown');
  });

  // reasoningFor emits the AI SDK top-level `reasoning` level; the provider maps
  // it to its native knob. undefined = param omitted (provider/model default).
  console.log('reasoningFor(cfg, {forceNoThink}):');
  await test('ollama: none when reasoning off, undefined when on — NEVER a level string (boolean-think models 400)', () => {
    assert.equal(reasoningFor({ provider: 'ollama', model: 'qwen3', reasoning: false }), 'none');
    assert.equal(reasoningFor({ provider: 'ollama', model: 'qwen3', reasoning: true }), undefined);
    // Ollama permits forced tools while thinking — forceNoThink leaves it unchanged.
    assert.equal(reasoningFor({ provider: 'ollama', model: 'qwen3', reasoning: true }, { forceNoThink: true }), undefined);
  });
  await test('deepseek: reasoning:false (or forceNoThink) DISABLES thinking; on → default (hybrids already think)', () => {
    assert.equal(reasoningFor({ provider: 'deepseek', model: 'deepseek-v4-flash', reasoning: false }), 'none');
    assert.equal(reasoningFor({ provider: 'deepseek', model: 'deepseek-v4-flash', reasoning: true }), undefined);
    assert.equal(reasoningFor({ provider: 'deepseek', model: 'deepseek-v4-flash', reasoning: true }, { forceNoThink: true }), 'none');
  });
  await test('anthropic: medium only when reasoning on AND not forced-tool; none otherwise', () => {
    assert.equal(reasoningFor({ provider: 'anthropic', model: 'claude-haiku-4.5', reasoning: true }), 'medium');
    assert.equal(reasoningFor({ provider: 'anthropic', model: 'claude-haiku-4.5', reasoning: true }, { forceNoThink: true }), 'none');
    assert.equal(reasoningFor({ provider: 'anthropic', model: 'claude-haiku-4.5', reasoning: false }), 'none');
  });
  await test('anthropic: thinking-mandatory generations never get none (it 400s) — minimal floor, medium when on', () => {
    for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-1', 'claude-fable-5', 'claude-mythos-5-1']) {
      assert.equal(reasoningFor({ provider: 'anthropic', model, reasoning: false }), 'minimal', model);
      // forced-tool legs too: these models are never forced (forcedToolChoice), so thinking may stay on.
      assert.equal(reasoningFor({ provider: 'anthropic', model, reasoning: false }, { forceNoThink: true }), 'minimal', model);
      assert.equal(reasoningFor({ provider: 'anthropic', model, reasoning: true }, { forceNoThink: true }), 'medium', model);
    }
    // Earlier generations that still accept thinking:disabled keep the old mapping.
    assert.equal(reasoningFor({ provider: 'anthropic', model: 'claude-sonnet-5', reasoning: false }), 'none');
    assert.equal(reasoningFor({ provider: 'anthropic', model: 'claude-opus-5', reasoning: false }), 'none');
  });
  await test('google: none when reasoning off (provider maps it per family), default when on', () => {
    assert.equal(reasoningFor({ provider: 'google', model: 'gemini-3.5-flash', reasoning: false }), 'none');
    assert.equal(reasoningFor({ provider: 'google', model: 'gemini-2.5-flash', reasoning: false }), 'none');
    assert.equal(reasoningFor({ provider: 'google', model: 'gemini-3.5-flash', reasoning: true }), undefined);
  });
  await test('google: Gemma has no thinking mode — omit the param (upstream would 400 on thinkingBudget:0, issue #1044)', () => {
    // @ai-sdk/google routes any non-gemini-3 id through the gemini-2.5 path, so
    // 'none' becomes thinkingBudget:0 — which Gemma rejects. Must stay undefined.
    assert.equal(reasoningFor({ provider: 'google', model: 'gemma-4-31b-it', reasoning: false }), undefined);
    assert.equal(reasoningFor({ provider: 'google', model: 'gemma-4-31b-it', reasoning: true }), undefined);
    assert.equal(reasoningFor({ provider: 'google', model: 'gemma-2-27b-it', reasoning: false }), undefined);
  });
  await test('openai: effort level only on o-series/gpt-5 (sent verbatim as reasoning_effort — gpt-4-class 400s on it)', () => {
    assert.equal(reasoningFor({ provider: 'openai', model: 'o3', reasoning: false }), 'minimal');
    assert.equal(reasoningFor({ provider: 'openai', model: 'o3', reasoning: true }), 'medium');
    assert.equal(reasoningFor({ provider: 'openai', model: 'gpt-5-mini', reasoning: false }), 'minimal');
    assert.equal(reasoningFor({ provider: 'openai', model: 'gpt-5-mini', reasoning: true }), 'medium');
    assert.equal(reasoningFor({ provider: 'openai', model: 'gpt-4.1-mini', reasoning: false }), undefined);
  });
  await test('openai: dotted GPT-5 generations use none when reasoning is off', () => {
    for (const model of ['gpt-5.1', 'gpt-5.2', 'gpt-5.4-mini', 'gpt-5.6-luna']) {
      assert.equal(reasoningFor({ provider: 'openai', model, reasoning: false }), 'none');
    }
    assert.equal(reasoningFor({ provider: 'openai', model: 'gpt-5.6-luna', reasoning: true }), 'medium');
  });
  await test('requesty: none when suppressing, never minimal, which its router refuses for every id', () => {
    for (const model of ['openai/gpt-4o-mini', 'anthropic/claude-haiku-5-5', 'google/gemini-2.5-flash']) {
      assert.equal(reasoningFor({ provider: 'requesty', model, reasoning: true }), undefined);
      assert.equal(reasoningFor({ provider: 'requesty', model, reasoning: false }), 'none');
      assert.equal(reasoningFor({ provider: 'requesty', model, reasoning: true }, { forceNoThink: true }), 'none');
    }
  });
  await test('gateway: none forwarded to the downstream vendor when suppressing (replaces the dual-block hack)', () => {
    assert.equal(reasoningFor({ provider: 'gateway', model: 'anthropic/claude-haiku-4.5', reasoning: true }), undefined);
    assert.equal(reasoningFor({ provider: 'gateway', model: 'anthropic/claude-haiku-4.5', reasoning: false }), 'none');
    assert.equal(reasoningFor({ provider: 'gateway', model: 'deepseek/deepseek-v4', reasoning: true }, { forceNoThink: true }), 'none');
  });
  await test('gateway: a thinking-mandatory Claude downstream gets minimal, never none', () => {
    assert.equal(reasoningFor({ provider: 'gateway', model: 'anthropic/claude-sonnet-5.5', reasoning: false }), 'minimal');
    assert.equal(reasoningFor({ provider: 'gateway', model: 'anthropic/claude-opus-5.5', reasoning: true }, { forceNoThink: true }), 'minimal');
    assert.equal(reasoningFor({ provider: 'gateway', model: 'anthropic/claude-opus-5.5', reasoning: true }), undefined);
  });
  await test('gateway: Gemma downstream (google/gemma-*) omits the param — no thinkingConfig to a non-thinking model (issue #1044)', () => {
    assert.equal(reasoningFor({ provider: 'gateway', model: 'google/gemma-4-31b-it', reasoning: false }), undefined);
    assert.equal(reasoningFor({ provider: 'gateway', model: 'google/gemma-4-31b-it', reasoning: true }, { forceNoThink: true }), undefined);
    // Non-Gemma google downstreams still get suppressed as before.
    assert.equal(reasoningFor({ provider: 'gateway', model: 'google/gemini-2.5-flash', reasoning: false }), 'none');
  });
  await test('openrouter: always undefined — reasoning is fixed at model construction (extraBody in the registry)', () => {
    assert.equal(reasoningFor({ provider: 'openrouter', model: 'xiaomi/mimo-v2.5', reasoning: false }), undefined);
    assert.equal(reasoningFor({ provider: 'openrouter', model: 'xiaomi/mimo-v2.5', reasoning: true }, { forceNoThink: true }), undefined);
  });
  await test('openai-compatible + locca: always undefined — thinking rides the body injection, not the param', () => {
    assert.equal(reasoningFor({ provider: 'openai-compatible', model: 'qwen3', reasoning: false }), undefined);
    assert.equal(reasoningFor({ provider: 'locca', model: 'qwen3', reasoning: false }), undefined);
    assert.equal(reasoningFor({ provider: 'locca', model: 'qwen3', reasoning: true }), undefined);
  });
  await test('capability flags: tool-object covers ollama + locca + openai-compatible; per-call repeat-penalty reaches no one', () => {
    assert.equal(needsToolCallObject({ provider: 'ollama' }), true);
    assert.equal(needsToolCallObject({ provider: 'openai' }), false);
    // locca + openai-compatible serve local GGUF models that don't explore under
    // native Output.object (explored=false on gemma-4-12b / qwen3.5-9b) — same as ollama.
    assert.equal(needsToolCallObject({ provider: 'locca' }), true);
    assert.equal(needsToolCallObject({ provider: 'openai-compatible' }), true);
    // ai-sdk-ollama v4 dropped the per-call providerOptions.ollama channel, so the
    // sampling record must not claim repeat_penalty applied.
    assert.equal(repeatPenaltyApplies({ provider: 'ollama' }), false);
    assert.equal(repeatPenaltyApplies({ provider: 'deepseek' }), false);
    assert.equal(repeatPenaltyApplies({ provider: 'locca' }), false);
    assert.equal(appliedNumCtx({ provider: 'ollama', model: 'qwen3', numCtx: 8192 }), 8192);
    assert.equal(appliedNumCtx({ provider: 'openai', model: 'gpt-4.1-mini', numCtx: 8192 }), null);
    assert.equal(appliedNumCtx({ provider: 'locca', model: 'qwen3', numCtx: 8192 }), null);
  });
  await test('one Ollama cloud test for num_ctx and the stable tool list (#2513)', () => {
    const cases: Array<[string, string, boolean, string]> = [
      ['glm-4.6:cloud', '', true, ':cloud tag'],
      ['gpt-oss:120b-cloud', '', true, '-cloud tag'],
      ['GPT-OSS:120B-CLOUD', '', true, 'any case'],
      ['gpt-oss:120b', 'https://ollama.com', true, 'ollama.com as the server'],
      ['gpt-oss:120b', 'https://api.ollama.com/', true, 'an ollama.com subdomain'],
      ['qwen3:8b', 'http://ollama:11434', false, 'a local model'],
      ['qwen3:8b', '', false, 'a blank server is the env default, read as local'],
      ['cloudy-model:7b', 'not a url', false, 'cloud not at the end, and an unparseable server'],
      ['qwen3:8b', 'https://ollama.com.example.net', false, 'a host that only starts with ollama.com'],
    ];
    for (const [model, ollamaUrl, cloud, why] of cases) {
      assert.equal(isOllamaCloudLeg(model, ollamaUrl), cloud, why);
      const leg = { provider: 'ollama', model, ollamaUrl, numCtx: 8192 };
      // The two readers agree: a cloud leg gets no num_ctx and keeps the pinned gate.
      assert.equal(appliedNumCtx(leg), cloud ? null : 8192, `num_ctx: ${why}`);
      assert.equal(declaresStableToolList(leg), !cloud, `stable tool list: ${why}`);
    }
  });
  await test('appliedRepeatPenalty: body-injection providers only, and only when > 1.0', () => {
    // openai-compatible + locca inject via the request body (the openai
    // provider can't carry repeat_penalty in providerOptions).
    assert.equal(appliedRepeatPenalty({ provider: 'openai-compatible', repeatPenalty: 1.15 }), 1.15);
    assert.equal(appliedRepeatPenalty({ provider: 'locca', repeatPenalty: 1.25 }), 1.25);
    // 1.0 (or below) is a no-op — never injected.
    assert.equal(appliedRepeatPenalty({ provider: 'openai-compatible', repeatPenalty: 1.0 }), null);
    // Ollama has no per-call channel at all on ai-sdk-ollama v4 — never
    // recorded as applied.
    assert.equal(appliedRepeatPenalty({ provider: 'ollama', repeatPenalty: 1.2 }), null);
    // Cloud providers never inject.
    assert.equal(appliedRepeatPenalty({ provider: 'openai', repeatPenalty: 1.2 }), null);
    // Missing / junk value → null, no throw.
    assert.equal(appliedRepeatPenalty({ provider: 'openai-compatible' }), null);
  });

  console.log('openAICompatibleFetch (body no-think injection for self-hosted llama.cpp/locca):');
  await test('reasoning ON + forceNoThink OFF: thinking left ON (free-text DJ path keeps reasoning)', async () => {
    let sent: any = null;
    const impl = openAICompatibleFetch({ provider: 'locca', reasoning: true }, async (_u: any, init: any) => { sent = JSON.parse(init.body); return {} as any; }, false);
    await impl('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'm', messages: [] }) });
    assert.equal(sent.chat_template_kwargs?.enable_thinking, undefined);
    assert.equal(sent.reasoning_format, undefined);
    assert.equal(sent.reasoning, undefined);
  });
  await test('reasoning ON + forceNoThink ON: thinking SUPPRESSED (the picker legs — issue: schema-fail-on-picks)', async () => {
    let sent: any = null;
    const impl = openAICompatibleFetch({ provider: 'locca', reasoning: true }, async (_u: any, init: any) => { sent = JSON.parse(init.body); return {} as any; }, true);
    await impl('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'm', messages: [] }) });
    assert.equal(sent.chat_template_kwargs.enable_thinking, false);
    assert.equal(sent.reasoning_format, 'deepseek');
    assert.deepEqual(sent.reasoning, { enabled: false });
  });
  await test('reasoning OFF: thinking suppressed regardless of forceNoThink (existing behaviour preserved)', async () => {
    let sent: any = null;
    const impl = openAICompatibleFetch({ provider: 'openai-compatible', reasoning: false }, async (_u: any, init: any) => { sent = JSON.parse(init.body); return {} as any; }, false);
    await impl('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'm', messages: [] }) });
    assert.equal(sent.chat_template_kwargs.enable_thinking, false);
    assert.equal(sent.reasoning_format, 'deepseek');
    assert.deepEqual(sent.reasoning, { enabled: false });
  });
  await test('proxy to a thinking-mandatory Claude model: no thinking:disabled, reasoning effort:minimal', async () => {
    // A proxy translating this to Anthropic Messages would turn thinking:disabled
    // into a 400 on Sonnet 5.5 / Opus 5.5 / Fable 5.
    let sent: any = null;
    const impl = openAICompatibleFetch({ provider: 'openai-compatible', reasoning: false }, async (_u: any, init: any) => { sent = JSON.parse(init.body); return {} as any; }, true);
    for (const model of ['claude-sonnet-5-5', 'anthropic/claude-opus-5.5', 'claude-fable-5-1']) {
      await impl('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model, messages: [] }) });
      assert.equal(sent.thinking, undefined, model);
      assert.deepEqual(sent.reasoning, { effort: 'minimal' }, model);
    }
    // Any other model keeps the full suppression set.
    await impl('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'claude-sonnet-5', messages: [] }) });
    assert.deepEqual(sent.thinking, { type: 'disabled' });
    assert.deepEqual(sent.reasoning, { enabled: false });
  });
  await test('aggregator dialect: reasoning-mandatory model ids get effort:minimal, never enabled:false; existing body.reasoning never clobbered', async () => {
    let sent: any = null;
    const impl = openAICompatibleFetch({ provider: 'openai-compatible', reasoning: false }, async (_u: any, init: any) => { sent = JSON.parse(init.body); return {} as any; }, false);
    // gpt-5/o-series behind an aggregator 400 on enabled:false ("Reasoning is mandatory").
    await impl('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'openai/gpt-5-mini', messages: [] }) });
    assert.deepEqual(sent.reasoning, { effort: 'minimal' });
    // deepseek-r1 variants are reasoning-only too.
    await impl('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'deepseek/deepseek-r1-distill', messages: [] }) });
    assert.deepEqual(sent.reasoning, { effort: 'minimal' });
    // A caller-set reasoning block wins — same never-clobber rule as every knob here.
    await impl('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'm', reasoning: { effort: 'high' }, messages: [] }) });
    assert.deepEqual(sent.reasoning, { effort: 'high' });
  });

  await test('forcedToolChoice: only the literal "auto" downgrades; everything else is "required" (issue #570)', () => {
    // Opt-in downgrade for crash-prone forced-tool servers (newer Intel vLLM).
    assert.equal(forcedToolChoice({ provider: 'openai-compatible', toolChoice: 'auto' }), 'auto');
    // Default + explicit 'required' both force the tool call.
    assert.equal(forcedToolChoice({ provider: 'openai-compatible', toolChoice: 'required' }), 'required');
    assert.equal(forcedToolChoice({ provider: 'openai-compatible' }), 'required');
    // Provider-agnostic: it's a per-leg knob, not a per-provider trait.
    assert.equal(forcedToolChoice({ provider: 'ollama', toolChoice: 'auto' }), 'auto');
    assert.equal(forcedToolChoice({ provider: 'anthropic' }), 'required');
    // Garbage / missing cfg never accidentally weakens the default.
    assert.equal(forcedToolChoice({ toolChoice: 'whatever' }), 'required');
    assert.equal(forcedToolChoice(undefined), 'required');
  });
  await test('nativeFirstStepToolChoice: hosted openai-compatible stays auto, every other leg follows forcedToolChoice (#1693 case D)', () => {
    // Mistral: json_schema with tools is only compatible with tool_choice auto.
    assert.equal(nativeFirstStepToolChoice({ provider: 'openai-compatible', compatibleMode: 'hosted' }), 'auto');
    assert.equal(nativeFirstStepToolChoice({ provider: 'openai' }), 'required');
    assert.equal(nativeFirstStepToolChoice({ provider: 'openai', toolChoice: 'auto' }), 'auto');
    assert.equal(nativeFirstStepToolChoice({ provider: 'anthropic', model: 'claude-opus-5-5' }), 'auto');
  });
  await test('forcedToolChoice: thinking-mandatory Claude models are always auto — they 400 on tool_choice any/tool', () => {
    // The live failure: openai-compatible proxy → claude-sonnet-5-5, required → any → 400.
    assert.equal(forcedToolChoice({ provider: 'openai-compatible', model: 'claude-sonnet-5-5' }), 'auto');
    assert.equal(forcedToolChoice({ provider: 'openai-compatible', model: 'claude-sonnet-5-5', toolChoice: 'required' }), 'auto');
    assert.equal(forcedToolChoice({ provider: 'anthropic', model: 'claude-opus-5-5' }), 'auto');
    assert.equal(forcedToolChoice({ provider: 'anthropic', model: 'claude-fable-5-1' }), 'auto');
    assert.equal(forcedToolChoice({ provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5' }), 'auto');
    // Generations that accept forced tools are untouched.
    assert.equal(forcedToolChoice({ provider: 'anthropic', model: 'claude-sonnet-5' }), 'required');
    assert.equal(forcedToolChoice({ provider: 'anthropic', model: 'claude-opus-5' }), 'required');
    assert.equal(forcedToolChoice({ provider: 'anthropic', model: 'claude-haiku-4-5' }), 'required');
  });
  await test('thinkingMandatoryModel: matches dash and dot spellings, prefixed ids and suffixes; no near misses', () => {
    for (const id of ['claude-sonnet-5-5', 'claude-sonnet-5.5', 'anthropic/claude-opus-5-5', 'claude-opus-5-5-thinking',
      'claude-fable-5', 'claude-fable-5-1', 'claude-mythos-5-1', 'CLAUDE-SONNET-5-5']) {
      assert.equal(thinkingMandatoryModel(id), true, id);
    }
    for (const id of ['claude-sonnet-5', 'claude-opus-5', 'claude-sonnet-5-20260101', 'claude-opus-4-8', 'claude-sonnet-4-5',
      'claude-haiku-4-5', 'claude-fable-50', 'claude-sonnet-5-55', 'gpt-5.5', '', undefined as any]) {
      assert.equal(thinkingMandatoryModel(id), false, String(id));
    }
  });

  console.log('embeddingBaseUrl(cfg):');
  await test('locca blank → dedicated EMBED default, never chat or a relative URL', () => {
    // Blank locca baseUrl resolves to the dedicated embed server (8090), not the
    // chat default (8080) and not '' (which makes the SDK fetch a relative URL).
    assert.equal(embeddingBaseUrl({ provider: 'locca', baseUrl: '' }), DEFAULT_LOCCA_EMBED_BASE_URL);
    assert.match(DEFAULT_LOCCA_EMBED_BASE_URL, /:8090\/v1$/);
    assert.equal(embeddingBaseUrl({ provider: 'locca', baseUrl: 'http://x:9000/v1' }), 'http://x:9000/v1');
    // openai-compatible has no sane default — blank stays '' so the builder errors.
    assert.equal(embeddingBaseUrl({ provider: 'openai-compatible', baseUrl: '' }), '');
    assert.equal(embeddingBaseUrl({ provider: 'openai-compatible', baseUrl: 'http://y:8090/v1' }), 'http://y:8090/v1');
  });

  console.log('agentPlan(cfg, schema, toolCount):');
  await test('routes each provider/shape to the right plan', () => {
    assert.equal(agentPlan({ provider: 'ollama' }, {}, 0), 'object-via-tool');
    assert.equal(agentPlan({ provider: 'ollama' }, {}, 3), 'done-tool');
    assert.equal(agentPlan({ provider: 'openai' }, {}, 0), 'native-no-tools');
    assert.equal(agentPlan({ provider: 'openai' }, {}, 3), 'native-then-done');
    // locca + openai-compatible serve local GGUF models, so they take the forced
    // tool-object / done-tool path, not the native path.
    assert.equal(agentPlan({ provider: 'locca' }, {}, 0), 'object-via-tool');
    assert.equal(agentPlan({ provider: 'locca' }, {}, 3), 'done-tool');
    assert.equal(agentPlan({ provider: 'openai-compatible' }, {}, 0), 'object-via-tool');
    assert.equal(agentPlan({ provider: 'openai-compatible' }, {}, 3), 'done-tool');
    assert.equal(agentPlan({ provider: 'openai' }, null, 3), 'free-text');
    assert.equal(agentPlan({ provider: 'ollama' }, null, 0), 'free-text');
  });

  console.log('discoveryStepsFor / gatedMaxStepsFor (loop shape):');
  await test('forced-tool providers keep the historical single discovery call', () => {
    // These three ignore toolChoice with several tools visible and emit
    // schema-valid objects without exploring — the one-call corner is what
    // holds them. Widening any of these re-opens the middle-step failure window.
    for (const provider of ['ollama', 'openai-compatible', 'locca']) {
      assert.equal(discoveryStepsFor({ provider }), 1, provider);
      assert.equal(gatedMaxStepsFor({ provider }), 2, provider);
    }
  });
  await test('native-strategy providers get room to seed, refine, cross-check', () => {
    for (const provider of ['openai', 'anthropic', 'google', 'deepseek', 'openrouter', 'requesty', 'cheaperinference', 'gateway']) {
      assert.equal(discoveryStepsFor({ provider }), 3, provider);
      assert.equal(gatedMaxStepsFor({ provider }), 4, provider);
    }
  });
  await test('an unknown provider falls to the conservative floor, not the wide budget', () => {
    // DEFAULT_CAPS declares no budget: absent must mean 1, never "unbounded".
    assert.equal(discoveryStepsFor({ provider: 'not-a-provider' }), DISCOVERY_STEPS_MIN);
    assert.equal(discoveryStepsFor({}), DISCOVERY_STEPS_MIN);
    assert.equal(discoveryStepsFor(undefined), DISCOVERY_STEPS_MIN);
  });
  await test('the derived cap always leaves exactly one forced-done step', () => {
    // The GLM invariant: extra `done` steps grow an "I already declined" trail
    // and make compliance worse, so however tall discovery gets, the main run
    // commits once and hands off to the recovery cascade.
    for (const provider of ['ollama', 'openai', 'anthropic', 'locca', 'gateway', 'nonsense']) {
      assert.equal(
        gatedMaxStepsFor({ provider }) - discoveryStepsFor({ provider }), 1,
        `${provider} must leave exactly one done step`);
    }
  });
  await test('the budget is clamped, so a bad descriptor edit cannot corner or run away', () => {
    // A zero/negative budget would force `done` at step 0 with an empty `seen`
    // map — the model could only fabricate an id. Every real descriptor sits
    // inside the band, so the clamp is the backstop, not the mechanism.
    for (const provider of Object.keys({ ollama: 0, openai: 0, anthropic: 0, google: 0, deepseek: 0, openrouter: 0, requesty: 0, cheaperinference: 0, gateway: 0, locca: 0, 'openai-compatible': 0 })) {
      const n = discoveryStepsFor({ provider });
      assert.ok(n >= DISCOVERY_STEPS_MIN && n <= DISCOVERY_STEPS_MAX, `${provider} budget ${n} out of band`);
      assert.equal(Number.isInteger(n), true, `${provider} budget must be a whole step count`);
    }
  });
  await test('the per-provider budget reaches only agents that opt in', () => {
    // The widening is for the pick/request agents only: a caller's pinned step cap
    // can be load-bearing, so an agent that doesn't opt in keeps the single step on
    // every provider, even over an operator override.
    for (const cfg of [{ provider: 'anthropic' }, { provider: 'openai' }, { provider: 'ollama' }, { provider: 'anthropic', discoverySteps: 5 }]) {
      assert.equal(runDiscoverySteps(cfg, false), DISCOVERY_STEPS_MIN, JSON.stringify(cfg));
      assert.equal(runDiscoverySteps(cfg, true), discoveryStepsFor(cfg), JSON.stringify(cfg));
    }
  });

  // The forced-tool branch states its OWN answer channel (#1536); a caller cannot,
  // since needsToolCallObject picks the branch per LEG at call time. Asserted
  // against a mock model, so what is pinned is that it reaches the wire.
  console.log('objectViaToolCall (the forced-tool branch carries its own answer channel):');
  async function forcedToolCall(system?: string) {
    let seen: any;
    const model = new MockLanguageModelV3({
      doGenerate: async (opts: any) => {
        seen = opts;
        return {
          content: [{ type: 'text', text: 'here is the answer instead of calling the tool' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });
    const err: any = await objectViaToolCall(
      { model, cfg: { provider: 'ollama', reasoning: false } },
      { system, prompt: 'tag these', schema: z.object({ a: z.string() }), temperature: 0.2, maxOutputTokens: 256 },
    ).catch((e: any) => e);
    return { seen, err };
  }
  await test('the emit instruction reaches the model alongside the caller system prompt', async () => {
    const { seen, err } = await forcedToolCall('CALLER SYSTEM PROMPT');
    assert.ok(ToolChoiceViolationError.isInstance(err));
    // Serialised, so the assertion does not depend on how the SDK shapes the
    // system turn — only on the text having been sent.
    const wire = JSON.stringify(seen.prompt);
    assert.ok(wire.includes('CALLER SYSTEM PROMPT'), 'caller system prompt survives');
    assert.ok(wire.includes(EMIT_ANSWER_INSTRUCTION), 'transport instruction is appended');
    assert.equal(seen.toolChoice?.type, 'required');
    assert.deepEqual((seen.tools || []).map((t: any) => t.name), ['emit']);
  });
  await test('a caller with no system prompt still gets the instruction', async () => {
    const { seen } = await forcedToolCall(undefined);
    assert.ok(JSON.stringify(seen.prompt).includes(EMIT_ANSWER_INSTRUCTION));
  });
  await test('the instruction goes LAST, nearest the model turn', () => {
    assert.ok(emitInstructions('SYSTEM').endsWith(EMIT_ANSWER_INSTRUCTION));
    assert.equal(emitInstructions(''), EMIT_ANSWER_INSTRUCTION);
    assert.equal(emitInstructions(undefined), EMIT_ANSWER_INSTRUCTION);
  });
  await test("the NATIVE branch's rule stays a FORMAT rule, never a channel rule", () => {
    // Its job is to carry the shape for `openrouter`/`gateway` legs whose
    // to put the answer: @ai-sdk/anthropic implements responseFormat:'json' by
    assert.match(NATIVE_JSON_INSTRUCTION, /single JSON object/i, 'still carries the shape');
    for (const channelWord of ['tool', 'reply', 'respond', 'instead']) {
      assert.ok(
        !NATIVE_JSON_INSTRUCTION.toLowerCase().includes(channelWord),
        `native rule must not name an answer channel (found "${channelWord}")`,
      );
    }
  });

  // djAgent's last leg flattens the chat window + discovery trail into ONE user
  // prompt (#1157). Pinned: the candidate ids survive, the tool plumbing does not.
  console.log('renderTerminalPrompt / messageText:');
  await test('messageText reads both the string and the parts-array content shapes', () => {
    assert.equal(messageText({ role: 'user', content: '  pick a track  ' }), 'pick a track');
    assert.equal(messageText({ role: 'assistant', content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] }), 'one\ntwo');
    // Tool plumbing carries no renderable text — the findings block covers it,
    // and replaying it here would rebuild the shape the collapse exists to shed.
    assert.equal(messageText({ role: 'assistant', content: [{ type: 'tool-call', toolName: 'searchByMood', input: {} }] }), '');
    assert.equal(messageText({ role: 'user', content: undefined }), '');
    assert.equal(messageText(null), '');
  });
  await test('carries real candidate ids from the trail into the prompt', () => {
    const prompt = renderTerminalPrompt(
      [
        { role: 'assistant', content: 'Just span Blue Monday.' },
        { role: 'user', content: 'Pick the track to play next. Stay silent — no link this time.' },
      ],
      [{ name: 'searchByMood', args: { mood: 'late-night' }, result: [{ id: 'nEeVD8AWxtsGqdGS5vIvMr', title: 'Blue in Green' }], round: 1 }],
    );
    assert.ok(prompt.includes('nEeVD8AWxtsGqdGS5vIvMr'), 'the discovered id must survive — without it a cornered model can only fabricate one');
    assert.ok(prompt.includes('searchByMood'), 'names the tool that produced the findings');
    assert.ok(prompt.includes('late-night'), 'keeps the args that produced the findings');
    // The last user turn is the task, restated on its own rather than left in history.
    assert.ok(/Your task:\nPick the track to play next\./.test(prompt), 'last user turn becomes the task');
    assert.ok(prompt.includes('Earlier in this session:'), 'prior turns stay as context');
    assert.equal(prompt.split('Pick the track to play next').length - 1, 1, 'the task is stated once, not also left in the history block');
    assert.ok(prompt.includes('do not invent ids'), 'anti-fabrication line rides along with findings');
  });
  await test('drops the findings block and its anti-fabrication line when nothing was discovered', () => {
    const prompt = renderTerminalPrompt([{ role: 'user', content: 'Read the hourly time check.' }], []);
    assert.ok(!prompt.includes('What your tools already found'), 'no empty findings header');
    assert.ok(!prompt.includes('do not invent ids'), 'an id warning with no ids on offer is just noise');
    assert.ok(prompt.includes('Your task:'), 'the task still lands');
    assert.ok(prompt.trimEnd().endsWith('Answer now, in one step.'), 'still asks for the one-shot answer');
  });
  await test('never renders the synthetic done tool as a finding', () => {
    const prompt = renderTerminalPrompt(
      [{ role: 'user', content: 'Pick.' }],
      [{ name: 'done', args: { id: 'x' }, result: null, round: 1 }, { name: 'searchByMood', args: {}, result: [{ id: 'realId' }], round: 1 }],
    );
    assert.ok(!prompt.includes('done('), '`done` is the schema-emit signal, not a discovery result');
    assert.ok(prompt.includes('realId'), 'the genuine discovery still renders');
  });
  await test('caps a runaway trail instead of shipping an unbounded prompt, and says so', () => {
    const fat = Array.from({ length: 12 }, (_, i) => ({
      name: `tool${i}`,
      args: {},
      result: [{ id: `id${i}`, blurb: 'x'.repeat(5000) }],
      round: i + 1,
    }));
    const prompt = renderTerminalPrompt([{ role: 'user', content: 'Pick.' }], fat);
    assert.ok(prompt.length < 40_000, `prompt stays bounded (was ${prompt.length})`);
    assert.ok(/omitted for length/.test(prompt), 'truncation is announced, never silent');
    assert.ok(prompt.includes('id0'), 'the first results — the ones most likely to matter — survive');
  });
  await test('a window with no user turn still produces a usable prompt', () => {
    const prompt = renderTerminalPrompt([{ role: 'assistant', content: 'thinking out loud' }], null);
    assert.ok(prompt.includes('thinking out loud'), 'assistant-only history is kept as context');
    assert.ok(prompt.includes('Answer now'), 'and it still asks for the answer');
  });
  await test('assistant turns after the task turn are kept as context, not dropped', () => {
    const prompt = renderTerminalPrompt(
      [
        { role: 'user', content: 'Pick the track to play next.' },
        { role: 'assistant', content: 'Leaning towards something mellow.' },
      ],
      [],
    );
    assert.ok(prompt.includes('Leaning towards something mellow.'), 'a trailing assistant turn survives into the history block');
    assert.ok(/Your task:\nPick the track to play next\./.test(prompt), 'the task is still the last user turn');
  });

  console.log('stripThinking / extractJson / usageOf:');
  await test('stripThinking removes complete and dangling <think> blocks', () => {
    assert.equal(stripThinking('<think>reasoning</think>hello'), 'hello');
    assert.equal(stripThinking('leftover reasoning</think>  the answer'), 'the answer');
    assert.equal(stripThinking('plain text'), 'plain text');
  });
  await test('stripThinking collapses a </think>-separated repetition loop to the first answer', () => {
    // glm-5.2:cloud looped the sign-off, emitting </think> between each repeat.
    const runaway =
      'Alright, I\'m out — good hands, see you tomorrow.</think>' +
      'Alright, I\'m clocking out — good hands, see you tomorrow.</think>' +
      'Alright, I\'m clocking out — good hands, see you tomorrow.</think>' +
      'Alright, I\'m clocking out before I talk myself into a';
    assert.equal(stripThinking(runaway), 'Alright, I\'m out — good hands, see you tomorrow.');
    // Never leak a stray tag even when nothing else matches.
    assert.equal(stripThinking('done for the night</think>'), 'done for the night');
    // A verbatim two-way repeat (no third segment) is still a loop, not a leak.
    assert.equal(stripThinking('same line here</think>same line here'), 'same line here');
  });
  await test('stripThinking drops an unterminated <think> block (token-cap truncation)', () => {
    // #947: a reasoning model looped inside <think> until the output cap cut it off,
    // so no closing tag arrived. The whole body is trapped reasoning — drop it.
    assert.equal(
      stripThinking('<think>We need to output spoken words only. Must not use articles. Also no his. Also no her. Also'),
      '',
    );
    // Anything before the opener is real answer text — keep it.
    assert.equal(stripThinking('Here we go. <think>wait, should I mention the'), 'Here we go.');
  });
  await test('stripThinking strips Gemma/harmony channel reasoning, keeps the final message', () => {
    // thought → final: keep only the final channel's message
    assert.equal(
      stripThinking('<|channel|>thought<|message|>let me think…<|channel|>final<|message|>Coming up next: a classic.'),
      'Coming up next: a classic.',
    );
    // token variant without the trailing pipe (<|channel>thought)
    assert.equal(
      stripThinking('<|channel>analysis<|message>deliberating<|channel>final<|message>Here we go.'),
      'Here we go.',
    );
    // no final channel — the answer is trapped in the thought channel; strip to
    // empty rather than speak the deliberation aloud
    assert.equal(stripThinking('<|channel|>thought<|message|>hmm, still thinking'), '');
    // plain text with no channel tokens is untouched
    assert.equal(stripThinking('Just a normal DJ line.'), 'Just a normal DJ line.');
  });
  await test('truncationError fails a token-capped reply, passes a finished one', () => {
    // Issue #947: a 'length' finish means the model ran to the output cap —
    // for DJ free text that's always a runaway, never a usable script.
    assert.equal(truncationError({ finishReason: 'stop', text: 'Coming up next.' }), null);
    assert.equal(truncationError({ finishReason: 'unknown', text: 'x' }), null);
    assert.equal(truncationError({}), null);
    const result = truncationError({ finishReason: 'length', text: 'We need to output spoken words only…', usage: { outputTokens: 4000 } });
    assert.ok(result instanceof Error);
    assert.equal(result.cause, undefined);
    const err = Object.assign(result, { cause: undefined });
    // Raw text/usage ride on the error so failureDiagnostics + the console
    // preview still show WHY the call failed.
    assert.equal(err.text, 'We need to output spoken words only…');
    assert.equal(err.finishReason, 'length');
    assert.deepEqual(err.usage, { outputTokens: 4000 });
    // The error must not look like a network status to any classifier: it goes
    // straight to the caller's skip-segment path, no retry and no failover.
    assert.equal(isTransient(err), false);
    assert.equal(isUnreachable(err), false);
    assert.equal(isQuotaOrAuthError(err), false);
    assert.equal(isUpstreamOverloaded(err), false);
    assert.equal(isRateLimited(err), false);
  });
  await test('extractJson pulls the object out of fences and prose', () => {
    assert.equal(extractJson('```json\n{"a":1}\n```'), '{"a":1}');
    assert.equal(extractJson('here you go: {"a":1,"b":2} done'), '{"a":1,"b":2}');
    assert.throws(() => extractJson('no json here'));
    assert.throws(() => extractJson(''));
  });
  await test('leakedToolCallArgs reads a Gemma 4 call written as text, and only the named tool', () => {
    const read = (s: string) => { const a = leakedToolCallArgs(stripThinking(s), 'done'); return a === null ? null : JSON.parse(a); };
    assert.deepEqual(read('call:done{id:<|"|>tr-123<|"|>,reason:<|"|>keeps it up<|"|>}<tool_call|>'), { id: 'tr-123', reason: 'keeps it up' });
    assert.deepEqual(read('<|tool_call>call:done{id:<|"|>a<|"|>}<tool_call|>'), { id: 'a' }, 'with its opening tag');
    assert.deepEqual(read('call:done{"id":"a","n":2}'), { id: 'a', n: 2 }, 'JSON-quoted arguments still read');
    assert.deepEqual(read('call:done{say:null,ok:true,n:-1.5,tags:[<|"|>x<|"|>,<|"|>y<|"|>],in:{deep_key:<|"|>z<|"|>}}'),
      { say: null, ok: true, n: -1.5, tags: ['x', 'y'], in: { deep_key: 'z' } });
    assert.deepEqual(read('call:done{say:<|"|>He said "go": {now}, \\o/\nnew line<|"|>}'), { say: 'He said "go": {now}, \\o/\nnew line' },
      'quotes, braces, colons and line breaks inside a string are text');
    assert.deepEqual(read('call:randomSongs{n:3}<tool_call|>call:done{id:<|"|>b<|"|>}<tool_call|>'), { id: 'b' }, 'after a leaked discovery call');
    assert.equal(read('call:randomSongs{}<tool_call|><|tool_response>'), null, 'a discovery call is never an answer');
    assert.equal(read('call:doneish{id:<|"|>a<|"|>}'), null);
    assert.equal(read('recall:done{id:<|"|>a<|"|>}'), null);
    assert.equal(read('call:done{id:<|"|>tr-1'), null, 'cut off mid-string');
    assert.equal(read('call:done{id:<|"|>tr-1<|"|>,'), null, 'never closed');
    assert.equal(read(''), null);
    assert.equal(read('{"id":"a"}'), null, 'plain JSON is extractJson\'s');
  });
  await test('usageOf normalises totalUsage / usage / missing', () => {
    assert.deepEqual(usageOf({ totalUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }), { input: 10, output: 5, total: 15 });
    assert.deepEqual(usageOf({ usage: { promptTokens: 3, completionTokens: 2 } }), { input: 3, output: 2, total: 5 });
    assert.deepEqual(usageOf({}), { input: 0, output: 0, total: 0 });
  });
  await test('perfOf aggregates step performance and maps tool-call ids to names', () => {
    const result = {
      steps: [
        {
          performance: { responseTimeMs: 800.4, stepTimeMs: 1200.2, toolExecutionMs: { call_1: 350.3 } },
          toolCalls: [{ toolCallId: 'call_1', toolName: 'searchLibrary' }],
        },
        { performance: { responseTimeMs: 600, stepTimeMs: 650, toolExecutionMs: {} }, toolCalls: [] },
      ],
      finalStep: { performance: { effectiveOutputTokensPerSecond: 42.55 } },
    };
    assert.deepEqual(perfOf(result), { modelMs: 1400, stepMs: 1850, toolMs: { searchLibrary: 350 }, tokensPerSec: 42.6 });
    // An unmapped call id keeps the raw id as the key rather than dropping the timing.
    assert.deepEqual(
      perfOf({ steps: [{ performance: { responseTimeMs: 10, stepTimeMs: 20, toolExecutionMs: { call_x: 5 } }, toolCalls: [] }] }),
      { modelMs: 10, stepMs: 20, toolMs: { call_x: 5 } },
    );
    // No performance data (foreign fixtures/mocks) → undefined, never a zero block.
    assert.equal(perfOf({ steps: [] }), undefined);
    assert.equal(perfOf({}), undefined);
    assert.equal(perfOf(null), undefined);
  });
  await test('warningsOf flattens provider warnings to strings — the "reasoning param ignored" tripwire', () => {
    assert.deepEqual(
      warningsOf({ warnings: [{ type: 'unsupported-setting', setting: 'reasoning', details: 'reasoning is not supported' }] }),
      ['unsupported-setting:reasoning — reasoning is not supported'],
    );
    assert.deepEqual(warningsOf({ warnings: [{ type: 'other', message: 'model fell back' }, 'plain string'] }),
      ['other — model fell back', 'plain string']);
    assert.equal(warningsOf({ warnings: [] }), undefined);
    assert.equal(warningsOf({}), undefined);
  });

  console.log('budgetMode (daily LLM token cap → normal/soft/hard):');
  await test('cap <= 0 (or non-finite) is always normal — the disabled default', () => {
    assert.equal(budgetMode({ used: 9_999_999, cap: 0, softPct: 80 }), 'normal');
    assert.equal(budgetMode({ used: 1, cap: -5, softPct: 80 }), 'normal');
    assert.equal(budgetMode({ used: 1, cap: NaN, softPct: 80 }), 'normal');
  });
  await test('used below soft threshold is normal', () => {
    assert.equal(budgetMode({ used: 700, cap: 1000, softPct: 80 }), 'normal');
  });
  await test('used at/above soft threshold but below cap is soft', () => {
    assert.equal(budgetMode({ used: 800, cap: 1000, softPct: 80 }), 'soft');
    assert.equal(budgetMode({ used: 999, cap: 1000, softPct: 80 }), 'soft');
  });
  await test('used at/above cap is hard', () => {
    assert.equal(budgetMode({ used: 1000, cap: 1000, softPct: 80 }), 'hard');
    assert.equal(budgetMode({ used: 5000, cap: 1000, softPct: 80 }), 'hard');
  });
  await test('softPct 0 or 100 disables the soft tier (straight to hard at cap)', () => {
    assert.equal(budgetMode({ used: 999, cap: 1000, softPct: 0 }), 'normal');
    assert.equal(budgetMode({ used: 999, cap: 1000, softPct: 100 }), 'normal');
    assert.equal(budgetMode({ used: 1000, cap: 1000, softPct: 0 }), 'hard');
  });

  console.log('introBudgetPhrase / enforceIntroBudget:');
  await test('introBudgetPhrase is empty outside the usable runway window', () => {
    assert.equal(introBudgetPhrase(null), '');
    assert.equal(introBudgetPhrase(1000), '');
    assert.equal(introBudgetPhrase(20000), '');
    assert.match(introBudgetPhrase(4000), /4s/);
    assert.match(introBudgetPhrase(10000), /10s/);
  });
  await test('enforceIntroBudget trims to a budget, prefers sentence boundary', () => {
    assert.equal(enforceIntroBudget('Short line.', 5000), 'Short line.');           // under budget
    assert.equal(enforceIntroBudget('text', null), 'text');                          // no runway
    assert.equal(enforceIntroBudget('text', 20000), 'text');                         // ≥18s
    const sentences = enforceIntroBudget('One. Two. Three. Four. Five. Six. Seven. Eight. Nine. Ten. Eleven. Twelve.', 4000);
    assert.ok(sentences.endsWith('.') && sentences.split(/\s+/).length <= 10);        // last full sentence
  });
  await test('enforceIntroBudget never airs a fragment: clause, else drop (#962)', () => {
    // No sentence or clause boundary anywhere — the line is dropped, not "…"-cut.
    assert.equal(enforceIntroBudget('a b c d e f g h i j k l m n o p q r s t', 4000), '');
    // A short complete sentence beats silence even when it's well under 40%.
    const short = enforceIntroBudget('Nice. Then a very long thought that rambles on and on without ever stopping for breath at all', 4000);
    assert.equal(short, 'Nice.');
    // No sentence fits but a late clause does — cut at the LAST clause
    // boundary that fits (the longest complete thought), closed with a period.
    const clause = enforceIntroBudget('Ever notice how a single chord, held just long enough, can feel like a tiny pause in the day', 4000);
    assert.equal(clause, 'Ever notice how a single chord, held just long enough.');
    // A decimal point is not a sentence boundary.
    const decimal = enforceIntroBudget('Running at 3.5 minutes this one just keeps going and going and going without a stop', 4000);
    assert.equal(decimal, '');
    // An abbreviation period is not a sentence end — the DJ never airs "Dr."
    // alone; the cut falls through to the clause/drop steps instead.
    assert.equal(enforceIntroBudget('Dr. Dre eases us in with a slow-building intro that takes its sweet time before the beat', 4000), '');
    assert.equal(enforceIntroBudget('Here is a smooth cut feat. a guest who drifts in over a long patient intro tonight', 4000), '');
    // …but a real stop later in the same line still wins, abbreviation and all.
    const abbrev = enforceIntroBudget('St. Vincent is here. Now a very long ramble that goes on and on forever', 4000);
    assert.equal(abbrev, 'St. Vincent is here.');
  });
  await test('enforceIntroBudget word ceiling scales with speech pace', () => {
    const line = 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty.';
    // 4s × 2.5w/s = 10 words at pace 1 → over budget; at 2× the whole line fits.
    assert.equal(enforceIntroBudget(line, 4000, 2), line);
    // At half pace the ceiling halves — still no fragment, so it drops.
    assert.equal(enforceIntroBudget('a b c d e f g h i j', 4000, 0.5), '');
    // Garbage pace values fall back to the historical 1.0 assumption.
    assert.equal(enforceIntroBudget('Short line.', 5000, NaN), 'Short line.');
  });
  await test('enforceIntroBudget: measured first-vocal entry (vocal-aware transitions)', () => {
    // A MEASURED vocal start under 2.5s drops the line outright — the <2500
    // leniency only exists because the energy heuristic is noise down there.
    assert.equal(enforceIntroBudget('Short line.', 1000, 1, 1000), '');
    assert.equal(enforceIntroBudget('Short line.', null, 1, 800), '');
    // Un-measured (null/undefined — analysed instrumentals included) keeps the
    // historical leniency byte-for-byte.
    assert.equal(enforceIntroBudget('Short line.', 1000, 1, null), 'Short line.');
    assert.equal(enforceIntroBudget('Short line.', 1000), 'Short line.');
    // A measured entry ≥2500 IS the runway — it budgets like intro_ms.
    assert.equal(enforceIntroBudget('Short line.', null, 1, 5000), 'Short line.');
    const long = 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen';
    assert.equal(enforceIntroBudget(long, null, 1, 4000), '');            // over 10-word ceiling, no boundary → drop
    // A measured ≥18s runway stays lenient (any line fits).
    assert.equal(enforceIntroBudget(long, null, 1, 20000), long);
  });
  await test('introBudgetPhrase: vocals-immediate variant', () => {
    // Measured vocal start under 2.5s → tell the model to skip the line.
    assert.match(introBudgetPhrase(1000, 900), /skip the spoken intro/i);
    assert.match(introBudgetPhrase(null, 2000), /skip the spoken intro/i);
    // Un-measured keeps the historical phrases.
    assert.equal(introBudgetPhrase(1000, null), '');
    assert.match(introBudgetPhrase(4000, 4000), /4s/);
  });

  console.log('personaToneDirectives:');
  await test('neutral / missing dials append nothing (prompt stays byte-identical)', () => {
    assert.equal(personaToneDirectives({ humour: 5, localColour: 5, warmth: 5 }), '');
    assert.equal(personaToneDirectives({}), '');
    assert.equal(personaToneDirectives(null), '');
    assert.equal(personaToneDirectives({ humour: 4, localColour: 6 }), '');
  });
  await test('low/high bands append the matching directive, in dial order', () => {
    assert.match(personaToneDirectives({ humour: 9 }), /playful wit/);
    assert.match(personaToneDirectives({ humour: 1 }), /Play it straight/);
    assert.match(personaToneDirectives({ localColour: 10 }), /local setting/);
    assert.match(personaToneDirectives({ warmth: 0 }), /cool, dry distance/);
    const both = personaToneDirectives({ humour: 8, warmth: 8 });
    assert.ok(both.startsWith('\n\nTone:\n- '));
    assert.equal(both.split('\n- ').length, 3); // header + 2 bullets
  });

  // Every consumer branches on these values; pin the ladder and the save path.
  console.log('effectiveFrequency / lengthMode (behaviour ladders):');
  await test('djMode bumps exactly one rung, capped at aggressive', () => {
    const p = (frequency: string, djMode = true) => ({ frequency, djMode });
    assert.equal(effectiveFrequency(p('quiet')), 'moderate');
    assert.equal(effectiveFrequency(p('moderate')), 'chatty');
    assert.equal(effectiveFrequency(p('chatty')), 'aggressive');
    assert.equal(effectiveFrequency(p('aggressive')), 'aggressive');
    assert.equal(effectiveFrequency(p('chatty', false)), 'chatty');
  });
  await test('silent is absolute — djMode never bumps out of it', () => {
    assert.equal(effectiveFrequency({ frequency: 'silent', djMode: true }), 'silent');
    assert.equal(effectiveFrequency({ frequency: 'silent', djMode: false }), 'silent');
  });
  await test('unknown / missing frequency falls back to moderate', () => {
    assert.equal(effectiveFrequency({ frequency: 'shouty' }), 'moderate');
    assert.equal(effectiveFrequency({}), 'moderate');
  });
  await test('validatePersonasStrict round-trips the new rungs', () => {
    const base = { name: 'Nova', soul: 'late-night',
      tts: { engine: 'piper', cloudProvider: 'openai', voice: '' } };
    const [saved] = validatePersonasStrict([{ ...base, frequency: 'silent', scriptLength: 'storyteller' }]);
    assert.equal(saved.frequency, 'silent');
    assert.equal(saved.scriptLength, 'storyteller');
    assert.throws(() => validatePersonasStrict([{ ...base, frequency: 'shouty' }]), /frequency/);
    assert.throws(() => validatePersonasStrict([{ ...base, frequency: 'quiet', scriptLength: 'epic' }]), /scriptLength/);
  });
  await test('lengthMode maps every rung to itself, junk to concise', () => {
    for (const l of SCRIPT_LENGTHS) assert.equal(lengthMode({ scriptLength: l }), l);
    assert.equal(lengthMode({ scriptLength: 'epic' }), 'concise');
    assert.equal(lengthMode({}), 'concise');
    // Object.hasOwn guard: a prototype key must not select a phrase table.
    assert.equal(lengthMode({ scriptLength: 'toString' }), 'concise');
  });
  await test('every rung has a phrase for every segment kind', () => {
    for (const l of SCRIPT_LENGTHS) {
      for (const kind of ['intro', 'link', 'stationId', 'hourly', 'adlib', 'segment']) {
        const phrase = lengthPhrase(kind, { scriptLength: l });
        assert.ok(typeof phrase === 'string' && phrase.length > 0, `${l}/${kind} empty`);
      }
    }
  });

  // Defaults to 1.0 (not 0 like gain), so a stock station composes to unity.
  console.log('clampTtsSpeed (speech-rate multiplier, default 1.0):');
  await test('non-finite / missing → 1.0 (unity)', () => {
    assert.equal(clampTtsSpeed(undefined), TTS_SPEED_DEFAULT);
    assert.equal(clampTtsSpeed(null), 1.0);
    assert.equal(clampTtsSpeed('abc'), 1.0);
    assert.equal(clampTtsSpeed(NaN), 1.0);
  });
  await test('clamps to [0.5, 2.0]', () => {
    assert.equal(clampTtsSpeed(0.1), 0.5);
    assert.equal(clampTtsSpeed(-3), 0.5);
    assert.equal(clampTtsSpeed(5), 2.0);
    assert.equal(clampTtsSpeed(2.0), 2.0);
    assert.equal(clampTtsSpeed(0.5), 0.5);
  });
  await test('rounds to 0.05 step', () => {
    assert.equal(clampTtsSpeed(1.23), 1.25);
    assert.equal(clampTtsSpeed(0.87), 0.85);
    assert.equal(clampTtsSpeed(1.0), 1.0);
  });

  await test('deliveryHint never pins a multilingual persona to one language', () => {
    assert.deepEqual(deliveryHint({ language: 'English' }, 'elevenlabs', 'eleven_v3'), { language: 'en' });
    assert.deepEqual(deliveryHint({ language: 'English', alsoSpeaks: ['Japanese'] }, 'elevenlabs', 'eleven_v3'), {});
    assert.match(deliveryHint({ alsoSpeaks: ['Japanese'] }, 'openai', 'gpt-4o-mini-tts').instructions || '', /mixes English, Japanese/);
  });

  await test('deliveryHint: openai-compatible sends nothing unless compatSendLanguage is on', () => {
    // Off (absent or false): exactly the pre-switch {} for every input.
    assert.deepEqual(deliveryHint({ language: 'French' }, 'openai-compatible', 'chatterbox'), {});
    assert.deepEqual(deliveryHint({ language: 'French', soul: 'warm' }, 'openai-compatible', 'chatterbox', { compatSendLanguage: false }), {});
    const on = { compatSendLanguage: true };
    assert.deepEqual(deliveryHint({ language: 'French' }, 'openai-compatible', 'chatterbox', on), { language: 'fr' });
    assert.deepEqual(deliveryHint({ language: 'Greek' }, 'openai-compatible', 'chatterbox', on), { language: 'el' });
    assert.deepEqual(deliveryHint({ language: ' brazilian portuguese ' }, 'openai-compatible', 'chatterbox', on), { language: 'pt' });
    // An already-ISO value passes, but only a code the map knows.
    assert.deepEqual(deliveryHint({ language: 'fr' }, 'openai-compatible', 'chatterbox', on), { language: 'fr' });
    assert.deepEqual(deliveryHint({ language: 'EL' }, 'openai-compatible', 'chatterbox', on), { language: 'el' });
    assert.deepEqual(deliveryHint({ language: 'xx' }, 'openai-compatible', 'chatterbox', on), {});
    // Unknown or absent language → server default; the soul never rides here.
    assert.deepEqual(deliveryHint({ language: 'Klingon' }, 'openai-compatible', 'chatterbox', on), {});
    assert.deepEqual(deliveryHint({ soul: 'warm' }, 'openai-compatible', 'chatterbox', on), {});
    // A mixed-language line is never pinned to one language.
    assert.deepEqual(deliveryHint({ language: 'French', alsoSpeaks: ['English'] }, 'openai-compatible', 'chatterbox', on), {});
  });

  await test('deliveryHint: compatSendLanguage never changes another provider', () => {
    const on = { compatSendLanguage: true };
    for (const [provider, model] of [['openai', 'gpt-4o-mini-tts'], ['openai', 'tts-1'], ['elevenlabs', 'eleven_v3'], ['fish-audio', 's1']]) {
      for (const input of [{ language: 'French' }, { language: 'fr' }, { language: 'Greek', soul: 'warm' }, { language: 'French', alsoSpeaks: ['English'] }]) {
        assert.deepEqual(deliveryHint(input, provider, model, on), deliveryHint(input, provider, model), `${provider} ${JSON.stringify(input)}`);
      }
    }
    // ElevenLabs keeps its name-only lookup: an ISO-shaped language still sends nothing.
    assert.deepEqual(deliveryHint({ language: 'fr' }, 'elevenlabs', 'eleven_v3', on), {});
  });

  // At most one of body/atempo is non-null: send `speed` upstream or stretch locally.
  console.log('speedDirective (send `speed` upstream vs. local ffmpeg atempo):');
  await test('openai-compatible + sendSpeed off → stretch locally, body omitted', () => {
    assert.deepEqual(speedDirective('openai-compatible', false, 1.4), { body: null, atempo: 1.4 });
  });
  await test('openai-compatible + sendSpeed on → send speed upstream, no local stretch', () => {
    assert.deepEqual(speedDirective('openai-compatible', true, 1.4), { body: 1.4, atempo: null });
  });
  await test('non-compat providers always send speed upstream (sendSpeed irrelevant)', () => {
    assert.deepEqual(speedDirective('openai', false, 1.4), { body: 1.4, atempo: null });
    assert.deepEqual(speedDirective('elevenlabs', false, 0.9), { body: 0.9, atempo: null });
  });
  await test('unity speed (1.0) → nothing anywhere, for every provider/flag combo', () => {
    assert.deepEqual(speedDirective('openai-compatible', false, 1.0), { body: null, atempo: null });
    assert.deepEqual(speedDirective('openai-compatible', true, 1.0), { body: null, atempo: null });
    assert.deepEqual(speedDirective('openai', false, 1.0), { body: null, atempo: null });
  });

  console.log('showMusicLean (soft lean vs strict genre lock):');
  const SOFT_GENRE_LINE = '\n\nMusic steer for this show — lean toward Jazz. These are preferences, not hard filters: break them only when the flow genuinely demands it.';
  await test('no show → empty string', () => {
    assert.equal(showMusicLean(null), '');
    assert.equal(showMusicLean(undefined), '');
  });
  await test('soft single-genre show is byte-for-byte the legacy line', () => {
    assert.equal(showMusicLean({ name: 'x', topic: 'y', genres: ['Jazz'] }), SOFT_GENRE_LINE);
  });
  await test('filtersStrict=false leaves the soft path unchanged', () => {
    assert.equal(showMusicLean({ name: 'x', topic: 'y', genres: ['Jazz'], filtersStrict: false }), SOFT_GENRE_LINE);
  });
  await test('strict filters are a hard rule, not a soft lean', () => {
    const out = showMusicLean({ name: 'x', topic: 'y', genres: ['Hip-Hop'], filtersStrict: true });
    assert.match(out, /music filters are STRICT/);                  // the unified strict lock (#766)
    assert.match(out, /Hip-Hop tracks/);                            // genre carried into the lock
    assert.match(out, /Keep your talk inside them too/);            // stay-in-filter instruction
    assert.match(out, /only step outside if there is genuinely nothing left that fits/); // hard rule + escape hatch
    assert.doesNotMatch(out, /lean toward Hip-Hop/);
    assert.doesNotMatch(out, /Music steer/);     // no soft line when strict is on
  });
  await test('strict carries the never-starve escape hatch', () => {
    const out = showMusicLean({ name: 'x', topic: 'y', genres: ['Metal'], filtersStrict: true });
    assert.match(out, /never leave dead air/i);   // can stray only to avoid dead air
  });
  await test('strict needs a filter — filtersStrict alone is inert', () => {
    assert.equal(showMusicLean({ name: 'x', topic: 'y', filtersStrict: true }), '');
    // energy alone still bites: the unified toggle locks any pinned filter, not just genre
    const out = showMusicLean({ name: 'x', topic: 'y', energies: ['high'], filtersStrict: true });
    assert.match(out, /music filters are STRICT/);
    assert.match(out, /high-energy tracks/);
    assert.doesNotMatch(out, /Music steer/);   // strict, so no soft line
  });
  await test('strict locks genre, era and energy together (unified toggle)', () => {
    const out = showMusicLean({ name: 'x', topic: 'y', genres: ['Soul'], filtersStrict: true, eras: [{ fromYear: 1970, toYear: 1979 }], energies: ['medium'] });
    assert.match(out, /music filters are STRICT/);   // unified strict lock (#766)
    assert.match(out, /Soul tracks/);
    assert.match(out, /the 1970–1979 era/);
    assert.match(out, /medium-energy tracks/);
    assert.doesNotMatch(out, /Music steer/);       // era/energy are strict too — no soft line
    assert.doesNotMatch(out, /lean toward Soul/);  // genre is part of the hard lock
  });
  await test('multi-value filters render every entry, any-of (#929)', () => {
    const soft = showMusicLean({ name: 'x', topic: 'y', genres: ['Hard Rock', 'Metal'], eras: [{ fromYear: 1990, toYear: 1999 }, { fromYear: 2010, toYear: 2019 }], energies: ['high', 'medium'] });
    assert.match(soft, /lean toward Hard Rock \/ Metal/);
    assert.match(soft, /1990–1999 or 2010–2019/);        // non-adjacent windows both named
    assert.match(soft, /favour high \/ medium-energy tracks/);
    const strictOut = showMusicLean({ name: 'x', topic: 'y', genres: ['Hard Rock', 'Metal'], moods: ['energetic', 'driving'], filtersStrict: true });
    assert.match(strictOut, /Hard Rock \/ Metal tracks/);
    assert.match(strictOut, /the energetic \/ driving moods/);
  });
  await test('open-ended era windows read as prose', () => {
    const out = showMusicLean({ name: 'x', topic: 'y', eras: [{ fromYear: null, toYear: 2009 }] });
    assert.match(out, /prefer tracks from up to 2009/);  // "nothing after the 2000s"
  });

  console.log('clampMaxOutputTokens / resolveMaxOutputTokens (per-call output cap):');
  await test('0 and negatives mean "off" — pass through as 0, not the floor', () => {
    assert.equal(clampMaxOutputTokens(0, 4000), 0);
    assert.equal(clampMaxOutputTokens(-5, 4000), 0);
  });
  await test('non-numeric / NaN falls back to def (leaves the stored value untouched)', () => {
    assert.equal(clampMaxOutputTokens('nope', 4000), 4000);
    assert.equal(clampMaxOutputTokens(NaN, 8000), 8000);
    assert.equal(clampMaxOutputTokens(undefined, 1234), 1234);
    assert.equal(clampMaxOutputTokens(Infinity, 4000), 4000);
  });
  await test('1..499 rounds up to the 500 floor; over-max clamps to 8000', () => {
    assert.equal(clampMaxOutputTokens(1, 4000), MAX_OUTPUT_TOKENS_MIN);
    assert.equal(clampMaxOutputTokens(499, 4000), 500);
    assert.equal(clampMaxOutputTokens(9000, 4000), MAX_OUTPUT_TOKENS_MAX);
  });
  await test('in-range values pass through, floored to an int', () => {
    assert.equal(clampMaxOutputTokens(500, 4000), 500);
    assert.equal(clampMaxOutputTokens(2000, 4000), 2000);
    assert.equal(clampMaxOutputTokens(8000, 4000), 8000);
    assert.equal(clampMaxOutputTokens(2000.9, 4000), 2000);
  });
  await test('resolveMaxOutputTokens returns the strategy fallback when unset (default 0)', () => {
    // No update() has run in this pure harness, so settings.get() is DEFAULTS
    // (maxOutputTokens: 0) → each strategy keeps its own built-in default.
    assert.equal(resolveMaxOutputTokens(4000), 4000);
    assert.equal(resolveMaxOutputTokens(8000), 8000);
  });

  console.log('nearestId (unknown-id near-miss repair):');
  await test('repairs the observed live case: final character dropped from a nanoid', () => {
    // glm-5.1 returned "BFjCKvSeWFKFpKTRvroPC" for the real "BFjCKvSeWFKFpKTRvroPCp".
    const seen = ['2igTN1Xw3uJBY9CjdKzZGl', 'H8G6Y1gPsSsMNJwflWbstW', 'BFjCKvSeWFKFpKTRvroPCp'];
    assert.equal(nearestId('BFjCKvSeWFKFpKTRvroPC', seen), 'BFjCKvSeWFKFpKTRvroPCp');
  });
  await test('repairs a single substituted character (edit distance 1)', () => {
    const seen = ['yu4ZsUclpGxnr8CU2YfNf7', 'qJcxd61T5W7YJ0bNryKakG'];
    assert.equal(nearestId('yu4ZsUclpGxnr8CU2YfNf8', seen), 'yu4ZsUclpGxnr8CU2YfNf7');
  });
  await test('rejects a fabricated id (nothing near any candidate)', () => {
    const seen = ['2igTN1Xw3uJBY9CjdKzZGl', 'H8G6Y1gPsSsMNJwflWbstW'];
    assert.equal(nearestId('3bKpTnYlqR8vD4sXe2aJ0m', seen), null);
  });
  // The #939 echo-test corruptions, verbatim: 2-3 corrupted chars of a 22-char nanoid.
  await test('repairs a char swap + injected space (#939, distance 2)', () => {
    const seen = ['923tdZ9Hd7Zw7XNgGGL1DR', 'H8G6Y1gPsSsMNJwflWbstW', '2igTN1Xw3uJBY9CjdKzZGl'];
    assert.equal(nearestId('923tdZ9HdT7Zw7XNgGG L1DR', seen), '923tdZ9Hd7Zw7XNgGGL1DR');
  });
  await test('repairs a space + transposition (#939, distance 3)', () => {
    const seen = ['w328pyatiNZn9HbMghVPH2', 'H8G6Y1gPsSsMNJwflWbstW', '2igTN1Xw3uJBY9CjdKzZGl'];
    assert.equal(nearestId('w328pyat iNZn9HbMghVHP2', seen), 'w328pyatiNZn9HbMghVPH2');
  });
  await test('refuses when the runner-up is not clearly farther (margin)', () => {
    // Best is 2 edits away but the runner-up is only 3 — too close to call.
    const seen = ['AAAAAAAAAAAAAAAAAAAAxx', 'AAAAAAAAAAAAAAAAAAAyyy'];
    assert.equal(nearestId('AAAAAAAAAAAAAAAAAAAAAA', seen), null);
  });
  await test('rejects an ambiguous match (two candidates equally close)', () => {
    // Both differ from the query by one trailing character — no safe winner.
    const seen = ['AAAAAAAAAAAAAAAAAAAAAx', 'AAAAAAAAAAAAAAAAAAAAAy'];
    assert.equal(nearestId('AAAAAAAAAAAAAAAAAAAAAz', seen), null);
  });
  await test('rejects short-prefix matches (below the 12-char floor)', () => {
    assert.equal(nearestId('abc', ['abcdef123456789012345']), null);
  });
  await test('handles junk input without throwing', () => {
    assert.equal(nearestId('', ['abcdef123456789012345']), null);
    assert.equal(nearestId(undefined as any, ['abcdef123456789012345']), null);
    assert.equal(nearestId('abcdef123456789012345', []), null);
  });

  // #696: the model djSystem gates the v3 hint on must be the one speak() uses.
  console.log('resolveCloudModel (ElevenLabs v3 hint gating, issue #696):');
  const cloudCfg = { defaultEngine: 'piper', provider: 'elevenlabs', model: 'eleven_v3' };
  await test('explicit cloud persona with no provider override → global model', () => {
    assert.equal(resolveCloudModel({ engine: 'cloud' }, cloudCfg), 'eleven_v3');
  });
  await test('provider override away from global → new provider default, NOT the global model', () => {
    // Persona on ElevenLabs while the global cloud provider is OpenAI is
    // voiced by eleven_flash_v2_5 — gating on the provider alone would hint a
    // v2 voice that reads the brackets aloud.
    assert.equal(
      resolveCloudModel({ engine: 'cloud', cloudProvider: 'elevenlabs' }, { defaultEngine: 'piper', provider: 'openai', model: 'gpt-4o-mini-tts' }),
      'eleven_flash_v2_5',
    );
  });
  await test('provider override matching the global provider → global model', () => {
    assert.equal(resolveCloudModel({ engine: 'cloud', cloudProvider: 'elevenlabs' }, cloudCfg), 'eleven_v3');
  });
  await test('override to openai-compatible (no per-provider default) keeps the global model', () => {
    assert.equal(
      resolveCloudModel({ engine: 'cloud', cloudProvider: 'openai-compatible' }, cloudCfg),
      'eleven_v3',
    );
  });
  await test('persona with no engine rides the station defaultEngine: cloud', () => {
    // The common setup: global defaultEngine cloud + untouched personas — a
    // persona-engine check would miss this and the hint would never fire.
    assert.equal(
      resolveCloudModel({}, { defaultEngine: 'cloud', provider: 'elevenlabs', model: 'eleven_v3' }),
      'eleven_v3',
    );
    assert.equal(
      resolveCloudModel(null, { defaultEngine: 'cloud', provider: 'elevenlabs', model: 'eleven_v3' }),
      'eleven_v3',
    );
  });
  await test('persona on a local engine → no model, regardless of defaultEngine', () => {
    assert.equal(resolveCloudModel({ engine: 'piper' }, { defaultEngine: 'cloud', provider: 'elevenlabs', model: 'eleven_v3' }), '');
    assert.equal(resolveCloudModel({ engine: 'chatterbox' }, { defaultEngine: 'cloud', provider: 'elevenlabs', model: 'eleven_v3' }), '');
  });
  await test('no engine anywhere near cloud → no model', () => {
    assert.equal(resolveCloudModel({}, cloudCfg), '');
    assert.equal(resolveCloudModel({ engine: '' }, cloudCfg), '');
  });
  await test('unknown persona engine string fails closed (no hint beats a spoken bracket)', () => {
    assert.equal(resolveCloudModel({ engine: 'bogus' }, { defaultEngine: 'cloud', provider: 'elevenlabs', model: 'eleven_v3' }), '');
  });

  console.log('resolveCloudProvider (provider-gated Fish cue policy):');
  await test('explicit Fish persona resolves Fish while keeping local/unknown engines closed', () => {
    assert.equal(
      resolveCloudProvider(
        { engine: 'cloud', cloudProvider: 'fish-audio' },
        { defaultEngine: 'piper', provider: 'openai' },
      ),
      'fish-audio',
    );
    assert.equal(resolveCloudProvider({ engine: 'piper' }, { defaultEngine: 'cloud', provider: 'fish-audio' }), '');
    assert.equal(resolveCloudProvider({ engine: 'bogus' }, { defaultEngine: 'cloud', provider: 'fish-audio' }), '');
  });
  await test('station-default cloud provider resolves for personas with no explicit engine', () => {
    assert.equal(resolveCloudProvider({}, { defaultEngine: 'cloud', provider: 'fish-audio' }), 'fish-audio');
    assert.equal(resolveCloudProvider(null, { defaultEngine: 'cloud', provider: 'fish-audio' }), 'fish-audio');
  });

  console.log('modelForCloudRequest (provider defaults + exact preview model):');
  await test('uses a provider default when a persona changes provider without a model', () => {
    assert.equal(
      modelForCloudRequest('openai', 'gpt-4o-mini-tts', { provider: 'fish-audio' }),
      's2.1-pro',
    );
  });
  await test('an explicit unsaved preview model wins across provider changes', () => {
    assert.equal(
      modelForCloudRequest('openai', 'gpt-4o-mini-tts', {
        provider: 'fish-audio',
        model: 's2.1-pro-free',
      }),
      's2.1-pro-free',
    );
    assert.equal(
      modelForCloudRequest('fish-audio', 's2.1-pro', {
        provider: 'fish-audio',
        model: 'custom-fish-model',
      }),
      'custom-fish-model',
    );
  });

  console.log('sharedCloudApiKeyForRequest (cross-provider credential isolation):');
  await test('keeps managed inline keys only for their globally selected provider', () => {
    assert.equal(sharedCloudApiKeyForRequest('openai', 'openai', 'openai-key', ''), 'openai-key');
    assert.equal(sharedCloudApiKeyForRequest('elevenlabs', 'elevenlabs', 'eleven-key', ''), 'eleven-key');
  });
  await test('uses a provider-scoped credential for authenticated compatibility servers', () => {
    assert.equal(
      sharedCloudApiKeyForRequest('openai-compatible', 'openai-compatible', 'legacy-compat-key', ''),
      'legacy-compat-key',
    );
    assert.equal(
      sharedCloudApiKeyForRequest('openai-compatible', 'fish-audio', 'managed-key', 'compat-key'),
      'compat-key',
    );
    assert.equal(
      sharedCloudApiKeyForRequest('openai-compatible', 'openai', 'openai-key', ''),
      '',
    );
  });
  await test('drops stale managed-provider inline keys and never forwards one to Fish', () => {
    assert.equal(sharedCloudApiKeyForRequest('elevenlabs', 'openai', 'openai-key', ''), '');
    assert.equal(sharedCloudApiKeyForRequest('openai', 'fish-audio', 'legacy-key', ''), '');
    assert.equal(sharedCloudApiKeyForRequest('fish-audio', 'fish-audio', 'legacy-key', 'compat-key'), '');
  });

  console.log('isFishS21Model (Fish expression-cue family gate):');
  await test('matches official S2.1 model ids and common separators', () => {
    assert.equal(isFishS21Model('s2.1-pro'), true);
    assert.equal(isFishS21Model('s2.1-pro-free'), true);
    assert.equal(isFishS21Model('S2_1_CUSTOM'), true);
    assert.equal(isFishS21Model('s2-1-pro'), true);
  });
  await test('rejects Fish models outside S2.1 and unrelated custom ids', () => {
    assert.equal(isFishS21Model('s1'), false);
    assert.equal(isFishS21Model('s2-pro'), false);
    assert.equal(isFishS21Model('custom-voice-model'), false);
    assert.equal(isFishS21Model(''), false);
  });
  await test('cue families require both the matching provider and model family', () => {
    assert.equal(cloudExpressionCueFamily('fish-audio', 's2.1-pro'), 'fish-s21');
    assert.equal(cloudExpressionCueFamily('elevenlabs', 'eleven_v3'), 'elevenlabs-v3');
    assert.equal(cloudExpressionCueFamily('elevenlabs', 'eleven_v3_conversational'), 'elevenlabs-v3');
    assert.equal(cloudExpressionCueFamily('elevenlabs', 'eleven_v4'), 'elevenlabs-v3');
    assert.equal(cloudExpressionCueFamily('elevenlabs', 'eleven_v4_turbo'), 'elevenlabs-v3');
    assert.equal(cloudExpressionCueFamily('elevenlabs', 'eleven_flash_v2_5'), null);
    assert.equal(cloudExpressionCueFamily('elevenlabs', 'eleven_v5'), null, 'an unchecked family stays out');
    assert.equal(cloudExpressionCueFamily('elevenlabs', 'eleven_v40'), null);
    assert.equal(cloudExpressionCueFamily('fish-audio', 'eleven_v3_custom'), null);
    assert.equal(cloudExpressionCueFamily('elevenlabs', 's2.1-pro'), null);
    assert.equal(cloudExpressionCueFamily('openai', 'eleven_v3'), null);
  });

  await test('elevenLabsTtsModelIds keeps speech models in provider order and drops the rest', () => {
    assert.deepEqual(elevenLabsTtsModelIds([
      { model_id: 'eleven_v4_turbo', can_do_text_to_speech: true },
      { model_id: 'eleven_english_sts_v2', can_do_text_to_speech: false },
      { model_id: 'eleven_flash_v2_5', can_do_text_to_speech: true },
      { can_do_text_to_speech: true },
    ]), ['eleven_v4_turbo', 'eleven_flash_v2_5']);
    assert.deepEqual(elevenLabsTtsModelIds({ detail: 'unauthorized' }), []);
  });

  console.log('isElevenLabsV3 (model-family gate):');
  await test('matches the v3 family, case- and separator-insensitive', () => {
    assert.equal(isElevenLabsV3('eleven_v3'), true);
    assert.equal(isElevenLabsV3('ELEVEN_V3'), true);
    assert.equal(isElevenLabsV3('eleven-v3'), true);
    assert.equal(isElevenLabsV3('eleven_v3_preview'), true);
  });
  await test('rejects v2 families, non-TTS v3 ids, and junk', () => {
    assert.equal(isElevenLabsV3('eleven_flash_v2_5'), false);
    assert.equal(isElevenLabsV3('eleven_multilingual_v2'), false);
    assert.equal(isElevenLabsV3('eleven_ttv_v3'), false);
    assert.equal(isElevenLabsV3('eleven_v4'), false, 'v4 takes a continuous stability: no snap');
    assert.equal(isElevenLabsV3('eleven_v4_turbo'), false);
    assert.equal(isElevenLabsV3('gpt-4o-mini-tts'), false);
    assert.equal(isElevenLabsV3(''), false);
  });

  console.log('snapV3Stability (eleven_v3 discrete-stability guard):');
  await test('leaves the three allowed rungs untouched', () => {
    assert.equal(snapV3Stability(0), 0);
    assert.equal(snapV3Stability(0.5), 0.5);
    assert.equal(snapV3Stability(1), 1);
  });
  await test('snaps arbitrary values to the nearest rung, ties to 0.5', () => {
    assert.equal(snapV3Stability(0.1), 0);
    assert.equal(snapV3Stability(0.3), 0.5);
    assert.equal(snapV3Stability(0.42), 0.5);
    assert.equal(snapV3Stability(0.9), 1);
    assert.equal(snapV3Stability(0.25), 0.5); // equidistant 0/0.5 -> 0.5
    assert.equal(snapV3Stability(0.75), 0.5); // equidistant 0.5/1 -> 0.5
  });
  await test('non-finite falls back to the Natural default', () => {
    assert.equal(snapV3Stability(NaN), 0.5);
    assert.equal(snapV3Stability(undefined as any), 0.5);
  });

  // Miniature twins of the real agent schemas, so these pin the mechanism without
  // importing modules that carry side effects.
  const pickContract = () => z.object({
    id: z.string().describe('the exact id'),
    reason: z.string(),
    say: z.string().nullable().describe('spoken line or null'),
    transition: z.enum(['normal', 'blend']).nullable().describe('transition'),
  });
  const pickLike = () => modelTolerant(pickContract());
  const SEGMENT_FALLBACK = { kind: '', text: '', sfx: null };
  const segmentLike = (onDiscard?: (field: string, value: unknown) => void) => modelTolerant(z.object({
    reason: z.string(),
    air: z.boolean(),
    segment: z.object({
      kind: z.string(),
      text: z.string(),
      sfx: z.string().nullable(),
    }),
  }), { objectFallbacks: { segment: { ...SEGMENT_FALLBACK } }, onDiscard });

  console.log('modelTolerant / coerceModelPayload (object-level rescue of GLM\'s malformed shapes — the string "null", an omitted key, a double-JSON-encoded object):');
  await test('the string "null" coerces to real null for nullable string and enum fields', () => {
    const parsed: any = pickLike().parse({ id: 'a', reason: 'r', say: 'null', transition: 'null' });
    assert.equal(parsed.say, null);
    assert.equal(parsed.transition, null);
  });
  await test('an omitted nullable key coerces to null (observed: `done` with `say`/`transition` entirely absent)', () => {
    const parsed: any = pickLike().parse({ id: 'a', reason: 'r' });
    assert.deepEqual(parsed, { id: 'a', reason: 'r', say: null, transition: null });
  });
  await test('genuine JSON null and genuinely valid values pass through unchanged', () => {
    const parsed: any = pickLike().parse({ id: 'a', reason: 'r', say: 'a spoken line', transition: null });
    assert.equal(parsed.say, 'a spoken line');
    assert.equal(parsed.transition, null);
    assert.equal((pickLike().parse({ id: 'a', reason: 'r', say: null, transition: 'blend' }) as any).transition, 'blend');
  });
  await test('does not widen validation beyond observed junk — other junk still rejects', () => {
    assert.throws(() => pickLike().parse({ id: 'a', reason: 'r', say: null, transition: 'None' }));
    assert.throws(() => pickLike().parse({ id: 'a', reason: 'r', say: null, transition: 'nonexistent-transition' }));
  });
  await test('a REQUIRED (non-nullable) string field is untouched — an omitted `id`/`reason` still rejects', () => {
    assert.throws(() => pickLike().parse({ say: null, transition: null }));
  });
  await test('does NOT JSON-parse a nullable STRING field — a coincidental JSON-looking answer stays a plain string', () => {
    const parsed: any = pickLike().parse({ id: 'a', reason: 'r', say: '42', transition: null });
    assert.equal(parsed.say, '42');
    assert.equal((pickLike().parse({ id: 'a', reason: 'r', say: 'true', transition: null }) as any).say, 'true');
  });
  await test('a nested object double-encoded as a JSON string parses through, recursing so its own nullable fields are repaired too', () => {
    const parsed: any = segmentLike().parse({
      reason: 'x',
      air: true,
      segment: JSON.stringify({ kind: 'now-playing-dig', sfx: 'null', text: 'a real line' }),
    });
    assert.deepEqual(parsed.segment, { kind: 'now-playing-dig', sfx: null, text: 'a real line' });
  });

  console.log('modelTolerant objectFallbacks (required object field, must never throw) + onDiscard:');
  await test('a genuinely valid segment passes through unchanged', () => {
    const parsed: any = segmentLike().parse({ reason: 'r', air: true, segment: { kind: 'weather', text: 'hi', sfx: null } });
    assert.deepEqual(parsed.segment, { kind: 'weather', text: 'hi', sfx: null });
  });
  await test('a missing segment key falls back to the placeholder instead of throwing — and does NOT report a discard (the model said nothing)', () => {
    const discards: any[] = [];
    const parsed: any = segmentLike((f, v) => discards.push([f, v])).parse({ reason: 'nothing fresh to say', air: false });
    assert.deepEqual(parsed.segment, SEGMENT_FALLBACK);
    assert.deepEqual(discards, []);
  });
  await test('the string "null" falls back to the placeholder, no discard reported', () => {
    const discards: any[] = [];
    const parsed: any = segmentLike((f, v) => discards.push([f, v])).parse({ reason: 'r', air: false, segment: 'null' });
    assert.deepEqual(parsed.segment, SEGMENT_FALLBACK);
    assert.deepEqual(discards, []);
  });
  await test('unparseable garbage falls back to the placeholder AND reports the discard (content was thrown away)', () => {
    const discards: any[] = [];
    const parsed: any = segmentLike((f, v) => discards.push([f, v])).parse({ reason: 'r', air: true, segment: 'not json at all' });
    assert.deepEqual(parsed.segment, SEGMENT_FALLBACK);
    assert.deepEqual(discards, [['segment', 'not json at all']]);
  });
  await test('a partially-valid segment (one bad field) falls back and reports the discard', () => {
    const discards: any[] = [];
    const parsed: any = segmentLike((f, v) => discards.push([f, v])).parse({ reason: 'r', air: true, segment: { kind: 'weather', text: 42, sfx: null } });
    assert.deepEqual(parsed.segment, SEGMENT_FALLBACK);
    assert.equal(discards.length, 1);
  });

  console.log('modelTolerant wire schema (the regression that motivated object-level placement — AI SDK renders tool inputSchemas with io:\'input\', where a per-field preprocess silently drops the field from `required`):');
  await test('every field stays in `required` under io:\'input\' — identical to the plain object schema', () => {
    const rendered: any = z.toJSONSchema(pickLike(), { target: 'draft-7', io: 'input' });
    assert.deepEqual(rendered.required.sort(), ['id', 'reason', 'say', 'transition']);
    // Zod may encode nullable strings as a type array or an anyOf. The wrapper
    // must preserve the complete plain schema, including nulls and descriptions.
    assert.deepEqual(rendered.properties.transition.anyOf[0].enum, ['normal', 'blend']);
    // Field descriptions still travel (they are the model's primary coaching channel).
    assert.equal(rendered.properties.id.description, 'the exact id');
    assert.deepEqual(rendered, z.toJSONSchema(pickContract(), { target: 'draft-7', io: 'input' }));
  });
  await test('objectFallbacks does not leak a visible "default" into the schema (a field-level .catch() would)', () => {
    const rendered: any = z.toJSONSchema(segmentLike(), { target: 'draft-7', io: 'input' });
    assert.deepEqual(rendered.required.sort(), ['air', 'reason', 'segment']);
    assert.equal(JSON.stringify(rendered).includes('"default"'), false);
    assert.deepEqual(rendered.properties.segment.required.sort(), ['kind', 'sfx', 'text']);
  });

  console.log('schemaHint (JSON Schema embedded in djObject\'s free-text recovery prompt):');
  await test('renders required keys for a flat object schema', () => {
    const schema = z.object({ id: z.string(), reason: z.string(), say: z.string().nullable() });
    const hint = schemaHint(schema);
    assert.equal(typeof hint, 'string');
    const parsed = JSON.parse(hint as string);
    assert.deepEqual(parsed.required.sort(), ['id', 'reason', 'say']);
  });
  await test('never throws on a schema it cannot render — returns null instead', () => {
    // z.custom with no shape metadata is the sharpest edge toJSONSchema can hit.
    const schema = z.custom(() => true);
    assert.doesNotThrow(() => schemaHint(schema as any));
  });
  await test('strips verbose .describe() text so the recovery prompt stays lean', () => {
    const longDescription = 'x'.repeat(500);
    const schema = z.object({
      id: z.string().describe('the exact id'),
      transition: z.enum(['normal', 'blend']).nullable().describe(longDescription),
    });
    const hint = schemaHint(schema) as string;
    // The structure (keys, types, required-ness) must survive...
    const parsed = JSON.parse(hint);
    assert.ok(parsed.properties.id);
    assert.ok(parsed.properties.transition);
    assert.deepEqual(parsed.required.sort(), ['id', 'transition']);
    // ...but none of the description prose, at any nesting depth, does.
    assert.equal(hint.includes(longDescription), false);
    assert.equal(hint.includes('the exact id'), false);
    assert.equal(hint.includes('"description"'), false);
  });

  console.log('clipText (soft length caps for model free-text):');
  await test('clips over-length text on a word boundary', () => {
    const s = 'one two three four five six seven eight nine ten';
    const out = clipText(s, 20) as string;
    assert.ok(out.length <= 20, `len ${out.length} <= 20`);
    assert.equal(out, 'one two three four', 'trimmed to a whole word, no dangling partial');
  });
  await test('passes through text at or under the cap untouched', () => {
    assert.equal(clipText('short', 20), 'short');
    assert.equal(clipText('exactly-twenty-chars', 20), 'exactly-twenty-chars');
  });
  await test('hard-cuts when no early word boundary exists (one very long token)', () => {
    const out = clipText('x'.repeat(50), 20) as string;
    assert.equal(out.length, 20, 'a single long token still gets capped');
  });
  await test('leaves non-strings for the schema to reject', () => {
    assert.equal(clipText(undefined, 20), undefined);
    assert.equal(clipText(42, 20), 42);
    assert.equal(clipText(null, 20), null);
  });

  console.log('soulBrief (persona souls inlined where they are NOT the speaking seat):');
  await test('passes a within-cap soul through untouched — the common case stays byte-identical', () => {
    const soul = 'warm and dry, never corny, favours one good image over a list';
    assert.equal(soulBrief(soul), soul);
  });
  await test('clamps a full-length soul well under the 2000-char settings cap', () => {
    // A soul written up to SOUL_MAX is a character document; the cast blocks
    // and the per-line TTS hint must not carry all of it.
    const out = soulBrief('character detail '.repeat(140).trim()); // ~2000 chars
    assert.ok(out.length <= SOUL_BRIEF_MAX + 1, `len ${out.length} <= ${SOUL_BRIEF_MAX}+ellipsis`);
    assert.ok(out.endsWith('…'), 'abridged sketches are marked as abridged');
  });
  await test('collapses newlines so a multi-line soul cannot break a cast bullet', () => {
    const out = soulBrief('line one\nline two\n\nline three');
    assert.equal(out.includes('\n'), false);
    assert.equal(out, 'line one line two line three');
  });
  await test('never leaves a dangling separator before the ellipsis', () => {
    const out = soulBrief('alpha, bravo, charlie, delta,   echo', 14);
    assert.equal(/[,;:.\s]…$/.test(out), false, `got ${JSON.stringify(out)}`);
    assert.ok(out.endsWith('…'));
  });
  await test('coerces empty/absent souls to "" so callers can fall back to "no notes"', () => {
    assert.equal(soulBrief(undefined), '');
    assert.equal(soulBrief(null), '');
    assert.equal(soulBrief('   '), '');
  });

  console.log('programme planSchema (the 207-char angle regression — a soft cap, clipped not rejected):');
  await test('clips an over-length angle/topic instead of throwing away the whole plan', () => {
    const overLongAngle = 'contractual malice '.repeat(20).trim(); // ~380 chars
    const overLongTopic = 'read the memo aloud '.repeat(20).trim();
    const plan: any = planSchema(1).parse({
      angle: overLongAngle,
      introNote: 'set the tone',
      features: [{ topic: overLongTopic, kind: 'memo-from-upstairs' }],
      outroNote: 'walk out',
    });
    assert.ok(plan.angle.length <= 200, `angle clipped to <=200 (was ${overLongAngle.length})`);
    assert.ok(plan.features[0].topic.length <= 240, 'topic clipped to <=240');
    assert.equal(plan.features[0].kind, 'memo-from-upstairs', 'the rest of the plan survives intact');
  });
  await test('leaves a within-cap plan untouched', () => {
    const plan: any = planSchema(1).parse({
      angle: 'a tight editorial line',
      introNote: 'open warm',
      features: [{ topic: 'the b-side story', kind: null }],
      outroNote: 'sign off',
    });
    assert.equal(plan.angle, 'a tight editorial line');
    assert.equal(plan.features[0].kind, null);
  });
  await test('wire schema keeps the full `required` array under io:\'input\' — clip stays object-level, never per-field', () => {
    const rendered: any = z.toJSONSchema(planSchema(1), { target: 'draft-7', io: 'input' });
    assert.deepEqual(rendered.required.sort(), ['angle', 'features', 'introNote', 'outroNote']);
    assert.deepEqual(rendered.properties.features.items.required.sort(), ['kind', 'topic']);
    // maxLength is still advertised to the model — the cap is a nudge, kept.
    assert.equal(rendered.properties.angle.maxLength, 200);
  });
}

await main();
