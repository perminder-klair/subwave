'use client';

// The song on air and the queue under it, with every edit the queue takes.

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAdminMutation, useAdminQuery } from '../../../../lib/admin-query';
import { notify, errorMessage } from '../../../../lib/notify';
import type { QueueMoveStep } from '../../../../lib/schemas.generated';
import type { QueueEntry } from '../../../../lib/types';
import { V3AlertDialog } from '../../../ui/alert-dialog';
import NowPlayingWaveform from '../../mixing-desk/NowPlayingWaveform';
import { MixingDeskStatus } from '../../mixing-desk/MixingDeskStatus';
import { Card } from '../../ui';
import { useDash } from '../DashContext';
import {
  clearedText,
  movedText,
  qidOf,
  refusalText,
  rowControls,
  withOrder,
  type QueueEditAnswer,
} from '../queue-edit';
import {
  dashKeys,
  fetchSteer,
  removeQueuedQid,
  removeQueuedRow,
  sendQueueEdit,
  type SteerData,
} from '../queries';
import { SeamCard } from '../SeamCard';
import type { ActResponse, DashStatus } from '../types';

export function MixingDeskWidget() {
  const { adminFetch, ready, status, queue: q, tz, locale, busy, setBusy } = useDash();
  const queryClient = useQueryClient();

  // The steer card owns this query; reading it here badges the steer's opening
  // tracks in the queue. From the admin route, never from the public /state.
  const steerQuery = useAdminQuery<SteerData>({
    key: dashKeys.steer(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 30_000,
    request: fetchSteer,
  });
  const steerQueued = new Set((steerQuery.data?.queued ?? []).map(t => t.id));

  // No confirm: nothing on-air changes, worst case a 409 because the track went
  // on air first. The row drops optimistically; the poll confirms.
  const cancelQueueItem = useAdminMutation<ActResponse, string>({
    adminFetch,
    toastOnError: false,
    request: async (id, fetcher) => {
      const response = await fetcher(`/dj/queue/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const body = await response.json().catch(() => ({})) as ActResponse;
      if (!response.ok) throw new Error(body.error || `failed (${response.status})`);
      return body;
    },
    onDone: async (_data, _id, client) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: dashKeys.status() }),
        client.invalidateQueries({ queryKey: dashKeys.requests() }),
      ]);
    },
  });

  // Cancel the rest of an operator block (#1622 FR 4) — the inverse of the one
  // press that queued it. Partial success is the NORMAL answer rather than an
  // error: a track the mixer has already taken plays out and comes back in
  // `kept`, so the toast reports both instead of calling the cancel a failure.
  //
  // No optimistic patch, unlike the per-track cancel above: which members
  // survive is the SERVER's answer, and guessing it would blank rows that are
  // still going to air. The invalidate below is the only truth.
  const cancelQueueBlock = useAdminMutation<
    { removed?: number; kept?: number; label?: string | null; error?: string }, string
  >({
    adminFetch,
    toastOnError: false,
    request: async (blockId, fetcher) => {
      const response = await fetcher(`/dj/queue/block/${encodeURIComponent(blockId)}`, { method: 'DELETE' });
      const body = await response.json().catch(() => ({})) as { removed?: number; kept?: number; label?: string | null; error?: string };
      if (!response.ok) throw new Error(body.error || `failed (${response.status})`);
      return body;
    },
    onDone: async (_data, _id, client) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: dashKeys.status() }),
        client.invalidateQueries({ queryKey: dashKeys.requests() }),
      ]);
    },
  });

  const cancelBlock = async (block: { id: string; label: string }) => {
    setBusy(`block:${block.id}`);
    try {
      const out = await cancelQueueBlock.mutateAsync(block.id);
      const removed = out.removed ?? 0;
      notify.ok(
        `cancelled ${removed} track${removed === 1 ? '' : 's'} from ${out.label || block.label}`
        + (out.kept ? ` · ${out.kept} already committed and will play out` : ''),
      );
    } catch (e) {
      notify.err(`cancel block: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  // Queue editing (S2, dash/queue-edit.ts). Every edit names the revision the
  // Dash read, and every answer, refusal included, carries the order now,
  // which goes straight into the cache so the next press reads it.
  const queueEditMutation = useAdminMutation<
    { status: number; answer: QueueEditAnswer },
    { path: string; method: 'POST' | 'DELETE'; body?: unknown }
  >({
    adminFetch,
    toastOnError: false,
    request: (vars, fetcher) => sendQueueEdit(fetcher, vars.path, vars),
    onDone: async (_data, _vars, client) => {
      // A move or remove changes the pairs and can lapse a transition ask
      // (#2518), so the Seams card reads again now, not on its next poll.
      await Promise.all([
        client.invalidateQueries({ queryKey: dashKeys.status() }),
        client.invalidateQueries({ queryKey: dashKeys.requests() }),
        client.invalidateQueries({ queryKey: dashKeys.seam() }),
      ]);
    },
  });

  const runQueueEdit = async (
    key: string,
    vars: { path: string; method: 'POST' | 'DELETE'; body?: unknown },
    onOk: (answer: QueueEditAnswer) => string,
    edit: 'move' | 'remove' | 'clear' = 'move',
  ) => {
    setBusy(key);
    try {
      const { status: code, answer } = await queueEditMutation.mutateAsync(vars);
      await queryClient.cancelQueries({ queryKey: dashKeys.status(), exact: true }, { silent: true });
      queryClient.setQueryData<DashStatus>(dashKeys.status(), current => withOrder(current, answer));
      if (answer.ok) notify.ok(onOk(answer));
      else notify.err(refusalText(answer, code, edit));
    } catch (e) {
      notify.err(`queue: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const moveQueued = (t: QueueEntry, to: QueueMoveStep) => {
    const qid = qidOf(t);
    const expectRev = status?.queue?.queueRev;
    if (!qid || !expectRev) return;
    void runQueueEdit(`move:${qid}`, {
      path: '/dj/queue/move', method: 'POST', body: { qid, to, expectRev },
    }, answer => movedText(t, to, answer));
  };

  const [confirmClear, setConfirmClear] = useState(false);
  const clearUpcoming = () => {
    const expectRev = status?.queue?.queueRev;
    if (!expectRev) return;
    void runQueueEdit('clear', {
      path: '/dj/queue/clear', method: 'POST', body: { expectRev },
    }, clearedText, 'clear');
  };

  const cancelQueued = async (t: QueueEntry) => {
    const id = typeof t.subsonic_id === 'string' ? t.subsonic_id : '';
    if (!id) return;
    const qid = qidOf(t);
    const expectRev = status?.queue?.queueRev;
    // A checked remove (S2) names its row, so a track queued twice loses only
    // this copy, and refuses on a stale order instead of acting on it. An
    // older controller sends neither and gets the bare DELETE it knows.
    if (qid && expectRev) {
      await removeQueuedQid(queryClient, qid);
      const params = new URLSearchParams({ qid, expectRev });
      await runQueueEdit(`cancel:${id}`, {
        path: `/dj/queue/${encodeURIComponent(id)}?${params}`, method: 'DELETE',
      }, () => `removed from queue: ${t.title || 'track'}`, 'remove');
      return;
    }
    setBusy(`cancel:${id}`);
    await removeQueuedRow(queryClient, id);
    try {
      await cancelQueueItem.mutateAsync(id);
      notify.ok(t.flow ? `cancelled Flow: ${t.flow.label}` : `removed from queue: ${t.title || 'track'}`);
    } catch (e) {
      // A 409 usually means the row crossed the live boundary. Never restore the
      // old full envelope over a newer poll; ask both owners for truth.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: dashKeys.status() }),
        queryClient.invalidateQueries({ queryKey: dashKeys.requests() }),
      ]);
      notify.err(`cancel: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const upcoming = q.upcoming || [];
  const history = q.history || [];
  // The controller publishes a label only after the incoming item has drained
  // and its transition flags are final. Never reconstruct it from raw queue
  // flags: an unsent proposal can still be vetoed or replaced.
  // Which edits each row offers (dash/queue-edit.ts); the station still
  // decides, and a refusal says why.
  const controls = upcoming.map((_, i) => rowControls(upcoming, i, {
    queueRev: q.queueRev, runsAs: q.mode?.runsAs, steerQueued,
  }));
  // One edit at a time: each names the revision the last one answered with.
  const queueBusy = !!busy && /^(move:|clear$|cancel:)/.test(busy);

  return (
    <>
      <Card title="Mixing Desk" right={<MixingDeskStatus />}>
        <NowPlayingWaveform>
          {onAir => <SeamCard
            onAir={onAir}
            tz={tz}
            locale={locale}
            queueUpcoming={upcoming}
            history={history}
            controls={controls}
            queueBusy={queueBusy}
            busy={busy}
            canClear={!!q.queueRev && upcoming.length > 0}
            onClear={() => setConfirmClear(true)}
            onMove={moveQueued}
            onRemove={track => { void cancelQueued(track); }}
            onCancelBlock={cancelBlock}
            steerQueued={steerQueued}
          />}
        </NowPlayingWaveform>
      </Card>
      <V3AlertDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Clear upcoming"
        description={q.mode?.runsAs === 'auto'
          ? 'Remove every upcoming track the mixer can give back. Listener requests stay, and the DJ picks again.'
          : 'Remove every upcoming track the mixer can give back, listener requests included. The fallback playlist takes over.'}
        confirmLabel="clear upcoming"
        danger
        onConfirm={() => { setConfirmClear(false); clearUpcoming(); }}
      />
    </>
  );
}
