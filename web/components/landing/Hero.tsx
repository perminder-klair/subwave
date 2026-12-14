'use client';

import Link from 'next/link';
import { cn } from '@/lib/cn';
import Wordmark from './Wordmark';
import { useOnAir } from './onAir';
import styles from './landing.module.css';

export default function Hero() {
  const onAir = useOnAir();
  return (
    <section className={cn(styles.hero, styles.hot)}>
      <h1 className={styles.heroMark}>
        <Wordmark size="hero" />
      </h1>

      <div className={styles.heroSay}>
        <div className={styles.heroLead}>
          <p className={styles.heroLine}>A radio station of your own, with an AI DJ on the desk.</p>
          <div className={styles.heroActs}>
            <Link href="/setup" className={styles.btn}>
              Set up your station <span aria-hidden="true">→</span>
            </Link>
            <Link href="/landing#tune-in" className={styles.btnPaper}>
              Get the apps <span aria-hidden="true">↓</span>
            </Link>
          </div>
          <p className={styles.heroApps}>Apps for macOS, Windows, Linux, iPhone and Android</p>
        </div>
        <p className={styles.heroSub}>
          One stream. Everyone tuned in hears the same thing at the same time. It plays from your
          music library, on your box.
        </p>
      </div>

      <p className={styles.heroAir} aria-live="polite">
        <span className={styles.dot} aria-hidden="true" />
        {onAir ? (
          <span>
            On air now: {onAir.title}
            {onAir.artist ? <span> · {onAir.artist}</span> : null}
            {onAir.host ? <span>, with {onAir.host}</span> : null}
          </span>
        ) : (
          <span>This is the player, live</span>
        )}
        <span className={styles.heroDown} aria-hidden="true">
          ↓
        </span>
      </p>
    </section>
  );
}
