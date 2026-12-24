'use client';

// A row of pills that folds on a phone. Below `sm:` only the first `limit` show,
// with a "+N more" button that opens the rest; from `sm:` up every pill shows
// and there is no button. The fold is CSS (`max-sm:`), never a viewport hook, so
// the first paint is already folded and nothing jumps at hydration.
//
// A pill `keep` names stays on screen whatever its place: a chosen filter must
// never be the thing that is hidden.

import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Children, isValidElement, useId, useState } from 'react';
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

export function FoldChips({
  children, limit = 5, keep, lead, noun = 'items', small, className,
}: FoldChipsProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const pills = Children.toArray(children);
  const folded = foldedPositions(pills.length, limit, keep);
  // Roster cards are one big button: a press here must not also open the card.
  const stop = (e: MouseEvent | KeyboardEvent) => e.stopPropagation();

  return (
    <div id={id} className={cn('flex min-w-0 flex-wrap items-center gap-1', className)}>
      {lead}
      {pills.map((pill, i) => (
        <span
          key={isValidElement(pill) && pill.key != null ? pill.key : i}
          className={cn('contents', !open && folded.has(i) && 'max-sm:hidden')}
        >
          {pill}
        </span>
      ))}
      {folded.size > 0 && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          aria-label={open ? `Show fewer ${noun}` : `Show ${folded.size} more ${noun}`}
          onClick={e => { stop(e); setOpen(o => !o); }}
          onKeyDown={stop}
          className={cn(
            'relative cursor-pointer border border-dashed border-ink/50 font-bold whitespace-nowrap text-ink sm:hidden',
            // The small one keeps its chips' height and takes its touch area
            // from an invisible margin round it.
            small
              ? 'px-1.5 py-[3px] text-[10px] after:absolute after:-inset-x-1 after:-inset-y-2.5'
              : 'min-h-9 px-2.5 text-[12px]',
          )}
        >
          {open ? '− Less' : `+${folded.size} more`}
        </button>
      )}
    </div>
  );
}

export default FoldChips;
