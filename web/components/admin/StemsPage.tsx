'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { AudioLines, Disc3, Settings2, type LucideIcon } from 'lucide-react';
import { adminJson, useAdminQuery } from '../../lib/admin-query';
import { useAdminAuth } from '../../lib/adminAuth';
import { Button } from '../ui/button';
import { Card, Btn } from './ui';
import { settingsHref } from './settings/settings-link';
import { settingsKeys } from './settings/queries';
import StemBeatsCueReadyList, { type StemBeatsCandidate } from './StemBeatsCueReadyList';
import { MixingDeskStatusIcon } from './stems/MixingDeskStatusIcon';
import { BeatGridAdvanced } from './library/BeatGridControls';

type SettingsResponse = {
  values?: {
    transitions?: {
      stemsEnabled?: boolean;
      stemsStyle?: 'legacy' | 'new-style';
      newStyleStemBeats?: boolean;
      newStyleStemBlends?: boolean;
    };
    audio?: { wholeTrackBeatGrids?: boolean | null };
  };
};

type Job = {
  startedAt: number;
  kind: 'beat-grid' | 'stem-beats-selection' | 'stem-beats' | 'retagged-refresh';
  status: 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
  total: number;
  ready: number;
  sparse: number;
  skipped: number;
  failed: number;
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

type BeatGridStatus = {
  enabled: boolean;
  prepareCues: boolean;
  job: Job | null;
  latestStemPreparation?: { kind?: 'stem-blend' | 'stem-beats'; sourceMs: number | null; extractionMs: number | null; renderMs: number } | null;
};

const formatMs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export default function StemsPage() {
  const { adminFetch, hydrated, needsAuth } = useAdminAuth();
  const ready = hydrated && !needsAuth;
  const settings = useAdminQuery<SettingsResponse>({
    key: settingsKeys.detail(), adminFetch, enabled: ready, refetchInterval: 10_000,
    request: (fetcher, signal) => adminJson(fetcher, '/settings', undefined, signal), toastOnError: false,
  });
  const transitions = settings.data?.values?.transitions;
  const stemsOn = transitions?.stemsEnabled !== false;
  const newStyle = transitions?.stemsStyle === 'new-style';
  const beatsOn = transitions?.newStyleStemBeats === true;
  const blendsOn = transitions?.newStyleStemBlends === true;
  const stemsSettingsUrl = settingsHref('stems', 'stems');
  const beatGridSettingsUrl = settingsHref('library', 'beat-grids');
  const grids = useAdminQuery<BeatGridStatus>({
    key: ['library', 'beat-grids'], adminFetch, enabled: ready,
    refetchInterval: query => {
      const status = query.state.data?.job?.status;
      return status === 'running' || status === 'cancelling' ? 1_500 : 15_000;
    },
    request: (fetcher, signal) => adminJson(fetcher, '/library/beat-grids', undefined, signal), toastOnError: false,
  });
  const candidates = useAdminQuery<{ tracks: StemBeatsCandidate[] }>({
    key: ['library', 'stem-beats', 'candidates'], adminFetch, enabled: ready && stemsOn && newStyle && beatsOn,
    // Refresh the full candidate list after jobs finish.
    request: (fetcher, signal) => adminJson(fetcher, '/library/stem-beats/candidates', undefined, signal), toastOnError: false,
  });
  const activeJob = grids.data?.job;
  const latestPrep = grids.data?.latestStemPreparation;
  const jobRunning = activeJob?.status === 'running' || activeJob?.status === 'cancelling';
  const lastCompletedJob = useRef<number | undefined>(undefined);
  const refetchCandidates = candidates.refetch;
  useEffect(() => {
    if (!activeJob || jobRunning || !ready || !stemsOn || !newStyle || !beatsOn) return;
    if (lastCompletedJob.current !== activeJob.startedAt) {
      lastCompletedJob.current = activeJob.startedAt;
      void refetchCandidates();
    }
  }, [activeJob, jobRunning, ready, stemsOn, newStyle, beatsOn, refetchCandidates]);
  const candidateRows = candidates.data?.tracks ?? [];
  const scannedRows = candidateRows.filter(item => item.scanned);
  const incomingRows = scannedRows.filter(item => item.incomingReady).length;
  const outgoingRows = scannedRows.filter(item => item.outgoingReady).length;
  const bothRows = scannedRows.filter(item => item.incomingReady && item.outgoingReady).length;
  const noCueRows = scannedRows.length - scannedRows.filter(item => item.incomingReady || item.outgoingReady).length;
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState('');

  const refreshAfterSelection = async () => {
    await Promise.all([grids.refetch(), candidates.refetch()]);
  };
  const cancelJob = async () => {
    setCancelBusy(true);
    setCancelError('');
    try {
      await adminJson(adminFetch, '/library/beat-grids/cancel', { method: 'POST' });
      await grids.refetch();
    } catch (reason) {
      setCancelError(reason instanceof Error ? reason.message : 'The job could not be cancelled.');
    } finally {
      setCancelBusy(false);
    }
  };
  const pauseJob = async (paused: boolean) => {
    setCancelBusy(true);
    setCancelError('');
    try {
      await adminJson(adminFetch, '/library/beat-grids/backfill', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused }),
      });
      await grids.refetch();
    } catch (reason) {
      setCancelError(reason instanceof Error ? reason.message : 'The job could not be paused.');
    } finally {
      setCancelBusy(false);
    }
  };

  if (!ready || settings.isPending) return null;

  return <div className="grid min-w-0 gap-5">
    <header className="max-w-3xl">
      <h1 className="font-display text-3xl font-bold text-ink">Stems</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">Blend instruments between compatible songs or bring suitable songs together on the beat. If a pairing doesn’t suit stems, the usual transition plays.</p>
    </header>

    {!stemsOn ? <Card title="Stems are off" sub="Feature status"
      right={<Button asChild size="sm"><Link href={stemsSettingsUrl}>Open Stems settings</Link></Button>}>
      <div className="grid gap-3">
        <p className="text-sm text-muted">Turn them on to use instrument blends and beat-matched transitions.</p>
        <FeatureLine icon={AudioLines} title="Stem Blend" description="Carries separated instruments from both songs through a handoff." />
        <FeatureLine icon={Disc3} title="Stem Beats" description="Lines up compatible songs using prepared beat cues." />
      </div>
    </Card> : !newStyle ? <Card title="Try New Style Stems" sub="Legacy transitions active"
      right={<Button asChild variant="outline" className="min-h-9"><Link href={stemsSettingsUrl}><Settings2 size={14} />Open settings</Link></Button>}>
      <div className="grid gap-3">
        <p className="text-sm leading-relaxed text-muted">New Style adds two ways to make compatible track handoffs using separated vocals, drums, bass and other parts.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <FeatureLine icon={AudioLines} title="Stem Blend" description="Mixes separated parts from both tracks during the handoff. It uses the shared Beat This grid and saved analysis of the outgoing track’s ending; stems are extracted when the station picks a suitable pair." />
          <FeatureLine icon={Disc3} title="Stem Beats" description="Uses prepared beat positions near a track’s start or end to line up compatible songs. Cue preparation uses the shared Beat This grid; audio separation waits until a suitable pair is picked." />
        </div>
        <p className="border-t border-dashed border-separator-strong pt-3 text-xs text-muted">
          Turn on Stem Blend, Stem Beats or both in Stems settings. Both use whole-track Beat This grids, a separate setting you can turn on and off. After switching to New Style, prepare or re-scan transition data here; refresh retagged tracks in Library maintenance below.
          {!grids.isPending && grids.data?.enabled === false && <> <Link className="font-semibold text-vermilion underline underline-offset-2" href={beatGridSettingsUrl}>Open Beat Grid settings</Link>.</>}
          {grids.isPending && <> Checking Beat This grid status…</>}
        </p>
        {grids.isError && <p className="text-sm text-destructive" role="alert">Beat Grid status could not be loaded. <Link className="font-semibold underline underline-offset-2" href={beatGridSettingsUrl}>Open Beat Grid settings</Link> to check the setup.</p>}
      </div>
    </Card> : <>
      <div className="grid gap-3 md:grid-cols-2">
        <Card title="Stem Blend" sub={blendsOn ? 'On' : 'Off'}>
          <p className="text-sm leading-relaxed text-muted">Mixes separated parts from both tracks through the handoff. It uses the shared Beat This grid and saved analysis of the outgoing track’s ending; stems are extracted when the station picks a suitable pair.</p>
        </Card>
        <Card title="Stem Beats" sub={beatsOn ? 'On' : 'Off'}>
          <p className="text-sm leading-relaxed text-muted">Lines up compatible songs using prepared beat cues near a track’s start or end. Stem extraction waits until a suitable pair is picked.</p>
        </Card>
      </div>

      {beatsOn
        ? <StemBeatsCueReadyList tracks={candidateRows} loading={candidates.isPending} error={candidates.isError}
          summary={!candidates.isPending && !candidates.isError
            ? `${scannedRows.length.toLocaleString()} of ${candidateRows.length.toLocaleString()} eligible tracks scanned · ${incomingRows.toLocaleString()} incoming · ${outgoingRows.toLocaleString()} outgoing · ${bothRows.toLocaleString()} with both · ${noCueRows.toLocaleString()} with no cues`
            : 'Find and prepare tracks with usable cues'}
          scanDisabled={!grids.data?.enabled || jobRunning} saveDisabled={jobRunning}
          adminFetch={adminFetch} onScanned={refreshAfterSelection} />
        : <p className="text-sm text-muted">Turn on Stem Beats in <Link className="underline underline-offset-4" href={stemsSettingsUrl}>Stems settings</Link> to prepare cues.</p>}

      {(beatsOn || blendsOn) && <Card title="Transition data" sub="Prepare or re-scan">
        <BeatGridAdvanced adminFetch={adminFetch} ready={ready} analysisOff={false} busy={jobRunning}
          showProgress={false} />
      </Card>}

      {latestPrep && <p className="text-xs text-muted">
        Last {latestPrep.kind === 'stem-beats' ? 'Stem Beats' : 'Stem Blend'} render
        {latestPrep.sourceMs != null && ` · Source ${formatMs(latestPrep.sourceMs)}`}
        {latestPrep.extractionMs != null && ` · Extraction ${formatMs(latestPrep.extractionMs)}`}
        {` · Render ${formatMs(latestPrep.renderMs)}`}
      </p>}

      {grids.isError && <p role="alert" className="text-sm text-destructive">Beat Grid job status is unavailable.</p>}
      {grids.data && !grids.data.enabled && beatsOn && <p className="text-sm text-muted">Enable whole-track Beat This grids in Library Tagging before preparing Stem Beats cues.</p>}
      {grids.data?.prepareCues && beatsOn && <p className="text-xs text-muted">Library Tagging’s Beat Grid run also fills missing Stem Beats cues for eligible tracks.</p>}

      {settings.isError && <p role="alert" className="text-sm text-destructive">Stem settings are unavailable.</p>}
    </>}

    {activeJob && <Card title={activeJob.status === 'running' ? (activeJob.paused ? 'Paused after this track' : activeJob.waiting ? 'Waiting for the analyzer' : activeJob.kind === 'retagged-refresh' ? 'Refreshing retagged tracks' : activeJob.kind === 'stem-beats' ? 'Preparing Stem Beats cues' : activeJob.kind === 'stem-beats-selection' ? 'Preparing selected tracks' : 'Preparing Beat This grids') : activeJob.status === 'cancelling' ? 'Cancelling after the current track' : activeJob.status === 'complete' ? (activeJob.kind === 'stem-beats' ? 'Stem Beats cue prep complete' : activeJob.kind === 'retagged-refresh' ? 'Retagged-track refresh complete' : 'Last grid job complete') : activeJob.status === 'cancelled' ? (activeJob.kind === 'stem-beats' ? 'Stem Beats cue prep cancelled' : activeJob.kind === 'retagged-refresh' ? 'Retagged-track refresh cancelled' : 'Last grid job cancelled') : (activeJob.kind === 'stem-beats' ? 'Stem Beats cue prep failed' : activeJob.kind === 'retagged-refresh' ? 'Retagged-track refresh failed' : 'Last grid job failed')} sub="Preparation job">
      <div className="grid gap-3 text-xs text-muted" role="status">
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {activeJob.kind === 'stem-beats'
            ? <span>{activeJob.cuesPrepared + activeJob.noCues + activeJob.cueSkipped + activeJob.cueFailed} / {activeJob.total} · {activeJob.cuesPrepared} cue-ready · {activeJob.noCues} no cues · {activeJob.cueSkipped} skipped · {activeJob.cueFailed} failed</span>
            : <span>{activeJob.ready + activeJob.sparse + activeJob.skipped + activeJob.failed} / {activeJob.total} · {activeJob.ready} ready · {activeJob.sparse} sparse · {activeJob.skipped} skipped · {activeJob.failed} failed</span>}
          {activeJob.prepareCues && activeJob.kind !== 'stem-beats' && <span>{activeJob.cuesPrepared} cue-ready · {activeJob.noCues} not eligible · {activeJob.cueFailed} cue failures</span>}
          {activeJob.lastGridMs != null && <span>Last grid prep {formatMs(activeJob.lastGridMs)}</span>}
          {activeJob.lastCueMs != null && <span>Last cue fit {formatMs(activeJob.lastCueMs)}</span>}
          {activeJob.device && <span>Last grid on {activeJob.device === 'gpu' ? 'CUDA' : 'CPU'}</span>}
        </div>
        {activeJob.cueError && <p>{activeJob.cueError}</p>}
        {activeJob.error && <p>{activeJob.error}</p>}
        <div className="flex flex-wrap gap-2 border-t border-dashed border-separator-strong pt-3">
          {jobRunning && activeJob.status === 'running' && <Btn sm disabled={cancelBusy} onClick={() => void pauseJob(!activeJob.paused)}>
            {cancelBusy ? 'Updating…' : activeJob.paused ? 'Resume job' : 'Pause job'}
          </Btn>}
          {jobRunning && <Btn sm disabled={cancelBusy || activeJob.status === 'cancelling'} onClick={() => void cancelJob()}>
            {cancelBusy ? 'Updating…' : 'Cancel job'}
          </Btn>}
          {cancelError && <p role="alert" className="text-sm text-destructive">{cancelError}</p>}
        </div>
      </div>
    </Card>}

    <Card title="Retagged-track refresh" sub="Library maintenance">
      <BeatGridAdvanced adminFetch={adminFetch} ready={ready} analysisOff={false} busy={jobRunning}
        fixedRetagged showProgress={false} />
    </Card>
  </div>;
}

function FeatureLine({ icon, title, description, status, state = 'unknown' }: {
  icon: LucideIcon;
  title: string;
  description: string;
  status?: string;
  state?: 'ready' | 'unavailable' | 'suitable' | 'verified' | 'unknown';
}) {
  return <div className="flex min-w-0 items-center gap-3 border-t border-ink/30 pt-3">
    <MixingDeskStatusIcon icon={icon} label={`${title}: ${status ?? 'available'}`} state={state} />
    <div className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
      <h3 className="text-sm font-bold text-ink">{title}</h3>
      <p className="text-xs text-muted">{description}</p>
    </div>
    {status && <span className="text-xs text-muted">{status}</span>}
  </div>;
}
