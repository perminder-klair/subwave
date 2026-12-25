'use client';

// A row of pills that folds on a phone. Below `sm:` only the first `limit` show,
// with a "+N more" button that opens the rest; from `sm:` up every pill shows
// and there is no button. The fold is CSS (`max-sm:`), never a viewport hook, so
// the first paint is already folded and nothing jumps at hydration.
//
// `oneRow` folds the wider layout too, to as many pills as fit on one line. That
// one has to be measured, so it lands in a layout effect, before the first paint.
//
// A pill `keep` names stays on screen whatever its place: a chosen filter must
// never be the thing that is hidden.

import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Children, isValidElement, useId, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';

export interface FoldChipsProps {
  children?: ReactNode;
  /** Pills shown while folded. */
  limit?: number;
  /** Pills that never fold away, by position (selected ones). */
  keep?: (index: number) => boolean;
  /** Lead-in shown before the first pill, e.g. a caption. Never folds. */
  lead?: ReactNode;
  /** What is folded, for the button's accessible name. */
  noun?: string;
  /** From `sm:` up, fold to the pills that fit on one line. */
  oneRow?: boolean;
  /** Matches the small read-only chips (MetaChip) instead of tappable ones. */
  small?: boolean;
  className?: string;
}

/** Positions that fold away. One pill is never folded alone: the button that
 *  replaced it would take the same room. */
export function foldedPositions(
  count: number,
  limit: number,
  keep: (index: number) => boolean = () => false,
): Set<number> {
  const folded = new Set<number>();
  for (let i = limit; i < count; i++) if (!keep(i)) folded.add(i);
  return folded.size > 1 ? folded : new Set();
}

/** Room kept for the "+N more" button when a row overflows. */
const MORE_PX = 78;

/** Positions that don't fit on one line of `available` px. Kept pills are paid
 *  for first, then the rest in order up to the first that would overflow. */
export function overflowPositions(
  widths: number[],
  gap: number,
  available: number,
  keep: (index: number) => boolean = () => false,
): Set<number> {
  const folded = new Set<number>();
  const whole = widths.reduce((sum, w) => sum + w + gap, -gap);
  if (whole <= available) return folded;
  let room = available - MORE_PX;
  widths.forEach((w, i) => { if (keep(i)) room -= w + gap; });
  let full = false;
  widths.forEach((w, i) => {
    if (keep(i)) return;
    if (!full && w + gap <= room) room -= w + gap;
    else { full = true; folded.add(i); }
  });
  return folded;
}

/** The positions that overflow `box`'s first line now, joined into a state key. */
function measureRow(box: HTMLElement, keep: (index: number) => boolean): string {
  const wraps = [...box.querySelectorAll<HTMLElement>(':scope > [data-pill]')];
  // An inline display beats the fold's class, so hidden pills have a width too.
  for (const w of wraps) w.style.display = 'contents';
  const rects = wraps.map(w => w.firstElementChild?.getBoundingClientRect());
  const style = getComputedStyle(box);
  const right = box.getBoundingClientRect().right - (parseFloat(style.paddingRight) || 0);
  for (const w of wraps) w.style.removeProperty('display');
  return [...overflowPositions(
    rects.map(r => r?.width ?? 0),
    parseFloat(style.columnGap) || 0,
    right - (rects[0]?.left ?? right),
    keep,
  )].join();
}

export function FoldChips({
  children, limit = 5, keep, lead, noun = 'items', oneRow, small, className,
}: FoldChipsProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const pills = Children.toArray(children);
  const folded = foldedPositions(pills.length, limit, keep);
  const boxRef = useRef<HTMLDivElement>(null);
  const [rowKey, setRowKey] = useState('');
  const keptKey = oneRow && keep ? pills.map((_, i) => (keep(i) ? i : '')).join() : '';
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!oneRow || !box) return;
    const kept = new Set(keptKey.split(',').filter(Boolean).map(Number));
    const measure = () => setRowKey(measureRow(box, i => kept.has(i)));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    // Widths move once when the web font replaces the fallback.
    let live = true;
    void document.fonts?.ready.then(() => { if (live) measure(); });
    return () => { live = false; watch.disconnect(); };
  }, [oneRow, keptKey, pills.length]);
  const rowFolded = new Set(oneRow && rowKey ? rowKey.split(',').map(Number) : []);

  // Roster cards are one big button: a press here must not also open the card.
  const stop = (e: MouseEvent | KeyboardEvent) => e.stopPropagation();

  return (
    <div ref={boxRef} id={id} className={cn('flex min-w-0 flex-wrap items-center gap-1', className)}>
      {lead}
      {pills.map((pill, i) => (
        <span
          key={isValidElement(pill) && pill.key != null ? pill.key : i}
          data-pill=""
          className={cn(
            'contents',
            !open && folded.has(i) && 'max-sm:hidden',
            !open && rowFolded.has(i) && 'sm:hidden',
          )}
        >
          {pill}
        </span>
      ))}
      {(folded.size > 0 || rowFolded.size > 0) && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          // The two folds hide different counts, so with both the name is the text.
          aria-label={open
            ? `Show fewer ${noun}`
            : oneRow ? undefined : `Show ${folded.size} more ${noun}`}
          onClick={e => { stop(e); setOpen(o => !o); }}
          onKeyDown={stop}
          className={cn(
            'relative cursor-pointer border border-dashed border-ink/50 font-bold whitespace-nowrap text-ink',
            folded.size === 0 && 'max-sm:hidden',
            rowFolded.size === 0 && 'sm:hidden',
            // The small one keeps its chips' height and takes its touch area
            // from an invisible margin round it.
            small
              ? 'px-1.5 py-[3px] text-[10px] after:absolute after:-inset-x-1 after:-inset-y-2.5'
              : 'min-h-9 px-2.5 text-[12px] sm:min-h-0 sm:py-1.5 sm:text-[11.5px]',
          )}
        >
          {open ? '− Less' : oneRow ? (
            <>
              <span className="sm:hidden">+{folded.size} more</span>
              <span className="max-sm:hidden">+{rowFolded.size} more</span>
              <span className="sr-only"> {noun}</span>
            </>
          ) : `+${folded.size} more`}
        </button>
      )}
    </div>
  );
}

export default FoldChips;
