// POST /onboarding/save and the first analysis run (setup/first-analysis.ts):
// a new station's first save starts it, a wizard re-run or an older station's
// analysed library never does, and a run that cannot start yet stays armed on
// disk until it can.
//
// The analyzer starter, the slot, the analyzer probe and the catalogue count
// are injected, so nothing here spawns a real analysis. requireAdmin is a no-op
// with ADMIN_USER/ADMIN_PASS unset, so the router mounts bare over real HTTP
// against a temp state dir.
//
// Run: `npm test -- first-analysis-route`.

import assert from 'node:assert/strict';
import { listen as listenHttp } from './test-utils/http.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-first-analysis-route-'));
process.env.STATE_DIR = stateRoot;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;
delete process.env.NAVIDROME_URL;
delete process.env.NAVIDROME_USER;
delete process.env.NAVIDROME_PASS;
delete process.env.SUBWAVE_HOSTED;

const SETUP = path.join(stateRoot, 'setup-config.json');
const NAVIDROME = { url: 'http://127.0.0.1:9', user: 'radio', pass: 's3cret' };

const express = (await import('express')).default;
const { router } = await import('../src/routes/onboarding.js');
const firstAnalysis = await import('../src/setup/first-analysis.js');

const app = express();
app.use(express.json());
app.use(router);
const { server, url: base } = await listenHttp(app);
server.unref();

test.after(async () => {
  firstAnalysis._resetFirstAnalysisForTests();
  await removeTempDir(stateRoot);
});

// The world each test sets up; `starts` counts calls to the starter.
let world = { running: false, reachable: true, analysedRows: 0 as number | null };
let starts = 0;
let lines: string[] = [];

function fresh(setupConfig: Record<string, unknown>) {
  writeFileSync(SETUP, JSON.stringify(setupConfig));
  world = { running: false, reachable: true, analysedRows: 0 };
  starts = 0;
  lines = [];
  firstAnalysis._resetFirstAnalysisForTests();
  firstAnalysis._setFirstAnalysisDepsForTests({
    start: () => { starts += 1; },
    running: () => world.running,
    analyzerReachable: async () => world.reachable,
    analysedRows: async () => world.analysedRows,
    log: (_kind, line) => { lines.push(line); },
    retryMs: 3_600_000,
  });
}

const armedOnDisk = () => !!JSON.parse(readFileSync(SETUP, 'utf8')).firstAnalysisArmedAt;

async function save() {
  const res = await fetch(`${base}/onboarding/save`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ navidrome: { url: '', user: '', pass: '' }, station: 'Test FM' }),
  });
  const body = await res.json() as { status: { needsSetup: boolean } };
  assert.equal(res.status, 200, JSON.stringify(body));
  return body;
}

test('a new station\'s first save starts the analysis once, and disarms it', async () => {
  fresh({ navidrome: NAVIDROME });
  const body = await save();
  assert.equal(body.status.needsSetup, false);
  assert.equal(starts, 1);
  assert.equal(armedOnDisk(), false);
  assert.ok(lines.some(l => l.startsWith('Setup finished: analysing the library')));

  // The next save is a wizard re-run: nothing more.
  await save();
  assert.equal(starts, 1);
});

test('a wizard re-run on a station that finished setup starts nothing', async () => {
  fresh({ navidrome: NAVIDROME, setupCompletedAt: '2026-01-01T00:00:00.000Z' });
  await save();
  assert.equal(starts, 0);
  assert.equal(armedOnDisk(), false);
});

test('an older station with no setupCompletedAt but an analysed library starts nothing', async () => {
  fresh({ navidrome: NAVIDROME });
  world.analysedRows = 4_200;
  await save();
  assert.equal(starts, 0);
  assert.equal(armedOnDisk(), false);
});

test('a station with no music source arms nothing', async () => {
  fresh({});
  const body = await save();
  assert.equal(body.status.needsSetup, true);
  assert.equal(starts, 0);
  assert.equal(armedOnDisk(), false);
});

test('a busy slot holds the run armed, says so once, and it starts when the slot frees', async () => {
  fresh({ navidrome: NAVIDROME });
  world.running = true;
  await save();
  assert.equal(starts, 0);
  assert.equal(armedOnDisk(), true);
  assert.deepEqual(await firstAnalysis.tryFirstAnalysis(), { act: 'hold', reason: 'busy' });
  assert.equal(lines.filter(l => l.includes('another tagging or analysis run')).length, 1);

  world.running = false;
  assert.deepEqual(await firstAnalysis.tryFirstAnalysis(), { act: 'start' });
  assert.equal(starts, 1);
  assert.equal(armedOnDisk(), false);
  assert.equal(await firstAnalysis.tryFirstAnalysis(), null);
  assert.equal(starts, 1);
});

test('an unreachable analyzer holds the run armed across a restart, and boot starts it', async () => {
  fresh({ navidrome: NAVIDROME });
  world.reachable = false;
  await save();
  assert.equal(starts, 0);
  assert.equal(armedOnDisk(), true);
  assert.ok(lines.some(l => l.includes('the analyzer is not reachable yet')));

  // A restart: the in-process state is gone, the mark on disk is not.
  world.reachable = true;
  firstAnalysis._resetFirstAnalysisForTests();
  firstAnalysis._setFirstAnalysisDepsForTests({
    start: () => { starts += 1; },
    running: () => world.running,
    analyzerReachable: async () => world.reachable,
    analysedRows: async () => world.analysedRows,
    log: (_kind, line) => { lines.push(line); },
    retryMs: 3_600_000,
  });
  await firstAnalysis.resumeFirstAnalysisAtBoot();
  assert.equal(starts, 1);
  assert.equal(armedOnDisk(), false);
});

test('an armed run the operator beat to it is dropped without a start', async () => {
  fresh({ navidrome: NAVIDROME });
  world.running = true;
  await save();
  assert.equal(armedOnDisk(), true);

  // The operator's own Library run analysed tracks meanwhile.
  world.running = false;
  world.analysedRows = 120;
  assert.deepEqual(await firstAnalysis.tryFirstAnalysis(), { act: 'disarm', reason: 'analysed' });
  assert.equal(starts, 0);
  assert.equal(armedOnDisk(), false);
});

test('a starter that throws keeps the run armed', async () => {
  fresh({ navidrome: NAVIDROME });
  firstAnalysis._setFirstAnalysisDepsForTests({
    start: () => { throw new Error('spawn refused'); },
    running: () => false,
    analyzerReachable: async () => true,
    analysedRows: async () => 0,
    log: (_kind, line) => { lines.push(line); },
    retryMs: 3_600_000,
  });
  await save();
  assert.equal(armedOnDisk(), true);
  assert.ok(lines.some(l => l.includes('did not start: spawn refused')));
});
