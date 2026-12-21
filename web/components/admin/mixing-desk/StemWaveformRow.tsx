'use client';

import { useEffect, useRef, useState } from 'react';
import { adminResponse, useAdminQuery, type AdminFetch } from '../../../lib/admin-query';
import { stemSourceSeconds, stemVolumes, waveformKeys, type StemName, type StemTransition } from './stem-preview';

type Props = {
  stem: StemName; transition: StemTransition; adminFetch: AdminFetch;
  markers: { at: number; label: string }[]; handovers: { at: number; label: string }[]; styles: Record<string, string>;
};

function useSourceWaveform(transition: StemTransition, stem: StemName,
  side: 'outgoing' | 'incoming', adminFetch: AdminFetch) {
  return useAdminQuery<number[]>({
    key: [...waveformKeys.stems(transition), stem, side], adminFetch,
    enabled: !!transition.outgoingId && !!transition.incomingId,
    staleTime: Infinity,
    request: async (fetcher, signal) => {
      const kind = transition.kind === 'stem-beats' ? 'stem-beats' : 'stem-blend';
      const response = await adminResponse(fetcher,
        `/now-playing/${kind}-preview-peaks?role=${side === 'outgoing' ? 'outgoing' : 'incoming'}&stem=${stem}`
          + `&outgoingId=${encodeURIComponent(transition.outgoingId!)}&incomingId=${encodeURIComponent(transition.incomingId!)}`,
        undefined, signal);
      const waveform = await response.json() as { peaks: number[] };
      signal.throwIfAborted();
      return waveform.peaks;
    },
  });
}

/** Each source owns its timeout/cache: one slow stem cannot hide the other seven. */
export function StemWaveformRow({ stem, transition, adminFetch, markers, handovers, styles }: Props) {
  const chart = useRef<HTMLDivElement>(null);
  const [barCount, setBarCount] = useState(160);
  useEffect(() => {
    const element = chart.current;
    if (!element) return;
    const resize = () => setBarCount(Math.max(24, Math.min(240, Math.floor(element.clientWidth / 5))));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const outgoing = useSourceWaveform(transition, stem, 'outgoing', adminFetch);
  const incoming = useSourceWaveform(transition, stem, 'incoming', adminFetch);
  const duration = transition.durationSec;
  const headroom = Math.max(1, 10 ** ((transition.gainsDb?.[0] ?? transition.outgoingGainDb ?? 0) / 20),
    10 ** ((transition.gainsDb?.[1] ?? transition.incomingGainDb ?? 0) / 20));
  const waveform = (values: number[] | undefined, y: number, side: 'outgoing' | 'incoming') => {
    if (!values?.length) return null;
    const count = Math.min(barCount, values.length);
    const pitch = 1000 / count;
    return <g className={side === 'outgoing' ? styles.outgoingWave : styles.incomingWave}>
      {Array.from({ length: count }, (_, bar) => {
        const region = transition.sources?.[side];
        // Source peaks are 100 ms apart. Sample on the render clock so
        // the incoming head starts at entry and follows the tempo ramp.
        const samples = Math.ceil(duration * 20 / count);
        let amplitude = 0;
        for (let n = 0; n < samples; n++) {
          const fraction = (bar + (n + .5) / samples) / count;
          const seconds = fraction * duration;
          const source = region ? stemSourceSeconds(transition, side, seconds, stem) : null;
          if (region && source == null) continue;
          const index = region && source != null
            ? Math.floor((source - region.startSec) * 10)
            : Math.floor(fraction * values.length);
          const volume = stemVolumes(transition, stem, seconds)[side];
          // Lift quiet source peaks consistently across stems, then apply
          // the predicted fader gain linearly to preserve fades.
          const peak = Math.max(0, values[index] ?? 0);
          amplitude = Math.max(amplitude, Math.min(1, Math.sqrt(peak) * volume / headroom) * 15);
        }
        if (amplitude <= 0) return null;
        return <rect key={bar} x={(bar + .2) * pitch} y={y - amplitude}
          width={pitch * .6} height={amplitude * 2} rx={Math.min(pitch * .3, amplitude)} />;
      })}
    </g>;
  };
  const failed = [outgoing.isError && 'outgoing', incoming.isError && 'incoming'].filter(Boolean).join(' and ');
  return <div className={styles.stemDetailRow}>
    <div className={styles.stemDetailName}>{stem}</div>
    <div ref={chart} className={styles.stemDetailChart}>
      <svg viewBox="0 0 1000 76" preserveAspectRatio="none" role="img"
        aria-label={`${stem}: outgoing above, incoming below; height follows predicted volume, not a live meter`}>
        <line x1="0" x2="1000" y1="19" y2="19" className={styles.chartRule} />
        <line x1="0" x2="1000" y1="57" y2="57" className={styles.chartRule} />
        {waveform(outgoing.data, 19, 'outgoing')}
        {waveform(incoming.data, 57, 'incoming')}
        {handovers.map(marker => <line key={marker.label} x1={marker.at / duration * 1000}
          x2={marker.at / duration * 1000} y1="0" y2="76" className={styles.handoverMarker} />)}
        {markers.filter(stage => stage.at > 0 && stage.at < duration && !handovers.some(marker => Math.abs(marker.at - stage.at) < .01)).map((stage, index) =>
          <line key={`${stage.at}-${index}`} x1={stage.at / duration * 1000} x2={stage.at / duration * 1000}
            y1="0" y2="76" className={styles.chartMarker} />)}
      </svg>
      <div className={styles.stemLivePlayhead} aria-hidden="true" />
      {((!outgoing.data && (outgoing.isPending || outgoing.isFetching))
        || (!incoming.data && (incoming.isPending || incoming.isFetching))) &&
        <p className={styles.expandedStatus} role="status">Loading {stem} waveforms…</p>}
      {failed && <p className={outgoing.data || incoming.data ? styles.waveformRetry : styles.expandedStatus} role="status">Could not load {failed} {stem} waveform.{' '}
        <button type="button" disabled={outgoing.isFetching || incoming.isFetching} onClick={() => {
          if (outgoing.isError) void outgoing.refetch();
          if (incoming.isError) void incoming.refetch();
        }}>Retry</button></p>}
    </div>
  </div>;
}
