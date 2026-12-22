'use client';

import { useState, type KeyboardEvent } from 'react';
import { cn } from '@/lib/cn';
import styles from './landing.module.css';

// A list of names beside one large screenshot: point at a name (or focus it,
// or tap it) and the plate swaps to it. All the plates are stacked, so the swap
// is a fade and nothing reflows. The landing page uses it twice: the eight
// skins, and the console's pages.

export interface DeckPlate {
  id: string;
  /** The name in the list. */
  label: string;
  src: string;
  alt: string;
  /** The small line over the note. */
  title: string;
  note: string;
}

export default function PlateDeck({
  plates,
  name,
  idBase,
  ratio,
  flip = false,
}: {
  plates: readonly DeckPlate[];
  /** What the list is, for a screen reader ("Skins"). */
  name: string;
  /** Prefix for the tab and panel ids; unique on the page. */
  idBase: string;
  /** The screenshots' shape: 16:10 or 4:3. */
  ratio: 'wide' | 'tall';
  /** Put the plate first and the names second. */
  flip?: boolean;
}) {
  const [at, setAt] = useState(0);
  const active = plates[at] ?? plates[0];

  // Roving tabindex: arrows move between the names and selection follows focus.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const last = plates.length - 1;
    const next =
      e.key === 'ArrowDown' || e.key === 'ArrowRight'
        ? (i === last ? 0 : i + 1)
        : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
          ? (i === 0 ? last : i - 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null;
    if (next === null) return;
    e.preventDefault();
    setAt(next);
    e.currentTarget.parentElement
      ?.querySelectorAll<HTMLElement>('[role="tab"]')
      [next]?.focus();
  };

  if (!active) return null;
  return (
    <div className={cn(styles.faces, flip && styles.facesFlip)}>
      <div role="tablist" aria-label={name} aria-orientation="vertical" className={styles.faceList}>
        {plates.map((p, i) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            id={`${idBase}-tab-${p.id}`}
            aria-selected={i === at}
            aria-controls={`${idBase}-stage`}
            tabIndex={i === at ? 0 : -1}
            className={styles.face}
            onClick={() => setAt(i)}
            onFocus={() => setAt(i)}
            onPointerEnter={(e) => {
              if (e.pointerType === 'mouse') setAt(i);
            }}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            <i aria-hidden="true">{String(i + 1).padStart(2, '0')}</i>
            {p.label}
          </button>
        ))}
      </div>

      <div
        id={`${idBase}-stage`}
        role="tabpanel"
        aria-labelledby={`${idBase}-tab-${active.id}`}
        className={styles.faceStage}
      >
        <div className={cn(styles.facePlates, ratio === 'tall' && styles.facePlatesTall)}>
          {plates.map((p, i) => (
            // A static public/ asset at a fixed size; next/image adds nothing here.
            <img
              key={p.id}
              src={p.src}
              alt={i === at ? p.alt : ''}
              aria-hidden={i === at ? undefined : true}
              data-on={i === at || undefined}
              loading="lazy"
              decoding="async"
            />
          ))}
        </div>
        <p className={styles.faceNote}>
          <b>{active.title}</b>
          {active.note}
        </p>
      </div>
    </div>
  );
}
