'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Play } from 'lucide-react';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { adminJson, type AdminFetch } from '../../../lib/admin-query';
import { errorMessage } from '../../../lib/notify';
import { Btn } from '../ui';
import { settingsHref } from '../settings/settings-link';
import { useLibrary } from './LibraryContext';

const endpoint = '/library/beat-grids';
const queryKey = ['library', 'beat-grids'] as const;
const number = new Intl.NumberFormat();
type Status = {
  enabled: boolean;
  paused: boolean;
  pickTimeDevice: 'cpu' | 'gpu';
  counts: { total: number; whole: number; legacy: number } | null;
  job: {
    status: 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
    total: number;
    ready: number;
    sparse: number;
    skipped: number;
    failed: number;
    waiting: boolean;
    paused: boolean;
    device: 'cpu' | 'gpu' | null;
    fallbackReason: string | null;
    error: string | null;
  } | null;
};

function useBeatGrids(adminFetch: AdminFetch, ready = true) {
  const client = useQueryClient();
  const status = useQuery({
    queryKey, enabled: ready,
    queryFn: ({ signal }) => adminJson<Status>(adminFetch, endpoint, undefined, signal),
    refetchInterval: query => {
      const phase = query.state.data?.job?.status;
      return !query.state.data?.counts || phase === 'running' || phase === 'cancelling' ? 1500 : 15_000;
    },
  });
  const action = useMutation({
    mutationFn: ({ suffix = '', method = 'POST', body }: { suffix?: string; method?: string; body?: object }) =>
      adminJson<Status>(adminFetch, endpoint + suffix, {
        method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
      }),
    onSuccess: value => client.setQueryData(queryKey, value),
  });
  const phase = status.data?.job?.status;
  return { ...status, action, running: phase === 'running' || phase === 'cancelling' };
}

/** The beat-grid figures the Library jobs board shows, off the same poll. */
export function useBeatGridCoverage(): Pick<Status, 'enabled' | 'counts'> | null {
  const { adminFetch, ready } = useLibrary();
  const { data } = useBeatGrids(adminFetch, ready);
  return data ? { enabled: data.enabled, counts: data.counts } : null;
}

const help = 'Whole-track grids help transitions land on the beat, even when a track ends early. Legacy grids cover the beginning or end. When the mixer plays a track from the local MUSIC_LIBRARY_PATH mount, grid-based timing is skipped.';

export function BeatGridRow({ openAdvanced, busy, analysisOff }: { openAdvanced: () => void; busy: boolean; analysisOff: boolean }) {
  const { adminFetch, ready } = useLibrary();
  const { data, error, action, running } = useBeatGrids(adminFetch, ready);
  const counts = data?.counts;
  const paused = running ? data?.job?.paused : data?.paused;
  const coverage = counts?.total ? counts.whole / counts.total * 100 : 0;
  const fill = useRef<HTMLSpanElement>(null);
  useDynamicStyle(fill, { width: `${coverage}%` });
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-dashed border-separator-strong pt-3">
      <span className="caption flex items-center gap-2"><Activity size={13} /> Beat grids</span>
      {counts && (
        <>
          <span className="lib-minibar" role="progressbar" aria-label="Whole-track beat grid coverage"
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={coverage}>
            <span ref={fill} />
          </span>
          <span className="caption mono-num !tracking-[0.04em] !normal-case">
            Whole-track {number.format(counts.whole)} / {number.format(counts.total)} · Legacy {number.format(counts.legacy)}
          </span>
        </>
      )}
      {data && !counts && <span className="text-[11px] text-muted">Counting coverage…</span>}
      <span className="ml-auto flex items-center gap-2">
        <Btn sm tone="accent" onClick={openAdvanced} disabled={!data?.enabled || analysisOff || busy || running}>
          <Play size={12} /> Backfill
        </Btn>
        {data?.enabled && (
          <Btn sm disabled={action.isPending || data.job?.status === 'cancelling'}
            onClick={() => action.mutate({ suffix: running ? '/backfill' : '', method: 'PATCH', body: { paused: !paused } })}>
            {paused ? 'Resume' : 'Pause'}
          </Btn>
        )}
      </span>
      <div className="basis-full text-[11px] leading-relaxed text-muted">
        <p>{help}</p>
        <p>
          {data && !data.enabled ? 'Using Legacy grids. ' : analysisOff ? 'Analyzer unavailable. ' : data?.paused ? 'Automatic preparation paused. ' : ''}
          {data?.enabled && (running ? 'Pause lets the current backfill track finish. ' : 'Pause stops automatic preparation. Saved grids stay in use. ')}
          <a className="font-bold text-vermilion underline underline-offset-2" href={settingsHref('library', 'beat-grids')}>
            Manage beat grids in Advanced settings →
          </a>
        </p>
      </div>
      {(error || action.error) && <p role="alert" className="basis-full text-[11px] text-vermilion">{errorMessage(action.error ?? error)}</p>}
    </div>
  );
}

export function BeatGridLibraryJob() {
  const { adminFetch, ready } = useLibrary();
  const { data, action } = useBeatGrids(adminFetch, ready);
  return <>
    <BeatGridProgress job={data?.job} onPause={paused => action.mutate({ suffix: '/backfill', method: 'PATCH', body: { paused } })}
      onCancel={() => action.mutate({ suffix: '/cancel' })} pending={action.isPending} />
    {action.error && <p role="alert" className="text-[11px] text-vermilion">{errorMessage(action.error)}</p>}
  </>;
}

function BeatGridProgress({ job, onPause, onCancel, pending }: {
  job: Status['job'] | undefined; onPause: (paused: boolean) => void; onCancel: () => void; pending: boolean;
}) {
  if (!job) return null;
  const running = job.status === 'running' || job.status === 'cancelling';
  const finished = job.ready + job.sparse + job.skipped + job.failed;
  return (
    <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
      <div role="status" className="flex flex-wrap gap-x-2">
        <b>{job.status === 'running' && job.paused ? (job.waiting ? 'Backfill paused' : 'Pausing after this track') :
          job.status === 'running' && job.waiting ? 'Waiting for quiet time or library maintenance' :
          job.status === 'cancelling' ? 'Cancelling after this track' :
            job.status === 'running' ? (job.total ? 'Preparing beat grids' : 'Finding eligible tracks') :
              job.status === 'complete' ? 'Beat grid run complete' :
                job.status === 'cancelled' ? 'Beat grid run cancelled' : 'Beat grid run failed'}</b>
        <span>{finished} / {job.total} · {job.ready} ready · {job.sparse} no usable grid · {job.skipped} skipped · {job.failed} failed</span>
        {job.device && <span>Last measured on {job.device === 'gpu' ? 'CUDA' : 'CPU'}</span>}
        {job.fallbackReason && <span>CPU fallback · {job.fallbackReason}</span>}
        {job.error && <span>{job.error}</span>}
      </div>
      {job.status === 'running' && (
        <Btn sm onClick={() => onPause(!job.paused)} disabled={pending}>
          {job.paused ? 'Resume job' : 'Pause job'}
        </Btn>
      )}
      {running && (
        <Btn sm onClick={onCancel} disabled={pending || job.status === 'cancelling'}>
          Cancel job
        </Btn>
      )}
    </div>
  );
}

export function BeatGridAdvanced({ adminFetch, ready, onDone, analysisOff, busy, chooseMode = false, fixedRefresh }: {
  adminFetch: AdminFetch;
  ready?: boolean;
  onDone?: () => void;
  analysisOff?: boolean;
  busy: boolean;
  chooseMode?: boolean;
  fixedRefresh?: boolean;
}) {
  const { data, error, action, running } = useBeatGrids(adminFetch, ready);
  const [selectedRefresh, setRefresh] = useState(false);
  const refresh = fixedRefresh ?? selectedRefresh;
  const [limit, setLimit] = useState(100);
  return (
    <div className={`flex flex-col gap-3 text-[12px] text-ink${onDone ? ' p-3 sm:p-5' : ''}`}>
      {fixedRefresh === undefined && <p className="text-muted">{help}</p>}
      {chooseMode && data && (
        <div className="lib-batch self-start">
          <label htmlFor="beat-grid-style">Grid style</label>
          <select id="beat-grid-style" value={data.enabled ? 'whole' : 'legacy'} disabled={action.isPending}
            onChange={e => action.mutate({ method: 'PATCH', body: { enabled: e.target.value === 'whole' } })}>
            <option value="legacy">Legacy</option>
            <option value="whole">Whole-track (Beat This)</option>
          </select>
        </div>
      )}
      {data && !data.enabled && <p>
        Legacy grids are active. Choose Whole-track to opt in.
        {!chooseMode && <> <a className="font-bold text-vermilion underline" href={settingsHref('library', 'beat-grids')}>Open Advanced settings</a>.</>}
      </p>}
      {analysisOff && <p>
        Start or connect the analyzer, then reopen Library Tagger.{' '}
        <a className="font-bold text-vermilion underline" href="/manual/analysis">Analyzer setup help</a>
      </p>}
      {fixedRefresh === undefined && <fieldset className="grid gap-2">
        <legend className="mb-2 font-semibold">Beat grid job</legend>
        <label className="flex items-start gap-2">
          <input className="accent-[var(--accent)]" type="radio" name="beat-grid-job" checked={!refresh} onChange={() => setRefresh(false)} />
          <span><b>Prepare beat grids</b><br /><span className="text-muted">Fill gaps in whole-track coverage.</span></span>
        </label>
        <label className="flex items-start gap-2">
          <input className="accent-[var(--accent)]" type="radio" name="beat-grid-job" checked={refresh} onChange={() => setRefresh(true)} />
          <span><b>Re-measure beat grids</b><br /><span className="text-muted">Refresh tracks that already have a whole-track result.</span></span>
        </label>
      </fieldset>}
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <div className="lib-batch">
          <label htmlFor="beat-grid-limit">Tracks to process</label>
          <select id="beat-grid-limit" value={limit} onChange={e => setLimit(Number(e.target.value))}>
            <option value={100}>Up to 100</option>
            <option value={500}>Up to 500</option>
            <option value={5000}>Up to 5,000</option>
            <option value={10000}>Up to 10,000</option>
            <option value={0}>All eligible tracks</option>
          </select>
        </div>
      </div>
      <p className="text-muted">Library jobs use CUDA when available and fall back to CPU.</p>
      {chooseMode && data?.enabled && (
        <div>
          <div className="lib-batch w-fit">
            <label htmlFor="beat-grid-pick-device">Pick-time device</label>
            <select id="beat-grid-pick-device" value={data.pickTimeDevice} disabled={action.isPending}
              onChange={e => action.mutate({ method: 'PATCH', body: { pickTimeDevice: e.target.value } })}>
              <option value="cpu">CPU</option>
              <option value="gpu">CUDA</option>
            </select>
          </div>
          <p className="mt-1 text-muted">Used for automatic grid preparation on queued or airing tracks.</p>
        </div>
      )}
      {(error || action.error) && <p role="alert" className="text-vermilion">{errorMessage(action.error ?? error)}</p>}
      {!onDone && <BeatGridProgress job={data?.job} onPause={paused => action.mutate({ suffix: '/backfill', method: 'PATCH', body: { paused } })}
      onCancel={() => action.mutate({ suffix: '/cancel' })} pending={action.isPending} />}
      <div className="flex justify-end gap-2 border-t border-dashed border-separator-strong pt-3">
        {onDone && <Btn onClick={onDone}>Close</Btn>}
        <Btn tone="accent" disabled={!data?.enabled || analysisOff || busy || running || action.isPending}
          onClick={() => action.mutate({ suffix: '/backfill', body: { limit, refresh } }, { onSuccess: onDone })}>
          <Play size={12} /> {refresh ? 'Re-measure beat grids' : 'Prepare beat grids'}
        </Btn>
      </div>
    </div>
  );
}
