'use client';

import { useEffect, useRef } from 'react';
import { Disc3 } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { useLiteMode } from '@/hooks/useLiteMode';
import { useCoverThumb } from '@/hooks/useCoverThumb';
import { ADMIN_API_URL } from '@/lib/adminAuth';
import { TurntableArm } from '../../skins/platter/TurntableArm';
import styles from './FlowRecord.module.css';
import { armAngle, flowBands, FLOW_ARM_PIVOT } from './flow-record-geometry';

export function FlowRecord({ trackId, index, size, label, startedAt, duration, durations, syncOffsetMs }: {
  trackId?: string; index: number; size: number; label: string;
  startedAt: number; duration: number; durations?: number[]; syncOffsetMs: number;
}) {
  const cover = useCoverThumb(trackId ? `${ADMIN_API_URL}/cover/${encodeURIComponent(trackId)}` : null);
  const arm = useRef<SVGGElement>(null);
  const bands = flowBands(size, durations);
  const band = bands[index];
  const { lite } = useLiteMode();
  const reduced = useReducedMotion();
  useEffect(() => {
    let frame = 0;
    let lastPaint = 0;
    // Position the shared arm at the deck pivot and rotate it to the groove radius.
    const paint = () => {
      const fraction = startedAt && duration > 0
        ? Math.max(0, Math.min(1, (Date.now() + syncOffsetMs - startedAt) / (duration * 1000))) : 0;
      if (!band) return;
      const radius = band.outer + (band.inner - band.outer) * fraction;
      const angle = armAngle(radius);
      arm.current?.setAttribute('transform', `translate(${FLOW_ARM_PIVOT[0]} ${FLOW_ARM_PIVOT[1]}) rotate(${angle})`);
    };
    const tick = (now: number) => {
      if (now - lastPaint >= 250) { paint(); lastPaint = now; }
      frame = requestAnimationFrame(tick);
    };
    if (lite || reduced) { paint(); return; }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [startedAt, duration, syncOffsetMs, band?.outer, band?.inner, lite, reduced]);
  return <div className={styles.record}>
    <div className={styles.deck} data-still={lite || !!reduced || undefined} aria-hidden="true">
      <div className={styles.vinyl}>
        <div className={styles.grooves} />
        <svg viewBox="0 0 100 100" className={styles.bands}>
          {bands.map(({ outer, inner }, i) => <g key={i}>
            <circle cx="50" cy="50" r={(outer + inner) / 2} strokeWidth={Math.max(0.25, outer - inner - 1.6)}
              className={`${styles.band} ${i === index ? styles.active : i < index ? styles.done : styles.upcoming}`} />
            {i > 0 && <>
              <circle cx="50" cy="50" r={outer} className={styles.divider} />
              <circle cx="50" cy="50" r={outer - 0.9} className={styles.dividerLight} />
            </>}
          </g>)}
        </svg>
        <div className={styles.label}>
          {cover.src ? <img key={cover.src} src={cover.src} alt="" onLoad={cover.onLoad} onError={cover.onError} />
            : <Disc3 className={styles.fallback} />}
        </div>
        <svg viewBox="0 0 100 100" className={styles.bandNumbers}>
          {bands.map(({ outer, inner }, i) => outer - inner >= 5 && <text key={i}
            x={50 - (outer + inner) / 2} y="50" className={i === index ? styles.numberActive : styles.number}>
            {i + 1}
          </text>)}
        </svg>
        <span className={styles.spindle} />
      </div>
      <svg viewBox="0 0 100 100" className={styles.arm}>
        <g ref={arm} transform={`translate(${FLOW_ARM_PIVOT[0]} ${FLOW_ARM_PIVOT[1]}) rotate(${armAngle(band?.outer ?? 46)})`}><TurntableArm pivot={[0, 0]} angle={0} /></g>
      </svg>
    </div>
    <p className={styles.caption} title={label}>Flow · {index + 1}/{size}</p>
  </div>;
}
