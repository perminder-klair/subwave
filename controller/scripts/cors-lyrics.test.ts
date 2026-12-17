import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cors } from '../src/middleware/cors.js';

test('CORS permits the private-station auth header and exposes retry timing', () => {
  const headers = new Map<string, string>();
  let passed = false;
  const response = {
    setHeader(name: string, value: string) { headers.set(name, value); },
    sendStatus(status: number) { return status; },
  };

  cors({ method: 'GET' }, response, () => { passed = true; });

  assert.equal(passed, true);
  assert.match(headers.get('Access-Control-Allow-Headers') ?? '', /X-Station-Auth/i);
  assert.equal(headers.get('Access-Control-Expose-Headers'), 'Retry-After');
});

test('CORS answers a preflight without continuing to the route', () => {
  const headers = new Map<string, string>();
  let passed = false;
  let status: number | undefined;
  const response = {
    setHeader(name: string, value: string) { headers.set(name, value); },
    sendStatus(value: number) { status = value; return value; },
  };

  cors({ method: 'OPTIONS' }, response, () => { passed = true; });

  assert.equal(status, 200);
  assert.equal(passed, false);
  assert.match(headers.get('Access-Control-Allow-Headers') ?? '', /X-Station-Auth/i);
});
