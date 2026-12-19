// Installing a music-source plugin from the admin page: the decisions, with no
// file or network access, so each is tested on its own.
//
// What may be fetched is deliberately narrow: a public GitHub repository or a
// folder in one, the two things the community plugin directory links to. The
// controller then asks only api.github.com and codeload.github.com, hosts this
// module names itself, so an admin (or whoever has their password) cannot aim
// the controller's fetch at an address inside the operator's network. Any
// https archive URL would need its own answer to that, and is not accepted.

import { createHash } from 'node:crypto';
import { MUSIC_PLUGIN_NAME_RE } from '../schemas/music-source.js';

export const PLUGIN_MANIFEST = 'subwave-source.json';

/** The most a plugin download may be, compressed, before it is abandoned. */
export const PLUGIN_ZIP_MAX_BYTES = 30 * 1024 * 1024;
/** The most a plugin's own files may be, unpacked. A bundled plugin is about 1 MB. */
export const PLUGIN_MAX_BYTES = 25 * 1024 * 1024;
export const PLUGIN_MAX_FILES = 400;
/** A repository archive holds more than the plugin; past this it is not read at all. */
export const PLUGIN_ZIP_MAX_ENTRIES = 5000;

export interface GithubLink {
  owner: string;
  repo: string;
  /** A branch, tag or commit; absent for the default branch. */
  ref?: string;
  /** The plugin's folder inside the repository; absent for its root. */
  subdir?: string;
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const REF = /^[A-Za-z0-9_.-]{1,200}$/;

/**
 * A GitHub repository link, or a folder link (`/tree/<ref>/<path>`), read
 * strictly. Anything else is refused with the reason: another host, another
 * kind of GitHub page, or a branch name with a slash, which a link cannot
 * tell from a folder.
 */
export function parseGithubLink(input: string): { ok: true; link: GithubLink } | { ok: false; error: string } {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, error: 'paste a GitHub link to the plugin' };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { ok: false, error: 'that is not a link' };
  }
  if (url.protocol !== 'https:' || (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') || url.port || url.username || url.password) {
    return { ok: false, error: 'only https://github.com links can be installed from here' };
  }
  const parts = url.pathname.split('/').filter(Boolean);
  const [owner, repoRaw, kind, ref, ...rest] = parts;
  const repo = repoRaw?.replace(/\.git$/, '');
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo) || repo === '.' || repo === '..') {
    return { ok: false, error: 'the link should name a repository: https://github.com/<owner>/<repo>' };
  }
  if (kind === undefined) return { ok: true, link: { owner, repo } };
  if (kind !== 'tree' || !ref) {
    return { ok: false, error: 'link to the repository, or to the plugin\'s folder in it (a /tree/ link)' };
  }
  if (!REF.test(ref) || ref === '.' || ref === '..') return { ok: false, error: 'that branch or tag name cannot be read from a link' };
  let segments: string[];
  try {
    segments = rest.map((s) => decodeURIComponent(s));
  } catch {
    return { ok: false, error: 'the folder in that link cannot be read' };
  }
  if (segments.some((s) => !s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0'))) {
    return { ok: false, error: 'the folder in that link cannot be read' };
  }
  return { ok: true, link: { owner, repo, ref, ...(segments.length ? { subdir: segments.join('/') } : {}) } };
}

/** The page on GitHub a reviewer reads: the same folder, at the commit that was fetched when known. */
export function githubReviewUrl(link: GithubLink, commit: string | null): string {
  const at = commit ?? link.ref;
  const base = `https://github.com/${link.owner}/${link.repo}`;
  if (!at) return base;
  return `${base}/tree/${at}${link.subdir ? `/${link.subdir.split('/').map(encodeURIComponent).join('/')}` : ''}`;
}

/** Whether a manifest name can be the folder a plugin installs into (the router's own rule for names). */
export function installableName(name: unknown): name is string {
  return typeof name === 'string' && MUSIC_PLUGIN_NAME_RE.test(name);
}

/**
 * Why a file path inside a plugin cannot be installed, or null. Plain relative
 * paths only: the copy runs as root into a folder the router loads code from.
 */
export function unsafePluginPath(rel: string): string | null {
  const n = rel.replace(/\\/g, '/');
  if (!n || n.startsWith('/') || /^[a-zA-Z]:/.test(n) || n.includes('\0')) return 'an absolute path';
  const parts = n.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '')) return 'a path that climbs out of the plugin';
  return null;
}

export interface DigestedFile {
  rel: string;
  sha256: string;
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * One digest for a plugin's whole content: every file's path and bytes, in
 * path order. It is what the operator is shown and what an install must
 * repeat, so a pending plugin changed after it was reviewed is refused.
 */
export function bundleDigest(files: readonly DigestedFile[]): string {
  const sorted = [...files].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const h = createHash('sha256');
  for (const f of sorted) h.update(`${f.rel}\0${f.sha256}\n`);
  return h.digest('hex');
}
