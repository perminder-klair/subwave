'use client';

import { useEffect, useRef } from 'react';
import { type AdminFetch } from '../../../lib/admin-query';
import { STEM_NAMES, stemHandoverMarkers, stemStages, type StemName, type StemTransition } from './stem-preview';
import { StemWaveformRow } from './StemWaveformRow';
import styles from './NowPlayingWaveform.module.css';

export function LiveStemPreview({transition, startAt, nowMs, syncOffsetMs, adminFetch, colors, outgoing, incoming, hot, onHot}: {
  transition: StemTransition; startAt: number | null; nowMs: number; syncOffsetMs: number; adminFetch: AdminFetch;
  colors: {current:string;next:string}; outgoing: string; incoming: string;
  /** The part picked out here and on the record. */
  hot: StemName | null; onHot: (stem: StemName | null) => void;
}) {
  const chart = useRef<HTMLDivElement>(null);
  const duration = transition.durationSec;
  const markers = stemStages(transition).filter(stage => stage.label !== 'Outgoing lead');
  const handovers = stemHandoverMarkers(transition);
  const position = startAt == null ? null : (nowMs-startAt)/1000;
  const active = position != null && position >= 0 && position < duration;
  useEffect(() => {
    if (startAt == null) return;
    let frame = 0;
    const tick = () => {
      chart.current?.style.setProperty('--stem-progress',`${Math.max(0,Math.min(100,(Date.now()+syncOffsetMs-startAt)/1000/duration*100))}%`);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  },[startAt,duration,syncOffsetMs]);

  const gain = (side: 'outgoing' | 'incoming') => {
    const db = transition.gainsDb?.[side === 'outgoing' ? 0 : 1]
      ?? (side === 'outgoing' ? transition.outgoingGainDb : transition.incomingGainDb);
    return db == null ? '' : ` · ${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;
  };
  return <div className={styles.expandedLanes} ref={element => {
    element?.style.setProperty('--outgoing-color',colors.current);
    element?.style.setProperty('--incoming-color',colors.next);
  }}>
    <div className={styles.expandedLegend}>
      <span className={styles.outgoingLegend}>Outgoing · upper lane · {outgoing}{gain('outgoing')}</span>
      <span className={styles.incomingLegend}>Incoming · lower lane · {incoming}{gain('incoming')}</span>
      <span className={styles.expandedDuration}>{position == null ? '' : position < 0 ? 'Prepared · '
        : position >= duration ? 'Completed · ' : `${position.toFixed(0)}s / `}{duration.toFixed(1)}s</span>
    </div>
    <div className={styles.stageLegend}>
      {markers.filter(stage => !handovers.some(marker => Math.abs(marker.at - stage.at) < .01)).map(stage => <span key={stage.label}>{stage.at.toFixed(1)}s {stage.label}</span>)}
      {handovers.map(marker => <span key={marker.label} className={styles.handoverLabel}>
        {marker.at.toFixed(1)}s {marker.label}
      </span>)}
    </div>
    <div ref={chart} className={styles.expandedPlot} data-active={active}>
      <div className={styles.stemRuler} aria-label="Seconds from mix start">
        {[0,.25,.5,.75,1].map(fraction => <span key={fraction}>{(fraction*duration).toFixed(1)}s</span>)}
      </div>
      {STEM_NAMES.map(stem => <div key={stem} className={styles.stemPart} data-dimmed={(hot && hot !== stem) || undefined}
        onPointerEnter={e => { if (e.pointerType === 'mouse') onHot(stem); }} onPointerLeave={() => onHot(null)}>
        <StemWaveformRow stem={stem} transition={transition}
          adminFetch={adminFetch} markers={markers} handovers={handovers} styles={styles} />
      </div>)}
    </div>

  </div>;
}
