'use client';

// The grip on the Mixing Desk's playhead: a bead of clear Liquid Glass where
// glass may draw, the same shape in a solid fill where not. It hangs in its own
// strip under the waveform. Never lay glass over the waveform itself: a lens
// there hid what was under "now", the very thing the operator syncs by.
//
// Clear glass over a bare panel looks like nothing, so the playhead's line runs
// on behind the grip for it to bend. The playhead is the backdrop: it moves with
// the grip, so the picture holds still while the two travel.
//
// It is only the look. The handle around it takes the pointer and the keys, so
// the glass listens for hover and press there.

import { useRef } from 'react';
import { GlassLayer, type GlassOptics } from '../../liquid-glass/glass-layer';
import { useGlassOn } from '../../../hooks/useGlassOn';
import { useGlassRemeasure } from '../../../hooks/useGlassRemeasure';
import styles from './NowPlayingWaveform.module.css';

const OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.8,
  zoom: 1.5,
  rimShine: 1,
  rim: 1.4,
  shadow: 1.1,
  // White light alone is lost on pale paper, so there the edge is drawn too.
  outlineAlpha: 0.45,
  dark: { outlineAlpha: 0 },
};

export function PlayheadGrip({ syncing }: { syncing: boolean }) {
  const glass = useGlassOn();
  const ref = useRef<HTMLSpanElement>(null);
  useGlassRemeasure(ref, glass, syncing);
  return (
    <span ref={ref} data-glass-host={glass ? '' : undefined} className={styles.playheadGrip} aria-hidden="true">
      {glass
        ? <GlassLayer material="clear" backdrop="[data-playhead]" trigger="[role=slider]" tint={0.08} pull={false} optics={OPTICS} />
        : <i />}
    </span>
  );
}
