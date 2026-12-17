// POST /onboarding/test-llm builds the client for the provider the wizard
// names. A provider with no case of its own used to fall through to the Ollama
// default, so testing Vercel AI Gateway asked localhost:11434 and failed with
// an Ollama error the operator could do nothing about.
//
// requireAdmin is a no-op with ADMIN_USER/ADMIN_PASS unset, so the router mounts
// bare over real HTTP against a temp state dir. Outbound provider calls are
// caught by a fetch stub; the test's own calls to the router pass through.
//
// Run: `npm test -- onboarding-test-llm`.

import assert from 'node:assert/strict';
import { listen as listenHttp } from './test-utils/http.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-onboarding-test-llm-'));
process.env.STATE_DIR = stateRoot;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
delete process.env.AI_GATEWAY_API_KEY;

const express = (await import('express')).default;
const { router } = await import('../src/routes/onboarding.js');

const app = express();
app.use(express.json());
app.use(router);
const { server, url: base } = await listenHttp(app);
server.unref();

test('gateway is tested against Vercel AI Gateway, not the Ollama default', async (t) => {
  const realFetch = globalThis.fetch;
  const outbound: { url: string; auth: string | null }[] = [];
  t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.startsWith(base)) return realFetch(url, init);
    outbound.push({ url: target, auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify({ error: { message: 'stubbed', type: 'authentication_error' } }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch);

  const res = await fetch(`${base}/onboarding/test-llm`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'gateway', model: 'openai/gpt-5-mini', apiKey: 'gw-test-key' }),
  });
  assert.equal(res.status, 200);
  const body = await res.json() as { ok: boolean };
  assert.equal(body.ok, false);

  assert.ok(outbound.length > 0, 'the test reached no provider');
  for (const call of outbound) {
    assert.match(call.url, /^https:\/\/ai-gateway\.vercel\.sh\//);
    assert.doesNotMatch(call.url, /11434/);
    assert.equal(call.auth, 'Bearer gw-test-key');
  }
});

// A fixed-endpoint gateway takes the one generic branch, on its catalogue
// base URL with the typed key; with no entry it would fall to the Ollama default.
test('a fixed-endpoint gateway is tested at its own base URL, not the Ollama default', async (t) => {
  const realFetch = globalThis.fetch;
  for (const [provider, model, prefix] of [
    ['requesty', 'openai/gpt-4o-mini', 'https://router.requesty.ai/v1/'],
    ['cheaperinference', 'gpt-5.4-mini', 'https://api.cheaperinference.com/v1/'],
    ['hopscotch', 'z-ai/glm-5.3', 'https://api.hopscotchlabs.ai/v1/'],
  ] as const) {
    const outbound: { url: string; auth: string | null }[] = [];
    t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      if (target.startsWith(base)) return realFetch(url, init);
      outbound.push({ url: target, auth: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify({ error: { message: 'Invalid API key.', type: 'authentication_error', code: 'invalid_api_key' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch);
    const res = await fetch(`${base}/onboarding/test-llm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider, model, apiKey: `${provider}-typed` }),
    });
    t.mock.restoreAll();
    assert.equal(res.status, 200);
    assert.equal((await res.json() as { ok: boolean }).ok, false, provider);
    assert.ok(outbound.length > 0, `${provider}: the test reached no provider`);
    for (const call of outbound) {
      assert.ok(call.url.startsWith(prefix), `${provider}: ${call.url}`);
      assert.equal(call.auth, `Bearer ${provider}-typed`, provider);
    }
  }
});

// fetch rejects a header value with a line break in it, and every SDK passes
// its error on, quoting the whole header: the key would come back on screen.
test('a key with a control character is refused before any call, without echoing it', async (t) => {
  const realFetch = globalThis.fetch;
  let outbound = 0;
  t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.startsWith(base)) return realFetch(url, init);
    outbound += 1;
    return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch);

  for (const provider of ['openai', 'anthropic', 'requesty']) {
    const res = await fetch(`${base}/onboarding/test-llm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider, model: 'm', apiKey: 'sk-SECRET\npart2' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { ok: boolean; error: string };
    assert.equal(body.ok, false, provider);
    assert.equal(body.error, 'The key has a line break or other control character in it. Paste it again as one line.', provider);
  }
  assert.equal(outbound, 0, 'a malformed key reached a provider');
});

// Ollama on the host behind a firewall that drops Docker's connections: the
// test says so, with the rule, instead of "fetch failed".
test('an Ollama the station cannot reach is explained, not reported as fetch failed', async (t) => {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.startsWith(base)) return realFetch(url, init);
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
    });
  }) as typeof fetch);

  const res = await fetch(`${base}/onboarding/test-llm`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'ollama', model: 'llama3.2', ollamaUrl: 'http://host.docker.internal:11434' }),
  });
  const body = await res.json() as { ok: boolean; error: string };
  assert.equal(body.ok, false);
  assert.match(body.error, /Can't reach Ollama at http:\/\/host\.docker\.internal:11434/);
  assert.match(body.error, /sudo ufw allow proto tcp from 172\.16\.0\.0\/12 to any port 11434/);
});

// The web wizard sends the station's name, and the test then asks for the
// DJ's first line on it (shown, and spoken by the Voice step). Without a name
// the ask is the single word it always was, which the terminal wizard relies on.
test('a station name turns the test into the DJ\'s first line; without one it asks for OK', async (t) => {
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.startsWith(base)) return realFetch(url, init);
    asked.push(typeof init?.body === 'string' ? init.body : '');
    return new Response(JSON.stringify({
      id: 'x', object: 'chat.completion', created: 0, model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: '  "Good evening,\nthis is Night Drive."  ' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch);

  const ask = async (extra: Record<string, unknown>) => {
    const res = await fetch(`${base}/onboarding/test-llm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'openai-compatible', model: 'm', baseUrl: 'http://llm.test/v1', ...extra }),
    });
    return await res.json() as { ok: boolean; sample: string };
  };

  const plain = await ask({});
  assert.equal(plain.ok, true);
  assert.match(asked.at(-1)!, /Reply with the single word OK\./);

  // A name with a quote and a line break goes into the prompt as one plain line.
  const named = await ask({ station: 'Night "Drive"\nFM' });
  assert.equal(named.ok, true);
  assert.equal(named.sample, '"Good evening, this is Night Drive."');
  const prompt = asked.at(-1)!;
  assert.match(prompt, /radio station called \\"Night Drive FM\\"/);
  assert.doesNotMatch(prompt, /single word OK/);
});
