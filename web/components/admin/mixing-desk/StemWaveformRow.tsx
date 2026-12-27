'use client';

import { memo, useEffect, useRef, useState } from 'react';
import { adminResponse, useAdminQuery, type AdminFetch } from '../../../lib/admin-query';
import { stemSourceSeconds, stemVolumes, waveformKeys, type StemName, type StemTransition } from './stem-preview';
import styles from './NowPlayingWaveform.module.css';

type Props = { stem: StemName; transition: StemTransition; adminFetch: AdminFetch };
/** A lane in its own units: the middle line, and the tallest bar either side of it. */
const MIDDLE = 30;
const TALLEST = 27;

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

/** Each source owns its timeout/cache: one slow stem cannot hide the other seven.
 *  Memoised: the desk renders every second, and a lane is up to 480 bars. */
export const StemWaveformRow = memo(function StemWaveformRow({ stem, transition, adminFetch }: Props) {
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
  const waveform = (values: number[] | undefined, side: 'outgoing' | 'incoming') => {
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
          amplitude = Math.max(amplitude, Math.min(1, Math.sqrt(peak) * volume / headroom) * TALLEST);
        }
        if (amplitude <= 0) return null;
        return <rect key={bar} x={(bar + .2) * pitch} y={side === 'outgoing' ? MIDDLE - 1 - amplitude : MIDDLE + 1}
          width={pitch * .6} height={amplitude} />;
      })}
    </g>;
  };
  const failed = [outgoing.isError && 'outgoing', incoming.isError && 'incoming'].filter(Boolean).join(' and ');
  return <div ref={chart} className={styles.laneChart}>
      <svg viewBox={`0 0 1000 ${MIDDLE * 2}`} preserveAspectRatio="none" role="img"
        aria-label={`${stem}: outgoing above the line, incoming below; height follows predicted volume, not a live meter`}>
        <line x1="0" x2="1000" y1={MIDDLE} y2={MIDDLE} className={styles.chartRule} />
        {waveform(outgoing.data, 'outgoing')}
        {waveform(incoming.data, 'incoming')}
      </svg>
      {((!outgoing.data && (outgoing.isPending || outgoing.isFetching))
        || (!incoming.data && (incoming.isPending || incoming.isFetching))) &&
        <p className={styles.laneStatus} role="status">Loading {stem} waveforms…</p>}
      {failed && <p className={outgoing.data || incoming.data ? styles.waveformRetry : styles.laneStatus} role="status">Could not load {failed} {stem} waveform.{' '}
        <button type="button" disabled={outgoing.isFetching || incoming.isFetching} onClick={() => {
          if (outgoing.isError) void outgoing.refetch();
          if (incoming.isError) void incoming.refetch();
        }}>Retry</button></p>}
  </div>;
});
