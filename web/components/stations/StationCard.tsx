'use client';

import { memo } from 'react';
import type { Station } from '@/lib/stations';
import { cityOf, hostLabel } from './place';
import Stamp from './Stamp';
import styles from './stations.module.css';
import type { Signal } from './useReceiver';
import type { Live } from './useStationsLive';
import type { Light } from './world';

// One station as a reception card, the postcard a radio station sends a listener
// who wrote in to say they heard it. Its ground is the light over the station
// now: dark after dark, light by day. The stamp is the song it is playing.

/** What the card says where the song would go. */
export function statusLine(live: Live): string {
  switch (live.status) {
    case 'on':
      return 'On the air';
    case 'off':
      return 'Off the air';
    case 'silent':
      return 'No answer from this station';
    case 'blocked':
      return 'Open the station to hear it';
    default:
      return 'Checking the signal';
  }
}

function monthOf(submitted: string | undefined): string | null {
  const at = submitted ? Date.parse(submitted) : NaN;
  if (Number.isNaN(at)) return null;
  return new Date(at).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** A few degrees either way, the same for a station every time. */
function tilt(slug: string): number {
  let n = 0;
  for (const c of slug) n = (n * 31 + c.charCodeAt(0)) % 997;
  return (n % 29) - 14;
}

function Postmark({ station }: { station: Station }) {
  const month = monthOf(station.submitted);
  const ring = `postmark-${station.slug}`;
  return (
    <svg className={styles.postmark} viewBox="0 0 150 84" aria-hidden="true">
      <g transform={`rotate(${tilt(station.slug)} 75 42)`}>
        <path id={ring} d="M42 42m-28 0a28 28 0 1 1 56 0" fill="none" />
        <circle cx="42" cy="42" r="39" />
        <circle cx="42" cy="42" r="23" />
        <path d="M84 24q8-6 16 0t16 0 16 0 16 0M86 36q8-6 16 0t16 0 16 0 14 0M86 48q8-6 16 0t16 0 16 0 14 0M84 60q8-6 16 0t16 0 16 0 16 0" />
        <text className={styles.postmarkCity}>
          <textPath href={`#${ring}`} startOffset="50%" textAnchor="middle">
            {cityOf(station).slice(0, 16)}
          </textPath>
        </text>
        {month ? (
          <text x="42" y="45" textAnchor="middle" className={styles.postmarkDate}>
            {month}
          </text>
        ) : null}
      </g>
    </svg>
  );
}

function StationCard({
  station,
  live,
  light,
  words,
  signal,
  href,
  onListen,
  onStop,
}: {
  station: Station;
  live: Live;
  light: Light;
  /** The sky there, "After dark", when the station gave coordinates. */
  words: string | null;
  signal: Signal | null;
  /** Where its own player is. */
  href: string;
  onListen: (station: Station) => void;
  onStop: () => void;
}) {
  const heard = signal === 'playing' || signal === 'tuning';
  const month = monthOf(station.submitted);
  return (
    <li className={styles.card} data-light={light} data-heard={heard || undefined}>
      <div className={styles.cardTop}>
        <div className={styles.cardName}>
          <h3>
            <a href={href}>{station.name}</a>
          </h3>
          {station.location ? <p>{station.location}</p> : null}
          {words ? <p>{words}</p> : null}
        </div>
        <div className={styles.cardStamp}>
          <Stamp name={station.name} live={live} />
          <Postmark station={station} />
        </div>
      </div>

      {station.description ? <p className={styles.cardNote}>{station.description}</p> : null}

      <dl className={styles.cardFacts}>
        <div>
          <dt>Playing</dt>
          <dd>
            {live.title ? (
              <>
                <strong>{live.title}</strong>
                {live.artist ? ` by ${live.artist}` : null}
              </>
            ) : (
              statusLine(live)
            )}
          </dd>
        </div>
        {station.genre ? (
          <div>
            <dt>Plays</dt>
            <dd>{station.genre}</dd>
          </div>
        ) : null}
        {station.operator ? (
          <div>
            <dt>Run by</dt>
            <dd>
              {station.operator}
              {month ? `, listed ${month}` : null}
            </dd>
          </div>
        ) : null}
      </dl>

      <div className={styles.cardActs}>
        {live.status === 'blocked' ? null : (
          <button
            type="button"
            className={styles.key}
            onClick={() => (heard ? onStop() : onListen(station))}
            aria-label={`${heard ? 'Stop' : 'Listen to'} ${station.name}`}
          >
            <span aria-hidden="true">{heard ? '■' : '▶'}</span>
            {signal === 'tuning' ? 'Tuning in' : heard ? 'Stop' : signal === 'lost' ? 'Try again' : 'Listen'}
          </button>
        )}
        <a href={href} className={styles.site} aria-label={`Open ${station.name}`}>
          <span>{hostLabel(station.url)}</span> <span aria-hidden="true">↗</span>
        </a>
      </div>
    </li>
  );
}

export default memo(StationCard);
