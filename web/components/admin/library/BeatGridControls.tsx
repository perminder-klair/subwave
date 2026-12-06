'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Play } from 'lucide-react';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { adminJson } from '../../../lib/admin-query';
import { errorMessage } from '../../../lib/notify';
import { Btn } from '../ui';
import { useLibrary } from './LibraryContext';

const endpoint = '/library/beat-grids';
const queryKey = ['library', 'beat-grids'] as const;
const number = new Intl.NumberFormat();
type Device = 'auto' | 'cpu' | 'gpu';
type Status = {
  enabled: boolean;
  paused: boolean;
  counts: { total: number; whole: number; legacy: number } | null;
  job: {
    status: 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
    total: number;
    ready: number;
    sparse: number;
    skipped: number;
    failed: number;
    waiting: boolean;
    device: 'cpu' | 'gpu' | null;
    fallbackReason: string | null;
    error: string | null;
  } | null;
};

function useBeatGrids() {
  const { adminFetch, ready } = useLibrary();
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

const help = 'Whole-track grids help transitions land on the beat, even when a track ends early. Legacy grids cover the beginning or end.';

export function BeatGridRow({ openAdvanced, busy, analysisOff }: { openAdvanced: () => void; busy: boolean; analysisOff: boolean }) {
  const { data, error, action, running } = useBeatGrids();
  const counts = data?.counts;
  const job = data?.job;
  const coverage = counts?.total ? counts.whole / counts.total * 100 : 0;
  const fill = useRef<HTMLSpanElement>(null);
  useDynamicStyle(fill, { width: `${coverage}%` });
  const finished = job ? job.ready + job.sparse + job.skipped + job.failed : 0;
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
          <Btn sm disabled={action.isPending} onClick={() => action.mutate({ method: 'PATCH', body: { paused: !data.paused } })}>
            {data.paused ? 'Resume' : 'Pause'}
          </Btn>
        )}
      </span>
      <div className="basis-full text-[11px] leading-relaxed text-muted">
        <p>{help}</p>
        <p>
          {data && !data.enabled ? 'Beat This is off. ' : analysisOff ? 'Analyzer unavailable. ' : data?.paused ? 'Automatic preparation paused. ' : ''}
          {data?.enabled && 'Saved grids stay in use when automatic preparation is paused. '}
          <button type="button" className="font-bold text-vermilion underline underline-offset-2" onClick={openAdvanced}>
            Manage beat grids in Advanced settings →
          </button>
        </p>
      </div>
      {job && (
        <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
          <div role="status" className="flex flex-wrap gap-x-2">
            <b>{job.status === 'running' && job.waiting ? 'Waiting for quiet time or library maintenance' :
              job.status === 'cancelling' ? 'Cancelling after this track' :
                job.status === 'running' ? (job.total ? 'Preparing beat grids' : 'Finding eligible tracks') :
                  job.status === 'complete' ? 'Beat grid run complete' :
                    job.status === 'cancelled' ? 'Beat grid run cancelled' : 'Beat grid run failed'}</b>
            <span>{finished} / {job.total} · {job.ready} ready · {job.sparse} no usable grid · {job.skipped} skipped · {job.failed} failed</span>
            {job.device && <span>Last measured on {job.device === 'gpu' ? 'CUDA' : 'CPU'}</span>}
            {job.fallbackReason && <span>CPU fallback · {job.fallbackReason}</span>}
            {job.error && <span>{job.error}</span>}
          </div>
          {running && (
            <Btn sm onClick={() => action.mutate({ suffix: '/cancel' })} disabled={action.isPending || job.status === 'cancelling'}>
              Cancel
            </Btn>
          )}
        </div>
      )}
      {(error || action.error) && <p role="alert" className="basis-full text-[11px] text-vermilion">{errorMessage(action.error ?? error)}</p>}
    </div>
  );
}

export function BeatGridAdvanced({ onDone, analysisOff, busy }: { onDone: () => void; analysisOff: boolean; busy: boolean }) {
  const { data, error, action, running } = useBeatGrids();
  const [refresh, setRefresh] = useState(false);
  const [limit, setLimit] = useState(100);
  const [device, setDevice] = useState<Device>('auto');
  return (
    <div className="flex flex-col gap-3 p-3 text-[12px] text-ink sm:p-5">
      <p className="text-muted">{help}</p>
      {data && !data.enabled && <p>Beat This is off. Set <code>ANALYZE_DOWNBEATS=beat-this</code> for the controller and analyzer to enable it.</p>}
      {analysisOff && <p>Start or connect an analyzer before preparing grids.</p>}
      <fieldset className="grid gap-2">
        <legend className="mb-2 font-semibold">Beat grid job</legend>
        <label className="flex items-start gap-2">
          <input className="accent-[var(--accent)]" type="radio" name="beat-grid-job" checked={!refresh} onChange={() => setRefresh(false)} />
          <span><b>Prepare beat grids</b><br /><span className="text-muted">Fill gaps in whole-track coverage.</span></span>
        </label>
        <label className="flex items-start gap-2">
          <input className="accent-[var(--accent)]" type="radio" name="beat-grid-job" checked={refresh} onChange={() => setRefresh(true)} />
          <span><b>Re-measure beat grids</b><br /><span className="text-muted">Refresh tracks that already have a whole-track result.</span></span>
        </label>
      </fieldset>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <div className="lib-batch">
          <label htmlFor="beat-grid-limit">Limit</label>
          <select id="beat-grid-limit" value={limit} onChange={e => setLimit(Number(e.target.value))}>
            <option value={100}>Next 100</option>
            <option value={500}>Next 500</option>
            <option value={5000}>Next 5,000</option>
            <option value={10000}>Next 10,000</option>
            <option value={0}>All eligible tracks</option>
          </select>
        </div>
        <div className="lib-batch">
          <label htmlFor="beat-grid-device">Processing device</label>
          <select id="beat-grid-device" value={device} onChange={e => setDevice(e.target.value as Device)}>
            <option value="auto">Automatic</option>
            <option value="cpu">CPU</option>
            <option value="gpu">CUDA (if available)</option>
          </select>
        </div>
      </div>
      <p className="text-muted">If CUDA is unavailable, the analyzer uses CPU and records why.</p>
      {(error || action.error) && <p role="alert" className="text-vermilion">{errorMessage(action.error ?? error)}</p>}
      <div className="flex justify-end gap-2 border-t border-dashed border-separator-strong pt-3">
        <Btn onClick={onDone}>Close</Btn>
        <Btn tone="accent" disabled={!data?.enabled || analysisOff || busy || running || action.isPending}
          onClick={() => action.mutate({ suffix: '/backfill', body: { limit, device, refresh } }, { onSuccess: onDone })}>
          <Play size={12} /> {refresh ? 'Re-measure grids' : 'Start backfill'}
        </Btn>
      </div>
    </div>
  );
}
