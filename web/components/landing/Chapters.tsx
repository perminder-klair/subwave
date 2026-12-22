'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './landing.module.css';

// The landing page's section index: a glass pill that hangs under the header,
// names the section the reader is in, and opens a list to jump to any other.
// It shows once the hero has gone, rides the header's tuck (it is the header's
// child), and keeps it out while open: it carries `data-state="open"`, which the
// header's tuck rule already stands down for. The ids are the sections' own in
// Sections.tsx, in page order.
const CHAPTERS = [
  { id: 'player', label: 'The player' },
  { id: 'faces', label: 'Faces' },
  { id: 'dj', label: 'The DJ' },
  { id: 'observatory', label: 'Sound map' },
  { id: 'stack', label: 'Your stack' },
  { id: 'requests', label: 'Requests' },
  { id: 'desktop', label: 'Studio' },
  { id: 'console', label: 'Console' },
  { id: 'box', label: 'How it works' },
  { id: 'doctor', label: 'DJ Doc' },
  { id: 'tune-in', label: 'Get it' },
] as const;

// A section is "current" once its top passes this far down the viewport.
const READ_LINE = 0.35;

function useCurrentChapter(): number {
  const [current, setCurrent] = useState(-1);
  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      const line = window.innerHeight * READ_LINE;
      let at = -1;
      CHAPTERS.forEach((c, i) => {
        const el = document.getElementById(c.id);
        if (el && el.getBoundingClientRect().top <= line) at = i;
      });
      setCurrent(at);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return current;
}

export default function Chapters() {
  const current = useCurrentChapter();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // Close on a press outside or Escape, handing focus back to the pill.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      root.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const chapter = CHAPTERS[current];
  const shown = chapter !== undefined || open;

  return (
    <div
      ref={root}
      className={styles.chapters}
      data-shown={shown ? 'true' : undefined}
      data-state={open ? 'open' : 'closed'}
    >
      <button
        type="button"
        className={styles.chapterPill}
        aria-expanded={open}
        aria-controls="landing-chapters"
        tabIndex={shown ? 0 : -1}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={styles.chapterNum} aria-hidden="true">
          {String(Math.max(current, 0) + 1).padStart(2, '0')}/{String(CHAPTERS.length).padStart(2, '0')}
        </span>
        <span>
          <span className="sr-only">Sections. Now reading: </span>
          {chapter?.label ?? CHAPTERS[0].label}
        </span>
        <span className={styles.chapterCaret} aria-hidden="true">
          ▾
        </span>
      </button>

      {open && (
        <ol id="landing-chapters" className={styles.chapterList}>
          {CHAPTERS.map((c, i) => (
            <li key={c.id}>
              <a
                href={`#${c.id}`}
                aria-current={i === current ? 'location' : undefined}
                onClick={() => setOpen(false)}
              >
                <span aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
                {c.label}
              </a>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
