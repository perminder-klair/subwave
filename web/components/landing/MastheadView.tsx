'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import Chapters from './Chapters';
import CommunityMenu from './CommunityMenu';
import Wordmark from './Wordmark';
import { UNFOLDED, stepFold } from './headerFold';
import { useOnAir } from './onAir';
import styles from './landing.module.css';

const LINKS = [
  { href: '/studio', label: 'Studio' },
  { href: '/manual', label: 'Manual' },
  { href: '/setup', label: 'Setup' },
] as const;

// The chip at the end of the bar: what is on air on this station, and the way
// in to it from any page. Before the first read, and when the station is off
// air or unreachable, it is a plain Listen button. On a phone it draws in to
// its play key while the bar is naming a section (the stylesheet's `.chip`).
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

// `scrolled` lights the dial along the bar's lower edge once the page has left
// its top. `folded` puts the sections away while the reader scrolls down
// (headerFold.ts has the rule). One read per frame, and a render only when one
// of the two flips.
const SCROLLED_AT = 8;

function useHeaderScroll() {
  const [scrolled, setScrolled] = useState(false);
  const [folded, setFolded] = useState(false);

  useEffect(() => {
    let fold = { ...UNFOLDED, y: window.scrollY };
    let frame = 0;
    const read = () => {
      frame = 0;
      const y = window.scrollY;
      fold = stepFold(fold, y, document.documentElement.scrollHeight - window.innerHeight);
      setScrolled(y > SCROLLED_AT);
      setFolded(fold.folded);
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

  return { scrolled, folded };
}

// The site header, shared by every public page: the nameplate, the sections,
// and the on-air chip. The nameplate and the chip are always on screen; only
// the sections fold. Server pages render it through Masthead.tsx, which decides
// `cloud` from the runtime SITE_URL; a client caller (app/error.tsx) imports
// this directly and gets no Cloud link, since SITE_URL never reaches the
// browser bundle. `dock` is the landing page's: it has chapters to name, and
// they take the sections' place while the page is being read.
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
  const { scrolled, folded } = useHeaderScroll();

  return (
    <header
      className={styles.header}
      data-scrolled={scrolled ? 'true' : undefined}
      data-folded={folded ? 'true' : undefined}
    >
      {/* The bar's ground. A real element with a background-color of its own:
          Safari reads the colour behind the clock and the battery from it. */}
      <span className={styles.plate} aria-hidden="true" />

      <Wordmark size="small" />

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

      {dock && <Chapters folded={folded} />}
      <OnAirChip />

      <span className={styles.edge} aria-hidden="true">
        <span className={styles.gauge} />
      </span>
    </header>
  );
}
