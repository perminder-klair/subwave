'use client';

import Link from 'next/link';
import { Check, LoaderCircle, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../../lib/cn';
import { relTime } from '../../../lib/format';
import type { DoctorChatAction, DoctorChatCard, DoctorChatTrack } from '../../../lib/schemas.generated';
import { Thumb } from '../library/bits';
import { Btn, Pill } from '../ui';

// What DJ Doc puts on the counter: real station data drawn as cards, and the
// cards that wait for a press.

function Frame({ title, right, children, className }: { title: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('min-w-0 border border-ink bg-[var(--card-bg)]', className)}>
      <header className="flex items-center gap-2 border-b border-[color:var(--separator-strong)] px-3 py-1.5">
        <h4 className="caption min-w-0 flex-1 truncate font-bold text-ink">{title}</h4>
        {right}
      </header>
      <div className="px-3 py-2">{children}</div>
    </section>
  );
}

function TrackLine({ track, strong }: { track: DoctorChatTrack; strong?: boolean }) {
  return (
    <li className="flex min-w-0 items-center gap-2.5 py-1">
      <Thumb track={{ id: track.id, title: track.title, artist: track.artist, album: track.album }} />
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate text-[13px] leading-tight', strong && 'font-bold')}>{track.title}</span>
        <span className="block truncate text-[12px] leading-tight text-muted">{track.artist}</span>
      </span>
      {track.note && <span className="mono-num shrink-0 text-[11px] text-muted">{track.note}</span>}
    </li>
  );
}

export function DataCard({ card }: { card: DoctorChatCard }) {
  if (card.kind === 'tracks') {
    return (
      <Frame title={`Library: ${card.title}`}>
        <ul>{card.tracks.map((t) => <TrackLine key={t.id} track={t} />)}</ul>
      </Frame>
    );
  }
  if (card.kind === 'on-air') {
    return (
      <Frame title={card.show ?? 'On air'} right={card.host && <span className="truncate text-[12px] text-muted">{card.host}</span>}>
        {card.current ? <ul><TrackLine track={card.current} strong /></ul> : <p className="py-1 text-[13px] text-muted">No DJ pick on air right now.</p>}
        {card.upcoming.length > 0 && (
          <>
            <p className="caption mt-1.5 border-t border-dashed border-[color:var(--separator-strong)] pt-1.5 text-muted">Up next</p>
            <ul>{card.upcoming.map((t, i) => <TrackLine key={`${t.id}-${i}`} track={t} />)}</ul>
          </>
        )}
      </Frame>
    );
  }
  if (card.kind === 'picks') {
    return (
      <Frame title="Pick notes">
        <ul className="flex flex-col gap-2 py-0.5">
          {card.picks.map((p) => (
            <li key={`${p.at}-${p.track}`} className="text-[13px] leading-[1.45]">
              <span className="font-bold">{p.track}</span>{' '}
              <span className="text-[11px] text-muted">{relTime(p.at)} ago</span>
              {p.reason && <span className="block text-muted">{p.reason}</span>}
            </li>
          ))}
        </ul>
      </Frame>
    );
  }
  const { counts, findings } = card;
  return (
    <Frame
      title="Station check"
      right={(
        <span className="flex shrink-0 gap-1">
          <Pill tone="ink">{counts.ok} ok</Pill>
          {counts.warn > 0 && <Pill tone="accent">{counts.warn} warn</Pill>}
          {counts.fail > 0 && <Pill tone="solid">{counts.fail} fail</Pill>}
        </span>
      )}
    >
      {findings.length === 0 && <p className="py-1 text-[13px]">Every check passed.</p>}
      <ul className="flex flex-col gap-2 py-0.5">
        {findings.map((f) => (
          <li key={`${f.section}-${f.label}`} className="text-[13px] leading-[1.45]">
            <span className={cn('font-bold', f.status === 'fail' && 'text-[var(--accent)]')}>{f.section}: {f.label}</span>
            {f.detail && <span className="block text-muted">{f.detail}</span>}
          </li>
        ))}
      </ul>
      <Link href="/admin/doctor" className="mt-1.5 inline-block text-[12px] font-bold text-[var(--accent)] no-underline hover:underline">Full report</Link>
    </Frame>
  );
}

const SETTLED: Partial<Record<DoctorChatAction['state'], string>> = {
  done: 'Done', failed: 'Didn’t work', dismissed: 'Not now', expired: 'Out of date',
};

/** A thing DJ Doc can do. It happens when the operator presses it. */
export function ActionCard({ action, busy, disabled, onDecide }: {
  action: DoctorChatAction;
  busy: boolean;
  disabled: boolean;
  onDecide: (decision: 'run' | 'dismiss') => void;
}) {
  const running = busy || action.state === 'running';
  const waiting = action.state === 'proposed' && !running;
  const settled = SETTLED[action.state];
  return (
    <section
      data-doc-look={action.id}
      aria-label={action.title}
      className={cn(
        'min-w-0 border bg-[var(--card-bg)] px-3 py-2.5',
        waiting ? 'border-[var(--accent)] shadow-[3px_3px_0_0_var(--accent)]' : 'border-[color:var(--separator-strong)]',
      )}
    >
      <div className="flex items-start gap-2">
        <h4 className="min-w-0 flex-1 text-[14px] leading-tight font-bold">{action.title}</h4>
        {settled && !running && (
          <span className={cn('inline-flex shrink-0 items-center gap-1 text-[12px]', action.state === 'failed' ? 'text-[var(--accent)]' : 'text-muted')}>
            {action.state === 'done' ? <Check size={13} aria-hidden /> : <X size={13} aria-hidden />}
            {settled}
          </span>
        )}
      </div>
      {(waiting || running) && <p className="mt-1 text-[13px] leading-[1.45] text-muted">{action.detail}</p>}
      {action.changes && (
        <dl className="mt-2 flex flex-col gap-1 text-[13px]">
          {action.changes.map((c) => (
            <div key={c.label} className="flex flex-wrap items-baseline gap-x-2">
              <dt className="text-muted">{c.label}</dt>
              <dd className="mono-num"><s className="text-muted">{c.before}</s> <span aria-hidden>→</span><span className="sr-only">becomes</span> <b>{c.after}</b></dd>
            </div>
          ))}
        </dl>
      )}
      {action.result && !running && <p className="mt-1 text-[13px] leading-[1.45]">{action.result}</p>}
      {waiting && (
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Btn tone="accent" sm disabled={disabled} onClick={() => onDecide('run')}>Do it</Btn>
          <Btn sm disabled={disabled} onClick={() => onDecide('dismiss')}>Not now</Btn>
        </div>
      )}
      {running && (
        <p role="status" className="mt-2 inline-flex items-center gap-1.5 text-[13px]">
          <LoaderCircle size={14} aria-hidden className="animate-spin motion-reduce:animate-none" /> Working on it
        </p>
      )}
    </section>
  );
}
