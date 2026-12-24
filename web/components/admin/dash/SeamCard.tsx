'use client';

// The seams card, drawn as splice tape: the track on air and each one queued
// after it are blocks on a rail, and every JOINT between two blocks is one
// seam, as the controller armed it (GET /dj/seam). A joint carries its drawing
// (dash/SeamGlyph), its label, when it happens, and the operator's transition
// asks on its two sides (POST /dj/seam/ask): the exit of the track before it
// and the entry of the track after. Rules and wording are in dash/seam.ts; the
// controller decides every seam.
//
// Without the seam read (an older station's 404, or before the first answer)
// the queue still shows its rows and controls, with no joints. An ask is an
// operator command, so it goes imperative through one mutation and a refusal
// toasts the station's own reason (it names the drain's strip code in words).

import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeftToLine, ArrowRightToLine, AudioLines, ChevronDown, ChevronUp, ChevronsUp, Disc3, X } from 'lucide-react';
import { useAdminAuth } from '../../../lib/adminAuth';
import { adminJson, useAdminMutation, useAdminQuery } from '../../../lib/admin-query';
import { notify, errorMessage } from '../../../lib/notify';
import { fmtClock, fmtClockMinute, fmtTime } from '../../../lib/format';
import type { QueueMoveStep, SeamAskSide, SeamItem, SeamRead } from '../../../lib/schemas.generated';
import type { QueueEntry, StationLocale } from '../../../lib/types';
import { cn } from '../../../lib/cn';
import { useFold } from '../../../lib/adminView';
import { dashKeys, fetchSeam } from './queries';
import { SeamGlyph } from './SeamGlyph';
import {
  cueStatusLabel,
  gridStatusLabel,
  MixingDeskStatusIcon,
  pairStatusLabel,
  showsStemBeatsCues,
  type MixingDeskStatus,
} from '../mixing-desk/MixingDeskStatusIcon';
import type { RowControls } from './queue-edit';
import {
  askBody,
  choiceWord,
  countdownText,
  currentChoice,
  dropLines,
  jointAskedBy,
  jointAsks,
  jointCrossSec,
  jointShape,
  lapsedText,
  seamLabel,
  sideChoices,
  stemArrival,
  tempoText,
  type JointAsk,
  type SeamChoice,
  type SeamEntryShape,
  type SeamExitShape,
} from './seam';

const ROWS = 4;
const MAX_QUEUE_ROWS = 8;
const SIDE_WORD: Record<SeamAskSide, string> = { entry: 'In', exit: 'Out' };
const ROW_ACTION = 'inline-flex size-6 max-sm:size-9 items-center justify-center rounded-none border border-ink/25 text-muted hover:bg-[var(--overlay)] hover:text-ink disabled:opacity-0 focus-visible:opacity-100';
const ROW_SIDE = 'w-[6.5rem] shrink-0';
// Rows a phone shows before "+N more": the next track and the one after it.
const PHONE_ROWS = 2;
type QueueTrackStatus = {
  id: string;
  outgoingId: string | null;
  headGrid: MixingDeskStatus;
  tailGrid: MixingDeskStatus;
  cueIn: MixingDeskStatus;
  cueOut: MixingDeskStatus;
  blend: MixingDeskStatus;
  stemBeats: MixingDeskStatus;
};

type UpcomingRow = SeamRead['upcoming'][number];

export function SeamCard({
  tz, locale, onAir, stemPreviewForId, renderStemPreview, queueUpcoming, history,
  controls, queueBusy, busy, nextTransition, canClear, onClear, onMove, onRemove, onCancelBlock, steerQueued,
}: {
  tz?: string;
  locale?: StationLocale;
  onAir: ReactNode;
  stemPreviewForId?: string;
  renderStemPreview: (open: boolean) => ReactNode;
  queueUpcoming: QueueEntry[];
  history: QueueEntry[];
  controls: RowControls[];
  queueBusy: boolean;
  busy: string | null;
  nextTransition?: string;
  canClear: boolean;
  onClear: () => void;
  onMove: (track: QueueEntry, to: QueueMoveStep) => void;
  onRemove: (track: QueueEntry) => void;
  onCancelBlock: (block: { id: string; label: string }) => void;
  steerQueued: ReadonlySet<string>;
}) {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const ready = hydrated && !needsAuth;
  const [seamBusy, setSeamBusy] = useState<string | null>(null);
  // The joint whose asks are open. Null follows the first joint that takes one.
  const [openJoint, setOpenJoint] = useState<number | 'none' | null>(null);
  // The browser's clock, ticking, for the countdown and the on-air block.
  const [clock, setClock] = useState(() => Date.now());

  const seamQuery = useAdminQuery<SeamRead | null>({
    key: dashKeys.seam(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 3_000,
    request: fetchSeam,
  });
  const queueStatusQuery = useAdminQuery<QueueTrackStatus[]>({
    key: dashKeys.queueStatus(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: 10_000,
    request: (fetcher, signal) => adminJson<QueueTrackStatus[]>(fetcher, '/now-playing/queue-status', undefined, signal),
  });

  useEffect(() => {
    const id = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);

  const askMutation = useAdminMutation<{ error?: string }, ReturnType<typeof askBody>>({
    adminFetch,
    toastOnError: false,
    request: async (body, fetcher) => {
      const response = await fetcher('/dj/seam/ask', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const answer = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(answer.error || `failed (${response.status})`);
      return answer;
    },
    onDone: async (_data, _vars, client) => {
      await client.invalidateQueries({ queryKey: dashKeys.seam() });
    },
  });

  // Phones only, and CSS only: every row stays in the markup.
  const [queueFolded, toggleQueue] = useFold('dash-queue', true);
  const foldable = queueUpcoming.length - PHONE_ROWS;
  const foldedRow = (index: number) => queueFolded && index >= PHONE_ROWS && 'max-sm:hidden';
  const queueFold = foldable > 0 && (
    <button
      type="button"
      aria-expanded={!queueFolded}
      aria-label={queueFolded ? `Show ${foldable} more queued ${foldable === 1 ? 'track' : 'tracks'}` : 'Show fewer queued tracks'}
      onClick={toggleQueue}
      className="my-1 min-h-9 w-full cursor-pointer border border-dashed border-ink/50 px-2.5 text-[12px] font-bold text-ink sm:hidden"
    >
      {queueFolded ? `+${foldable} more` : '− Less'}
    </button>
  );

  const read = seamQuery.data;
  const current = read?.current ?? null;
  const queueStatuses = queueStatusQuery.data ?? [];
  const queueTrack = (track: QueueEntry, index: number, compact = false) => {
    const rowControls = controls[index];
    const outgoingId = index === 0 ? current?.id : queueUpcoming[index - 1]?.subsonic_id;
    const status = queueStatuses.find(item => item.id === track.subsonic_id && item.outgoingId === outgoingId);
    const arrival = stemArrival(track.stemSeam, track.stemBeatsIn);
    const useBeatsCues = showsStemBeatsCues(status?.blend, status?.stemBeats);
    const queueTime = [
      track.airsAt ? fmtClockMinute(track.airsAt, tz, locale) : '',
      typeof track.duration === 'number' ? fmtTime(track.duration) : '',
    ].filter(Boolean).join(' · ');
    return (
      <div className={cn('group grid min-w-0 grid-cols-[minmax(0,1fr)_6.5rem] items-center gap-x-2 gap-y-2 py-1', compact ? 'text-[11px]' : 'text-[12px]')}>
        {/* On a phone the title has a line to itself and the buttons go last:
            beside them it kept about a dozen letters. */}
        <div className="flex min-w-0 items-center gap-2 max-sm:col-span-2">
          <span aria-hidden="true" className={cn('size-2 shrink-0 border', track.requestedBy ? 'border-vermilion bg-vermilion' : 'border-ink/40')} />
          <span className="mono-num shrink-0 text-[10px] text-muted">{String(index + 1).padStart(2, '0')}</span>
          <span className="min-w-0 flex-1 truncate">
            <span className="text-ink">{track.title || '—'}</span>
            {track.artist ? <span className="text-muted"> — {track.artist}</span> : null}
          </span>
        </div>
        <span className={cn(ROW_SIDE, 'flex items-center justify-end gap-0.5 max-sm:order-last max-sm:col-span-2 max-sm:w-full max-sm:gap-1.5')} title={rowControls?.why}>
          {track.subsonic_id && <>
            {rowControls?.movable && <>
              <button type="button" onClick={() => onMove(track, 'next')} disabled={!rowControls.next || queueBusy}
                title="Play next" aria-label={`Play ${track.title || 'track'} next`} className={ROW_ACTION}><ChevronsUp size={13} /></button>
              <button type="button" onClick={() => onMove(track, 'up')} disabled={!rowControls.up || queueBusy}
                title="Move up" aria-label={`Move ${track.title || 'track'} up`} className={ROW_ACTION}><ChevronUp size={13} /></button>
              <button type="button" onClick={() => onMove(track, 'down')} disabled={!rowControls.down || queueBusy}
                title="Move down" aria-label={`Move ${track.title || 'track'} down`} className={ROW_ACTION}><ChevronDown size={13} /></button>
            </>}
            <button type="button" onClick={() => onRemove(track)} disabled={queueBusy || !!track.locked}
              title="Remove from queue" aria-label={`Remove ${track.title || 'track'} from queue`} className={ROW_ACTION}><X size={13} /></button>
          </>}
        </span>

        <div className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[9px]', compact && 'text-[8px]')}>
          {queueTime && <span className="mono-num shrink-0 text-muted">{queueTime}</span>}
          {arrival && <span className="shrink-0 font-bold text-muted uppercase" title={`Rendered ${arrival}`}>
            {arrival === 'Stem Beats' ? 'Beats' : 'Blend'}
          </span>}
          {track.block && queueUpcoming.findIndex(item => item.block?.id === track.block?.id) === index && (
            <button type="button" onClick={() => onCancelBlock({ id: track.block!.id, label: track.block!.label })}
              disabled={busy === `block:${track.block.id}`} title="Cancel the rest of this block"
              className="inline-flex shrink-0 items-center justify-center border border-ink/25 px-1 py-0.5 font-bold text-muted uppercase hover:text-vermilion disabled:opacity-50">
              {track.block.label} · cancel rest
            </button>
          )}
          {track.subsonic_id && steerQueued.has(track.subsonic_id) && <span className="shrink-0 font-bold text-muted uppercase" title="Opening track in the station steer">Steer</span>}
          {!track.sent && <span className="shrink-0 border border-ink/25 px-1 font-bold text-muted uppercase" title="Not handed to the mixer yet">Held</span>}
          {track.requestedBy && <span className="min-w-0 truncate text-vermilion" title={`Requested by ${track.requestedBy}`}>↳ {track.requestedBy}</span>}
        </div>
        <span className={cn(ROW_SIDE, 'flex items-center justify-end gap-1')}>
          {track.subsonic_id && index < ROWS && !compact ? <span className="flex w-full items-center justify-end gap-0.5" role="group" aria-label={`Transition readiness for ${track.title || 'queued track'}`}>
          <MixingDeskStatusIcon grid={!useBeatsCues} cue={useBeatsCues} icon={ArrowLeftToLine}
            state={useBeatsCues ? status?.cueIn ?? 'unknown' : status?.headGrid ?? 'unknown'}
            label={useBeatsCues ? cueStatusLabel('Incoming', status?.cueIn ?? 'unknown') : gridStatusLabel('Incoming head', status?.headGrid ?? 'unknown')} />
          <MixingDeskStatusIcon grid={!useBeatsCues} cue={useBeatsCues} icon={ArrowRightToLine}
            state={useBeatsCues ? status?.cueOut ?? 'unknown' : status?.tailGrid ?? 'unknown'}
            label={useBeatsCues ? cueStatusLabel('Outgoing', status?.cueOut ?? 'unknown') : gridStatusLabel('Outgoing tail', status?.tailGrid ?? 'unknown')} />
          <MixingDeskStatusIcon icon={AudioLines} state={status?.blend ?? 'unknown'} label={pairStatusLabel('Stem Blend', status?.blend ?? 'unknown')} />
          <MixingDeskStatusIcon icon={Disc3} state={status?.stemBeats ?? 'unknown'} label={pairStatusLabel('Stem Beats', status?.stemBeats ?? 'unknown')} />
          </span> : null}
        </span>
      </div>
    );
  };

  // Under pair-aware drain the first upcoming item is held unsent for most of
  // each track, so the dash is the NORMAL reading rather than a fault. The
  // armed hint names the pair the label describes: the seam out of the on-air
  // track, not out of the queue row it sits above.
  const nextTransitionHint = nextTransition
    ? 'How the on-air track hands over to the first queued track'
    : 'Not armed yet — the seam is decided when the next track is handed to the mixer';
  const queueSummary = (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-y border-separator-strong py-1.5 text-[9px] font-bold tracking-[0.16em] uppercase">
      <span className="text-muted">{queueUpcoming.length} upcoming</span>
      <span className="text-muted" title={nextTransitionHint}>Next transition: <span className="text-ink">{nextTransition || '—'}</span></span>
      {canClear && <button type="button" onClick={onClear} disabled={queueBusy}
        title="Remove every upcoming track the mixer can give back"
        className="inline-flex items-center justify-center border border-ink/25 px-1.5 py-0.5 text-muted hover:text-vermilion disabled:opacity-50 max-sm:min-h-9 max-sm:px-3">Clear</button>}
    </div>
  );

  // Without the seam read (an older station's 404, or before the first answer)
  // the queue still shows its rows and controls; only the joints are missing.
  if (!read) return <div className="px-3.5 py-2">
    {onAir}
    <p className="my-1.5 text-[11px] text-muted italic">Transition details are loading or unavailable.</p>
    {queueSummary}
    {queueUpcoming.length === 0
      ? <p className="py-1 text-[11px] text-muted italic">nothing queued: the fallback playlist follows</p>
      : <ol className="grid">
        {queueUpcoming.map((track, index) => <li key={`${track.qid ?? track.subsonic_id ?? track.title ?? 'track'}:${index}`}
          className={cn('min-w-0 border-b border-dashed border-separator-strong py-0.5', foldedRow(index))}>
          {queueTrack(track, index)}
        </li>)}
      </ol>}
    {queueFold}
  </div>;

  const ask = async (row: SeamItem, side: SeamAskSide, choice: SeamChoice) => {
    if (!row.id) return;
    const key = `${row.id}:${side}`;
    setSeamBusy(key);
    try {
      await askMutation.mutateAsync(askBody(row.id, side, choice));
      notify.ok(choice === 'dj'
        ? `${SIDE_WORD[side].toLowerCase()} of ${row.title || 'track'}: back to the DJ`
        : `${SIDE_WORD[side].toLowerCase()} of ${row.title || 'track'}: ${choiceWord(choice).toLowerCase()}`);
    } catch (e) {
      notify.err(`transition: ${errorMessage(e)}`);
    } finally {
      setSeamBusy(null);
    }
  };

  // The station's now: when it answered, plus the time since that answer landed.
  const now = read.asOf + Math.max(0, clock - seamQuery.dataUpdatedAt);
  const queueRows = queueUpcoming.slice(0, MAX_QUEUE_ROWS);
  const fadeLeft = read.fade
    ? Math.max(0, Math.ceil((read.fade.startedAt + read.fade.durationSec * 1000 - now) / 1000))
    : null;

  // One joint per shown row, and one more out of the last of them when it
  // still takes an exit ask.
  const visibleSeamRows = read.upcoming.slice(0, ROWS);
  const tailAsks = visibleSeamRows.length ? jointAsks({ ...read, upcoming: visibleSeamRows }, visibleSeamRows.length) : [];
  const tailAfter = Math.min(visibleSeamRows.length, queueRows.length) - 1;
  const joints = visibleSeamRows.map((_, i) => jointAsks(read, i));
  const previewJoin = visibleSeamRows.findIndex(row => row.id === stemPreviewForId);
  // Once a queued incoming track becomes on air, its active transition no
  // longer belongs to an upcoming row. Keep the same preview visible under
  // On Air until the controller expires that transition.
  const activePreview = !!current?.id && current.id === stemPreviewForId;
  const firstOpen = [...joints, tailAsks].findIndex((asks, index) => asks.length > 0 || index === previewJoin);
  const shownOpen = openJoint === 'none' ? -1 : openJoint ?? firstOpen;
  const asksFor = (asks: JointAsk[]) => (
    <div className="grid gap-1.5 pt-1.5">
      {asks.map(({ index, side }) => {
        const row = read.upcoming[index]!;
        const value = currentChoice(row, side);
        const group = `${side === 'exit' ? 'Out of' : 'Into'} ${row.title || 'track'}`;
        return (
          <div key={`${index}:${side}`} role="group" aria-label={group} className="grid gap-1">
            <span className="truncate text-[9px] font-bold tracking-[0.16em] text-muted uppercase">{group}</span>
            <div className="flex flex-wrap gap-1">
              {sideChoices(side, read.switchedOff).map(choice => (
                <GestureChip
                  key={choice}
                  side={side}
                  choice={choice}
                  on={value === choice}
                  disabled={seamBusy === `${row.id}:${side}`}
                  onPick={() => { if (value !== choice) void ask(row, side, choice); }}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );

  const previewOpen = previewJoin >= 0 && shownOpen === previewJoin;
  const tape = (
    <div className="@container">
      <ol className="grid">
        <li className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-2.5">
          <Rail node={<span className={cn('size-2.5 rounded-full bg-vermilion', current && 'motion-safe:animate-pulse')} />} />
          <div className="min-w-0 pb-2">
            {onAir}
            {(activePreview || previewOpen) && <div className="my-1 border border-ink/40 bg-[var(--ink-soft)] px-2.5 py-1.5">
              {renderStemPreview(true)}
            </div>}
          </div>
        </li>
        {read.fade && <li className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-2.5">
          <Rail node={<span className="size-2 border border-vermilion bg-vermilion/40" />} />
          <div className="pb-1 text-[9px] font-bold tracking-[0.14em] text-vermilion uppercase">
            Fading out{fadeLeft ? ` · ${fadeLeft} s left` : ''}
          </div>
        </li>}
        <li className="mb-1 grid grid-cols-[18px_minmax(0,1fr)] gap-x-2.5">
          <Rail node={null} />
          {queueSummary}
        </li>
        {queueRows.length === 0 ? (
          <li className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-2.5">
            <Rail node={<span className="size-2 border border-dashed border-muted" />} last dashed />
            <div className="py-1 text-[11px] text-muted italic">nothing queued: the fallback playlist follows</div>
          </li>
        ) : queueRows.map((track, index) => {
          const row = visibleSeamRows[index];
          const aligned = !!row && (!track.subsonic_id || !row.id || row.id === track.subsonic_id);
          const seamRow = index < ROWS && aligned ? row : undefined;
          const from = index === 0 ? current : visibleSeamRows[index - 1];
          const asks = seamRow ? joints[index] ?? [] : [];
          const previewAvailable = !!seamRow && seamRow.id === stemPreviewForId;
          const rowOpen = shownOpen === index;
          const compact = previewOpen && index >= 2 && index < ROWS;
          // The join out of the last seam row follows that row, above any
          // queued rows the seams do not reach.
          const tailHere = tailAsks.length > 0 && index === tailAfter;
          return (
            <li key={`${track.qid ?? track.subsonic_id ?? track.title ?? 'track'}:${index}`} className={cn('grid', foldedRow(index))}>
              {seamRow && <Joint
                read={read}
                from={from ?? null}
                to={seamRow}
                asks={asks}
                open={rowOpen}
                compact={compact}
                hasPreview={previewAvailable}
                onToggle={() => setOpenJoint(rowOpen ? 'none' : index)}
                when={seamRow.airsAt}
                countdown={index === 0 ? countdownText(seamRow.airsAt, now) : null}
                tz={tz}
                locale={locale}
              >
                {asksFor(asks)}
              </Joint>}
              <div className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-2.5">
                <Rail node={<span className={cn('size-2', track.sent ? 'bg-ink' : 'border border-ink/50')} />}
                  last={index === queueRows.length - 1 && !tailHere} dashed={!track.sent} />
                <div className={cn('min-w-0 border-b border-dashed border-separator-strong', compact ? 'py-0' : 'py-0.5')}>
                  {queueTrack(track, index, compact)}
                </div>
              </div>
              {tailHere && <Joint read={read} from={visibleSeamRows[visibleSeamRows.length - 1]!} to={null}
                asks={tailAsks} open={shownOpen === ROWS} onToggle={() => setOpenJoint(shownOpen === ROWS ? 'none' : ROWS)}
                tz={tz} locale={locale} last={index === queueRows.length - 1}>
                {asksFor(tailAsks)}
              </Joint>}
            </li>
          );
        })}
        {queueFold && <li className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-2.5 sm:hidden">
          <Rail node={queueFolded ? <span className="size-2 border border-dashed border-muted" /> : null} last />
          {queueFold}
        </li>}
      </ol>
      {queueUpcoming.length > MAX_QUEUE_ROWS && <details className={cn('mt-2 border-t border-separator-strong', queueFolded && 'max-sm:hidden')}>
        <summary className="cursor-pointer py-2 text-xs text-muted">More queued tracks ({queueUpcoming.length - MAX_QUEUE_ROWS})</summary>
        <ol className="grid gap-1">
          {queueUpcoming.slice(MAX_QUEUE_ROWS).map((track, offset) => <li key={track.qid ?? offset} className="min-w-0">
            {queueTrack(track, offset + MAX_QUEUE_ROWS)}
          </li>)}
        </ol>
      </details>}
      {history.length > 0 && <details className="group mt-2 border-t border-separator-strong pt-1.5">
        <summary className="flex cursor-pointer list-none items-center justify-between py-1 text-[9px] font-bold tracking-[0.18em] text-muted uppercase [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-1.5">Recently played<ChevronDown className="size-3 transition-transform group-open:rotate-180" aria-hidden="true" /></span>
          <span>{history.length}</span>
        </summary>
        <ol className="grid border-t border-dashed border-separator-strong pt-1">
          {history.slice(0, 8).map((track, index) => <li key={`${track.subsonic_id ?? ''}:${track.t ?? ''}:${index}`}
            className="flex min-w-0 items-center gap-2 py-1 text-[11px]">
            <span aria-hidden="true" className="size-2 shrink-0 border border-ink/30" />
            <span className="min-w-0 flex-1 truncate">{track.title || '—'}{track.artist ? <span className="text-muted"> — {track.artist}</span> : null}</span>
            <time className="mono-num shrink-0 text-[10px] text-muted">{fmtClock(track.t, tz, locale)}</time>
          </li>)}
        </ol>
      </details>}
    </div>
  );

  return <div className="px-3.5 py-2">{tape}</div>;
}

/** The rail down the left of the tape: a line with one node on it. */
function Rail({ node, last, dashed }: { node: ReactNode; last?: boolean; dashed?: boolean }) {
  return (
    <div className="relative flex justify-center" aria-hidden="true">
      {!last && (
        <span
          className={cn(
            'absolute top-0 bottom-0 left-1/2 -translate-x-1/2 border-l',
            dashed ? 'border-dashed border-ink/35' : 'border-ink/60',
          )}
        />
      )}
      {node != null && <span className="relative mt-[7px] flex size-3 items-center justify-center bg-[var(--card-bg)]">{node}</span>}
    </div>
  );
}

function Joint({
  read,
  from,
  to,
  asks,
  open,
  compact = false,
  hasPreview = false,
  onToggle,
  when,
  countdown,
  tz,
  locale,
  last,
  children,
}: {
  read: SeamRead;
  from: SeamItem | null;
  /** Null for the join out of the last shown row, whose other side is not on the tape. */
  to: UpcomingRow | null;
  asks: JointAsk[];
  open: boolean;
  compact?: boolean;
  hasPreview?: boolean;
  onToggle: () => void;
  when?: number;
  countdown?: string | null;
  tz?: string;
  locale?: StationLocale;
  last?: boolean;
  children: ReactNode;
}) {
  const shape = to
    ? jointShape(from, to)
    : { exit: (from?.operatorAsk?.exit && from.operatorAsk.exit !== 'normal' ? from.operatorAsk.exit : 'plain') as SeamExitShape, entry: 'plain' as SeamEntryShape, inked: false };
  const cross = jointCrossSec(read, from);
  const tempo = tempoText(from, to);
  const who = jointAskedBy(from, to);
  const drops = to ? dropLines(to) : [];
  const lapsed = to ? lapsedText(to) : null;
  const label = to ? seamLabel(to) : `Out of ${from?.title || 'the last track'}`;
  const arrival = stemArrival(to?.stemSeam, from?.stemBeats);
  const canOpen = asks.length > 0 || hasPreview;
  const metadata = (
    <div className="mono-num flex flex-wrap gap-x-2 text-[10px] text-muted">
      {countdown ? <span className="text-ink" title="Until the fade in starts, by the station's forecast">in {countdown}</span> : null}
      {when ? <span title="Forecast start of the fade in">{fmtClockMinute(when, tz, locale)}</span> : null}
      {cross != null ? <span title="How long the two tracks overlap">{Number(cross.toFixed(1))} s cross</span> : null}
      {tempo ? <span>{tempo}</span> : null}
      {who ? <span>{who}</span> : null}
    </div>
  );
  return (
    <div className="grid grid-cols-[18px_1fr] gap-x-2.5">
      <Rail
        node={<span className={cn('size-[7px] rotate-45 border', shape.inked ? 'border-ink bg-ink' : 'border-dashed border-ink/50')} />}
        last={last}
        dashed={!shape.inked}
      />
      <div
        className={cn(
          'my-1 min-w-0 border px-2.5', compact ? 'py-0.5' : 'py-1.5',
          shape.inked ? 'border-separator-strong' : 'border-dashed border-separator-strong',
          open && canOpen && 'border-ink/40 bg-[var(--ink-soft)]',
        )}
      >
        <div className="flex items-center gap-2.5">
          {!compact && <SeamGlyph exit={shape.exit} entry={shape.entry} inked={shape.inked} className="h-6 w-[72px]" />}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className={cn('text-[10px] font-bold tracking-[0.14em] uppercase', shape.inked ? 'text-ink' : 'text-muted')}>
                {label}
              </span>
              {arrival ? <span className="text-[10px] text-vermilion/80">rendered {arrival}</span> : null}
              {from?.showFade ? <span className="text-[10px] text-muted">show change: plain fade out</span> : null}
            </div>
            {metadata}
          </div>
          {canOpen ? (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={open}
              aria-label={`${open ? 'Hide' : 'Show'} transition controls for ${label}`}
              title="Choose how this join is handled"
              className={cn(
                'shrink-0 border px-2 py-1 text-[9px] font-bold tracking-[0.18em] uppercase transition-colors',
                open ? 'border-ink bg-ink text-bg' : 'border-ink/60 text-ink hover:bg-[var(--ink-soft)]',
              )}
            >
              Transition
            </button>
          ) : null}
        </div>
        {drops.length || lapsed ? (
          <ul className="mt-1 text-[10px] text-muted">
            {drops.map(d => <li key={d}>{d}</li>)}
            {lapsed ? <li className="text-vermilion/80">{lapsed}</li> : null}
          </ul>
        ) : null}
        {open && canOpen ? children : null}
      </div>
    </div>
  );
}

/** One choice on a side of a join: its drawing and its word. */
function GestureChip({
  side,
  choice,
  on,
  disabled,
  onPick,
}: {
  side: SeamAskSide;
  choice: SeamChoice;
  on: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const shape = choice === 'dj' || choice === 'normal' ? 'plain' : choice;
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onPick}
      title={choice === 'dj' ? 'Leave this side to the DJ' : choice === 'normal' ? 'A plain crossfade, on purpose' : undefined}
      className={cn(
        'flex min-h-8 items-center gap-1.5 border px-2 py-1 text-[9px] font-bold tracking-[0.14em] uppercase transition-colors disabled:opacity-50 sm:min-h-0',
        on ? 'border-ink bg-ink text-bg [&_svg]:text-bg [&_svg_g]:text-bg' : 'border-ink/40 text-ink hover:bg-[var(--ink-soft)]',
      )}
    >
      {choice === 'dj' ? null : (
        <SeamGlyph
          exit={side === 'exit' ? shape as SeamExitShape : 'plain'}
          entry={side === 'entry' ? shape as SeamEntryShape : 'plain'}
          inked
          only={side}
          className="h-3.5 w-9"
        />
      )}
      {choiceWord(choice)}
    </button>
  );
}
