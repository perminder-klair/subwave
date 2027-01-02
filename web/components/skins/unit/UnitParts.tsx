'use client';

// SW-9's hardware: the keys, the knobs, the display fader, the grille and the
// two readouts that tick. UnitSkin.tsx arranges them.

import { memo, useRef, type PointerEvent, type ReactNode } from 'react';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import { useElapsed } from '@/hooks/useElapsed';
import { cn } from '@/lib/cn';
import { fmtTime } from '@/lib/format';
import { progressRatio } from '../shared';
import { useDial, type Dial } from '../useDial';
import type { DisplayMode } from './display';
import styles from './Unit.module.css';

export type Led = 'on' | 'off' | 'blink' | 'voice';

const LED: Record<Led, string | undefined> = {
  on: styles.ledOn,
  off: styles.ledOff,
  blink: cn(styles.ledOn, styles.ledBlink),
  voice: styles.ledVoice,
};

export function HardKey({ label, onClick, down = false, pressed, accent, led, small, aria, className }: {
  label: string;
  onClick: () => void;
  /** Drawn pushed in. */
  down?: boolean;
  /** What a screen reader is told, where that isn't `down`. */
  pressed?: boolean;
  accent?: boolean;
  led?: Led;
  /** The phone's short keys. */
  small?: boolean;
  aria: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={aria}
      aria-pressed={pressed ?? down}
      className={cn(
        'v3-focus relative flex cursor-pointer items-center justify-center border-0 font-mono font-bold uppercase',
        accent ? (down ? styles.keyAccentDown : styles.keyAccent) : (down ? styles.keyDown : styles.key),
        small ? 'text-[12px] tracking-[0.14em]' : 'text-[15px] tracking-[0.16em]',
        className,
      )}
    >
      {label}
      {led && (
        <span
          className={cn(LED[led], 'absolute rounded-full', small ? 'right-3 bottom-2.5 size-[7px]' : 'right-3.5 bottom-3 size-[9px]')}
          aria-hidden="true"
        />
      )}
    </button>
  );
}

const CAPTION = 'font-mono text-[9px] font-bold tracking-[0.16em] whitespace-nowrap uppercase';

/** The pointer's angle is set on the knob's own face. On the skin's root, as
 *  it was, every pointermove of a drag restyled the whole receiver. */
export function Knob({ caption, readout, angle, dial, accent, phone }: {
  caption: string;
  /** Takes the caption's place while the knob is turned. */
  readout: string;
  /** Where the pointer sits, as a CSS angle. */
  angle: string;
  dial: Dial<HTMLDivElement>;
  accent?: boolean;
  phone?: boolean;
}) {
  const faceRef = useRef<HTMLDivElement | null>(null);
  useDynamicStyle(faceRef, { '--rot': angle });
  return (
    <div className="flex min-w-0 flex-col items-center gap-3">
      <div
        {...dial.props}
        className={cn(
          styles.knobOuter,
          'v3-focus flex cursor-grab touch-none items-center justify-center select-none active:cursor-grabbing',
          phone ? 'size-24' : 'size-[108px]',
        )}
      >
        <div ref={faceRef} className={cn(styles.knobInner, 'flex items-center justify-center', phone ? 'size-[70px]' : 'size-[78px]')}>
          <span className={cn(accent ? styles.knobMarkAccent : styles.knobMark, phone ? 'h-[7px] w-12' : 'h-2 w-[54px]')} />
        </div>
      </div>
      <span className={cn(styles.engravedSoft, CAPTION)}>{dial.turning ? readout : caption}</span>
    </div>
  );
}

/** Picks what the window shows. The labels are part of the control, so a
 *  press on a word goes to its stop. */
export function DisplayFader({ stops, mode, onChange }: {
  stops: DisplayMode[];
  mode: DisplayMode;
  onChange: (mode: DisplayMode) => void;
}) {
  const last = stops.length - 1;
  const at = Math.max(0, stops.indexOf(mode));
  const dial = useDial<HTMLDivElement>({
    label: 'Display',
    value: at,
    onChange: i => { const next = stops[i]; if (next) onChange(next); },
    valueText: mode,
    min: 0,
    max: last,
    step: 1,
    axis: 'x',
    dragPx: el => el.getBoundingClientRect().width / Math.max(1, last),
    wheelPx: 60,
    jump: (e: PointerEvent<Element>) => {
      const r = e.currentTarget.getBoundingClientRect();
      return Math.round(((e.clientX - r.left) / r.width) * last);
    },
  });
  const capRef = useRef<HTMLDivElement | null>(null);
  useDynamicStyle(capRef, { '--at': at / Math.max(1, last) });
  return (
    <div {...dial.props} className="v3-focus flex w-full cursor-pointer touch-none flex-col gap-3 select-none">
      <div className="relative flex h-[34px] w-full items-center" aria-hidden="true">
        <div className="absolute inset-x-[15px] top-0 flex justify-between">
          {stops.map(s => <span key={s} className={cn(styles.faderTick, 'h-1.5 w-px')} />)}
        </div>
        <div className={cn(styles.faderSlot, 'h-2 w-full')} />
        <div ref={capRef} className={cn(styles.faderCap, 'absolute top-1/2 size-[30px] -translate-y-1/2')} />
      </div>
      <div className={cn(styles.engravedSoft, CAPTION, 'flex w-full justify-between')}>
        {/* Equal shares, so the middle word sits under the middle stop. */}
        {stops.map((s, i) => (
          <span key={s} className={cn('flex-1', i === last ? 'text-right' : i > 0 && 'text-center', s === mode && 'text-[var(--ink)]')}>
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The on-air cover rides the root's --u-cover var and paints through the
 *  perforation as a halftone. While the DJ talks the cone behind it glows. */
export function Grille({ hasArt, talking, className }: { hasArt: boolean; talking: boolean; className?: string }) {
  return (
    <div className={cn(styles.grille, 'relative overflow-hidden', className)} aria-hidden="true">
      {hasArt && <div className={cn(styles.grilleWash, 'absolute inset-0')} />}
      {hasArt && (
        <div className={cn(styles.grilleArt, 'absolute inset-0')}>
          <div className={styles.grilleArtBox} />
        </div>
      )}
      <div className={cn(styles.grilleVoice, talking && styles.grilleVoiceOn, 'absolute inset-0')} />
      <div className={cn(styles.grilleShade, 'pointer-events-none absolute inset-0')} />
    </div>
  );
}

/** "1:23 / 4:56 · 84 BPM · 8A". The time ticks every second, so this leaf owns
 *  the tick (useElapsed says why) and the receiver round it stays still. */
export const TrackLine = memo(function TrackLine({ startedAt, duration, facts, note }: {
  startedAt: number | null;
  duration: number | undefined;
  facts: string;
  /** Said instead of the time: off air, or still tuning. */
  note: string | null;
}) {
  const elapsed = useElapsed(note ? null : startedAt);
  if (note) return <>{note}</>;
  const time: ReactNode = duration ? `${fmtTime(elapsed)} / ${fmtTime(duration)}` : `${fmtTime(elapsed)} · live`;
  return <>{time}{facts && ` · ${facts}`}</>;
});

/** The progress bar, which carries --pf on itself: on the skin's root, the
 *  once-a-second change restyled every node of the receiver. */
export const TrackProgress = memo(function TrackProgress({ startedAt, duration }: {
  startedAt: number | null;
  duration: number | undefined;
}) {
  const ratio = progressRatio(useElapsed(startedAt), duration);
  const ref = useRef<HTMLDivElement | null>(null);
  useDynamicStyle(ref, { '--pf': ratio ?? 0 });
  return (
    <div ref={ref} className={cn(styles.progTrack, 'relative h-1.5 flex-none')}>
      <div
        className={cn(
          'absolute inset-y-0 left-0',
          ratio == null ? 'w-full bg-[var(--accent)] opacity-40' : styles.progFill,
        )}
      />
    </div>
  );
});
