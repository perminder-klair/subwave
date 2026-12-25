'use client';

import { useState } from 'react';
import type { Live } from './useStationsLive';
import styles from './stations.module.css';

// The sleeve of the song a station is playing, as the stamp on its card. With no
// sleeve to show (it is off the air, or the song has none) the stamp is the
// station's own: its initial on a record. The song is always in words beside it,
// so the picture is hidden from a screen reader.
export default function Stamp({
  name,
  live,
  eager = false,
}: {
  name: string;
  live: Live;
  eager?: boolean;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const cover = live.cover && live.cover !== broken ? live.cover : null;
  return (
    <span className={styles.stampEdge} aria-hidden="true">
      <span className={styles.stamp}>
        {cover ? (
          <img
            key={cover}
            src={cover}
            alt=""
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setBroken(cover)}
          />
        ) : (
          <svg viewBox="0 0 100 100" className={styles.issue}>
            <rect width="100" height="100" />
            <circle cx="50" cy="50" r="43" className={styles.issueDisc} />
            <circle cx="50" cy="50" r="38" />
            <circle cx="50" cy="50" r="34" />
            <circle cx="50" cy="50" r="30" />
            <circle cx="50" cy="50" r="25" className={styles.issueLabel} />
            <text x="50" y="62" textAnchor="middle">
              {[...name].find((c) => /[\p{L}\p{N}]/u.test(c)) ?? '~'}
            </text>
          </svg>
        )}
      </span>
    </span>
  );
}
