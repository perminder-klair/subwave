'use client';

import { cn } from '@/lib/cn';
import { onRadioGroupKeyDown, radioTabStop } from '@/lib/radioKeys';

// A choice among a few, as cards pressed whole: a radiogroup, so the arrow
// keys (lib/radioKeys.ts) and a screen reader treat it as one question.
export function ChoiceCards<T extends string>({
  label,
  value,
  options,
  onChange,
  columns = 2,
}: {
  label: string;
  value: T;
  options: { value: T; kicker?: string; title: string; body: string; aside?: React.ReactNode }[];
  onChange: (value: T) => void;
  columns?: 2 | 3;
}) {
  const tabStop = radioTabStop(options.map((o) => o.value), value);
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onRadioGroupKeyDown} className={cn('grid gap-2', columns === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <div
            key={o.value}
            className={cn(
              'flex flex-col border',
              on ? 'border-ink bg-accent-soft' : 'border-soft-border hover:border-ink',
            )}
          >
            <button
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={o.value === tabStop ? 0 : -1}
              onClick={() => onChange(o.value)}
              className="flex flex-1 cursor-pointer flex-col gap-1 p-3 text-left focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            >
              {o.kicker && (
                <span className={cn('font-mono text-[10px] font-bold tracking-[0.18em] uppercase', on ? 'text-vermilion' : 'text-ink-faint')}>
                  {on ? '● ' : '○ '}{o.kicker}
                </span>
              )}
              <span className="font-display text-base font-bold text-ink">{o.title}</span>
              <span className="text-xs leading-relaxed text-muted">{o.body}</span>
            </button>
            {o.aside && <div className="px-3 pb-3">{o.aside}</div>}
          </div>
        );
      })}
    </div>
  );
}
