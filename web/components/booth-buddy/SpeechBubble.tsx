'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';

const POKE_LINE_MS = 2800;

/** A line that says itself for a while, then gives way. */
export function usePassingLine(ms = POKE_LINE_MS) {
  const [line, setLine] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const say = useCallback((next: string) => {
    if (timer.current != null) window.clearTimeout(timer.current);
    setLine(next);
    timer.current = window.setTimeout(() => setLine(null), ms);
  }, [ms]);
  useEffect(() => () => {
    if (timer.current != null) window.clearTimeout(timer.current);
  }, []);
  return [line, say] as const;
}

/** What it's saying. The tail points down at it on a phone, left beside it on
 *  anything wider. */
export function SpeechBubble({ line, small, className }: { line: string; small?: boolean; className?: string }) {
  return (
    <p
      role="status"
      className={cn(
        'relative max-w-[17rem] min-w-0 border border-ink bg-[var(--card-bg)] text-ink',
        small ? 'px-3 py-2 text-[13px] leading-[1.45]' : 'px-4 py-3 text-[15px] leading-[1.5] font-bold',
        'before:absolute before:size-2.5 before:rotate-45 before:border-ink before:bg-[var(--card-bg)] before:content-[""]',
        'before:-bottom-[5.5px] before:left-1/2 before:-ml-1.5 before:border-r before:border-b',
        'sm:before:top-1/2 sm:before:bottom-auto sm:before:-left-[5.5px] sm:before:-mt-1.5 sm:before:ml-0 sm:before:border-r-0 sm:before:border-l',
        className,
      )}
    >
      {line}
    </p>
  );
}
