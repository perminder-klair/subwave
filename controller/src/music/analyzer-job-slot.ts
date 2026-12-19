export type AnalyzerJob = 'beat-grid' | 'pick-time-stems';

let active: AnalyzerJob | null = null;

export function claimAnalyzerJob(job: AnalyzerJob): boolean {
  if (active) return false;
  active = job;
  return true;
}

export function releaseAnalyzerJob(job: AnalyzerJob): void {
  if (active === job) active = null;
}

export function analyzerJobActive(job: AnalyzerJob): boolean {
  return active === job;
}

/** Whether any analyzer job holds the slot (a background beat grid or pick-time stems). */
export function anyAnalyzerJobActive(): boolean {
  return active !== null;
}
