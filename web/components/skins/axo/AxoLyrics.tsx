'use client';

// AXO's lyrics, in focus mode only. Timed ones go on the lit dust cover: this
// runs their clock and hands the skin a line when it changes, so the tick
// re-renders nothing else. The drawing is hidden from a screen reader, so the
// line being sung is also said here. Untimed ones can't follow the song, and
// a drawing can't be scrolled, so they stand beside the stack as a column.

import { memo, useEffect } from 'react';
import { cn } from '@/lib/cn';
import { plainLyricsReady, useLyricClock, type TrackLyrics } from '../lyrics';
import { lidLyric, type LidLyric } from './lidLyric';
import styles from './Axo.module.css';

const TICK_MS = 250;

export default memo(function AxoLyrics({ track, trackStartedAt, onLyric }: {
  /** The skin's one answer for this track (useTrackLyrics). */
  track: TrackLyrics;
  trackStartedAt: number | null;
  /** The lyric to put on the glass, null for the now-playing card. Must hold
   *  still between renders. */
  onLyric: (lyric: LidLyric | null) => void;
}) {
  const now = lidLyric(track.lyrics, useLyricClock(track, trackStartedAt, TICK_MS));
  const on = now != null;
  const line = now?.line ?? '';
  const next = now?.next ?? '';
  useEffect(() => { onLyric(on ? { line, next } : null); }, [onLyric, on, line, next]);
  useEffect(() => () => onLyric(null), [onLyric]);

  if (plainLyricsReady(track) && track.lyrics) {
    return (
      <section aria-label="Lyrics" className="absolute top-16 bottom-6 left-6 w-[clamp(180px,20vw,300px)]">
        {/* Keyed by track, so a new song starts at its top. */}
        <div
          key={track.lyrics.songId}
          tabIndex={0}
          className={cn('v3-focus h-full overflow-y-auto overscroll-contain font-display text-[clamp(14px,1.2vw,18px)] leading-[1.5] italic', styles.plainLyrics)}
        >
          {track.lyrics.lines.map((l, i) =>
            l.text.trim()
              ? <p key={i} className="m-0 opacity-75">{l.text}</p>
              : <div key={i} aria-hidden="true" className="h-[0.9em]" />,
          )}
        </div>
      </section>
    );
  }
  return line ? <section aria-label="Lyrics" className="sr-only"><p>{line}</p></section> : null;
});
