// The local backend says whether it can run the whole-file facets BEFORE its
// resident worker starts (#2482).
//
// The whole-file slice a regular run plans before its regular pass asks
// `wholeFileAvailable()`. On the local backend that was set only by the
// worker's ready line, and the worker starts on the regular pass's first
// track, after that slice: the slice saw "unknown", planned nothing, and every
// new track's tail was read before its edges existed. The throwaway capability
// probe (`refreshCapabilities()`) now runs the worker's own ffmpeg test.
//
// The contracts pinned here:
//   - the probe reports whole-file, loudness-curve and 25 ms levels capability from an
//     ffmpeg on PATH, without starting the worker;
//   - the whole-file backfill then plans the tracks that need the facets.
//
// A real python3 runs the probe (skipped without one); the worker is a stub
// that records that it started. Run: `npm test -- analyzer-local-probe`.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const python = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
const hasPython = !python.error && python.status === 0;

const stateDir = createTempDir(join(tmpdir(), 'subwave-local-probe-'));
const started = join(stateDir, 'worker-started');
const worker = join(stateDir, 'worker.py');
writeFileSync(worker, `import json, sys
open(${JSON.stringify(started)}, 'w').close()
print(json.dumps({'ready': True, 'facets_capable': True, 'whole_file_capable': True}), flush=True)
for line in sys.stdin:
    pass
`);
// An ffmpeg the probe finds on PATH, whatever the host has installed.
const bin = join(stateDir, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'ffmpeg'), '#!/bin/sh\nexit 0\n');
chmodSync(join(bin, 'ffmpeg'), 0o755);
process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`;

process.env.STATE_DIR = stateDir;
// No sidecar answers here, so the local backend is the one resolved.
process.env.ANALYZE_URL = 'http://127.0.0.1:9';
if (hasPython) process.env.ANALYZE_PYTHON = python.stdout.trim();
process.env.ANALYZE_WORKER = worker;
process.env.ANALYZE_WHOLE_FILE = '1';

const db = await import('../src/music/library-db.js');
const analyzer = await import('../src/music/analyzer.js');
const { wholeFileBackfillPlan } = await import('../src/music/analyze.js');
await db.open({ embeddingDim: 8, adoptStoredDim: true });

after(async () => {
  analyzer.shutdown();
  if (db.isOpen()) db.close();
  await removeTempDir(stateDir);
});

test('the local probe reports whole-file capability before the worker starts', { skip: !hasPython && 'python3 is unavailable' }, async () => {
  assert.equal(await analyzer.isAvailable(), true);
  assert.equal(analyzer.backendLabel(), 'local');
  assert.equal(analyzer.wholeFileAvailable(), null, 'fixture: nothing has said yet');
  await analyzer.refreshCapabilities();
  assert.equal(analyzer.wholeFileAvailable(), true);
  assert.equal(analyzer.loudnessCurveAvailable(), true);
  assert.equal(analyzer.fineLevelsAvailable(), true);
  assert.equal(existsSync(started), false, 'the resident worker was never started to find out');
});

test('so the whole-file slice before the regular pass plans a new track', { skip: !hasPython && 'python3 is unavailable' }, async () => {
  db.upsertTrackMeta('new1', { title: 'new1', artist: 'A', album: 'B', duration: 214 });
  const plan = await wholeFileBackfillPlan(undefined, db.needsAnalysisIds());
  assert.ok(plan);
  assert.deepEqual(plan.items.map((i) => [i.id, i.facets]), [['new1', ['loudness', 'edges']]]);
  assert.equal(plan.byFacet.reduce((n, c) => n + (c.skipped['no-whole-file'] ?? 0), 0), 0);
  assert.equal(existsSync(started), false, 'planning starts no worker');
});
