'use client';

import { useEffect } from 'react';
import { gaEvent, isGaClick } from '@/lib/gaEvents';

// One listener for every link marked with gaClick(). The layout mounts it only
// when gtag.js is on the page.
export default function GaClicks() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-ga]') : null;
      const name = el?.dataset.ga;
      if (isGaClick(name)) gaEvent(name, { label: el?.dataset.gaLabel ?? '' });
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  return null;
}
