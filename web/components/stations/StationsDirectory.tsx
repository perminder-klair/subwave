'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Station } from '@/lib/stations';
import Dial, { type DialHandle } from './Dial';
import type { Land } from './land';
import { cityOf, drawnFor, hostLabel, westToEast } from './place';
import Stamp from './Stamp';
import StationCard, { statusLine } from './StationCard';
import styles from './stations.module.css';
import { useReceiver } from './useReceiver';
import { useStationsLive } from './useStationsLive';
import { MAP_H, MAP_W, nightPath, project, skyOver } from './world';

// The stations page: a world receiver and a wall of reception cards. One light
// runs through all of it. The map is cut along the real edge of the night, and
// everything that stands for one station, its panel and its card, takes the
// ground of the sky over that station now.

/** How long the dial rests on a station before the radio follows it there. */
const SETTLE_MS = 450;

export default function StationsDirectory({
  stations,
  countries,
  land,
  home,
  own,
  startedAt,
  submitUrl,
  helpUrl,
}: {
  stations: Station[];
  countries: number;
  land: Land;
  /** The station the dial opens on. */
  home: string | null;
  /** This site's own station, when it is listed: its player is a page here. */
  own: string | null;
  /** The server's clock, so the first frame is the same on both sides. */
  startedAt: number;
  submitUrl: string;
  helpUrl: string;
}) {
  const dial = useMemo(() => westToEast(stations), [stations]);
  const cards = useMemo(() => drawnFor(startedAt, stations), [startedAt, stations]);
  const start = Math.max(0, dial.findIndex((s) => s.slug === home));
  const [tuned, setTuned] = useState(start);
  const { now, liveOf } = useStationsLive(stations, startedAt);
  const { heard, listen, stop } = useReceiver();
  const strip = useRef<DialHandle>(null);

  const station = dial[tuned] ?? dial[0]!;
  const live = liveOf(station.slug);
  const sky = skyOver(station, now);
  const signal = heard?.slug === station.slug ? heard.signal : null;
  const night = useMemo(() => nightPath(now), [now]);
  const spot = station.lat != null && station.lon != null ? project(station.lat, station.lon) : null;

  // Once the radio is on, it follows the dial. `chosen` is a station picked by
  // its card: the strip passes others on the way there, and they are not it.
  const chosen = useRef<string | null>(null);
  const on = heard !== null && heard.signal !== 'lost';
  const following = on && heard.slug !== station.slug && live.status !== 'blocked';
  useEffect(() => {
    if (chosen.current === station.slug) chosen.current = null;
    if (!following || chosen.current) return;
    const id = setTimeout(() => listen(station), SETTLE_MS);
    return () => clearTimeout(id);
  }, [following, station, listen]);

  const listenFromCard = useCallback(
    (s: Station) => {
      const to = dial.indexOf(s);
      chosen.current = s.slug;
      listen(s);
      strip.current?.tune(to);
    },
    [dial, listen],
  );

  const count = stations.length;
  const onAir = stations.filter((s) => liveOf(s.slug).status === 'on').length;
  const answered = stations.some((s) => liveOf(s.slug).status !== 'checking');
  const playerOf = (s: Station) => (s.slug === own ? '/listen' : s.url);
  const playing = signal === 'playing' || signal === 'tuning';

  return (
    <div className={styles.directory}>
      <section aria-label="World receiver" className={styles.receiver}>
        <div className={styles.legend}>
          <p>
            <strong>
              {answered ? `${onAir} of ${count}` : count} {count === 1 ? 'station' : 'stations'}
              {answered ? ' on the air' : null}
            </strong>{' '}
            in {countries} {countries === 1 ? 'country' : 'countries'}
          </p>
          <p>
            Where it is dark on the map, it is dark there now,{' '}
            <time dateTime={new Date(now).toISOString()}>
              {new Date(now).toISOString().slice(11, 16)}
            </time>{' '}
            UTC
          </p>
        </div>

        {/* Everything on the map is said in words on the dial and below it. */}
        <div
          className={styles.world}
          // eslint-disable-next-line react/forbid-dom-props -- where the tuned station falls on the map, as custom properties
          style={{ '--x': spot?.x ?? 0.5, '--y': spot?.y ?? 0 } as CSSProperties}
          data-nowhere={spot ? undefined : true}
          aria-hidden="true"
        >
          <div className={styles.pan}>
            <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`} className={styles.map}>
              <defs>
                <path
                  id="stations-land"
                  d={land.path}
                  strokeDasharray={`0.01 ${(land.step - 0.01).toFixed(4)}`}
                />
                <clipPath id="stations-night">
                  <path d={night} />
                </clipPath>
              </defs>
              <use href="#stations-land" className={styles.dayLand} />
              <path d={night} className={styles.night} />
              <use href="#stations-land" className={styles.nightLand} clipPath="url(#stations-night)" />
            </svg>
            {dial.map((s, i) => {
              if (s.lat == null || s.lon == null) return null;
              const at = project(s.lat, s.lon);
              const l = liveOf(s.slug);
              return (
                <button
                  key={s.slug}
                  type="button"
                  tabIndex={-1}
                  className={styles.pin}
                  data-on={l.status === 'on' || undefined}
                  data-tuned={i === tuned || undefined}
                  // eslint-disable-next-line react/forbid-dom-props -- each pin stands at its station's own coordinates
                  style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }}
                  title={`${s.name}, ${cityOf(s)}`}
                  onClick={() => strip.current?.tune(i)}
                >
                  {/* Remounted by a new song, so it rings once for each. */}
                  {l.status === 'on' ? <span key={l.title} className={styles.ring} /> : null}
                </button>
              );
            })}
          </div>
          <span className={styles.needle} />
        </div>

        <div className={styles.tuner}>
          <Dial ref={strip} stations={dial} tuned={tuned} start={start} onTune={setTuned} />
          {/* What the needle turns on. */}
          {live.status === 'blocked' ? (
            <span className={styles.pointer} aria-hidden="true" />
          ) : (
            <button
              type="button"
              className={styles.play}
              onClick={() => (playing ? stop() : listen(station))}
              aria-label={`${playing ? 'Stop' : 'Listen to'} ${station.name}`}
            >
              <span aria-hidden="true">{playing ? '■' : '▶'}</span>
              {signal === 'tuning' ? 'Tuning in' : playing ? 'Stop' : signal === 'lost' ? 'Try again' : 'Listen'}
            </button>
          )}
        </div>

        <div className={styles.panel} data-light={sky?.light ?? 'day'}>
          <div className={styles.panelStamp}>
            <Stamp name={station.name} live={live} eager />
          </div>
          <div className={styles.panelText}>
            <p className={styles.panelPlace}>
              {sky ? `${sky.words} in ` : null}
              {station.location ?? hostLabel(station.url)}
            </p>
            <h2>
              <a href={playerOf(station)}>{station.name}</a>
            </h2>
            <p className={styles.panelSong}>
              {live.title ? (
                <>
                  <strong>{live.title}</strong>
                  {live.artist ? ` by ${live.artist}` : null}
                </>
              ) : (
                statusLine(live)
              )}
            </p>
            <p className={styles.panelShow}>
              {live.show ? `${live.show}${live.host ? `, with ${live.host}` : ''}` : station.genre}
            </p>
          </div>
          <div className={styles.panelActs}>
            <a href={playerOf(station)} className={styles.site} aria-label={`Open ${station.name}`}>
              <span>Open the station</span> <span aria-hidden="true">↗</span>
            </a>
            <p role="status" className={styles.fault}>
              {signal === 'lost' ? 'No signal. It may be off the air.' : null}
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="stations-all" className={styles.wall}>
        <div className={styles.wallHead}>
          <h2 id="stations-all">All {count} stations</h2>
          <p>
            A dark card is a station after dark, and its stamp is the sleeve of the song on the
            air. The order is drawn again every day, so everyone gets a turn at the top.
          </p>
        </div>
        <ul className={styles.cards}>
          {cards.map((s) => {
            const over = skyOver(s, now);
            return (
              <StationCard
                key={s.slug}
                station={s}
                live={liveOf(s.slug)}
                light={over?.light ?? 'day'}
                words={over?.words ?? null}
                signal={heard?.slug === s.slug ? heard.signal : null}
                href={playerOf(s)}
                onListen={listenFromCard}
                onStop={stop}
              />
            );
          })}
          <li className={styles.blank}>
            <div className={styles.cardTop}>
              <div className={styles.cardName}>
                <h3>Your station</h3>
                <p>Running SUB/WAVE? This card is yours.</p>
              </div>
              <span className={styles.noStamp} aria-hidden="true" />
            </div>
            <p className={styles.cardNote}>
              Fill in a short form on GitHub with your station&rsquo;s name, its address and
              where it is. Once it is approved, it goes on the dial.
            </p>
            <div className={styles.cardActs}>
              <a href={submitUrl} className={styles.key}>
                Add your station
              </a>
              <a href={helpUrl} className={styles.site}>
                <span>How it works</span> <span aria-hidden="true">↗</span>
              </a>
            </div>
          </li>
        </ul>
      </section>
    </div>
  );
}
