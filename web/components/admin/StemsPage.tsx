'use client';

// Library → Stems. Read top to bottom it answers, in order: what is a stem
// (StemsExplainer), is it working here (StemsStatus), what does it sound like
// with my songs (TryPair), which songs can do it (the list), and last the
// upkeep most stations never need.

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Settings2 } from 'lucide-react';
import { adminJson, useAdminQuery } from '../../lib/admin-query';
import { useAdminAuth } from '../../lib/adminAuth';
import { Button } from '../ui/button';
import { Card } from './ui';
import { settingsHref } from './settings/settings-link';
import { beatGridsQueryKey, settingsKeys, useStemUsageQuery } from './settings/queries';
import StemBeatsCueReadyList, { type StemBeatsCandidate } from './StemBeatsCueReadyList';
import StemCacheUsageCard from './StemCacheUsageCard';
import { BeatGridAdvanced } from './library/BeatGridControls';
import { stemsKeys, type StemStatus } from './stems/queries';
import { StemsExplainer } from './stems/StemsExplainer';
import { StemsJob, jobActive, type Job } from './stems/StemsJob';
import { StemsStatusView, kindName } from './stems/StemsStatus';
import { TryPair, type PairAsk } from './stems/TryPair';

type SettingsResponse = {
  values?: {
    transitions?: {
      stemsEnabled?: boolean;
      stemsStyle?: 'legacy' | 'new-style';
      newStyleStemBeats?: boolean;
      newStyleStemBlends?: boolean;
      stemBlends?: boolean;
    };
  };
};

type BeatGridStatus = {
  enabled: boolean;
  prepareCues: boolean;
  job: Job | null;
  latestStemPreparation?: { kind?: 'stem-blend' | 'stem-beats'; sourceMs: number | null; extractionMs: number | null; renderMs: number } | null;
};

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** Why a mix can't be rendered on request now, or null. */
function auditionBlock(status: StemStatus | undefined): string | null {
  if (status?.analyzing) return 'A library analysis run is using the analyzer. Try again when it ends.';
  if (status?.checks.some(c => c.id === 'separator' && c.state === 'blocked')) return 'This needs the heavy analyzer, which can split songs.';
  if (status?.checks.some(c => c.id === 'quiet-only' && c.state === 'blocked')) return 'Quiet-only analysis is on, which stops songs being split on request.';
  return null;
}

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
  const beatsOn = stemsOn && newStyle && transitions?.newStyleStemBeats === true;
  const blendsOn = stemsOn && (newStyle ? transitions?.newStyleStemBlends === true : transitions?.stemBlends === true);
  const status = useAdminQuery<StemStatus>({
    key: stemsKeys.status(), adminFetch, enabled: ready, refetchInterval: 15_000,
    request: (fetcher, signal) => adminJson(fetcher, '/stems/status', undefined, signal), toastOnError: false,
  });
  const grids = useAdminQuery<BeatGridStatus>({
    key: beatGridsQueryKey, adminFetch, enabled: ready,
    refetchInterval: query => (jobActive(query.state.data?.job) ? 1_500 : 15_000),
    request: (fetcher, signal) => adminJson(fetcher, '/library/beat-grids', undefined, signal), toastOnError: false,
  });
  // Never polled: the list is read when the page opens and again once each
  // time a preparation job finishes, which is what changes it.
  const candidates = useAdminQuery<{ tracks: StemBeatsCandidate[] }>({
    key: ['library', 'stem-beats', 'candidates'], adminFetch, enabled: ready && beatsOn,
    request: (fetcher, signal) => adminJson(fetcher, '/library/stem-beats/candidates', undefined, signal), toastOnError: false,
  });
  const usage = useStemUsageQuery({ adminFetch, enabled: ready });
  const [ask, setAsk] = useState<PairAsk>({ outgoing: null, seed: 0 });
  const tryPair = useRef<HTMLDivElement>(null);
  const lastFinishedJob = useRef<number | undefined>(undefined);
  const finishedJob = grids.data?.job && !jobActive(grids.data.job) ? grids.data.job.startedAt : undefined;
  const refetchCandidates = candidates.refetch;
  useEffect(() => {
    if (finishedJob === undefined || !ready || !beatsOn || lastFinishedJob.current === finishedJob) return;
    lastFinishedJob.current = finishedJob;
    void refetchCandidates();
  }, [finishedJob, ready, beatsOn, refetchCandidates]);

  if (!ready || settings.isPending) return null;

  const job = grids.data?.job;
  const latest = grids.data?.latestStemPreparation;
  const running = jobActive(job);
  const jobCard = job && <StemsJob job={job} adminFetch={adminFetch} onChanged={() => grids.refetch()} />;
  const findMatch = (track: StemBeatsCandidate) => {
    setAsk({ outgoing: { id: track.id, title: track.title }, seed: ask.seed + 1 });
    tryPair.current?.scrollIntoView({ block: 'center' });
  };

  return <div className="grid min-w-0 grid-cols-1 gap-5">
    <header className="flex flex-wrap items-end gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-80">
        <h1 className="font-display text-3xl font-bold text-ink">Stems</h1>
        <p className="mt-1 text-sm leading-relaxed text-muted">Smoother song changes, made one instrument at a time.</p>
      </div>
      <Button asChild variant="outline" className="min-h-9"><Link href={settingsHref('stems', 'stems')}><Settings2 size={14} />Stems settings</Link></Button>
    </header>

    {settings.isError && <p role="alert" className="text-sm text-destructive">Stems settings could not be loaded, so what’s on or off below may be out of date.</p>}

    <StemsExplainer status={settings.data ? { 'stem-blend': blendsOn ? 'on' : 'off', 'stem-beats': beatsOn ? 'on' : 'off' } : {}} />

    {status.data ? <StemsStatusView status={status.data} />
      : <Card title="On your station"><p role={status.isError ? 'alert' : 'status'} className="text-sm text-muted">
        {status.isError ? 'The station’s stem status could not be read.' : 'Checking your station…'}
      </p></Card>}

    {running && jobCard}

    {stemsOn && !newStyle && <Card title="Try New Style stems"
      right={<Button asChild size="sm" variant="outline"><Link href={settingsHref('stems', 'stems')}>Switch in settings</Link></Button>}>
      <p className="max-w-[72ch] text-sm leading-relaxed text-muted">
        This station uses Legacy stems: one kind of blend, made only from stems already saved to disk. New Style splits songs as they’re picked,
        so it doesn’t need a big saved library, and it adds Stem Beats.
      </p>
    </Card>}

    {beatsOn && <>
      {grids.data && !grids.data.enabled ? null : <div ref={tryPair}>
        <TryPair ask={ask} onAsk={setAsk} adminFetch={adminFetch} disabled={auditionBlock(status.data)} />
      </div>}
      <StemBeatsCueReadyList tracks={candidates.data?.tracks ?? []} loading={candidates.isPending} error={candidates.isError}
        scanDisabled={!grids.data?.enabled || running} saveDisabled={running} adminFetch={adminFetch}
        onScanned={() => Promise.all([grids.refetch(), candidates.refetch()])} onFindMatch={findMatch} />
    </>}

    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-3 border border-ink bg-[var(--ink-softer)] p-3.5 transition-colors hover:bg-[var(--ink-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} strokeWidth={2.5} aria-hidden className="shrink-0 text-vermilion transition-transform group-open:rotate-90" />
        <span className="text-sm font-bold text-ink">Upkeep</span>
        <span className="hidden text-xs text-muted sm:inline">prepare songs ahead of time, refresh retagged songs, disk space</span>
      </summary>
      <div className="mt-5 grid grid-cols-1 gap-5">
        {grids.isError && <p role="alert" className="text-sm text-destructive">The preparation job’s status is unavailable.</p>}
        {!running && jobCard}
        {(beatsOn || (newStyle && blendsOn)) && <Card title="Prepare songs ahead of time">
          <BeatGridAdvanced adminFetch={adminFetch} ready={ready} analysisOff={false} busy={running} showProgress={false} />
          {grids.data?.prepareCues && <p className="mt-3 text-xs text-muted">A beat grid run in the Library also looks for missing mix points.</p>}
        </Card>}
        <Card title="Refresh retagged songs">
          <BeatGridAdvanced adminFetch={adminFetch} ready={ready} analysisOff={false} busy={running} fixedRetagged showProgress={false} />
        </Card>
        <StemCacheUsageCard response={usage.data} loading={usage.isLoading} unavailable={usage.isError} />
        {latest && <p className="text-xs text-muted">
          Last {kindName(latest.kind ?? 'stem-blend')} took
          {latest.sourceMs != null && ` ${seconds(latest.sourceMs)} to fetch the songs,`}
          {latest.extractionMs != null && ` ${seconds(latest.extractionMs)} to split them,`}
          {` ${seconds(latest.renderMs)} to mix.`}
        </p>}
      </div>
    </details>
  </div>;
}
