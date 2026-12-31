'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMediaQuery } from 'usehooks-ts';
import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuTrigger,
} from '@/components/ui/navigation-menu';
import styles from './landing.module.css';

// The header's Community menu, drawn as a radio's preset bank: the Commons as
// a band across the top, then five presets under a frequency scale whose
// needle moves to the preset under the pointer or the keyboard (CSS :has, in
// landing.module.css). The glyphs are drawn in currentColor, so they follow
// the theme and invert with the preset on hover.

// One stroke style for every glyph: 24 × 24, round joins.
function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      className={styles.cmGlyph}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const PRESETS = [
  {
    href: '/skills',
    tag: 'The Exchange',
    title: 'Skills',
    blurb: 'Segments to teach your DJ.',
    freq: '91.4',
    glyph: (
      <Glyph>
        <path d="M3 12h2M7 8v8M11 5v14M15 9v6M19 11v2M21 12h0" />
      </Glyph>
    ),
  },
  {
    href: '/personas',
    tag: 'The Green Room',
    title: 'Personas',
    blurb: 'DJs to book for your booth.',
    freq: '95.2',
    glyph: (
      <Glyph>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
      </Glyph>
    ),
  },
  {
    href: '/shows',
    tag: 'The Programme Guide',
    title: 'Shows',
    blurb: 'Slots to fill your grid.',
    freq: '98.7',
    glyph: (
      <Glyph>
        <rect x="3" y="5" width="18" height="15" />
        <path d="M3 10h18M9 10v10M15 10v10M8 3v4M16 3v4" />
      </Glyph>
    ),
  },
  {
    href: '/apps',
    tag: 'The Receivers',
    title: 'Apps',
    blurb: 'Players, bots and clients.',
    freq: '102.3',
    glyph: (
      <Glyph>
        <rect x="6" y="2.5" width="12" height="19" rx="2" />
        <path d="M10.5 18.5h3M9.5 8.5a4 4 0 0 1 5 0M8 6.5a6.5 6.5 0 0 1 8 0" />
      </Glyph>
    ),
  },
  {
    href: '/plugins',
    tag: 'The Patch Bay',
    title: 'Plugins',
    blurb: 'Music sources beyond the built-ins.',
    freq: '106.1',
    glyph: (
      <Glyph>
        <path d="M9 3v5M15 3v5M6.5 8h11v3a5.5 5.5 0 0 1-11 0zM12 16.5V21" />
      </Glyph>
    ),
  },
] as const;

// The width at which the header becomes two rows (landing.module.css).
const PHONE = '(max-width: 700px)';

// `triggerClassName` lets the site header set the trigger in its own type.
// `phoneHost` is where the panel is drawn on a phone: the header itself. The
// sections row scrolls sideways there, and iOS Safari clips everything inside a
// scrolling box to it, a fixed panel included, so a panel left in the row opened
// unseen. Chromium's phone emulation shows none of this.
export default function CommunityMenu({
  triggerClassName,
  phoneHost,
}: {
  triggerClassName?: string;
  phoneHost?: HTMLElement | null;
}) {
  const phone = useMediaQuery(PHONE, { initializeWithValue: false });

  const panel = (
    <NavigationMenuContent className={styles.cmPanel}>
      <NavigationMenuLink asChild>
        <Link href="/community" className={styles.cmCommons}>
          <span className={styles.cmTag}>The Commons</span>
          <span className={styles.cmCommonsTitle}>Everything</span>
          <span className={styles.cmCommonsBlurb}>All of it, and who made it.</span>
          <span className={styles.cmCommonsGo} aria-hidden="true">
            Browse it all →
          </span>
        </Link>
      </NavigationMenuLink>

      <div className={styles.cmDial} aria-hidden="true">
        <span className={styles.cmScale} />
        <span className={styles.cmNeedle} />
      </div>

      <ul className={styles.cmPresets}>
        {PRESETS.map((p) => (
          <li key={p.href}>
            <NavigationMenuLink asChild>
              <Link href={p.href} className={styles.cmPreset}>
                <span className={styles.cmTop}>
                  {p.glyph}
                  <span className={styles.cmFreq} aria-hidden="true">
                    {p.freq}
                  </span>
                </span>
                <span className={styles.cmTag}>{p.tag}</span>
                <span className={styles.cmTitle}>{p.title}</span>
                <span className={styles.cmBlurb}>{p.blurb}</span>
              </Link>
            </NavigationMenuLink>
          </li>
        ))}
      </ul>
    </NavigationMenuContent>
  );

  return (
    <NavigationMenu className="bs-masthead-menu">
      <NavigationMenuList>
        <NavigationMenuItem className={styles.cmItem}>
          <NavigationMenuTrigger className={triggerClassName ?? 'bs-masthead-link bs-masthead-trigger'}>
            Community
            <span aria-hidden="true" className="bs-masthead-caret">
              ▾
            </span>
          </NavigationMenuTrigger>

          {phoneHost && phone ? createPortal(panel, phoneHost) : panel}
        </NavigationMenuItem>
      </NavigationMenuList>
    </NavigationMenu>
  );
}
