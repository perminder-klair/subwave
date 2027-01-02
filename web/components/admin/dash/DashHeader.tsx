'use client';

// The top of the Dash: the gauges, the song on air, Skip and Stop speech. It is
// not a widget: whatever else is on the page, these stay on it.

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAdminMutation, useAdminQuery } from '../../../lib/admin-query';
import { notify, errorMessage } from '../../../lib/notify';
import { formatFileFormat } from '../../../lib/fileFormat';
import { FILE_FORMAT_RETRY_MS } from '../../../lib/schemas.generated';
import { V3AlertDialog } from '../../ui/alert-dialog';
import StationHeader, { type HealthMetrics } from '../StationHeader';
import { deleteBlockEntry, reconcileBlockCaches } from '../library/block-actions';
import type { BlockEntry, BlockType } from '../library/types';
import { useDash } from './DashContext';
import { deadlineFallbacks, djLatencyMs, failedCallsNote } from './latency-gauge';
import {
  blockPlayingTrack,
  neverPlayToast,
  notifyNeverPlay,
  notifySkipped,
  refetchOnAirId,
  skipDecision,
  skipFailureOutcome,
  type SkipChoice,
  type SkipOutcome,
  type SkipTarget,
} from './never-play';
import { SkipChoices } from './SkipChoices';
import { dashKeys, fetchHealthStats, fetchNowPlayingFile } from './queries';
import type { HealthStats } from './types';

export function DashHeader() {
  const { adminFetch, ready, status, queue, busy, setBusy, runAction } = useDash();
  const queryClient = useQueryClient();
  const [confirmSkip, setConfirmSkip] = useState(false);

  // A miss freezes the health meters rather than erroring the dash.
  const statsQuery = useAdminQuery<HealthStats>({
    key: dashKeys.stats(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 15_000,
    request: fetchHealthStats,
  });
  const stats = statsQuery.data ?? null;

  // The Skip dialog (dash/never-play): one button for a skip, a never-play
  // block, or both. The track is captured at open time, so a track change
  // while the dialog is up blocks what the operator was looking at, not its
  // successor. The choice resets to a plain skip on every open. The target
  // outlives the close on purpose: the close animation still shows its text,
  // and clearing it blanked the dialog as it faded.
  const [skipTarget, setSkipTarget] = useState<SkipTarget | null>(null);
  const [skipChoice, setSkipChoice] = useState<SkipChoice>('skip');
  const openSkip = () => {
    const cur = status?.nowPlaying;
    if (!cur?.title) return;
    const playing = status?.queue?.current;
    setSkipTarget({ id: cur.subsonic_id || undefined, title: cur.title, artist: cur.artist || undefined, album: cur.album || undefined,
      flowLabel: cur.subsonic_id && playing?.subsonic_id === cur.subsonic_id ? playing.flow?.label : undefined });
    setSkipChoice('skip');
    setConfirmSkip(true);
  };

  // Runs only after the confirm dialog — a skip cuts the track for every
  // listener. Bare on purpose: it ends whatever is on air, a jingle or bed
  // included. Its toast offers the never-play blocks afterwards.
  const doSkip = async () => {
    const target = skipTarget;
    setBusy('skip');
    try {
      await runAction({ path: '/dj/skip', body: {} });
      if (target) notifySkipped(target, scope => void blockAfterSkip(target, scope));
      else notify.ok('skip track done');
    } catch (e) {
      notify.err(`skip track: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  // No confirm: it exists to be quick, and the song plays on. The controller
  // refuses with its reason when nothing is being said.
  const stopSpeech = async () => {
    setBusy('stop-speech');
    try {
      await runAction({ path: '/dj/speech/stop', body: {} });
      const lag = Math.round(status?.stream?.bufferSeconds ?? 0);
      notify.ok(lag > 0
        ? `Speech stopped. Listeners hear it end in about ${lag} seconds.`
        : 'Speech stopped.');
    } catch (e) {
      notify.err(`stop speech: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  // The same block write and cache reconciliation the Library page uses
  // (library/block-actions), so its Blocked tab and loaded lists show the
  // entry whether or not they are mounted.
  const blockMutation = useAdminMutation({
    adminFetch,
    toastOnError: false,
    request: ({ trackId, scope }: { trackId: string; scope: BlockType }, fetcher) =>
      blockPlayingTrack(fetcher, trackId, scope),
    // Not awaited: re-marking cached Library rows must not hold up the skip.
    onDone: (_data, _vars, client) => { void reconcileBlockCaches(client, adminFetch); },
  });
  const unblockMutation = useAdminMutation<void, BlockEntry>({
    adminFetch,
    // The Undo toast reports a failure itself.
    toastOnError: false,
    request: (entry, fetcher) => deleteBlockEntry(fetcher, entry),
    onDone: (_data, _vars, client) => reconcileBlockCaches(client, adminFetch),
  });

  // A never-play choice in the Skip dialog. The block lands FIRST: a failed
  // block must not leave the operator with a skipped track that will still
  // air again.
  const doNeverPlay = async (scope: BlockType, skipToo: boolean) => {
    const target = skipTarget;
    if (!target?.id) return;
    setBusy('never-play');
    try {
      const r = await blockMutation.mutateAsync({ trackId: target.id, scope });
      let skip: SkipOutcome = 'not-asked';
      let skipError: string | undefined;
      if (skipToo) {
        // Decide on a read that landed AFTER the block, never on `status`
        // from this render: the track can change while the block request is
        // in flight, and the closure would still show the blocked one
        // (skipping its successor for every listener). A failed or offline
        // refetch is no read, and nothing is skipped without one. The read
        // names a song, never what airs: a bed or pause-talk break leaves
        // now-playing on the song before it, a jingle's seam moves it on to
        // the song after it while the outgoing tail and the jingle still
        // play, and the song can end during the skip's commit wait. So the
        // skip names its target and the controller refuses (409) unless the
        // blocked track is what is on air: moot, behind a jingle, which tells
        // the operator to skip again in a few seconds, or paused.
        const onAirId = await refetchOnAirId(queryClient);
        const decision = skipDecision({ targetId: target.id, onAirId });
        if (decision === 'skip') {
          setBusy('skip');
          try {
            await runAction({ path: '/dj/skip', body: { expectId: target.id } });
            skip = 'done';
          } catch (e) {
            skip = skipFailureOutcome(e);
            if (skip === 'failed') skipError = errorMessage(e);
          }
        } else {
          skip = decision;
        }
      }
      const t = neverPlayToast({ ...target, scope, block: r.block, skip, purged: r.purged, skipError });
      notifyNeverPlay(t, r.entry, e => unblockMutation.mutateAsync(e));
    } catch (e) {
      notify.err(`never play: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: dashKeys.status() });
    }
  };

  // A plain skip's toast follow-up. It only blocks, so it needs no on-air
  // read, and it leaves `busy` alone: the toast outlives the skip, and `busy`
  // by then belongs to whatever the Dash is doing next.
  const blockAfterSkip = async (target: SkipTarget, scope: BlockType) => {
    if (!target.id) return;
    try {
      const r = await blockMutation.mutateAsync({ trackId: target.id, scope });
      notifyNeverPlay(neverPlayToast({ ...target, scope, block: r.block, purged: r.purged }), r.entry, e => unblockMutation.mutateAsync(e));
    } catch (e) {
      notify.err(`never play: ${errorMessage(e)}`);
    }
  };

  const np = status?.nowPlaying;
  // one lookup per track: asked for by its id, never re-polled once known (a
  // file's format does not change), and an answer about another track is ignored.
  const npId = np?.subsonic_id || '';
  const fileQuery = useAdminQuery({
    key: dashKeys.nowPlayingFile(npId), adminFetch, enabled: ready && !!npId,
    staleTime: Infinity, request: (fetcher, signal) => fetchNowPlayingFile(fetcher, npId, signal),
    // Navidrome did not answer, or the request itself failed (queries here
    // never retry): ask again after the minute the controller backs off,
    // instead of leaving the format blank for the rest of the track.
    refetchInterval: (query) => (
      query.state.status === 'error' || query.state.data?.format === null ? FILE_FORMAT_RETRY_MS : false
    ),
  });
  const fileFormat = fileQuery.data?.id === npId ? formatFileFormat(fileQuery.data.format) : null;
  const ctx = status?.context;
  const listenersValue = status?.listeners;
  const listenersObj = listenersValue && typeof listenersValue === 'object' ? listenersValue : null;
  const showName = status?.activeShow?.name || ctx?.time?.show || '—';
  const weatherText = ctx?.weather?.condition
    ? `${ctx.weather.condition}${ctx.weather.temp != null ? ` ${Math.round(ctx.weather.temp)}°` : ''}`
    : '—';

  // A meter with no data yet is passed null so the strip shows a dash rather
  // than a misleading zero.
  const lCurrent =
    listenersObj?.current ?? (typeof listenersValue === 'number' ? listenersValue : 0);
  const lPeak = listenersObj?.peak ?? lCurrent;
  const shortlistSelected = stats?.trackSelection === 'shortlist';
  const healthMetrics: HealthMetrics = {
    listeners: lCurrent,
    listenersPeak: lPeak,
    latencyMs: djLatencyMs(stats),
    latencyFallbacks: deadlineFallbacks(stats),
    llmFailedCalls: failedCallsNote(stats),
    // Redline at the DJ-agent deadline so the gauge tracks the model in use.
    // Null until /stats loads.
    latencyDeadlineMs: shortlistSelected ? (stats?.shortlist?.warningMs ?? 30_000) : (stats?.llm?.agentTimeoutMs ?? null),
    latencyAdaptive: shortlistSelected,
    ttsFallbackPct: stats?.tts?.count ? Math.round((stats.tts.fallbackRate ?? 0) * 1000) / 10 : null,
    online: status?.streamOnline ?? null,
    bitrateKbps: status?.streamBitrate ?? null,
  };

  const djName =
    status?.dj && typeof status.dj === 'object' && 'name' in status.dj
      ? String((status.dj as { name?: unknown }).name ?? '—')
      : '—';

  return (
    <>
      <StationHeader
        metrics={healthMetrics}
        np={np}
        djName={djName}
        showName={showName}
        weatherText={weatherText}
        pickerBusy={!!queue.pickerBusy}
        busy={busy}
        onSkip={openSkip}
        onStopSpeech={() => void stopSpeech()}
        fileFormat={fileFormat}
      />
      <V3AlertDialog
        open={confirmSkip}
        onOpenChange={setConfirmSkip}
        title={skipTarget?.flowLabel ? "Skip current Flow" : "Skip current track"}
        description={skipTarget
          ? `Skip “${skipTarget.title}”${skipTarget.artist ? ` — ${skipTarget.artist}` : ''} for everyone tuned in, keep it off the air for good, or both.${skipTarget.flowLabel ? ` Skipping ends the whole Flow “${skipTarget.flowLabel}”, including its remaining tracks.` : ''}`
          : ''}
        details={skipTarget && <SkipChoices target={skipTarget} value={skipChoice} onChange={setSkipChoice} />}
        altLabel={skipChoice === 'skip' ? undefined : 'block, let it finish'}
        onAlt={() => { if (skipChoice !== 'skip') void doNeverPlay(skipChoice, false); }}
        confirmLabel={skipChoice === 'skip' ? skipTarget?.flowLabel ? 'skip Flow' : 'skip track' : 'block + skip now'}
        danger
        onConfirm={() => void (skipChoice === 'skip' ? doSkip() : doNeverPlay(skipChoice, true))}
      />
    </>
  );
}
