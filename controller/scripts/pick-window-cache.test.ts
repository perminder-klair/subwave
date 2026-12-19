import assert from 'node:assert/strict';
import { mkdir, readdir, rename, rmdir, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-pick-window-cache-'));
process.env.STATE_DIR = stateDir;
delete process.env.SUBWAVE_STEMS_DIR;
after(() => removeTempDir(stateDir));

const settings = await import('../src/settings.js');
const cache = await import('../src/music/stem-cache.js');
const { pickWindowRootIdentity, retainPickWindows, pickWindowFiles, windowCacheDigest, pickWindowDirName } =
  await import('../src/music/pick-window-cache.js');

test('retained windows distinguish feature, recording, revision, role, bounds, edge and model', () => {
  const key = {
    feature: 'stem-beats' as const, trackId: 'track', revision: 'original', sha256: 'a'.repeat(64),
    bytes: 100, side: 'tail' as const, startSample: 10, endSample: 100, edgeSamples: 3,
  };
  const digest = windowCacheDigest(key);
  for (const changed of [
    { feature: 'stem-blend' as const }, { trackId: 'other' }, { revision: 'new' },
    { sha256: 'b'.repeat(64) }, { bytes: 101 }, { side: 'head' as const },
    { startSample: 11 }, { endSample: 101 }, { edgeSamples: 4 },
  ]) assert.notEqual(windowCacheDigest({ ...key, ...changed }), digest);
  assert.notEqual(pickWindowDirName(digest, 'htdemucs'), pickWindowDirName(digest, 'other-model'));
});

test('retention is opt-in, shares the byte budget and stays out of Legacy eviction', async () => {
  const root = cache.stemsRoot();
  await cache.stemsRootStatus({ prepare: true });
  const directory = join(root, 'stembeats', 'pick-time', '.pick-test', 'tail');
  await mkdir(directory, { recursive: true });
  const key = {
    feature: 'stem-beats' as const, trackId: 'track', revision: 'original', sha256: 'a'.repeat(64),
    bytes: 100, side: 'tail' as const, startSample: 10, endSample: 100, edgeSamples: 3,
  };
  for (const file of pickWindowFiles(key.side, key.edgeSamples)) await writeFile(join(directory, file), 'fixture');
  const windows = [{ key, model: 'htdemucs', directory }];
  const identity = await pickWindowRootIdentity();
  const entries = async () => (await readdir(root)).filter(name => cache.PICK_WINDOW_DIR.test(name));
  await cache.usage();
  await retainPickWindows(windows, identity, () => true);
  assert.deepEqual(await entries(), []);

  await settings.update({ transitions: { stemsEnabled: true, stemsStyle: 'new-style', cacheNewStyleStems: true },
    audio: { stemCacheGb: 1 } });
  await retainPickWindows(windows, 'a different mount', () => true);
  assert.deepEqual(await entries(), []);
  await retainPickWindows(windows, identity, () => true);
  const [retained] = await entries();
  assert.ok(retained?.includes(windowCacheDigest(key)));
  assert.equal((await cache.usage()).bytes, await cache.measuredDirBytes(join(root, retained)));
  assert.deepEqual([...await cache.cachedTrackIdSet()], []);

  const relocated = `${root}-original`;
  cache._usageStepsForTests(async step => {
    if (step !== 'write:based') return;
    await rename(root, relocated);
    await mkdir(root);
  });
  try {
    await retainPickWindows([{ ...windows[0], key: { ...key, revision: 'before-swap' } }], identity, () => true);
    assert.deepEqual(await readdir(root), [], 'a substituted root must receive no cache files');
  } finally {
    cache._usageStepsForTests(null);
    await rmdir(root);
    await rename(relocated, root);
  }
  assert.deepEqual(await entries(), [retained]);

  const legacy = cache.dirFor('legacy');
  await mkdir(legacy);
  const file = join(legacy, 'head-bass.flac');
  await writeFile(file, '');
  await truncate(file, 1024 ** 3);
  await cache.markUsageStale();
  await cache.usage();
  await retainPickWindows([{ ...windows[0], key: { ...key, revision: 'later' } }], identity, () => true);
  assert.deepEqual(await entries(), [retained]);
  assert.equal((await cache.sweep(1024 ** 3, { force: true })).removed, 0);
  assert.equal((await stat(file)).size, 1024 ** 3);
});
