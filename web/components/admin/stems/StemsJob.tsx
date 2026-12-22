'use client';

// The preparation job, running or last finished: what it is doing in words, how
// far it has got, and the pause and cancel controls.

import { useRef, useState } from 'react';
import { adminJson, type AdminFetch } from '../../../lib/admin-query';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { Btn, Card } from '../ui';

export type Job = {
  startedAt: number;
  kind: 'beat-grid' | 'stem-beats-selection' | 'stem-beats' | 'retagged-refresh' | 'half-bar-drops';
  status: 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
  total: number;
  ready: number;
  sparse: number;
  skipped: number;
  failed: number;
  clearDrops?: number;
  kicksMeasured?: number;
  structuresMeasured?: number;
  prepareCues: boolean;
  cuesPrepared: number;
  noCues: number;
  cueSkipped: number;
  cueFailed: number;
  cueError: string | null;
  lastGridMs?: number | null;
  lastCueMs?: number | null;
  waiting: boolean;
  paused: boolean;
  device: 'cpu' | 'gpu' | null;
  fallbackReason: string | null;
  error: string | null;
};

const WORK: Record<Job['kind'], { doing: string; name: string }> = {
  'beat-grid': { doing: 'Mapping the beat of each song', name: 'Beat grid run' },
  'stem-beats-selection': { doing: 'Checking the selected songs', name: 'Song check' },
  'stem-beats': { doing: 'Looking for mix points', name: 'Mix point search' },
  'retagged-refresh': { doing: 'Refreshing retagged songs', name: 'Retagged-song refresh' },
  'half-bar-drops': { doing: 'Placing bar lines', name: 'Bar-line run' },
};

export const jobActive = (job: Job | null | undefined) => job?.status === 'running' || job?.status === 'cancelling';

/** The Library page shows this same card while a job runs and after one fails,
 *  so a failure and its error stay in sight there; a finished or cancelled run
 *  stays on the Stems page alone (library/BeatGridControls.tsx BeatGridLibraryJob). */
export const jobShownOnLibrary = (job: Job | null | undefined) => jobActive(job) || job?.status === 'failed';

export function jobTitle(job: Job): string {
  const { doing, name } = WORK[job.kind];
  switch (job.status) {
    case 'running': return job.paused ? 'Paused' : job.waiting ? 'Waiting for the analyzer' : doing;
    case 'cancelling': return 'Stopping after this song';
    case 'complete': return `${name} finished`;
    case 'cancelled': return `${name} cancelled`;
    case 'failed': return `${name} failed`;
  }
}

export function jobFigures(job: Job): { done: number; parts: string[] } {
  const some = (n: number, words: string) => (n > 0 ? [`${n.toLocaleString()} ${words}`] : []);
  if (job.kind === 'stem-beats') return {
    done: job.cuesPrepared + job.noCues + job.cueSkipped + job.cueFailed,
    parts: [`${job.cuesPrepared.toLocaleString()} with mix points`, ...some(job.noCues, 'without'), ...some(job.cueSkipped, 'skipped'), ...some(job.cueFailed, 'failed')],
  };
  if (job.kind === 'half-bar-drops') return {
    done: job.ready + job.sparse + job.skipped + job.failed,
    parts: [`${job.ready.toLocaleString()} measured`, `${(job.clearDrops ?? 0).toLocaleString()} with a clear drop`,
      `${(job.kicksMeasured ?? 0).toLocaleString()} with kicks`,
      `${(job.structuresMeasured ?? 0).toLocaleString()} with structure`, ...some(job.skipped, 'skipped'), ...some(job.failed, 'failed')],
  };
  return {
    done: job.ready + job.sparse + job.skipped + job.failed,
    parts: [`${job.ready.toLocaleString()} mapped`, ...some(job.sparse, 'with no clear beat'), ...some(job.skipped, 'skipped'), ...some(job.failed, 'failed'),
      ...(job.prepareCues ? [`${job.cuesPrepared.toLocaleString()} with mix points`, ...some(job.noCues, 'without'), ...some(job.cueFailed, 'mix point failures')] : [])],
  };
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export function StemsJob({ job, adminFetch, onChanged }: { job: Job; adminFetch: AdminFetch; onChanged: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fill = useRef<HTMLSpanElement>(null);
  const { done, parts } = jobFigures(job);
  const share = job.total > 0 ? Math.min(100, done / job.total * 100) : 0;
  useDynamicStyle(fill, { width: `${share}%` });
  const active = jobActive(job);

  const send = async (path: string, init: RequestInit, fallback: string) => {
    setBusy(true);
    setError('');
    try {
      await adminJson(adminFetch, path, init);
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : fallback);
    } finally {
      setBusy(false);
    }
  };
  const pause = () => send('/library/beat-grids/backfill', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused: !job.paused }),
  }, 'The job could not be paused.');
  const cancel = () => send('/library/beat-grids/cancel', { method: 'POST' }, 'The job could not be cancelled.');

  return (
    <Card title={active ? 'Working now' : 'Last run'} right={active && <>
      {job.status === 'running' && <Btn sm disabled={busy} onClick={() => void pause()}>{job.paused ? 'Resume' : 'Pause'}</Btn>}
      <Btn sm disabled={busy || job.status === 'cancelling'} onClick={() => void cancel()}>Cancel</Btn>
    </>}>
      <div className="grid gap-2">
        <p role="status" className="flex flex-wrap items-baseline gap-x-3 text-sm">
          <strong className="text-ink">{jobTitle(job)}</strong>
          {job.total > 0 && <span className="text-muted tabular-nums">{done.toLocaleString()} of {job.total.toLocaleString()}</span>}
        </p>
        {active && <div role="progressbar" aria-label={jobTitle(job)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)}
          className="h-2 border border-ink"><span ref={fill} className="block h-full bg-[var(--accent)]" /></div>}
        <p className="text-xs text-muted tabular-nums">
          {parts.join(' · ')}
          {job.device && ` · on the ${job.device === 'gpu' ? 'GPU' : 'CPU'}`}
          {job.lastGridMs != null && ` · last beat grid took ${seconds(job.lastGridMs)}`}
          {job.lastCueMs != null && ` · last mix point search took ${seconds(job.lastCueMs)}`}
        </p>
        {job.status === 'complete' && job.total === 0 && <p className="text-xs text-muted">No eligible songs were found for this run.</p>}
        {job.fallbackReason && <p className="text-xs text-muted">Using the CPU: {job.fallbackReason}</p>}
        {[job.cueError, job.error, error].filter(Boolean).map(text => <p key={text} role="alert" className="text-sm text-destructive">{text}</p>)}
      </div>
    </Card>
  );
}
