// Tests for the stem cache usage snapshot (music/stem-cache.ts).
//
// A full walk stats every file of every track dir. On a 63k-dir cache that is
// hundreds of thousands of metadata reads: a sleeping disk woken every hour by
// the sweep, and ~12 minutes per walk on a network share. The snapshot keeps the
// last walk's totals and lets the hourly sweep and the doctor reuse them while nothing can have
// changed. What it must never do is let the cache grow past its budget
// unseen, so these tests pin when it is NOT trusted:
// - older than a day (catches dirs added or removed by hand);
// - another root (relocated cache, other station);
// - one an older version's analysis pass marked pending and never settled.
//
// Runs against a temp STATE_DIR set before stem-cache is imported.
// Run: `npm test -- stem-cache-snapshot`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const stateDir = mkdtempSync(join(tmpdir(), 'subwave-stem-snapshot-'));
process.env.STATE_DIR = stateDir;
const stemCache = await import('../src/music/stem-cache.js');
const root = stemCache.stemsRoot();
const snapFile = join(stateDir, 'stem-cache-usage.json');
const MB = 1024 ** 2;
const HOUR = 3600_000;

const readSnap = () => JSON.parse(readFileSync(snapFile, 'utf8'));
// A snapshot written by hand is one from before the usage journal, as an
// upgrade finds it: the journal goes too, and the next read stamps it.
const writeSnap = (over: Record<string, unknown>) => {
  const now = new Date().toISOString();
  rmSync(join(stateDir, 'stem-cache-usage.journal'), { force: true });
  writeFileSync(snapFile, JSON.stringify({ version: 1, root, bytes: 0, dirs: 0, measuredAt: now, updatedAt: now, ...over }));
};
const makeDir = (id: string, bytes: number) => {
  const dir = stemCache.dirFor(id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'head-drums.flac'), Buffer.alloc(bytes));
};
const reset = () => {
  rmSync(root, { recursive: true, force: true });
  rmSync(snapFile, { force: true });
};

// ---- snapshotVerdict (pure) ----------------------------------------------
const now = Date.parse('2026-10-06T12:00:00Z');
const snapAt = (ageMs: number, extra: Record<string, unknown> = {}) => ({
  version: 1 as const, root, bytes: 10, dirs: 1,
  measuredAt: new Date(now - ageMs).toISOString(), updatedAt: new Date(now).toISOString(), ...extra,
});

test('verdict: a fresh snapshot of this root is used', () => {
  assert.equal(stemCache.snapshotVerdict({ snap: snapAt(HOUR), root, nowMs: now }), 'use');
});

test('verdict: none, another root, or older than a day means walk', () => {
  assert.equal(stemCache.snapshotVerdict({ snap: null, root, nowMs: now }), 'walk');
  assert.equal(stemCache.snapshotVerdict({ snap: snapAt(HOUR), root: '/elsewhere', nowMs: now }), 'walk');
  assert.equal(stemCache.snapshotVerdict({ snap: snapAt(25 * HOUR), root, nowMs: now }), 'walk');
});

// ---- usage / sweep against the disk --------------------------------------

test('first usage() walks and records a snapshot; the next one reuses it', async () => {
  reset();
  makeDir('a', 2 * MB);
  assert.equal((await stemCache.usage()).bytes, 2 * MB);
  assert.equal(readSnap().bytes, 2 * MB);
  makeDir('b', 3 * MB); // by hand: invisible until the next full walk
  assert.equal((await stemCache.usage()).bytes, 2 * MB, 'served from the snapshot');
});

test('a day-old snapshot is walked again, which picks up hand-made changes', async () => {
  writeSnap({ bytes: 2 * MB, dirs: 1, measuredAt: new Date(Date.now() - 25 * HOUR).toISOString() });
  const u = await stemCache.usage();
  assert.equal(u.bytes, 5 * MB);
  assert.equal(u.dirs, 2);
});

test('the hourly sweep walks nothing while the snapshot is inside the budget', async () => {
  const r = await stemCache.sweep(100 * MB);
  assert.equal(r.skipped, 'snapshot');
  assert.equal(r.removed, 0);
});

test('a budget below the snapshot walks and evicts, and the snapshot follows', async () => {
  const r = await stemCache.sweep(4 * MB);
  assert.equal(r.skipped, undefined);
  assert.ok(r.removed >= 1);
  assert.ok(readSnap().bytes <= 4 * MB, 'snapshot rewritten from the eviction');
});

// Written by versions whose analysis pass saved stems (before #2661).
test('a pending mark an older version left behind forces one walk, which clears it', async () => {
  writeSnap({ bytes: 1, dirs: 1, pending: { pid: process.pid, since: new Date().toISOString() } });
  const u = await stemCache.usage();
  assert.ok(u.bytes > 1, 'measured from disk, not from the unsettled figure');
  assert.equal(readSnap().pending, undefined, 'the walk clears the mark');
});

// #2352: under tini a pass's process that died can have its pid reused (by a
// restarted controller or tagger child). A pid alone would keep the pass
// "running", and the hourly sweep standing down, for up to two days; the mark
// carries the pass's start identity, as a journal opening does.
// #2253: the figure the sweep records for folders it cannot delete is cleaned
// once, here, so budgetVeto takes a plain number. The file is hand-editable.
test('usage() cleans the stored unevictable figure; every writer cleans it against its new total', async () => {
  rmSync(snapFile, { force: true });
  makeDir('shrink', 5 * MB);
  await stemCache.usage(); // a walk writes a trusted snapshot, so the reads below use the file
  const stuckRead = async (over: Record<string, unknown>) => {
    writeSnap({ bytes: 10 * MB, dirs: 2, ...over });
    return (await stemCache.usage()).unevictableBytes;
  };
  assert.equal(await stuckRead({ unevictableBytes: 4 * MB }), 4 * MB);
  assert.equal(await stuckRead({}), 0, 'absent: none known');
  for (const bad of ['4194304', -1, 0, null, {}, true]) {
    assert.equal(await stuckRead({ unevictableBytes: bad }), 0, JSON.stringify(bad));
  }
  assert.equal(await stuckRead({ unevictableBytes: 20 * MB }), 10 * MB, 'never more than the total it is part of');

  // A writer that shrinks the total cleans the figure against the new one.
  makeDir('shrink', 9 * MB);
  writeSnap({ bytes: 10 * MB, dirs: 2, unevictableBytes: 8 * MB });
  const writes = new stemCache.StemDirWrites();
  await writes.touch('shrink');
  makeDir('shrink', 5 * MB); // the dir went from 9 MB to 5
  await writes.settle();
  assert.deepEqual([readSnap().bytes, readSnap().unevictableBytes], [6 * MB, 6 * MB]);
  // A malformed figure is dropped, not carried.
  writeSnap({ bytes: 10 * MB, dirs: 2, unevictableBytes: 'x' });
  await stemCache.markUsageStale();
  assert.equal(readSnap().stale, true);
  assert.equal('unevictableBytes' in readSnap(), false);
});

test.after(() => rmSync(stateDir, { recursive: true, force: true }));
