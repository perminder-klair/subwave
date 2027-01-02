'use client';

// The words SW-9's window can carry in place of a full-height screen: the
// song's lyrics, when the fader is on that stop, and the DJ's line while they
// are on the mic, whatever stop it is on.

import { memo, useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/cn';
import { activeLyricLineIndex, lyricMoment, useLyricClock, type TrackLyrics } from '../lyrics';
import { speechMs } from '../shared';
import { useSkinCalm } from '../sharedHooks';
import { speechPageAt, speechPages } from './display';
import styles from './Unit.module.css';

const TICK_MS = 250;

/** Screenfuls of up to four lines at the desk's type size, three at the phone's. */
const PAGE_CHARS = { desk: 100, phone: 66 };

const BIG = 'text-[clamp(22px,2.6vw,42px)] leading-[1.12]';
const BIG_PHONE = 'text-[20px] leading-[1.15]';

/** The DJ's line, a screenful at a time. Mount it keyed on the line: its
 *  clock starts when it does, at the moment the line becomes audible. */
export const OnMic = memo(function OnMic({ text, djName, phone }: { text: string; djName: string; phone?: boolean }) {
  const pages = useMemo(() => speechPages(text, phone ? PAGE_CHARS.phone : PAGE_CHARS.desk), [text, phone]);
  const [startedAt] = useState(() => Date.now());
  const [at, setAt] = useState(0);
  useEffect(() => {
    const id = window.setInterval(
      () => setAt(speechPageAt(pages, (Date.now() - startedAt) / speechMs(text))),
      TICK_MS,
    );
    return () => window.clearInterval(id);
  }, [pages, text, startedAt]);

  return (
    <section aria-label="The DJ is on the mic" className={cn('flex min-h-0 flex-1 flex-col', phone ? 'gap-1.5' : 'gap-3')}>
      <div className="flex flex-none items-center gap-2 font-mono text-[9px] font-bold tracking-[0.24em] text-[var(--accent)] uppercase">
        <span className={cn(styles.lamp, styles.lampLive, 'size-2 flex-none')} aria-hidden="true" />
        <span className="truncate">on the mic · {djName}</span>
      </div>
      <p key={at} className={cn(styles.doto, styles.wordsIn, 'm-0 line-clamp-5 text-balance text-[#f4f0e6] uppercase', phone ? BIG_PHONE : BIG)}>
        {pages[at]}
      </p>
    </section>
  );
});

function Sung({ text, lit }: { text: string; lit: number }) {
  return (
    <>
      {text.split(/\s+/).map((word, i) => (
        <span key={i} className={i < lit ? styles.wordLit : styles.wordDim}>{word}{' '}</span>
      ))}
    </>
  );
}

/** The song's lines. Synced ones light a word at a time between the line just
 *  sung and the one coming; through a break the last line stays up, dimmed.
 *  Untimed ones are a column to scroll by hand. */
export const UnitLyrics = memo(function UnitLyrics({ track, trackStartedAt, phone }: {
  track: TrackLyrics;
  trackStartedAt: number | null;
  phone?: boolean;
}) {
  const calm = useSkinCalm();
  const positionMs = useLyricClock(track, trackStartedAt, TICK_MS);
  const { lyrics } = track;
  if (!lyrics) return null;

  if (!lyrics.synced) {
    return (
      <section
        key={lyrics.songId}
        aria-label="Lyrics"
        tabIndex={0}
        className={cn(
          styles.doto, styles.wordsScroll,
          'v3-focus min-h-0 flex-1 overflow-y-auto overscroll-contain text-[#cfc9bb] uppercase',
          phone ? 'text-[15px] leading-[1.35]' : 'text-[clamp(16px,1.6vw,26px)] leading-[1.35]',
        )}
      >
        {lyrics.lines.map((line, i) =>
          line.text.trim()
            ? <p key={i} className="m-0">{line.text}</p>
            : <div key={i} aria-hidden="true" className="h-[0.8em]" />)}
      </section>
    );
  }

  const moment = lyricMoment(lyrics, positionMs);
  // The clock already carries both corrections, so this asks with none.
  const at = activeLyricLineIndex(lyrics, positionMs, 0);
  const line = (i: number) => lyrics.lines[i]?.text.trim() ?? '';
  const text = line(at);
  const words = text.split(/\s+/).length;
  const lit = at !== moment.current ? 0 : calm ? words : Math.max(1, Math.ceil(moment.progress * words));
  const small = cn('m-0 truncate text-[#8a8478]', phone ? 'text-[13px] leading-[1.3]' : 'text-[clamp(15px,1.5vw,24px)] leading-[1.25]');

  return (
    <section
      aria-label="Lyrics"
      className={cn(styles.doto, 'flex min-h-0 flex-1 flex-col uppercase', phone ? 'gap-1' : 'justify-center gap-[0.9em]')}
    >
      {!phone && <p aria-hidden="true" className={small}>{line(at - 1) || '\u00a0'}</p>}
      <p key={`${lyrics.songId}:${at}`} className={cn(styles.wordsIn, 'm-0', phone ? cn('line-clamp-2', BIG_PHONE) : cn('line-clamp-3 min-h-[1.12em]', BIG))}>
        {text ? <Sung text={text} lit={lit} /> : '\u00a0'}
      </p>
      <p aria-hidden="true" className={small}>{line(at + 1) || '\u00a0'}</p>
    </section>
  );
});
