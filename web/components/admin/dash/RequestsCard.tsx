'use client';

// The request line: what listeners asked and how the DJ answered, newest
// first. The answer is on the row itself (the track that went to air, the DJ's
// reply, or why there was neither), so the list reads without opening anything; a row opens for the
// rest (which route answered, what the DJ understood, what it said back).
// Above the list, a strip of marks, one per request, shows at a glance how the
// line has been going. Wording and sums are in dash/request-row.ts.

import { useState, type ReactNode } from 'react';
import type { StationLocale } from '../../../lib/types';
import { fmtClockMinute } from '../../../lib/format';
import { SkeletonText } from '@/components/ui/skeleton';
import { Card, Pill } from '../ui';
import { ScrollArea } from '../../ui/scroll-area';
import { cn } from '../../../lib/cn';
import type { RequestEntry } from './types';
import { oneLine } from './bits';
import {
  filterRequests,
  fmtRequestWhen,
  fmtTook,
  groupByDay,
  requestHow,
  requestAnswered,
  requestTally,
  type RequestFilter,
} from './request-row';

const FILTERS: { id: RequestFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'answered', label: 'Answered' },
  { id: 'missed', label: 'Missed' },
];

export function RequestsCard({
  requests,
  err,
  tz,
  locale,
  className,
}: {
  requests: RequestEntry[] | null;
  err: string | null;
  tz?: string;
  locale?: StationLocale;
  className?: string;
}) {
  const [filter, setFilter] = useState<RequestFilter>('all');
  // Read once per mount: "Today" only has to be right to the day.
  const [now] = useState(() => Date.now());
  const tally = requestTally(requests ?? []);
  const shown = filterRequests(requests ?? [], filter);
  const count = { all: tally.total, answered: tally.answered, missed: tally.missed };
  const median = fmtTook(tally.medianMs);

  return (
    <Card
      title="Requests"
      sub={
        err
          ? 'unavailable'
          : requests
            ? `${requests.length} recent · what listeners asked + how the DJ answered`
            : 'loading…'
      }
      className={className}
      bodyClass="@container grid content-start gap-3"
    >
      {err ? (
        <div className="text-muted italic">can’t load requests: {err}</div>
      ) : !requests ? (
        <SkeletonText lines={2} />
      ) : requests.length === 0 ? (
        <div className="grid gap-2">
          <div className="h-5 border border-dashed border-separator-strong" aria-hidden="true" />
          <div className="text-muted italic">no requests yet</div>
        </div>
      ) : (
        <>
          <div className="grid gap-2.5 @min-[520px]:grid-cols-[auto_1fr] @min-[520px]:items-end @min-[520px]:gap-5">
            <div className="flex items-end gap-5">
              <Figure n={tally.answered} of={tally.total} label="answered" />
              <Figure n={tally.missed} label="missed" danger={tally.missed > 0} />
              {median ? <Figure n={median} label="median answer" /> : null}
            </div>
            {/* One mark per request, the newest on the left: tall and inked
                for a request that was answered, short and red for one that was not. */}
            <div
              className="flex h-7 items-end gap-px"
              role="img"
              aria-label={`${tally.answered} of ${tally.total} recent requests answered, ${tally.missed} missed`}
            >
              {requests.map((r, i) => (
                <span
                  key={`${r.t ?? ''}:${i}`}
                  className={cn(
                    'min-w-[2px] flex-1',
                    requestAnswered(r) ? 'h-full bg-ink/75' : 'h-[45%] bg-[var(--danger)]',
                  )}
                  title={`${r.requester || 'anon'} · ${oneLine(r.text, 60)}`}
                />
              ))}
            </div>
          </div>

          <div role="group" aria-label="Show requests" className="flex flex-wrap gap-1">
            {FILTERS.map(f => (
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
                  {count[f.id]}
                </span>
              </button>
            ))}
          </div>

          {shown.length === 0 ? (
            <div className="text-muted italic">
              {filter === 'missed' ? 'every recent request was answered' : 'no recent request was answered'}
            </div>
          ) : (
            <ScrollArea className="max-h-[520px]">
              <div className="grid gap-3 pr-2">
                {groupByDay(shown, now, tz).map(group => (
                  <section key={group.label} className="grid gap-1.5">
                    <h3 className="flex items-center gap-2 text-[9px] font-bold tracking-[0.2em] text-muted uppercase">
                      {group.label}
                      <span className="h-px flex-1 bg-separator-strong" />
                      <span className="mono-num font-medium tracking-normal">{group.rows.length}</span>
                    </h3>
                    {/* Two across once the card is wide enough to read both. */}
                    <div className="grid items-start gap-1.5 @min-[900px]:grid-cols-2">
                      {group.rows.map((r, i) => (
                        <RequestRow key={`${r.t ?? ''}:${i}`} r={r} tz={tz} locale={locale} />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </ScrollArea>
          )}
        </>
      )}
    </Card>
  );
}

function Figure({ n, of, label, danger }: { n: ReactNode; of?: number; label: string; danger?: boolean }) {
  return (
    <div className="grid gap-0.5">
      <span className={cn('mono-num text-[22px] leading-none font-bold', danger ? 'text-[var(--danger)]' : 'text-ink')}>
        {n}
        {of != null ? <span className="text-[12px] font-medium text-muted"> / {of}</span> : null}
      </span>
      <span className="text-[9px] tracking-[0.18em] text-muted uppercase">{label}</span>
    </div>
  );
}

// The Likes card (#991) moved to the Library page's Liked mode in #1253.

function RequestRow({ r, tz, locale }: { r: RequestEntry; tz?: string; locale?: StationLocale }) {
  const ok = requestAnswered(r);
  const trace = [
    r.intent && `intent ${r.intent}`,
    r.mood && `mood ${r.mood}`,
    r.scope && `scope ${r.scope}`,
    r.sort && `sort ${r.sort}`,
    r.artist && `artist ${r.artist}`,
    r.genre && `genre ${r.genre}`,
    r.language && `lang ${r.language}`,
  ].filter(Boolean) as string[];
  const how = requestHow(r.path, r.pickSource);
  const took = fmtTook(r.ms);
  const more = !!(how.route || trace.length || r.ack || r.introScript);

  const face = (
    <>
      <span
        className={cn('w-[3px] self-stretch', ok ? 'bg-ink/70' : 'bg-[var(--danger)]')}
        aria-hidden="true"
      />
      <span className="grid min-w-0 gap-1 py-2">
        <span className="min-w-0 text-[12px] break-words">
          <span className="font-bold">{r.requester || 'anon'}</span>
          <span className="text-muted"> asked </span>
          <span className="text-ink">“{oneLine(r.text, 140)}”</span>
        </span>
        <span className="flex min-w-0 items-baseline gap-1.5 text-[12px]">
          <span className={cn('shrink-0 font-bold', ok ? 'text-vermilion' : 'text-[var(--danger)]')} aria-hidden="true">
            {!ok ? '✗' : r.track?.title ? '▶' : '↩'}
          </span>
          {!ok ? (
            <span className="min-w-0 break-words text-[var(--danger)]">{r.message || 'no track'}</span>
          ) : r.track?.title ? (
            <span className="min-w-0 truncate">
              <span className="sr-only">played </span>
              <span className="font-bold text-ink">{r.track.title}</span>
              {r.track.artist ? <span className="text-muted"> — {r.track.artist}</span> : null}
            </span>
          ) : r.ack ? (
            // A question the DJ answered in words: the reply is the answer.
            <span className="min-w-0 truncate text-ink"><span className="sr-only">replied </span>{oneLine(r.ack, 140)}</span>
          ) : (
            <span className="text-muted italic">answered, no track recorded</span>
          )}
        </span>
      </span>
      <span className="grid shrink-0 justify-items-end gap-0.5 py-2 pr-2.5 text-[10px] text-muted">
        <span className="mono-num whitespace-nowrap" title={fmtRequestWhen(r.t, tz, locale) || undefined}>
          {r.t ? fmtClockMinute(r.t, tz, locale) || '—' : '—'}
        </span>
        {took ? <span className="mono-num whitespace-nowrap" title="How long the answer took">{took}</span> : null}
      </span>
    </>
  );

  if (!more) {
    return <div className="grid grid-cols-[auto_1fr_auto] gap-2.5 border border-separator-strong">{face}</div>;
  }

  return (
    <details className="group border border-separator-strong open:border-ink/40">
      <summary className="grid cursor-pointer list-none grid-cols-[auto_1fr_auto] gap-2.5 hover:bg-[var(--overlay)] [&::-webkit-details-marker]:hidden">
        {face}
      </summary>
      <div className="grid gap-2 border-t border-dashed border-separator-strong px-3 py-2.5 text-[12px]">
        {how.route && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Pill tone="accent">{how.route}</Pill>
            {how.detail && <Pill>{how.detail}</Pill>}
          </div>
        )}
        {trace.length > 0 && (
          <div className="caption text-[10px]">{trace.join(' · ')}</div>
        )}
        {r.ack && <RequestField label="ack">{r.ack}</RequestField>}
        {r.introScript && (
          <RequestField label="intro">
            <span className="break-words whitespace-pre-wrap">{r.introScript}</span>
          </RequestField>
        )}
      </div>
    </details>
  );
}

function RequestField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[60px_1fr] items-baseline gap-2">
      <span className="caption text-[9px]">{label}</span>
      <span className="break-words">{children}</span>
    </div>
  );
}
