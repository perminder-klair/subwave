// The run log's reporter: how a tagging run says what it is doing, step by step
// (docs/internals/music.md → "The run log"). It words nothing itself; the wording
// is run-log-format.ts.
//
// A run opens with `plan()` (the banner: every step in order, the machines once).
// Each step then runs (`start`, `progress`, `done`) or is `skip`ped with its
// reason, keeping its number, and `finish()` or `stopped()` closes with the
// summary. A problem is said once, where it happens, and listed in the summary.
//
// Each line is emitted once. Under the controller that is the event sentinel,
// whose JSON keeps the indentation the capture side trims off a raw line; from a
// shell it is the plain line. The [progress] channel stays the phases' own
// `reportProgress` calls: nothing here touches it.
//
// One reporter per process, since each run is its own process. In-process tests
// call `resetRunLog()`.

import { reportEvent, type TaggerEvent, type TaggerEventKind } from './tagger-progress.js';
import { MANAGED_ENV } from './tagger-lock.js';
import * as F from './run-log-format.js';

// What an event carries beside its text (tagger-progress.ts TaggerEvent).
type EventOpts = Pick<TaggerEvent, 'hold' | 'replaced'>;
type Sink = (kind: TaggerEventKind, text: string, opts: EventOpts) => void;

const consoleSink: Sink = (kind, text, opts) => {
  if (process.env[MANAGED_ENV] === '1') reportEvent({ kind, text, ...opts });
  else console.log(text);
};
let sink: Sink = consoleSink;

// Tests: capture every line instead of printing it. null puts the console back.
export function setRunLogSink(s: Sink | null): void {
  sink = s ?? consoleSink;
}

// A run that cannot go on, its message already the plain cause and fix: main()
// says it without a stack trace.
export class RunStopped extends Error {}

export interface StepDef { id: string; title: string }

interface StepState extends StepDef {
  startedAt: number | null;
  ms: number | null;
  outcome: F.Outcome | 'skipped' | null;
  // The last progress line said, and the series it belongs to.
  lastDone: number;
  lastAt: number;
  series: string;
}

const newStep = (d: StepDef): StepState =>
  ({ ...d, startedAt: null, ms: null, outcome: null, lastDone: 0, lastAt: 0, series: '' });

const KIND: Record<F.Outcome, TaggerEventKind> = { ok: 'success', partial: 'warning', failed: 'error' };

export class Step {
  constructor(private readonly run: RunLog, private readonly st: StepState) {}

  private ref(): F.StepRef {
    return this.run.refOf(this.st);
  }

  // `at`: when the work began, for a step reported once its outcome is known.
  start(s: { runsOn?: string; scope?: string; at?: number } = {}): this {
    if (this.st.startedAt != null || this.st.outcome != null) return this;
    this.st.startedAt = s.at ?? this.run.now();
    this.st.lastAt = this.st.startedAt;
    this.run.current = this.st;
    for (const line of F.headerLines({ ...this.ref(), ...s })) this.run.emit('info', line);
    return this;
  }

  note(text: string): void {
    this.run.emit('info', F.detailLine(text));
  }

  // Call as often as convenient: F.progressDue decides which are said.
  progress(done: number, total: number, what?: string): void {
    if (this.run.progressDue(this.st, done, total, what)) this.run.emit('info', F.progressLine(done, total, what));
  }

  // No total to show; `about` paces the lines when the size is roughly known.
  progressCount(done: number, what: string, about: number | null): void {
    if (this.run.progressDue(this.st, done, about, what)) this.run.emit('info', F.progressCountLine(done, what));
  }

  done(result: { summary: string; outcome?: F.Outcome }): void {
    if (this.st.outcome != null) return;
    this.start();
    const outcome = result.outcome ?? 'ok';
    this.st.ms = this.run.now() - this.st.startedAt!;
    this.close(outcome);
    this.run.emit(KIND[outcome], F.resultLine({ ...this.ref(), outcome, summary: result.summary, ms: this.st.ms }));
  }

  // Before or after start(): some steps only learn they have nothing to do once
  // they have looked.
  skip(reason: string): void {
    if (this.st.outcome != null) return;
    this.close('skipped');
    this.run.emit('info', F.skipLine({ ...this.ref(), reason }));
  }

  private close(outcome: F.Outcome | 'skipped'): void {
    this.st.outcome = outcome;
    if (this.run.current === this.st) this.run.current = null;
  }
}

export class RunLog {
  private readonly steps: StepState[] = [];
  // Each problem's line, and how often it came up.
  private readonly problems = new Map<string, number>();
  private closed = false;
  // The clock (tests set their own).
  now: () => number = () => Date.now();
  private readonly startedAt = Date.now();
  // The step that is running: where a helper's progress goes.
  current: StepState | null = null;

  constructor(readonly verbose = false) {}

  emit(kind: TaggerEventKind, text: string, opts: EventOpts = {}): void {
    sink(kind, text, opts);
  }

  refOf(st: StepState): F.StepRef {
    return { n: this.steps.indexOf(st) + 1, total: this.steps.length, title: st.title };
  }

  // One step can count several things in turn (tags, then years), each from 0:
  // a new series starts its own count, or it would stay silent until it passed
  // the last one's.
  progressDue(st: StepState, done: number, total: number | null, what = ''): boolean {
    const series = `${total}|${what}`;
    if (series !== st.series || done < st.lastDone) {
      st.series = series;
      st.lastDone = 0;
    }
    const now = this.now();
    if (!F.progressDue({ done, total, lastDone: st.lastDone, sinceLastMs: now - st.lastAt })) return false;
    st.lastDone = done;
    st.lastAt = now;
    return true;
  }

  plan(title: string, steps: StepDef[], machines: string[]): void {
    this.steps.push(...steps.map(newStep));
    for (const line of F.bannerLines({ title, steps: steps.map(s => s.title), machines })) this.emit('info', line);
  }

  // The planned step `id` that is not closed yet, else a new one at the end (a
  // phase called on its own, by a test or a helper).
  step(id: string, title = id): Step {
    let st = this.steps.find(s => s.id === id && s.outcome == null);
    if (!st) this.steps.push(st = newStep({ id, title }));
    return new Step(this, st);
  }

  // Skip every step not started yet, with one reason.
  skipRest(reason: string): void {
    for (const st of this.steps) if (st.startedAt == null) new Step(this, st).skip(reason);
  }

  // A repeat of the same words is counted, not said again. A hold always goes
  // out: the controller keeps it for the operator.
  problem(kind: F.ProblemKind, text: string, opts: EventOpts = {}): void {
    const line = F.problemLine(kind, text);
    const seen = this.problems.get(line) ?? 0;
    this.problems.set(line, seen + 1);
    if (seen === 0 || opts.hold) this.emit(kind, line, opts);
  }

  finish(s: { headline: string; library: string }): void {
    this.summary({ ...s, stopped: false });
  }

  // Whether a run was announced and has not said how it ended.
  get open(): boolean {
    return this.steps.length > 0 && !this.closed;
  }

  // The run ends before its last step: the step it was in, then why. The cause
  // is the last 'error' event, which is what the controller shows as the run's
  // error (broadcast/tagger.ts lastErrorText). Before the banner there is no
  // summary to close.
  stopped(cause: string, kind: F.ProblemKind = 'error'): void {
    if (this.closed) return;
    for (const st of this.steps) {
      if (st.startedAt != null && st.outcome == null) {
        new Step(this, st).done({ summary: 'stopped before the end', outcome: kind === 'error' ? 'failed' : 'partial' });
      }
    }
    this.problem(kind, cause);
    if (this.steps.length) this.summary({ headline: '', library: '', stopped: true });
  }

  private summary(s: { headline: string; library: string; stopped: boolean }): void {
    this.closed = true;
    const lines = F.summaryLines({
      ...s,
      totalMs: this.now() - this.startedAt,
      steps: this.steps.map(st => ({ n: this.refOf(st).n, title: st.title, ms: st.ms, outcome: st.outcome })),
      warnings: [...this.problems].map(([line, times]) => ({ line, times })),
    });
    lines.forEach((line, i) => this.emit(i === 0 && !s.stopped ? 'success' : 'info', line));
  }
}

// Tuning numbers and per-track detail are shown only when asked for.
const VERBOSE = process.argv.includes('--verbose') || process.env.RUN_LOG_VERBOSE === '1';

export let runLog = new RunLog(VERBOSE);

export function resetRunLog(verbose = false): RunLog {
  runLog = new RunLog(verbose);
  return runLog;
}

// Shorthands, so a phase need not reach for the instance.
export function step(id: string, title?: string): Step {
  return runLog.step(id, title);
}

export function problem(kind: F.ProblemKind, text: string, opts: EventOpts = {}): void {
  runLog.problem(kind, text, opts);
}

// A detail line under the step that is running.
export function note(text: string): void {
  runLog.emit('info', F.detailLine(text));
}

export function debug(text: string): void {
  if (runLog.verbose) note(text);
}

// Progress of the step that is running, from a helper that does not hold it.
export function progress(done: number, total: number, what?: string): void {
  if (runLog.current) new Step(runLog, runLog.current).progress(done, total, what);
}
