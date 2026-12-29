'use client';

// The last check's verdict and what it found. The check itself is run on DJ
// Doc's page: it takes a while and wants its own room.

import Link from 'next/link';
import { useEffect } from 'react';
import { SkeletonText } from '@/components/ui/skeleton';
import { relTime } from '../../../../lib/format';
import { cn } from '../../../../lib/cn';
import { errorMessage } from '../../../../lib/notify';
import { countsOverall } from '../../doctor-mood';
import { useDoctorLastQuery, useDoctorSummaryQuery, type DoctorFinding } from '../../doctor-queries';
import { Card } from '../../ui';
import { SplitBar } from '../Bar';
import { useDash } from '../DashContext';
import { useNow } from '../useNow';

const MOST = 6;
const VERDICT = { healthy: 'All clear', attention: 'Worth a look', critical: 'Needs fixing' } as const;

export function DoctorWidget() {
  const { adminFetch, ready } = useDash();
  useNow(); // keeps "checked 3h ago" honest
  // The top bar polls the summary; the findings are read again when it moves.
  const { data: summary } = useDoctorSummaryQuery(adminFetch, ready);
  const { data: last, error, refetch } = useDoctorLastQuery(adminFetch, ready);
  const stamp = summary && JSON.stringify([summary.t, summary.counts]);
  const held = last && JSON.stringify([last.report?.t ?? null, last.report?.counts ?? null]);
  const behind = !!stamp && !!held && stamp !== held;
  useEffect(() => {
    if (behind) void refetch();
    // Once for each summary: a report that still differs is not asked for again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, behind]);

  const report = last?.report ?? null;
  const counts = report?.counts;
  const of = (status: DoctorFinding['status']) => (report?.sections ?? []).flatMap(s => s.findings
    .filter(f => f.status === status && !f.dismissed)
    .map(f => ({ ...f, section: s.name })));
  const findings = [...of('fail'), ...of('warn')];
  const overall = counts && countsOverall(counts);

  return (
    <Card
      title="Doctor"
      foldKey="dash-doctor"
      sub={report ? `checked ${relTime(report.t)} ago` : 'the station’s health'}
      bodyClass="@container grid content-start gap-3"
      right={<Link href="/admin/doctor?run=1" className="caption text-ink no-underline hover:underline">Run a check →</Link>}
    >
      {error && !last ? (
        <p className="text-muted italic">{errorMessage(error)}</p>
      ) : !last ? (
        <SkeletonText lines={3} />
      ) : !counts || !overall ? (
        <p className="text-muted italic">No check has run yet.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <span className={cn('text-[22px] leading-tight font-extrabold tracking-[-0.02em]', overall === 'critical' && 'text-vermilion')}>
              {VERDICT[overall]}
            </span>
            <span className="text-[11px] text-muted">
              {[
                counts.fail > 0 && `${counts.fail} failing`,
                counts.warn > 0 && `${counts.warn} ${counts.warn === 1 ? 'warning' : 'warnings'}`,
                `${counts.ok} fine`,
              ].filter(Boolean).join(' · ')}
            </span>
          </div>
          <SplitBar
            className="h-2.5 w-full"
            parts={[
              { key: 'fail', count: counts.fail, fillClass: 'fill-vermilion' },
              { key: 'warn', count: counts.warn, fillClass: 'fill-ink/70' },
              { key: 'ok', count: counts.ok, fillClass: 'fill-ink/20' },
            ].filter(p => p.count > 0)}
          />
          {findings.length > 0 && (
            <ul className="m-0 grid list-none gap-x-6 gap-y-2 p-0 @min-[640px]:grid-cols-2">
              {findings.slice(0, MOST).map(f => (
                <li key={`${f.section}/${f.label}/${f.detail}`} className="grid min-w-0 grid-cols-[auto_1fr] gap-x-2">
                  <span aria-hidden className={cn('mt-[7px] size-1.5', f.status === 'fail' ? 'bg-vermilion' : 'border border-ink')} />
                  <span className="min-w-0">
                    <b className="text-[13px]">{f.label}</b>
                    <span className="sr-only">, {f.status === 'fail' ? 'failing' : 'warning'}</span>
                    {f.detail && <span className="line-clamp-2 text-[12px] text-muted" title={f.detail}>{f.detail}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Link href="/admin/doctor" className="caption justify-self-start text-ink no-underline hover:underline">
            {findings.length > MOST ? `${findings.length - MOST} more in the report →` : 'The whole report →'}
          </Link>
        </>
      )}
    </Card>
  );
}
