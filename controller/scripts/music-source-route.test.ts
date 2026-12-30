// Admin → Music source (#692), end to end through the HTTP routes
// against a REAL music router: what a save refuses, what it applies (the live
// Subsonic connection, the router's config.json, the switch marker), secrets
// staying in the process, a draft test, a plugin rescan, and the direct
// Navidrome section not hijacking a router-mode station.

import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { ROUTER_ROOT, startRouterProcess } from './test-utils/router-process.js';

const stateRoot = mkdtempSync(path.join(tmpdir(), 'subwave-music-source-route-'));
const routerDir = path.join(stateRoot, 'router');
const routerProc = await startRouterProcess(routerDir);

process.env.STATE_DIR = stateRoot;
process.env.ADMIN_USER = 'test-admin';
process.env.ADMIN_PASS = 'test-pass';
process.env.MUSIC_ROUTER_URL = routerProc.url;
delete process.env.NAVIDROME_URL;
delete process.env.NAVIDROME_USER;
delete process.env.NAVIDROME_PASS;

const express = (await import('express')).default;
const ms = await import('../src/setup/music-source.js');
const setupConfig = await import('../src/setup/config.js');
const { config } = await import('../src/config.js');
const failover = await import('../src/music/source-failover.js');
const { tagger, switchBlocksMessage } = await import('../src/broadcast/tagger.js');
const { router: musicRoutes } = await import('../src/routes/settings/music-source.js');
const { router: coreRoutes } = await import('../src/routes/settings/core.js');

// An upgraded station: a Navidrome connection and no music block. Boot writes
// the router's config.json (its credentials, and the station's Navidrome as its
// default source), then loads the live connection.
await setupConfig.saveSetupConfig({ navidrome: { url: 'http://navidrome.test:4533', user: 'nd-user', pass: 'nd-pass' } });
await setupConfig.syncRouterConfig();
await setupConfig.loadNavidromeConfig();
await ms.routerReload().catch(() => null);
// Hold the tagger's slot so a switch reports the carry-across walk as pending
// instead of spawning a real one from inside a test.
tagger.running = true;

const app = express();
app.use(express.json());
app.use(musicRoutes);
app.use(coreRoutes);
const server = createServer(app);
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const authorization = `Basic ${Buffer.from('test-admin:test-pass').toString('base64')}`;

// Just enough Jellyfin for the router's health probe (/Users, then the stats
// calls), answering only a request that carries its key in the Authorization
// scheme Jellyfin 12 requires: a save is refused unless its source answers.
const JF_KEY = 'TOP-SECRET-KEY';
const fakeJellyfin = createServer((req, res) => {
  const auth = String(req.headers.authorization ?? '');
  if (auth !== `MediaBrowser Token="${JF_KEY}"`) {
    res.writeHead(401).end();
    return;
  }
  const pathname = new URL(req.url ?? '/', 'http://jf').pathname;
  const body =
    pathname === '/Users' ? [{ Id: 'u1', Name: 'radio' }]
    : pathname === '/Items/Counts' ? { SongCount: 3, AlbumCount: 1 }
    : { Items: [], TotalRecordCount: 1 };
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
});
await new Promise<void>((ok) => fakeJellyfin.listen(0, '127.0.0.1', ok));
const jfUrl = `http://127.0.0.1:${(fakeJellyfin.address() as AddressInfo).port}`;

// The station's own Navidrome, just enough for the router's health probe:
// authenticated ping and empty scans/counts.
const fakeNavidrome = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://nd');
  const endpoint = url.pathname.split('/').at(-1) ?? '';
  const body =
    endpoint === 'getScanStatus' ? { scanStatus: { scanning: false, count: 0 } }
    : endpoint === 'getArtists' ? { artists: { index: [] } }
    : endpoint === 'getGenres' ? { genres: { genre: [] } }
    : {};
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ 'subsonic-response': { status: 'ok', ...body } }));
});
await new Promise<void>((ok) => fakeNavidrome.listen(0, '127.0.0.1', ok));
const ndUrl = `http://127.0.0.1:${(fakeNavidrome.address() as AddressInfo).port}`;

after(() => {
  server.close();
  fakeJellyfin.close();
  fakeNavidrome.close();
  routerProc.stop();
  tagger.running = false;
  rmSync(stateRoot, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${route}`, {
    method,
    headers: { authorization, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test('the music-source routes are admin-only', async () => {
  const res = await fetch(`${base}/settings/music-source`);
  assert.equal(res.status, 401);
});

test('GET reports the default: the station\'s Navidrome behind the router, and the inventory', async () => {
  const { status, body } = await call('GET', '/settings/music-source');
  assert.equal(status, 200);
  assert.equal(body.mode, 'router');
  assert.deepEqual(body.sources, [{ plugin: 'navidrome', config: {}, rawIds: true, secretsSet: [] }]);
  // The router has not been asked to reload yet: nudge it, as boot's first
  // route does indirectly through the save.

  assert.equal(body.routerError, null);
  assert.deepEqual(body.router.active.map((a: any) => a.plugin), ['navidrome'], 'the router serves it');
  assert.equal(config.navidrome.url, routerProc.url, 'the live connection is the router');
  // The station connection it plays, without the password.
  assert.deepEqual({ ...body.navidrome, env: undefined }, { url: 'http://navidrome.test:4533', user: 'nd-user', passSet: true, env: undefined });
  assert.equal(body.failover.active, false);
  assert.equal(body.failover.eligible, true);
  // The demo library is for development: hidden from the operator.
  const names = body.router.plugins.map((p: any) => p.name).sort();
  assert.deepEqual(names, ['jellyfin', 'navidrome', 'plex']);
  const jf = body.router.plugins.find((p: any) => p.name === 'jellyfin');
  assert.ok(jf.config.some((f: any) => f.key === 'apiKey' && f.type === 'secret'));
});

test('a save refuses a draft the router could not serve, and changes nothing', async () => {
  let res = await call('POST', '/settings/music-source', { mode: 'router', sources: [] });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /choose a music source/);
  res = await call('POST', '/settings/music-source', { mode: 'router', sources: [{ plugin: 'jellyfin', config: { url: 'http://jf.test' } }] });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /Jellyfin needs: API key/);
  res = await call('POST', '/settings/music-source', { mode: 'router', sources: [{ plugin: 'nope-plugin' }] });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /no music-source plugin named 'nope-plugin'/);
  assert.equal(config.navidrome.url, routerProc.url);
  assert.deepEqual(ms.readSelection(await setupConfig.loadSetupConfig()).sources.map((s) => s.plugin), ['navidrome']);
});

test('switching to another router source makes it the live Subsonic library', async () => {
  const res = await call('POST', '/settings/music-source', { mode: 'router', sources: [{ plugin: 'mock', config: { songMaxSec: 30 } }] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  assert.equal(res.body.switched, true);
  assert.equal(res.body.reconcile, 'pending', 'the carry-across walk waits for the busy tagger');
  assert.deepEqual(res.body.router.active.map((a: any) => [a.plugin, a.health.state]), [['mock', 'healthy']]);
  assert.equal(config.navidrome.url, routerProc.url);
  assert.equal(config.navidrome.user, ms.readRouterAuth()!.user);
  const routerConfig = JSON.parse(readFileSync(path.join(routerDir, 'config.json'), 'utf8'));
  assert.deepEqual(routerConfig.sources, [{ plugin: 'mock', config: { songMaxSec: 30 } }]);
  assert.ok(existsSync(path.join(stateRoot, 'music-source-switch.json')), 'the next walk will carry the library across');

  // The station's own Subsonic client now reaches the router's library.
  const subsonic = await import('../src/music/subsonic.js');
  assert.deepEqual(await subsonic.ping(), { ok: true });
  const songs = await subsonic.getRandomSongs({ size: 2 });
  assert.match(songs[0].id, /^mock-/);
});

test('the activity feed shows the station\'s own Subsonic calls and which source answered', async () => {
  assert.equal((await fetch(`${base}/settings/music-source/activity`)).status, 401, 'admin-only');
  const subsonic = await import('../src/music/subsonic.js');
  await subsonic.getRandomSongs({ size: 1 });
  const { status, body } = await call('GET', '/settings/music-source/activity');
  assert.equal(status, 200);
  const latest = body.requests.find((r: any) => r.endpoint === 'getRandomSongs');
  assert.ok(latest, 'the request reached the feed');
  assert.equal(latest.client, 'controller');
  assert.equal(latest.state, 'ok');
  assert.ok(latest.calls.some((c: any) => c.source === 'mock' && c.op === 'randomSongs'));
  assert.ok(!JSON.stringify(body).includes(ms.readRouterAuth()!.pass), 'no credential rides the feed');
  // The status the page also reads says what the active plugin supports.
  const mock = (await call('GET', '/settings/music-source')).body.router.plugins.find((p: any) => p.name === 'mock');
  assert.equal(mock.capabilities.similarSongs, true);
});

// #1827 review: the router is the one step that can still refuse a selection
// (a plugin that throws on start-up). The save used to persist setup-config,
// repoint the live connection and write a switch marker first, then answer
// ok:false while the router kept serving the previous source.
test('a selection the router refuses at start-up is rolled back, not half-applied', async () => {
  const dir = path.join(routerDir, 'plugins', 'explodes');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'subwave-source.json'), JSON.stringify({ name: 'explodes', label: 'Explodes', version: '1.0.0', apiVersion: 1, idPrefix: 'exp', entry: 'index.mjs', config: [] }));
  writeFileSync(path.join(dir, 'index.mjs'), 'export default () => { throw new Error("cannot reach the backend at start-up"); };\n');
  assert.equal((await call('POST', '/settings/music-source/rescan')).status, 200);

  const before = {
    setup: readFileSync(path.join(stateRoot, 'setup-config.json'), 'utf8'),
    router: readFileSync(path.join(routerDir, 'config.json'), 'utf8'),
    marker: readFileSync(path.join(stateRoot, 'music-source-switch.json'), 'utf8'),
    live: { ...config.navidrome },
  };
  const res = await call('POST', '/settings/music-source', { mode: 'router', sources: [{ plugin: 'explodes', config: {} }] });
  assert.equal(res.body.ok, false);
  assert.match(res.body.error, /cannot reach the backend at start-up/);
  assert.equal(res.body.switched, false);
  assert.deepEqual(res.body.sources.map((s: any) => s.plugin), ['mock'], 'the reply shows what is still stored');

  assert.equal(readFileSync(path.join(stateRoot, 'setup-config.json'), 'utf8'), before.setup);
  assert.equal(readFileSync(path.join(routerDir, 'config.json'), 'utf8'), before.router, 'the router config is restored');
  assert.equal(readFileSync(path.join(stateRoot, 'music-source-switch.json'), 'utf8'), before.marker, 'no marker for a library that never went live');
  assert.deepEqual({ ...config.navidrome }, before.live);
  assert.equal(ms.currentSelection().sources[0]!.plugin, 'mock');
  const got = await call('GET', '/settings/music-source');
  assert.equal(got.body.router.configError, null, 'the restored config is the one being served');
  assert.deepEqual(got.body.router.active.map((a: any) => a.plugin), ['mock'], 'still serving the previous source');
  rmSync(dir, { recursive: true, force: true });
});

test('secrets stay in the process; a blank secret keeps the stored one', async () => {
  let res = await call('POST', '/settings/music-source', {
    mode: 'router',
    sources: [{ plugin: 'jellyfin', config: { url: jfUrl, apiKey: JF_KEY } }],
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true, JSON.stringify(res.body));
  assert.ok(!JSON.stringify(res.body).includes(JF_KEY));
  assert.equal(res.body.router.active[0].health.state, 'healthy');
  const got = await call('GET', '/settings/music-source');
  assert.ok(!JSON.stringify(got.body).includes(JF_KEY));
  assert.deepEqual(got.body.sources[0].secretsSet, ['apiKey']);
  assert.equal(got.body.sources[0].config.url, jfUrl);

  // The fake answers only the right key, so this save passing proves the
  // stored one travelled.
  res = await call('POST', '/settings/music-source', {
    mode: 'router',
    sources: [{ plugin: 'jellyfin', config: { url: jfUrl, apiKey: '', user: 'radio' } }],
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true, JSON.stringify(res.body));
  let stored = ms.readSelection(await setupConfig.loadSetupConfig()).sources[0]!;
  assert.equal(stored.config.apiKey, JF_KEY, 'kept: same server');
  assert.equal(stored.config.user, 'radio');

  // A new server needs its key typed again: the stored one is not sent there.
  res = await call('POST', '/settings/music-source', {
    mode: 'router',
    sources: [{ plugin: 'jellyfin', config: { url: 'http://127.0.0.1:10', apiKey: '' } }],
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /Jellyfin needs: API key/);
  stored = ms.readSelection(await setupConfig.loadSetupConfig()).sources[0]!;
  assert.equal(stored.config.url, jfUrl, 'nothing saved');
});

// Switching away used to drop the source's settings, API key included, and
// the page had no way back short of typing them again.
test('a switch keeps the source it leaves on file, and coming back needs no key', async () => {
  let res = await call('POST', '/settings/music-source', { mode: 'router', sources: [{ plugin: 'mock', config: {} }] });
  assert.equal(res.body.ok, true, JSON.stringify(res.body));
  assert.deepEqual(res.body.previous, { mode: 'router', merge: false, plugins: ['jellyfin'] });
  const kept = res.body.remembered.find((r: any) => r.plugin === 'jellyfin');
  assert.equal(kept.config.url, jfUrl);
  assert.deepEqual(kept.secretsSet, ['apiKey']);
  assert.ok(!JSON.stringify(res.body).includes(JF_KEY));
  const routerConfig = readFileSync(path.join(routerDir, 'config.json'), 'utf8');
  assert.ok(!routerConfig.includes(JF_KEY), 'a source the station left is not handed to the router');

  // A Test of the remembered source borrows its key too, for the same server.
  const tested = await call('POST', '/settings/music-source/test', { plugin: 'jellyfin', config: { url: jfUrl, apiKey: '' } });
  assert.equal(tested.body.ok, true, JSON.stringify(tested.body));

  res = await call('POST', '/settings/music-source', { mode: 'router', sources: [{ plugin: 'jellyfin', config: { url: jfUrl, apiKey: '', user: 'radio' } }] });
  assert.equal(res.body.ok, true, JSON.stringify(res.body));
  assert.deepEqual(res.body.previous, { mode: 'router', merge: false, plugins: ['mock'] });
  assert.ok(!res.body.remembered.some((r: any) => r.plugin === 'jellyfin'), 'live again, so no longer only remembered');
  assert.equal(ms.readSelection(await setupConfig.loadSetupConfig()).sources[0]!.config.apiKey, JF_KEY);
});

// The manifest check only proves the form is filled in. A wrong key used to
// save, point the station at a source that answered 401, and starve it at the
// next track; now the source must answer before it goes live.
test('a source that does not answer is refused, and the station keeps the one it has', async () => {
  const before = {
    setup: readFileSync(path.join(stateRoot, 'setup-config.json'), 'utf8'),
    router: readFileSync(path.join(routerDir, 'config.json'), 'utf8'),
    live: { ...config.navidrome },
  };
  for (const [draft, why] of [
    [{ url: jfUrl, apiKey: 'a-typo' }, /Jellyfin is not answering.*401/],
    [{ url: 'http://127.0.0.1:9', apiKey: JF_KEY }, /Jellyfin is not answering/],
  ] as const) {
    const res = await call('POST', '/settings/music-source', { mode: 'router', sources: [{ plugin: 'jellyfin', config: draft }] });
    assert.equal(res.body.ok, false, JSON.stringify(res.body));
    assert.match(res.body.error, why);
    assert.equal(res.body.switched, false);
    assert.equal(readFileSync(path.join(stateRoot, 'setup-config.json'), 'utf8'), before.setup, 'nothing saved');
    assert.equal(readFileSync(path.join(routerDir, 'config.json'), 'utf8'), before.router, 'the router config is restored');
    assert.deepEqual({ ...config.navidrome }, before.live);
    const got = await call('GET', '/settings/music-source');
    assert.deepEqual(got.body.router.active.map((a: any) => [a.plugin, a.health.state]), [['jellyfin', 'healthy']], 'still serving the working source');
  }
});

test('a draft test reports health without saving it', async () => {
  const res = await call('POST', '/settings/music-source/test', { plugin: 'mock', config: {} });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.stats.songs, 261);
  assert.equal(res.body.capabilities.playlists, true);
  // Uses the stored secret when the draft leaves it blank — for the stored server only.
  const jf = await call('POST', '/settings/music-source/test', { plugin: 'jellyfin', config: { url: jfUrl } });
  assert.equal(jf.body.state, 'healthy', 'the stored key answered the fake, which takes only that key');
  const elsewhere = await call('POST', '/settings/music-source/test', { plugin: 'jellyfin', config: { url: 'http://127.0.0.1:11' } });
  assert.equal(elsewhere.body.state, 'not-configured', 'no stored key travels to another server');
  assert.equal(ms.readSelection(await setupConfig.loadSetupConfig()).sources[0]!.plugin, 'jellyfin', 'nothing was saved');
});

test('the direct Navidrome section saves without hijacking a router-mode station', async () => {
  const res = await call('POST', '/settings/navidrome', { url: 'http://navidrome2.test:4533' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, live: false });
  assert.equal(config.navidrome.url, routerProc.url, 'still the router');
  const settings = await call('GET', '/settings');
  assert.equal(settings.body.navidrome.url, 'http://navidrome2.test:4533', 'the section shows the stored connection');
  assert.equal(settings.body.navidrome.user, 'nd-user');
  assert.equal(settings.body.musicMode, 'router');
});

test('rescan picks up a plugin dropped into state/router/plugins', async () => {
  cpSync(path.join(ROUTER_ROOT, 'scripts/fixtures/plugins/good'), path.join(routerDir, 'plugins', 'good'), { recursive: true });
  const res = await call('POST', '/settings/music-source/rescan');
  assert.equal(res.status, 200);
  assert.ok(res.body.router.plugins.some((p: any) => p.name === 'good' && p.error === null && !p.builtin));
});

test('the plugin install routes: admin-only, GitHub links only, and off where installs are off', async () => {
  assert.equal((await fetch(`${base}/settings/music-source/plugins`)).status, 401);
  const view = await call('GET', '/settings/music-source/plugins');
  assert.equal(view.body.enabled, true);
  assert.deepEqual(view.body.pending, []);
  // The plugin the rescan test dropped in by hand is listed as installed.
  assert.ok(view.body.installed.some((p: any) => p.name === 'good' && p.onAir === false));

  let res = await call('POST', '/settings/music-source/plugins/fetch', { url: 'https://example.com/acme/plugin' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /only https:\/\/github\.com/);
  res = await call('POST', '/settings/music-source/plugins/good/install', { sha256: 'nope' });
  assert.equal(res.status, 400);
  res = await call('POST', '/settings/music-source/plugins/good/install', { sha256: 'a'.repeat(64) });
  assert.equal(res.status, 404, 'nothing pending under that name');
  res = await call('DELETE', '/settings/music-source/plugins/good/pending');
  assert.equal(res.status, 404);

  process.env.MUSIC_PLUGIN_INSTALL = 'off';
  try {
    res = await call('POST', '/settings/music-source/plugins/fetch', { url: 'https://github.com/acme/plugin' });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'plugin-install-off');
    assert.equal((await call('DELETE', '/settings/music-source/plugins/good')).status, 403);
    assert.equal((await call('GET', '/settings/music-source/plugins')).body.enabled, false);
  } finally {
    delete process.env.MUSIC_PLUGIN_INSTALL;
  }

  // Removing an installed plugin the station does not play from.
  res = await call('DELETE', '/settings/music-source/plugins/good');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(!res.body.installed.some((p: any) => p.name === 'good'));
  assert.ok(!existsSync(path.join(routerDir, 'plugins', 'good')));
});

test('going direct to Navidrome restores the stored connection and idles the router', async () => {
  const res = await call('POST', '/settings/music-source', { mode: 'navidrome' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(config.navidrome.url, 'http://navidrome2.test:4533');
  assert.equal(config.navidrome.user, 'nd-user');
  const routerConfig = JSON.parse(readFileSync(path.join(routerDir, 'config.json'), 'utf8'));
  assert.deepEqual(routerConfig.sources, []);
  // The router sources are kept on file for next time.
  assert.equal(ms.readSelection(await setupConfig.loadSetupConfig()).sources[0]!.plugin, 'jellyfin');
});

test('back behind the router, the station\'s Navidrome is the same library, and its connection saves live', async () => {
  // The station's Navidrome answers health, so the selection can go live.
  const saved = await call('POST', '/settings/navidrome', { url: ndUrl, user: 'nd-user', pass: 'nd-pass' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const markerPath = path.join(stateRoot, 'music-source-switch.json');
  const marker = () => (existsSync(markerPath) ? readFileSync(markerPath, 'utf8') : null);
  const before = marker();
  let res = await call('POST', '/settings/music-source', { mode: 'router', sources: [{ plugin: 'navidrome', config: {} }] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true, JSON.stringify(res.body));
  assert.equal(res.body.switched, false, 'direct and behind the router publish the same ids');
  assert.equal(marker(), before, 'no new switch marker');
  assert.equal(config.navidrome.url, routerProc.url);
  const routed = () => JSON.parse(readFileSync(path.join(routerDir, 'config.json'), 'utf8')).sources;
  assert.deepEqual(routed(), [{ plugin: 'navidrome', config: { url: ndUrl, user: 'nd-user', password: 'nd-pass' }, rawIds: true }]);

  // A new login for the station's Navidrome reaches the router at once.
  res = await call('POST', '/settings/navidrome', { user: 'nd-user-2' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { ok: true });
  assert.equal(routed()[0].config.user, 'nd-user-2');
  assert.equal(config.navidrome.url, routerProc.url, 'still the router');
});

test('saving Navidrome credentials during an outage updates the active fallback and preserves recovery', async () => {
  const markerPath = path.join(stateRoot, 'music-source-switch.json');
  const beforeMarker = readFileSync(markerPath, 'utf8');
  let routerUp = false;
  const deps = {
    probeRouter: async () => ({ ok: routerUp, reason: routerUp ? undefined : 'ECONNREFUSED' }),
    probeDirect: async () => true,
    afterSwitch() {},
  };
  failover.resetFailover();
  await failover.failoverTick(deps);
  assert.equal(await failover.failoverTick(deps), 'activate');
  const beforeFailover = failover.failoverState();
  const stopped = new Promise<void>((resolve) => routerProc.child.once('exit', () => resolve()));
  routerProc.stop();
  await stopped;

  const updated = { url: 'http://127.0.0.1:9', user: 'updated-user', pass: 'updated-password' };
  const saved = await call('POST', '/settings/navidrome', updated);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body, { ok: true });
  const direct = { url: updated.url, user: updated.user, password: updated.pass };
  const liveConnection = () => ({ url: config.navidrome.url, user: config.navidrome.user, password: config.navidrome.password });
  assert.deepEqual(liveConnection(), direct);
  assert.deepEqual(failover.failoverState(), beforeFailover, 'saving keeps the outage state');
  for (let i = 0; i < 3; i++) assert.equal(await failover.failoverTick(deps), 'hold');
  assert.deepEqual(liveConnection(), direct, 'outage checks keep using the saved credentials');
  const routerConfig = JSON.parse(readFileSync(path.join(routerDir, 'config.json'), 'utf8'));
  assert.deepEqual(routerConfig.sources[0].config, direct);
  assert.equal(readFileSync(markerPath, 'utf8'), beforeMarker, 'a credential save is not a source switch');

  routerUp = true;
  assert.equal(await failover.failoverTick(deps), 'hold');
  assert.equal(await failover.failoverTick(deps), 'restore');
  assert.equal(config.navidrome.url, routerProc.url);
  assert.equal(failover.failoverState().active, false);
});

test('the booth line names the track blocks a switch could not place', () => {
  assert.equal(
    switchBlocksMessage({ count: 3, tracks: [{ name: 'Lost Song', artist: 'Nobody' }, { name: 'Other', artist: null }] }),
    'Music source switch: 3 blocked tracks were not found on the new source (Lost Song — Nobody; Other and 1 more) — if they are there under different names, block them again',
  );
  assert.match(switchBlocksMessage({ count: 1, tracks: [] }), /^Music source switch: 1 blocked track was not found/);
});
