'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChangeKind } from '@/lib/changelog';
import { createPianola, type Pianola } from './pianola';
import { strikeChange, strikeRelease } from './score';
import s from './changelog.module.css';

// The piano under the paper. The roll itself is server-rendered and passed in
// as children; this owns the keyboard bar stuck to the foot of the window and
// reads the paper through its data attributes:
//
//   data-note="change"   a hole, with data-lane and data-kind
//   data-note="release"  a release opening, with data-lanes and data-version
//   data-release, data-group   the blocks a column filter can empty
//
// The bar's top edge is the line. A hole crossing it presses its key, whoever
// is moving the paper: the motor after Play, or a reader's own scroll. Only
// the motor makes a sound.

const SPEED = 100; // px of paper a second: the rows are multiples of 20 px, so a beat is 0.2 s
const CATCH_UP = 6; // more holes than this in one frame is a jump, not a scrub

interface Note {
  el: HTMLElement;
  top: number;
  index: number;
  version: string;
}

const numbers = (v: string | undefined) => (v ? v.split(',').map(Number) : []);

function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export default function RollStage({
  month,
  lanes,
  children,
}: {
  month: string;
  lanes: string[];
  children: ReactNode;
}) {
  const paperRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const keysRef = useRef<HTMLDivElement>(null);
  const notes = useRef<Note[]>([]);
  const at = useRef(-1); // the last note over the line
  const piano = useRef<Pianola | null>(null);
  const motor = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [version, setVersion] = useState('');
  const [length, setLength] = useState(0);
  const [lane, setLane] = useState(-1);

  const line = () => {
    const paper = paperRef.current;
    const bar = barRef.current;
    return paper && bar ? bar.getBoundingClientRect().top - paper.getBoundingClientRect().top : 0;
  };

  /** The last note at or above `y` on the paper, or -1. */
  const noteAt = (y: number) => {
    let lo = 0;
    let hi = notes.current.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (notes.current[mid]!.top <= y) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  };

  const press = useCallback((lanesDown: number[], ms: number) => {
    const keys = keysRef.current?.children;
    if (!keys) return;
    for (const l of lanesDown) {
      const key = keys[l] as HTMLElement | undefined;
      if (!key) continue;
      key.dataset.down = 'true';
      window.clearTimeout(Number(key.dataset.timer));
      key.dataset.timer = String(window.setTimeout(() => delete key.dataset.down, ms));
    }
  }, []);

  const strike = useCallback(
    (note: Note) => {
      const { el, index } = note;
      if (el.dataset.note === 'release') {
        const touched = numbers(el.dataset.lanes);
        press(touched, 520);
        piano.current?.strike(strikeRelease(month, index, touched), 0.022);
      } else {
        const l = Number(el.dataset.lane);
        const kind = el.dataset.kind as ChangeKind;
        press([l], kind === 'new' ? 320 : 160);
        piano.current?.strike(strikeChange(month, index, l, kind));
      }
    },
    [month, press],
  );

  const settle = useCallback((i: number) => {
    const was = notes.current[at.current];
    const now = notes.current[i];
    if (was && was !== now) delete was.el.dataset.now;
    if (now) now.el.dataset.now = 'true';
    at.current = i;
    setVersion(now?.version ?? '');
  }, []);

  /** Bring the keyboard up to whatever is over the line now. */
  const read = useCallback(() => {
    const i = noteAt(line());
    if (i === at.current) return;
    const forward = i - at.current;
    if (forward > 0 && forward <= CATCH_UP) {
      for (let n = at.current + 1; n <= i; n++) strike(notes.current[n]!);
    }
    settle(i);
  }, [settle, strike]);

  const measure = useCallback(() => {
    const paper = paperRef.current;
    if (!paper) return;
    const origin = paper.getBoundingClientRect().top;
    let release = '';
    let index = 0;
    const found: Note[] = [];
    for (const el of paper.querySelectorAll<HTMLElement>('[data-note]')) {
      if (el.dataset.version) release = el.dataset.version;
      // Hidden by the column filter. The index still counts it, so a filtered
      // roll plays its notes at the pitches the whole one gives them.
      const shown = el.offsetParent !== null;
      if (shown) found.push({ el, top: el.getBoundingClientRect().top - origin, index, version: release });
      if (el.dataset.note === 'change') index++;
    }
    for (const el of paper.querySelectorAll<HTMLElement>('[data-now]')) el.removeAttribute('data-now');
    notes.current = found;
    const first = found[0];
    const last = found[found.length - 1];
    setLength(first && last ? (last.top - first.top) / SPEED : 0);
    settle(noteAt(line()));
  }, [settle]);

  // Fonts landing, a resize and the filter all move the holes.
  useEffect(() => {
    const paper = paperRef.current;
    if (!paper) return;
    const watch = new ResizeObserver(measure);
    watch.observe(paper);
    return () => watch.disconnect();
  }, [measure]);

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          read();
        });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, [read]);

  const stop = useCallback(() => {
    cancelAnimationFrame(motor.current);
    piano.current?.dispose();
    piano.current = null;
    setPlaying(false);
  }, []);

  const play = () => {
    const all = notes.current;
    if (all.length === 0) return;
    piano.current = createPianola();
    setPlaying(true);

    // Off the end of the paper, or not yet on it: start from the first hole.
    const y = line();
    if (y < all[0]!.top || y > all[all.length - 1]!.top) {
      window.scrollBy({ top: all[0]!.top - y - 24, behavior: 'instant' });
      settle(noteAt(line()));
    } else {
      // Mid-roll, open on the chord of the release being read.
      let here: Note | undefined;
      for (const n of all.slice(0, at.current + 1)) if (n.el.dataset.note === 'release') here = n;
      if (here) strike(here);
    }

    let held = window.scrollY;
    let last = performance.now();
    const turn = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      // The reader moved the page themselves: carry on from where they put it.
      if (Math.abs(window.scrollY - held) > 2) held = window.scrollY;
      held += SPEED * dt;
      window.scrollTo({ top: held, behavior: 'instant' });
      read();
      const end = notes.current[notes.current.length - 1];
      const bottom = document.documentElement.scrollHeight - window.innerHeight;
      if (!end || line() > end.top + 160 || held >= bottom + 2) {
        stop();
        return;
      }
      motor.current = requestAnimationFrame(turn);
    };
    motor.current = requestAnimationFrame(turn);
  };

  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stop();
    };
    const onHide = () => {
      if (document.hidden) stop();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [playing, stop]);

  useEffect(
    () => () => {
      cancelAnimationFrame(motor.current);
      piano.current?.dispose();
      piano.current = null;
    },
    [],
  );

  /** Show one column's changes, or every one with -1. */
  const solo = (next: number) => {
    const paper = paperRef.current;
    if (!paper) return;
    stop();
    setLane(next);
    const empty = (el: Element) => !el.querySelector('[data-note="change"]:not([hidden])');
    for (const el of paper.querySelectorAll<HTMLElement>('[data-note="change"]')) {
      el.hidden = next >= 0 && Number(el.dataset.lane) !== next;
    }
    for (const el of paper.querySelectorAll<HTMLElement>('[data-group], [data-release]')) el.hidden = empty(el);
    measure();
    // From inside the paper, back to its first release: the old place is gone.
    const first = notes.current[0];
    if (first && line() > first.top + window.innerHeight) {
      window.scrollBy({ top: first.top - line() + window.innerHeight * 0.6, behavior: 'instant' });
    }
  };

  return (
    <div className={s.stage}>
      <div ref={paperRef} className={s.paper}>
        {children}
      </div>

      <div ref={barRef} className={s.bar} role="group" aria-label="Player piano">
        <div className={s.barGrid}>
          <p className={s.readout} aria-hidden="true">
            {version ? `v${version}` : ''}
          </p>
          {/* A shortcut for the column menu beside it, which is the control
              keyboards and screen readers get. */}
          <div ref={keysRef} className={s.keys} aria-hidden="true">
            {lanes.map((name, i) => (
              <button
                key={name}
                type="button"
                tabIndex={-1}
                className={s.key}
                data-lane={i}
                data-solo={lane === i ? 'true' : undefined}
                onClick={() => solo(lane === i ? -1 : i)}
              >
                <span>{name}</span>
              </button>
            ))}
          </div>
          <div className={s.controls}>
            <button type="button" className={s.play} onClick={playing ? stop : play}>
              <span className={s.playMark} data-playing={playing ? 'true' : undefined} aria-hidden="true" />
              {playing ? 'Stop' : 'Play'}
              <span className={s.playMore}> the roll</span>
              {length > 0 && !playing ? <span className={s.playTime}>{clock(length)}</span> : null}
            </button>
            <label className={s.pick}>
              <span className="sr-only">Show changes to</span>
              <select value={lane} onChange={(e) => solo(Number(e.target.value))}>
                <option value={-1}>Every column</option>
                {lanes.map((name, i) => (
                  <option key={name} value={i}>
                    {name} only
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
