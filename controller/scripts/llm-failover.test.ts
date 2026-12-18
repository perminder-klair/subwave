// Exercise real leg selection/settings/telemetry, with generation callbacks
// replacing only the provider boundary. No provider traffic or credentials.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createTempDir } from './test-utils/temp-dir.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-llm-failover-'));
process.env.STATE_DIR = stateRoot;

const store = await import('../src/settings/store.js');
const settings = await import('../src/settings.js');
const { withFailover, resetFailoverStickyForTest, failoverRoutingSnapshot } = await import('../src/llm/internal/core/failover.js');
// Each test starts with no cross-call holds (core/hold.ts): a leg an earlier
// test left refused (a retired model) would otherwise be paused here.
const { resetHoldsForTest } = await import('../src/llm/internal/core/hold.js');
const { withTransientRetry } = await import('../src/llm/internal/core/retry.js');
const { recentCalls } = await import('../src/llm/internal/telemetry/log.js');
const primaryLabel = 'ollama:qwen3.5:397b';
const backupLabel = 'ollama:llama3.1:8b';
const fallback = { enabled: true, provider: 'ollama', model: 'llama3.1:8b', baseUrl: 'http://127.0.0.1:11434' };

async function configure(backup: Record<string, unknown> = fallback) {
  writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm: {
    provider: 'ollama', model: 'qwen3.5:397b', baseUrl: 'http://127.0.0.1:11434', fallback: backup,
  } }));
  store.setCache(null);
  await settings.load();
  recentCalls.length = 0;
  resetHoldsForTest();
}

function retired() {
  return Object.assign(new Error('model qwen3.5 has been retired'), {
    statusCode: 503, data: { error: { code: 'model_terminated' } }, __via: 'test-primary',
  });
}

const failExtra = (err: Error) => ({ diagnostic: err.message });

after(() => {
  recentCalls.length = 0;
});

test('a permanent primary failure returns the backup result without controller retries and records both legs', async () => {
  await configure();
  const error = retired();
  // Permanent reason must win even when the provider also says overloaded.
  error.message += ' (upstream overloaded, retry later)';
  const attempts: string[] = [];
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(' '));
  try {
    const result = await withFailover('retirement-test', failExtra, (leg) => withTransientRetry('retirement-test', async () => {
      attempts.push(leg.label);
      if (leg.label === primaryLabel) throw error;
      return { value: 'backup speech', via: 'test-backup', usage: { input: 2, output: 3, total: 5 }, extra: { response: 'backup speech' } };
    }));
    assert.equal(result, 'backup speech');
    assert.deepEqual(attempts, [primaryLabel, backupLabel]);
    assert.ok(logs.some((line) => line.includes('model unavailable (503) — failing over')));
    assert.ok(!logs.some((line) => line.includes('retrying in')));
    assert.equal(recentCalls.length, 2);
    const [success, failure] = recentCalls;
    assert.equal(failure.ok, false);
    assert.equal(failure.model, primaryLabel);
    assert.equal(failure.via, `test-primary:failover→${backupLabel}`);
    assert.equal(failure.error, error.message);
    assert.equal(failure.diagnostic, error.message);
    assert.equal(success.ok, true);
    assert.equal(success.model, backupLabel);
    assert.equal(success.via, 'test-backup');
    assert.equal(success.response, 'backup speech');
    assert.deepEqual(success.usage, { input: 2, output: 3, total: 5 });
  } finally {
    console.log = originalLog;
  }
});

for (const [name, backup] of [
  ['disabled', { ...fallback, enabled: false }],
  ['unusable', { enabled: true, provider: 'openai-compatible', model: 'missing', baseUrl: '' }],
] as const) {
  test(`${name} fallback preserves the original primary error`, async () => {
    await configure(backup);
    const error = retired();
    const attempts: string[] = [];
    await assert.rejects(withFailover('no-backup-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      throw error;
    }), (err) => err === error);
    assert.deepEqual(attempts, [primaryLabel]);
    assert.equal(recentCalls.length, 1);
    assert.equal(recentCalls[0].via, 'test-primary');
    assert.equal(recentCalls[0].model, primaryLabel);
    assert.equal(recentCalls[0].ok, false);
  });
}

for (const pin of ['primary', 'fallback'] as const) {
  test(`pinned ${pin} never switches legs on a permanent model failure`, async () => {
    await configure();
    const error = retired();
    const attempts: string[] = [];
    const label = pin === 'primary' ? primaryLabel : backupLabel;
    await assert.rejects(withFailover('pinned-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      throw error;
    }, pin), (err) => err === error);
    assert.deepEqual(attempts, [label]);
    assert.equal(recentCalls.length, 1);
    assert.equal(recentCalls[0].model, label);
    assert.equal(recentCalls[0].via, 'test-primary:pinned');
  });
}

test('a failed backup propagates its own error and does not return to the primary', async () => {
  await configure();
  const primaryError = retired();
  const backupError = Object.assign(new Error('model llama3.1:8b not found'), { __via: 'test-backup' });
  const attempts: string[] = [];
  await assert.rejects(withFailover('failed-backup-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    throw leg.label === primaryLabel ? primaryError : backupError;
  }), (err) => err === backupError);
  assert.deepEqual(attempts, [primaryLabel, backupLabel]);
  assert.equal(recentCalls.length, 2);
  assert.deepEqual(recentCalls.map((call) => [call.model, call.ok, call.error]), [
    [backupLabel, false, backupError.message], [primaryLabel, false, primaryError.message],
  ]);
  assert.equal(recentCalls[0].via, 'test-backup');
});

test('an unrelated removed endpoint does not select an otherwise healthy backup', async () => {
  await configure();
  const error = new Error('The requested API endpoint has been removed');
  const attempts: string[] = [];
  await assert.rejects(withFailover('endpoint-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    if (leg.label === primaryLabel) throw error;
    return { value: 'must not use backup', via: 'test-backup' };
  }), (err) => err === error);
  assert.deepEqual(attempts, [primaryLabel]);
  assert.equal(recentCalls.length, 1);
  assert.equal(recentCalls[0].model, primaryLabel);
});

// ── D5: a 5xx that survived same-leg retries fails over, and a down primary is remembered ──

const bare500 = () => Object.assign(new Error('Internal Server Error'), { statusCode: 500, __via: 'test-primary' });
const refused = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED', __via: 'test-primary' });

after(() => resetFailoverStickyForTest());

test('a bare 500 with no wording fails over to the backup (the locca model-off case)', async () => {
  resetFailoverStickyForTest();
  await configure();
  const error = bare500();
  const attempts: string[] = [];
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(' '));
  try {
    const result = await withFailover('exhausted-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      if (leg.label === primaryLabel) throw error;
      return { value: 'backup speech', via: 'test-backup' };
    });
    assert.equal(result, 'backup speech');
    assert.deepEqual(attempts, [primaryLabel, backupLabel]);
    assert.ok(logs.some((line) => line.includes('cannot serve (5xx after retries) (500) — failing over')));
    // The primary is marked down: the very next call must not re-try it.
    const second: string[] = [];
    await withFailover('exhausted-test', failExtra, async (leg) => {
      second.push(leg.label);
      return { value: 'still backup', via: 'test-backup' };
    });
    assert.deepEqual(second, [backupLabel]);
  } finally {
    console.log = originalLog;
    resetFailoverStickyForTest();
  }
});

test('a refused host fails over at once and the sticky window routes the next call straight to the backup', async () => {
  resetFailoverStickyForTest();
  await configure();
  const error = refused();
  const attempts: string[] = [];
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(' '));
  try {
    const result = await withFailover('refused-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      if (leg.label === primaryLabel) throw error;
      return { value: 'backup speech', via: 'test-backup' };
    });
    assert.equal(result, 'backup speech');
    assert.deepEqual(attempts, [primaryLabel, backupLabel]);
    assert.ok(logs.some((line) => line.includes('unreachable (ECONNREFUSED) — failing over')));
    const second: string[] = [];
    await withFailover('refused-test', failExtra, async (leg) => {
      second.push(leg.label);
      return { value: 'still backup', via: 'test-backup' };
    });
    assert.deepEqual(second, [backupLabel]);
    assert.ok(logs.some((line) => line.includes('marked down — using')));
  } finally {
    console.log = originalLog;
    resetFailoverStickyForTest();
  }
});

test('a sticky window with no configured backup still lets the primary be tried', async () => {
  resetFailoverStickyForTest();
  await configure({ ...fallback, enabled: false });
  const error = refused();
  const attempts: string[] = [];
  for (let i = 0; i < 2; i++) {
    await assert.rejects(withFailover('no-backup-sticky-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      throw error;
    }), (err) => err === error);
  }
  assert.deepEqual(attempts, [primaryLabel, primaryLabel], 'nowhere to route — the primary keeps getting its try');
  resetFailoverStickyForTest();
});

test('the sticky window expires and the primary is tried again', async () => {
  resetFailoverStickyForTest(50); // 50 ms window for this test
  await configure();
  const error = refused();
  let primaryAttempts = 0;
  const result = await withFailover('expiry-test', failExtra, async (leg) => {
    if (leg.label === primaryLabel) { primaryAttempts++; throw error; }
    return { value: 'backup speech', via: 'test-backup' };
  });
  assert.equal(result, 'backup speech');
  await new Promise((r) => setTimeout(r, 80));
  const second = await withFailover('expiry-test', failExtra, async (leg) => {
    if (leg.label === primaryLabel) { primaryAttempts++; throw error; }
    return { value: 'backup again', via: 'test-backup' };
  });
  assert.equal(second, 'backup again');
  assert.equal(primaryAttempts, 2, 'after expiry the primary is re-tried and fails over again');
  resetFailoverStickyForTest(); // restore the production default
});

test('pinned calls ignore the sticky window (an explicit leg choice)', async () => {
  resetFailoverStickyForTest();
  await configure();
  const error = refused();
  // Establish the sticky state through a normal failover…
  await withFailover('pin-sticky-test', failExtra, async (leg) => {
    if (leg.label === primaryLabel) throw error;
    return { value: 'backup', via: 'test-backup' };
  });
  // …then a pinned-primary call must still hit the primary.
  const attempts: string[] = [];
  await assert.rejects(withFailover('pin-sticky-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    throw error;
  }, 'primary'), (err) => err === error);
  assert.deepEqual(attempts, [primaryLabel]);
  resetFailoverStickyForTest();
});

test('a refused host skips same-leg retries so failover decides at once', async () => {
  await configure();
  const error = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' });
  let calls = 0;
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(' '));
  try {
    const result = await withFailover('refused-retry-test', failExtra, (leg) => withTransientRetry('refused-retry-test', async () => {
      if (leg.label === primaryLabel) { calls++; throw error; }
      return { value: 'backup', via: 'test-backup' };
    }));
    assert.equal(result, 'backup');
    assert.equal(calls, 1, 'no backoff against a dead port');
    assert.ok(!logs.some((line) => line.includes('retrying in')));
  } finally {
    console.log = originalLog;
  }
});

test('a temporary failure (EAI_AGAIN) still gets its same-leg retries', async () => {
  await configure();
  const error = Object.assign(new Error('getaddrinfo EAI_AGAIN locca'), { code: 'EAI_AGAIN' });
  let calls = 0;
  await assert.rejects(withTransientRetry('again-retry-test', async () => { calls++; throw error; }), (err) => err === error);
  assert.equal(calls, 3, 'EAI_AGAIN can clear in a second — the retries are worth it');
});


// ── D5 review: what may and may not start the sticky window ──

const { ProviderRequestTimeoutError } = await import('../src/llm/internal/core/generation.js');
const { generateText } = await import('ai');
const http = await import('node:http');

// The sticky window is observed through the failover routing record: retryPrimaryAt is
// set exactly while the window holds.
const windowLeftMs = (): number | null => {
  const at = failoverRoutingSnapshot()?.retryPrimaryAt;
  return typeof at === 'number' ? at - Date.now() : null;
};

function agentDeadline() {
  const err = new Error('djAgentPick main run — deadline 45000ms exceeded');
  err.name = 'AgentDeadlineError';
  return err;
}

test('a 400 whose message mentions 500 is a bad request: no failover, primary not marked down', async () => {
  resetFailoverStickyForTest();
  await configure();
  const error = Object.assign(new Error('max_tokens must be at most 500'), { statusCode: 400, __via: 'test-primary' });
  const attempts: string[] = [];
  await assert.rejects(withFailover('bad-request-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    throw error;
  }), (err) => err === error);
  await withFailover('bad-request-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    return { value: 'primary fine', via: 'test-primary' };
  });
  assert.deepEqual(attempts, [primaryLabel, primaryLabel], 'the next call still goes to the primary');
  resetFailoverStickyForTest();
});

test('switching the primary in settings clears a sticky window set for the old one', async () => {
  resetFailoverStickyForTest();
  await configure();
  await withFailover('switch-test', failExtra, async (leg) => {
    if (leg.label === primaryLabel) throw bare500();
    return { value: 'backup', via: 'test-backup' };
  });
  // The operator moves the primary to another model.
  writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm: {
    provider: 'ollama', model: 'mistral3:14b', baseUrl: 'http://127.0.0.1:11434', fallback,
  } }));
  store.setCache(null);
  await settings.load();
  const attempts: string[] = [];
  await withFailover('switch-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    return { value: 'new primary', via: 'test-primary' };
  });
  assert.deepEqual(attempts, ['ollama:mistral3:14b'], 'the new primary is tried at once');
  resetFailoverStickyForTest();
});

test('a provider request timeout fails over and marks the primary down (a model that never answers)', async () => {
  resetFailoverStickyForTest();
  await configure();
  const attempts: string[] = [];
  const result = await withFailover('timeout-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    if (leg.label === primaryLabel) {
      throw new ProviderRequestTimeoutError('req-1', { kind: 'timeout-test', leg: 'primary', provider: 'ollama', modelLabel: primaryLabel, targetId: 't', timeoutMs: 300_000 });
    }
    return { value: 'backup', via: 'test-backup' };
  });
  assert.equal(result, 'backup');
  await withFailover('timeout-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    return { value: 'backup again', via: 'test-backup' };
  });
  assert.deepEqual(attempts, [primaryLabel, backupLabel, backupLabel], 'the next call does not wait out the timeout again');
  resetFailoverStickyForTest();
});

// An agent deadline is a call timeout like the provider request timeout. It
// used to fail the call outright, leaving picks and segments to die on a dead
// primary with the backup idle.
test('an agent deadline on a primary silent for its whole budget fails over once and marks the primary down', async () => {
  resetFailoverStickyForTest();
  await configure();
  const attempts: string[] = [];
  const result = await withFailover('deadline-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    if (leg.label === primaryLabel) throw agentDeadline();
    return { value: 'backup', via: 'test-backup' };
  });
  assert.equal(result, 'backup');
  await withFailover('deadline-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    return { value: 'backup again', via: 'test-backup' };
  });
  assert.deepEqual(attempts, [primaryLabel, backupLabel, backupLabel], 'a primary that never answered is not waited on again');
  resetFailoverStickyForTest();
});

// The first-answer cut (failover-policy.ts FIRST_ANSWER_SHARE) gave the
// primary half its budget: a cold model loading or a long first thought, not
// proof of a dead host. It moves only its own call.
test('a first-answer cut fails this call over but marks nothing down', async () => {
  resetFailoverStickyForTest();
  await configure();
  const { markFirstAnswerCut } = await import('../src/llm/internal/core/pure.js');
  const attempts: string[] = [];
  const result = await withFailover('first-answer-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    if (leg.label === primaryLabel) throw markFirstAnswerCut(agentDeadline());
    return { value: 'backup', via: 'test-backup' };
  });
  assert.equal(result, 'backup', 'the call still went to the backup');
  assert.equal(windowLeftMs(), null, 'no hung window');
  await withFailover('first-answer-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    return { value: 'primary', via: 'test-primary' };
  });
  assert.deepEqual(attempts, [primaryLabel, backupLabel, primaryLabel], 'the next call tries the primary again');
  resetFailoverStickyForTest();
});

// A backup that takes the call alone, while the primary is marked down, and
// times out too: routing to it saves nothing, so the window is cleared and the
// next call tries the primary (the same rule as both legs failing in one call).
test('a backup that times out while the primary is marked down clears the window', async () => {
  resetFailoverStickyForTest();
  await configure();
  await withFailover('sticky-backup-timeout', failExtra, async (leg) => {
    if (leg.label === primaryLabel) throw bare500();
    return { value: 'backup', via: 'test-backup' };
  });
  assert.ok((windowLeftMs() ?? 0) > 0, 'the primary is marked down');
  const attempts: string[] = [];
  const backupDeadline = agentDeadline();
  await assert.rejects(withFailover('sticky-backup-timeout', failExtra, async (leg) => {
    attempts.push(leg.label);
    throw backupDeadline;
  }), (err) => err === backupDeadline);
  assert.deepEqual(attempts, [backupLabel], 'the marked-down primary was not tried');
  assert.equal(windowLeftMs(), null, 'the backup timing out cleared the window');
  assert.equal(failoverRoutingSnapshot()?.lastOk, false, 'the routing line says the backup failed');
  await withFailover('sticky-backup-timeout', failExtra, async (leg) => {
    attempts.push(leg.label);
    return { value: 'primary', via: 'test-primary' };
  });
  assert.deepEqual(attempts, [backupLabel, primaryLabel], 'the next call tries the primary');
  resetFailoverStickyForTest();
});

test('an agent deadline on both legs is exactly two sends, then the caller degrades', async () => {
  resetFailoverStickyForTest();
  await configure();
  const attempts: string[] = [];
  const backupDeadline = agentDeadline();
  await assert.rejects(withFailover('both-deadline-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    throw leg.label === primaryLabel ? agentDeadline() : backupDeadline;
  }), (err) => err === backupDeadline);
  assert.deepEqual(attempts, [primaryLabel, backupLabel], 'one primary, one backup, never back to the primary');
  assert.equal(windowLeftMs(), null, 'both legs failing clears the window, so the next call tries the primary');
  assert.equal(failoverRoutingSnapshot()?.lastOk, false, 'the routing line says the backup failed too');
  resetFailoverStickyForTest();
});

test('a cancelled call that ends on an agent deadline never reaches the backup', async () => {
  resetFailoverStickyForTest();
  await configure();
  const attempts: string[] = [];
  const ctl = new AbortController();
  const deadline = agentDeadline();
  await assert.rejects(withFailover('cancel-deadline-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    ctl.abort(deadline);
    throw deadline;
  }, undefined, ctl.signal), (err) => err === deadline);
  assert.deepEqual(attempts, [primaryLabel]);
  assert.equal(windowLeftMs(), null);
  resetFailoverStickyForTest();
});

for (const pin of ['primary', 'fallback'] as const) {
  test(`a pinned ${pin} call that times out never switches legs`, async () => {
    resetFailoverStickyForTest();
    await configure();
    const attempts: string[] = [];
    const deadline = agentDeadline();
    await assert.rejects(withFailover('pinned-deadline-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      throw deadline;
    }, pin), (err) => err === deadline);
    assert.deepEqual(attempts, [pin === 'primary' ? primaryLabel : backupLabel]);
    assert.equal(windowLeftMs(), null, 'a pinned call never marks the primary down');
    resetFailoverStickyForTest();
  });
}

test('an agent deadline after the model DID answer is an overthinking model: the call fails over, the primary stays in use', async () => {
  resetFailoverStickyForTest();
  // An OpenAI-compatible stand-in that answers every chat call at once.
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        id: 'c1', object: 'chat.completion', created: 0, model: 'stub',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as any).port;
  try {
    writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm: {
      provider: 'openai-compatible', model: 'stub', baseUrl: `http://127.0.0.1:${port}/v1`, fallback,
    } }));
    store.setCache(null);
    await settings.load();
    const stubLabel = 'openai-compatible:stub';
    const attempts: string[] = [];
    assert.equal(await withFailover('overthink-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      if (leg.label !== stubLabel) return { value: 'backup', via: 'test-backup' };
      await generateText({ model: leg.model, prompt: 'hello' }); // one real answer
      throw agentDeadline(); // …then the agent ran out of budget
    }), 'backup', 'a slow reply must not cost the call');
    assert.equal(windowLeftMs(), null);
    await withFailover('overthink-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      return { value: 'primary', via: 'test-primary' };
    });
    assert.deepEqual(attempts, [stubLabel, backupLabel, stubLabel], 'an answering primary is not marked down');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetFailoverStickyForTest();
  }
});

// ── D5 review follow-ups: window length, both legs down, timeouts, probe ──

const { withPermanentNotRetryable } = await import('../src/llm/internal/core/generation.js');
const { withAttemptScope } = await import('../src/llm/internal/core/retry-policy.js');


const quotaError = () => Object.assign(new Error('You exceeded your current quota, please check your plan and billing details'), { statusCode: 429, __via: 'test-primary' });

for (const [name, make] of [['a retired model', retired], ['a spent quota', quotaError]] as const) {
  // No sticky window (the host is healthy), but a refusal does start the
  // primary's cross-call hold (core/hold.ts, subwave-brain #30): the next call
  // goes straight to the backup, and the primary is probed again an hour on.
  test(`${name} fails over but does not start the window; the refused primary is held, not re-asked`, async () => {
    resetFailoverStickyForTest();
    // A backup on another server: a spent quota is the key's (hold.ts
    // failureScope), so a backup on the primary's own server and key would be
    // held with it.
    await configure({ ...fallback, baseUrl: 'http://127.0.0.2:11434', ollamaUrl: 'http://127.0.0.2:11434' });
    const attempts: string[] = [];
    const result = await withFailover('no-window-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      if (leg.label === primaryLabel) throw make();
      return { value: 'backup', via: 'test-backup' };
    });
    assert.equal(result, 'backup');
    assert.equal(windowLeftMs(), null);
    await withFailover('no-window-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      return { value: 'primary', via: 'test-primary' };
    });
    assert.deepEqual(attempts, [primaryLabel, backupLabel, backupLabel]);
    resetFailoverStickyForTest();
  });
}

test('a primary success clears the window', async () => {
  resetFailoverStickyForTest();
  await configure();
  await withFailover('clear-test', failExtra, async (leg) => {
    if (leg.label === primaryLabel) throw refused();
    return { value: 'backup', via: 'test-backup' };
  });
  assert.equal(windowLeftMs() !== null, true);
  // Same primary, backup switched off: the window still holds, but with
  // nowhere to route the primary gets its try — and serves.
  await configure({ ...fallback, enabled: false });
  await withFailover('clear-test', failExtra, async () => ({ value: 'primary', via: 'test-primary' }));
  // Backup back on: the record would show again if the window had survived.
  await configure();
  assert.equal(failoverRoutingSnapshot(), null);
  resetFailoverStickyForTest();
});

test('an exhausted primary holds a short window, an unreachable one the long probed window', async () => {
  for (const [make, kind, maxMs, minMs] of [[bare500, 'exhausted', 90_000, 80_000], [refused, 'unreachable', 300_000, 290_000]] as const) {
    resetFailoverStickyForTest();
    await configure();
    await withFailover('window-length-test', failExtra, async (leg) => {
      if (leg.label === primaryLabel) throw make();
      return { value: 'backup', via: 'test-backup' };
    });
    const left = windowLeftMs();
    assert.ok(left !== null && left <= maxMs && left > minMs, `${kind}: ${left}`);
  }
  resetFailoverStickyForTest();
});

test('when the backup also fails inside the window, the window clears and the next call tries the primary', async () => {
  resetFailoverStickyForTest();
  await configure();
  await withFailover('both-down-test', failExtra, async (leg) => {
    if (leg.label === primaryLabel) throw bare500();
    return { value: 'backup', via: 'test-backup' };
  });
  const backupError = Object.assign(new Error('backup down'), { __via: 'test-backup' });
  const attempts: string[] = [];
  await assert.rejects(withFailover('both-down-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    throw backupError;
  }), (err) => err === backupError);
  assert.equal(windowLeftMs(), null);
  await withFailover('both-down-test', failExtra, async (leg) => {
    attempts.push(leg.label);
    return { value: 'primary back', via: 'test-primary' };
  });
  assert.deepEqual(attempts, [backupLabel, primaryLabel], 'one lost call, then the recovered primary serves');
  resetFailoverStickyForTest();
});

test('a cancelled backup call inside the window leaves the window alone', async () => {
  resetFailoverStickyForTest();
  await configure();
  await withFailover('cancel-window-test', failExtra, async (leg) => {
    if (leg.label === primaryLabel) throw bare500();
    return { value: 'backup', via: 'test-backup' };
  });
  const ctl = new AbortController();
  await assert.rejects(withFailover('cancel-window-test', failExtra, async () => {
    ctl.abort();
    throw new Error('aborted');
  }, undefined, ctl.signal));
  assert.equal(windowLeftMs() !== null, true);
  resetFailoverStickyForTest();
});

test('a request timeout after the model DID answer fails this call over but does not mark the primary down', async () => {
  resetFailoverStickyForTest();
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        id: 'c1', object: 'chat.completion', created: 0, model: 'stub',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as any).port;
  try {
    writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm: {
      provider: 'openai-compatible', model: 'stub', baseUrl: `http://127.0.0.1:${port}/v1`, fallback,
    } }));
    store.setCache(null);
    await settings.load();
    const stubLabel = 'openai-compatible:stub';
    const attempts: string[] = [];
    const result = await withFailover('slow-step-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      if (leg.label === stubLabel) {
        await generateText({ model: leg.model, prompt: 'hello' }); // an earlier step answered
        throw new ProviderRequestTimeoutError('req-2', { kind: 'slow-step-test', leg: 'primary', provider: 'openai-compatible', modelLabel: stubLabel, targetId: 't', timeoutMs: 300_000 });
      }
      return { value: 'backup', via: 'test-backup' };
    });
    assert.equal(result, 'backup', 'this call still fails over');
    assert.equal(windowLeftMs(), null);
    await withFailover('slow-step-test', failExtra, async (leg) => {
      attempts.push(leg.label);
      return { value: 'primary', via: 'test-primary' };
    });
    assert.deepEqual(attempts, [stubLabel, backupLabel, stubLabel], 'an answering primary is not marked down');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetFailoverStickyForTest();
  }
});

test('the probe clears an unreachable window once the primary port answers again', async () => {
  // The primary's port stays bound for the whole test, so another process can
  // never take it between a release and a re-bind. Until it is told to answer
  // it drops every connection unanswered, which the probe reads as down just as
  // it does a refusal.
  let answering = false;
  const up = http.createServer((req, res) => {
    if (!answering) { req.socket.destroy(); return; }
    req.resume(); res.end('{}');
  });
  await new Promise<void>((resolve) => up.listen(0, '127.0.0.1', () => resolve()));
  const port = (up.address() as any).port;
  resetFailoverStickyForTest(undefined, 40); // probe every 40 ms
  writeFileSync(path.join(stateRoot, 'settings.json'), JSON.stringify({ llm: {
    provider: 'openai-compatible', model: 'stub', baseUrl: `http://127.0.0.1:${port}/v1`, fallback,
  } }));
  store.setCache(null);
  await settings.load();
  try {
    await withFailover('probe-test', failExtra, async (leg) => {
      if (leg.label === 'openai-compatible:stub') throw Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), { code: 'ECONNREFUSED' });
      return { value: 'backup', via: 'test-backup' };
    });
    assert.ok((windowLeftMs() ?? 0) > 290_000, 'an unreachable primary holds the long window');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(windowLeftMs() !== null, true, 'still unanswered: the probe keeps the window');
    answering = true;
    const deadline = Date.now() + 2000;
    while (windowLeftMs() !== null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert.equal(windowLeftMs(), null, 'the probe saw the port answer and cleared the window');
  } finally {
    up.closeAllConnections();
    await new Promise<void>((resolve) => up.close(() => resolve()));
    resetFailoverStickyForTest();
  }
});

test('an eligible primary skips SDK refusal retries while other attempts retain them', async () => {
  const ordinary = Object.assign(new Error('connect ECONNREFUSED'), { isRetryable: true });
  withPermanentNotRetryable(ordinary);
  assert.equal(ordinary.isRetryable, true);
  await withAttemptScope({ refusalSkipsRetries: () => true }, async () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND']) {
      const err = Object.assign(new Error(`Cannot connect to API: connect ${code} 127.0.0.1:1`), { isRetryable: true, cause: Object.assign(new Error(code), { code }) });
      withPermanentNotRetryable(err);
      assert.equal(err.isRetryable, false, code);
    }
    const again = Object.assign(new Error('Cannot connect to API: getaddrinfo EAI_AGAIN locca'), { isRetryable: true, cause: Object.assign(new Error('EAI_AGAIN'), { code: 'EAI_AGAIN' }) });
    withPermanentNotRetryable(again);
    assert.equal(again.isRetryable, true, 'EAI_AGAIN keeps the SDK retries');
  });
});
