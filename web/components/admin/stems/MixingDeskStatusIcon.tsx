import { Check, CircleDot, CircleHelp, Grid2X2, X, type LucideIcon } from 'lucide-react';

export type MixingDeskStatus = 'ready' | 'unavailable' | 'suitable' | 'verified' | 'unknown';

export function gridStatusLabel(position: string, state: MixingDeskStatus): string {
  const result = state === 'unknown' ? 'waiting for grid data'
    : state === 'unavailable' ? 'not suitable for a stem window' : 'suitable for a stem window';
  return `${position} beat grid: ${result}`;
}

export function cueStatusLabel(direction: 'Incoming' | 'Outgoing', state: MixingDeskStatus): string {
  const result = state === 'unknown' ? 'waiting for cue data'
    : state === 'unavailable' ? 'no cue found' : state === 'verified' ? 'cue verified' : 'cue found';
  return `${direction} Stem Beats cue: ${result}`;
}

export function pairStatusLabel(name: 'Stem Blend' | 'Stem Beats', state: MixingDeskStatus): string {
  const result = state === 'unknown' ? 'waiting for pair status'
    : state === 'verified' ? 'armed for this pair'
      : state === 'suitable' ? 'suitable for this pair'
        : state === 'ready' ? 'ready' : 'unavailable for this pair';
  return `${name}: ${result}`;
}

/** Whether a pair's edge icons show Stem Beats cues rather than beat grids:
 *  when Stem Beats is armed for the pair, or suits it and Stem Blend is not
 *  armed. The desk header and each queue row read it. */
export function showsStemBeatsCues(blend: MixingDeskStatus | undefined, stemBeats: MixingDeskStatus | undefined): boolean {
  return stemBeats === 'verified' || (blend !== 'verified' && stemBeats === 'suitable');
}

export function MixingDeskStatusIcon({ icon: Icon, label, state, grid = false, cue = false, small = false }: {
  icon: LucideIcon;
  label: string;
  state: MixingDeskStatus;
  grid?: boolean;
  cue?: boolean;
  small?: boolean;
}) {
  const active = state === 'ready' || state === 'suitable' || state === 'verified';
  const Mark = state === 'verified' || state === 'ready' ? Check
    : state === 'suitable' ? CircleDot
      : state === 'unavailable' ? X : CircleHelp;
  return <span className={`relative inline-flex ${small ? (grid ? 'w-4' : 'w-3') : (grid ? 'w-7' : 'w-5')} ${small ? 'h-3.5' : 'h-5'} items-center justify-center ${active ? 'text-[var(--accent)]' : 'text-[var(--ink-faint)]'}`}
    role="img" aria-label={label} title={label}>
    {grid ? <><Grid2X2 size={small ? 9 : 14} strokeWidth={1.8} aria-hidden="true" /><Icon size={small ? 8 : 13} strokeWidth={1.8} aria-hidden="true" /></>
      : <span className="relative inline-flex items-center justify-center">
        <Icon size={small ? 11 : 16} strokeWidth={1.8} aria-hidden="true" />
        {cue && <span className={`absolute ${small ? 'top-0 h-1.5' : 'top-0 h-2'} left-1/2 -translate-x-1/2 border-l border-current`} aria-hidden="true" />}
      </span>}
    <span className={`absolute ${small ? '-top-1 -right-1 size-2' : '-top-1 -right-1 size-3'} inline-flex items-center justify-center border border-[var(--card-bg)] bg-[var(--card-bg)] text-ink`} aria-hidden="true">
      <Mark size={small ? 6 : 9} strokeWidth={3} />
    </span>
  </span>;
}
