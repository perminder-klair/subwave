'use client';

import Link from 'next/link';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { defaultStationClient } from '@/lib/stationClient';
import Wordmark from './Wordmark';
import { useOnAir, type OnAir } from './onAir';
import styles from './landing.module.css';

// What this station is playing, as a card beside the pitch: the proof that it
// is a real station before anyone scrolls. It renders only once the station
// has answered with a track, so an unreachable or off-air station shows the
// pitch alone. A cover that fails to load leaves the drawn disc in its place.
function OnAirCard({ onAir }: { onAir: OnAir }) {
  const [coverFailed, setCoverFailed] = useState<string | null>(null);
  const cover =
    onAir.coverId && coverFailed !== onAir.coverId
      ? defaultStationClient.coverUrl(onAir.coverId)
      : null;
  const hostLine = onAir.host
    ? `with ${onAir.host}${onAir.show ? ` on ${onAir.show}` : ''}`
    : onAir.show;

  return (
    <Link
      href="/listen"
      className={styles.airCard}
      aria-label={`On air now: ${onAir.title}${onAir.artist ? ` by ${onAir.artist}` : ''}. Listen`}
    >
      <span className={styles.airCover} aria-hidden="true">
        {cover ? (
          <img src={cover} alt="" onError={() => setCoverFailed(onAir.coverId)} />
        ) : (
          <span className={styles.disc} />
        )}
      </span>
      <span className={styles.airText}>
        <span className={styles.airLabel}>
          <span className={styles.dot} aria-hidden="true" />
          On air now
        </span>
        <span className={styles.airTitle}>{onAir.title}</span>
        {onAir.artist ? <span className={styles.airArtist}>{onAir.artist}</span> : null}
        {hostLine ? <span className={styles.airHost}>{hostLine}</span> : null}
      </span>
      <span className={styles.airPlay} aria-hidden="true">
        ▶
      </span>
    </Link>
  );
}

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
            {/* A plain anchor: this page answers at / and at /landing, and a
                routed link to either one reloads it at the top. */}
            <a href="#tune-in" className={styles.btnPaper}>
              Get the apps <span aria-hidden="true">↓</span>
            </a>
          </div>
          <p className={styles.heroApps}>Apps for macOS, Windows, Linux, iPhone and Android</p>
        </div>
        <div className={styles.heroSide}>
          <p className={styles.heroSub}>
            One stream. Everyone tuned in hears the same thing at the same time. It plays from your
            music library, on your box.
          </p>
          {onAir ? <OnAirCard onAir={onAir} /> : null}
        </div>
      </div>

      <p className={styles.heroAir}>
        <span className={styles.dot} aria-hidden="true" />
        <span>This is the player, live</span>
        <span className={styles.heroDown} aria-hidden="true">
          ↓
        </span>
      </p>
    </section>
  );
}
