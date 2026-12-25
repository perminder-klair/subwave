'use client';

import { X } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { useDocChatState } from './DocChatProvider';

/** DJ Doc taps the glass: something broke, said once until it is waved away.
 *  The words come from a rule on the controller (doctor/chat/glass-policy.ts). */
export function DocGlass({ className }: { className?: string }) {
  const { glass, lookInto, waveAway, running } = useDocChatState();
  if (!glass) return null;
  return (
    <div role="status" className={cn('flex items-start gap-2 border-[var(--accent)] bg-[var(--card-bg)] py-2.5 pr-1.5 pl-4 text-ink', className)}>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] leading-[1.45]">{glass.text}</p>
        <button
          type="button"
          disabled={running}
          onClick={lookInto}
          className="v3-focus mt-1 cursor-pointer border-0 bg-transparent p-0 text-[13px] font-bold text-[var(--accent)] hover:underline disabled:cursor-default disabled:opacity-50"
        >
          Look into it
        </button>
      </div>
      <button type="button" onClick={waveAway} aria-label="Dismiss" title="Dismiss" className="v3-focus grid size-8 shrink-0 cursor-pointer place-items-center border-0 bg-transparent text-muted hover:text-ink">
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
