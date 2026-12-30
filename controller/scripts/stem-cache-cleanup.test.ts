import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, rename, rmdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { beatThisModelSha256 } from '../src/schemas/beat-grid.js';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateDir = createTempDir(join(tmpdir(), 'subwave-stem-cleanup-'));
process.env.STATE_DIR = stateDir;
process.env.ADMIN_USER = 'operator';
process.env.ADMIN_PASS = 'fixture-password';
delete process.env.SUBWAVE_STEMS_DIR;
after(() => removeTempDir(stateDir));

const settings = await import('../src/settings.js');
const cache = await import('../src/music/stem-cache.js');
const { createStemCleanup } = await import('../src/music/stem-cache-cleanup.js');
const { claimStemCacheGate, stemCacheGatePath } = await import('../src/music/stem-cache-gate.js');
const { pickWindowDirName, windowCacheDigest } = await import('../src/music/pick-window-cache.js');
const db = await import('../src/music/library-db.js');
const root = cache.stemsRoot();
await cache.stemsRootStatus({ prepare: true });
await db.open({ embeddingDim: 8 });
after(() => db.close());
const digest = 'a'.repeat(64);

async function file(dir: string, name: string, data = 'fixture') {
  await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, dir, name), data);
}

function retained(trackId: string, revision = 'original') {
  const key = {
    feature: 'stem-beats' as const, trackId, revision, sha256: digest, bytes: 100, side: 'tail' as const,
    startSample: 0, endSample: 100, edgeSamples: 0,
  };
  const model = 'htdemucs';
  return { dir: pickWindowDirName(windowCacheDigest(key), model), manifest: JSON.stringify({ ...key, model }) };
}

test('Legacy dry run counts recognized stems and requires separate confirmations', async () => {
  await settings.update({ transitions: { stemMixes: true } });
  const protectedIds = new Set(['queued']);
  const cleanup = createStemCleanup(() => protectedIds);
  await file('legacy-track', 'tail-drums.flac');
  await file('legacy-track', 'tail-meta.json', '{}');
  await file('queued', 'head-bass.flac');
  await file('mixed', 'head-bass.flac');
  await file('mixed', 'other.json');
  db.upsertTrackMeta('known-mixed', { title: 'Known track' });
  await file('known-mixed', 'head-bass.flac');
  await file('known-mixed', 'other.json');
  await file('stembeats/pick-time/.pick-active/tail', 'tail-drums.flac');
  await file('stemblends', 'head-bass.flac');
  await file('.orphan-quarantine/orphan', 'head-bass.flac');
  const window = retained('track');
  await file(window.dir, 'window.json', window.manifest);
  await file(window.dir, 'tail-bass.flac');
  await symlink(join(root, 'queued'), join(root, 'symlink-dir'));
  await file('symlink-file', 'head-drums.flac');
  await symlink(join(root, 'queued/head-bass.flac'), join(root, 'symlink-file/tail-bass.flac'));
  const total = (await cache.usage()).bytes;
  const preview = await cleanup.preview('legacy', 'all');
  assert.equal(preview.count, 2);
  assert.equal(preview.bytes, 16);
  await assert.rejects(cleanup.apply(preview.id), /Acknowledge/);
  await cleanup.acknowledge(preview.id);
  const release = claimStemCacheGate();
  assert.ok(release);
  try {
    await assert.rejects(cleanup.apply(preview.id), /active/);
  } finally {
    release();
  }
  assert.deepEqual(await cleanup.apply(preview.id), { removed: 2, freedBytes: 16, error: undefined });
  assert.equal((await cache.usage()).bytes, total - 16);
  await assert.rejects(cleanup.apply(preview.id), /expired/);
  assert.deepEqual(await readdir(join(root, 'known-mixed')), ['other.json']);
  const remaining = await readdir(root);
  for (const dir of ['queued', 'mixed', '.orphan-quarantine', 'stembeats', 'stemblends', 'symlink-file', window.dir]) {
    assert.ok(remaining.includes(dir), dir);
  }
});

test('changes to protection, style, mount or file identity invalidate an acknowledged dry run', async () => {
  const ids = new Set(['queued']);
  const cleanup = createStemCleanup(() => ids);
  await file('candidate', 'tail-bass.flac');
  await assert.rejects(cleanup.preview('new-style', 'all'), /are using this cache/);
  let preview = await cleanup.preview('legacy', 'all');
  await cleanup.acknowledge(preview.id);
  ids.add('candidate');
  await assert.rejects(cleanup.apply(preview.id), /changed/);
  ids.delete('candidate');

  preview = await cleanup.preview('legacy', 'all');
  await cleanup.acknowledge(preview.id);
  await file('candidate', 'tail-bass.flac', 'new version');
  await assert.rejects(cleanup.apply(preview.id), /changed/);

  // New Style's cache can go only while stem mixes are off; Legacy's always.
  await settings.update({ transitions: { stemMixes: false } });
  preview = await cleanup.preview('new-style', 'all');
  await settings.update({ transitions: { stemMixes: true } });
  await assert.rejects(cleanup.apply(preview.id), /changed/);
  await assert.rejects(cleanup.preview('new-style', 'all'), /are using this cache/);

  preview = await cleanup.preview('legacy', 'all');
  const oldRoot = root + '-original';
  await rename(root, oldRoot);
  await mkdir(root);
  try {
    await assert.rejects(cleanup.acknowledge(preview.id), /changed/);
  } finally {
    await rmdir(root);
    await rename(oldRoot, root);
  }
  await cleanup.acknowledge(preview.id);
  cache._usageStepsForTests(async step => {
    if (step === 'write:based') {
      await rename(root, oldRoot);
      await mkdir(root);
    }
  });
  try {
    const result = await cleanup.apply(preview.id);
    assert.equal(result.removed, 0);
    assert.match(result.error ?? '', /mount changed/);
    assert.deepEqual(await readdir(root), []);
  } finally {
    cache._usageStepsForTests(null);
    await rmdir(root);
    await rename(oldRoot, root);
  }
  assert.ok((await readdir(root)).includes('candidate'));
});

test('New Style rarely-played and stale-window filters act on committed windows only', async () => {
  const cleanup = createStemCleanup(() => new Set());
  await settings.update({ audio: { wholeTrackBeatGrids: true }, transitions: { stemMixes: false } });
  for (const id of ['rare', 'airing']) db.upsertTrackMeta(id, { title: id, artist: 'test', album: '', fileSize: 100 });
  db.recordPlay({
    playedAt: new Date().toISOString(), trackId: 'airing', title: 'airing', artist: 'test', album: null,
    source: null, requestedBy: null, showId: null, showName: null,
  });
  const source = { sha256: digest, bytes: 100, complete: true };
  db.requireDb().prepare('INSERT INTO whole_track_beat_grids (track_id, revision, grid_json) VALUES (?, ?, ?)').run(
    'airing', 'new-grid', JSON.stringify({
      status: 'ready', version: 1, backend: 'beat-this-onnx', model: 'small0', modelSha256: beatThisModelSha256.small0[0],
      preprocessingVersion: 1, source, durationMs: 2000, beatsMs: [0, 500, 1000, 1500], downbeatsMs: [0, 1500],
    }),
  );
  const rare = retained('rare'), airing = retained('airing');
  for (const entry of [rare, airing]) {
    await file(entry.dir, 'window.json', entry.manifest);
    await file(entry.dir, 'tail-drums.flac');
  }
  await cache.sweep(undefined, { force: true });
  const dryRare = await cleanup.preview('new-style', 'rarely-played');
  assert.equal(dryRare.count, 1);
  assert.equal((await cleanup.apply(dryRare.id)).removed, 1);
  const dryStale = await cleanup.preview('new-style', 'stale');
  assert.equal(dryStale.count, 1);
  assert.equal((await cleanup.apply(dryStale.id)).removed, 1);
  const left = await readdir(root);
  assert.ok(left.includes('candidate'));
  assert.ok(left.includes('stembeats'));
  assert.ok(left.includes(retained('track').dir), 'a window without current grid evidence should survive stale cleanup');
});

test('the analyzer process shares the cleanup lock even after the controller request ends', async () => {
  const create = claimStemCacheGate();
  assert.ok(create);
  create();
  const child = spawn('python3', ['-c', [
    'import sys',
    'from analyze_worker import stem_cache_lease',
    'with stem_cache_lease({"stem_cache_gate": sys.argv[1]}):',
    '    print("held", flush=True)',
    '    sys.stdin.readline()',
  ].join('\n'), stemCacheGatePath], {
    cwd: new URL('./', import.meta.url), stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  try {
    const [ready] = await Promise.race([once(child.stdout, 'data'), exited]);
    assert.match(String(ready), /held/);
    assert.equal(claimStemCacheGate(true), null);
  } finally {
    child.stdin.end();
    await exited;
  }
  const release = claimStemCacheGate(true);
  assert.ok(release);
  release();
});

test('cleanup HTTP routes require admin access, a dry run and both Legacy confirmations', async () => {
  await settings.update({ transitions: { stemMixes: true } });
  await file('http-track', 'head-drums.flac');
  const { listen } = await import('./test-utils/http.js');
  const express = (await import('express')).default;
  const { router } = await import('../src/routes/stem-cache.js');
  const server = await listen(express().use(express.json(), router));
  try {
    const post = (action: string, body: object, auth = true) => fetch(`${server.url}/stem-cache/cleanup/${action}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(auth ? { Authorization: 'Basic ' + Buffer.from('operator:fixture-password').toString('base64') } : {}),
      },
      body: JSON.stringify(body),
    });
    const selection = { style: 'legacy', choice: 'all' };
    assert.equal((await post('preview', selection, false)).status, 401);
    const preview = await post('preview', selection);
    assert.equal(preview.status, 200);
    const { id } = await preview.json() as { id: string };
    assert.equal((await post('apply', { id, confirm: true })).status, 409);
    assert.equal((await post('acknowledge', { id, acknowledgeIrreversible: false })).status, 400);
    assert.equal((await post('acknowledge', { id, acknowledgeIrreversible: true })).status, 200);
    assert.equal((await post('apply', { id, confirm: false })).status, 400);
    assert.ok((await readdir(root)).includes('http-track'));
    const applied = await post('apply', { id, confirm: true });
    assert.equal(applied.status, 200);
    assert.equal((await readdir(root)).includes('http-track'), false);
  } finally {
    await server.close();
  }
});
