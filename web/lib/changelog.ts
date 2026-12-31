// The public changelog (/changelog), read from the repo's own CHANGELOG.md.
// release-please writes that file when a release is cut, so nothing here is
// kept by hand. Server-side only, and read at request time: the Docker images
// copy the file to content/CHANGELOG.md (web/Dockerfile, docker/Dockerfile.aio),
// and a clone finds it one folder up.
import fs from 'node:fs';
import path from 'node:path';

export const REPO_URL = 'https://github.com/perminder-klair/subwave';

export type ChangeKind = 'new' | 'fixed' | 'faster' | 'docs' | 'inside' | 'reverted';

/** In printed order. A release prints only the kinds it has. */
export const KINDS: { id: ChangeKind; label: string }[] = [
  { id: 'new', label: 'New' },
  { id: 'fixed', label: 'Fixed' },
  { id: 'faster', label: 'Faster' },
  { id: 'reverted', label: 'Taken back' },
  { id: 'inside', label: 'Under the hood' },
  { id: 'docs', label: 'Docs' },
];

const SECTION_KIND: Record<string, ChangeKind> = {
  features: 'new',
  'bug fixes': 'fixed',
  performance: 'faster',
  reverts: 'reverted',
  documentation: 'docs',
  refactors: 'inside',
  build: 'inside',
  chores: 'inside',
};

// The roll's twelve columns, one per key of an octave, running from the engine
// room (the low notes) to the front of house (the high ones). A commit scope
// lands in the first column that lists it; one nobody lists is Station.
export const LANES: { name: string; scopes: string[] }[] = [
  {
    name: 'Install',
    scopes: ['cli', 'docker', 'compose', 'caddy', 'unraid', 'aio', 'setup', 'deploy', 'build', 'ci', 'edge', 'tunnel', 'upgrade', 'infra', 'release', 'ops', 'dev', 'worktree-dev', 'claude', 'deps', 'backup', 'maintenance', 'doctor'],
  },
  { name: 'Station', scopes: ['controller', 'stations', 'state', 'auth', 'api', 'webhooks', 'config', 'schemas', 'scrobble'] },
  {
    name: 'Mixer',
    scopes: ['liquidsoap', 'broadcast', 'boardcast', 'mixer', 'transitions', 'mix', 'stems', 'stem-blend', 'beds', 'jingles', 'sfx', 'loudness', 'audio', 'silence-trim', 'stream', 'queue', 'skip', 'imaging', 'seam-read'],
  },
  { name: 'Analyzer', scopes: ['analyzer', 'analysis', 'analyze', 'grid', 'beat-grid', 'peaks', 'embedding', 'embeddings', 'observatory'] },
  {
    name: 'Library',
    scopes: ['library', 'tagger', 'tagging', 'music', 'music-source', 'router', 'blocklist', 'covers', 'likes', 'lyrics', 'playlists', 'playlist-gen', 'playlist-builder'],
  },
  {
    name: 'Brain',
    scopes: ['llm', 'llm-bench', 'picker', 'pick', 'shortlist', 'selection', 'recency', 'show-filter', 'providers', 'prompts', 'prompt-memory', 'dj-agent', 'search', 'tools', 'mcp'],
  },
  {
    name: 'DJ',
    scopes: ['dj', 'talk', 'session', 'idents', 'handoff', 'programme', 'skills', 'skill', 'weather', 'speech', 'booth', 'scheduler', 'steer', 'requests', 'request'],
  },
  { name: 'Voices', scopes: ['tts', 'tts-heavy', 'voices', 'voice'] },
  { name: 'Shows', scopes: ['shows', 'schedule', 'personas', 'festivals', 'episodes'] },
  { name: 'Admin', scopes: ['admin', 'dash', 'settings', 'stats', 'debug', 'onboarding', 'listeners', 'ui', 'diagnostics'] },
  {
    name: 'Player',
    scopes: ['web', 'player', 'app', 'tty', 'tui', 'platter', 'axo', 'cipher', 'skins', 'themes', 'connect', 'homeassistant', 'alexa'],
  },
  { name: 'Site', scopes: ['landing', 'news', 'manual', 'readme', 'community', 'seo', 'privacy'] },
];

const STATION_LANE = LANES.findIndex((l) => l.name === 'Station');
const LANE_BY_SCOPE = new Map(LANES.flatMap((l, i) => l.scopes.map((s) => [s, i] as const)));

/**
 * The column a commit scope prints in. A compound scope ("admin/shows",
 * "broadcast+aio", "web,app") goes by its most specific known part, the last
 * for a path and the first for a list.
 */
export function laneOf(scope: string): number {
  const s = scope.trim().toLowerCase();
  const parts = [s, ...s.split('/').reverse(), ...s.split(/[+,]/)];
  for (const p of parts) {
    const lane = LANE_BY_SCOPE.get(p.trim());
    if (lane !== undefined) return lane;
  }
  return STATION_LANE;
}

export interface Change {
  kind: ChangeKind;
  lane: number;
  text: string;
  /** "#2466", or a short commit hash when the change has no number. */
  ref?: string;
  href?: string;
}

export interface Release {
  version: string; // "1.38.0"
  date: string; // ISO yyyy-mm-dd
  /** The diff against the release before it, on GitHub. */
  compare?: string;
  changes: Change[];
}

/** One month of releases, newest first. */
export interface Roll {
  month: string; // "2026-12"
  releases: Release[];
  count: number;
}

const ENTITIES: Record<string, string> = { '&gt;': '>', '&lt;': '<', '&amp;': '&', '&quot;': '"', '&#39;': "'" };

// Commit subjects start in lower case. A first word that is a name, a path or
// code keeps its own spelling.
function sentence(text: string): string {
  const first = text.split(/\s/, 1)[0] ?? '';
  return /^[a-z][a-z'’-]*[,:]?$/.test(first) && first !== 'subwave' ? text[0]!.toUpperCase() + text.slice(1) : text;
}

function parseChange(line: string, kind: ChangeKind): Change | null {
  const m = /^\* (?:\*\*([^*]+):\*\* )?(.+)$/.exec(line);
  if (!m) return null;
  const body = m[2]!;
  // The links release-please appends start at the first parenthesised issue or commit link.
  const cut = body.search(/\s*\(\[(?:#\d+|[0-9a-f]{7,40})\]\(/);
  const words = cut < 0 ? body : body.slice(0, cut);
  const tail = (cut < 0 ? '' : body.slice(cut)).replace(/, closes .*$/, '');

  const text = words
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/&(?:gt|lt|amp|quot|#39);/g, (e) => ENTITIES[e]!)
    .replace(/\s\(S\d+\)$/, '') // an internal work-slice label
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  // Several numbers mean the issue first and the pull request last.
  const issue = [...tail.matchAll(/\[#(\d+)\]/g)].at(-1)?.[1];
  const commit = /\[([0-9a-f]{7,40})\]\(/.exec(tail)?.[1];
  return {
    kind,
    lane: m[1] ? laneOf(m[1]) : kind === 'docs' ? laneOf('manual') : STATION_LANE,
    text: sentence(text),
    ...(issue
      ? { ref: `#${issue}`, href: `${REPO_URL}/issues/${issue}` }
      : commit
        ? { ref: commit, href: `${REPO_URL}/commit/${commit}` }
        : {}),
  };
}

/** Released versions only, newest first as the file has them. */
export function parseChangelog(markdown: string): Release[] {
  const releases: Release[] = [];
  let release: Release | null = null;
  let kind: ChangeKind | null = null;
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('## ')) {
      const m = /^## \[?v?(\d+\.\d+\.\d+)\]?(?:\((\S+)\))? \((\d{4}-\d{2}-\d{2})\)/.exec(line);
      release = m ? { version: m[1]!, date: m[3]!, ...(m[2] ? { compare: m[2] } : {}), changes: [] } : null;
      kind = null;
      if (release) releases.push(release);
    } else if (line.startsWith('### ')) {
      kind = SECTION_KIND[line.slice(4).trim().toLowerCase()] ?? 'inside';
    } else if (release && kind && line.startsWith('* ')) {
      const change = parseChange(line, kind);
      // A squash and its merge can list one change twice.
      if (change && !release.changes.some((c) => c.kind === change.kind && c.text === change.text)) {
        release.changes.push(change);
      }
    }
  }
  return releases.filter((r) => r.changes.length > 0);
}

export function rollsOf(releases: Release[]): Roll[] {
  const rolls: Roll[] = [];
  for (const r of releases) {
    const month = r.date.slice(0, 7);
    let roll = rolls.find((x) => x.month === month);
    if (!roll) rolls.push((roll = { month, releases: [], count: 0 }));
    roll.releases.push(r);
    roll.count += r.changes.length;
  }
  return rolls.sort((a, b) => (a.month < b.month ? 1 : -1));
}

let cache: Roll[] | null = null;

/** Every roll, newest month first. Empty when the file is not there. */
export function getRolls(): Roll[] {
  if (cache) return cache;
  for (const file of [path.join('content', 'CHANGELOG.md'), path.join('..', 'CHANGELOG.md')]) {
    try {
      cache = rollsOf(parseChangelog(fs.readFileSync(path.join(/* turbopackIgnore: true */ process.cwd(), file), 'utf8')));
      return cache;
    } catch {
      // Not this layout: try the next.
    }
  }
  return [];
}

/** "December 2026" */
export function monthName(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
