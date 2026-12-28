'use client';

// Platter without a GPU: the record from straight above, in plain CSS and SVG,
// where GrooveCanvas can't draw one. It has no groove to go down into.

import { useRef } from 'react';
import { TurntableArm } from './TurntableArm';
import { cn } from '@/lib/cn';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import styles from './Platter.module.css';

/** Ticks round the record, lit where the song has been, from twelve
 *  o'clock clockwise.
 *  Two paths, so a second's tick moves one segment between them and nothing
 *  else is touched; with no length to measure against, none light. */
const RING_TICKS = 72;
function ProgressRing({ ratio }: { ratio: number | null }) {
  const lit = ratio == null ? 0 : Math.round(Math.min(1, Math.max(0, ratio)) * RING_TICKS);
  let on = '', off = '';
  for (let i = 0; i < RING_TICKS; i++) {
    const a = ((i * 360) / RING_TICKS - 90) * (Math.PI / 180);
    const c = Math.cos(a), sn = Math.sin(a);
    const r1 = i < lit ? 49.4 : 48.8;
    const seg = `M${(50 + c * 46.6).toFixed(2)} ${(50 + sn * 46.6).toFixed(2)}L${(50 + c * r1).toFixed(2)} ${(50 + sn * r1).toFixed(2)}`;
    if (i < lit) on += seg; else off += seg;
  }
  return (
    <svg viewBox="0 0 100 100" className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
      <path d={off} className={styles.tick} />
      <path d={on} className={styles.tickLit} />
    </svg>
  );
}

/** Fills its square container, so it scales fluidly. The arm reads --pf, set on
 *  the arm itself. */
export default function FlatDeck({
  playing,
  ratio = null,
  stationName,
  title,
  artist,
}: {
  playing: boolean;
  ratio?: number | null;
  stationName: string;
  title: string;
  artist: string;
}) {
  const armRef = useRef<SVGSVGElement | null>(null);
  useDynamicStyle(armRef, { '--pf': ratio ?? 0 });
  return (
    <div className="[container-type:inline-size] relative aspect-square w-full">
      <ProgressRing ratio={ratio} />

      <div
        className={cn('absolute inset-[6%] rounded-full', styles.vinyl, styles.record, playing && styles.playing)}
        aria-hidden="true"
      >
        <div className="absolute inset-[26.5%] rounded-full border-2 border-[var(--accent)]" />
        <div className="absolute inset-[28%] flex flex-col items-center justify-center gap-[2%] rounded-full border border-[#0c0a09] bg-[#ece5d6] px-[6%] text-center text-[#161412]">
          <span className="font-mono text-[clamp(6px,1.3cqw,9px)] font-bold tracking-[0.26em] text-[var(--accent)]">
            {stationName}
          </span>
          <span className="line-clamp-2 shrink-0 pb-[0.12em] font-display text-[clamp(13px,3.1cqw,22px)] leading-[1.1] font-extrabold italic">
            {title}
          </span>
          <span className="truncate font-mono text-[clamp(5px,1.1cqw,8px)] tracking-[0.2em] text-[#7a736a] uppercase">
            {artist}
          </span>
          <span className="my-[2%] size-[6%] rounded-full bg-[#0c0a09]" />
          <span className="font-mono text-[clamp(5px,0.95cqw,7px)] tracking-[0.22em] text-[#7a736a]">
            SIDE A · 45 RPM
          </span>
        </div>
      </div>

      <div
        className={cn('pointer-events-none absolute inset-[6%] rounded-full', styles.sheen, playing && styles.playing)}
        aria-hidden="true"
      />

      <div
        className="absolute top-1/2 left-1/2 size-[2.3%] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#0c0a09] bg-[#b9b1a1]"
        aria-hidden="true"
      />

      {/* Match the pivot at 86% 19% to .arm transform-origin in Platter.module.css.
          The arm is drawn in its own frame: the pivot at the origin and the
          tube running down +y, turned 18.5° to lie across the record. The
          stylus tip sits 53.3 down that axis, which is what .armLive's sweep
          is tuned to (outer groove to the label's edge), so a redraw keeps
          it there. */}
      <svg
        ref={armRef}
        viewBox="0 0 100 100"
        className={cn(
          'pointer-events-none absolute inset-0 h-full w-full overflow-visible',
          styles.arm,
          playing ? styles.armLive : styles.armRest,
        )}
        aria-hidden="true"
      >
        {/* The arm's shadow on the record and the deck: its silhouette, set
            down and to the right, where the plinth's own shadow falls. */}
        <g transform="translate(87.1 20.7) rotate(18.5)" className={styles.armShade}>
          <line x1="0" y1="-9" x2="0" y2="42" strokeWidth={2.3} strokeLinecap="round" />
          <rect x="-2.7" y="-12.5" width="5.4" height="7" rx="0.9" />
          <rect x="-2.3" y="-5" width="4.6" height="9.5" rx="0.7" transform="translate(0 47) rotate(10)" />
        </g>
        <TurntableArm />
      </svg>
    </div>
  );
}
