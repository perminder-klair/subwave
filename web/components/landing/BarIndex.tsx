'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import styles from './landing.module.css';

export interface BarIndexItem {
  /** A `#id` on this page, or another page's path. */
  href: string;
  label: string;
}

// Where the reader is, in the middle of the header's bar: it stands in for the
// sections while they are folded away, and opens a list to jump anywhere else.
// The landing page fills it with its sections (Chapters.tsx), the manual and the
// setup guide with their pages (DocIndex.tsx). `visible` is the caller's rule for
// when it has something to say; it stays while its list is open.
export default function BarIndex({
  items,
  current,
  visible,
  hint,
  currentAs,
}: {
  items: readonly BarIndexItem[];
  /** The index of the item the reader is in, or -1. */
  current: number;
  visible: boolean;
  /** Said before the name to a screen reader. */
  hint: string;
  currentAs: 'location' | 'page';
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const listId = useId();

  // Close on a press outside or Escape, handing focus back to the pill.
  useEffect(() => {
    if (!open) return;
    // A long list opens on the reader's own place in it. Set on the list alone:
    // scrollIntoView would move the page too.
    const here = list.current?.querySelector<HTMLElement>('[aria-current]');
    if (list.current && here) {
      list.current.scrollTop = here.offsetTop - list.current.clientHeight / 2;
    }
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

  const shown = visible || open;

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
        aria-controls={listId}
        tabIndex={shown ? 0 : -1}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="sr-only">{hint} </span>
        {/* Keyed, so each new name rolls in like the next stop on a dial. */}
        <span key={current} className={styles.chapterName}>
          {items[Math.max(current, 0)]?.label}
        </span>
        <span className={styles.chapterCaret} aria-hidden="true">
          ▾
        </span>
      </button>

      {open && (
        <ol ref={list} id={listId} className={styles.chapterList}>
          {items.map((item, i) => {
            const props = {
              'aria-current': i === current ? currentAs : undefined,
              onClick: () => setOpen(false),
              children: (
                <>
                  <span aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
                  {item.label}
                </>
              ),
            };
            return (
              <li key={item.href}>
                {/* A plain anchor on the page itself: a routed one can reload it. */}
                {item.href.startsWith('#') ? (
                  <a href={item.href} {...props} />
                ) : (
                  <Link href={item.href} {...props} />
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
