// Settings' LLM connection checks explain a self-hosted server the station
// cannot reach (setup/llm-reach-policy.ts), as setup's test does, instead of
// undici's bare "fetch failed": POST /settings/llm/probe-compat (the
// openai-compatible and locca Test button) and GET /settings/llm/models (model
// discovery, the only check an Ollama leg has). A cloud API and an answer that
// is not a connection failure keep their own message.
//
// requireAdmin is a no-op with ADMIN_USER/ADMIN_PASS unset, so the router mounts
// bare over real HTTP against a temp state dir. Outbound calls are caught by a
// fetch stub; the test's own calls to the router pass through.
//
// Run: `npm test -- settings-llm-reach`.

import assert from 'node:assert/strict';
import { listen as listenHttp } from './test-utils/http.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-settings-llm-reach-'));
process.env.STATE_DIR = stateRoot;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
delete process.env.ANTHROPIC_API_KEY;

const express = (await import('express')).default;
const settings = await import('../src/settings.js');
const { router } = await import('../src/routes/settings/llm.js');
await settings.load();

const app = express();
app.use(express.json());
app.use(router);
const { server, url: base } = await listenHttp(app);
server.unref();

// Every outbound call fails to connect with `code`, as undici reports it.
function unreachable(t: TestContext, code: string) {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.startsWith(base)) return realFetch(url, init);
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect failed'), { code }) });
  }) as typeof fetch);
}

async function probeCompat(body: Record<string, unknown>) {
  const res = await fetch(`${base}/settings/llm/probe-compat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'qwen3', apiKey: 'k', ...body }),
  });
  return await res.json() as { ok: boolean; message: string };
}

async function discover(query: string) {
  const res = await fetch(`${base}/settings/llm/models?${query}`);
  return await res.json() as { ok: boolean; error?: string };
}

// One request: the route keeps the SDK's default retries, so a connection
// failure costs ~6 s of backoff and ends in a RetryError whose cause is only
// in lastError. It names a locca leg and gives the firewall rule for its port.
test('probe-compat explains a timed-out host server through the retries, naming a locca leg', async (t) => {
  unreachable(t, 'UND_ERR_CONNECT_TIMEOUT');
  const body = await probeCompat({ baseUrl: 'http://host.docker.internal:8080/v1', provider: 'locca' });
  assert.equal(body.ok, false);
  assert.match(body.message, /Can't reach locca at http:\/\/host\.docker\.internal:8080\/v1: the connection timed out/);
  assert.match(body.message, /sudo ufw allow proto tcp from 172\.16\.0\.0\/12 to any port 8080/);
});

test('probe-compat keeps its own words for an answer that is not a connection failure', async (t) => {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.startsWith(base)) return realFetch(url, init);
    return new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch);
  const body = await probeCompat({ baseUrl: 'http://host.docker.internal:8000/v1' });
  assert.equal(body.ok, false);
  assert.match(body.message, /Key rejected/);
});

test('Ollama discovery explains a refused host connection', async (t) => {
  unreachable(t, 'ECONNREFUSED');
  const body = await discover(`provider=ollama&ollamaUrl=${encodeURIComponent('http://host.docker.internal:11434')}`);
  assert.equal(body.ok, false);
  assert.match(body.error!, /Nothing answered Ollama at http:\/\/host\.docker\.internal:11434/);
  assert.match(body.error!, /OLLAMA_HOST=0\.0\.0\.0/);
});

test('openai-compatible discovery explains an unknown host name', async (t) => {
  unreachable(t, 'ENOTFOUND');
  const body = await discover(`provider=openai-compatible&baseUrl=${encodeURIComponent('http://llm.lan:8000/v1')}`);
  assert.match(body.error!, /No address found for llm\.lan/);
});

test('discovery for a cloud provider keeps its own error', async () => {
  const body = await discover('provider=anthropic');
  assert.equal(body.ok, false);
  assert.equal(body.error, 'ANTHROPIC_API_KEY not set');
});
