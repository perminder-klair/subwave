'use client';

import { type LucideIcon } from 'lucide-react';
import { cn } from '../../../lib/cn';
import type { SortKey, SortState } from './types';

export function SortableTh({
  label,
  col,
  sort,
  onSort,
  className,
}: {
  label: string;
  col: SortKey;
  sort: SortState;
  onSort: (s: SortState) => void;
  className?: string;
}) {
  const active = sort.key === col;
  const arrow = active ? (sort.dir === 'asc' ? '↑' : '↓') : '';
  return (
    <th className={cn('py-1.5 font-bold', className)}>
      <button
        type="button"
        className={cn('uppercase hover:text-ink', active && 'text-ink')}
        onClick={() =>
          onSort(
            active
              ? { key: col, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
              : { key: col, dir: col === 'connectedSeconds' ? 'desc' : 'asc' },
          )
        }
      >
        {label}
        {arrow ? <span className="ml-1">{arrow}</span> : null}
      </button>
    </th>
  );
}

interface SegmentButtonProps {
  label: string;
  icon: LucideIcon;
  busyHere: boolean;
  anyBusy: boolean;
  onFire: () => void;
  busyLabel?: string;
  title?: string;
}

// All visual states live in .seg-pad (globals.css).
export function SegmentButton({ label, icon: Icon, busyHere, anyBusy, onFire, busyLabel = 'on air', title }: SegmentButtonProps) {
  return (
    <button
      type="button"
      disabled={anyBusy}
      title={title}
      onClick={onFire}
      className={cn('seg-pad', busyHere && 'is-firing')}
    >
      <span className="seg-led" aria-hidden />
      <Icon className="seg-glyph" strokeWidth={1.5} aria-hidden />
      <span className="seg-label">{label}</span>
      <span className="seg-cta">{busyHere ? busyLabel : 'fire'}</span>
    </button>
  );
}

export function oneLine(s: unknown, n = 80): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

