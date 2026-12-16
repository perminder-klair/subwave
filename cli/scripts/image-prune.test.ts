// The pure half of SubWave's image cleanup (#2608): which images update,
// update --prune, uninstall --images and doctor may remove. Fixtures only: no
// docker is asked anything here.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PROJECT_LABEL,
  RECLAIM_WARN_BYTES,
  SOURCE_LABEL,
  SUBWAVE_SOURCE,
  VERSION_LABEL,
  describeCandidate,
  formatBytes,
  imagesSizeFromDf,
  parseContainerUses,
  parseCore,
  parseDockerSize,
  parseImageInspect,
  pruneOnUpdateEnabled,
  reclaimSummary,
  releaseOf,
  removeArgs,
  removesAnything,
  repoOf,
  requestFor,
  selectImages,
  unreadStationImages,
  type ContainerUse,
  type ImageFacts,
  type PruneRequest,
} from '../src/image-prune.ts';

const GHCR = 'ghcr.io/perminder-klair';
const STATION = 'sub-wave';
let seq = 0;

// A published image as GHCR serves it: labelled, with a digest, tagged unless
// a later pull took its tag.
function pulled(name: string, version: string, opts: { tag?: string | null; size?: number; id?: string } = {}): ImageFacts {
  const id = opts.id ?? `sha256:${(++seq).toString(16).padStart(64, '0')}`;
  const tag = opts.tag === undefined ? version : opts.tag;
  return {
    id,
    repoTags: tag === null ? [] : [`${GHCR}/${name}:${tag}`],
    repoDigests: [`${GHCR}/${name}@sha256:${id.slice(7)}`],
    labels: { [SOURCE_LABEL]: SUBWAVE_SOURCE, [VERSION_LABEL]: version },
    size: opts.size ?? 1e9,
  };
}

// A clone's local build: no labels of its own, no digest.
function built(tags: string[], labels: Record<string, string> = {}): ImageFacts {
  const id = `sha256:${(++seq).toString(16).padStart(64, 'b')}`;
  return { id, repoTags: tags, repoDigests: [], labels: { [PROJECT_LABEL]: STATION, ...labels }, size: 5e8 };
}

function runs(img: ImageFacts, project = STATION): ContainerUse {
  return { image: img.id, project };
}

function select(images: ImageFacts[], containers: ContainerUse[], over: Partial<PruneRequest> = {}) {
  return selectImages({ images, containers, project: STATION, builds: false, releases: 'older', ...over });
}

// Candidates or images, as a sorted id list.
function ids(xs: Array<{ image: ImageFacts } | ImageFacts>): string[] {
  return xs.map((x) => ('image' in x ? x.image.id : x.id)).sort();
}

test('a pinned station keeps the running release and the one before it', () => {
  const v137 = pulled('subwave-controller', '1.37.0');
  const v136 = pulled('subwave-controller', '1.36.0');
  const v135 = pulled('subwave-controller', '1.35.0');
  const v134 = pulled('subwave-controller', '1.34.0');
  const out = select([v137, v136, v135, v134], [runs(v137)]);
  assert.deepEqual(ids(out), ids([v135, v134]));
  assert.ok(out.every((c) => c.reason === 'release'));
  // Oldest first, so the output reads as a timeline.
  assert.deepEqual(out.map((c) => c.release), ['1.34.0', '1.35.0']);
});

test('a :latest follower\'s untagged releases are found by their digest and label', () => {
  const now = pulled('subwave-web', '1.37.0', { tag: 'latest' });
  const prev = pulled('subwave-web', '1.36.0', { tag: null });
  const old = pulled('subwave-web', '1.35.0', { tag: null });
  const out = select([now, prev, old], [runs(now)]);
  assert.deepEqual(ids(out), [old.id]);
  assert.equal(out[0]!.repo, `${GHCR}/subwave-web`);
});

test('nothing any container uses is removed, running or stopped, from any project', () => {
  const v137 = pulled('subwave-controller', '1.37.0');
  const v130 = pulled('subwave-controller', '1.30.0');
  const v129 = pulled('subwave-controller', '1.29.0');
  // A stopped staging stack on 1.30: in use, so kept, and it doesn't pull the
  // station's floor down either.
  const out = select([v137, v130, v129], [runs(v137), runs(v130, 'staging')]);
  assert.deepEqual(ids(out), [v129.id]);
  for (const releases of ['older', 'all'] as const) {
    const any = select([v137, v130, v129], [runs(v137), runs(v130, 'staging')], { releases });
    assert.ok(!ids(any).includes(v137.id) && !ids(any).includes(v130.id), releases);
  }
  // A container's image id may come back short or in capitals.
  const short = { image: v129.id.slice(7).toUpperCase(), project: '' };
  assert.deepEqual(select([v137, v129], [runs(v137), short], { releases: 'all' }), []);
});

test('a stack with no containers protects none of its images', () => {
  const a = pulled('subwave-controller', '1.37.0');
  const b = pulled('subwave-controller', '1.36.0');
  assert.deepEqual(ids(select([a, b], [], { releases: 'all' })), ids([a, b]));
});

test('never another project\'s images, even under the same GHCR owner', () => {
  const ours = pulled('subwave-router', '1.37.0');
  const substudio: ImageFacts = {
    id: 'sha256:' + 'c'.repeat(64),
    repoTags: [`${GHCR}/substudio-web:latest`],
    repoDigests: [`${GHCR}/substudio-web@sha256:${'c'.repeat(64)}`],
    labels: { [SOURCE_LABEL]: 'https://github.com/perminder-klair/substudio', [VERSION_LABEL]: '0.4.0' },
    size: 2e8,
  };
  const proxy: ImageFacts = {
    id: 'sha256:' + 'd'.repeat(64),
    repoTags: ['ghcr.io/tecnativa/docker-socket-proxy:0.3.0'],
    repoDigests: [],
    labels: {},
    size: 1e7,
  };
  assert.deepEqual(ids(select([ours, substudio, proxy], [], { releases: 'all' })), [ours.id]);
});

test('the source label decides first, the ghcr.io/perminder-klair/subwave-* reference second', () => {
  // Pulled from a mirror, untagged since: the label alone says it's SubWave's.
  const mirrored = pulled('subwave-web', '1.20.0', { tag: null });
  mirrored.repoDigests = [`registry.example.com:5000/perminder-klair/subwave-web@sha256:${mirrored.id.slice(7)}`];
  // A clone build has no source label, only its tag.
  const clone = built([`${GHCR}/subwave-controller:latest`]);
  const all = select([mirrored, clone], [], { releases: 'all' });
  assert.deepEqual(ids(all), ids([mirrored, clone]));
  assert.equal(releaseOf(mirrored), '1.20.0');
  assert.equal(releaseOf(clone), null);
  // Still tagged under the mirror, it's kept: no compose file names that
  // reference, and on the containerd image store a `docker tag` carries a
  // digest just as a pull does, so a mirror's tag can't be told from a backup.
  const tagged = pulled('subwave-web', '1.19.0', { tag: null });
  tagged.repoTags = ['registry.example.com:5000/perminder-klair/subwave-web:1.19.0'];
  tagged.repoDigests = [`registry.example.com:5000/perminder-klair/subwave-web@sha256:${tagged.id.slice(7)}`];
  assert.deepEqual(select([tagged], [], { releases: 'all' }), []);
});

test('a version label inherited from a base image is not a release', () => {
  // subwave-caddy built locally FROM caddy carries Caddy's labels.
  const caddy = built([`${GHCR}/subwave-caddy:latest`], {
    [SOURCE_LABEL]: 'https://github.com/caddyserver/caddy-docker',
    [VERSION_LABEL]: 'v2.10.0',
  });
  assert.equal(releaseOf(caddy), null);
  const now = pulled('subwave-caddy', '1.37.0');
  const prev = pulled('subwave-caddy', '1.36.0');
  // Its release unknown, `older` never takes it; `all` does.
  assert.deepEqual(select([caddy, now, prev], [runs(now)]), []);
  assert.deepEqual(ids(select([caddy, now, prev], [runs(now)], { releases: 'all' })), ids([caddy, prev]));
});

test('an image someone also tagged outside SubWave\'s repositories is kept', () => {
  const now = pulled('subwave-controller', '1.37.0');
  const prev = pulled('subwave-controller', '1.36.0');
  const backup = pulled('subwave-controller', '1.20.0');
  backup.repoTags.push('backup/controller:before-upgrade');
  const old = pulled('subwave-controller', '1.21.0');
  const images = [now, prev, backup, old];
  assert.deepEqual(ids(select(images, [runs(now)])), [old.id]);
  assert.deepEqual(ids(select(images, [runs(now)], { releases: 'all' })), ids([prev, old]));
});

test('a backup tag protects its image, subwave- in the name or not, on either image store', () => {
  const now = pulled('subwave-controller', '1.37.0');
  const prev = pulled('subwave-controller', '1.36.0');
  const old = pulled('subwave-controller', '1.21.0');
  // `docker tag` on the classic store adds no digest; on the containerd store
  // every tag carries one of its own.
  const backup = (tag: string, version: string, opts: { keepsGhcrTag: boolean; containerd: boolean }) => {
    const img = pulled('subwave-controller', version, opts.keepsGhcrTag ? {} : { tag: null });
    img.repoTags.push(tag);
    if (opts.containerd) img.repoDigests.push(`${repoOf(tag)}@sha256:${img.id.slice(7)}`);
    return img;
  };
  for (const tag of ['subwave-controller:keep', 'backup/subwave-controller:pre-upgrade']) {
    for (const keepsGhcrTag of [true, false]) {
      for (const containerd of [false, true]) {
        const kept = backup(tag, '1.20.0', { keepsGhcrTag, containerd });
        const images = [now, prev, kept, old];
        const what = `${tag} ghcr=${keepsGhcrTag} containerd=${containerd}`;
        assert.deepEqual(ids(select(images, [runs(now)])), [old.id], what);
        assert.deepEqual(ids(select(images, [runs(now)], { releases: 'all' })), ids([prev, old]), what);
      }
    }
  }
});

test('a clone\'s dangling builds go only when asked, and only the station\'s own', () => {
  const running = built([`${GHCR}/subwave-controller:latest`]);
  const lastBuild = built([]);
  const otherWorktree = built([], { [PROJECT_LABEL]: 'worktree-calm-forest' });
  const unlabelled: ImageFacts = { id: 'sha256:' + 'e'.repeat(64), repoTags: [], repoDigests: [], labels: {}, size: 1 };
  const inUse = built([]);
  const images = [running, lastBuild, otherWorktree, unlabelled, inUse];
  const containers = [runs(running), runs(inUse)];

  const out = select(images, containers, { builds: true, releases: 'none' });
  assert.deepEqual(ids(out), [lastBuild.id]);
  assert.equal(out[0]!.reason, 'build');
  assert.deepEqual(select(images, containers, { builds: false, releases: 'none' }), []);
  // No project known, no builds: the label is the only way to tell them apart.
  assert.deepEqual(select(images, containers, { builds: true, releases: 'none', project: null }), []);
});

test('a variant the station doesn\'t run keeps the station\'s previous release', () => {
  // Running the heavy analyzer; the lean one was switched off a while back.
  const heavy = pulled('subwave-analyzer-heavy', '1.37.0');
  const ctl137 = pulled('subwave-controller', '1.37.0');
  const ctl136 = pulled('subwave-controller', '1.36.0');
  const lean137 = pulled('subwave-analyzer', '1.37.0');
  const lean136 = pulled('subwave-analyzer', '1.36.0');
  const lean135 = pulled('subwave-analyzer', '1.35.0');
  const out = select([heavy, ctl137, ctl136, lean137, lean136, lean135], [runs(heavy), runs(ctl137)]);
  assert.deepEqual(ids(out), [lean135.id]);
});

test('a repository pinned to an older build keeps its own previous, and anything newer', () => {
  // ANALYZER_CUDA_TAG=pascal holds the CUDA analyzer at a cu124 build.
  const ctl137 = pulled('subwave-controller', '1.37.0');
  const ctl136 = pulled('subwave-controller', '1.36.0');
  const ctl135 = pulled('subwave-controller', '1.35.0');
  const cuda130 = pulled('subwave-analyzer-cuda', '1.30.0-cu124', { tag: 'pascal' });
  const cuda129 = pulled('subwave-analyzer-cuda', '1.29.0-cu124', { tag: null });
  const cuda128 = pulled('subwave-analyzer-cuda', '1.28.0-cu124', { tag: null });
  const cuda137 = pulled('subwave-analyzer-cuda', '1.37.0', { tag: '1.37.0' });
  const images = [ctl137, ctl136, ctl135, cuda130, cuda129, cuda128, cuda137];
  const out = select(images, [runs(ctl137), runs(cuda130)]);
  assert.deepEqual(ids(out), ids([ctl135, cuda128]));
});

test('with nothing running that has a release, only the newest release is kept', () => {
  // A clone runs its own builds; these are pulls from before it switched.
  const local = built([`${GHCR}/subwave-controller:latest`]);
  const a = pulled('subwave-web', '1.37.0', { tag: null });
  const b = pulled('subwave-web', '1.36.0', { tag: null });
  const c = pulled('subwave-router', '1.35.0', { tag: null });
  assert.deepEqual(ids(select([local, a, b, c], [runs(local)])), ids([b, c]));
  assert.deepEqual(select([], []), []);
});

test('a station image docker didn\'t describe stops the cleanup', () => {
  // Running 1.36 after a rollback, with 1.37 still on disk.
  const v137 = pulled('subwave-controller', '1.37.0');
  const v136 = pulled('subwave-controller', '1.36.0');
  const v135 = pulled('subwave-controller', '1.35.0');
  const listed = [v137.id, v136.id, v135.id];
  const containers = [runs(v136)];
  assert.deepEqual(select([v137, v136, v135], containers), []);
  assert.deepEqual(unreadStationImages(listed, [v137, v136, v135], containers, STATION), []);
  // Without the running image the line moves up a release and takes 1.35,
  // which is why readInventory() gives up instead.
  assert.deepEqual(ids(select([v137, v135], containers)), [v135.id]);
  assert.deepEqual(unreadStationImages(listed, [v137, v135], containers, STATION), [v136.id]);
  // A short or capitalised container image id is the same image.
  const shortUse = [{ image: v136.id.slice(7).toUpperCase(), project: STATION }];
  assert.deepEqual(unreadStationImages(listed, [v137, v135], shortUse, STATION), [v136.id]);
  // Another project's image doesn't set the station's line (the container
  // still protects it), and an image never listed isn't SubWave's.
  const staging = [runs(v137), runs(v136, 'staging')];
  assert.deepEqual(unreadStationImages(listed, [v137, v135], staging, STATION), []);
  const proxy = { image: 'sha256:' + 'd'.repeat(64), project: STATION };
  assert.deepEqual(unreadStationImages(listed, [v137, v136, v135], [runs(v136), proxy], STATION), []);
  // With no project known, every container is the station's.
  assert.deepEqual(unreadStationImages(listed, [v137, v135], staging, null), [v136.id]);
});

test('what update removes, and what doctor reports', () => {
  assert.deepEqual(requestFor({ clone: false, prune: false }), { builds: false, releases: 'none' });
  assert.deepEqual(requestFor({ clone: true, prune: false }), { builds: true, releases: 'none' });
  assert.deepEqual(requestFor({ clone: false, prune: true }), { builds: false, releases: 'older' });
  assert.deepEqual(requestFor({ clone: true, prune: true }), { builds: true, releases: 'older' });
  assert.equal(removesAnything(requestFor({ clone: false, prune: false })), false);
  assert.equal(removesAnything(requestFor({ clone: true, prune: false })), true);
  assert.equal(removesAnything(requestFor({ clone: false, prune: true })), true);
});

test('a release that can\'t be told is never "older"', () => {
  const now = pulled('subwave-controller', '1.37.0');
  const sha = built([`${GHCR}/subwave-controller:sha-abc1234`], {});
  delete sha.labels[PROJECT_LABEL];
  assert.deepEqual(select([now, sha], [runs(now)]), []);
});

test('removal never forces, and goes by tags when there are any', () => {
  const tagged = pulled('subwave-web', '1.35.0');
  tagged.repoTags.push(`${GHCR}/subwave-web:1.35`);
  assert.deepEqual(removeArgs(tagged), ['rmi', `${GHCR}/subwave-web:1.35.0`, `${GHCR}/subwave-web:1.35`]);
  const loose = pulled('subwave-web', '1.34.0', { tag: null });
  assert.deepEqual(removeArgs(loose), ['rmi', loose.id]);
  for (const a of [removeArgs(tagged), removeArgs(loose)]) {
    assert.ok(!a.includes('-f') && !a.includes('--force'));
  }
});

test('each removed image is named in the output', () => {
  const tagged = pulled('subwave-web', '1.35.0');
  const loose = pulled('subwave-web', '1.34.0', { tag: null });
  const build = built([]);
  const lines = selectImages({
    images: [tagged, loose, build],
    containers: [],
    project: STATION,
    builds: true,
    releases: 'all',
  }).map(describeCandidate);
  assert.deepEqual(lines, [
    `${GHCR}/subwave-web (untagged, ${loose.id.slice(7, 19)})  [1.34.0]`,
    `${GHCR}/subwave-web:1.35.0`,
    `untagged build ${build.id.slice(7, 19)}`,
  ]);
});

test('release names: semver, short, v-prefixed, CUDA and prerelease builds', () => {
  assert.deepEqual(parseCore('1.37.0'), [1, 37, 0]);
  assert.deepEqual(parseCore('v1.37.2'), [1, 37, 2]);
  assert.deepEqual(parseCore('1.37'), [1, 37, 0]);
  assert.deepEqual(parseCore('1.37.0-cu124'), [1, 37, 0]);
  assert.deepEqual(parseCore('1.37.0-rc.1'), [1, 37, 0]);
  for (const v of ['latest', 'pascal', 'sha-abc1234', '', undefined, null, '1']) {
    assert.equal(parseCore(v), null, String(v));
  }
});

test('repository names, registry ports included', () => {
  assert.equal(repoOf(`${GHCR}/subwave-web:1.37.0`), `${GHCR}/subwave-web`);
  assert.equal(repoOf(`${GHCR}/subwave-web@sha256:abc`), `${GHCR}/subwave-web`);
  assert.equal(repoOf('localhost:5000/x/subwave-web'), 'localhost:5000/x/subwave-web');
  assert.equal(repoOf('localhost:5000/x/subwave-web:1.0.0'), 'localhost:5000/x/subwave-web');
  assert.equal(repoOf('alpine'), 'alpine');
});

test('sizes: docker\'s units in, docker\'s units out', () => {
  assert.equal(parseDockerSize('73.08GB'), 73_080_000_000);
  assert.equal(parseDockerSize('278.2MB'), 278_200_000);
  assert.equal(parseDockerSize('1.2kB'), 1200);
  assert.equal(parseDockerSize('0B'), 0);
  assert.equal(parseDockerSize('n/a'), null);
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(500_000_000), '500 MB');
  assert.equal(formatBytes(2_160_000_000), '2.16 GB');
  assert.equal(formatBytes(73_080_000_000), '73.08 GB');
  assert.equal(formatBytes(166_800_000_000), '166.8 GB');
  const df = [
    '{"Active":"19","Reclaimable":"65.86GB (90%)","Size":"73.08GB","TotalCount":"134","Type":"Images"}',
    '{"Active":"10","Reclaimable":"278.1MB (99%)","Size":"278.2MB","TotalCount":"45","Type":"Containers"}',
  ].join('\n');
  assert.equal(imagesSizeFromDf(df), 73_080_000_000);
  assert.equal(imagesSizeFromDf(''), null);
});

test('doctor warns only past the threshold, on the upper bound', () => {
  const big = pulled('subwave-analyzer-cuda', '1.20.0', { size: RECLAIM_WARN_BYTES });
  const small = pulled('subwave-web', '1.20.0', { size: 1e8 });
  const asCand = (image: ImageFacts) => ({ image, reason: 'release' as const, repo: null, release: null });
  assert.deepEqual(reclaimSummary([]), { count: 0, bytes: 0, warn: false });
  assert.equal(reclaimSummary([asCand(small)]).warn, false);
  assert.deepEqual(reclaimSummary([asCand(small), asCand(big)]), { count: 2, bytes: RECLAIM_WARN_BYTES + 1e8, warn: true });
});

test('SUBWAVE_PRUNE_ON_UPDATE is on only when it says so', () => {
  for (const v of ['1', 'true', 'TRUE', 'yes', 'on', ' 1 ']) assert.equal(pruneOnUpdateEnabled(v), true, v);
  for (const v of ['0', 'false', 'no', 'off', '', undefined, '2']) assert.equal(pruneOnUpdateEnabled(v), false, String(v));
});

test('docker\'s inspect output, missing fields tolerated', () => {
  const out = parseImageInspect(JSON.stringify([
    { Id: 'sha256:aa', RepoTags: [`${GHCR}/subwave-web:1.0.0`], RepoDigests: null, Config: { Labels: null }, Size: 12 },
    { Id: 'sha256:bb' },
    { nope: true },
  ]));
  assert.deepEqual(out, [
    { id: 'sha256:aa', repoTags: [`${GHCR}/subwave-web:1.0.0`], repoDigests: [], labels: {}, size: 12 },
    { id: 'sha256:bb', repoTags: [], repoDigests: [], labels: {}, size: 0 },
  ]);
  assert.deepEqual(parseImageInspect('not json'), []);
  assert.deepEqual(parseContainerUses('sha256:aa|sub-wave\nsha256:bb|<no value>\n\nsha256:cc|\n'), [
    { image: 'sha256:aa', project: 'sub-wave' },
    { image: 'sha256:bb', project: '' },
    { image: 'sha256:cc', project: '' },
  ]);
});
