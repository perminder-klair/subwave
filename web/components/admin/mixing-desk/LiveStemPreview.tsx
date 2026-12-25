'use client';

// A blend's four parts, in the waveform's own place: one lane a part, the song
// going out above its line and the song coming in below it. The height is the
// predicted volume, not a meter.

import { useEffect, useMemo, useRef } from 'react';
import { type AdminFetch } from '../../../lib/admin-query';
import { EventMarkers, type TimedMarker } from './EventMarkers';
import { Placed } from './Placed';
import { STEM_NAMES, stemMoments, type StemName, type StemTransition } from './stem-preview';
import { StemWaveformRow } from './StemWaveformRow';
import styles from './NowPlayingWaveform.module.css';

export function LiveStemPreview({ transition, startAt, active, syncOffsetMs, adminFetch, events, eventsFrom, hot, onHot }: {
  transition: StemTransition;
  /** When the clip was seen to start, for this listener; null before. */
  startAt: number | null;
  active: boolean;
  syncOffsetMs: number;
  adminFetch: AdminFetch;
  events: TimedMarker[];
  /** The clip's start, forecast included: what the events are placed from. */
  eventsFrom: number;
  /** The part picked out here and on the record. */
  hot: StemName | null; onHot: (stem: StemName | null) => void;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const duration = transition.durationSec;
  const moments = useMemo(() => stemMoments(transition).filter(moment => moment.at > 0 && moment.at < duration), [transition, duration]);
  const handovers = moments.filter(moment => moment.handover);
  useEffect(() => {
    if (startAt == null || !active) return;
    let frame = 0;
    const tick = () => {
      plot.current?.style.setProperty('--stem-progress', `${Math.max(0, Math.min(100, (Date.now() + syncOffsetMs - startAt) / 1000 / duration * 100))}%`);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [startAt, active, duration, syncOffsetMs]);

  const placed = events.flatMap(marker => {
    const left = (marker.airedAt - eventsFrom) / 1000 / duration * 100;
    const end = Math.min(100, left + marker.durationMs / 1000 / duration * 100);
    return end <= 0 || left >= 100 ? [] : [{ ...marker, left: Math.max(0, left), width: Math.max(0.4, end - Math.max(0, left)) }];
  });
  const percent = (at: number) => `${at / duration * 100}%`;
  // The exchanges keep their exact second; a round one too close to them goes.
  const ticks = [.25, .5, .75].map(share => share * duration)
    .filter(at => !handovers.some(moment => Math.abs(moment.at - at) < duration * .08));
  const second = (at: number) => String(Number(at.toFixed(1)));

  return <div className={styles.lanes}>
    <div className={`${styles.eventLane} ${styles.lanesTop}`} role="img" aria-label="Speech, jingles and beds during the blend">
      <EventMarkers markers={placed} unit="%" length={100} />
    </div>
    <div className={styles.moments}>
      {handovers.map((moment, index) => <Placed key={`${moment.at}-${moment.label}`} title={`${moment.label} at ${second(moment.at)} s`}
        left={percent(moment.at)} width={percent((handovers[index + 1]?.at ?? duration) - moment.at)}>{moment.label}</Placed>)}
    </div>
    <div className={styles.laneNames}>
      {STEM_NAMES.map(stem => <span key={stem} data-dimmed={(hot && hot !== stem) || undefined}>{stem}</span>)}
    </div>
    <div ref={plot} className={styles.lanesPlot} data-active={active || undefined}>
      {STEM_NAMES.map(stem => <div key={stem} className={styles.lane} data-dimmed={(hot && hot !== stem) || undefined}
        onPointerEnter={e => { if (e.pointerType === 'mouse') onHot(stem); }} onPointerLeave={() => onHot(null)}>
        <StemWaveformRow stem={stem} transition={transition} adminFetch={adminFetch} />
      </div>)}
      {moments.map(moment => <Placed as="i" key={`${moment.at}-${moment.label}`} className={styles.moment} data-handover={moment.handover || undefined}
        left={percent(moment.at)} title={`${second(moment.at)} s ${moment.label}`} />)}
      <i className={styles.lanesPlayed} />
      <i className={styles.lanesPlayhead} />
    </div>
    <div className={styles.lanesRuler} aria-hidden="true">
      <span>0 s</span>
      {ticks.map(at => <Placed key={at} left={percent(at)}>{second(at)}</Placed>)}
      {handovers.map(moment => <Placed key={`${moment.at}-${moment.label}`} data-exact="" left={percent(moment.at)}>{second(moment.at)}</Placed>)}
      <span>{second(duration)} s</span>
    </div>
  </div>;
}
