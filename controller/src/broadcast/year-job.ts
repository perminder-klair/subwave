// The daily original-year run (#2681): the impure half, built like
// broadcast/tag-schedule.ts. Its tick follows scheduled tagging's in the same
// cron task (scheduler.ts), so a tag run due at that moment goes first. Every
// decision is music/year-job-policy.ts; this file reads, writes and logs.
//
// The run is a child in the tagger's one single-flight slot
// (tagger.startYearLookups), so it can't run beside a tag, analyse or Reconcile
// run, Stop ends it, and a controller restart kills it (recoverFromRestart).
// Each lookup is stored as it is answered, so nothing is lost either way. With
// nothing due the tick makes no request at all.
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { STATE_DIR } from '../config.js';
import { createSerialFileWriter } from '../util/atomic-file.js';
import { onceAsync } from '../util/async-pool.js';
import { quietAfterMinutes, quietOnlyEnabled, type QuietState } from '../music/analyze-quiet-pure.js';
import {
  YEAR_JOB_LIMIT,
  normalizeYearJobRecord,
  yearJobEnded,
  yearJobGate,
  yearJobHold,
  yearJobLapsed,
  yearJobRecovery,
  yearJobSkipped,
  yearJobStarting,
  type YearJobInput,
  type YearJobRecord,
  type YearJobStep,
  type YearJobWaiting,
} from '../music/year-job-policy.js';
import type { TaggerRunEnd } from './tagger.js';

export const YEAR_JOB_FILE = 'year-lookups.json';

export interface YearJobDeps {
  enabled: () => boolean;
  /** Station-clock date and minute for `now`. */
  clock: (now: Date) => { today: string; minuteOfDay: number };
  busy: () => boolean;
  dueCount: () => Promise<number>;
  quiet: () => { enabled: boolean; minutes: number };
  probeListeners: () => Promise<number | null>;
  start: (onExit: (end: TaggerRunEnd) => void) => void;
  readRecord: () => Promise<unknown>;
  writeRecord: (rec: YearJobRecord) => Promise<void>;
  log: (message: string) => void;
}

export function createYearJob(deps: YearJobDeps) {
  let record: YearJobRecord | null = null;
  let active = false;
  let waiting: YearJobWaiting | null = null;
  let quiet: QuietState = { quietSince: null };
  let ticking = false;
  let lastError: string | null = null;

  async function load(): Promise<YearJobRecord> {
    if (!record) {
      let raw: unknown = null;
      try { raw = await deps.readRecord(); } catch { /* absent or unreadable: a clean record */ }
      record = normalizeYearJobRecord(raw);
    }
    return record;
  }

  // The in-memory record changes before the write is awaited, so the day is
  // used the moment a run starts, even if the disk refuses the file.
  function apply(step: YearJobStep | null, now: Date): Promise<void> {
    if (!step) return Promise.resolve();
    if (step.message) deps.log(step.message);
    if (!step.patch) return Promise.resolve();
    record = { ...normalizeYearJobRecord(record), ...step.patch, at: now.toISOString() };
    return deps.writeRecord(record).catch((err: any) =>
      deps.log(`Original-year lookups: could not save ${YEAR_JOB_FILE}: ${err?.message || err}`));
  }

  function clearHold() {
    waiting = null;
    quiet = { quietSince: null };
  }

  async function tickInner(now: Date): Promise<void> {
    await apply(yearJobRecovery(await load(), active), now);
    const { today, minuteOfDay } = deps.clock(now);
    const lapsed = yearJobLapsed(waiting, today);
    if (lapsed) {
      clearHold();
      await apply(lapsed, now);
    }

    const input: Omit<YearJobInput, 'busy' | 'enabled'> = {
      today, minuteOfDay, lastDay: record?.lastDay ?? null, quiet: deps.quiet(), quietState: quiet, nowMs: now.getTime(),
    };
    // Asked again after each await with fresh answers; a start follows the last
    // one with no await between, so a manual Start can't slip in.
    const ask = () => yearJobGate({ ...input, enabled: deps.enabled(), busy: deps.busy() });
    let gate = ask();
    if (gate.kind === 'need-due') {
      input.due = await deps.dueCount();
      gate = ask();
    }
    if (gate.kind === 'need-listeners') {
      input.listeners = await deps.probeListeners();
      gate = ask();
    }

    if (gate.kind === 'hold') {
      const h = yearJobHold(waiting, gate, today);
      if (h.message) deps.log(h.message);
      waiting = h.waiting;
      quiet = gate.quietState;
      return;
    }
    clearHold();
    if (gate.kind === 'skip') await apply(yearJobSkipped(today, gate.detail), now);
    if (gate.kind !== 'start') return;
    const saved = apply(yearJobStarting(today, gate.detail), now);
    active = true;
    const ended = (end: Parameters<typeof yearJobEnded>[0]) => {
      active = false;
      return apply(yearJobEnded(end), new Date());
    };
    try {
      deps.start((end) => void ended(end));
    } catch (err: any) {
      await ended({ outcome: 'failed', error: `could not start: ${err?.message || err}`, exitCode: null });
    }
    await saved;
  }

  return {
    /** One scheduler tick. Never throws; overlapping ticks are dropped. */
    async tick(now: Date = new Date()): Promise<void> {
      if (ticking) return;
      ticking = true;
      try {
        await tickInner(now);
        lastError = null;
      } catch (err: any) {
        // The day is not used, so the next tick tries again; said once.
        const text = String(err?.message || err);
        if (text !== lastError) deps.log(`Original-year lookups check failed: ${text}`);
        lastError = text;
      } finally {
        ticking = false;
      }
    },
  };
}

// The station's instance. Lazy imports keep the factory above testable without
// the library DB, the queue or Icecast.
const RECORD_PATH = path.join(STATE_DIR, YEAR_JOB_FILE);
const writeRecordFile = createSerialFileWriter(RECORD_PATH);

const liveJob = onceAsync(async () => {
  const settings = await import('../settings.js');
  const time = await import('../time.js');
  const tagger = await import('./tagger.js');
  const listeners = await import('./listeners.js');
  const { queue } = await import('./queue.js');
  const library = await import('../music/library.js');
  const years = await import('../music/original-year.js');
  const { libraryRunMode } = await import('../music/tagger-lock.js');
  const { pendingSourceSwitch } = await import('../music/source-switch.js');
  return createYearJob({
    enabled: () => years.yearLookupSettings().enabled,
    clock: (now) => {
      const p = time.zonedParts(now);
      return { today: time.zonedISODate(now), minuteOfDay: p.hour * 60 + p.minute };
    },
    // The pidfile too: a run started by hand never sets tagger.running.
    busy: () => tagger.tagger.running || libraryRunMode() !== null || pendingSourceSwitch() !== null,
    dueCount: async () => {
      await library.load();
      return years.dueYearIds({ limit: YEAR_JOB_LIMIT }).length;
    },
    quiet: () => {
      const audio = settings.get()?.audio;
      return { enabled: quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, audio), minutes: quietAfterMinutes(audio) };
    },
    probeListeners: () => listeners.probeListenerCount(),
    start: (onExit) => tagger.startYearLookups({ onExit }),
    readRecord: async () => JSON.parse(await readFile(RECORD_PATH, 'utf8')),
    writeRecord: (rec) => writeRecordFile(`${JSON.stringify(rec, null, 2)}\n`),
    log: (message) => queue.log('scheduler', message),
  });
});

export async function yearJobTick(): Promise<void> {
  try {
    await (await liveJob()).tick();
  } catch { /* the tick logs its own failures; wiring failures stay out of the cron */ }
}
