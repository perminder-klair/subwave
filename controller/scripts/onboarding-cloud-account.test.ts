// The wizard's SUB/WAVE account relay (setup/cloud-account.ts, the
// /onboarding/cloud/* routes): sign in by emailed code, then read the
// account's DJ Brain key or the plans one can be started on.
//
// The control plane is a fetch stub; the test's own calls to the router pass
// through. requireAdmin is a no-op with ADMIN_USER/ADMIN_PASS unset.
//
// Run: `npm test -- onboarding-cloud-account`.

import assert from 'node:assert/strict';
import { listen as listenHttp } from './test-utils/http.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-onboarding-cloud-'));
process.env.STATE_DIR = stateRoot;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
process.env.SUBWAVE_CLOUD_URL = 'https://cloud.test/';

const express = (await import('express')).default;
const { router } = await import('../src/routes/onboarding.js');
const { brainPlansFrom } = await import('../src/setup/cloud-account.js');

const app = express();
app.use(express.json());
app.use(router);
const { server, url: base } = await listenHttp(app);
server.unref();

type Call = { method: string; path: string; auth: string | null; origin: string | null; body: any };

/** Stubs the control plane; `answer` maps "METHOD /path" to a response. */
function stubCloud(t: test.TestContext, answer: Record<string, { status?: number; body: unknown }>): Call[] {
  const realFetch = globalThis.fetch;
  const calls: Call[] = [];
  t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.startsWith(base)) return realFetch(url, init);
    const u = new URL(target);
    assert.equal(u.origin, 'https://cloud.test', `asked ${target}`);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    calls.push({
      method,
      path: u.pathname,
      auth: headers.get('authorization'),
      origin: headers.get('origin'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    });
    const a = answer[`${method} ${u.pathname}`] ?? { status: 404, body: { error: 'not found' } };
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch);
  return calls;
}

const post = async (p: string, body: unknown) => {
  const res = await fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as any };
};

test('a code is asked for and traded for a session, with no Origin header sent', async (t) => {
  const calls = stubCloud(t, {
    'POST /auth/request': { body: { ok: true } },
    'POST /auth/verify': { body: { token: 'session-abc123', user: { id: 1, email: 'sol@example.com' } } },
  });
  assert.deepEqual((await post('/onboarding/cloud/request', { email: ' Sol@Example.com ' })).body, { ok: true });
  assert.deepEqual(calls.at(-1)!.body, { email: 'sol@example.com' });

  const v = await post('/onboarding/cloud/verify', { email: 'sol@example.com', code: '482705' });
  assert.deepEqual(v.body, { ok: true, session: 'session-abc123' });
  // The control plane refuses a browser on another origin; the relay is not one.
  for (const c of calls) assert.equal(c.origin, null);
});

test('a wrong code and a bad address are said in words, and a malformed ask never leaves the station', async (t) => {
  const calls = stubCloud(t, {
    'POST /auth/request': { status: 400, body: { error: 'valid email required' } },
    'POST /auth/verify': { status: 401, body: { error: 'invalid or expired code' } },
  });
  const v = await post('/onboarding/cloud/verify', { email: 'sol@example.com', code: '111111' });
  assert.equal(v.body.ok, false);
  assert.equal(v.body.status, 401);
  assert.equal(v.body.error, "That code isn't right, or it has expired. Codes last 10 minutes.");
  assert.equal((await post('/onboarding/cloud/request', { email: 'sol@example.com' })).body.error, "That doesn't look like an email address.");

  const before = calls.length;
  assert.equal((await post('/onboarding/cloud/verify', { email: 'sol@example.com', code: '12345' })).status, 400);
  assert.equal((await post('/onboarding/cloud/request', { email: 'nope' })).status, 400);
  assert.equal((await post('/onboarding/cloud/brain', { session: 'has a\nbreak in it' })).status, 400);
  assert.equal((await post('/onboarding/cloud/checkout', { session: 'session-abc123', tier: 'premium', interval: 'month' })).status, 400);
  assert.equal(calls.length, before);
});

test('an account with a DJ Brain answers its key and whether the plan has the voice', async (t) => {
  const calls = stubCloud(t, {
    'GET /me': { body: { id: 1, email: 'sol@example.com' } },
    'GET /me/brain': { body: { available: true, signupsPaused: false, sub: { tier: 'brain-voice', token: 'sk-subwave-key', baseUrl: 'https://cloud.test/v1' } } },
    'GET /public/plans': { body: { brain: [{ tier: 'brain', name: 'Brain', usd: { month: 6, year: 60 }, voiceHours: 0 }] } },
  });
  const r = await post('/onboarding/cloud/brain', { session: 'session-abc123' });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.email, 'sol@example.com');
  assert.deepEqual(r.body.sub, { tier: 'brain-voice', voice: true, key: 'sk-subwave-key', baseUrl: 'https://cloud.test/v1' });
  assert.equal(calls.find(c => c.path === '/me/brain')!.auth, 'Bearer session-abc123');
});

test('an account with none answers the plans, or why none can be started; a dead session answers 401', async (t) => {
  stubCloud(t, {
    'GET /me': { body: { id: 1, email: 'sol@example.com' } },
    'GET /me/brain': { body: { available: true, signupsPaused: false, sub: null } },
    'GET /public/plans': { body: { brain: [
      { tier: 'brain', name: 'Brain', usd: { month: 6, year: 60 }, voiceHours: 0 },
      { tier: 'brain-voice', name: 'Brain Studio', usd: { month: 12, year: 120 }, voiceHours: 10 },
      { tier: 'base', name: 'Hosted', usd: { month: 29, year: 290 } },
    ] } },
    'POST /me/brain/checkout': { body: { checkoutUrl: 'https://checkout.stripe.com/c/pay/x' } },
  });
  const r = await post('/onboarding/cloud/brain', { session: 'session-abc123' });
  assert.equal(r.body.sub, null);
  assert.equal(r.body.closed, '');
  assert.deepEqual(r.body.plans.map((p: any) => `${p.tier}:${p.usd.month}`), ['brain:6', 'brain-voice:12']);
  const c = await post('/onboarding/cloud/checkout', { session: 'session-abc123', tier: 'brain-voice', interval: 'year' });
  assert.deepEqual(c.body, { ok: true, checkoutUrl: 'https://checkout.stripe.com/c/pay/x' });

  t.mock.restoreAll();
  stubCloud(t, {
    'GET /me': { body: { id: 1, email: 'sol@example.com' } },
    'GET /me/brain': { body: { available: true, signupsPaused: true, sub: null } },
    'GET /public/plans': { body: { brain: [{ tier: 'brain', name: 'Brain', usd: { month: 6, year: 60 } }] } },
  });
  const paused = await post('/onboarding/cloud/brain', { session: 'session-abc123' });
  assert.match(paused.body.closed, /paused/);
  assert.deepEqual(paused.body.plans, []);

  t.mock.restoreAll();
  stubCloud(t, { 'GET /me': { status: 401, body: { error: 'sign in' } }, 'GET /me/brain': { status: 401, body: { error: 'sign in' } } });
  const dead = await post('/onboarding/cloud/brain', { session: 'session-abc123' });
  assert.equal(dead.body.ok, false);
  assert.equal(dead.body.status, 401);
});

test('a payment page that is not an https address is refused, and an account service that is down says so', async (t) => {
  stubCloud(t, { 'POST /me/brain/checkout': { body: { checkoutUrl: 'javascript:alert(1)' } } });
  const c = await post('/onboarding/cloud/checkout', { session: 'session-abc123', tier: 'brain', interval: 'month' });
  assert.equal(c.body.ok, false);
  assert.equal(c.body.error, 'SUB/WAVE sent no payment page.');

  t.mock.restoreAll();
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (async (url: string | URL | Request, init?: RequestInit) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.startsWith(base)) return realFetch(url, init);
    throw new TypeError('fetch failed');
  }) as typeof fetch);
  const down = await post('/onboarding/cloud/request', { email: 'sol@example.com' });
  assert.equal(down.status, 200);
  assert.equal(down.body.error, "Couldn't reach SUB/WAVE. Check the station's connection, then try again.");
});

test('brainPlansFrom keeps only the two brain tiers with a price', () => {
  assert.deepEqual(brainPlansFrom(null), []);
  assert.deepEqual(brainPlansFrom({ brain: [{ tier: 'brain' }, { tier: 'brain-voice', usd: { month: 12 }, voiceHours: 10 }] }), [
    { tier: 'brain-voice', name: 'Brain Studio', usd: { month: 12, year: 144 }, voiceHours: 10 },
  ]);
});
