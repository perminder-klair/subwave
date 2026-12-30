'use client';

import { ViewTransition, type ReactNode } from 'react';
import { useReducedMotion } from 'motion/react';
import { useLiteMode } from '../../hooks/useLiteMode';

// Moves the page's content, and only that, when the admin route changes. The
// browser photographs the old page and slides the live new one in; the rail and
// top bar hold still (globals.css, ADMIN PAGE TURNS). A rail link names the
// direction (page-turn.ts); any other navigation cross-fades. React skips Back
// and Forward itself, and a `?tab=` change keeps the key, so neither moves.
//
// Lite and reduced motion change pages with no movement, and so does a link in
// the phone's nav drawer, where the drawer sliding away uncovers the new page.

const ENTER = { 'admin-still': 'none', 'admin-next': 'admin-in-up', 'admin-prev': 'admin-in-down', default: 'admin-in' };
const EXIT = { 'admin-still': 'none', 'admin-next': 'admin-out-up', 'admin-prev': 'admin-out-down', default: 'admin-out' };

export default function PageTransition({
  pathname,
  className,
  children,
}: {
  pathname: string | null;
  className?: string;
  children: ReactNode;
}) {
  const { lite } = useLiteMode();
  const still = useReducedMotion() || lite;
  return (
    <ViewTransition
      key={pathname}
      enter={still ? 'none' : ENTER}
      exit={still ? 'none' : EXIT}
      default="none"
    >
      <div className={className}>{children}</div>
    </ViewTransition>
  );
}
