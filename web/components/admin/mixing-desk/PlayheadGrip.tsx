'use client';

// The grip on the Mixing Desk's playhead: a bead of tinted Liquid Glass where
// glass may draw, the same shape in a solid fill where not. It hangs in its own
// strip under the waveform. Never lay glass over the waveform itself: a lens
// there hid what was under "now", the very thing the operator syncs by.
//
// It is only the look. The handle around it takes the pointer and the keys, so
// the glass listens for hover and press there.

import { useRef } from 'react';
import { GlassLayer, type GlassOptics } from '../../liquid-glass/glass-layer';
import { useGlassOn } from '../../../hooks/useGlassOn';
import { useGlassRemeasure } from '../../../hooks/useGlassRemeasure';
import styles from './NowPlayingWaveform.module.css';

const OPTICS: GlassOptics = { shadow: 0.6, rim: 1.3 };

export function PlayheadGrip({ syncing }: { syncing: boolean }) {
  const glass = useGlassOn();
  const ref = useRef<HTMLSpanElement>(null);
  useGlassRemeasure(ref, glass, syncing);
  return (
    <span ref={ref} data-glass-host={glass ? '' : undefined} className={styles.playheadGrip} aria-hidden="true">
      {glass && <GlassLayer material="tinted" trigger="[role=slider]" pull={false} optics={OPTICS} />}
      <i />
    </span>
  );
}
