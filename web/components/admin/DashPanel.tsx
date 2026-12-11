'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAdminAuth } from '../../lib/adminAuth';
import { useAdminMutation, useAdminQuery } from '../../lib/admin-query';
import { notify, errorMessage } from '../../lib/notify';
import { turnClass, turnKey } from '../../lib/sessionFeed';
import { fmtClock, fmtClockMinute, fmtTime } from '../../lib/format';
import { formatFileFormat } from '../../lib/fileFormat';
import { FILE_FORMAT_RETRY_MS } from '../../lib/schemas.generated';
import { clientLabel, fmtConnected } from '../../lib/clientLabel';
import type { QueueEntry } from '../../lib/types';
import { V3AlertDialog } from '../ui/alert-dialog';
import { SkeletonText } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/ui/error-state';
import { Card, Btn, Pill, Seg } from './ui';
import {
  Queue,
  QueueItem,
  QueueItemAction,
  QueueItemActions,
  QueueItemContent,
  QueueItemDescription,
  QueueItemIndicator,
  QueueList,
  QueueSection,
  QueueSectionContent,
  QueueSectionLabel,
  QueueSectionTrigger,
} from '../ai-elements/queue';
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  type PromptInputMessage,
} from '../ai-elements/prompt-input';
import { Suggestion, Suggestions } from '../ai-elements/suggestion';
import { Message, MessageContent } from '../ai-elements/message';
import type { ChatStatus } from 'ai';
import { ScrollArea, ScrollBar } from '../ui/scroll-area';
import { BookOpen, ChevronDown, ChevronUp, ChevronsUp, RefreshCw, X } from 'lucide-react';
import StationHeader, { type HealthMetrics } from './StationHeader';
import { cn } from '../../lib/cn';
import { RequestsCard } from './dash/RequestsCard';
import { TakeoverCard } from './dash/TakeoverCard';
import { SteerCard } from './dash/SteerCard';
import { SeamCard } from './dash/SeamCard';
import QueueHeldBadge from './dash/QueueHeldBadge';
import DashSleeveNotes from './dash/DashSleeveNotes';
import {useSettingsQuery} from './settings/queries';
import type {SettingsData} from './settings/shared';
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
} from './dash/never-play';
import { SkipChoices } from './dash/SkipChoices';
import { deleteBlockEntry, reconcileBlockCaches } from './library/block-actions';
import type { BlockEntry, BlockType } from './library/types';
import { deadlineFallbacks, djLatencyMs, failedCallsNote } from './dash/latency-gauge';
import { BoothTurnText, SegmentButton, SortableTh, ToggleRow, classTone } from './dash/bits';
import { modeChangedBy, modeNote, modeOptions } from './dash/mode';
import type {
  ActResponse,
  ConnectionsState,
  DashStatus,
  HealthStats,
  QueueState,
  RequestEntry,
  SortState,
} from './dash/types';
import {
  BANTER_SEGMENT,
  SAY_KINDS,
  SAY_MODES,
  SAY_SUGGESTIONS,
  SEGMENTS,
  maskIp,
  sortConnections,
  countryFlag,
  countryTitle,
  geoipHint,
  trustedProxyHint,
} from './dash/types';
import {
  dashKeys,
  fetchConnections,
  fetchDashStatus,
  fetchHealthStats,
  fetchNowPlayingFile,
  fetchRequests,
  fetchStationMode,
  fetchSteer,
  fetchSuggestions,
  removeQueuedQid,
  removeQueuedRow,
  runDashAction,
  sendQueueEdit,
  type SteerData,
} from './dash/queries';
import { useCardHashJump } from '../../hooks/useCardHashJump';
import {
  clearedText,
  movedText,
  qidOf,
  refusalText,
  rowControls,
  withOrder,
  type QueueEditAnswer,
} from './dash/queue-edit';
import type { QueueMoveStep } from '../../lib/schemas.generated';

// Listeners-table header cells. `sticky top-0` resolves against the ScrollArea
// viewport, and the opaque card-bg stops rows showing through. The rule is an
// inset shadow, not `border-b`: under border-collapse the border belongs to the
// table, so it would stay behind while the cell scrolls away.
// QueueItemAction reveals on the row's hover, as the remove button does. A
// disabled arrow stays hidden until then too, and only dims once shown.
const QUEUE_ACTION = 'size-5 rounded-none text-muted hover:bg-[var(--overlay)] hover:text-ink disabled:opacity-0 group-hover:disabled:opacity-30 focus-visible:opacity-100';

const STICKY_TH =
  'sticky top-0 z-[1] bg-[var(--card-bg)] shadow-[inset_0_-1px_0_var(--separator-strong)]';

export default function DashPanel() {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  // Stats' health lamps link to cards here by hash (#llm-recent-calls).
  useCardHashJump();

  const [sayText, setSayText] = useState('');
  const [sayMode, setSayMode] = useState('raw');
  const [sayKind, setSayKind] = useState('dj-speak');
  // Drives the PromptInputSubmit glyph: ready → submitted → error flash → ready.
  const [sayStatus, setSayStatus] = useState<ChatStatus>('ready');
  const [confirmSkip, setConfirmSkip] = useState(false);

  // Hardcoded set until the controller has a generated batch. The GET on mount
  // never calls a model; the refresh button's POST does.
  // Longest-connected first by default.
  const [sort, setSort] = useState<SortState>({ key: 'connectedSeconds', dir: 'desc' });
  const [revealIps, setRevealIps] = useState(false);

  const ready = hydrated && !needsAuth;
  const statusQuery = useAdminQuery<DashStatus>({
    key: dashKeys.status(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 3_000,
    request: fetchDashStatus,
  });
  // Polled slower than status because it hits Icecast's admin interface.
  const connectionsQuery = useAdminQuery<ConnectionsState>({
    key: dashKeys.connections(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 10_000,
    request: fetchConnections,
  });
  // A miss freezes the health meters rather than erroring the dash.
  const statsQuery = useAdminQuery<HealthStats>({
    key: dashKeys.stats(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 15_000,
    request: fetchHealthStats,
  });
  // A review surface, not a live ticker.
  // The steer card owns this query; reading it here badges the steer's opening
  // tracks in the queue. From the admin route, never from the public /state.
  const steerQuery = useAdminQuery<SteerData>({
    key: dashKeys.steer(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 30_000,
    request: fetchSteer,
  });
  const steerQueued = new Set((steerQuery.data?.queued ?? []).map(t => t.id));
  const requestsQuery = useAdminQuery<RequestEntry[]>({
    key: dashKeys.requests(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 10_000,
    request: fetchRequests,
  });
  const suggestionsQuery = useAdminQuery<string[] | null>({
    key: dashKeys.suggestions(), adminFetch, enabled: ready,
    request: fetchSuggestions,
  });

  const status = statusQuery.data ?? null;
  // The public /state carries the mode alone. Who changed it and when, and the
  // auto-return clock (S19), are on the admin read, fetched again whenever the
  // mode moves (the key holds it) and polled outside Auto, where every press
  // moves the clock's deadline.
  const liveMode = status?.queue?.mode?.mode;
  const liveRunsAs = status?.queue?.mode?.runsAs;
  const modeQuery = useAdminQuery({
    key: dashKeys.mode(liveMode ?? 'auto'), adminFetch, enabled: ready && !!liveMode, staleTime: 0,
    refetchInterval: () => (liveRunsAs && liveRunsAs !== 'auto' ? 3_000 : false),
    request: fetchStationMode,
  });
  const modeRecord = modeQuery.data?.mode === liveMode ? modeQuery.data : null;
  const err = statusQuery.error ? errorMessage(statusQuery.error) : null;
  const conns = connectionsQuery.data ?? null;
  const proxyHint = trustedProxyHint(conns?.trustedProxies);
  const countryHint = geoipHint(conns?.geoip, conns?.connections);
  const connErr = connectionsQuery.error ? errorMessage(connectionsQuery.error) : null;
  const stats = statsQuery.data ?? null;
  const requests = requestsQuery.data ?? null;
  const reqErr = requestsQuery.error ? errorMessage(requestsQuery.error) : null;
  const saySuggestions = suggestionsQuery.data ?? SAY_SUGGESTIONS;

  const refreshSuggestionsMutation = useAdminMutation<{ suggestions?: string[] }, void>({
    adminFetch,
    toastOnError: false,
    request: async (_vars, fetcher) => {
      const response = await fetcher('/generate/say-suggestions', { method: 'POST' });
      const body = await response.json().catch(() => null) as
        | { suggestions?: string[]; error?: string }
        | null;
      if (!response.ok) throw new Error(body?.error || `failed (${response.status})`);
      return body ?? {};
    },
    onDone: (data, _vars, client) => {
      if (Array.isArray(data.suggestions) && data.suggestions.length) {
        client.setQueryData(dashKeys.suggestions(), data.suggestions);
      }
    },
  });

  // Asks the station LLM for a fresh batch; failure leaves the current chips.
  const refreshSuggestions = async () => {
    try {
      await refreshSuggestionsMutation.mutateAsync();
    } catch (e) {
      notify.err(`new prompts: ${errorMessage(e)}`);
    }
  };

  interface DashAction {
    path: string;
    body: Record<string, unknown> | null;
  }
  const actionMutation = useAdminMutation<ActResponse, DashAction>({
    adminFetch,
    toastOnError: false,
    request: ({ path, body }, fetcher) => runDashAction(fetcher, path, body),
    onDone: async (_data, { path }, client) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: dashKeys.status() }),
        ...(path === '/sleeve-notes/segment/run'
          ? [client.invalidateQueries({ queryKey: ['sleeve-notes'] })] : []),
      ]);
    },
  });

  const act = async (
    key: string,
    path: string,
    body: Record<string, unknown> | null,
    label: string,
  ): Promise<ActResponse | null> => {
    setBusy(key);
    try {
      const j = await actionMutation.mutateAsync({ path, body });
      if (path === '/sleeve-notes/segment/run') {
        if (j.queued) notify.ok(j.deferred ? 'Sleeve Notes segment queued for the next break.' : 'Sleeve Notes segment submitted to broadcast.');
        else notify.info(`Sleeve Notes stayed silent — ${j.reason || 'nothing usable to speak from'}`);
      } else notify.ok(j.spoken ? `on air: “${j.spoken}”` : `${label} done`);
      return j;
    } catch (e) {
      notify.err(`${label}: ${errorMessage(e)}`);
      return null;
    } finally {
      setBusy(null);
    }
  };

  const sendVoice = async (text: string) => {
    setSayStatus('submitted');
    const j = await act('say', '/dj/say', { text, mode: sayMode, kind: sayKind }, 'manual voice');
    if (j?.ok) {
      setSayText('');
      setSayStatus('ready');
    } else {
      // act() already toasted the message; the text stays for a retry.
      setSayStatus('error');
      window.setTimeout(() => setSayStatus('ready'), 1500);
    }
  };

  // Guards empty text and double-submits (Enter while a send is in flight).
  const onSaySubmit = (message: PromptInputMessage) => {
    const text = message.text.trim();
    if (!text || busy) return;
    void sendVoice(text);
  };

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
    setSkipTarget({ id: cur.subsonic_id || undefined, title: cur.title, artist: cur.artist || undefined, album: cur.album || undefined });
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
      await actionMutation.mutateAsync({ path: '/dj/skip', body: {} });
      if (target) notifySkipped(target, scope => void blockAfterSkip(target, scope));
      else notify.ok('skip track done');
    } catch (e) {
      notify.err(`skip track: ${errorMessage(e)}`);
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
        // blocked track is what is on air: moot, or behind a jingle, which
        // tells the operator to skip again in a few seconds.
        const onAirId = await refetchOnAirId(queryClient);
        const decision = skipDecision({ targetId: target.id, onAirId });
        if (decision === 'skip') {
          setBusy('skip');
          try {
            await actionMutation.mutateAsync({ path: '/dj/skip', body: { expectId: target.id } });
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
      notify.ok(`removed from queue: ${t.title || 'track'}`);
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

  const featureSettings=useSettingsQuery<SettingsData>({adminFetch,enabled:ready});
  const sleeveEnabled=featureSettings.data?.values?.djBehaviour?.extendedSleeveNotes===true;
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
  // On-air timestamps render in the station zone so they match what the DJ
  // speaks, not the operator's browser timezone (#418).
  const tz = status?.timezone;
  const locale = status?.locale;
  const q: QueueState = status?.queue || {};
  const listenersValue = status?.listeners;
  const listenersObj = listenersValue && typeof listenersValue === 'object' ? listenersValue : null;
  const upcoming = q.upcoming || [];
  const history = q.history || [];
  // The controller publishes a label only after the incoming item has drained
  // and its transition flags are final. Never reconstruct it from raw queue
  // flags: an unsent proposal can still be vetoed or replaced.
  const nextTransition = q.nextTransition ?? '—';
  // Which edits each row offers (dash/queue-edit.ts); the station still
  // decides, and a refusal says why.
  const controls = upcoming.slice(0, 8).map((_, i) => rowControls(upcoming, i, {
    queueRev: q.queueRev, runsAs: q.mode?.runsAs, steerQueued,
  }));
  // One edit at a time: each names the revision the last one answered with.
  const queueBusy = !!busy && /^(move:|clear$|cancel:)/.test(busy);
  // Under pair-aware drain the first upcoming item is held unsent for most of
  // each track, so the em dash is the NORMAL reading rather than a fault. The
  // armed tooltip names the pair the label describes: the seam out of the on-air
  // track, not out of the queue row it sits above.
  const nextTransitionHint = q.nextTransition
    ? 'How the on-air track hands over to the first queued track'
    : 'Not armed yet — the seam is decided when the next track is handed to the mixer';
  // `sessionMessages` arrives in air order and is shown newest first. Each turn
  // carries its ORIGINAL index: a display index would shift under every new turn
  // and remount the whole list.
  const booth = status?.sessionMessages || [];
  const boothNewestFirst = booth.map((turn, i) => ({ turn, i })).reverse();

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
    <div className="grid gap-4">
      <StationHeader
        metrics={healthMetrics}
        np={np}
        djName={djName}
        showName={showName}
        weatherText={weatherText}
        pickerBusy={!!q.pickerBusy}
        busy={busy}
        onSkip={openSkip}
        fileFormat={fileFormat}
      />

      {err && <ErrorState error={err} />}

      {/* Share rows only while Sleeve Notes is visible; otherwise Booth log fills below Queue. */}
      <div data-dash-layout className="stack-mobile grid grid-cols-[1.4fr_1fr] gap-4">
        <div data-dash-column className="grid min-h-0 grid-rows-[auto_1fr] gap-4">
          <div className="flex flex-col justify-between gap-4">
          <Card
            title="Queue"
            sub={`${upcoming.length} upcoming`}
            right={
              <span className="flex items-center gap-3">
                <span
                  title={nextTransitionHint}
                  className="text-[9px] font-bold tracking-[0.18em] text-muted uppercase"
                >
                  Next transition: <span className="text-ink">{nextTransition}</span>
                </span>
                {q.queueRev && upcoming.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    disabled={queueBusy}
                    title="Remove every upcoming track the mixer can give back"
                    className="text-[9px] font-bold tracking-[0.18em] text-muted uppercase hover:text-vermilion disabled:opacity-50"
                  >
                    Clear
                  </button>
                ) : null}
              </span>
            }
            bodyClass="px-3.5 py-1.5"
          >
            <Queue className="rounded-none border-0 bg-transparent p-0 shadow-none">
              {upcoming.length === 0 ? (
                <div className="py-1 text-muted italic">queue empty, auto-playlist fallback</div>
              ) : (
                // --queue-max-h lifts the vendored max-h-40 so all 8 rows show.
                <QueueList className="mt-0 -mb-0 [--queue-max-h:26rem]">
                  {upcoming.slice(0, 8).map((t, i) => (
                    <QueueItem
                      key={`${t.subsonic_id ?? ''}:${i}`}
                      className="rounded-none border-b border-dashed border-separator-strong px-1.5 py-1.5 last:border-b-0 hover:bg-[var(--overlay)]"
                    >
                      <div className="flex items-center gap-2.5">
                        <QueueItemIndicator
                          className={cn(
                            'mt-0 rounded-none',
                            t.requestedBy
                              ? 'border-vermilion bg-vermilion'
                              : 'border-ink/40 bg-transparent',
                          )}
                        />
                        <span className="mono-num text-[10px] text-muted">
                          {(i + 1).toString().padStart(2, '0')}
                        </span>
                        <QueueItemContent className="text-[12px] text-ink">
                          {t.title} <span className="text-muted">— {t.artist}</span>
                        </QueueItemContent>
                        {/* stemSeam belongs to the successor track. */}
                        {t.stemSeam ? (
                          <span
                            title="Arrives via a rendered blend mixed from cached stems"
                            className="shrink-0 text-[8px] font-bold tracking-[0.14em] whitespace-nowrap text-vermilion/80 uppercase"
                          >
                            Stem blend
                          </span>
                        ) : null}
                        {t.block && upcoming.findIndex(u => u.block?.id === t.block!.id) === i ? (
                          <span className="flex shrink-0 items-center gap-1.5">
                            <span
                              title={`Queued as one block: ${t.block.label}`}
                              className="text-[8px] font-bold tracking-[0.14em] whitespace-nowrap text-ink/70 uppercase"
                            >
                              {t.block.label} · {t.block.index}/{t.block.size}
                            </span>
                            <button
                              type="button"
                              onClick={() => cancelBlock({ id: t.block!.id, label: t.block!.label })}
                              disabled={busy === `block:${t.block.id}`}
                              title="Cancel the rest of this block"
                              className="text-[8px] font-bold tracking-[0.14em] whitespace-nowrap text-muted uppercase hover:text-vermilion disabled:opacity-50"
                            >
                              cancel the rest
                            </button>
                          </span>
                        ) : null}
                        {typeof t.subsonic_id === 'string' && steerQueued.has(t.subsonic_id) ? (
                          <span
                            title="One of the steer's opening tracks. Only you see this; listeners see an ordinary pick."
                            className="shrink-0 text-[8px] font-bold tracking-[0.14em] whitespace-nowrap text-ink/70 uppercase"
                          >
                            steer
                          </span>
                        ) : null}
                        <QueueHeldBadge sent={t.sent} />
                        <span
                          title={t.airsAt ? 'Forecast start, from the lengths queued ahead' : undefined}
                          className="mono-num text-[10px] whitespace-nowrap text-muted"
                        >
                          {[
                            t.airsAt ? fmtClockMinute(t.airsAt, tz, locale) : '',
                            typeof t.duration === 'number' ? fmtTime(t.duration) : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        {typeof t.subsonic_id === 'string' && t.subsonic_id ? (
                          <QueueItemActions className="opacity-100" title={controls[i]?.why}>
                            {controls[i]?.movable ? (
                              <>
                                <QueueItemAction
                                  onClick={() => moveQueued(t, 'next')}
                                  disabled={!controls[i].next || queueBusy}
                                  title="Play next"
                                  aria-label={`Play ${t.title || 'track'} next`}
                                  className={QUEUE_ACTION}
                                >
                                  <ChevronsUp className="h-3 w-3" />
                                </QueueItemAction>
                                <QueueItemAction
                                  onClick={() => moveQueued(t, 'up')}
                                  disabled={!controls[i].up || queueBusy}
                                  title="Move up"
                                  aria-label={`Move ${t.title || 'track'} up`}
                                  className={QUEUE_ACTION}
                                >
                                  <ChevronUp className="h-3 w-3" />
                                </QueueItemAction>
                                <QueueItemAction
                                  onClick={() => moveQueued(t, 'down')}
                                  disabled={!controls[i].down || queueBusy}
                                  title="Move down"
                                  aria-label={`Move ${t.title || 'track'} down`}
                                  className={QUEUE_ACTION}
                                >
                                  <ChevronDown className="h-3 w-3" />
                                </QueueItemAction>
                              </>
                            ) : null}
                            <QueueItemAction
                              onClick={() => cancelQueued(t)}
                              disabled={busy === `cancel:${t.subsonic_id}` || queueBusy || !!t.locked}
                              title="Remove from queue"
                              aria-label={`Remove ${t.title || 'track'} from queue`}
                              className="size-5 rounded-none text-muted hover:bg-vermilion/10 hover:text-vermilion"
                            >
                              <X className="h-3 w-3" />
                            </QueueItemAction>
                          </QueueItemActions>
                        ) : null}
                      </div>
                      {t.requestedBy ? (
                        <QueueItemDescription className="ml-10 text-[9px] font-bold tracking-[0.2em] text-vermilion uppercase">
                          ↳ {t.requestedBy}
                        </QueueItemDescription>
                      ) : null}
                    </QueueItem>
                  ))}
                </QueueList>
              )}

              {history.length > 0 && (
                <QueueSection defaultOpen={false} className="border-t border-separator-strong">
                  <QueueSectionTrigger className="min-h-9 rounded-none bg-transparent px-1.5 py-2 text-[9px] font-bold tracking-[0.2em] text-muted uppercase hover:bg-[var(--overlay)] hover:text-ink sm:min-h-0">
                    <QueueSectionLabel
                      count={history.length}
                      label="recently played"
                      className="[&_svg]:size-3"
                    />
                  </QueueSectionTrigger>
                  <QueueSectionContent>
                    <QueueList className="mt-0">
                      {history.slice(0, 8).map((t, i) => (
                        <QueueItem
                          key={`${t.subsonic_id ?? ''}:${t.t ?? ''}:${i}`}
                          className="rounded-none px-1.5 py-1 hover:bg-[var(--overlay)]"
                        >
                          <div className="flex items-center gap-2.5">
                            <QueueItemIndicator completed className="mt-0 rounded-none" />
                            <QueueItemContent completed className="text-[12px] no-underline">
                              {t.title} <span className="text-muted">— {t.artist}</span>
                            </QueueItemContent>
                            <span className="mono-num text-[10px] whitespace-nowrap text-muted">
                              {fmtClock(t.t, tz, locale)}
                            </span>
                          </div>
                        </QueueItem>
                      ))}
                    </QueueList>
                  </QueueSectionContent>
                </QueueSection>
              )}
            </Queue>
          </Card>

          <SeamCard tz={tz} locale={locale} />

          {sleeveEnabled&&<DashSleeveNotes adminFetch={adminFetch} trackId={np?.subsonic_id??null} />}
          </div>

          <Card
            title="Booth log"
            sub={`${booth.length} session turns${tz ? ` · times in ${tz}` : ''}`}
            className="flex min-h-0 flex-1 flex-col"
            bodyClass="flex flex-1 flex-col min-h-0"
          >
            {booth.length === 0 ? (
              <div className="text-muted italic">no session turns yet</div>
            ) : (
              <div className="relative min-h-[220px] flex-1">
                <div className="absolute inset-0">
                  <div
                    className="h-full overflow-y-auto"
                    role="log"
                    aria-live="polite"
                  >
                    <div className="flex flex-col gap-2 pr-2">
                      {boothNewestFirst.map(({ turn, i }) => (
                        <Message
                          key={turnKey(turn, i)}
                          from="assistant"
                          className="max-w-full gap-0.5"
                        >
                          <MessageContent className="gap-0.5 text-[11px] leading-relaxed">
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="mono-num text-[10px] text-muted">
                                {fmtClock(turn.t, tz, locale)}
                              </span>
                              <span
                                className={cn(
                                  'border px-1 py-px text-[8px] font-bold tracking-[0.18em] uppercase',
                                  classTone(turnClass(turn)) === 'accent'
                                    ? 'border-vermilion text-vermilion'
                                    : 'border-separator-strong text-muted',
                                )}
                              >
                                {turn.kind}
                              </span>
                            </div>
                            <BoothTurnText turn={turn} />
                          </MessageContent>
                        </Message>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </Card>
        </div>

        <div data-dash-column className="grid gap-4">
          <Card title="Manual voice DJ" sub="speak now">
            <div className="mb-2.5 flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <Suggestions className="gap-1.5">
                  {saySuggestions.map(s => (
                    <Suggestion
                      key={s}
                      suggestion={s}
                      onClick={text => {
                        setSayText(text);
                        setSayMode('styled');
                      }}
                      // min-h-9 is a thumb-sized target on a phone.
                      className="h-auto min-h-9 rounded-none border-separator-strong px-3 py-[3px] text-[9px] font-medium tracking-[0.04em] text-muted normal-case hover:bg-[var(--overlay)] hover:text-ink sm:min-h-0 sm:px-2"
                    />
                  ))}
                </Suggestions>
              </div>
              <button
                type="button"
                onClick={refreshSuggestions}
                disabled={refreshSuggestionsMutation.isPending}
                title="New prompts — written by the station LLM for right now"
                aria-label="Generate new prompts"
                className="shrink-0 border border-separator-strong p-3 text-muted transition-colors hover:bg-[var(--overlay)] hover:text-ink disabled:pointer-events-none disabled:opacity-60 sm:p-[5px]"
              >
                <RefreshCw className={cn('h-3 w-3', refreshSuggestionsMutation.isPending && 'animate-spin')} />
              </button>
            </div>
            <PromptInput onSubmit={onSaySubmit}>
              <PromptInputBody>
                <PromptInputTextarea
                  className="min-h-[88px] text-[13px]"
                  value={sayText}
                  onChange={e => setSayText(e.target.value)}
                  maxLength={500}
                  placeholder={
                    sayMode === 'raw'
                      ? 'Exact words the DJ will speak, verbatim…'
                      : 'An instruction or topic. The DJ writes it in persona…'
                  }
                />
              </PromptInputBody>
              <PromptInputFooter className="flex-col items-stretch gap-2.5">
                <PromptInputTools className="grid w-full grid-cols-2 items-end gap-3 [&_[role=group]]:w-full [&_[role=group]]:flex-nowrap [&_button]:flex-1 [&_button]:px-2 [&_button]:tracking-normal">
                  <div className="grid min-w-0 gap-1.5">
                    <span className="caption">mode</span>
                    <Seg aria-label="Voice mode" value={sayMode} options={SAY_MODES} onChange={setSayMode} />
                  </div>
                  <div className="grid min-w-0 gap-1.5">
                    <span className="caption">duck</span>
                    <Seg aria-label="Voice ducking" value={sayKind} options={SAY_KINDS} onChange={setSayKind} />
                  </div>
                </PromptInputTools>
                <PromptInputSubmit
                  status={sayStatus}
                  variant="accent"
                  size="sm"
                  disabled={!!busy || !sayText.trim()}
                  className="w-full rounded-none px-3"
                >
                  {sayStatus === 'ready' ? 'Send to air →' : undefined}
                </PromptInputSubmit>
              </PromptInputFooter>
            </PromptInput>
          </Card>

          <div className="grid content-start gap-4">
          <Card title="DJ segments" sub="fire on demand" bodyClass="loose">
            <div className="grid auto-rows-fr grid-cols-[repeat(auto-fit,minmax(90px,1fr))] gap-2">
              {[...SEGMENTS, ...((status?.activeShow?.guests?.length ?? 0) > 0 ? [BANTER_SEGMENT] : [])].map(s => {
                const k = `seg:${s.type}`;
                return (
                  <SegmentButton
                    key={s.type}
                    label={s.label}
                    icon={s.icon}
                    busyHere={busy === k}
                    anyBusy={!!busy}
                    onFire={() => act(k, '/dj/segment', { type: s.type }, s.label)}
                  />
                );
              })}
              {sleeveEnabled&&<SegmentButton
                label="Sleeve Notes"
                icon={BookOpen}
                busyHere={busy === 'seg:sleeve-notes'}
                busyLabel="working"
                anyBusy={!!busy || !status?.nowPlaying?.subsonic_id}
                title="Run Sleeve Notes for the on-air track, bypassing automatic enablement, DJ assignments and cooldowns."
                onFire={() => act('seg:sleeve-notes', '/sleeve-notes/segment/run', null, 'Sleeve Notes')}
              />}
            </div>
          </Card>

          <TakeoverCard tz={tz} locale={locale} />

          <SteerCard tz={tz} locale={locale} />

          <Card title="Broadcast">
            <div className="grid gap-2.5">
              {q.mode && (
                <div className="grid gap-1.5 border-b border-dashed border-separator-strong pb-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[12px] font-bold">Mode</div>
                    {/* Filled from the station's answer, never on press: the
                        poll after the write moves it. */}
                    <Seg
                      aria-label="Station mode"
                      value={q.mode.mode}
                      options={modeOptions(q.mode)}
                      onChange={next => {
                        if (busy || next === q.mode?.mode) return;
                        void act('mode', '/dj/mode', { mode: next }, `${next} mode`);
                      }}
                    />
                  </div>
                  <div className="text-[10px] text-muted">
                    {modeNote(q.mode, modeRecord?.autoReturn)}
                    {modeRecord?.changedAt && (
                      <> · {modeChangedBy(modeRecord)} at {fmtClockMinute(modeRecord.changedAt, tz, locale)}</>
                    )}
                  </div>
                </div>
              )}
              <ToggleRow
                label="Auto-pick"
                desc={q.mode && q.mode.runsAs !== 'auto' ? 'off while the station is in Manual' : 'picks next track when queue runs dry'}
                on={!!q.autoPick}
                disabled={!!busy || !status || (!!q.mode && q.mode.runsAs !== 'auto')}
                onToggle={() => act('autopick', '/auto-pick', { on: !q.autoPick }, 'auto-pick')}
              />
              <ToggleRow
                label="Auto-link"
                desc={q.mode && q.mode.runsAs !== 'auto' ? 'off while the station is in Manual' : 'DJ talks between auto-played tracks'}
                on={!!q.autoLink}
                disabled={!!busy || !status || (!!q.mode && q.mode.runsAs !== 'auto')}
                onToggle={() => act('autolink', '/dj/auto-link', { on: !q.autoLink }, 'auto-link')}
              />
              <div className="flex items-center justify-between border-t border-dashed border-separator-strong pt-2">
                <div>
                  <div className="text-[12px] font-bold">Auto-playlist</div>
                  <div className="text-[10px] text-muted">rebuild liquidsoap fallback</div>
                </div>
                <Btn
                  sm
                  disabled={!!busy}
                  onClick={() =>
                    act('refresh', '/dj/refresh-playlist', {}, 'auto-playlist refresh')
                  }
                >
                  {busy === 'refresh' ? 'firing…' : 'Refresh'}
                </Btn>
              </div>
            </div>
          </Card>
          </div>
        </div>
      </div>

      <Card
        title="Listeners"
        sub={conns ? `${conns.count} connected` : 'live connections'}
        right={
          connErr ? (
            <Pill>unavailable</Pill>
          ) : conns && conns.connections.length > 0 ? (
            <Btn sm onClick={() => setRevealIps(v => !v)}>
              {revealIps ? 'Hide IPs' : 'Show IPs'}
            </Btn>
          ) : null
        }
      >
        {!connErr && conns && proxyHint ? (
          <div className="mb-2 border-l-2 border-separator-strong pl-2 text-[11px] text-muted">
            {proxyHint}{' '}
            <a
              className="underline hover:text-ink"
              href="https://github.com/perminder-klair/subwave/blob/main/docs/reverse-proxy.md"
              target="_blank"
              rel="noreferrer"
            >
              reverse-proxy guide
            </a>
          </div>
        ) : null}
        {!connErr && conns && countryHint ? (
          <div className="mb-2 border-l-2 border-separator-strong pl-2 text-[11px] text-muted">
            {countryHint}
          </div>
        ) : null}
        {connErr ? (
          <div className="text-muted italic">can’t reach Icecast admin: {connErr}</div>
        ) : !conns ? (
          <SkeletonText lines={2} />
        ) : conns.connections.length === 0 ? (
          <div className="text-muted italic">nobody listening right now</div>
        ) : (
          /* Capped like the other admin lists so a busy station's connection
             list scrolls inside the card. */
          <ScrollArea className="max-h-[360px]">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-left text-[9px] tracking-[0.2em] text-muted uppercase">
                  <SortableTh
                    label="IP"
                    col="ip"
                    sort={sort}
                    onSort={setSort}
                    className={STICKY_TH + ' pr-3'}
                  />
                  <SortableTh
                    label="Country"
                    col="country"
                    sort={sort}
                    onSort={setSort}
                    className={STICKY_TH + ' pr-3'}
                  />
                  <SortableTh
                    label="Mount"
                    col="mount"
                    sort={sort}
                    onSort={setSort}
                    className={STICKY_TH + ' hidden pr-3 sm:table-cell'}
                  />
                  <SortableTh
                    label="Connected"
                    col="connectedSeconds"
                    sort={sort}
                    onSort={setSort}
                    className={STICKY_TH + ' pr-3'}
                  />
                  <SortableTh
                    label="Client"
                    col="client"
                    sort={sort}
                    onSort={setSort}
                    className={STICKY_TH}
                  />
                </tr>
              </thead>
              <tbody>
                {sortConnections(conns.connections, sort).map((c, i) => (
                  <tr
                    key={`${c.ip}:${c.mount}:${i}`}
                    // The sticky header already draws a solid rule.
                    className="border-t border-dashed border-separator-strong first:border-t-0"
                  >
                    <td className="py-1.5 pr-3 font-mono whitespace-nowrap" title={c.ip}>
                      {revealIps ? c.ip || '—' : maskIp(c.ip)}
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap" title={countryTitle(c)}>
                      {c.country ? (
                        <>
                          <span aria-hidden="true">{countryFlag(c.country)}</span>{' '}
                          <span className="font-mono">{c.country}</span>
                        </>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td className="hidden py-1.5 pr-3 whitespace-nowrap text-muted sm:table-cell">
                      {c.mount}
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">
                      {fmtConnected(c.connectedSeconds)}
                    </td>
                    <td className="max-w-[150px] truncate py-1.5 sm:max-w-[360px]" title={c.userAgent}>
                      {clientLabel(c.userAgent)}
                      {c.connections && c.connections > 1 ? (
                        <span
                          className="ml-1.5 text-[10px] font-bold text-muted"
                          title={`${c.connections} connections (Safari opens 2 sockets per listener)`}
                        >
                          ×{c.connections}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ScrollBar orientation="horizontal" />
          </ScrollArea>
        )}
      </Card>

      <RequestsCard requests={requests} err={reqErr} tz={tz} locale={locale} />

      {!status && !err && <div className="text-muted italic">connecting…</div>}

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
      <V3AlertDialog
        open={confirmSkip}
        onOpenChange={setConfirmSkip}
        title="Skip current track"
        description={skipTarget
          ? `Skip “${skipTarget.title}”${skipTarget.artist ? ` — ${skipTarget.artist}` : ''} for everyone tuned in, keep it off the air for good, or both.`
          : ''}
        details={skipTarget && <SkipChoices target={skipTarget} value={skipChoice} onChange={setSkipChoice} />}
        altLabel={skipChoice === 'skip' ? undefined : 'block, let it finish'}
        onAlt={() => { if (skipChoice !== 'skip') void doNeverPlay(skipChoice, false); }}
        confirmLabel={skipChoice === 'skip' ? 'skip track' : 'block + skip now'}
        danger
        onConfirm={() => void (skipChoice === 'skip' ? doSkip() : doNeverPlay(skipChoice, true))}
      />
    </div>
  );
}
