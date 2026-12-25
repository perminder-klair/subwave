import Link from 'next/link';
import { cn } from '@/lib/cn';
import { gaClick } from '@/lib/gaEvents';
import Wordmark from './Wordmark';
import styles from './landing.module.css';

// The pitch, then the two ways in, then straight into the player. What is on
// air is left to the header's chip and the player itself.
export default function Hero() {
  return (
    <section className={cn(styles.hero, styles.hot)}>
      <h1 className={styles.heroMark}>
        <Wordmark size="hero" />
      </h1>

      <div className={styles.heroSay}>
        <p className={styles.heroLine}>A radio station of your own, with an AI DJ on the desk.</p>
        <p className={styles.heroSub}>
          One stream. Everyone tuned in hears the same thing at the same time. Free, open source and
          self-hosted. It plays your own music from Navidrome, Jellyfin, Plex or a folder.
        </p>
      </div>

      <div className={styles.heroActs}>
        <Link href="/setup" className={styles.btn} {...gaClick('setup_click', 'hero')}>
          Set up your station <span aria-hidden="true">→</span>
        </Link>
        {/* A plain anchor: this page answers at / and at /landing, and a
            routed link to either one reloads it at the top. */}
        <a href="#tune-in" className={styles.btnPaper} {...gaClick('get_apps_click', 'hero')}>
          Get the apps <span aria-hidden="true">↓</span>
        </a>
        <p className={styles.heroApps}>Apps for macOS, Windows, Linux, iPhone and Android</p>
      </div>
    </section>
  );
}
