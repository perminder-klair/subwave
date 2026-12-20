// Installing a music-source plugin from the admin page.
//
// A plugin is code the router runs, and until now it arrived only by a root
// copy on the host (or the CLI, which does that copy through a one-off
// controller container). This is the same copy, started from the browser, with
// the review step skills already have for their own code (skills/install.ts):
//
//   1. FETCH. The controller downloads a public GitHub repository (or a folder
//      in one) and unpacks the plugin into plugins/.pending/<name>/. The
//      router's loader skips dot-folders, so nothing fetched can run.
//   2. REVIEW. The admin page shows the name, version, files, the page on
//      GitHub at the commit that was fetched, and one digest of the content.
//   3. INSTALL. The operator confirms with that digest. The pending folder is
//      digested again from disk, and only an unchanged one is moved into
//      plugins/<name>/, the first moment any of it can run. The router rescans
//      and is the one judge of the plugin, as it is for the CLI: a plugin it
//      refuses is taken out again and the copy it replaced is put back.
//
// The plugins folder is root's and stays root's (setup/music-source.ts
// handRouterState): plugin code, which runs as the router's unprivileged user,
// can still never rewrite a plugin. What changes is who can start an install:
// the admin password, where it took a shell before. So the routes take the
// password itself, never an operator token; a hosted station has no installs;
// and MUSIC_PLUGIN_INSTALL=off (env only) turns the whole thing off.
//
// Only what the copy needs to be safe is checked here: a name that can be a
// folder, plain files, sane sizes. The manifest's own rules stay the loader's
// (router/src/host/manifest.ts) and are never restated.

import AdmZip from 'adm-zip';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { envEnum } from '../util/env.js';
import { writeFileAtomic } from '../util/atomic-file.js';
import { declaredSize, readZipEntryCapped } from '../util/zip-entry.js';
import { pendingMusicPluginSchema, type PendingMusicPlugin } from '../schemas/music-source.js';
import { isHosted } from './hosted.js';
import {
  PLUGIN_MANIFEST,
  PLUGIN_MAX_BYTES,
  PLUGIN_MAX_FILES,
  PLUGIN_ZIP_MAX_BYTES,
  PLUGIN_ZIP_MAX_ENTRIES,
  bundleDigest,
  githubReviewUrl,
  installableName,
  parseGithubLink,
  sha256Hex,
  unsafePluginPath,
  type GithubLink,
} from './plugin-install-policy.js';

const FETCH_TIMEOUT_MS = 30_000;
const PENDING = '.pending';
const REPLACED = '.replaced';

/** A refusal the operator can act on, with the HTTP status it answers as. */
export class PluginInstallError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'PluginInstallError';
  }
}

export interface RouterPluginView {
  name: string;
  label?: string;
  version?: string;
  builtin: boolean;
  error: string | null;
}

export interface InstallDeps {
  /** state/router/plugins. */
  pluginsDir: string;
  fetch: typeof fetch;
  /** The router's plugins as it last scanned them. */
  plugins(): Promise<RouterPluginView[]>;
  /** Rescan, then the router's plugins. */
  rescan(): Promise<RouterPluginView[]>;
  /** Plugins the station plays from now. */
  onAir(): Promise<string[]>;
}

/** Whether installs are offered on this station, and why not. */
export function installAvailability(): { enabled: boolean; reason: string | null } {
  if (envEnum('MUSIC_PLUGIN_INSTALL', ['on', 'off'] as const, 'on') === 'off') {
    return { enabled: false, reason: 'Installing plugins from the admin page is turned off on this station (MUSIC_PLUGIN_INSTALL=off).' };
  }
  if (isHosted()) return { enabled: false, reason: 'Plugins cannot be installed on a hosted station.' };
  return { enabled: true, reason: null };
}

// One install operation at a time: a fetch and an install of the same plugin
// must not interleave on the pending folder.
let chain: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

/** The useful part of a thrown value: a network cause's code, else its message. */
function why(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as Error & { cause?: { code?: unknown } }).cause;
  return typeof cause?.code === 'string' ? cause.code : err.message || err.name;
}

const pendingDir = (deps: InstallDeps, name: string) => path.join(deps.pluginsDir, PENDING, name);
const pendingMeta = (deps: InstallDeps, name: string) => path.join(deps.pluginsDir, PENDING, `${name}.json`);

// --- fetch ---------------------------------------------------------------------

const GITHUB_HEADERS = { 'user-agent': 'subwave-plugin-install', accept: 'application/vnd.github.sha' };

/** The commit a ref points at, or null when GitHub would not say (rate limit, outage). 404 is a refusal. */
async function resolveCommit(link: GithubLink, deps: InstallDeps): Promise<string | null> {
  const url = `https://api.github.com/repos/${link.owner}/${link.repo}/commits/${encodeURIComponent(link.ref ?? 'HEAD')}`;
  let res: Response;
  try {
    res = await deps.fetch(url, { headers: GITHUB_HEADERS, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    return null;
  }
  if (res.status === 404 || res.status === 422) {
    await res.body?.cancel().catch(() => {});
    throw new PluginInstallError('GitHub has no such repository, branch or tag. A private repository cannot be installed from here.', 404);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const sha = (await res.text()).trim();
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

async function downloadZip(link: GithubLink, at: string, deps: InstallDeps): Promise<Buffer> {
  const url = `https://codeload.github.com/${link.owner}/${link.repo}/zip/${encodeURIComponent(at)}`;
  let res: Response;
  try {
    res = await deps.fetch(url, { headers: { 'user-agent': GITHUB_HEADERS['user-agent'] }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    throw new PluginInstallError(`GitHub could not be reached (${why(err)}).`, 502);
  }
  if (res.status === 404) {
    await res.body?.cancel().catch(() => {});
    throw new PluginInstallError('GitHub has no such repository, branch or tag. A private repository cannot be installed from here.', 404);
  }
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {});
    throw new PluginInstallError(`GitHub answered HTTP ${res.status} for the download.`, 502);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > PLUGIN_ZIP_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new PluginInstallError(`That repository is over ${PLUGIN_ZIP_MAX_BYTES / 1024 / 1024} MB, too large to be a plugin.`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

interface PluginFile {
  rel: string;
  data: Buffer;
}

/** The plugin's files out of a repository archive: plain files under the plugin's folder, `.git` left behind. */
export function pluginFilesFromZip(zipBytes: Buffer, subdir: string | undefined): PluginFile[] {
  let zip: AdmZip;
  try {
    zip = new AdmZip(zipBytes);
  } catch {
    throw new PluginInstallError('GitHub sent something that is not a zip archive.', 502);
  }
  const entries = zip.getEntries();
  if (entries.length > PLUGIN_ZIP_MAX_ENTRIES) throw new PluginInstallError('That repository has too many files to be a plugin.');
  // GitHub wraps a repository in one top folder, `<repo>-<ref>/`.
  const tops = new Set(entries.map((e) => e.entryName.replace(/\\/g, '/').split('/')[0]));
  if (tops.size !== 1) throw new PluginInstallError('That archive is not laid out like a GitHub repository.', 502);
  const root = `${[...tops][0]}/${subdir ? `${subdir}/` : ''}`;

  const files: PluginFile[] = [];
  let total = 0;
  for (const e of entries) {
    const name = e.entryName.replace(/\\/g, '/');
    if (e.isDirectory || !name.startsWith(root)) continue;
    const rel = name.slice(root.length);
    if (rel === '.git' || rel.startsWith('.git/')) continue;
    const bad = unsafePluginPath(rel);
    if (bad) throw new PluginInstallError(`The plugin holds ${bad} (${rel}), so it is not installed.`);
    // The Unix file type, when the archive records one: only plain files are copied.
    const type = (e.attr >>> 16) & 0o170000;
    if (type !== 0 && type !== 0o100000) {
      throw new PluginInstallError(`${rel} is a link or a special file; a plugin is installed as plain files.`);
    }
    total += declaredSize(e);
    if (files.length >= PLUGIN_MAX_FILES || total > PLUGIN_MAX_BYTES) {
      throw new PluginInstallError(`The plugin is over ${PLUGIN_MAX_FILES} files or ${PLUGIN_MAX_BYTES / 1024 / 1024} MB, too large to install from here.`);
    }
    const data = readZipEntryCapped(e, PLUGIN_MAX_BYTES);
    if (!data) throw new PluginInstallError(`${rel} is larger than the archive says; the plugin is not installed.`);
    files.push({ rel, data });
  }
  if (!files.length) {
    throw new PluginInstallError(subdir ? `That repository has no folder ${subdir}.` : 'That repository is empty.', 404);
  }
  return files;
}

async function writeFiles(dir: string, files: readonly PluginFile[]): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o755 });
  for (const f of files) {
    const target = path.join(dir, f.rel);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
    await writeFile(target, f.data, { mode: 0o644, flag: 'wx' });
  }
}

/** Every file under `dir` with its digest, by reading the disk. Refuses anything that is not a plain file. */
async function digestDir(dir: string): Promise<{ rel: string; size: number; sha256: string }[]> {
  const out: { rel: string; size: number; sha256: string }[] = [];
  const walk = async (abs: string): Promise<void> => {
    for (const ent of await readdir(abs, { withFileTypes: true })) {
      const p = path.join(abs, ent.name);
      if (ent.isDirectory()) await walk(p);
      else if (ent.isFile()) {
        const data = await readFile(p);
        out.push({ rel: path.relative(dir, p).split(path.sep).join('/'), size: data.length, sha256: sha256Hex(data) });
      } else throw new PluginInstallError('The pending plugin holds something that is not a plain file; fetch it again.', 409);
    }
  };
  await walk(dir);
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/**
 * Fetch a plugin from GitHub into quarantine and describe it. Nothing fetched
 * can run: the router never loads the pending folder.
 */
export function fetchPlugin(input: string, deps: InstallDeps): Promise<PendingMusicPlugin> {
  return oneAtATime(async () => {
    const parsed = parseGithubLink(input);
    if (!parsed.ok) throw new PluginInstallError(parsed.error);
    const link = parsed.link;
    const commit = await resolveCommit(link, deps);
    const zipBytes = await downloadZip(link, commit ?? link.ref ?? 'HEAD', deps);
    const files = pluginFilesFromZip(zipBytes, link.subdir);

    const manifestFile = files.find((f) => f.rel === PLUGIN_MANIFEST);
    if (!manifestFile) {
      throw new PluginInstallError(`There is no ${PLUGIN_MANIFEST} ${link.subdir ? `in ${link.subdir}` : 'at the top of that repository'}, so it is not a plugin. If the plugin sits in a folder, link to that folder.`);
    }
    let manifest: Record<string, unknown>;
    try {
      const m = JSON.parse(manifestFile.data.toString('utf8')) as unknown;
      if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('not an object');
      manifest = m as Record<string, unknown>;
    } catch (err) {
      throw new PluginInstallError(`${PLUGIN_MANIFEST} is not valid JSON (${why(err)}).`);
    }
    const name = manifest.name;
    if (!installableName(name)) {
      throw new PluginInstallError(`The manifest name "${String(name ?? '')}" cannot be a plugin folder (lowercase letters, digits and dashes, 2 to 32 long).`);
    }
    const known = await deps.plugins().catch(() => [] as RouterPluginView[]);
    const clash = known.find((p) => p.name === name);
    if (clash?.builtin) throw new PluginInstallError(`"${name}" is the name of a built-in source, so this plugin could never load.`);

    const dir = pendingDir(deps, name);
    await writeFiles(dir, files);
    const digested = await digestDir(dir);
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
    const meta: PendingMusicPlugin = {
      name,
      label: text(manifest.label, 80) ?? name,
      version: text(manifest.version, 40) ?? '',
      apiVersion: typeof manifest.apiVersion === 'number' ? manifest.apiVersion : 0,
      description: text(manifest.description, 400) ?? '',
      source: {
        owner: link.owner,
        repo: link.repo,
        ref: link.ref ?? null,
        subdir: link.subdir ?? null,
        commit,
        url: githubReviewUrl(link, commit),
      },
      files: digested.map((f) => ({ rel: f.rel, size: f.size })),
      bytes: digested.reduce((n, f) => n + f.size, 0),
      sha256: bundleDigest(digested),
      fetchedAt: new Date().toISOString(),
      replaces: clash ? clash.version ?? '' : null,
    };
    await writeFileAtomic(pendingMeta(deps, name), JSON.stringify(meta, null, 2), { mode: 0o644 });
    return meta;
  });
}

// --- review --------------------------------------------------------------------

/** Plugins fetched and waiting for the operator. A record whose folder is gone is dropped. */
export async function listPending(deps: InstallDeps): Promise<PendingMusicPlugin[]> {
  const dir = path.join(deps.pluginsDir, PENDING);
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out: PendingMusicPlugin[] = [];
  for (const file of names.sort()) {
    try {
      const meta = pendingMusicPluginSchema.parse(JSON.parse(await readFile(path.join(dir, file), 'utf8')));
      if (`${meta.name}.json` === file && existsSync(pendingDir(deps, meta.name))) out.push(meta);
    } catch {
      /* an unreadable record is not offered */
    }
  }
  return out;
}

export function discardPending(name: string, deps: InstallDeps): Promise<boolean> {
  return oneAtATime(async () => {
    if (!installableName(name)) return false;
    const had = existsSync(pendingDir(deps, name)) || existsSync(pendingMeta(deps, name));
    await rm(pendingDir(deps, name), { recursive: true, force: true });
    await rm(pendingMeta(deps, name), { force: true });
    return had;
  });
}

// --- install -------------------------------------------------------------------

export interface InstallOutcome {
  plugin: RouterPluginView;
  replaced: string | null;
}

/**
 * Move a reviewed plugin into place and let the router judge it. `expected` is
 * the digest the operator was shown; a pending folder that no longer matches
 * (fetched again, or touched) is refused unread. A plugin the router refuses
 * is taken out and the copy it replaced is restored.
 */
export function installPending(name: string, expected: string, deps: InstallDeps): Promise<InstallOutcome> {
  return oneAtATime(async () => {
    if (!installableName(name)) throw new PluginInstallError(`invalid plugin name: ${name}`);
    const from = pendingDir(deps, name);
    if (!existsSync(from)) throw new PluginInstallError(`"${name}" has no plugin waiting to be installed.`, 404);
    if (bundleDigest(await digestDir(from)) !== expected) {
      throw new PluginInstallError('The pending plugin changed since you reviewed it. Review it again.', 409);
    }
    const before = await deps.plugins().catch(() => [] as RouterPluginView[]);
    const was = before.find((p) => p.name === name);
    if (was?.builtin) throw new PluginInstallError(`"${name}" is the name of a built-in source, so this plugin could never load.`);

    const live = path.join(deps.pluginsDir, name);
    const aside = path.join(deps.pluginsDir, REPLACED, name);
    const hadLive = existsSync(live);
    await rm(aside, { recursive: true, force: true });
    if (hadLive) {
      await mkdir(path.dirname(aside), { recursive: true, mode: 0o755 });
      await rename(live, aside);
    }
    const putBack = async () => {
      await rm(live, { recursive: true, force: true });
      if (hadLive) await rename(aside, live);
    };
    try {
      await rename(from, live);
      await chmod(live, 0o755);
    } catch (err) {
      await putBack().catch(() => {});
      throw err;
    }

    let verdict: RouterPluginView | undefined;
    let refusal: string | null = null;
    try {
      verdict = (await deps.rescan()).find((p) => p.name === name && !p.builtin);
      refusal = verdict ? verdict.error : 'the router did not list it after a rescan';
    } catch (err) {
      refusal = (err instanceof Error && err.message) || 'the music router is not reachable';
    }
    if (!verdict || refusal) {
      // Back into quarantine, so the operator can read the reason and discard it.
      await rename(live, from).catch(() => rm(live, { recursive: true, force: true }));
      if (hadLive) await rename(aside, live).catch(() => {});
      await deps.rescan().catch(() => {});
      throw new PluginInstallError(`The router refused the plugin, so it was not installed${hadLive ? ' and the version you had is back' : ''}: ${refusal}`, 422);
    }
    await rm(aside, { recursive: true, force: true });
    await rm(pendingMeta(deps, name), { force: true });
    return { plugin: verdict, replaced: hadLive ? was?.version ?? '' : null };
  });
}

// --- remove --------------------------------------------------------------------

/**
 * Remove an installed plugin's code. Refused while the station plays from it.
 * Its data folder (state/router/data/<name>) is the router's and is left alone.
 */
export function removePlugin(name: string, deps: InstallDeps): Promise<void> {
  return oneAtATime(async () => {
    if (!installableName(name)) throw new PluginInstallError(`invalid plugin name: ${name}`);
    const live = path.join(deps.pluginsDir, name);
    const isDir = await stat(live).then((s) => s.isDirectory(), () => false);
    if (!isDir) throw new PluginInstallError(`No installed plugin is named "${name}".`, 404);
    if ((await deps.onAir()).includes(name)) {
      throw new PluginInstallError('The station is playing from this plugin. Switch to another source first.', 409);
    }
    await rm(live, { recursive: true, force: true });
    await deps.rescan().catch(() => {});
  });
}
