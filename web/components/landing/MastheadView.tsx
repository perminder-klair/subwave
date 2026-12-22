'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import Chapters from './Chapters';
import CommunityMenu from './CommunityMenu';
import Wordmark from './Wordmark';
import { useOnAir } from './onAir';
import styles from './landing.module.css';

const LINKS = [
  { href: '/studio', label: 'Studio' },
  { href: '/manual', label: 'Manual' },
  { href: '/setup', label: 'Setup' },
] as const;

// The chip at the end of the bar: what is on air on this station, and the way
// in to it from any page. Before the first read, and when the station is off
// air or unreachable, it is a plain Listen button.
function OnAirChip() {
  const onAir = useOnAir();
  return (
    <Link
      href="/listen"
      className={styles.chip}
      aria-label={onAir ? `On air now: ${onAir.title}${onAir.artist ? ` by ${onAir.artist}` : ''}. Listen` : 'Listen'}
    >
      <span className={styles.dot} aria-hidden="true" />
      <span className={styles.chipText}>
        {onAir ? (
          <>
            {onAir.title}
            {onAir.artist ? <span className={styles.chipArtist}> · {onAir.artist}</span> : null}
          </>
        ) : (
          'Listen'
        )}
      </span>
      <span aria-hidden="true">▶</span>
    </Link>
  );
}

// The header's two scroll states. `scrolled` turns the flat bar into the inset
// glass one once the page has left its top. `tucked` slides it away while the
// reader scrolls down past the first screen and brings it back on any scroll
// up; the stylesheet keeps it out while it holds focus or an open menu, so a
// keyboard user or a hovering pointer never loses it. One read per frame.
const SCROLLED_AT = 8;
const TUCK_AFTER = 480;
const TUCK_DELTA = 6;

function useHeaderScroll() {
  const [scrolled, setScrolled] = useState(false);
  const [tucked, setTucked] = useState(false);

  useEffect(() => {
    let last = window.scrollY;
    let frame = 0;
    const read = () => {
      frame = 0;
      const y = window.scrollY;
      setScrolled(y > SCROLLED_AT);
      if (y < TUCK_AFTER) setTucked(false);
      else if (y - last > TUCK_DELTA) setTucked(true);
      else if (last - y > TUCK_DELTA) setTucked(false);
      if (Math.abs(y - last) > TUCK_DELTA || y < TUCK_AFTER) last = y;
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return { scrolled, tucked };
}

// The site header, shared by every public page: the nameplate, the sections,
// and the on-air chip. Server pages render it through Masthead.tsx, which
// decides `cloud` from the runtime SITE_URL; a client caller (app/error.tsx)
// imports this directly and gets no Cloud link, since SITE_URL never reaches
// the browser bundle. `dock` is the landing page's: its hero carries the big
// nameplate, so the small one fades in only once that has scrolled away.
export default function MastheadView({
  cloud = false,
  dock = false,
}: {
  cloud?: boolean;
  dock?: boolean;
}) {
  const pathname = usePathname() ?? '';
  const current = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`) ? 'page' : undefined;
  const { scrolled, tucked } = useHeaderScroll();

  return (
    <header
      className={styles.header}
      data-scrolled={scrolled ? 'true' : undefined}
      data-tucked={tucked ? 'true' : undefined}
    >
      <Wordmark size="small" className={cn(dock && styles.dock)} />

      <nav aria-label="Primary" className={styles.nav}>
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} className={styles.navLink} aria-current={current(l.href)}>
            {l.label}
          </Link>
        ))}
        <CommunityMenu triggerClassName={styles.navLink} />
        <Link href="/news" className={styles.navLink} aria-current={current('/news')}>
          News
        </Link>
        {cloud && (
          <Link href="/cloud" className={styles.navLink} aria-current={current('/cloud')}>
            Cloud
          </Link>
        )}
        <a
          href="https://github.com/perminder-klair/subwave"
          target="_blank"
          rel="noreferrer"
          className={styles.navLink}
        >
          GitHub <span aria-hidden="true">↗</span>
        </a>
      </nav>

      <OnAirChip />
      <span className={styles.progress} aria-hidden="true" />
      {dock && <Chapters />}
    </header>
  );
}
