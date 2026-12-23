// The station's first analysis run, armed when setup first finishes and kept
// armed until it starts. Every decision is setup/first-analysis-policy.ts; this
// module only reads the inputs, keeps the mark in setup-config.json
// (`firstAnalysisArmedAt`) and logs.
//
// The mark is on disk so a controller restart (a multi-station switch is one)
// keeps a run that was still owed: the boot hook tries it again. While it is
// set, one unref'd timer tries again every few minutes, so a slot that frees
// or an analyzer that comes up starts the run without anyone asking. "Started"
// means startAnalyzer() returned: a spawn that then fails is the tagger's
// failed run like any other, and the Library page starts the next one.
//
// The heavy dependencies are injectable so the route tests never spawn a real
// analysis (`_setFirstAnalysisDepsForTests`).

import { loadSetupConfig, saveSetupConfig } from './config.js';
import { getSetupStatus } from './firstRun.js';
import {
  armsFirstAnalysis,
  firstAnalysisHoldLine,
  firstAnalysisStep,
  type FirstAnalysisArmInput,
  type FirstAnalysisHold,
  type FirstAnalysisStep,
} from './first-analysis-policy.js';
import { startAnalyzer, tagger } from '../broadcast/tagger.js';
import * as analyzer from '../music/analyzer.js';
import * as db from '../music/library-db.js';
import * as library from '../music/library.js';
import { queue } from '../broadcast/queue.js';

export interface FirstAnalysisDeps {
  start: () => void;
  running: () => boolean;
  analyzerReachable: () => Promise<boolean>;
  analysedRows: () => Promise<number | null>;
  status: () => Promise<{ needsSetup: boolean; hosted: boolean }>;
  log: (kind: 'scheduler' | 'error', line: string) => void;
  retryMs: number;
}

const realDeps: FirstAnalysisDeps = {
  start: () => startAnalyzer({ wholeFile: true }),
  running: () => tagger.running,
  analyzerReachable: () => analyzer.isAvailable().catch(() => false),
  // The controller opens library.db on first use, which on a new station may
  // not have happened yet; load() is idempotent.
  analysedRows: async () => {
    try {
      await library.load();
      return db.analysedCount();
    } catch {
      return null;
    }
  },
  status: getSetupStatus,
  log: (kind, line) => queue.log(kind, line),
  retryMs: 2 * 60_000,
};

let deps: FirstAnalysisDeps = realDeps;
let timer: NodeJS.Timeout | null = null;
let inFlight: Promise<FirstAnalysisStep | null> | null = null;
let lastHold: FirstAnalysisHold | null = null;

function keepTrying(): void {
  if (timer) return;
  timer = setInterval(() => { void tryFirstAnalysis(); }, deps.retryMs);
  timer.unref();
}

function stopTrying(): void {
  if (timer) clearInterval(timer);
  timer = null;
  lastHold = null;
}

async function disarm(): Promise<void> {
  stopTrying();
  await saveSetupConfig({ firstAnalysisArmedAt: undefined });
}

// Called by POST /onboarding/save once setup is marked complete. Arms the run
// when the policy says so, then makes the first try.
export async function armAfterSetup(input: Omit<FirstAnalysisArmInput, 'analysedRows'>): Promise<void> {
  if (!armsFirstAnalysis({ ...input, analysedRows: await deps.analysedRows() })) return;
  await saveSetupConfig({ firstAnalysisArmedAt: new Date().toISOString() });
  await tryFirstAnalysis();
}

// Boot: a run still owed from before the restart. Never fatal.
export async function resumeFirstAnalysisAtBoot(): Promise<void> {
  const sc = await loadSetupConfig();
  if (sc.firstAnalysisArmedAt) await tryFirstAnalysis();
}

// One try at an armed run; concurrent callers share it. null when nothing is
// armed.
export function tryFirstAnalysis(): Promise<FirstAnalysisStep | null> {
  if (!inFlight) inFlight = tryOnce().finally(() => { inFlight = null; });
  return inFlight;
}

async function tryOnce(): Promise<FirstAnalysisStep | null> {
  try {
    const sc = await loadSetupConfig();
    if (!sc.firstAnalysisArmedAt) {
      stopTrying();
      return null;
    }
    const { needsSetup, hosted } = await deps.status();
    const base = { needsSetup, hosted, analysedRows: await deps.analysedRows(), running: deps.running() };
    // Probe the analyzer only when it is the last thing in the way.
    let step = firstAnalysisStep({ ...base, analyzerReachable: true });
    if (step.act === 'start') {
      const analyzerReachable = await deps.analyzerReachable();
      // The probe awaited, so read the slot again.
      step = firstAnalysisStep({ ...base, running: deps.running(), analyzerReachable });
    }
    if (step.act === 'start') {
      try {
        deps.start();
      } catch (err) {
        deps.log('error', `The first library analysis did not start: ${err instanceof Error ? err.message : String(err)}`);
        keepTrying();
        return step;
      }
      await disarm();
      deps.log('scheduler', 'Setup finished: analysing the library (bpm, key, intros and the loudness the waveforms are drawn from)');
    } else if (step.act === 'hold') {
      if (step.reason !== lastHold) deps.log('scheduler', firstAnalysisHoldLine(step.reason));
      lastHold = step.reason;
      keepTrying();
    } else {
      await disarm();
      if (step.reason === 'analysed') deps.log('scheduler', 'First library analysis not needed: the library already has analysed tracks');
    }
    return step;
  } catch (err) {
    deps.log('error', `The first library analysis check failed: ${err instanceof Error ? err.message : String(err)}`);
    keepTrying();
    return null;
  }
}

export function _setFirstAnalysisDepsForTests(patch: Partial<FirstAnalysisDeps>): void {
  deps = { ...realDeps, ...patch };
}

export function _resetFirstAnalysisForTests(): void {
  stopTrying();
  inFlight = null;
  deps = realDeps;
}
