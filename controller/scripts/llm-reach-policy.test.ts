// setup/llm-reach-policy.ts: a failed connection to a self-hosted LLM server
// is explained by its cause, never left as undici's bare "fetch failed".
//
// Run: `npm test -- llm-reach-policy`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionCode, unreachableLlmHint } from '../src/setup/llm-reach-policy.js';

// How the SDK hands a dropped connection up: its error, undici's TypeError,
// then the socket error that carries the code.
const failed = (code: string) =>
  Object.assign(new Error('Cannot connect to API: fetch failed'), {
    cause: new TypeError('fetch failed', { cause: Object.assign(new Error('Connect Timeout Error'), { code }) }),
  });

test('the code is found however deep the SDK wraps it', () => {
  assert.equal(connectionCode(failed('UND_ERR_CONNECT_TIMEOUT')), 'UND_ERR_CONNECT_TIMEOUT');
  assert.equal(connectionCode(new Error('401 unauthorized')), null);
  assert.equal(connectionCode(null), null);
});

test('a call that ran out of retries is read through the last attempt', () => {
  // The SDK's RetryError: "Failed after 3 attempts", the cause in lastError.
  const retried = Object.assign(new Error('Failed after 3 attempts'), { lastError: failed('ECONNREFUSED') });
  assert.equal(connectionCode(retried), 'ECONNREFUSED');
});

test('a timeout to host.docker.internal names the firewall and the ufw rule for its port', () => {
  const hint = unreachableLlmHint(failed('UND_ERR_CONNECT_TIMEOUT'), 'http://host.docker.internal:11434', 'Ollama');
  assert.match(hint!, /timed out/);
  assert.match(hint!, /firewall/);
  assert.match(hint!, /sudo ufw allow proto tcp from 172\.16\.0\.0\/12 to any port 11434/);
});

test('the ufw rule is offered as the usual case, with the way to find another subnet', () => {
  const hint = unreachableLlmHint(failed('UND_ERR_CONNECT_TIMEOUT'), 'http://host.docker.internal:11434', 'Ollama')!;
  assert.match(hint, /unless it was set up otherwise/);
  assert.match(hint, /docker network inspect/);
  assert.match(hint, /192\.168\.x\.x or 10\.x\.x\.x/);
});

test('a refusal from host.docker.internal says to start the server and listen beyond loopback', () => {
  const hint = unreachableLlmHint(failed('ECONNREFUSED'), 'http://host.docker.internal:11434', 'Ollama');
  assert.match(hint!, /Nothing answered/);
  assert.match(hint!, /OLLAMA_HOST=0\.0\.0\.0/);
});

test('localhost is the container itself, whatever the error, and the fix keeps the port', () => {
  for (const url of ['http://localhost:11434', 'http://127.0.0.1:11434/']) {
    const hint = unreachableLlmHint(failed('ECONNREFUSED'), url, 'Ollama');
    assert.match(hint!, /the container itself/);
    assert.match(hint!, /http:\/\/host\.docker\.internal:11434/);
  }
});

test('an unknown name and another host get their own words', () => {
  assert.match(unreachableLlmHint(failed('ENOTFOUND'), 'http://ollama.lan:11434', 'Ollama')!, /No address found for ollama\.lan/);
  const lan = unreachableLlmHint(failed('UND_ERR_CONNECT_TIMEOUT'), 'http://192.168.1.9:11434', 'Ollama')!;
  assert.match(lan, /timed out/);
  assert.doesNotMatch(lan, /ufw/);
});

test('an answer that is not a connection failure is left to the provider', () => {
  assert.equal(unreachableLlmHint(new Error('model "x" not found'), 'http://host.docker.internal:11434', 'Ollama'), null);
  assert.equal(unreachableLlmHint(failed('ECONNREFUSED'), 'not a url', 'Ollama'), null);
});
