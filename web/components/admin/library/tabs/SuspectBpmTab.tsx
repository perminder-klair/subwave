'use client';

import { useState } from 'react';
import { adminJson } from '../../../../lib/admin-query';
import { Btn, Card } from '../../ui';
import { useLibrary } from '../LibraryContext';
import { VisualMetronome } from '../VisualMetronome';
import { BpmPreviewTimeline, bpmRegionAt, type BpmTimeline } from '../BpmPreviewTimeline';
import { BpmDecisionControls, defaultBpmChoices, type BpmChoices, type BpmSelection } from '../BpmDecisionControls';
import { PreviewBar, PreviewButton, usePreviewControls } from '../PreviewControls';
import { useAdminQuery } from '../useAdminQuery';
import { HybridBpmRow, HybridSummary, type HybridCounts, type HybridResult } from '../HybridBpmResults';
import type { Track } from '../types';

type Suggestion = Track & {
  bpm: number; proposed: number; raw: number | null; origin: 'opening' | 'grid' | 'librosa';
  stale: number; token: string | null; reason: string | null;
  head: number | null; tail: number | null; oldHead: number | null; oldTail: number | null;
  timeline: string | null;
  fastPulse?: number;
  previousTrack?: number | null; refinementVersion?: string | null;
  correctedEdge?: 'head' | 'tail' | null; originalEdge?: number | null;
  decision: 'accept' | 'keep' | null; original: number;
};
type Job = {
  pickTime?: boolean;
  recovery?: boolean;
  pickTrackId?: string;
  hybrid?: HybridCounts;
  status: 'running' | 'cancelling' | 'cancelled' | 'complete' | 'failed';
  tailRejectionReasons?: Record<string, number>;
  mode: 'preview' | 'apply' | 'upgrade' | 'remeasure'; total: number; processed: number; suggested: number;
  protectedGrid: number;
  pulseScored?: number; pulseRefined?: number; pulseFailed?: number;
  staleTail?: number; durationReconciled?: number; rejectionReasons?: Record<string, number>; reviewed: number; unchanged: number; rejected: number; manual: number; deferred?: number;
  applied: number; skipped: number; failed: number; waiting: boolean; error: string | null;
};
type Trust = { categories: Record<string, { total: number; errors: number; halves: number; doubles: number; upper: number; trusted: boolean }>;
  minConfirmations: number; maxErrorBound: number };
type Scan = { id: string; summary: Job; started: string; undone: number | null; canUndo: boolean };
type Response = { hybrid?: HybridResult[]; history: Scan[]; total: number; rows: Suggestion[]; noBeat?: Track[]; job: Job | null; trust?: Trust };
const PAGE = 50;

export default function SuspectBpmTab() {
  const { adminFetch } = useLibrary();
  const controls = usePreviewControls();
  const { snap, player, linkFor } = controls;
  const [page, setPage] = useState(0);
  const [view, setView] = useState<'review' | 'eligible' | 'reviewed' | 'no-beat' | 'hybrid' | 'hybrid-saved' | 'history'>('review');
  const [guardedPicked, setGuardedIncreases] = useState(false);
  const history = view === 'history';
  const reviewed = view === 'reviewed';
  const [scope, setScope] = useState('100');
  const [confirmUndo, setConfirmUndo] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [idsText, setIdsText] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmApply, setConfirmApply] = useState<{ token: string; count: number } | null>(null);
  const [error, setError] = useState('');
  const [adjustments, setAdjustments] = useState<Record<string, BpmChoices>>({});
  const query = useAdminQuery<Response>({
    key: ['library', 'suspect-bpm', view, page],
    path: `/library/suspect-bpm?offset=${page * PAGE}&limit=${PAGE}&view=${history ? 'review' : view}&reviewed=${reviewed ? 1 : 0}`,
    refetchInterval: q => ['running', 'cancelling'].includes(q.state.data?.job?.status ?? '') ? 1500 : 15000,
    toastOnError: false,
  });
  const reviewCount = useAdminQuery<Response>({
    key: ['library', 'suspect-bpm', 'review', 0],
    path: '/library/suspect-bpm?offset=0&limit=50&view=review&reviewed=0',
    enabled: view !== 'review', refetchInterval: 15000, toastOnError: false,
  });
  const gridStatus = useAdminQuery<{ enabled: boolean; paused?: boolean; pickTimeHybrid?: boolean }>({
    key: ['library', 'beat-grids', 'bpm-status'],
    path: '/library/beat-grids', refetchInterval: 15000, toastOnError: false,
  });
  // The scan refuses guarded increases without Beat Grids.
  const gridsOn = gridStatus.data?.enabled === true;
  const guardedIncreases = guardedPicked && gridsOn;
  const job = query.data?.job;
  const latest = query.data?.history?.[0];
  const undoable = query.data?.history?.find(scan => scan.canUndo && scan.id === confirmUndo);
  const running = job?.status === 'running' || job?.status === 'cancelling';
  const ids = scope === 'ids' ? [...new Set(idsText.split(/[\s,]+/).filter(Boolean))] : undefined;
  const limit = scope === 'all' || scope === 'ids' ? 0 : Number(scope);
  const validScope = ids == null || (ids.length > 0 && ids.length <= 10000);
  const availability = useAdminQuery<{ canApply: boolean; token: string; count: number }>({
    key: ['library', 'suspect-bpm-availability', limit, ids ?? null],
    path: '/library/suspect-bpm/availability',
    init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limit, ids }) },
    enabled: advanced && validScope && !running,
    refetchInterval: 15000,
  });
  const canApply = validScope && !availability.isError && availability.data?.canApply === true;

  async function post(path: string, body: object = {}) {
    setPending(true);
    setError('');
    try {
      await adminJson(adminFetch, '/library/suspect-bpm' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      await query.refetch();
      if (advanced && validScope) await availability.refetch();
      if (path === '/scan') setPage(0);
      else if (page > 0 && (query.data?.hybrid ?? query.data?.rows)?.length === 1) setPage(page - 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'BPM request failed.');
    } finally { setPending(false); }
  }

  function scan(mode: Job['mode']) {
    if (!validScope) { setError('Enter between 1 and 10,000 track IDs.'); return; }
    if (mode === 'apply' && !canApply) return;
    setConfirmUndo('');
    setView(mode === 'preview' ? 'eligible' : 'review');
    setGuardedIncreases(false);
    void post('/scan', { mode, limit, ids,
      ...(mode === 'upgrade' && guardedIncreases && { guardedIncreases: true }),
      ...(mode === 'apply' && { approvalToken: confirmApply?.token }) });
  }

  function decide(row: Suggestion, accept: boolean, choices?: BpmSelection) {
    player?.stop();
    void post('/decision', {
      id: row.id, token: row.token, accept, bpm: row.bpm, proposed: row.proposed, choices,
    });
  }

  function decideHybrid(row: HybridResult, action: 'accept' | 'undo') {
    player?.stop();
    void post('/hybrid', { id: row.id, action, basic: row.basic, proposed: row.proposed });
  }

  return (
    <div className="grid min-w-0 gap-4">
      <Card title="BPM Analysis">
        <div className="grid gap-3 text-sm">
          {gridStatus.data?.pickTimeHybrid != null && <p className="text-xs text-muted">
            Pick-time Hybrid · {gridStatus.data.pickTimeHybrid ? (!gridStatus.data.enabled || gridStatus.data.paused ? 'Paused' : 'Enabled') : 'Off'} · Automatic increases up to 180 BPM
          </p>}
          <label className="flex flex-wrap items-center gap-2">
            <span>Tracks to scan</span>
            <select value={scope} onChange={e => { setScope(e.target.value); setGuardedIncreases(false); setConfirmApply(null); }} disabled={running || pending}
              className="border border-[var(--separator-strong)] bg-bg px-2 py-1">
              <option value="100">100 tracks</option>
              <option value="1000">1,000 tracks</option>
              <option value="all">All tracks</option>
              <option value="ids">Track IDs</option>
            </select>
          </label>
          {scope === 'ids' && <textarea aria-label="Track IDs" value={idsText} onChange={e => { setIdsText(e.target.value); setGuardedIncreases(false); setConfirmApply(null); }}
            placeholder="Track IDs separated by commas or spaces" className="border border-[var(--separator-strong)] bg-bg p-2" />}
          <div className="grid gap-2">
            <p className="text-xs text-muted">Preview checks tempos without saving. Scan &amp; Upgrade saves changes for the selected tracks, including unpreviewed tracks.</p>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={guardedIncreases} disabled={pending || running || !gridsOn}
                onChange={e => setGuardedIncreases(e.target.checked)} />
              Also save guarded Hybrid increases up to 180 BPM
            </label>
            {gridStatus.data && !gridsOn && <p className="text-xs text-muted">Turn on Beat Grids to use this.</p>}
            {guardedIncreases && <p className="text-xs text-muted">Applies to this scan only. Near-doubles, decreases and tempos above 180 BPM remain available for review.</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Btn tone="solid" disabled={pending || running || !validScope} onClick={() => scan('preview')}>Preview BPM</Btn>
            <Btn disabled={pending || running || !validScope} onClick={() => scan('upgrade')}>Scan &amp; Upgrade BPM</Btn>
            {running && <Btn disabled={pending || job?.status === 'cancelling'} onClick={() => void post('/cancel')}>Cancel job</Btn>}
          </div>
          <details onToggle={e => { setAdvanced(e.currentTarget.open); setConfirmApply(null); }}>
            <summary className="cursor-pointer">Advanced Tools</summary>
            <p className="my-2 text-xs text-muted">Re-scan includes previously analysed and unavailable tracks. It saves changes immediately.</p>
            <div className="flex flex-wrap gap-2">
              <Btn sm disabled={pending || running || !validScope} onClick={() => scan('remeasure')}>Re-scan &amp; Upgrade</Btn>
              {canApply && <Btn disabled={pending || running || !canApply} onClick={() => setConfirmApply(availability.data ? { token: availability.data.token, count: availability.data.count } : null)}>Apply eligible changes</Btn>}
            </div>
          {confirmApply && <div role="alert" className="flex flex-wrap items-center gap-2 border border-[var(--separator-strong)] p-2">
            <span>{confirmApply.token === availability.data?.token ? `Save ${confirmApply.count} eligible previews?` : 'The eligible previews changed. Cancel and confirm again.'}</span>
            <Btn sm disabled={pending || running || !canApply || confirmApply.token !== availability.data?.token} onClick={() => { scan('apply'); setConfirmApply(null); }}>Confirm apply</Btn>
            <Btn sm onClick={() => setConfirmApply(null)}>Cancel</Btn>
          </div>}
          </details>
          {job && <div className="grid gap-1 border-t border-[var(--separator-strong)] pt-3 text-sm">
            <div role="status">
              <strong>{{ preview: 'Preview', apply: 'Apply', upgrade: 'Scan & upgrade', remeasure: 'Re-measure' }[job.mode]} · {job.status}</strong>
              {' · '}{job.processed} / {job.total} tracks
              <div>
                {job.mode === 'preview'
                  ? <>{job.suggested - job.manual} eligible to apply · No BPMs saved</>
                  : <>{job.applied} updated</>}
                {job.mode !== 'apply' && <> · {job.manual} need manual review · {job.rejected} unavailable</>}
                {job.deferred != null && job.deferred > 0 && <> · {job.deferred} deferred</>}
                {job.failed > 0 && <> · {job.failed} failed</>}
              </div>

              {job.waiting && <div>Waiting for quiet time or library maintenance</div>}
              {job.error && <div className="text-destructive">{job.error}</div>}
            </div>
            {latest?.canUndo && !running && <Btn sm disabled={pending} onClick={() => { setView('history'); setPage(0); setConfirmUndo(latest.id); }}>
              {latest.summary.pickTime ? 'Undo latest pick-time change' : 'Undo latest scan'}
            </Btn>}
            <details className="text-xs text-muted">
              <summary className="cursor-pointer">Scan details</summary>
              {job.hybrid && Object.values(job.hybrid).some(n => n > 0) && <HybridSummary counts={job.hybrid} />}
              <div>{job.skipped} skipped · {job.failed} failed</div>
              {job.mode !== 'apply' && <div>
                {job.protectedGrid} protected tracks · {job.reviewed} previously reviewed · {job.unchanged} unchanged · {job.rejected} without usable measurements
                </div>}
              {job.mode !== 'apply' && job.pulseScored != null && <div>
                {job.pulseScored} pulse scores · {job.pulseRefined ?? 0} refined · {job.pulseFailed ?? 0} unavailable
              </div>}
              {job.mode !== 'apply' && job.staleTail != null && <div>
                {job.staleTail} stale Tail windows · Head and Track retained when available
                {job.durationReconciled != null && ` · ${job.durationReconciled} decoded durations used`}
              </div>}
              {job.mode !== 'apply' && job.tailRejectionReasons && Object.keys(job.tailRejectionReasons).length > 0 &&
                <div>Tail measurements unavailable · {Object.entries(job.tailRejectionReasons).map(([reason, count]) =>
                  `${count} ${({ 'invalid-pulse': 'invalid pulse', 'too-few-beats': 'too few beats',
                    'invalid-timestamps': 'invalid timestamps', 'irregular-intervals': 'irregular intervals',
                    'unstable-spans': 'unstable spans', 'pulse-fit-mismatch': 'pulse fit mismatch' } as Record<string, string>)[reason] ?? reason}`
                ).join(' · ')}</div>}
              {job.mode !== 'apply' && job.rejectionReasons && Object.keys(job.rejectionReasons).length > 0 &&
                <div>{Object.entries(job.rejectionReasons).map(([reason, count]) =>
                  ` ${count} ${({ 'source-not-complete': 'incomplete source', 'recording-too-long': 'over 15 minutes',
                    'duration-mismatch': 'duration mismatch', 'stale-tail-window': 'stale Tail',
                    'missing-source-hash': 'missing source hash', 'no-qualified-tempo': 'no qualified tempo',
                    'head-only': 'Head only, no catalogue tempo',
                    'tail-only': 'Tail only, no catalogue tempo', other: 'other' } as Record<string, string>)[reason] ?? reason}`
                ).join(' · ')}</div>}
            </details>
          </div>}
          {(error || query.isError) && <p role="alert" className="text-destructive">{error || 'Could not load BPM suggestions.'}</p>}
        </div>
      </Card>
      <Card title="Review tracks" bodyClass="!p-0"
        right={<nav aria-label="BPM result views" className="flex flex-wrap items-center gap-2">
          {view === 'review' && !!query.data?.total && <Btn tone="solid" aria-pressed>Manual Review</Btn>}
          {view !== 'review' && !!reviewCount.data?.total && <Btn aria-pressed={false} onClick={() => { setView('review'); setPage(0); }}>Manual Review</Btn>}
          <label className="flex items-center gap-2 text-sm">Advanced views
            <select className="border border-[var(--separator-strong)] bg-bg px-2 py-2"
              value={['hybrid', 'hybrid-saved', 'no-beat', 'reviewed', 'history'].includes(view) ? view : ''}
              onChange={e => { setView(e.target.value as typeof view); setPage(0); }}>
              <option value="" disabled>Choose a view</option>
              <option value="hybrid">Hybrid Suggestions</option>
              <option value="hybrid-saved">Saved Hybrid BPMs</option>
              <option value="no-beat">No Suitable Beat</option>
              <option value="reviewed">Reviewed</option>
              <option value="history">Scan History</option>
            </select>
          </label>
          <Btn onClick={() => void query.refetch()}>Refresh</Btn>
        </nav>}>
        <p className="px-3 py-2 text-sm text-muted">
          {{ review: 'Resolve BPM readings that need a decision. Play a track to compare readings or enter and tap your own BPM.',
            hybrid: 'Songs where the beat grid disagrees with the current BPM. Play one to compare or tap along, then accept the ones that are right.',
            'hybrid-saved': 'Hybrid BPMs that were accepted here or saved automatically. Undo puts the earlier BPM back.',
            eligible: 'These are the saved Librosa previews eligible for a bulk apply. Use Apply eligible changes in Advanced Tools to save them.',
            'no-beat': 'These tracks had no reliable BPM measurement. You can listen to investigate them.',
            reviewed: 'See previous manual decisions and undo an individual decision.',
            history: 'See past scans and automatic changes. Undo is available where the saved state still permits it.' }[view]}
        </p>
        {query.isLoading && <p className="p-3 text-sm text-muted">Loading suggestions…</p>}
        {history && <div className="grid justify-items-start gap-2 p-3 text-sm">
          {!latest && !query.isLoading && <p>No scans recorded.</p>}
          {!running && query.data?.history.filter(scan => scan.canUndo).map(scan =>
            <Btn key={scan.id} sm disabled={pending} onClick={() => setConfirmUndo(scan.id)}>
              {scan.summary.pickTime ? 'Undo pick-time change' : 'Undo scan'} · {scan.started} UTC
            </Btn>)}
          {undoable && confirmUndo === undoable.id && !running && <div role="alert" className="flex flex-wrap items-center gap-2">
            Restore BPMs from before {undoable.started} UTC? Later changes and listening decisions are protected.
            <Btn sm disabled={pending} onClick={() => { setConfirmUndo(''); void post('/undo-scan', { batch: undoable.id }); }}>Confirm undo</Btn>
            <Btn sm onClick={() => setConfirmUndo('')}>Cancel</Btn>
          </div>}
            {query.data?.history.map(({ id, summary, started, undone }) => <p key={id} className="py-1">
              {started} UTC · {summary.recovery ? <>Pick-time BPM recovery · </> : summary.pickTime ? <>Pick-time Hybrid · </> : <>{summary.mode === 'upgrade' ? 'Scan & Upgrade' : summary.mode} · </>} {summary.applied} updated · {summary.manual} need review · {summary.unchanged} unchanged · {summary.rejected} unavailable · {summary.failed} failed
              {summary.hybrid && <HybridSummary counts={summary.hybrid} />}
              {undone != null && ` · ${undone} restored`}
            </p>)}
        </div>}
        {view === 'review' && query.data?.total === 0 && <div className="p-3">
          <p className="text-sm text-muted">No tracks need manual review.</p>

        </div>}
        {!history && view !== 'review' && query.data?.total === 0 && <p className="p-3 text-sm text-muted">
          {view === 'hybrid' ? 'No current Hybrid suggestions.' : view === 'hybrid-saved' ? 'No saved Hybrid BPMs.' : view === 'no-beat' ? 'No tracks without a suitable beat.' : reviewed ? 'No saved decisions.' : 'No pending previews are eligible to apply.'}
        </p>}
        {view === 'eligible' && !!query.data?.total && <p className="p-3 text-sm text-muted">
          These previews span all scans. To save changes in bulk, select the tracks above and choose Apply eligible changes under Advanced Tools.
        </p>}
        <ul className="divide-y divide-dashed divide-[var(--separator-strong)]">
          {(view === 'hybrid' || view === 'hybrid-saved') && query.data?.hybrid?.map(row =>
            <HybridBpmRow key={row.id} row={row} controls={controls} saved={view === 'hybrid-saved'}
              disabled={pending || running} onDecide={action => decideHybrid(row, action)} />)}
          {view === 'no-beat' && query.data?.noBeat?.map(row =>
            <li key={row.id} className="px-3 py-2">
              <div className="flex items-center gap-3">
                <PreviewButton track={row} snap={snap} onPress={() => player?.toggle(row.id, linkFor(row.id))} />
                <div className="min-w-0">
                  <div className="text-sm text-ink">{row.title} <span className="text-muted">· {row.artist}</span></div>
                  <div className="text-xs text-muted">{row.album}</div>
                </div>
              </div>
              {snap.id === row.id && player && <PreviewBar track={row} snap={snap} player={player} />}
            </li>)}
          {!history && view !== 'no-beat' && query.data?.rows.map(row => {
            const choices = adjustments[row.token ?? ''] ?? defaultBpmChoices(row);
            const duration = snap.id === row.id ? snap.duration || row.duration || 0 : 0;
            const timeline: BpmTimeline = row.timeline ? JSON.parse(row.timeline) as BpmTimeline : {
              duration, headEnd: Math.min(40, duration), tailStart: Math.max(0, duration - 20), tailEnd: duration,
            };
            const region = bpmRegionAt(snap.time, timeline);
            const stored = region === 'head' ? row.oldHead ?? row.original : region === 'tail' ? row.oldTail ?? row.original : row.original;
            const proposed = region === 'head' ? row.head : region === 'tail' ? row.tail : row.proposed;
            const choice = choices[region];
            const pulse = choice === 'stored' ? stored : proposed == null ? stored : proposed * (choice === 'half' ? .5 : choice === 'double' ? 2 : 1);
            return <li key={row.id} className="px-3 py-2">
            <div className="flex flex-wrap items-center gap-3">
              <PreviewButton track={row} snap={snap} onPress={() => player?.toggle(row.id, linkFor(row.id))} />
              <div className="min-w-0 flex-1">
                <div className="text-sm text-ink">{row.title} <span className="text-muted">· {row.artist}</span></div>
                <div className="mono-num text-xs text-muted">
                  {reviewed && <div>Saved Track BPM {row.bpm}</div>}
                  {reviewed && !!row.stale && <div>Measurements have changed. Clearing the decision keeps the latest values.</div>}
                  <div>{reviewed ? 'Original proposal' : 'Track'} {row.original} → {row.proposed}
                    {row.token && <> · Head {row.oldHead ?? '—'} → {row.head ?? '—'} · Tail {row.oldTail ?? '—'} → {row.tail ?? '—'}</>}
                  </div>
                  {row.previousTrack != null && <div>Acoustic pulse refined from {row.previousTrack} BPM</div>}
                  {!!row.fastPulse && !reviewed && <div>Unusually fast tempo · check for double time</div>}
                  {row.correctedEdge && <div>Adjusted {row.correctedEdge === 'head' ? 'Head' : 'Tail'} from {row.originalEdge} BPM using timing from all three sections.</div>}
                  {row.reason ?? (row.origin === 'grid' ? 'Earlier proposal' : row.origin === 'opening' ? 'Earlier opening preview' : null)}
                </div>
              </div>
              {reviewed ? <Btn sm disabled={pending || running} onClick={() => void post('/undo', { id: row.id, token: row.token, bpm: row.bpm, releaseOnly: !!row.stale })}>
                {row.stale ? 'Clear decision' : 'Undo decision'}
              </Btn> : <>
              <BpmDecisionControls key={row.token ?? row.id} row={row} disabled={pending || running} choices={choices}
                onChoices={next => { if (row.token) setAdjustments(a => ({ ...a, [row.token!]: next })); }}
                onDecide={(accept, selected) => decide(row, accept, selected)} />
              </>}
            </div>
            {snap.id === row.id && player && <>
              <PreviewBar track={row} snap={snap} player={player}
                timeline={<BpmPreviewTimeline snap={snap} player={player} timeline={timeline} />} />
              {!row.timeline && <div className="text-xs text-muted">Approximate regions for this earlier preview.</div>}
              <VisualMetronome key={region} snap={snap} stored={stored} proposed={pulse}
                label={`${region.charAt(0).toUpperCase() + region.slice(1)} BPM`} />
            </>}
          </li>;
          })}
        </ul>
        {!history && !!query.data && query.data.total > PAGE && <div className="flex items-center gap-2 p-3 text-xs text-muted">
          <Btn sm disabled={page === 0} onClick={() => setPage(p => p - 1)}>Previous</Btn>
          <span>Page {page + 1} · {query.data.total} {view === 'no-beat' ? 'tracks' : 'suggestions'}</span>
          <Btn sm disabled={(page + 1) * PAGE >= query.data.total} onClick={() => setPage(p => p + 1)}>Next</Btn>
        </div>}
      </Card>
    </div>
  );
}
