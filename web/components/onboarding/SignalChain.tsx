'use client';

// The wizard's progress, drawn as the station's signal chain: each stage a
// stop on one line from the station's name to the transmitter. A stage that
// is done is ink and can be reopened; the one being worked on is the accent;
// one not reached yet is a dashed outline, the way the site's drawings show
// a thing not built (components/iso). The words carry it: the list is an
// ordinary ordered list of buttons, and the line is decoration.

import { cn } from '@/lib/cn';
import { STEP_HINTS, STEP_LABELS, type StepId } from './useWizard';

export function SignalChain({
  steps,
  current,
  reached,
  onGo,
}: {
  steps: StepId[];
  current: number;
  /** The furthest stage reached: stages up to it can be reopened. */
  reached: number;
  onGo: (id: StepId) => void;
}) {
  return (
    <ol className="mb-8 flex items-start" aria-label="Setup stages">
      {steps.map((id, i) => {
        const now = i === current;
        const open = i <= reached;
        const done = open && !now;
        return (
          <li key={id} className="relative flex min-w-0 flex-1 flex-col items-center">
            {/* The run of line from the stage before to this one. */}
            {i > 0 && (
              <span
                aria-hidden="true"
                className={cn(
                  'absolute top-[9px] right-1/2 left-[-50%] border-t',
                  open ? 'border-ink' : 'border-dashed border-ink-faint',
                )}
              />
            )}
            <button
              type="button"
              onClick={() => onGo(id)}
              disabled={!open || now}
              aria-current={now ? 'step' : undefined}
              className={cn(
                'relative flex w-full min-w-0 flex-col items-center gap-1.5 px-1 text-center focus-visible:outline-none',
                done && 'cursor-pointer',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-[19px] items-center justify-center rounded-full border font-mono text-[9px] font-bold',
                  now && 'border-vermilion bg-vermilion text-bg',
                  done && 'border-ink bg-ink text-bg',
                  !open && 'border-dashed border-ink-faint bg-bg text-ink-faint',
                )}
              >
                {done ? <span className="text-[11px] leading-none">✓</span> : i + 1}
              </span>
              <span
                className={cn(
                  'font-mono text-[10px] font-bold tracking-[0.16em] uppercase',
                  now ? 'text-vermilion' : open ? 'text-ink' : 'text-ink-faint',
                )}
              >
                {STEP_LABELS[id]}
              </span>
              <span className={cn('hidden text-[11px] leading-tight sm:block', now ? 'text-muted' : 'text-ink-faint')}>
                {STEP_HINTS[id]}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
