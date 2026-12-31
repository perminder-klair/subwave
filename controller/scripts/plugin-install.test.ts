// Installing a music-source plugin from the admin page (setup/plugin-install.ts):
// what may be fetched, that nothing fetched can run before the operator
// confirms the digest they were shown, and that a plugin the router refuses
// leaves the station exactly as it was.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import AdmZip from 'adm-zip';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir('subwave-plugin-install-');
process.env.STATE_DIR = stateRoot;

const policy = await import('../src/setup/plugin-install-policy.js');
const install = await import('../src/setup/plugin-install.js');
type Deps = import('../src/setup/plugin-install.js').InstallDeps;
type View = import('../src/setup/plugin-install.js').RouterPluginView;

after(() => removeTempDir(stateRoot));

const COMMIT = 'a'.repeat(40);
const manifest = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'emby', label: 'Emby', version: '1.2.0', apiVersion: 1, idPrefix: 'emby', ...over });

/** A GitHub repository archive: everything under one `<repo>-<ref>/` folder. */
function repoZip(files: Record<string, string>, { top = 'plugin-main', link }: { top?: string; link?: string } = {}): Buffer {
  const zip = new AdmZip();
  for (const [rel, body] of Object.entries(files)) zip.addFile(`${top}/${rel}`, Buffer.from(body));
  if (link) {
    zip.addFile(`${top}/${link}`, Buffer.from('/etc/passwd'));
    zip.getEntry(`${top}/${link}`)!.attr = (0o120777 << 16) >>> 0;
  }
  return zip.toBuffer();
}

interface World {
  deps: Deps;
  dir: string;
  asked: string[];
  router: { plugins: View[]; refuse?: string; rescans: number };
}

let n = 0;
function world(zip: Buffer | null, opts: { commit?: string | null; onAir?: string[]; plugins?: View[] } = {}): World {
  const dir = path.join(stateRoot, `w${n++}`, 'plugins');
  mkdirSync(dir, { recursive: true });
  const asked: string[] = [];
  const router: World['router'] = { plugins: opts.plugins ?? [], rescans: 0 };
  const deps: Deps = {
    pluginsDir: dir,
    fetch: (async (url: string) => {
      asked.push(String(url));
      if (String(url).startsWith('https://api.github.com/')) {
        return opts.commit === null ? new Response('rate limited', { status: 403 }) : new Response(opts.commit ?? COMMIT);
      }
      return zip ? new Response(new Uint8Array(zip)) : new Response('Not Found', { status: 404 });
    }) as typeof fetch,
    plugins: async () => router.plugins,
    // The router's own scan, reduced to what matters here: a folder with a manifest is a plugin.
    rescan: async () => {
      router.rescans++;
      const found: View[] = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => {
          const m = JSON.parse(readFileSync(path.join(dir, d.name, 'subwave-source.json'), 'utf8'));
          return { name: m.name, label: m.label, version: m.version, builtin: false, error: router.refuse && m.version !== '1.0.0' ? router.refuse : null };
        });
      router.plugins = [...router.plugins.filter((p) => p.builtin), ...found];
      return router.plugins;
    },
    onAir: async () => opts.onAir ?? [],
  };
  return { deps, dir, asked, router };
}

test('only a GitHub repository or folder link can be fetched', () => {
  const ok = (s: string) => {
    const r = policy.parseGithubLink(s);
    assert.ok(r.ok, `${s}: ${!r.ok && r.error}`);
    return r.ok ? r.link : null;
  };
  assert.deepEqual(ok('https://github.com/acme/subwave-source-emby'), { owner: 'acme', repo: 'subwave-source-emby' });
  assert.deepEqual(ok('github.com/acme/emby.git'), { owner: 'acme', repo: 'emby' });
  assert.deepEqual(ok('https://github.com/acme/plugins/tree/main/sources/emby'), { owner: 'acme', repo: 'plugins', ref: 'main', subdir: 'sources/emby' });
  assert.deepEqual(ok('https://github.com/acme/emby/tree/v1.2.0'), { owner: 'acme', repo: 'emby', ref: 'v1.2.0' });
  for (const bad of [
    '',
    'http://github.com/acme/emby',
    'https://gitlab.com/acme/emby',
    'https://github.com.evil.example/acme/emby',
    'https://user:pw@github.com/acme/emby',
    'https://github.com:8443/acme/emby',
    'https://github.com/acme',
    'https://github.com/acme/emby/blob/main/index.mjs',
    'https://github.com/acme/emby/archive/refs/heads/main.zip',
    'https://github.com/acme/emby/tree/main/..%2F..%2Fetc',
    'https://github.com/acme/emby/tree/main/a%2Fb',
    'http://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
  ]) {
    assert.equal(policy.parseGithubLink(bad).ok, false, bad);
  }
  assert.equal(policy.githubReviewUrl({ owner: 'a', repo: 'b', ref: 'main', subdir: 'x y/z' }, COMMIT), `https://github.com/a/b/tree/${COMMIT}/x%20y/z`);
  assert.equal(policy.githubReviewUrl({ owner: 'a', repo: 'b' }, null), 'https://github.com/a/b');
});

test('the digest covers every path and byte, in any order', () => {
  const a = { rel: 'a.mjs', sha256: policy.sha256Hex('one') };
  const b = { rel: 'b.mjs', sha256: policy.sha256Hex('two') };
  assert.equal(policy.bundleDigest([a, b]), policy.bundleDigest([b, a]));
  assert.notEqual(policy.bundleDigest([a, b]), policy.bundleDigest([a, { ...b, sha256: policy.sha256Hex('TWO') }]));
  assert.notEqual(policy.bundleDigest([a, b]), policy.bundleDigest([a, { ...b, rel: 'c.mjs' }]));
  assert.notEqual(policy.bundleDigest([a, b]), policy.bundleDigest([a]));
});

test('a fetched plugin lands in quarantine, described, and asks only GitHub', async () => {
  const w = world(repoZip({ 'subwave-source.json': manifest(), 'index.mjs': 'export default () => ({})', 'src/a.mjs': '//' }));
  const p = await install.fetchPlugin('https://github.com/acme/subwave-source-emby', w.deps);
  assert.equal(p.name, 'emby');
  assert.equal(p.version, '1.2.0');
  assert.equal(p.replaces, null);
  assert.equal(p.source.commit, COMMIT);
  assert.equal(p.source.url, `https://github.com/acme/subwave-source-emby/tree/${COMMIT}`);
  assert.deepEqual(p.files.map((f) => f.rel), ['index.mjs', 'src/a.mjs', 'subwave-source.json']);
  assert.match(p.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(w.asked, [
    'https://api.github.com/repos/acme/subwave-source-emby/commits/HEAD',
    `https://codeload.github.com/acme/subwave-source-emby/zip/${COMMIT}`,
  ]);
  // Quarantined: a dot-folder the router's loader never scans, and nothing live.
  assert.ok(existsSync(path.join(w.dir, '.pending', 'emby', 'index.mjs')));
  assert.ok(!existsSync(path.join(w.dir, 'emby')));
  assert.equal(w.router.rescans, 0, 'a fetch never asks the router to load anything');
  assert.deepEqual((await install.listPending(w.deps)).map((x) => x.name), ['emby']);
});

test('a folder link installs that folder, and an unknown commit falls back to the ref', async () => {
  const w = world(repoZip({ 'README.md': '#', 'sources/emby/subwave-source.json': manifest(), 'sources/emby/index.mjs': '//' }), { commit: null });
  const p = await install.fetchPlugin('https://github.com/acme/plugins/tree/main/sources/emby', w.deps);
  assert.deepEqual(p.files.map((f) => f.rel), ['index.mjs', 'subwave-source.json']);
  assert.equal(p.source.commit, null);
  assert.equal(p.source.url, 'https://github.com/acme/plugins/tree/main/sources/emby');
  assert.equal(w.asked[1], 'https://codeload.github.com/acme/plugins/zip/main');
});

test('what cannot be copied safely is refused, and leaves nothing behind', async () => {
  const cases: Array<[string, Buffer | null, RegExp]> = [
    ['no manifest', repoZip({ 'index.mjs': '//' }), /no subwave-source\.json/],
    ['bad json', repoZip({ 'subwave-source.json': '{' }), /not valid JSON/],
    ['bad name', repoZip({ 'subwave-source.json': manifest({ name: '../evil' }) }), /cannot be a plugin folder/],
    ['dot name', repoZip({ 'subwave-source.json': manifest({ name: '.pending' }) }), /cannot be a plugin folder/],
    ['symlink', repoZip({ 'subwave-source.json': manifest() }, { link: 'secrets' }), /link or a special file/],
    ['missing repo', null, /no such repository/],
  ];
  for (const [label, zip, why] of cases) {
    const w = world(zip);
    await assert.rejects(install.fetchPlugin('https://github.com/acme/emby', w.deps), why, label);
    assert.deepEqual(await install.listPending(w.deps), [], label);
    assert.ok(!existsSync(path.join(w.dir, 'emby')), label);
  }
  const builtin = world(repoZip({ 'subwave-source.json': manifest({ name: 'jellyfin' }) }), { plugins: [{ name: 'jellyfin', builtin: true, error: null }] });
  await assert.rejects(install.fetchPlugin('https://github.com/acme/emby', builtin.deps), /built-in source/);
  await assert.rejects(install.fetchPlugin('https://evil.example/acme/emby', world(null).deps), /only https:\/\/github\.com/);
  // A path that climbs out is refused by name, never written.
  assert.match(policy.unsafePluginPath('../../etc/cron.d/x') ?? '', /climbs out/);
  assert.match(policy.unsafePluginPath('/etc/passwd') ?? '', /absolute/);
  assert.equal(policy.unsafePluginPath('src/a.mjs'), null);
});

test('an install needs the digest that was reviewed, and a changed pending plugin is refused', async () => {
  const w = world(repoZip({ 'subwave-source.json': manifest(), 'index.mjs': 'export default () => ({})' }));
  const p = await install.fetchPlugin('https://github.com/acme/emby', w.deps);
  await assert.rejects(install.installPending('emby', 'f'.repeat(64), w.deps), /changed since you reviewed/);
  // Swapped after the review: the digest on disk no longer matches what was shown.
  writeFileSync(path.join(w.dir, '.pending', 'emby', 'index.mjs'), 'process.exit(1)');
  await assert.rejects(install.installPending('emby', p.sha256, w.deps), /changed since you reviewed/);
  assert.ok(!existsSync(path.join(w.dir, 'emby')), 'nothing went live');
  assert.equal(w.router.rescans, 0);
  await assert.rejects(install.installPending('nope', p.sha256, w.deps), /no plugin waiting/);
});

test('a confirmed plugin goes live, and an update replaces the installed version', async () => {
  const w = world(repoZip({ 'subwave-source.json': manifest({ version: '1.0.0' }), 'index.mjs': '// v1', 'old.mjs': '//' }));
  let p = await install.fetchPlugin('https://github.com/acme/emby', w.deps);
  let done = await install.installPending('emby', p.sha256, w.deps);
  assert.equal(done.plugin.version, '1.0.0');
  assert.equal(done.replaced, null);
  assert.ok(existsSync(path.join(w.dir, 'emby', 'old.mjs')));
  assert.deepEqual(await install.listPending(w.deps), [], 'no longer pending');

  const w2 = { ...w, deps: { ...w.deps, fetch: world(repoZip({ 'subwave-source.json': manifest(), 'index.mjs': '// v1.2' })).deps.fetch } };
  p = await install.fetchPlugin('https://github.com/acme/emby', w2.deps);
  assert.equal(p.replaces, '1.0.0', 'the review says what it replaces');
  done = await install.installPending('emby', p.sha256, w2.deps);
  assert.equal(done.plugin.version, '1.2.0');
  assert.equal(done.replaced, '1.0.0');
  assert.ok(!existsSync(path.join(w.dir, 'emby', 'old.mjs')), 'the old copy is replaced whole, not merged into');
  assert.ok(!existsSync(path.join(w.dir, '.replaced', 'emby')));
});

test('a plugin the router refuses is taken out, and the version it replaced is back', async () => {
  const w = world(repoZip({ 'subwave-source.json': manifest({ version: '1.0.0' }), 'index.mjs': '// v1' }));
  let p = await install.fetchPlugin('https://github.com/acme/emby', w.deps);
  await install.installPending('emby', p.sha256, w.deps);

  const deps = { ...w.deps, fetch: world(repoZip({ 'subwave-source.json': manifest(), 'index.mjs': 'throw 1' })).deps.fetch };
  p = await install.fetchPlugin('https://github.com/acme/emby', deps);
  w.router.refuse = 'the module threw on import';
  await assert.rejects(install.installPending('emby', p.sha256, deps), /router refused the plugin.*version you had is back.*threw on import/);
  assert.equal(readFileSync(path.join(w.dir, 'emby', 'index.mjs'), 'utf8'), '// v1');
  assert.equal(w.router.plugins.find((x) => x.name === 'emby')?.version, '1.0.0', 'and the router is serving it again');
  // Still in quarantine, so the operator can read why and discard it.
  assert.deepEqual((await install.listPending(deps)).map((x) => x.version), ['1.2.0']);
  assert.equal(await install.discardPending('emby', deps), true);
  assert.deepEqual(await install.listPending(deps), []);
  assert.equal(await install.discardPending('emby', deps), false);
});

test('a plugin on air cannot be removed; one that is not is removed, its data left alone', async () => {
  const w = world(repoZip({ 'subwave-source.json': manifest(), 'index.mjs': '//' }), { onAir: ['emby'] });
  const p = await install.fetchPlugin('https://github.com/acme/emby', w.deps);
  await install.installPending('emby', p.sha256, w.deps);
  const data = path.join(w.dir, '..', 'data', 'emby');
  mkdirSync(data, { recursive: true });
  await assert.rejects(install.removePlugin('emby', w.deps), /playing from this plugin/);
  assert.ok(existsSync(path.join(w.dir, 'emby')));
  await install.removePlugin('emby', { ...w.deps, onAir: async () => [] });
  assert.ok(!existsSync(path.join(w.dir, 'emby')));
  assert.ok(existsSync(data));
  await assert.rejects(install.removePlugin('emby', w.deps), /No installed plugin/);
  await assert.rejects(install.removePlugin('../x', w.deps), /invalid plugin name/);
});

test('installs are off on a hosted station and under MUSIC_PLUGIN_INSTALL=off', () => {
  assert.deepEqual(install.installAvailability(), { enabled: true, reason: null });
  process.env.MUSIC_PLUGIN_INSTALL = 'off';
  assert.equal(install.installAvailability().enabled, false);
  delete process.env.MUSIC_PLUGIN_INSTALL;
  process.env.SUBWAVE_HOSTED = '1';
  assert.match(install.installAvailability().reason ?? '', /hosted/);
  delete process.env.SUBWAVE_HOSTED;
});
