// The pure half of SubWave's image cleanup (#2608): which images `subwave update`,
// `subwave update --prune`, `subwave uninstall --images` and `subwave doctor`
// may remove. image-cleanup.ts reads the facts from docker and does the removing.
//
// A pull leaves the image it replaced behind: untagged on `:latest`, and still
// tagged on the pinned default, where `update` moves SUBWAVE_VERSION each
// release. So a dangling-only prune frees nothing on most installs, and the old
// releases are found by what they are, not by being untagged.
//
// What is SubWave's: the published images carry
// org.opencontainers.image.source=https://github.com/perminder-klair/subwave;
// an image without that label is SubWave's when one of its references sits
// under ghcr.io/perminder-klair/subwave-* (a local clone build, which has no
// labels of its own). Never the whole ghcr.io/perminder-klair/* namespace,
// which holds other projects' images.
//
// What is never removed: an image any container uses, running or stopped, from
// any compose project; and an image that also carries a tag outside
// ghcr.io/perminder-klair/subwave-*, which someone named on purpose
// (`subwave-controller:keep`, `backup/subwave-controller:pre-upgrade`). A
// stack with no containers has nothing protecting its images.

export const SUBWAVE_SOURCE = 'https://github.com/perminder-klair/subwave';
export const SUBWAVE_REF_PREFIX = 'ghcr.io/perminder-klair/subwave-';
export const SOURCE_LABEL = 'org.opencontainers.image.source';
export const VERSION_LABEL = 'org.opencontainers.image.version';
export const PROJECT_LABEL = 'com.docker.compose.project';

// Above this much `subwave doctor` warns rather than reports.
export const RECLAIM_WARN_BYTES = 10e9;

export interface ImageFacts {
  id: string;
  repoTags: string[];
  repoDigests: string[];
  labels: Record<string, string>;
  // As `docker image inspect` gives it: every layer, shared ones included.
  size: number;
}

export interface ContainerUse {
  image: string;
  // Its com.docker.compose.project label, '' when it has none.
  project: string;
}

export interface PruneRequest {
  images: ImageFacts[];
  containers: ContainerUse[];
  // The station's compose project, when known.
  project: string | null;
  // The station's own dangling builds: what a clone install's rebuild leaves.
  builds: boolean;
  // 'older': releases older than the one before the running release.
  // 'all': every SubWave image no container uses (uninstall --images).
  releases: 'none' | 'older' | 'all';
}

export interface PruneCandidate {
  image: ImageFacts;
  reason: 'build' | 'release';
  // The repository it was pulled or built as, null for an anonymous build.
  repo: string | null;
  // The release it belongs to (`1.36.0`), null when it can't be told.
  release: string | null;
}

export type UpdateCleanup = Pick<PruneRequest, 'builds' | 'releases'>;

// What `subwave update` removes once it lands: a clone's own replaced builds
// every time, older releases only on --prune. `subwave doctor` reports what
// `update --prune` would remove.
export function requestFor(mode: { clone: boolean; prune: boolean }): UpdateCleanup {
  return { builds: mode.clone, releases: mode.prune ? 'older' : 'none' };
}

export function removesAnything(c: UpdateCleanup): boolean {
  return c.builds || c.releases !== 'none';
}

type Core = [number, number, number];

export function selectImages(req: PruneRequest): PruneCandidate[] {
  const used = new Set(req.containers.map((c) => normId(c.image)));
  const byId = new Map(req.images.map((img) => [normId(img.id), img]));
  const out = new Map<string, PruneCandidate>();

  if (req.builds && req.project) {
    for (const img of req.images) {
      if (img.repoTags.length > 0) continue;
      if (img.labels[PROJECT_LABEL] !== req.project) continue;
      if (used.has(normId(img.id))) continue;
      out.set(normId(img.id), { image: img, reason: 'build', repo: repoOfImage(img), release: null });
    }
  }

  if (req.releases !== 'none') {
    const ours = req.images.filter(isSubwaveImage);
    const floor = req.releases === 'older' ? releaseFloors(ours, req, byId) : null;
    for (const img of ours) {
      const id = normId(img.id);
      if (out.has(id) || used.has(id)) continue;
      if (!img.repoTags.every(isSubwaveRef)) continue;
      const repo = repoOfImage(img);
      const release = releaseOf(img);
      if (floor) {
        // An image whose release can't be told is never "older".
        if (!repo || !release) continue;
        const min = floor(repo);
        if (!min || compareCore(parseCore(release)!, min) >= 0) continue;
      }
      out.set(id, { image: img, reason: 'release', repo, release });
    }
  }

  return [...out.values()].sort(byDisplay);
}

// The oldest release each repository keeps. A repository the station runs keeps
// what it runs and the newest release below the oldest of those; one it doesn't
// run (a variant switched off) keeps the station's release before the newest it
// runs. With nothing running that has a release (a clone's local builds), only
// the newest release is kept. Releases newer than the running one are kept too:
// they're only there after a rollback.
function releaseFloors(
  ours: ImageFacts[],
  req: PruneRequest,
  byId: Map<string, ImageFacts>,
): (repo: string) => Core | null {
  const runningByRepo = new Map<string, Core[]>();
  for (const c of stationContainers(req.containers, req.project)) {
    const img = byId.get(normId(c.image));
    if (!img || !isSubwaveImage(img)) continue;
    const repo = repoOfImage(img);
    const core = parseCore(releaseOf(img));
    if (!repo || !core) continue;
    runningByRepo.set(repo, [...(runningByRepo.get(repo) ?? []), core]);
  }

  const coresByRepo = new Map<string, Core[]>();
  const allCores: Core[] = [];
  for (const img of ours) {
    const repo = repoOfImage(img);
    const core = parseCore(releaseOf(img));
    if (!repo || !core) continue;
    coresByRepo.set(repo, [...(coresByRepo.get(repo) ?? []), core]);
    allCores.push(core);
  }

  const running = [...runningByRepo.values()].flat();
  const top = maxCore(running);
  const stationFloor = top ? (maxCore(allCores.filter((c) => compareCore(c, top) < 0)) ?? top) : maxCore(allCores);

  return (repo) => {
    const run = runningByRepo.get(repo);
    if (!run || run.length === 0) return stationFloor;
    const oldest = minCore(run)!;
    const below = (coresByRepo.get(repo) ?? []).filter((c) => compareCore(c, oldest) < 0);
    return maxCore(below) ?? oldest;
  };
}

// The containers whose images set the kept-previous line: the station's own,
// or every container when its project isn't known.
function stationContainers(containers: ContainerUse[], project: string | null): ContainerUse[] {
  return project ? containers.filter((c) => c.project === project) : containers;
}

// The images a station container uses that were listed but that `docker image
// inspect` didn't describe. The kept-previous line is drawn from what the
// station runs, so a cleanup missing one of them could take the release it
// would have kept (running 1.36 with 1.37 on disk would remove 1.35): the
// caller removes nothing. An image that was never listed isn't SubWave's
// (the socket proxy, cloudflared), so it doesn't count.
export function unreadStationImages(
  listed: string[],
  images: ImageFacts[],
  containers: ContainerUse[],
  project: string | null,
): string[] {
  const wanted = new Set(listed.map(normId));
  const read = new Set(images.map((img) => normId(img.id)));
  const missing = new Set<string>();
  for (const c of stationContainers(containers, project)) {
    const id = normId(c.image);
    if (wanted.has(id) && !read.has(id)) missing.add(id);
  }
  return [...missing];
}

export function isSubwaveImage(img: ImageFacts): boolean {
  if (hasSubwaveSource(img)) return true;
  return [...img.repoTags, ...img.repoDigests].some(isSubwaveRef);
}

function hasSubwaveSource(img: ImageFacts): boolean {
  const src = img.labels[SOURCE_LABEL];
  if (!src) return false;
  return src.trim().replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase() === SUBWAVE_SOURCE;
}

// A reference SubWave's compose files name, and so the only tag a pull or a
// clone build gives a SubWave image. Any other tag was given by hand, so it
// protects the image, `subwave-controller:keep` included. RepoDigests can't
// tell the two apart: on Docker's containerd image store every tag carries a
// digest of its own, `docker tag` ones too.
function isSubwaveRef(ref: string): boolean {
  return repoOf(ref).startsWith(SUBWAVE_REF_PREFIX);
}

// The version label is trusted only on an image that names SubWave as its
// source: a local build inherits its base image's labels, Caddy's version
// included. Failing that, a version-shaped tag (`:1.36.0`, `:1.36`).
export function releaseOf(img: ImageFacts): string | null {
  if (hasSubwaveSource(img)) {
    const core = parseCore(img.labels[VERSION_LABEL]);
    if (core) return core.join('.');
  }
  for (const tag of img.repoTags) {
    if (!isSubwaveRef(tag)) continue;
    const core = parseCore(tagOf(tag));
    if (core) return core.join('.');
  }
  return null;
}

// `1.37.0`, `v1.37.0`, `1.37`, `1.37.0-cu124`, `1.37.0-rc.1` all name release
// 1.37.0: a CUDA build or a prerelease belongs with its release, not apart.
export function parseCore(v: string | null | undefined): Core | null {
  if (!v) return null;
  const m = v.trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

function compareCore(a: Core, b: Core): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function maxCore(cs: Core[]): Core | null {
  let best: Core | null = null;
  for (const c of cs) if (!best || compareCore(c, best) > 0) best = c;
  return best;
}

function minCore(cs: Core[]): Core | null {
  let best: Core | null = null;
  for (const c of cs) if (!best || compareCore(c, best) < 0) best = c;
  return best;
}

// `ghcr.io/x/y:1.0` → `ghcr.io/x/y`, `ghcr.io/x/y@sha256:…` → `ghcr.io/x/y`. A
// registry port (`host:5000/x/y:tag`) stays: only a colon after the last slash
// starts a tag.
export function repoOf(ref: string): string {
  const at = ref.indexOf('@');
  const name = at >= 0 ? ref.slice(0, at) : ref;
  const colon = name.lastIndexOf(':');
  return colon > name.lastIndexOf('/') ? name.slice(0, colon) : name;
}

function tagOf(ref: string): string | null {
  if (ref.includes('@')) return null;
  const colon = ref.lastIndexOf(':');
  return colon > ref.lastIndexOf('/') ? ref.slice(colon + 1) : null;
}

// The SubWave repository it belongs to, ahead of any name it was given by hand.
function repoOfImage(img: ImageFacts): string | null {
  const ref = img.repoTags.find(isSubwaveRef)
    ?? img.repoDigests.find(isSubwaveRef)
    ?? img.repoTags[0]
    ?? img.repoDigests[0];
  return ref ? repoOf(ref) : null;
}

function normId(id: string): string {
  const v = id.trim().toLowerCase();
  return v.startsWith('sha256:') ? v : `sha256:${v}`;
}

function byDisplay(a: PruneCandidate, b: PruneCandidate): number {
  const ra = a.repo ?? '~';
  const rb = b.repo ?? '~';
  if (ra !== rb) return ra < rb ? -1 : 1;
  const ca = parseCore(a.release);
  const cb = parseCore(b.release);
  if (ca && cb) return compareCore(ca, cb);
  return a.image.id < b.image.id ? -1 : 1;
}

// One line per image in the command's output.
export function describeCandidate(c: PruneCandidate): string {
  const short = normId(c.image.id).slice(7, 19);
  const name = c.image.repoTags.length > 0
    ? c.image.repoTags.join(', ')
    : c.repo ? `${c.repo} (untagged, ${short})` : `untagged build ${short}`;
  return c.release && !c.image.repoTags.some((t) => tagOf(t) === c.release)
    ? `${name}  [${c.release}]`
    : name;
}

// The docker argv that removes one candidate. Never `-f`: docker itself then
// refuses an image a container started using since the inventory was read. A
// tagged image goes by its tags (by id, docker refuses one with two tags); an
// untagged one by id.
export function removeArgs(img: ImageFacts): string[] {
  return img.repoTags.length > 0 ? ['rmi', ...img.repoTags] : ['rmi', img.id];
}

// An upper bound: releases share layers, and only `docker system df` before and
// after can say what a removal actually freed.
export function upperBoundBytes(cs: PruneCandidate[]): number {
  return cs.reduce((n, c) => n + (Number.isFinite(c.image.size) ? c.image.size : 0), 0);
}

export function reclaimSummary(cs: PruneCandidate[]): { count: number; bytes: number; warn: boolean } {
  const bytes = upperBoundBytes(cs);
  return { count: cs.length, bytes, warn: bytes >= RECLAIM_WARN_BYTES };
}

// SUBWAVE_PRUNE_ON_UPDATE, from the shell or the install's .env.
export function pruneOnUpdateEnabled(v: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test((v ?? '').trim());
}

// Docker's own units and precision (decimal, four significant digits), as
// `docker system df` prints them.
export function formatBytes(n: number): string {
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let v = Math.max(0, n);
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${Number(v.toPrecision(4))} ${units[i]}`;
}

// `73.08GB`, `278.2MB`, `0B`, `1.2kB` → bytes; null when it isn't a size.
export function parseDockerSize(s: string | undefined): number | null {
  const m = (s ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*([kKMGTP]?)i?B$/);
  if (!m) return null;
  const pow = ['', 'k', 'M', 'G', 'T', 'P'].indexOf(m[2] === 'K' ? 'k' : (m[2] ?? ''));
  return Math.round(Number(m[1]) * 1000 ** pow);
}

// The Images row of `docker system df --format '{{json .}}'`.
export function imagesSizeFromDf(stdout: string): number | null {
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { Type?: string; Size?: string };
      if (row.Type === 'Images') return parseDockerSize(row.Size);
    } catch { /* not a row */ }
  }
  return null;
}

// `docker image inspect` output → facts. Tolerates a missing field rather than
// throwing: an image without labels or digests is common.
export function parseImageInspect(stdout: string): ImageFacts[] {
  let rows: unknown;
  try { rows = JSON.parse(stdout); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const out: ImageFacts[] = [];
  for (const r of rows as Array<Record<string, unknown>>) {
    if (!r || typeof r.Id !== 'string') continue;
    const config = (r.Config ?? {}) as { Labels?: Record<string, string> | null };
    out.push({
      id: r.Id,
      repoTags: Array.isArray(r.RepoTags) ? r.RepoTags.filter((t): t is string => typeof t === 'string') : [],
      repoDigests: Array.isArray(r.RepoDigests) ? r.RepoDigests.filter((t): t is string => typeof t === 'string') : [],
      labels: config.Labels ?? {},
      size: typeof r.Size === 'number' ? r.Size : 0,
    });
  }
  return out;
}

// `docker container inspect --format '{{.Image}}|{{index .Config.Labels "…project"}}'`.
export function parseContainerUses(stdout: string): ContainerUse[] {
  const out: ContainerUse[] = [];
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const bar = t.indexOf('|');
    const image = (bar >= 0 ? t.slice(0, bar) : t).trim();
    const project = bar >= 0 ? t.slice(bar + 1).trim() : '';
    if (image) out.push({ image, project: project === '<no value>' ? '' : project });
  }
  return out;
}
