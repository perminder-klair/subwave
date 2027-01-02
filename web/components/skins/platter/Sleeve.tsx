'use client';

// Platter's sleeve: what the open page leaves out, filed at its right edge as
// the spines of a crate. A press on a spine pulls that side out: the request
// slip, what was just played, or the words of a song whose lyrics aren't timed
// (timed ones are on the groove's wall). It stays mounted, so a half-written
// request survives being put away, and it is inert while it is.

import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { REQUEST_NAME_MAX } from '@/lib/schemas.generated';
import type { StationLocale } from '@/lib/format';
import type { PublicLyricsPayload } from '@/lib/schemas.generated';
import type { QueueEntry } from '@/lib/types';
import { entryTime, turnClock } from '../shared';
import type { RequestSlip } from '../sharedHooks';
import styles from './Platter.module.css';

export type Side = 'ask' | 'played' | 'words';

const SPINES: Array<{ side: Side; label: string; tone: string }> = [
  { side: 'ask', label: 'Ask for a song', tone: 'bg-[var(--accent)] text-[var(--primary-foreground)]' },
  { side: 'played', label: 'Just played', tone: 'bg-ink text-bg' },
  { side: 'words', label: 'Lyrics', tone: 'bg-surface text-ink' },
];

export interface SleeveProps {
  open: Side | null;
  onOpen: (side: Side | null) => void;
  /** Put right away, spines and all: the camera is down in the groove. */
  away: boolean;
  slip: RequestSlip;
  askRef: RefObject<HTMLInputElement | null>;
  djName: string;
  history: QueueEntry[];
  timezone: string | null;
  locale: StationLocale;
  /** Untimed lyrics; null when the song has none to show here. */
  words: PublicLyricsPayload | null;
}

export default function Sleeve({ open, onOpen, away, slip, askRef, djName, history, timezone, locale, words }: SleeveProps) {
  const id = useId();
  const spines = SPINES.filter(s => s.side !== 'words' || words);
  const spineRefs = useRef<Partial<Record<Side, HTMLButtonElement | null>>>({});
  const panelRef = useRef<HTMLDivElement | null>(null);
  // The side last out stays on the panel while it slides away.
  const shown = useRef<Side>('ask');
  if (open) shown.current = open;
  const side: Side = shown.current === 'words' && !words ? 'ask' : shown.current;

  // Focus follows the sleeve out, and back to its spine when it is put away.
  const was = useRef(open);
  useEffect(() => {
    const before = was.current;
    was.current = open;
    if (open && open !== before) {
      if (open === 'ask' && askRef.current) askRef.current.focus({ preventScroll: true });
      else panelRef.current?.focus({ preventScroll: true });
    } else if (!open && before && panelRef.current?.contains(document.activeElement)) {
      spineRefs.current[before]?.focus({ preventScroll: true });
    }
  }, [open, askRef]);

  return (
    <aside
      className={cn(
        'absolute inset-y-0 right-0 z-20 flex w-[min(28rem,100%)]',
        styles.sleeve,
        !open && (away ? styles.sleeveAway : styles.sleeveIn),
      )}
    >
      <div className={cn('flex w-10 flex-none flex-col justify-center gap-1.5 py-16', away && !open && 'invisible')}>
        {spines.map(({ side: s, label, tone }) => (
          <button
            key={s}
            ref={el => { spineRefs.current[s] = el; }}
            type="button"
            aria-expanded={open === s}
            aria-controls={`${id}-panel`}
            onClick={() => onOpen(open === s ? null : s)}
            className={cn(
              'v3-focus flex min-h-24 cursor-pointer items-center justify-center border border-r-0 border-ink px-0 py-4 text-[13px] font-bold whitespace-nowrap',
              styles.spine,
              tone,
              open && styles.spineOut,
            )}
          >
            <span className={styles.spineText}>{label}</span>
          </button>
        ))}
      </div>

      <div
        id={`${id}-panel`}
        ref={panelRef}
        tabIndex={-1}
        inert={!open}
        role="region"
        aria-label={SPINES.find(s => s.side === side)?.label}
        className="flex min-w-0 flex-1 flex-col border-l border-ink bg-bg outline-none"
      >
        <div className="flex flex-none items-center justify-between gap-4 px-6 pt-5 pb-3">
          <h2 className="m-0 font-display text-[26px] leading-tight font-extrabold">
            {side === 'ask' ? `Dear ${djName}` : side === 'played' ? 'Just played' : 'Lyrics'}
          </h2>
          <button
            type="button"
            onClick={() => onOpen(null)}
            aria-label="Put it back"
            className="v3-focus -mr-2 grid size-11 cursor-pointer place-items-center rounded-full border-0 bg-transparent text-muted hover:text-ink"
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>
        {/* The slip is hidden, not unmounted, behind the other sides: what was
            typed, and an answer on its way, are kept. */}
        <div className={cn('px-6 pb-6', side !== 'ask' && 'hidden')}>
          <Slip slip={slip} askRef={askRef} djName={djName} />
        </div>
        {side === 'played' && (
          <Scroll>
            {history.length === 0 && <p className="m-0 text-[15px] text-muted">Nothing has played yet.</p>}
            <ol className="m-0 list-none p-0">
              {history.map((h, i) => (
                <li key={`${entryTime(h) ?? ''}-${h.title ?? i}`} className="flex items-baseline gap-4 border-b border-soft-border py-3 last:border-b-0">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-bold">{h.title ?? 'Unknown song'}</div>
                    {h.artist && <div className="truncate text-[13px] text-muted">{h.artist}</div>}
                  </div>
                  <span className="flex-none text-[13px] text-muted tabular-nums">{turnClock(entryTime(h), timezone, locale)}</span>
                </li>
              ))}
            </ol>
          </Scroll>
        )}
        {side === 'words' && words && (
          <Scroll key={words.songId}>
            <p className="mt-0 mb-4 text-[13px] text-muted">These aren’t timed, so they don’t follow the song.</p>
            {words.lines.map((line, i) =>
              line.text.trim()
                ? <p key={i} className="m-0 text-[17px] leading-relaxed">{line.text}</p>
                : <div key={i} aria-hidden="true" className="h-4" />,
            )}
          </Scroll>
        )}
      </div>
    </aside>
  );
}

function Scroll({ children }: { children: ReactNode }) {
  return <div tabIndex={0} className="v3-focus min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-8">{children}</div>;
}

const FIELD = 'v3-focus w-full border-0 border-b border-ink bg-transparent px-0 py-2 text-[17px] text-ink outline-none placeholder:text-muted';

function Slip({ slip, askRef, djName }: { slip: RequestSlip; askRef: RefObject<HTMLInputElement | null>; djName: string }) {
  if (slip.ack) {
    return (
      <div className="grid justify-items-start gap-4" aria-live="polite">
        <p className="m-0 text-[17px] leading-relaxed">{slip.ack}</p>
        {!slip.closed && (
          <button type="button" onClick={slip.reset} className="v3-focus min-h-11 cursor-pointer border border-ink bg-transparent px-4 text-[14px] font-bold hover:bg-[var(--field)]">
            Ask for another
          </button>
        )}
      </div>
    );
  }
  const ready = !slip.sending && !!slip.text.trim();
  return (
    <form className="grid gap-5" onSubmit={e => { e.preventDefault(); void slip.send(); }}>
      <label className="grid gap-1 text-[13px] text-muted">
        Please play
        <input ref={askRef} value={slip.text} onChange={e => slip.setText(e.target.value)} placeholder="a song, an artist, a feeling" className={FIELD} />
      </label>
      <label className="grid gap-1 text-[13px] text-muted">
        Your name, if you like
        <input value={slip.name} onChange={e => slip.setName(e.target.value)} maxLength={REQUEST_NAME_MAX} className={FIELD} />
      </label>
      <button
        type="submit"
        disabled={!ready}
        className="v3-focus flex min-h-12 cursor-pointer items-center justify-center gap-2 border border-ink bg-ink px-5 text-[15px] font-bold text-bg disabled:cursor-default disabled:opacity-45"
      >
        {slip.sending ? 'Sending…' : <>Send to {djName} <ArrowUpRight className="size-4" aria-hidden="true" /></>}
      </button>
    </form>
  );
}
