'use client';

// The Booth log: the DJ's session as one running timeline, newest first, read
// off the status poll's `sessionMessages`. Each turn sits on a rail under the
// station's clock and is drawn for what it is (dash/booth-log.ts): a line said
// on air is set as speech, a track played is a marker across the rail, and the
// DJ's working (a pick's reasoning, an event) is small print that opens on a
// press. The filter leaves out lanes, never a show boundary or an operator's
// press.

import { useState } from 'react';
import { fmtClock } from '../../../lib/format';
import {
  eventTurnSummary,
  isCarriedTurn,
  isCutTurn,
  isOperatorTurn,
  isShowBoundary,
  showBoundaryLabel,
  turnKey,
  turnText,
} from '../../../lib/sessionFeed';
import type { SessionTurn, StationLocale } from '../../../lib/types';
import { cn } from '../../../lib/cn';
import { Card } from '../ui';
import { BOOTH_FILTERS, boothCounts, boothRows, quietGap, type BoothFilter, type BoothRow } from './booth-log';

export function BoothLogCard({
  turns,
  tz,
  locale,
}: {
  turns: SessionTurn[];
  tz?: string;
  locale?: StationLocale;
}) {
  const [filter, setFilter] = useState<BoothFilter>('all');
  const counts = boothCounts(turns);
  const rows = boothRows(turns, filter);

  return (
    <Card
      title="Booth log"
      foldKey="dash-booth-log"
      sub={`${turns.length} session turns${tz ? ` · times in ${tz}` : ''}`}
      className="flex min-h-0 flex-col"
      bodyClass="flex flex-1 flex-col min-h-0 gap-2.5"
    >
      {turns.length === 0 ? (
        <div className="text-muted italic">no session turns yet</div>
      ) : (
        <>
          <div role="group" aria-label="Show in the booth log" className="flex flex-wrap gap-1">
            {BOOTH_FILTERS.map(f => (
              <button
                key={f.id}
                type="button"
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
                className={cn(
                  'flex min-h-8 items-baseline gap-1.5 border px-2 py-1 text-[9px] font-bold tracking-[0.16em] uppercase transition-colors sm:min-h-0',
                  filter === f.id ? 'border-ink bg-ink text-bg' : 'border-ink/40 text-ink hover:bg-[var(--ink-soft)]',
                )}
              >
                {f.label}
                <span className={cn('mono-num font-medium tracking-normal', filter === f.id ? 'text-bg/70' : 'text-muted')}>
                  {counts[f.id]}
                </span>
              </button>
            ))}
          </div>
          <div data-dash-fill className="relative min-h-[420px] flex-1 max-sm:min-h-[300px]">
            <div className="absolute inset-0">
              <div className="h-full overflow-y-auto" role="log" aria-live="polite">
                {rows.length === 0 ? (
                  <div className="text-muted italic">nothing of that kind in this session yet</div>
                ) : (
                  <ol className="grid pr-2">
                    {rows.map((row, n) => {
                      const older = rows[n + 1];
                      const gap = older ? quietGap(row.turn, older.turn) : null;
                      return (
                        <li key={turnKey(row.turn, row.i)} className="grid">
                          <BoothTurn row={row} tz={tz} locale={locale} last={!older} />
                          {gap ? (
                            <div className="grid grid-cols-[64px_14px_1fr] gap-x-2">
                              <span />
                              <span className="relative flex justify-center" aria-hidden="true">
                                <span className="absolute inset-y-0 left-1/2 -translate-x-1/2 border-l border-dashed border-ink/35" />
                              </span>
                              <span className="py-1 text-[9px] tracking-[0.16em] text-muted uppercase">{gap} quiet</span>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

function BoothTurn({ row, tz, locale, last }: { row: BoothRow; tz?: string; locale?: StationLocale; last: boolean }) {
  const { turn, lane } = row;
  const [open, setOpen] = useState(false);

  if (isShowBoundary(turn)) {
    return (
      <div className="flex items-center gap-2 py-2">
        <span className="h-px flex-1 bg-ink/50" />
        <span className="text-[9px] font-bold tracking-[0.2em] text-ink uppercase">
          {showBoundaryLabel(turn, at => fmtClock(at, tz, locale))}
        </span>
        <span className="h-px flex-1 bg-ink/50" />
      </div>
    );
  }

  const operator = isOperatorTurn(turn);
  const carried = isCarriedTurn(turn);
  const summary = eventTurnSummary(turn);
  const text = turnText(turn);
  // The DJ's working runs long; it shows two lines until it is pressed.
  const folds = lane === 'working' && !operator && summary == null && text.length > 150;

  return (
    <div className={cn('grid grid-cols-[64px_14px_1fr] gap-x-2', carried && 'opacity-60')}>
      <span className="mono-num pt-[5px] text-right text-[10px] whitespace-nowrap text-muted">
        {fmtClock(turn.t, tz, locale)}
      </span>
      <span className="relative flex justify-center" aria-hidden="true">
        {!last && <span className="absolute top-0 bottom-0 left-1/2 -translate-x-1/2 border-l border-ink/30" />}
        <span className="relative mt-[7px] flex size-3 items-center justify-center bg-[var(--card-bg)]">
          {lane === 'played' ? (
            <span className="size-2 bg-ink" />
          ) : lane === 'said' ? (
            <span className="size-2 rounded-full bg-vermilion" />
          ) : operator ? (
            <span className="size-[7px] rotate-45 border border-vermilion" />
          ) : (
            <span className="size-1 rounded-full bg-muted" />
          )}
        </span>
      </span>
      <div className="min-w-0 pb-2.5">
        {lane === 'played' ? (
          <div className="flex items-baseline gap-2 border-b border-ink/25 pt-[3px] pb-1">
            <span className="min-w-0 flex-1 text-[12px] font-bold break-words text-ink">{text}</span>
            <KindTag kind={turn.kind} />
          </div>
        ) : lane === 'said' ? (
          <div className="border-l-2 border-vermilion bg-[var(--accent-soft)] px-2.5 py-1.5">
            <div className="flex items-baseline gap-2">
              <KindTag kind={turn.kind} accent />
              {isCutTurn(turn) ? <KindTag kind="cut short" /> : null}
            </div>
            <p className="mt-0.5 text-[12.5px] leading-relaxed break-words text-ink">{text}</p>
          </div>
        ) : (
          <div className="pt-[3px]">
            <div className="flex items-baseline gap-2">
              <KindTag kind={turn.kind} accent={operator} />
              {folds ? (
                <button
                  type="button"
                  onClick={() => setOpen(v => !v)}
                  aria-expanded={open}
                  className="text-[9px] tracking-[0.14em] text-muted uppercase underline decoration-dotted underline-offset-2 hover:text-ink"
                >
                  {open ? 'less' : 'more'}
                </button>
              ) : null}
            </div>
            <p className={cn(
              'mt-0.5 text-[11px] leading-relaxed break-words',
              operator ? 'text-ink' : 'text-muted',
              folds && !open && 'line-clamp-2',
            )}>
              {/* A long event folds to its one-line summary; the raw pick
                  prompt never shows here (it lives in the session JSON). */}
              {summary ?? text}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function KindTag({ kind, accent }: { kind?: string; accent?: boolean }) {
  if (!kind) return null;
  return (
    <span className={cn('shrink-0 text-[8px] font-bold tracking-[0.18em] uppercase', accent ? 'text-vermilion' : 'text-muted')}>
      {kind}
    </span>
  );
}
