'use client';

// The Listeners card: who is tuned in right now, from Icecast's own
// per-connection feed (the Dash polls it every 10 s). On top, the room counted
// three ways (dash/listeners.ts): where from, on what, on which mount, each a
// bar cut in proportion. Below, one row per listener, the longest stay first
// by default, with the stay drawn as a bar against the longest in the room.
// IPs stay masked until the operator asks. The breakpoints are sized for the
// Dash's 1.45:1 row: Mount shows from 500 px inside the card, which the narrower
// half reaches at 1440 px with the sidebar collapsed. The IP takes the width the
// other columns leave and is cut with an ellipsis, whole on hover; under 360 px (a
// phone) nothing is left for it, so the table scrolls sideways instead.

import { useState } from 'react';
import { clientLabel, fmtConnected } from '../../../lib/clientLabel';
import { SkeletonText } from '@/components/ui/skeleton';
import { cn } from '../../../lib/cn';
import { Card, Btn, Pill } from '../ui';
import { ScrollArea, ScrollBar } from '../../ui/scroll-area';
import { Bar, SplitBar } from './Bar';
import { SortableTh } from './bits';
import { byCountry, byDevice, byMount, longestSeconds, stayShare, type TallyPart } from './listeners';
import type { ConnectionsState, SortState } from './types';
import {
  countryFlag,
  countryName,
  countryTitle,
  geoipHint,
  maskIp,
  sortConnections,
  trustedProxyHint,
} from './types';

// Header cells. `sticky top-0` resolves against the ScrollArea viewport, and
// the opaque bar fill stops rows showing through. The rule is an inset shadow,
// not `border-b`: under border-collapse the border belongs to the table, so it
// would stay behind while the cell scrolls away.
const STICKY_TH =
  'sticky top-0 z-[1] bg-bar shadow-[inset_0_-1px_0_var(--separator-strong)]';

// A tally's parts step down in ink so neighbours stay apart without a colour
// per part; the largest takes the accent.
const PART_FILL = ['fill-vermilion', 'fill-ink/80', 'fill-ink/55', 'fill-ink/35', 'fill-ink/20'];
const PART_DOT = ['bg-vermilion', 'bg-ink/80', 'bg-ink/55', 'bg-ink/35', 'bg-ink/20'];
const PART_MAX = 5;

export function ListenersCard({
  conns,
  err,
  className,
}: {
  conns: ConnectionsState | null;
  err: string | null;
  className?: string;
}) {
  // Longest-connected first by default.
  const [sort, setSort] = useState<SortState>({ key: 'connectedSeconds', dir: 'desc' });
  const [revealIps, setRevealIps] = useState(false);
  const rows = conns?.connections ?? [];
  const proxyHint = trustedProxyHint(conns?.trustedProxies);
  const countryHint = geoipHint(conns?.geoip, conns?.connections);
  const longest = longestSeconds(rows);

  return (
    <Card
      title="Listeners"
      foldKey="dash-listeners"
      sub={conns ? `${conns.count} connected` : 'live connections'}
      className={className}
      bodyClass="@container grid content-start gap-3"
      right={
        err ? (
          <Pill>unavailable</Pill>
        ) : rows.length > 0 ? (
          <Btn sm onClick={() => setRevealIps(v => !v)}>
            {revealIps ? 'Hide IPs' : 'Show IPs'}
          </Btn>
        ) : null
      }
    >
      {!err && conns && proxyHint ? (
        <div className="border-l-2 border-separator-strong pl-2 text-[11px] text-muted">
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
      {!err && conns && countryHint ? (
        <div className="border-l-2 border-separator-strong pl-2 text-[11px] text-muted">
          {countryHint}
        </div>
      ) : null}
      {err ? (
        <div className="text-muted italic">can’t reach Icecast admin: {err}</div>
      ) : !conns ? (
        <SkeletonText lines={2} />
      ) : rows.length === 0 ? (
        <div className="grid gap-2">
          {/* Construction lines: the room is there, nobody is in it. */}
          <div className="h-2.5 border border-dashed border-separator-strong" aria-hidden="true" />
          <div className="text-muted italic">nobody listening right now</div>
        </div>
      ) : (
        <>
          <div className="grid gap-3 @min-[400px]:grid-cols-3 @min-[400px]:gap-5">
            <Tally
              label="Where"
              parts={byCountry(rows)}
              name={key => (key === '—' ? 'unknown' : `${countryFlag(key)} ${key}`.trim())}
              title={key => (key === '—' ? 'No country known' : countryName(key))}
            />
            <Tally label="On what" parts={byDevice(rows)} />
            <Tally label="Mount" parts={byMount(rows)} />
          </div>

          {/* Capped like the other admin lists so a busy station's connection
              list scrolls inside the card. */}
          <ScrollArea className="max-h-[360px]">
            <table className="w-full text-[12px]">
              <thead>
                <tr className="text-left text-[9px] tracking-[0.2em] text-muted uppercase">
                  <SortableTh label="Connected" col="connectedSeconds" sort={sort} onSort={setSort} className={STICKY_TH + ' w-[32%] pr-3'} />
                  <SortableTh label="Client" col="client" sort={sort} onSort={setSort} className={STICKY_TH + ' pr-3'} />
                  <SortableTh label="Country" col="country" sort={sort} onSort={setSort} className={STICKY_TH + ' pr-3'} />
                  <SortableTh label="Mount" col="mount" sort={sort} onSort={setSort} className={STICKY_TH + ' hidden pr-3 @min-[500px]:table-cell'} />
                  <SortableTh label="IP" col="ip" sort={sort} onSort={setSort} className={STICKY_TH + ' @min-[360px]:w-full'} />
                </tr>
              </thead>
              <tbody>
                {sortConnections(rows, sort).map((c, i) => (
                  <tr
                    key={`${c.ip}:${c.mount}:${i}`}
                    // The sticky header already draws a solid rule.
                    className="border-t border-dashed border-separator-strong first:border-t-0"
                  >
                    <td className="py-1.5 pr-3">
                      <div className="flex items-center gap-2">
                        <span className="mono-num w-[52px] shrink-0 whitespace-nowrap">{fmtConnected(c.connectedSeconds)}</span>
                        <Bar
                          value={stayShare(c.connectedSeconds, longest)}
                          className="h-[5px] min-w-6 flex-1 bg-[var(--ink-soft)]"
                          fillClass={c.connectedSeconds >= longest ? 'fill-vermilion' : 'fill-ink/60'}
                        />
                      </div>
                    </td>
                    <td className="max-w-[140px] truncate py-1.5 pr-3 @min-[560px]:max-w-[300px]" title={c.userAgent}>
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
                    <td className="hidden py-1.5 pr-3 whitespace-nowrap text-muted @min-[500px]:table-cell">
                      {c.mount}
                    </td>
                    <td
                      className="py-1.5 font-mono whitespace-nowrap text-muted @min-[360px]:max-w-0 @min-[360px]:truncate"
                      title={revealIps ? c.ip || undefined : `${maskIp(c.ip)} (masked: press Show IPs)`}
                    >
                      {revealIps ? c.ip || '—' : maskIp(c.ip)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ScrollBar orientation="horizontal" />
          </ScrollArea>
        </>
      )}
    </Card>
  );
}

/** One way of counting the room: a bar cut in proportion, and its parts named. */
function Tally({
  label,
  parts,
  name = key => key,
  title,
}: {
  label: string;
  parts: TallyPart[];
  name?: (key: string) => string;
  title?: (key: string) => string;
}) {
  // Past the fifth part the rest are gathered, so the bar stays readable.
  const head = parts.slice(0, PART_MAX - (parts.length > PART_MAX ? 1 : 0));
  const rest = parts.slice(head.length);
  const shown = rest.length
    ? [...head, { key: `${rest.length} more`, count: rest.reduce((n, p) => n + p.count, 0), share: rest.reduce((n, p) => n + p.share, 0) }]
    : head;
  return (
    <div className="grid content-start gap-1.5">
      <span className="text-[9px] font-bold tracking-[0.2em] text-muted uppercase">{label}</span>
      <SplitBar
        className="h-2.5 w-full"
        parts={shown.map((p, i) => ({ key: p.key, count: p.count, fillClass: PART_FILL[i] ?? PART_FILL[PART_FILL.length - 1]! }))}
      />
      <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
        {shown.map((p, i) => (
          <li key={p.key} className="flex items-baseline gap-1.5" title={i < head.length ? title?.(p.key) : undefined}>
            <span className={cn('size-1.5 shrink-0 self-center', PART_DOT[i] ?? PART_DOT[PART_DOT.length - 1])} aria-hidden="true" />
            <span className="text-ink">{i < head.length ? name(p.key) : p.key}</span>
            <span className="mono-num text-muted">{p.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
