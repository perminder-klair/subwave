'use client';

// Tells a vendored Liquid Glass host to read its colours again. The engine
// reads them the moment the theme switches, before the page has settled on the
// new ones, and would keep the old theme's; it also can't see a colour that is
// set through an inline style. `glass-measure` is the engine's own event for this.

import { useEffect, type RefObject } from 'react';
import { watchTheme } from '../lib/theme-rgb';

/** Just past the 150 ms colour transitions the admin's controls use. */
const SETTLE_MS = 200;

export function useGlassRemeasure(ref: RefObject<HTMLElement | null>, on: boolean, colour?: unknown): void {
  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remeasure = () => {
      clearTimeout(timer);
      timer = setTimeout(() => ref.current?.dispatchEvent(new Event('glass-measure')), SETTLE_MS);
    };
    remeasure();
    const stop = watchTheme(remeasure);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [ref, on, colour]);
}
