'use client';

// Glass's lyrics: the lens reads them. Two forms of one idea, and in both the
// word being sung is the one under the glass.
//
// On the face the lens keeps its post, so the line is a tape: one row of the
// wall's own very large type, pulled through the lens a word at a time. In a
// dive the lens is free, so the line is a page, set across the whole room,
// and the lens travels over it from word to word (this component only says
// where the word is, through `wordRef`; useGlassPulse.ts moves the lens).
//
// LRC times lines, not words, so lyricMoment() paces the words, as in Drift.
// Sung words are full ink, the one being sung takes the accent, the rest
// wait faintly. Untimed lyrics have nothing to follow and are left out: the
// wall keeps the title. Under lite mode or reduced motion (`calm`) a line
// stands whole and still, centred on the lens, and changes by a cut.
//
// It draws inside the scene, with text only, so the glass can bend it
// (components/liquid-glass/README.md).

import { memo, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { cn } from '@/lib/cn';
import { lyricMoment, syncedLyricsReady, useLyricClock, type TrackLyrics } from '../lyrics';
import { pageFit, sungWord, type Point } from './motion';
import styles from './Glass.module.css';

const TICK_MS = 150;

export interface GlassLyricsProps {
  /** The skin's one answer for this track (useTrackLyrics). */
  track: TrackLyrics;
  trackStartedAt: number | null;
  dive: boolean;
  calm: boolean;
  roomRef: RefObject<HTMLElement | null>;
  /** Where the sung word is, for the lens in a dive; null otherwise. */
  wordRef: RefObject<Point | null>;
  /** A line is on the wall, so the skin takes the title's row off it. */
  onSinging: (singing: boolean) => void;
}

export default memo(function GlassLyrics({
  track, trackStartedAt, dive, calm, roomRef, wordRef, onSinging,
}: GlassLyricsProps) {
  const positionMs = useLyricClock(track, trackStartedAt, TICK_MS);
  const { lyrics } = track;
  const moment = syncedLyricsReady(track) ? lyricMoment(lyrics, positionMs) : null;
  const text = moment && moment.current >= 0 ? (lyrics?.lines[moment.current]?.text.trim() ?? '') : '';
  const words = text ? text.split(/\s+/) : [];
  const singing = words.length > 0;
  const at = !singing || calm ? -1 : sungWord(moment?.progress ?? 0, words.length);
  const next = moment && moment.next >= 0 ? (lyrics?.lines[moment.next]?.text.trim() ?? '') : '';
  const lineKey = `${lyrics?.songId ?? ''}:${moment?.current ?? -1}`;

  useEffect(() => {
    onSinging(singing);
  }, [singing, onSinging]);
  useEffect(() => () => onSinging(false), [onSinging]);

  const lineRef = useRef<HTMLElement | null>(null);
  const wordEls = useRef<Array<HTMLSpanElement | null>>([]);

  // Put the sung word under the glass: pull the tape, or tell the lens.
  useLayoutEffect(() => {
    const room = roomRef.current;
    const line = lineRef.current;
    if (!singing || !room || !line) {
      wordRef.current = null;
      return;
    }
    const place = () => {
      const word = at >= 0 ? wordEls.current[at] : null;
      if (dive) {
        line.style.setProperty('--fit', String(pageFit(text.length)));
        if (!word) {
          wordRef.current = null;
          return;
        }
        const box = word.getBoundingClientRect();
        const origin = room.getBoundingClientRect();
        wordRef.current = { x: box.left - origin.left + box.width / 2, y: box.top - origin.top + box.height / 2 };
        return;
      }
      wordRef.current = null;
      // Calm: the whole line, centred on the lens.
      const centre = word ? word.offsetLeft + word.offsetWidth / 2 : line.scrollWidth / 2;
      line.style.setProperty('--tape', `${(-centre).toFixed(1)}px`);
    };
    place();
    // The type is sized from the room, so a new size moves every word.
    const ro = new ResizeObserver(place);
    ro.observe(room);
    return () => {
      ro.disconnect();
      wordRef.current = null;
    };
  }, [singing, dive, at, lineKey, text, roomRef, wordRef]);

  if (!singing) return null;

  const spans = words.map((word, i) => (
    <span
      key={i}
      ref={(el) => { wordEls.current[i] = el; }}
      className={cn(styles.word, at >= 0 && i > at && styles.unsung, i === at && styles.now)}
    >
      {word}{i < words.length - 1 ? ' ' : ''}
    </span>
  ));

  if (dive) {
    return (
      <div className={styles.page}>
        <p
          key={lineKey}
          ref={(el) => { lineRef.current = el; }}
          className={cn(styles.pageLine, !calm && styles.arrive)}
        >
          {spans}
        </p>
        {next && <p key={`next:${lineKey}`} className={cn(styles.pageNext, !calm && styles.arrive)}>{next}</p>}
      </div>
    );
  }
  return (
    <div
      key={lineKey}
      ref={(el) => { lineRef.current = el; }}
      className={cn(styles.row, styles.rowTitle, styles.tape, !calm && styles.arrive)}
    >
      {spans}
    </div>
  );
});
