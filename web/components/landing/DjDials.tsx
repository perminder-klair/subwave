'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import clips from './djDialClips.json';
import { DIALS, START, STOPS, clipKey, lineFor, type Level } from './djDialLines';
import styles from './landing.module.css';

// "Turn a dial": three of a persona's behaviour dials, each a button with three
// stops, and the same 3am link rewritten for where they stand (djDialLines.ts).
// Each line has a voiced clip (scripts/render-dj-dial-clips.mts), played only
// while its stored text matches the line; with none, there is no play key.
// Turning a dial while a clip plays says the new line straight away.

const TURN = [styles.dialLo, styles.dialMid, styles.dialHi];
const CLIPS: Record<string, { text: string; file: string }> = clips.clips;

function clipFor(levels: readonly Level[], line: string): string | null {
  const c = CLIPS[clipKey(levels)];
  return c && c.text === line ? c.file : null;
}

export default function DjDials() {
  const [levels, setLevels] = useState<Level[]>(START);
  const line = lineFor(levels);
  const clip = clipFor(levels, line);
  const [playing, setPlaying] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);

  // One element for every clip, made on the first press.
  const player = () => {
    if (!audio.current) {
      const a = new Audio();
      a.preload = 'auto';
      a.addEventListener('ended', () => setPlaying(false));
      a.addEventListener('pause', () => setPlaying(false));
      a.addEventListener('play', () => setPlaying(true));
      audio.current = a;
    }
    return audio.current;
  };
  const say = (file: string) => {
    const a = player();
    a.src = file;
    a.currentTime = 0;
    a.play().catch(() => setPlaying(false));
  };

  // A dial turned mid-clip: say the new line, or stop if it has no clip.
  const playingRef = useRef(false);
  playingRef.current = playing;
  useEffect(() => {
    if (!playingRef.current) return;
    if (clip) say(clip);
    else audio.current?.pause();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new line restarts the clip
  }, [clip]);

  useEffect(
    () => () => {
      audio.current?.pause();
      audio.current = null;
    },
    [],
  );

  return (
    <div className={styles.duo}>
      <figure className={cn(styles.mic, styles.duoWide)}>
        <figcaption>
          <span className={styles.dot} aria-hidden="true" />
          03:07 · Link · on the mic
          {clip ? (
            <button
              type="button"
              className={styles.micPlay}
              aria-pressed={playing}
              onClick={() => (playing ? audio.current?.pause() : say(clip))}
            >
              <span aria-hidden="true">{playing ? '❚❚' : '▶'}</span>
              {playing ? 'Stop' : 'Hear it'}
            </button>
          ) : null}
        </figcaption>
        {/* Keyed by the line, so each rewrite plays the entrance again. */}
        <blockquote key={line} aria-live="polite">
          &ldquo;{line}&rdquo;
        </blockquote>
      </figure>

      <div className={cn(styles.stack, styles.duoNarrow)}>
        <p className={styles.micHint}>Turn a dial. Same host, same minute, a different line.</p>
        <div className={styles.dials}>
          {DIALS.map((d, i) => {
            const level = levels[i] ?? 0;
            return (
              <button
                key={d.id}
                type="button"
                className={styles.dialKey}
                aria-label={`${d.label}: ${STOPS[level]}. Press to change.`}
                onClick={() =>
                  setLevels((prev) => prev.map((v, j) => (j === i ? (((v + 1) % 3) as Level) : v)))
                }
              >
                <span className={cn(styles.dial, TURN[level])} aria-hidden="true" />
                <span>{d.label}</span>
                <small aria-hidden="true">{STOPS[level]}</small>
              </button>
            );
          })}
        </div>
        <p className={cn(styles.lede, styles.soft)}>
          Up to twenty-four personas. A show can hand the hour to a different one.
        </p>
      </div>
    </div>
  );
}
