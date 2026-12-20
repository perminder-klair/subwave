'use client';

// The seams card, drawn as splice tape: the track on air and each one queued
// after it are blocks on a rail, and every JOINT between two blocks is one
// seam, as the controller armed it (GET /dj/seam). A joint carries its drawing
// (dash/SeamGlyph), its label, when it happens, and the operator's transition
// asks on its two sides (POST /dj/seam/ask): the exit of the track before it
// and the entry of the track after. Rules and wording are in dash/seam.ts; the
// controller decides every seam.
//
// A station without the seam read (404) shows no card. An ask is an operator
// command, so it goes imperative through one mutation and a refusal toasts the
// station's own reason (it names the drain's strip code in words).

import { useEffect, useState, type ReactNode } from 'react';
import { useAdminAuth } from '../../../lib/adminAuth';
import { useAdminMutation, useAdminQuery } from '../../../lib/admin-query';
import { notify, errorMessage } from '../../../lib/notify';
import { fmtClockMinute, fmtTime } from '../../../lib/format';
import type { SeamAskSide, SeamItem, SeamRead } from '../../../lib/schemas.generated';
import type { StationLocale } from '../../../lib/types';
import { cn } from '../../../lib/cn';
import { Card } from '../ui';
import { dashKeys, fetchSeam } from './queries';
import { Bar } from './Bar';
import { SeamGlyph } from './SeamGlyph';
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
  onAirProgress,
  seamLabel,
  sideChoices,
  tempoText,
  type JointAsk,
  type SeamChoice,
  type SeamEntryShape,
  type SeamExitShape,
} from './seam';

const ROWS = 4;
const SIDE_WORD: Record<SeamAskSide, string> = { entry: 'In', exit: 'Out' };

type UpcomingRow = SeamRead['upcoming'][number];

export function SeamCard({ tz, locale }: { tz?: string; locale?: StationLocale }) {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const ready = hydrated && !needsAuth;
  const [busy, setBusy] = useState<string | null>(null);
  // The joint whose asks are open. Null follows the first joint that takes one.
  const [openJoint, setOpenJoint] = useState<number | 'none' | null>(null);
  // The browser's clock, ticking, for the countdown and the on-air block.
  const [clock, setClock] = useState(() => Date.now());

  const seamQuery = useAdminQuery<SeamRead | null>({
    key: dashKeys.seam(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 3_000,
    request: fetchSeam,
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

  const read = seamQuery.data;
  if (!read) return null;

  const ask = async (row: SeamItem, side: SeamAskSide, choice: SeamChoice) => {
    if (!row.id) return;
    const key = `${row.id}:${side}`;
    setBusy(key);
    try {
      await askMutation.mutateAsync(askBody(row.id, side, choice));
      notify.ok(choice === 'dj'
        ? `${SIDE_WORD[side].toLowerCase()} of ${row.title || 'track'}: back to the DJ`
        : `${SIDE_WORD[side].toLowerCase()} of ${row.title || 'track'}: ${choiceWord(choice).toLowerCase()}`);
    } catch (e) {
      notify.err(`transition: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  // The station's now: when it answered, plus the time since that answer landed.
  const now = read.asOf + Math.max(0, clock - seamQuery.dataUpdatedAt);
  const current = read.current;
  const rows = read.upcoming.slice(0, ROWS);
  const more = read.upcoming.length - rows.length;
  const progress = onAirProgress(current, now);
  const fadeLeft = read.fade
    ? Math.max(0, Math.ceil((read.fade.startedAt + read.fade.durationSec * 1000 - now) / 1000))
    : null;

  // One joint per shown row, and one more out of the last of them when it
  // still takes an exit ask.
  const tailAsks = rows.length ? jointAsks({ ...read, upcoming: rows }, rows.length) : [];
  const joints = rows.map((_, i) => jointAsks(read, i));
  const firstOpen = [...joints, tailAsks].findIndex(a => a.length > 0);
  const shownOpen = openJoint === 'none' ? -1 : openJoint ?? firstOpen;
  const askable = joints.filter(a => a.length).length + (tailAsks.length ? 1 : 0);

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
                  disabled={busy === `${row.id}:${side}`}
                  onPick={() => { if (value !== choice) void ask(row, side, choice); }}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <Card
      title="Seams"
      sub="how each track joins the next"
      right={askable > 0 ? (
        <span className="text-[9px] font-bold tracking-[0.18em] text-muted uppercase">
          {askable === 1 ? '1 join still open' : `${askable} joins still open`}
        </span>
      ) : undefined}
      bodyClass="@container px-3.5 py-3"
    >
      <ol className="grid">
        {/* On air: the tape that is running, played out toward its join. */}
        <li className="grid grid-cols-[18px_1fr] gap-x-2.5">
          <Rail node={<span className={cn('size-2.5 rounded-full bg-vermilion', current && 'motion-safe:animate-pulse')} />} last={rows.length === 0} />
          <div className="min-w-0 pb-1">
            {current ? (
              <>
                <div className="flex items-baseline gap-2">
                  <span className="shrink-0 text-[9px] font-bold tracking-[0.2em] text-vermilion uppercase">On air</span>
                  <span className="min-w-0 flex-1 truncate text-[12px]">
                    <span className="font-bold text-ink">{current.title || '—'}</span>
                    {current.artist ? <span className="text-muted"> — {current.artist}</span> : null}
                  </span>
                  <TrackFacts item={current} />
                </div>
                <div
                  className="relative mt-1.5 border border-ink/50"
                  title={progress == null ? undefined : 'How far the track on air is toward its join'}
                >
                  <Bar value={progress ?? 0} className="h-[4px] w-full" fillClass="fill-ink/70" />
                  {read.fade && <span className="absolute inset-0 bg-vermilion/60 motion-safe:animate-pulse" />}
                </div>
                <div className="mt-1 flex flex-wrap gap-x-2 text-[10px] text-muted">
                  {current.seamIn.label ? <span>came in on <span className="text-ink">{current.seamIn.label}</span></span> : null}
                  {read.fade ? (
                    <span className="font-bold tracking-[0.14em] text-vermilion uppercase">
                      Fading out{fadeLeft ? ` · ${fadeLeft} s left` : ''}
                    </span>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="text-[11px] text-muted italic">nothing on air</div>
            )}
          </div>
        </li>

        {rows.length === 0 ? (
          <li className="grid grid-cols-[18px_1fr] gap-x-2.5">
            <Rail node={<span className="size-2 border border-dashed border-muted" />} last dashed />
            <div className="pt-2 text-[11px] text-muted italic">nothing queued: the fallback playlist follows</div>
          </li>
        ) : rows.map((row, i) => {
          const from = i === 0 ? current : rows[i - 1]!;
          return (
            <li key={`${row.id ?? ''}:${i}`} className="grid">
              <Joint
                read={read}
                from={from}
                to={row}
                asks={joints[i]!}
                open={shownOpen === i}
                onToggle={() => setOpenJoint(shownOpen === i ? 'none' : i)}
                when={row.airsAt}
                countdown={i === 0 ? countdownText(row.airsAt, now) : null}
                tz={tz}
                locale={locale}
              >
                {asksFor(joints[i]!)}
              </Joint>
              <div className="grid grid-cols-[18px_1fr] gap-x-2.5">
                <Rail
                  node={<span className={cn('size-2', row.sent ? 'bg-ink' : 'border border-ink/50')} />}
                  last={i === rows.length - 1 && tailAsks.length === 0 && more <= 0}
                  dashed={!row.sent}
                />
                <div className="flex min-w-0 items-baseline gap-2 py-1">
                  <span className="mono-num shrink-0 text-[10px] text-muted">{(i + 1).toString().padStart(2, '0')}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px]">
                    <span className="text-ink">{row.title || '—'}</span>
                    {row.artist ? <span className="text-muted"> — {row.artist}</span> : null}
                  </span>
                  <TrackFacts item={row} />
                  <span
                    className={cn('shrink-0 text-[8px] font-bold tracking-[0.14em] uppercase', row.sent ? 'text-ink/70' : 'text-muted')}
                    title={row.sent ? 'Handed to the mixer: its join in is settled' : 'Not handed over yet: its joins can still change'}
                  >
                    {row.sent ? 'sent' : 'held'}
                  </span>
                </div>
              </div>
            </li>
          );
        })}

        {rows.length > 0 && tailAsks.length > 0 ? (
          <li className="grid">
            <Joint
              read={read}
              from={rows[rows.length - 1]!}
              to={null}
              asks={tailAsks}
              open={shownOpen === rows.length}
              onToggle={() => setOpenJoint(shownOpen === rows.length ? 'none' : rows.length)}
              tz={tz}
              locale={locale}
              last={more <= 0}
            >
              {asksFor(tailAsks)}
            </Joint>
          </li>
        ) : null}

        {more > 0 ? (
          <li className="grid grid-cols-[18px_1fr] gap-x-2.5">
            <Rail node={<span className="size-1 rounded-full bg-muted" />} last dashed />
            <div className="py-1 text-[10px] text-muted">{more} more queued behind these</div>
          </li>
        ) : null}
      </ol>
    </Card>
  );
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
      <span className="relative mt-[7px] flex size-3 items-center justify-center bg-[var(--card-bg)]">{node}</span>
    </div>
  );
}

/** Tempo, key and length, where the station measured them. */
function TrackFacts({ item }: { item: SeamItem }) {
  const facts = [
    item.bpm ? `${Math.round(item.bpm)}` : null,
    item.musicalKey || null,
    item.durationSec ? fmtTime(item.durationSec) : null,
  ].filter(Boolean);
  if (!facts.length) return null;
  return (
    <span
      className="mono-num hidden shrink-0 text-[10px] whitespace-nowrap text-muted @min-[420px]:inline"
      title="Tempo (BPM) · key · playable length"
    >
      {facts.join(' · ')}
    </span>
  );
}

function Joint({
  read,
  from,
  to,
  asks,
  open,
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
  return (
    <div className="grid grid-cols-[18px_1fr] gap-x-2.5">
      <Rail
        node={<span className={cn('size-[7px] rotate-45 border', shape.inked ? 'border-ink bg-ink' : 'border-dashed border-ink/50')} />}
        last={last}
        dashed={!shape.inked}
      />
      <div
        className={cn(
          'my-1 min-w-0 border px-2.5 py-1.5',
          shape.inked ? 'border-separator-strong' : 'border-dashed border-separator-strong',
          open && asks.length > 0 && 'border-ink/40 bg-[var(--ink-soft)]',
        )}
      >
        <div className="flex items-center gap-2.5">
          <SeamGlyph exit={shape.exit} entry={shape.entry} inked={shape.inked} className="h-6 w-[72px]" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className={cn('text-[10px] font-bold tracking-[0.14em] uppercase', shape.inked ? 'text-ink' : 'text-muted')}>
                {label}
              </span>
              {to?.stemSeam ? <span className="text-[10px] text-vermilion/80">rendered stem transition</span> : null}
              {from?.showFade ? <span className="text-[10px] text-muted">show change: plain fade out</span> : null}
            </div>
            <div className="mono-num flex flex-wrap gap-x-2 text-[10px] text-muted">
              {countdown ? (
                <span className="text-ink" title="Until the fade in starts, by the station's forecast">in {countdown}</span>
              ) : null}
              {when ? <span title="Forecast start of the fade in">{fmtClockMinute(when, tz, locale)}</span> : null}
              {cross != null ? <span title="How long the two tracks overlap">{Number(cross.toFixed(1))} s cross</span> : null}
              {tempo ? <span>{tempo}</span> : null}
              {who ? <span>{who}</span> : null}
            </div>
          </div>
          {asks.length > 0 ? (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={open}
              className={cn(
                'shrink-0 border px-2 py-1 text-[9px] font-bold tracking-[0.18em] uppercase transition-colors',
                open ? 'border-ink bg-ink text-bg' : 'border-ink/60 text-ink hover:bg-[var(--ink-soft)]',
              )}
            >
              Shape
            </button>
          ) : null}
        </div>
        {drops.length || lapsed ? (
          <ul className="mt-1 text-[10px] text-muted">
            {drops.map(d => <li key={d}>{d}</li>)}
            {lapsed ? <li className="text-vermilion/80">{lapsed}</li> : null}
          </ul>
        ) : null}
        {open && asks.length > 0 ? children : null}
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
