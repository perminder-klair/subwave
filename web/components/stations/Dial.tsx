'use client';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { onRadioGroupKeyDown } from '@/lib/radioKeys';
import type { Station } from '@/lib/stations';
import { cityOf } from './place';
import styles from './stations.module.css';

// The tuning dial: the cities on the air, printed west to east on one long strip
// that slides under a fixed needle, the way old sets had them on the glass. It is
// a native sideways scroller with snap points, so a finger, a trackpad and a
// screen reader all get what they expect; the drag below is for a mouse, which
// has no way to scroll sideways. The strip's position is the one truth about
// what is tuned: every other control moves the strip.

export interface DialHandle {
  tune(index: number): void;
}

const DRAG_SLOP_PX = 4;

const calm = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.documentElement.classList.contains('lite');

export default function Dial({
  stations,
  tuned,
  start,
  onTune,
  ref,
}: {
  stations: Station[];
  tuned: number;
  /** The station under the needle when the page opens. */
  start: number;
  onTune: (index: number) => void;
  ref?: Ref<DialHandle>;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const at = useRef(start);

  const marks = () => [...(strip.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])];

  const centre = useCallback((index: number, behavior: ScrollBehavior) => {
    const el = strip.current;
    const mark = marks()[index];
    if (!el || !mark) return;
    const a = el.getBoundingClientRect();
    const b = mark.getBoundingClientRect();
    el.scrollTo({
      left: el.scrollLeft + (b.left + b.width / 2) - (a.left + a.width / 2),
      behavior,
    });
  }, []);

  const tune = useCallback((i: number) => centre(i, calm() ? 'instant' : 'smooth'), [centre]);
  useImperativeHandle(ref, () => ({ tune }), [tune]);

  // Read the mark under the needle, once a frame while the strip moves.
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const box = el.getBoundingClientRect();
      const needle = box.left + box.width / 2;
      let best = 0;
      let nearest = Infinity;
      marks().forEach((m, i) => {
        const r = m.getBoundingClientRect();
        const off = Math.abs(r.left + r.width / 2 - needle);
        if (off < nearest) {
          nearest = off;
          best = i;
        }
      });
      if (best === at.current) return;
      at.current = best;
      onTune(best);
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(read);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    // Opens on its station, and stays on it when the window changes width.
    const resized = new ResizeObserver(() => {
      centre(at.current, 'instant');
      setReady(true);
    });
    resized.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      resized.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [centre, onTune]);

  // Let go: roll on to the nearest mark, and only then hand back to the snap
  // points, which would otherwise jump there.
  const release = () => {
    const was = drag.current;
    if (!was) return;
    if (!was.moved) {
      drag.current = null;
      return;
    }
    tune(at.current);
    const el = strip.current;
    const done = () => {
      clearTimeout(fallback);
      el?.removeEventListener('scrollend', done);
      drag.current = null;
      setDragging(false);
    };
    const fallback = setTimeout(done, 700);
    el?.addEventListener('scrollend', done);
  };

  return (
      <div
        ref={strip}
        className={styles.strip}
        data-ready={ready || undefined}
        data-dragging={dragging || undefined}
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse' || e.button !== 0 || !strip.current) return;
          drag.current = { x: e.clientX, left: strip.current.scrollLeft, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !strip.current || !(e.buttons & 1)) return;
          const by = e.clientX - d.x;
          if (!d.moved) {
            if (Math.abs(by) < DRAG_SLOP_PX) return;
            d.moved = true;
            setDragging(true);
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          strip.current.scrollLeft = d.left - by;
        }}
        onPointerUp={release}
        onPointerCancel={release}
        // The end of a drag is not a press on the city it ended over.
        onClickCapture={(e) => {
          if (drag.current?.moved) e.stopPropagation();
        }}
      >
        <div
          role="radiogroup"
          aria-label="Stations, west to east"
          className={styles.marks}
          onKeyDown={onRadioGroupKeyDown}
        >
          {stations.map((s, i) => (
            <button
              key={s.slug}
              type="button"
              role="radio"
              aria-checked={i === tuned}
              tabIndex={i === tuned ? 0 : -1}
              className={styles.mark}
              onClick={() => tune(i)}
            >
              <span className={styles.city}>{cityOf(s)}</span>
              <span className={styles.call}>{s.name}</span>
            </button>
          ))}
        </div>
      </div>
  );
}
