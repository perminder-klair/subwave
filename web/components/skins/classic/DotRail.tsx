'use client';

import { isValidElement, memo, type ReactNode } from 'react';
import { m } from 'motion/react';
import { cn } from '@/lib/cn';
import OdometerNumber from '@/components/OdometerNumber';
import type { PlayerDrawer } from './CommandPalette';

interface RailItem {
  k: PlayerDrawer;
  l: string;
}

const ITEMS: readonly RailItem[] = [
  { k: 'schedule', l: 'Schedule' },
  { k: 'timeline', l: 'Timeline' },
  { k: 'booth',    l: 'Booth' },
  { k: 'request',  l: 'Request' },
];

export interface DotRailProps {
  /** Counts (or icon nodes) keyed by drawer id. `request` is rendered as "+" regardless. */
  counts?: Partial<Record<PlayerDrawer, ReactNode>>;
  active: PlayerDrawer | null;
  onSelect: (id: PlayerDrawer | null) => void;
}

export default memo(function DotRail({ counts, active, onSelect }: DotRailProps) {
  return (
    <div
      // Slimmed on phones; CenterStage's right reserve tracks these widths.
      // Only the keys take a press: the phone's lyrics row (CenterStage) runs
      // under the empty top of this column.
      className="pointer-events-none absolute top-20 right-0 bottom-20 z-20 flex w-[76px] flex-col items-center justify-center gap-1 sm:w-24"
    >
      {ITEMS.map(item => {
        const isActive = active === item.k;
        const isRequest = item.k === 'request';
        const n: ReactNode = isRequest ? '+' : (counts?.[item.k] ?? 0);
        const isIcon = isValidElement(n);
        return (
          <button
            key={item.k}
            onClick={() => onSelect(isActive ? null : item.k)}
            className={cn(
              'v3-focus pointer-events-auto relative flex w-full cursor-pointer flex-col items-center gap-[6px] border-0 px-1 py-[14px] font-[inherit] sm:px-2',
              isActive ? 'text-bg' : 'bg-transparent text-ink',
              isRequest && !isActive && 'bg-[rgba(197,48,42,0.08)] shadow-[inset_2px_0_0_var(--accent)]',
            )}
            aria-pressed={isActive}
          >
            {isActive && (
              <m.span
                layoutId="dot-rail-active"
                className="absolute inset-0 bg-ink"
                initial={false}
                transition={{ type: 'spring', stiffness: 380, damping: 32 }}
                aria-hidden="true"
              />
            )}
            <span
              className={cn(
                'v3-tab-num relative leading-none',
                isRequest ? 'text-[26px] font-semibold' : 'text-[22px] font-extralight',
                isIcon && 'inline-flex h-[22px] items-center justify-center',
                isActive ? 'text-vermilion' : isRequest ? 'text-vermilion' : 'text-ink',
              )}
            >
              {typeof n === 'number' ? <OdometerNumber value={n} /> : n}
            </span>
            <span
              className={cn(
                // Tighter tracking so "SCHEDULE" still fits the slim phone rail.
                'relative text-[8px] tracking-[0.2em] uppercase sm:text-[9px] sm:tracking-[0.3em]',
                isActive ? 'text-bg' : isRequest ? 'font-bold text-vermilion' : 'text-ink',
              )}
            >
              {item.l}
            </span>
          </button>
        );
      })}
    </div>
  );
});
