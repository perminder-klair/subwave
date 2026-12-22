// The docker half of SubWave's image cleanup (#2608): read what images and
// containers exist, remove what image-prune.ts selects, and say what it freed.
// The reads that decide what may go fail closed: if the images can't be listed,
// a container can't be read (an unread container is an image in use), or an
// image a station container uses can't be inspected (it sets the kept-previous
// line), nothing is removed. An image gone since the listing is only left out,
// and an unread disk total only turns "freed" into "up to".

import { spawnSync } from 'node:child_process';
import type { ComposeFile } from './compose.ts';
import {
  PROJECT_LABEL,
  SOURCE_LABEL,
  SUBWAVE_REF_PREFIX,
  describeCandidate,
  formatBytes,
  imagesSizeFromDf,
  parseContainerUses,
  parseImageInspect,
  removeArgs,
  selectImages,
  unreadStationImages,
  upperBoundBytes,
  type ContainerUse,
  type ImageFacts,
  type PruneCandidate,
  type PruneRequest,
} from './image-prune.ts';
import { getSubwaveHome } from './util.ts';
import { ok, warn } from './ui.ts';

const CHUNK = 100;

function docker(args: string[], timeoutMs = 60_000): { ok: boolean; stdout: string; stderr: string } {
  const r = spawnSync('docker', args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function lines(s: string): string[] {
  return s.split('\n').map((l) => l.trim()).filter(Boolean);
}

// The station's compose project, off its containers' label (stopped ones too, so
// `uninstall` can read it before `down`). null when it has no containers.
export function stationProject(file: ComposeFile): string | null {
  const ids = spawnSync('docker', ['compose', '-f', file.file, 'ps', '-q', '--all'], {
    cwd: getSubwaveHome(),
    encoding: 'utf8',
  });
  if (ids.status !== 0) return null;
  for (const id of lines(ids.stdout ?? '')) {
    const r = docker(['inspect', '--format', `{{index .Config.Labels "${PROJECT_LABEL}"}}`, id]);
    const v = r.stdout.trim();
    if (r.ok && v && v !== '<no value>') return v;
  }
  return null;
}

export interface Inventory {
  images: ImageFacts[];
  containers: ContainerUse[];
}

// Only images that could be SubWave's are inspected; image-prune.ts re-checks
// each one, so these filters only have to be a superset.
export function readInventory(project: string | null): Inventory | null {
  const filters: string[][] = [
    ['--filter', `label=${SOURCE_LABEL}`],
    ['--filter', `reference=${SUBWAVE_REF_PREFIX}*`],
  ];
  if (project) filters.push(['--filter', 'dangling=true', '--filter', `label=${PROJECT_LABEL}=${project}`]);
  const ids = new Set<string>();
  for (const f of filters) {
    const r = docker(['image', 'ls', '-q', '--no-trunc', ...f]);
    if (!r.ok) return null;
    for (const id of lines(r.stdout)) ids.add(id);
  }

  const images: ImageFacts[] = [];
  const all = [...ids];
  for (let i = 0; i < all.length; i += CHUNK) {
    // An image removed since the listing makes inspect exit non-zero, but it
    // still prints the rest, and a gone image needs no decision. One the
    // station runs does: unreadStationImages() below.
    const r = docker(['image', 'inspect', ...all.slice(i, i + CHUNK)]);
    images.push(...parseImageInspect(r.stdout));
  }

  const containers = readContainers();
  if (!containers) return null;
  if (unreadStationImages(all, images, containers, project).length > 0) return null;
  return { images, containers };
}

function readContainers(): ContainerUse[] | null {
  // Twice, for a container removed between the listing and the inspect.
  for (let attempt = 0; attempt < 2; attempt++) {
    const ids = docker(['ps', '-a', '-q', '--no-trunc']);
    if (!ids.ok) return null;
    const all = lines(ids.stdout);
    if (all.length === 0) return [];
    const out: ContainerUse[] = [];
    let complete = true;
    for (let i = 0; i < all.length; i += CHUNK) {
      const r = docker([
        'container', 'inspect', '--format',
        `{{.Image}}|{{index .Config.Labels "${PROJECT_LABEL}"}}`,
        ...all.slice(i, i + CHUNK),
      ]);
      if (!r.ok) { complete = false; break; }
      out.push(...parseContainerUses(r.stdout));
    }
    if (complete) return out;
  }
  return null;
}

export function planCleanup(req: Omit<PruneRequest, 'images' | 'containers'>): PruneCandidate[] | null {
  const inv = readInventory(req.project);
  if (!inv) return null;
  return selectImages({ ...req, ...inv });
}

// Bounded, because it is only for the "freed" line: docker also sizes every
// container, volume and build-cache entry to answer, which took 19 s cold on a
// busy host. Past the limit the line falls back to "up to".
const DF_TIMEOUT_MS = 5_000;

function imagesDiskBytes(): number | null {
  const r = docker(['system', 'df', '--format', '{{json .}}'], DF_TIMEOUT_MS);
  return r.ok ? imagesSizeFromDf(r.stdout) : null;
}

function stillThere(id: string): boolean {
  return docker(['image', 'inspect', '--format', '{{.Id}}', id]).ok;
}

// Removes each candidate, printing one line per image and then the space the
// removal freed. Returns how many went.
export function removeCandidates(cands: PruneCandidate[]): number {
  if (cands.length === 0) return 0;
  const before = imagesDiskBytes();
  const gone: PruneCandidate[] = [];
  for (const c of cands) {
    const r = docker(removeArgs(c.image));
    if (r.ok && !stillThere(c.image.id)) {
      gone.push(c);
      ok(`removed ${describeCandidate(c)}`);
      continue;
    }
    const why = lines(r.stderr)[0] ?? 'still referenced';
    warn(`kept ${describeCandidate(c)}: ${why}`);
  }
  if (gone.length === 0) return 0;
  const n = `${gone.length} image${gone.length === 1 ? '' : 's'}`;
  const after = before === null ? null : imagesDiskBytes();
  if (before !== null && after !== null && before > after) {
    ok(`freed ${formatBytes(before - after)} (${n})`);
  } else {
    ok(`removed ${n} (up to ${formatBytes(upperBoundBytes(gone))})`);
  }
  return gone.length;
}
