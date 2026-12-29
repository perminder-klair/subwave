'use client';

// How much of the library the station can use, and does: the Library page's
// counts (library/LibraryCounts.tsx) at a glance.

import Link from 'next/link';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SkeletonText } from '@/components/ui/skeleton';
import { adminJson, useAdminQuery } from '../../../../lib/admin-query';
import { relTime } from '../../../../lib/format';
import { errorMessage } from '../../../../lib/notify';
import type { Coverage } from '../../LibraryTaggingPanel';
import { coveragePollMs } from '../../library/coverage-poll';
import { libraryKeys } from '../../library/queries';
import { share } from '../../library/share';
import { Card } from '../../ui';
import { Bar, SplitBar } from '../Bar';
import { useDash } from '../DashContext';
import { useNow } from '../useNow';

// The controller counts again when a snapshot is this old and someone asks.
const OLD_MS = 30 * 60_000;

const num = (n: number) => n.toLocaleString('en-GB');

export function LibraryCoverageWidget() {
  const { adminFetch, ready } = useDash();
  useNow(); // keeps "counted 3h ago" honest
  const client = useQueryClient();
  const [opened] = useState(() => ({
    at: Date.now(),
    reads: client.getQueryState(libraryKeys.coverage())?.dataUpdateCount ?? 0,
  }));
  // Read when the Dash opens, never on an idle timer (coverage-poll.ts). An old
  // snapshot is asked for again until the count it set off has landed.
  const { data, error } = useAdminQuery<Coverage>({
    key: libraryKeys.coverage(), adminFetch, enabled: ready,
    refetchInterval: q => coveragePollMs({
      taggerRunning: false,
      data: q.state.data,
      reads: q.state.dataUpdateCount,
      settle: { writeAt: opened.at - OLD_MS, baseline: null, reads: q.state.dataUpdateCount - opened.reads },
    }),
    request: (fetcher, signal) => adminJson<Coverage>(fetcher, '/library/coverage', undefined, signal),
  });
  const o = data?.overview;
  const needs = o?.attention.total ?? 0;

  return (
    <Card
      title="Library"
      foldKey="dash-library"
      sub={o ? `counted ${relTime(o.computedAt)} ago` : 'how much of it is ready'}
      bodyClass="@container"
      right={<Link href="/admin/library" className="caption text-ink no-underline hover:underline">Open →</Link>}
    >
      {error && !data ? (
        <p className="text-muted italic">{errorMessage(error)}</p>
      ) : !o ? (
        data && !('overview' in data) ? <p className="text-muted italic">This station is too old to count its library here.</p> : <SkeletonText lines={4} />
      ) : o.library === 0 ? (
        <p className="text-muted italic">No tracks yet. The first tagging run brings them in.</p>
      ) : (
        <div className="grid gap-x-8 gap-y-4 @min-[560px]:grid-cols-[auto_1fr] @min-[560px]:items-center">
          <div>
            <div className="font-mono text-[34px] leading-none font-bold tabular-nums">{share(o.djReady, o.canAir)}</div>
            <div className="mt-1.5 text-[12px] text-muted">
              DJ-ready: {num(o.djReady)} of the {num(o.canAir)} tracks that can air
            </div>
          </div>
          <div className="grid gap-2">
            <Meter label="Moods tagged" n={o.taggedCanAir} of={o.canAir} />
            <Meter label={`Aired in ${o.aired.windowDays} days`} n={o.aired.recent} of={o.canAir} />
          </div>
          <div className="grid gap-1.5 @min-[560px]:col-span-2">
            <SplitBar
              className="h-2.5 w-full"
              parts={[
                { key: 'air', count: o.canAir, fillClass: 'fill-ink/70' },
                { key: 'never', count: o.blocked.total, fillClass: 'fill-vermilion' },
              ].filter(p => p.count > 0)}
            />
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
              <span><b className="text-ink">{num(o.library)}</b> tracks</span>
              <span><b className="text-ink">{num(o.blocked.total)}</b> never play</span>
              {needs > 0 && <Link href="/admin/library" className="ml-auto font-bold text-vermilion">{num(needs)} need you →</Link>}
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

function Meter({ label, n, of }: { label: string; n: number; of: number }) {
  return (
    <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[12px]">
      <span>{label}</span>
      <span className="font-mono tabular-nums">{share(n, of)}</span>
      <Bar value={of > 0 ? n / of : 0} className="col-span-2 h-1.5 w-full bg-ink/10" />
    </div>
  );
}
