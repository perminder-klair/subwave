import { setTimeout as delay } from 'node:timers/promises';
import { claimStemCacheGate } from './stem-cache-gate.js';

export type AnalyzerJob = 'pick-time-grid' | 'beat-grid' | 'pick-time-stems' | 'hybrid-observation';

let releaseGate: (() => void) | null = null;
let active: AnalyzerJob | null = null;
let pickTimeGridWaiting = false;

export function claimAnalyzerJob(job: AnalyzerJob): boolean {
  if (active) {
    prioritizeAnalyzerJob(job);
    return false;
  }
  if (job !== 'pick-time-grid' && pickTimeGridWaiting) return false;
  releaseGate = claimStemCacheGate();
  if (!releaseGate) return false;
  active = job;
  if (job === 'pick-time-grid') pickTimeGridWaiting = false;
  return true;
}

/** Claim the slot, waiting for a job already on it until `untilMs`. A job of
 *  the same kind is not waited for: that is another render, minutes long. False
 *  when the time runs out or `canContinue` says the work is no longer wanted. */
export async function claimAnalyzerJobBy(job: AnalyzerJob, untilMs: number, canContinue: () => boolean): Promise<boolean> {
  while (!claimAnalyzerJob(job)) {
    if (active === job || Date.now() >= untilMs) return false;
    await delay(100);
    if (!canContinue()) return false;
  }
  return true;
}

export function releaseAnalyzerJob(job: AnalyzerJob): void {
  if (active !== job) return;
  active = null;
  releaseGate?.();
  releaseGate = null;
}

export function analyzerJobActive(job: AnalyzerJob): boolean {
  return active === job;
}

/** Whether any analyzer job holds the slot (a background beat grid or pick-time stems). */
export function anyAnalyzerJobActive(): boolean {
  return active !== null;
}

export function cancelAnalyzerJobWait(job: AnalyzerJob): void {
  if (job === 'pick-time-grid') pickTimeGridWaiting = false;
}

export function analyzerJobWaiting(job: AnalyzerJob): boolean {
  return job === 'pick-time-grid' && pickTimeGridWaiting;
}

export function prioritizeAnalyzerJob(job: AnalyzerJob): void {
  if (job === 'pick-time-grid' && active !== 'pick-time-grid') pickTimeGridWaiting = true;
}
