'use client';

// Today's programme: the station's day as a strip with the hour on it, then
// what is on and what follows. A takeover shows over the show it stands in for.

import Link from 'next/link';
import { SkeletonText } from '@/components/ui/skeleton';
import { useAdminQuery } from '../../../../lib/admin-query';
import { cn } from '../../../../lib/cn';
import { fmtClockMinute, zonedDayHour } from '../../../../lib/format';
import { errorMessage } from '../../../../lib/notify';
import { shownHour, stationHourInstant } from '../../../../lib/scheduleClock';
import { SCHEDULE_HOURS, takeoverShowId } from '../../../../lib/schemas.generated';
import { ColorChip } from '../../schedule/bits';
import { dayBlocks, dayName, showColorAt } from '../../schedule/lib';
import { Card, Pill } from '../../ui';
import { useDash } from '../DashContext';
import { dashKeys, fetchTakeover, type TakeoverData } from '../queries';
import { hoursInto, programmeFrom } from '../today';
import { useNow } from '../useNow';

export function ScheduleTodayWidget() {
  const { adminFetch, ready, status, tz, locale } = useDash();
  const now = useNow();
  // The read the Takeover card shares, so a takeover shows here as it starts.
  const { data, error } = useAdminQuery<TakeoverData>({
    key: dashKeys.takeover(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 30_000,
    request: fetchTakeover,
  });

  const zone = tz ?? null;
  const { dow, hour } = zonedDayHour(now, zone);
  const week = data?.week;
  const nameOf = (id: string | null) => data?.shows.find(s => s.id === id)?.name ?? 'Default programming';
  const colorOf = (id: string | null) => {
    const i = data?.shows.findIndex(s => s.id === id) ?? -1;
    return i >= 0 ? showColorAt(i) : null;
  };
  const time = (day: number, h: number) => shownHour(now, zone, zone, day, dow, h, locale);
  const pin = data?.override && data.override.expiresAt > now.getTime() ? data.override : null;

  return (
    <Card
      title="Today"
      foldKey="dash-today"
      sub={dayName(dow)}
      bodyClass="@container grid content-start gap-3"
      right={<Link href="/admin/shows/schedule" className="caption text-ink no-underline hover:underline">The week →</Link>}
    >
      {error && !week ? (
        <p className="text-muted italic">{errorMessage(error)}</p>
      ) : !week || !status ? (
        <SkeletonText lines={4} />
      ) : (
        <>
          <div>
            <svg viewBox="0 0 240 26" preserveAspectRatio="none" aria-hidden="true" className="block h-7 w-full">
              {dayBlocks(week, dow).map(b => (
                <rect
                  key={b.start}
                  x={b.start * 10}
                  y="4"
                  width={b.span * 10 - 0.8}
                  height="18"
                  fill={colorOf(b.showId) ?? 'var(--ink)'}
                  opacity={colorOf(b.showId) ? 1 : 0.1}
                />
              ))}
              <rect x={hoursInto(now, stationHourInstant(now, zone, 0, 0)) * 10 - 0.6} y="0" width="1.2" height="26" className="fill-vermilion" />
            </svg>
            <div aria-hidden className="mt-1 flex justify-between font-mono text-[9px] text-muted">
              {[0, 6, 12, 18, SCHEDULE_HOURS].map(h => <span key={h}>{String(h).padStart(2, '0')}</span>)}
            </div>
          </div>
          {pin && (
            <p className="flex flex-wrap items-center gap-2 border border-vermilion px-2.5 py-1.5 text-[13px]">
              <Pill tone="accent">Takeover</Pill>
              <b className="min-w-0 truncate">{nameOf(takeoverShowId(pin))}</b>
              <span className="ml-auto font-mono text-[11px] text-muted">until {fmtClockMinute(pin.expiresAt, zone, locale)}</span>
            </p>
          )}
          <ol className="m-0 grid list-none gap-x-8 p-0 @min-[760px]:grid-cols-2">
            {programmeFrom(week, dow, hour).map(row => {
              const host = row.showId && data?.hosts[row.showId];
              return (
                <li
                  key={`${row.day}-${row.start}`}
                  aria-current={row.now ? 'time' : undefined}
                  className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2.5 border-b border-dashed border-separator-strong py-1.5 text-[13px]"
                >
                  <ColorChip color={colorOf(row.showId)} />
                  <span className="min-w-0 truncate">
                    <span className={cn(row.now && !pin && 'font-bold', !row.showId && 'text-muted italic')}>{nameOf(row.showId)}</span>
                    {host && <span className="text-muted"> · {host}</span>}
                  </span>
                  <span className={cn('font-mono text-[11px] tabular-nums', row.now ? 'text-ink' : 'text-muted')}>
                    {row.now ? `until ${time(row.endDay, row.end)}` : time(row.day, row.start)}
                  </span>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </Card>
  );
}
