// The daily original-year run (#2681): every decision it makes. Pure, pinned by
// scripts/year-job.test.ts; broadcast/year-job.ts only reads, writes and logs.
// Built like scheduled tagging (tag-schedule-policy.ts) and on its parts: the
// gate names the input it needs next and is asked again once it has it, "skip"
// uses the station day and "hold" does not.
//
// Why a job at all: a not-found year expires, but lookups otherwise run only
// inside a tag run or Reconcile, and a library nothing is added to gets neither.

import type { QuietState } from './analyze-quiet-pure.js';
import { YEAR_REASKS_PER_DAY } from './original-year-policy.js';
import { quietHold, scheduleDue, type ScheduledRunEnd } from './tag-schedule-policy.js';

// Station time from which the day's run may start: after the nightly jobs and
// the default scheduled tagging (02:30), which asks the due years itself. A
// floor, not a window: a station that is off at night runs it later that day.
export const YEAR_JOB_TIME = '05:30';

// Every track one run may ask, new and failed ones included. The run holds the
// slot an operator's Start needs, so it stays minutes long even on a library
// whose lookups have never run.
export const YEAR_JOB_LIMIT = YEAR_REASKS_PER_DAY;

export const YEAR_JOB_OUTCOMES = ['running', 'ok', 'failed', 'stopped', 'skipped', 'missed', 'interrupted'] as const;

/** `state/year-lookups.json`, written only by the job. */
export interface YearJobRecord {
  version: 1;
  /** The last station day used (run, skipped or missed). */
  lastDay: string | null;
  outcome: (typeof YEAR_JOB_OUTCOMES)[number] | null;
  detail: string | null;
  at: string | null;
}

export const EMPTY_YEAR_JOB_RECORD: YearJobRecord = {
  version: 1, lastDay: null, outcome: null, detail: null, at: null,
};

/** Lenient: an unreadable field reads as absent, never throws. */
export function normalizeYearJobRecord(raw: unknown): YearJobRecord {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    version: 1,
    lastDay: /^\d{4}-\d{2}-\d{2}$/.test(str(r.lastDay) ?? '') ? str(r.lastDay) : null,
    outcome: YEAR_JOB_OUTCOMES.find((o) => o === r.outcome) ?? null,
    detail: str(r.detail),
    at: str(r.at),
  };
}

export interface YearJobInput {
  /** settings.embedding.enrichment.originalYear. */
  enabled: boolean;
  today: string;
  minuteOfDay: number;
  lastDay: string | null;
  /** A library run is going, or a source switch is waiting for one. Read fresh
   *  for every call. */
  busy: boolean;
  /** Lookups due now (dueYearIds); undefined until read ('need-due'). */
  due?: number;
  quiet: { enabled: boolean; minutes: number };
  /** Undefined until probed ('need-listeners'); null = unknown, fails open. */
  listeners?: number | null;
  quietState: QuietState;
  nowMs: number;
}

export type YearJobGate =
  /** Off, before the time, or the day already used. */
  | { kind: 'idle' }
  | { kind: 'need-due' }
  | { kind: 'need-listeners' }
  | { kind: 'hold'; reason: 'busy' | 'quiet'; text: string; quietState: QuietState }
  | { kind: 'skip'; detail: string }
  | { kind: 'start'; detail: string };

export function yearJobGate(i: YearJobInput): YearJobGate {
  if (!i.enabled) return { kind: 'idle' };
  const due = scheduleDue({
    auto: { mode: 'daily', time: YEAR_JOB_TIME }, today: i.today, minuteOfDay: i.minuteOfDay, lastDay: i.lastDay,
  });
  if (due !== 'due') return { kind: 'idle' };
  if (i.busy) {
    return { kind: 'hold', reason: 'busy', text: 'another library run is going', quietState: { quietSince: null } };
  }
  if (i.due === undefined) return { kind: 'need-due' };
  if (i.due <= 0) return { kind: 'skip', detail: 'no lookup is due' };
  if (i.quiet.enabled) {
    if (i.listeners === undefined) return { kind: 'need-listeners' };
    const held = quietHold(i.quiet.minutes, i.listeners, i.quietState, i.nowMs);
    if (held) return { kind: 'hold', reason: 'quiet', ...held };
  }
  return { kind: 'start', detail: `${i.due} due` };
}

/** What a turn writes to the record and says in the booth log. */
export interface YearJobStep {
  patch: Partial<YearJobRecord> | null;
  message: string | null;
}

const NAME = 'Original-year lookups';

/** A record still `running` that this process never started: the restart that
 *  started it killed the run. The day stays used; what was answered is kept. */
export function yearJobRecovery(rec: YearJobRecord, active: boolean): YearJobStep | null {
  if (rec.outcome !== 'running' || active) return null;
  return {
    patch: { outcome: 'interrupted', detail: 'interrupted by a controller restart' },
    message: `${NAME}: the last run was interrupted by a controller restart; the rest waits for tomorrow`,
  };
}

export interface YearJobWaiting { day: string; reason: 'busy' | 'quiet'; text: string }

/** A hold said once per reason and day, not once per tick. */
export function yearJobHold(
  prev: YearJobWaiting | null, gate: Pick<YearJobWaiting, 'reason' | 'text'>, today: string,
): { waiting: YearJobWaiting; message: string | null } {
  const same = prev?.day === today && prev.reason === gate.reason;
  return {
    waiting: { day: today, reason: gate.reason, text: gate.text },
    message: same ? null : `${NAME} waiting: ${gate.text}`,
  };
}

/** A hold that stood until the station's midnight: that day is missed. */
export function yearJobLapsed(waiting: YearJobWaiting | null, today: string): YearJobStep | null {
  if (!waiting || waiting.day === today) return null;
  return {
    patch: { lastDay: waiting.day, outcome: 'missed', detail: waiting.text },
    message: `${NAME} did not run on ${waiting.day}: ${waiting.text} all day`,
  };
}

/** Nothing due is the normal day, so it uses the day without a booth line. */
export function yearJobSkipped(today: string, detail: string): YearJobStep {
  return { patch: { lastDay: today, outcome: 'skipped', detail }, message: null };
}

/** The day is used before the run is spawned, so a restart never repeats it. */
export function yearJobStarting(today: string, detail: string): YearJobStep {
  return { patch: { lastDay: today, outcome: 'running', detail }, message: `${NAME} starting (${detail})` };
}

/** How the run ended. A failure is not retried: every lookup it did not reach
 *  is still due tomorrow. */
export function yearJobEnded(end: Pick<ScheduledRunEnd, 'outcome' | 'error' | 'exitCode'>): YearJobStep {
  if (end.outcome === 'ok') return { patch: { outcome: 'ok', detail: null }, message: null };
  const detail = end.error ?? (end.exitCode != null ? `exit ${end.exitCode}` : null);
  return {
    patch: { outcome: end.outcome, detail },
    message: `${NAME} ${end.outcome}${detail ? `: ${detail}` : ''}. The rest waits for tomorrow`,
  };
}
