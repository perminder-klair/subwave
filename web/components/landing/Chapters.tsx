'use client';

import { useEffect, useState } from 'react';
import BarIndex from './BarIndex';

// The landing page's section index, in the header's bar (BarIndex.tsx) once the
// hero has gone. The ids are the sections' own in Sections.tsx, in page order.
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
const ITEMS = CHAPTERS.map((c) => ({ href: `#${c.id}`, label: c.label }));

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
  return (
    <BarIndex
      items={ITEMS}
      current={current}
      visible={folded && current >= 0}
      hint="Sections. Now reading:"
      currentAs="location"
    />
  );
}
