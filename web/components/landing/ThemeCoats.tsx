'use client';

import { useRef } from 'react';
import type { Theme } from '@/lib/theme';
import { useThemeSwitcher } from '../ThemeProvider';
import { useDynamicStyle } from '../../hooks/useDynamicStyle';
import styles from './landing.module.css';

// One theme as a button painted in its own paper, ink and accent, whatever is
// painted around it. `useDynamicStyle` sets the colours without the
// (lint-banned) inline `style` prop.
function Coat({ theme, on, pick }: { theme: Theme; on: boolean; pick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const t = theme.tokens;
  useDynamicStyle(ref, {
    '--coat-bg': t['--bg'],
    '--coat-ink': t['--ink'],
    '--coat-accent': t['--accent'],
  });
  return (
    <button ref={ref} type="button" className={styles.coat} aria-pressed={on} onClick={pick}>
      <span className={styles.coatStripe} aria-hidden="true" />
      <span className={styles.coatName}>{theme.name}</span>
    </button>
  );
}

// "Try a coat of paint on this page": the station's real themes, each one a
// button that repaints the whole site for this browser. It is the listener's
// own override, the same one the player's Appearance menu sets, so picking the
// station's theme again clears it. Renders nothing until the registry is read,
// and carries its own prompt so the page never promises coats it cannot show.
export default function ThemeCoats() {
  const sw = useThemeSwitcher();
  if (!sw || sw.themes.length === 0) return null;
  return (
    <div className={styles.coatsWrap}>
      <p id="coats-label" className={styles.coatsLabel}>
        Now try a coat of paint. Each one repaints this whole page.
      </p>
      <div role="group" aria-labelledby="coats-label" className={styles.coats}>
        {sw.themes.map((theme) => (
          <Coat
            key={theme.id}
            theme={theme}
            on={theme.id === sw.effectiveId}
            pick={() => sw.setOverride(theme.id === sw.stationActiveId ? null : theme.id)}
          />
        ))}
      </div>
    </div>
  );
}
