'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './landing.module.css';

// The landing page's section index. While the header's sections are folded away
// it stands in their place in the bar, naming the section the reader is in, and
// opens a list to jump to any other. It waits until the hero has gone, and stays
// while its list is open. The ids are the sections' own in Sections.tsx, in page
// order.
const CHAPTERS = [
  { id: 'player', label: 'The player' },
  { id: 'faces', label: 'Faces' },
  { id: 'dj', label: 'The DJ' },
  { id: 'changes', label: 'Song changes' },
  { id: 'observatory', label: 'Sound map' },
  { id: 'stack', label: 'Your stack' },
  { id: 'requests', label: 'Requests' },
  { id: 'desktop', label: 'Studio' },
  { id: 'console', label: 'Console' },
  { id: 'box', label: 'How it works' },
  { id: 'doctor', label: 'DJ Doc' },
  { id: 'tune-in', label: 'Get it' },
] as const;

// A section is "current" while it crosses this line, as a share of the window
// from its top.
const READ_LINE = 35;

// The browser reports the crossings, so a scroll reads no layout at all.
function useCurrentChapter(): number {
  const [current, setCurrent] = useState(-1);
  useEffect(() => {
    const sections = CHAPTERS.map((c) => document.getElementById(c.id));
    const seen = new IntersectionObserver(
      (entries) => {
        const on = entries.find((e) => e.isIntersecting);
        if (on) {
          setCurrent(sections.indexOf(on.target as HTMLElement));
          return;
        }
        // Between two sections, or back in the hero: the last one passed.
        const line = (window.innerHeight * READ_LINE) / 100;
        const passed = sections.filter((el) => el && el.getBoundingClientRect().top <= line);
        setCurrent(passed.length - 1);
      },
      { rootMargin: `-${READ_LINE}% 0px -${100 - READ_LINE}% 0px` },
    );
    for (const el of sections) if (el) seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return current;
}

export default function Chapters({ folded }: { folded: boolean }) {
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
  const shown = (folded && chapter !== undefined) || open;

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
        <span className="sr-only">Sections. Now reading: </span>
        {/* Keyed, so each new name rolls in like the next stop on a dial. */}
        <span key={current} className={styles.chapterName}>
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
