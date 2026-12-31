'use client';

import { useEffect, useRef, useState } from 'react';
import { isLite } from '@/lib/lite';
import styles from './landing.module.css';

// The request line, drawn: a pad of slips, the top one being written, and under
// it what the booth did with it. Three requests take turns: the ask is typed,
// the DJ answers, the track goes on the queue. The asks, answers and tracks are
// written for this page (the tracks are the demo library's), not read from a
// station: it is a drawing of what a request does.
//
// The first request, finished, is what the server renders and what a
// reduced-motion or lite visitor keeps. The loop runs only while the drawing is
// on screen.

const REQUESTS = [
  {
    ask: 'something fast to run to',
    from: 'priya',
    reply: 'Got it. Taking it to the booth.',
    track: 'Electric Circuit',
    artist: 'Iron Lullaby',
  },
  {
    ask: 'a slow one for the rain',
    from: 'sam',
    reply: 'I know the one. Give me a song or two.',
    track: 'Midnight Meridian',
    artist: 'Ivory Statik',
  },
  {
    ask: 'that late-night driving sound',
    from: 'jo',
    reply: 'Closest thing on the shelf, coming up.',
    track: 'Neon Static',
    artist: 'Dune Choir',
  },
] as const;

const TYPE_MS = 55;
// After the last letter: a beat before the DJ answers, then time to read it.
const ANSWER_AFTER = 12;
const NEXT_AFTER = 70;

export default function RequestLine() {
  const root = useRef<HTMLDivElement>(null);
  // Which request, and ticks since it began. A null tick is the finished still frame.
  const [{ at, tick }, setFrame] = useState<{ at: number; tick: number | null }>({ at: 0, tick: null });

  useEffect(() => {
    const el = root.current;
    if (!el || isLite() || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    // One tick. Once a request has been read, tear the slip off and start the next.
    const step = () =>
      setFrame((f) => {
        const ask = (REQUESTS[f.at] ?? REQUESTS[0]).ask;
        const next = (f.tick ?? ask.length + ANSWER_AFTER) + 1;
        return next >= ask.length + NEXT_AFTER
          ? { at: (f.at + 1) % REQUESTS.length, tick: 0 }
          : { at: f.at, tick: next };
      });
    const seen = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !timer) timer = setInterval(step, TYPE_MS);
        else if (!entry?.isIntersecting && timer) {
          clearInterval(timer);
          timer = undefined;
        }
      },
      { threshold: 0.4 },
    );
    seen.observe(el);
    return () => {
      seen.disconnect();
      if (timer) clearInterval(timer);
    };
  }, []);

  const r = REQUESTS[at] ?? REQUESTS[0];
  const typed = tick === null ? r.ask.length : Math.min(tick, r.ask.length);
  const answered = tick === null || tick >= r.ask.length + ANSWER_AFTER;

  return (
    <div ref={root} className={styles.reqLine} aria-hidden="true">
      <div className={styles.pad}>
        <span className={styles.padSheet} />
        <span className={styles.padSheet} />
        <div className={styles.slip} key={at}>
          <span className={styles.slipHead}>
            <i />
            Request slip
            <b>Line 1</b>
          </span>
          <span className={styles.slipDear}>Dear DJ,</span>
          <span className={styles.slipAsk}>
            {r.ask.slice(0, typed)}
            {typed < r.ask.length ? <i className={styles.caret} /> : null}
          </span>
          <span className={styles.slipName}>— {r.from}</span>
        </div>
      </div>

      <div className={styles.toBooth} data-on={answered || undefined}>
        <span />
        <p className={styles.slipReply}>&ldquo;{r.reply}&rdquo;</p>
      </div>

      <div className={styles.aired} data-on={answered || undefined}>
        <span className={styles.airedDisc}>
          <span className={styles.disc} />
        </span>
        <p>
          <span>On the queue · for everyone</span>
          <b>{r.track}</b>
          <em>{r.artist}</em>
        </p>
      </div>
    </div>
  );
}
