'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAdminAuth } from '../../lib/adminAuth';
import { useAdminMutation, useAdminQuery } from '../../lib/admin-query';
import { notify, errorMessage } from '../../lib/notify';
import { fmtClock, fmtClockMinute, fmtTime } from '../../lib/format';
import { formatFileFormat } from '../../lib/fileFormat';
import { FILE_FORMAT_RETRY_MS } from '../../lib/schemas.generated';
import type { QueueEntry } from '../../lib/types';
import { V3AlertDialog } from '../ui/alert-dialog';
import { ErrorState } from '@/components/ui/error-state';
import { Card, Seg } from './ui';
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
import type { ChatStatus } from 'ai';
import { ChevronDown, ChevronUp, ChevronsUp, RefreshCw, X } from 'lucide-react';
import StationHeader, { type HealthMetrics } from './StationHeader';
import { cn } from '../../lib/cn';
import { RequestsCard } from './dash/RequestsCard';
import { AppsCard } from './dash/AppsCard';
import { TakeoverCard } from './dash/TakeoverCard';
import { SteerCard } from './dash/SteerCard';
import { SegmentsCard, skillPad, type FirePad } from './dash/SegmentsCard';
import { firableSkills } from './dash/fire-pads';
import { skillRunToast, type SkillRunToast } from './skills/skill-run';
import { useInstalledSkillsQuery } from './skills/queries';
import { SeamCard } from './dash/SeamCard';
import { BoothLogCard } from './dash/BoothLogCard';
import { BroadcastCard } from './dash/BroadcastCard';
import { ListenersCard } from './dash/ListenersCard';
import QueueHeldBadge from './dash/QueueHeldBadge';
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
import type {
  ActResponse,
  ConnectionsState,
  DashStatus,
  HealthStats,
  QueueState,
  RequestEntry,
} from './dash/types';
import {
  BANTER_SEGMENT,
  SAY_KINDS,
  SAY_MODES,
  SAY_SUGGESTIONS,
  SEGMENTS,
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
import NowPlayingWaveform, { MixingDeskStatus } from './mixing-desk/NowPlayingWaveform';

// QueueItemAction reveals on the row's hover, as the remove button does. A
// disabled arrow stays hidden until then too, and only dims once shown.
const QUEUE_ACTION = 'size-5 rounded-none text-muted hover:bg-[var(--overlay)] hover:text-ink disabled:opacity-0 group-hover:disabled:opacity-30 focus-visible:opacity-100';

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
  // Hardcoded set until the controller has a generated batch. The GET on mount
  // never calls a model; the refresh button's POST does.
  const suggestionsQuery = useAdminQuery<string[] | null>({
    key: dashKeys.suggestions(), adminFetch, enabled: ready,
    request: fetchSuggestions,
  });
  // The station's skills, for their fire pads (shared with the Skills page's
  // cache: one read).
  const skillsQuery = useInstalledSkillsQuery(adminFetch, ready);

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
    onDone: (_data, _vars, client) => client.invalidateQueries({ queryKey: dashKeys.status() }),
  });

  const act = async (
    key: string,
    path: string,
    body: Record<string, unknown> | null,
    label: string,
    // How the answer reads, when the route has its own shapes: a skill's is
    // `skillRunToast`, the Skills page's own reading (skills/skill-run.ts).
    describe?: (j: ActResponse) => SkillRunToast,
  ): Promise<ActResponse | null> => {
    setBusy(key);
    try {
      const j = await actionMutation.mutateAsync({ path, body });
      const t = describe?.(j);
      if (t) notify[t.tone](t.message);
      else notify.ok(j.spoken ? `on air: “${j.spoken}”` : `${label} done`);
      return j;
    } catch (e) {
      notify.err(`${label}: ${errorMessage(e)}`);
      return null;
    } finally {
      setBusy(null);
    }
  };

  // The fire pads: the built-in segments (banter only while a show has guest
  // co-hosts: a one-person exchange is a 400), then the enabled skills.
  const segmentPads: FirePad[] = [...SEGMENTS, ...((status?.activeShow?.guests?.length ?? 0) > 0 ? [BANTER_SEGMENT] : [])]
    .map((seg) => ({
      key: `seg:${seg.type}`,
      label: seg.label,
      icon: seg.icon,
      onFire: () => void act(`seg:${seg.type}`, '/dj/segment', { type: seg.type }, seg.label),
    }));
  const skillPads: FirePad[] = firableSkills(skillsQuery.data).map((sk) => {
    const label = sk.label || sk.name;
    return skillPad(sk, () => void act(`skill:${sk.name}`, '/dj/skill', { name: sk.name }, label, (j) => skillRunToast(label, j)));
  });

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
        // blocked track is what is on air: moot, behind a jingle, which tells
        // the operator to skip again in a few seconds, or paused.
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
  // In air order; the Booth log card shows it newest first.
  const booth = status?.sessionMessages || [];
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

      <Card title="Mixing Desk" right={<MixingDeskStatus />}>
        <NowPlayingWaveform />
      </Card>

      {/* What plays next, and the microphone. The one exception to the bands'
          own widths: the same split as the joins below, so the gutters meet. */}
      <div className="stack-mobile grid grid-cols-[1.2fr_1fr] gap-4">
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
      </div>

      {/* The joins, and the booth's own account beside them: the log takes the
          tape's height and scrolls inside it, so it never leaves a gap. With
          no seam read (an older station) the log has the band to itself. */}
      <div className="stack-mobile grid grid-cols-[1.2fr_1fr] gap-4 [&:has(>:only-child)]:grid-cols-1">
        <SeamCard tz={tz} locale={locale} />
        <BoothLogCard turns={booth} tz={tz} locale={locale} />
      </div>

      {/* The operator's hand on the music and the talk: steer it, fire a
          segment, or pin a show. */}
      <SegmentsCard segments={segmentPads} skills={skillPads} busy={busy} />
      {/* Side by side at one height (the row stretches both). */}
      <div className="stack-mobile grid grid-cols-[1.45fr_1fr] gap-4">
        <SteerCard tz={tz} locale={locale} />
        <TakeoverCard tz={tz} locale={locale} />
      </div>

      {/* Who runs the station, and who is in the room: neither fills the page
          alone. The Queue row's split, so the gutters meet. */}
      <div className="stack-mobile grid grid-cols-[1.2fr_1fr] gap-4">
        <BroadcastCard
          mode={q.mode}
          modeRecord={modeRecord ?? null}
          autoPick={!!q.autoPick}
          autoLink={!!q.autoLink}
          busy={busy}
          ready={!!status}
          onMode={next => { void act('mode', '/dj/mode', { mode: next }, `${next} mode`); }}
          onAutoPick={() => { void act('autopick', '/auto-pick', { on: !q.autoPick }, 'auto-pick'); }}
          onAutoLink={() => { void act('autolink', '/dj/auto-link', { on: !q.autoLink }, 'auto-link'); }}
          onRefresh={() => { void act('refresh', '/dj/refresh-playlist', {}, 'auto-playlist refresh'); }}
          tz={tz}
          locale={locale}
        />
        <ListenersCard conns={conns} err={connErr} />
      </div>

      <RequestsCard requests={requests} err={reqErr} tz={tz} locale={locale} />

      <AppsCard />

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
