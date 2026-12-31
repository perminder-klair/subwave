// Operator tokens and pairing (S6, getsubwave/subwave-pro#80): access/tokens.ts,
// access/scope-policy.ts, the Bearer path in middleware/auth.ts, routes/access.ts.
//
// Pinned here:
//   * the scope each kind of route needs, and that anything unknown needs admin;
//   * pairing: no live code, a wrong code (five burn it), the right code once,
//     a code replaced by a newer one;
//   * a token reads itself, is refused a route outside its scopes with 403
//     `scope` (no strike), and is a 401 once revoked or unpaired;
//   * only the password manages tokens, never a token, even one with admin;
//   * only the password trusts a skill's code, which then runs in the controller;
//   * the stored file holds no secret;
//   * wrong tokens strike their own bucket: they lock out tokens, never the
//     password, and never a valid token behind the same address;
//   * the Bearer scheme is case-insensitive;
//   * a token's press names it in the booth line's meta, which no public read
//     carries.
//
// Run: npm test -- access

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';
import { listen } from './test-utils/http.js';

const root = createTempDir(join(tmpdir(), 'subwave-access-'));
process.env.STATE_DIR = root;
process.env.ADMIN_USER = 'access-admin';
process.env.ADMIN_PASS = 'access-pass';

const express = (await import('express')).default;
const tokens = await import('../src/access/tokens.js');
const { routeNeed, scopesMeet } = await import('../src/access/scope-policy.js');
const { runAs } = await import('../src/access/actor.js');
const { resetAdminLockout } = await import('../src/middleware/auth.js');
const session = await import('../src/broadcast/session.js');
const lines = await import('../src/broadcast/operator-lines.js');
const { publicSessionTurn } = await import('../src/util/public-feed.js');
const { router: accessRouter, _resetPairLimitForTests } = await import('../src/routes/access.js');
const { router: djRouter } = await import('../src/routes/dj.js');

const app = express();
app.use(express.json());
app.use(accessRouter);
app.use(djRouter);
const http = await listen(app);

after(async () => {
  await http.close();
  await new Promise(resolve => setTimeout(resolve, 1_100));
  await removeTempDir(root);
});

const PASSWORD = `Basic ${Buffer.from('access-admin:access-pass').toString('base64')}`;

async function call(method: string, path: string, auth?: string, body?: unknown) {
  const res = await fetch(`${http.url}${path}`, {
    method,
    headers: { ...(auth ? { authorization: auth } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

async function pair(scopes: string[], name = 'Test Mac') {
  const made = await call('POST', '/tokens/pair', PASSWORD, { scopes });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const paired = await call('POST', '/pair', undefined, { code: made.body.code, name });
  assert.equal(paired.status, 200, JSON.stringify(paired.body));
  return paired.body as { token: string; id: string; name: string; scopes: string[] };
}

beforeEach(() => {
  tokens._resetTokensForTests();
  resetAdminLockout();
  _resetPairLimitForTests();
});

test('each kind of route needs its scope, and anything unknown needs admin', () => {
  const need = (method: string, path: string, onAir = false) => routeNeed({ method, path, onAir });
  assert.equal(need('GET', '/library/browse'), 'read');
  assert.equal(need('GET', '/dj/mode'), 'read');
  assert.equal(need('POST', '/dj/skip', true), 'air');
  assert.equal(need('POST', '/dj/mode', true), 'air');
  assert.equal(need('POST', '/schedule/override', true), 'shows', 'a takeover is a shows press');
  assert.equal(need('PUT', '/schedule'), 'shows');
  assert.equal(need('GET', '/schedule/next-change'), 'read');
  assert.equal(need('POST', '/restart-mixer'), 'stream');
  assert.equal(need('POST', '/stream-stop'), 'stream');
  for (const sensitive of ['/settings', '/settings/llm/models', '/backup/export', '/debug', '/sessions', '/system', '/webhooks', '/tokens', '/dj/skills/news/export', '/personas/p1/export', '/listeners/connections', '/library/db-maintenance'])
    assert.equal(need('GET', sensitive), 'admin', sensitive);
  assert.equal(need('POST', '/settings'), 'admin');
  // The maintenance card's writes need admin like any write; its read too.
  for (const [method, path] of [['POST', '/library/db-maintenance/report'], ['POST', '/library/db-maintenance/vacuum-on-restart'], ['DELETE', '/library/db-maintenance/rollback/:name']])
    assert.equal(need(method, path), 'admin', `${method} ${path}`);
  assert.equal(need('GET', '/library/db-maintenanceX'), 'read', 'only the maintenance routes, not a name that starts the same');
  assert.equal(need('POST', '/a/route/added/later'), 'admin');
  assert.equal(need('GET', '/tokens/me'), 'token');
  assert.equal(scopesMeet(['admin'], 'stream'), true);
  assert.equal(scopesMeet(['read'], 'air'), false);
});

test('pairing: no code, a wrong one, five burn it, the right one works once', async () => {
  assert.equal((await call('POST', '/pair', undefined, { code: '123456', name: 'Mac' })).body.code, 'no-code');
  const made = await call('POST', '/tokens/pair', PASSWORD, { scopes: ['read', 'air'] });
  assert.match(made.body.code, /^\d{6}$/);
  const wrong = made.body.code === '000000' ? '111111' : '000000';
  const first = await call('POST', '/pair', undefined, { code: wrong, name: 'Mac' });
  assert.equal(first.status, 401);
  assert.equal(first.body.triesLeft, 4);
  for (let i = 0; i < 3; i++) await call('POST', '/pair', undefined, { code: wrong, name: 'Mac' });
  assert.equal((await call('POST', '/pair', undefined, { code: wrong, name: 'Mac' })).status, 410, 'the fifth burns it');
  assert.equal((await call('POST', '/pair', undefined, { code: made.body.code, name: 'Mac' })).body.code, 'no-code', 'a burned code is gone');

  // A newer code replaces the older one.
  const older = await call('POST', '/tokens/pair', PASSWORD, { scopes: ['read'] });
  let newer = await call('POST', '/tokens/pair', PASSWORD, { scopes: ['air'] });
  while (newer.body.code === older.body.code) newer = await call('POST', '/tokens/pair', PASSWORD, { scopes: ['air'] });
  assert.equal((await call('POST', '/pair', undefined, { code: older.body.code, name: 'Mac' })).body.code, 'wrong-code');
  const ok = await call('POST', '/pair', undefined, { code: newer.body.code, name: 'Parm’s MacBook' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.scopes, ['air']);
  assert.equal(ok.body.name, 'Parm’s MacBook');
  assert.match(ok.body.token, /^swt_[0-9a-f]{16}_/);
  assert.equal((await call('POST', '/pair', undefined, { code: newer.body.code, name: 'Twice' })).body.code, 'no-code', 'once only');
  assert.equal((await call('POST', '/pair', undefined, { code: '12', name: 'Mac' })).status, 400);
});

test('an address gets ten pairing tries a minute', async () => {
  for (let i = 0; i < 10; i++) await call('POST', '/pair', undefined, { code: '123456', name: 'Mac' });
  const limited = await call('POST', '/pair', undefined, { code: '123456', name: 'Mac' });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, 'pair-limited');
});

test('a token reads itself, is refused outside its scopes, and the file holds no secret', async () => {
  const t = await pair(['read']);
  const me = await call('GET', '/tokens/me', `Bearer ${t.token}`);
  assert.deepEqual(me.body, { kind: 'token', id: t.id, name: 'Test Mac', scopes: ['read'] });
  assert.equal((await call('GET', '/dj/mode', `Bearer ${t.token}`)).status, 200, 'read reads');
  const write = await call('POST', '/dj/mode', `Bearer ${t.token}`, { mode: 'manual' });
  assert.equal(write.status, 403);
  assert.equal(write.body.code, 'scope');
  assert.equal(write.body.needs, 'air');
  assert.equal((await call('GET', '/tokens', `Bearer ${t.token}`)).status, 403, 'the token list is admin');
  const stored = readFileSync(tokens.TOKENS_FILE, 'utf8');
  // The whole secret, never split('_'): base64url has `_` in its alphabet, so a
  // split cut it short, and a secret opening with `_` left '' (in every string).
  const secret = /^swt_[0-9a-f]{16}_(.{32})$/.exec(t.token)?.[1];
  assert.ok(secret, 'the token carries a 32-character secret');
  assert.ok(!stored.includes(secret), 'only a hash is stored');
  assert.ok(stored.includes('Test Mac'));
});

test('only the password manages tokens, never a token, even one with admin', async () => {
  const t = await pair(['admin']);
  assert.equal((await call('GET', '/tokens', `Bearer ${t.token}`)).status, 200, 'admin reads the list');
  const make = await call('POST', '/tokens/pair', `Bearer ${t.token}`, { scopes: ['admin'] });
  assert.equal(make.status, 403);
  assert.equal(make.body.code, 'password-only');
  assert.equal((await call('DELETE', `/tokens/${t.id}`, `Bearer ${t.token}`)).status, 403);
});

test("only the password trusts a skill's code, never a token, even one with admin", async () => {
  const dir = join(root, 'skills', 'token-probe');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: token-probe\n---\nSay one line.\n');
  writeFileSync(join(dir, 'tool.mjs.pending'), 'globalThis.__tokenProbeRan = true;\nexport default async () => ({});\n');
  const ran = () => (globalThis as { __tokenProbeRan?: boolean }).__tokenProbeRan === true;

  const t = await pair(['admin']);
  const pending = await call('GET', '/dj/skills/token-probe/tool/pending', `Bearer ${t.token}`);
  assert.equal(pending.status, 200, 'an admin token may read the code');
  const { sha256 } = pending.body;
  const refused = await call('POST', '/dj/skills/token-probe/tool/trust', `Bearer ${t.token}`, { sha256 });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, 'password-only');
  assert.equal(existsSync(join(dir, 'tool.mjs')), false, 'the code stays quarantined');
  assert.equal(ran(), false, 'none of it ran');

  const trusted = await call('POST', '/dj/skills/token-probe/tool/trust', PASSWORD, { sha256 });
  assert.equal(trusted.status, 200, JSON.stringify(trusted.body));
  assert.equal(ran(), true, 'the password still trusts it');
});

test('a revoked or unpaired token is a 401', async () => {
  const a = await pair(['read'], 'A');
  const b = await pair(['read'], 'B');
  assert.equal((await call('DELETE', `/tokens/${a.id}`, PASSWORD)).status, 200);
  assert.equal((await call('GET', '/tokens/me', `Bearer ${a.token}`)).status, 401);
  assert.equal((await call('DELETE', '/tokens/me', `Bearer ${b.token}`)).status, 200);
  assert.equal((await call('GET', '/tokens/me', `Bearer ${b.token}`)).status, 401);
  const left = (await call('GET', '/tokens', PASSWORD)).body.tokens.map((t: any) => t.id);
  assert.ok(!left.includes(a.id) && !left.includes(b.id));
});

test('wrong tokens lock out tokens, never the password', async () => {
  for (let i = 0; i < 10; i++) await call('GET', '/tokens/me', `Bearer swt_${'0'.repeat(16)}_${String(i).padStart(32, 'x')}`);
  assert.equal((await call('GET', '/tokens/me', 'Bearer swt_nope')).status, 429, 'the token bucket is locked');
  assert.equal((await call('GET', '/tokens/me', PASSWORD)).status, 200, 'the password is not');
});

test('a valid token passes while its address is locked by a bad one', async () => {
  const good = await pair(['read']);
  for (let i = 0; i < 10; i++) await call('GET', '/tokens/me', `Bearer swt_${'0'.repeat(16)}_${String(i).padStart(32, 'x')}`);
  assert.equal((await call('GET', '/tokens/me', 'Bearer swt_nope')).status, 429, 'the bad app is locked');
  assert.equal((await call('GET', '/tokens/me', `Bearer ${good.token}`)).status, 200, 'the good one is not');
});

test('the Bearer scheme is case-insensitive', async () => {
  const t = await pair(['read']);
  assert.equal((await call('GET', '/tokens/me', `bearer ${t.token}`)).status, 200);
  assert.equal((await call('GET', '/tokens/me', `BEARER ${t.token}`)).status, 200);
});

test('a token press names it in the booth meta, which no public read carries', () => {
  session.start({ at: new Date().toISOString(), time: { period: 'day', vibe: 'day', mood: 'calm' }, weather: null, festival: null, dominantMood: 'calm', activeShow: null } as any);
  runAs({ kind: 'token', id: 'abc', name: 'Parm’s MacBook', scopes: ['air'] }, () => lines.recordOperatorPress({ action: 'jingle' }));
  const turn = session.getSession()!.messages.filter((m: any) => m.kind === 'operator').at(-1) as any;
  assert.equal(turn.meta.by, 'Parm’s MacBook');
  assert.doesNotMatch(turn.text, /Parm/);
  assert.equal(publicSessionTurn(turn).meta.by, undefined);
});
