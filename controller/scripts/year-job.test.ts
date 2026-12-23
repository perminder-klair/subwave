// The daily original-year run (#2681): its policy, and its tick driven through
// injected deps so nothing spawns and nothing reaches the network.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTempDir } from './test-utils/temp-dir.js';

const stateRoot = createTempDir(path.join(tmpdir(), 'subwave-year-job-'));
process.env.STATE_DIR = stateRoot;

const { normalizeYearJobRecord, yearJobGate, YEAR_JOB_LIMIT, YEAR_JOB_TIME } = await import('../src/music/year-job-policy.js');
const { YEAR_REASKS_PER_DAY } = await import('../src/music/original-year-policy.js');
const { createYearJob } = await import('../src/broadcast/year-job.js');
const { bulkPassRunning, clearPidfile, libraryRunMode, writePidfile } = await import('../src/music/tagger-lock.js');
const { isRunLogId, runLogId } = await import('../src/broadcast/tagger-run-log.js');

const AT = 5 * 60 + 30;
type End = { outcome: 'ok' | 'failed' | 'stopped'; error?: string | null; exitCode?: number | null };

function harness(record: unknown = null) {
  const h = {
    enabled: true, today: '2026-12-21', minuteOfDay: AT, busy: false, due: 3, listeners: 0 as number | null,
    quiet: { enabled: false, minutes: 10 }, startThrows: false, dueThrows: false,
    onDue: undefined as (() => void) | undefined,
    file: record as unknown, dueReads: 0, probes: 0, logs: [] as string[], starts: [] as Array<(e: End) => void>,
  };
  const make = () => createYearJob({
    enabled: () => h.enabled,
    clock: () => ({ today: h.today, minuteOfDay: h.minuteOfDay }),
    busy: () => h.busy,
    dueCount: async () => {
      h.dueReads++;
      if (h.dueThrows) throw new Error('database is locked');
      h.onDue?.();
      return h.due;
    },
    quiet: () => h.quiet,
    probeListeners: async () => { h.probes++; return h.listeners; },
    start: (onExit) => {
      if (h.startThrows) throw new Error('spawn exploded');
      h.starts.push((e) => onExit({ error: null, exitCode: null, ...e } as Parameters<typeof onExit>[0]));
    },
    readRecord: async () => h.file,
    writeRecord: async (r) => { h.file = JSON.parse(JSON.stringify(r)); },
    log: (m) => { h.logs.push(m); },
  });
  return { h, make, job: make() };
}
const T0 = Date.parse('2026-12-21T05:34:00Z');
const at = (min: number) => new Date(T0 + min * 60_000);
const settle = () => new Promise((r) => setImmediate(r));
const file = (h: { file: unknown }) => normalizeYearJobRecord(h.file);

test('one run a station day, and the next day another', async () => {
  const { h, job } = harness();
  await job.tick(at(0));
  assert.equal(h.starts.length, 1);
  assert.deepEqual([file(h).lastDay, file(h).outcome], ['2026-12-21', 'running']);
  h.starts[0]({ outcome: 'ok' });
  await settle();
  assert.equal(file(h).outcome, 'ok');
  await job.tick(at(5));
  assert.equal(h.starts.length, 1);
  h.today = '2026-12-22';
  await job.tick(at(24 * 60));
  assert.equal(h.starts.length, 2);
});

test('before its time, or with the enrichment switch off, it reads nothing', async () => {
  const { h, job } = harness();
  h.minuteOfDay = AT - 1;
  await job.tick(at(0));
  h.minuteOfDay = AT;
  h.enabled = false;
  await job.tick(at(5));
  assert.deepEqual([h.dueReads, h.probes, h.starts.length, h.file], [0, 0, 0, null]);
  h.enabled = true;
  await job.tick(at(10));
  assert.equal(h.starts.length, 1, 'switched on later the same day, the day is still owed');
});

test('nothing due: no run, no listener probe, no booth line, and the day is used', async () => {
  const { h, job } = harness();
  h.due = 0;
  h.quiet.enabled = true;
  await job.tick(at(0));
  await job.tick(at(5));
  assert.deepEqual([h.dueReads, h.probes, h.starts.length, h.logs.length], [1, 0, 0, 0]);
  assert.equal(file(h).outcome, 'skipped');
});

test('a station that was off at the time runs it later the same day', async () => {
  const { h, job } = harness({ version: 1, lastDay: '2026-12-19', outcome: 'ok' });
  h.minuteOfDay = 22 * 60;
  await job.tick(at(0));
  assert.equal(h.starts.length, 1);
});

test('it waits for another library run, says so once, and starts when the slot frees', async () => {
  const { h, job } = harness();
  h.busy = true;
  await job.tick(at(0));
  await job.tick(at(5));
  assert.deepEqual([h.starts.length, h.dueReads, h.logs.length], [0, 0, 1]);
  h.busy = false;
  await job.tick(at(10));
  assert.equal(h.starts.length, 1);
});

test('a run started while it was reading keeps the slot', async () => {
  const { h, job } = harness();
  h.onDue = () => { h.busy = true; };
  await job.tick(at(0));
  assert.equal(h.starts.length, 0);
  assert.equal(file(h).lastDay, null, 'the day is not used');
});

test('quiet times hold the start for the full window; an unknown count does not', async () => {
  const { h, job } = harness();
  h.quiet.enabled = true;
  h.listeners = 2;
  await job.tick(at(0));
  h.listeners = 3;
  await job.tick(at(5));
  assert.equal(h.logs.length, 1, 'said once however the count moves');
  h.listeners = 0;
  await job.tick(at(10));
  await job.tick(at(15));
  assert.equal(h.starts.length, 0);
  await job.tick(at(20));
  assert.equal(h.starts.length, 1);

  const b = harness();
  b.h.quiet.enabled = true;
  b.h.listeners = null;
  await b.job.tick(at(0));
  assert.equal(b.h.starts.length, 1);
});

test('a hold that stands all day is a missed day, and the new day starts fresh', async () => {
  const { h, job } = harness();
  h.busy = true;
  await job.tick(at(0));
  h.today = '2026-12-22';
  h.minuteOfDay = 4;
  h.busy = false;
  await job.tick(at(19 * 60));
  assert.deepEqual([file(h).lastDay, file(h).outcome], ['2026-12-21', 'missed']);
  h.minuteOfDay = AT;
  await job.tick(at(24 * 60));
  assert.equal(h.starts.length, 1);
});

test('a restart mid-run marks it interrupted and does not run the day twice', async () => {
  const { h, job, make } = harness();
  await job.tick(at(0));
  const restarted = make();
  await restarted.tick(at(5));
  await restarted.tick(at(10));
  assert.equal(h.starts.length, 1);
  assert.equal(file(h).outcome, 'interrupted');
  assert.equal(h.logs.filter((l) => l.includes('restart')).length, 1);
  h.today = '2026-12-22';
  await restarted.tick(at(24 * 60));
  assert.equal(h.starts.length, 2);
});

test('a stopped, failed or unstartable run uses the day', async () => {
  for (const outcome of ['stopped', 'failed'] as const) {
    const { h, job } = harness();
    await job.tick(at(0));
    h.starts[0]({ outcome, exitCode: 1 });
    await settle();
    await job.tick(at(5));
    assert.deepEqual([h.starts.length, file(h).outcome], [1, outcome]);
  }
  const { h, job } = harness();
  h.startThrows = true;
  await job.tick(at(0));
  assert.equal(file(h).outcome, 'failed');
  assert.match(file(h).detail!, /spawn exploded/);
});

test('an unreadable library is said once and tried again, never thrown', async () => {
  const { h, job } = harness();
  h.dueThrows = true;
  await job.tick(at(0));
  await job.tick(at(5));
  assert.deepEqual([h.logs.length, file(h).lastDay], [1, null]);
  h.dueThrows = false;
  await job.tick(at(10));
  assert.equal(h.starts.length, 1);
});

test('overlapping ticks start one run', async () => {
  const { h, job } = harness();
  await Promise.all([job.tick(at(0)), job.tick(at(0))]);
  assert.equal(h.starts.length, 1);
});

test('a mangled record reads as clean', () => {
  for (const bad of [null, 'x', [], { lastDay: 'soon', outcome: 'maybe', detail: 4 }]) {
    assert.deepEqual(normalizeYearJobRecord(bad), { version: 1, lastDay: null, outcome: null, detail: null, at: null });
  }
});

test('the gate asks in order, and the run is never larger than a day of re-asks', () => {
  const base = {
    enabled: true, today: 'd', minuteOfDay: AT, lastDay: null, busy: false,
    quiet: { enabled: true, minutes: 10 }, quietState: { quietSince: null }, nowMs: 0,
  };
  assert.equal(yearJobGate(base).kind, 'need-due');
  assert.equal(yearJobGate({ ...base, due: 1 }).kind, 'need-listeners');
  assert.equal(YEAR_JOB_TIME, '05:30');
  assert.equal(YEAR_JOB_LIMIT, YEAR_REASKS_PER_DAY);
});

test('its lock blocks a second run by hand but is no analyzer pass', () => {
  const info = { pid: process.pid, startedAt: new Date().toISOString(), args: [] };
  writePidfile({ ...info, mode: 'years' });
  assert.equal(libraryRunMode(), 'years');
  assert.equal(bulkPassRunning(), false, 'stem renders carry on');
  writePidfile({ ...info, mode: 'tag' });
  assert.equal(bulkPassRunning(), true);
  clearPidfile();
  assert.equal(libraryRunMode(), null);
  assert.ok(isRunLogId(runLogId(new Date(), 'years')));
});
