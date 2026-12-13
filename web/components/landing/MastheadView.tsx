'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/cn';
import CommunityMenu from './CommunityMenu';
import Wordmark from './Wordmark';
import { useOnAir } from './onAir';
import styles from './landing.module.css';

const LINKS = [
  { href: '/desktop', label: 'Desktop' },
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

  return (
    <header className={styles.header}>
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
    </header>
  );
}
