// The cross-call hold (llm/internal/core/hold.ts, subwave-brain issue #30): a
// target that refused (a spent DJ Brain cap, a rejected key) or keeps failing
// is not called again until its hold expires, then gets exactly one probe.
// Real settings, legs and failover; only the provider boundary is a callback.
// No network traffic.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-llm-hold-'));
process.env.STATE_DIR = stateRoot;

const store = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
const { withFailover, resetFailoverStickyForTest } = await import('../src/llm/internal/core/failover.js');
const hold = await import('../src/llm/internal/core/hold.js');
const { isModelQuota } = await import('../src/llm/internal/core/pure.js');
type QuotaErr = Parameters<typeof isModelQuota>[0];
const { withPermanentNotRetryable } = await import('../src/llm/internal/core/generation.js');
const { holdsSnapshot } = await import('../src/llm/log.js');
const { recentCalls } = await import('../src/llm/internal/telemetry/log.js');

const brain = { provider: 'openai-compatible', model: 'dj-brain', baseUrl: 'https://brain.example.com/v1' };
const backup = { enabled: true, provider: 'ollama', model: 'llama3.1:8b', baseUrl: 'http://127.0.0.1:11434' };
const failExtra = (err: Error) => ({ diagnostic: err.message });

// What the AI SDK throws for the brain's refusals and outages.
const capped = () => Object.assign(new Error('Monthly token budget reached (150,000,000/150,000,000).'), {
  statusCode: 429, isRetryable: true, responseHeaders: { 'retry-after': '1296000' },
  responseBody: JSON.stringify({ error: { message: 'Monthly token budget reached', type: 'rate_limit', code: 'monthly_cap' } }),
});
const unavailable = () => Object.assign(new Error('DJ Brain is temporarily unavailable. Try again in a moment.'), {
  statusCode: 503, isRetryable: true, responseHeaders: { 'retry-after': '30' },
});

async function configure(llm: Record<string, unknown>) {
  writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm }));
  store.setCache(null);
  await settings.load();
  recentCalls.length = 0;
}

async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
}

// Counts the attempts that would have reached each provider.
let attempts: Record<string, number> = {};
const call = (primary: (() => Error) | null) => quietly(() =>
  withFailover('hold-test', failExtra, async (leg) => {
    attempts[leg.label] = (attempts[leg.label] || 0) + 1;
    if (leg.label.startsWith('openai-compatible')) {
      if (primary) throw primary();
      return { value: 'brain', via: 'test' };
    }
    return { value: 'backup', via: 'test' };
  }));

// Runs `fn` with Date.now() moved forward by `ms`.
async function later<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => real() + ms;
  try { return await fn(); } finally { Date.now = real; }
}

beforeEach(() => {
  resetFailoverStickyForTest();
  attempts = {};
});
after(() => {
  resetFailoverStickyForTest();
  recentCalls.length = 0;
});

test('a capped key is called once, then held without a request', async () => {
  await configure(brain);
  await assert.rejects(call(capped), /Monthly token budget/);
  for (let i = 0; i < 5; i++) await assert.rejects(call(capped), (e: any) => hold.isHoldError(e));
  assert.equal(attempts['openai-compatible:dj-brain'], 1, 'held calls never reach the provider');

  const [h] = holdsSnapshot();
  assert.equal(h.kind, 'refused');
  assert.equal(h.heldCalls, 5);
  // The brain says the 1st of next month; the hold probes hourly instead.
  const waitMs = h.retryAt - Date.now();
  assert.ok(waitMs > 59 * 60_000 && waitMs <= 60 * 60_000, `hourly probe, got ${waitMs}ms`);
});

test('an expired hold lets exactly one probe through; its success clears the hold', async () => {
  await configure(brain);
  await assert.rejects(call(capped));
  // An hour later: the first call is the probe, and while it runs others wait.
  await later(hold.PROBE_EVERY_MS + 1000, async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const probe = quietly(() => withFailover('hold-test', failExtra, async (leg) => {
      attempts[leg.label] = (attempts[leg.label] || 0) + 1;
      await gate;
      return { value: 'brain', via: 'test' };
    }));
    await assert.rejects(call(null), (e: any) => hold.isHoldError(e), 'a second caller waits for the probe');
    release();
    assert.equal(await probe, 'brain');
    assert.equal(await call(null), 'brain', 'the cap lifted (an upgrade): calls resume');
  });
  assert.deepEqual(holdsSnapshot(), []);
});

test('outages back off from the second failed call, honouring a longer Retry-After', async () => {
  await configure(brain);
  await assert.rejects(call(unavailable), /temporarily unavailable/);
  assert.deepEqual(holdsSnapshot(), [], 'one failed call is a blip');
  await assert.rejects(call(unavailable), /temporarily unavailable/);
  const [h] = holdsSnapshot();
  assert.equal(h.kind, 'failing');
  const waitMs = h.retryAt - Date.now();
  assert.ok(waitMs >= 29_000 && waitMs <= 36_000, `30 s (Retry-After) to 36 s (jittered base), got ${waitMs}ms`);
  await assert.rejects(call(unavailable), (e: any) => hold.isHoldError(e));
  assert.equal(attempts['openai-compatible:dj-brain'], 2);
});

test('a held primary hands calls to a configured backup without calling the primary', async () => {
  await configure({ ...brain, fallback: backup });
  assert.equal(await call(capped), 'backup', 'the refusal fails over as before');
  assert.equal(await call(capped), 'backup');
  assert.equal(await call(capped), 'backup');
  assert.equal(attempts['openai-compatible:dj-brain'], 1, 'the capped primary is not asked again');
  assert.equal(attempts['ollama:llama3.1:8b'], 3);
});

test('a different model in Settings starts clean from its own refusal', async () => {
  const retired = () => Object.assign(new Error('The model `dj-brain` has been deprecated'), { statusCode: 404 });
  await configure(brain);
  await assert.rejects(call(retired));
  await assert.rejects(call(retired), (e: any) => hold.isHoldError(e));
  await configure({ ...brain, model: 'dj-brain-2' });
  assert.equal(await call(null), 'brain');
});

test('a spent cap belongs to the key: another model on it waits, a new key starts clean', async () => {
  // A cap, a quota or a rejected key is the host's (hold.ts failureScope):
  // every model the key reaches, a per-call model included, is refused alike.
  await configure({ ...brain, keys: { 'openai-compatible': 'key-1' } });
  await assert.rejects(call(capped));
  await configure({ ...brain, model: 'dj-brain-2', keys: { 'openai-compatible': 'key-1' } });
  await assert.rejects(call(null), (e: any) => hold.isHoldError(e), 'the same key on another model');
  await configure({ ...brain, model: 'dj-brain-2', keys: { 'openai-compatible': 'key-2' } });
  assert.equal(await call(null), 'brain');
});

test('pinned calls are held too', async () => {
  await configure(brain);
  await assert.rejects(call(capped));
  await assert.rejects(quietly(() => withFailover('hold-test', failExtra, async () => ({ value: 'x', via: 'test' }), 'primary')),
    (e: any) => hold.isHoldError(e));
});

test('an operator press goes through a hold, claims no probe, and its success lifts the hold', async () => {
  await configure(brain);
  await assert.rejects(call(capped));
  await assert.rejects(call(null), (e: any) => hold.isHoldError(e));
  // Within the hour: an automatic call waits, a press goes through.
  assert.equal(await hold.withHoldBypass(() => call(null)), 'brain', 'the plan was upgraded on the same key');
  assert.deepEqual(holdsSnapshot(), [], 'the press lifted the hold');
  assert.equal(await call(null), 'brain', 'automatic calls resume');
});

test('an operator press that is refused again keeps the hold', async () => {
  await configure(brain);
  await assert.rejects(call(capped));
  await assert.rejects(hold.withHoldBypass(() => call(capped)), /Monthly token budget/);
  assert.equal(attempts['openai-compatible:dj-brain'], 2);
  await assert.rejects(call(null), (e: any) => hold.isHoldError(e), 'still paused for automatic calls');
});

test('work a press leaves running does not keep its bypass', async () => {
  await configure(brain);
  await assert.rejects(call(capped));
  let leftRunning!: Promise<unknown>;
  await hold.withHoldBypass(async () => {
    leftRunning = new Promise((r) => setTimeout(r, 5)).then(() => call(null));
  });
  await assert.rejects(leftRunning, (e: any) => hold.isHoldError(e));
});

test('a probe answered with an error the hold does not read lifts the hold', async () => {
  await configure(brain);
  await assert.rejects(call(capped));
  const badRequest = () => Object.assign(new Error('Bad request'), { statusCode: 400 });
  await later(hold.PROBE_EVERY_MS + 1000, async () => {
    await assert.rejects(call(badRequest), /Bad request/);
    assert.deepEqual(holdsSnapshot(), [], 'the brain answered: it is up and no longer refusing');
    assert.equal(await call(null), 'brain');
  });
});

test('a probe that never reached the provider frees the probe slot at once', async () => {
  await configure(brain);
  await assert.rejects(call(capped));
  const deadline = () => Object.assign(new Error('agent deadline'), { name: 'AgentDeadlineError' });
  await later(hold.PROBE_EVERY_MS + 1000, async () => {
    await assert.rejects(call(deadline), /agent deadline/);
    assert.equal(holdsSnapshot().length, 1, 'still held: nothing was learned');
    assert.equal(await call(null), 'brain', 'the next caller is the probe, not turned away for two minutes');
  });
});

test('provider timeouts never start a hold', async () => {
  await configure(brain);
  const timeout = () => Object.assign(new Error('Provider generation exceeded 45000ms'), { code: 'PROVIDER_REQUEST_TIMEOUT' });
  for (let i = 0; i < 3; i++) await assert.rejects(call(timeout), /exceeded/);
  assert.deepEqual(holdsSnapshot(), [], 'a slow call says as much about the call as the target');
  assert.equal(attempts['openai-compatible:dj-brain'], 3);
});

test('classifyFailure and holdMs', () => {
  assert.equal(hold.classifyFailure(capped()), 'refused');
  assert.equal(hold.classifyFailure(Object.assign(new Error('Invalid or inactive key'), { statusCode: 401 })), 'refused');
  assert.equal(hold.classifyFailure(unavailable()), 'failing');
  assert.equal(hold.classifyFailure(Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })), 'failing');
  assert.equal(hold.classifyFailure(Object.assign(new Error('x'), { name: 'AgentDeadlineError' })), null, 'our own deadline says nothing about the provider');
  assert.equal(hold.classifyFailure(new SyntaxError('Unexpected token')), null);
  assert.equal(hold.classifyFailure(Object.assign(new Error('x'), { code: 'PROVIDER_REQUEST_TIMEOUT' })), null);
  assert.equal(hold.classifyFailure(new hold.HoldError('t', 'refused', 0, 'r')), null);

  const mid = () => 0.5;
  assert.equal(hold.holdMs('refused', 1, null), hold.PROBE_EVERY_MS);
  assert.equal(hold.holdMs('refused', 1, 5_000), 5_000, 'a sooner reset is honoured');
  assert.equal(hold.holdMs('refused', 1, 30 * 86_400_000), hold.PROBE_EVERY_MS);
  assert.equal(hold.holdMs('failing', 2, null, mid), 30_000);
  assert.equal(hold.holdMs('failing', 3, null, mid), 60_000);
  assert.equal(hold.holdMs('failing', 20, null, mid), hold.FAILING_MAX_MS);
  assert.equal(hold.holdMs('failing', 2, 120_000, mid), 120_000);
  assert.equal(hold.holdMs('failing', 2, 86_400_000, mid), 3_600_000, 'Retry-After is capped at an hour');

  // Whose failure it is: the host's, or one model's on it (per-call models).
  assert.equal(hold.failureScope(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:11434'), { code: 'ECONNREFUSED' })), 'host');
  assert.equal(hold.failureScope(Object.assign(new Error('Unauthorized'), { statusCode: 401 })), 'host');
  assert.equal(hold.failureScope(capped()), 'host', 'a monthly cap is the key\'s');
  assert.equal(hold.failureScope(Object.assign(new Error('You exceeded your current quota, please check your plan and billing details'), { statusCode: 429 })), 'host');
  assert.equal(hold.failureScope(Object.assign(new Error('You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 50, model: gemini-2.5-pro'), { statusCode: 429 })), 'model', 'a quota naming its model is that model\'s');
  assert.equal(hold.failureScope(Object.assign(new Error('model "x" not found, try pulling it first'), { statusCode: 404 })), 'model');
  assert.equal(hold.failureScope(unavailable()), 'model');
  // A 403 is the key's only with auth wording; otherwise it is the model's or
  // the request's (moderation, a region-locked or gated model).
  assert.equal(hold.failureScope(Object.assign(new Error('Your chosen model requires moderation and your input was flagged'), { statusCode: 403 })), 'model', 'a moderation flag');
  assert.equal(hold.failureScope(Object.assign(new Error('This model is not available in your region.'), { statusCode: 403 })), 'model', 'a region-locked model');
  assert.equal(hold.failureScope(Object.assign(new Error('Your organization must be verified to use the model `o3`.'), { statusCode: 403 })), 'model', 'a gated model');
  assert.equal(hold.failureScope(Object.assign(new Error('API key not valid. Please pass a valid API key.'), { statusCode: 403 })), 'host', 'a 403 that names the key');
  assert.equal(hold.failureScope(Object.assign(new Error('Payment Required'), { statusCode: 402 })), 'host');
  // Money is the account's even when the message names a model.
  const credits = Object.assign(new Error('Insufficient credits for model: openai/gpt-5. Add more credits to continue.'), { statusCode: 402 });
  assert.equal(isModelQuota(credits as QuotaErr), false);
  assert.equal(hold.failureScope(credits), 'host', 'a 402 naming a model is the account\'s');
  const balance = Object.assign(new Error('Quota exceeded: insufficient balance (model: deepseek-chat)'), { statusCode: 429 });
  assert.equal(isModelQuota(balance as QuotaErr), false);
  assert.equal(hold.failureScope(balance), 'host', 'a balance refusal naming a model is the account\'s');
  const gemini = Object.assign(new Error('You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 50, model: gemini-2.5-pro'), { statusCode: 429 });
  assert.equal(isModelQuota(gemini as QuotaErr), true, 'Gemini\'s per-model free tier, billing wording and all');
  assert.equal(hold.failureScope(gemini), 'model');
  const t = hold.holdTarget('ollama', 'ollama:a', 'http://h:11434', '');
  assert.equal(t.host, hold.holdTarget('ollama', 'ollama:b', 'http://h:11434', '').host, 'two models on one host share its key');
  assert.notEqual(t.model, hold.holdTarget('ollama', 'ollama:b', 'http://h:11434', '').model);
  assert.notEqual(t.host, hold.holdTarget('ollama', 'ollama:a', 'http://other:11434', '').host);

  assert.notEqual(hold.holdKey('a', 'u', 'key-1'), hold.holdKey('a', 'u', 'key-2'));
  assert.ok(!hold.holdKey('a', 'u', 'secret-key').includes('secret'), 'the key itself is never kept');
});

test('the SDK does not sleep on a Retry-After past the same-leg budget', () => {
  const long = withPermanentNotRetryable(unavailable()) as any;
  assert.equal(long.isRetryable, false, '30 s: give up on the leg now');
  const short = withPermanentNotRetryable(Object.assign(new Error('busy'), { statusCode: 503, isRetryable: true, responseHeaders: { 'retry-after': '2' } })) as any;
  assert.equal(short.isRetryable, true, 'a short wait keeps the SDK retry');
});

test('calls that were in flight when a hold began do not lengthen it', () => {
  hold.resetHoldsForTest();
  const log = console.log;
  console.log = () => {};
  try {
    const now = Date.now();
    const busy = (retryAfter?: string) => Object.assign(new Error('Too many requests'), {
      statusCode: 429, responseHeaders: retryAfter ? { 'retry-after': retryAfter } : {},
    });
    // Eight sent together all fail: one pause of about 30 s, not 15 minutes.
    for (let i = 0; i < 8; i++) hold.noteFailure('k', 'x:y', busy(), now + i);
    let [h] = hold.holdsSnapshot(now + 10);
    assert.equal(h.failures, 2);
    assert.ok(h.retryAt - now <= 36_001, `${h.retryAt - now} ms`);
    // A longer Retry-After among them still counts.
    hold.noteFailure('k', 'x:y', busy('120'), now + 20);
    [h] = hold.holdsSnapshot(now + 30);
    assert.equal(h.retryAt, now + 20 + 120_000);
    // The probe after it fails: that is a new failure, and the hold grows.
    const later = h.retryAt + 1;
    hold.checkHold('k', later);
    hold.noteFailure('k', 'x:y', busy(), later + 5);
    [h] = hold.holdsSnapshot(later + 10);
    assert.equal(h.failures, 3);
    assert.ok(h.retryAt - later >= 48_000);
  } finally {
    console.log = log;
    hold.resetHoldsForTest();
  }
});
