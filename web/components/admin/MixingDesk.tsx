'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type WaveSurfer from 'wavesurfer.js';
import { AudioLines, Disc3, Waves } from 'lucide-react';
import { useStationFeed } from '../../hooks/useStationFeed';
import { adminJson, adminResponse, type AdminFetch, useAdminQuery } from '../../lib/admin-query';
import { useAdminAuth } from '../../lib/adminAuth';
import { createColorProbe, mix, readThemeRgb, watchTheme, type Rgb } from '../../lib/theme-rgb';
import { MixingDeskStatusIcon } from './stems/MixingDeskStatusIcon';
import styles from './MixingDesk.module.css';

type Peaks = { durationSec: number; peaks: number[] };
type DeskEvent = { airedAt: string; durationMs?: number; text?: string };
type DeskTransition = {
  phase: 'upcoming' | 'active';
  kind: 'stem-beats' | 'stem-blend';
  mode: 'legacy' | 'new-style';
  outgoingId: string;
  incomingId: string;
  clipSec: number;
  leadSec: number;
  outgoingCueSec: number;
  incomingCueSec: number;
  outgoingPlayableSec: number | null;
  incomingNativeDurationSec: number;
  startedAt: string | null;
};
type DeskEvents = {
  jingle?: DeskEvent | null;
  bed?: DeskEvent | null;
  transition?: DeskTransition | null;
};
type DeskTrack = {
  title?: string;
  artist?: string;
  album?: string;
  subsonic_id?: string;
  duration?: number;
  startedAt?: string;
  endedAt?: string;
  airsAt?: string;
  stemSeam?: boolean;
  stemBeatsIn?: boolean;
};
type DeskSegment = { id: string; label: string; startAt: number; duration: number; color: Rgb };
type EventMarker = { kind: 'speech' | 'jingle' | 'bed' | 'transition'; at: number; duration: number; label: string; estimated?: boolean };

const HISTORY_SECONDS = 30;
const SYNC_OFFSET_KEY = 'subwave.mixing-desk.sync-offset-ms';
const SYNC_STEP_MS = 100;
const MAX_SYNC_OFFSET_MS = 10_000;

function Waveform({ peaks, progress }: { peaks: number[]; progress?: number }) {
  const height = 44;
  const bars = peaks.length > 240
    ? Array.from({ length: 240 }, (_, index) => Math.max(...peaks.slice(
      Math.floor(index * peaks.length / 240), Math.max(Math.floor(index * peaks.length / 240) + 1, Math.floor((index + 1) * peaks.length / 240)),
    )))
    : peaks;
  return <svg className="h-full w-full overflow-hidden" viewBox={`0 0 ${Math.max(1, bars.length)} ${height}`} preserveAspectRatio="none" aria-hidden="true">
    {bars.map((peak, index) => {
      const barHeight = Math.max(1, peak * (height - 4));
      return <rect key={index} x={index} y={(height - barHeight) / 2} width="0.72" height={barHeight} fill="currentColor" opacity="0.72" />;
    })}
    {progress != null && <line x1={Math.max(0, Math.min(1, progress)) * bars.length} x2={Math.max(0, Math.min(1, progress)) * bars.length}
      y1="0" y2={height} stroke="var(--ink)" strokeWidth="1.2" />}
  </svg>;
}

function TrackWave({ id, title, adminFetch, enabled, color, width, pxPerSec, visibleWidth, left, onError }: {
  id: string;
  title: string;
  adminFetch: AdminFetch;
  enabled: boolean;
  color: Rgb;
  width: number;
  pxPerSec: number;
  visibleWidth: number;
  left: number;
  onError: () => void;
}) {
  const segment = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<WaveSurfer | null>(null);
  const options = useRef({ width, pxPerSec, color });
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    segment.current?.style.setProperty('width', `${Math.max(1, visibleWidth)}px`);
    segment.current?.style.setProperty('left', `${left}px`);
    host.current?.style.setProperty('width', `${Math.max(1, width)}px`);
  }, [left, visibleWidth, width]);

  useLayoutEffect(() => {
    options.current = { width, pxPerSec, color };
    player.current?.setOptions({ width, minPxPerSec: pxPerSec, waveColor: cssRgb(color), progressColor: cssRgb(color) });
  }, [color, pxPerSec, width]);

  useEffect(() => {
    if (!enabled || !host.current) return;
    const abort = new AbortController();
    let instance: WaveSurfer | null = null;
    setLoading(true);
    setFailed(false);
    void (async () => {
      try {
        // admin-query-imperative: now-playing-waveform-peaks
        const response = await adminResponse(adminFetch, `/now-playing/waveform-peaks?id=${encodeURIComponent(id)}`, { signal: abort.signal });
        const waveform = await response.json() as Peaks;
        if (abort.signal.aborted || !host.current) return;
        const { default: WaveSurfer } = await import('wavesurfer.js');
        if (abort.signal.aborted || !host.current) return;
        const current = options.current;
        instance = WaveSurfer.create({
          container: host.current,
          height: 44,
          width: Math.max(1, current.width),
          minPxPerSec: current.pxPerSec,
          fillParent: false,
          waveColor: cssRgb(current.color),
          progressColor: cssRgb(current.color),
          cursorWidth: 0,
          barWidth: 3,
          barGap: 2,
          barRadius: 2,
          interact: false,
          hideScrollbar: true,
          peaks: [Float32Array.from(waveform.peaks)],
          duration: waveform.durationSec,
        });
        player.current = instance;
        instance.on('redrawcomplete', () => {
          instance?.getWrapper().querySelectorAll('canvas').forEach(canvas => { canvas.style.imageRendering = 'auto'; });
        });
        instance.on('ready', () => setLoading(false));
      } catch {
        if (!abort.signal.aborted) {
          setLoading(false);
          setFailed(true);
          onError();
        }
      }
    })();
    return () => {
      abort.abort();
      if (player.current === instance) player.current = null;
      instance?.destroy();
    };
  }, [adminFetch, enabled, id, onError]);

  return <div ref={segment} className={styles.segment} role="img" aria-label={`Waveform for ${title}`} title={title}
  >
    <div ref={host} className="h-full" />
    {!enabled && <div className="absolute inset-0 flex items-center px-2 text-[10px] text-muted">Waveform loads when the station feed is ready.</div>}
    {enabled && loading && <div className="absolute inset-0 animate-pulse border-y border-dashed border-ink/20" aria-label="Loading waveform" />}
    {enabled && failed && <div className="absolute inset-0 flex items-center gap-2 border-y border-dashed border-ink/20 bg-[var(--bg)] px-2 text-[11px] text-muted"><Waves size={14} /> Waveform unavailable</div>}
  </div>;
}

function cssRgb([r, g, b]: Rgb) {
  return `rgb(${r} ${g} ${b})`;
}

function label(track: DeskTrack | null | undefined) {
  return track?.title ? `${track.title}${track.artist ? ` — ${track.artist}` : ''}` : 'No track';
}

function formatTime(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function formatCueTime(seconds: number) {
  const value = Math.max(0, seconds);
  const minutes = Math.floor(value / 60);
  return `${minutes}:${(value - minutes * 60).toFixed(3).padStart(6, '0')}`;
}

function transitionName(transition: DeskTransition | null | undefined) {
  if (transition?.kind === 'stem-beats') return 'Stem Beats';
  if (transition?.kind === 'stem-blend') return transition.mode === 'new-style' ? 'New Style Stem Blend' : 'Legacy Stem Blend';
  return 'Track change';
}

export default function MixingDesk() {
  const { nowPlaying, state, session, trackStartedAt, leadMs } = useStationFeed();
  const { adminFetch, hydrated, needsAuth } = useAdminAuth();
  const viewport = useRef<HTMLDivElement>(null);
  const waveformTimeline = useRef<HTMLDivElement>(null);
  const eventTimeline = useRef<HTMLDivElement>(null);
  const stemsTimeline = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [now, setNow] = useState(0);
  const [colors, setColors] = useState({ current: [217, 75, 42] as Rgb, next: [217, 75, 42] as Rgb });
  const [syncOffsetMs, setSyncOffsetMs] = useState(0);
  const [syncReady, setSyncReady] = useState(false);
  const [autoPreview, setAutoPreview] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 1_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const probe = createColorProbe();
    if (!probe) return;
    const update = () => {
      const theme = readThemeRgb(document.documentElement, probe);
      const secondary = theme.accent.every((channel, index) => channel === theme.accent2[index])
        ? mix(theme.accent, theme.ink, 0.35)
        : theme.accent2;
      setColors(previous => previous.current.every((channel, index) => channel === theme.accent[index])
        && previous.next.every((channel, index) => channel === secondary[index])
        ? previous : { current: theme.accent, next: secondary });
    };
    update();
    return watchTheme(update);
  }, []);
  useEffect(() => {
    if (!viewport.current) return;
    const element = viewport.current;
    const resize = () => setViewportWidth(element.clientWidth);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(SYNC_OFFSET_KEY));
      if (Number.isFinite(saved)) setSyncOffsetMs(Math.max(-MAX_SYNC_OFFSET_MS, Math.min(MAX_SYNC_OFFSET_MS, saved)));
    } catch { /* the timeline remains usable for this session */ }
    setSyncReady(true);
  }, []);
  useEffect(() => {
    if (!syncReady) return;
    try { window.localStorage.setItem(SYNC_OFFSET_KEY, String(syncOffsetMs)); }
    catch { /* the control still works until this page closes */ }
  }, [syncOffsetMs, syncReady]);

  const current = nowPlaying as DeskTrack | null;
  const currentId = current?.subsonic_id;
  const liveCurrent = state.current as DeskTrack | null | undefined;
  const next = liveCurrent?.subsonic_id === currentId
    ? state.upcoming[0] as DeskTrack | undefined
    : liveCurrent?.subsonic_id ? liveCurrent : state.upcoming[0] as DeskTrack | undefined;
  const duration = Math.max(0, Number(current?.duration) || Number(liveCurrent?.duration) || 0);
  const elapsed = trackStartedAt == null ? 0 : Math.max(0, (now - trackStartedAt) / 1000);
  const nextStart = next?.startedAt && next === liveCurrent
    ? Date.parse(next.startedAt) + leadMs
    : next?.airsAt ? Date.parse(next.airsAt) + leadMs : NaN;
  const ready = hydrated && !needsAuth;
  const events = useAdminQuery<DeskEvents>({
    key: ['mixing-desk', 'events', currentId], adminFetch, enabled: ready && !!currentId,
    staleTime: 0, refetchInterval: 1_000, placeholderData: previous => previous,
    request: (fetcher, signal) => adminJson(fetcher, `/now-playing/visual-events?id=${encodeURIComponent(currentId!)}`, undefined, signal),
    toastOnError: false,
  });
  const activeTransition = events.data?.transition?.phase === 'active' && events.data.transition.incomingId === currentId
    ? events.data.transition : null;
  const nextTransition = events.data?.transition?.phase === 'upcoming' && events.data.transition.incomingId === next?.subsonic_id
    ? events.data.transition : null;
  const visibleTransition = activeTransition ?? nextTransition;
  const transitionStartAt = activeTransition ? trackStartedAt : Number.isFinite(nextStart) ? nextStart : null;
  const nativeOffsetSec = visibleTransition ? Math.max(0, visibleTransition.clipSec - visibleTransition.leadSec) : 0;
  const previewPair = useMemo(() => visibleTransition
    ? { outgoingId: visibleTransition.outgoingId, incomingId: visibleTransition.incomingId }
    : null, [visibleTransition]);
  const autoWindow = autoPreview && transitionStartAt != null && visibleTransition != null
    && now + syncOffsetMs >= transitionStartAt - 5_000
    && now + syncOffsetMs <= transitionStartAt + visibleTransition.clipSec * 1000;
  const showPreview = !!previewPair && (expanded || autoWindow);
  const clockMs = now + syncOffsetMs;
  const scale = viewportWidth > 0 ? viewportWidth / 60 : 1;
  const sidePadding = viewportWidth / 2;
  const liveCurrentStartAt = liveCurrent?.startedAt ? Date.parse(liveCurrent.startedAt) + leadMs : NaN;
  const currentStartAt = trackStartedAt ?? (Number.isFinite(liveCurrentStartAt) ? liveCurrentStartAt : now);
  const timelineOrigin = sidePadding + 15 * scale;
  const timelineStart = clockMs - HISTORY_SECONDS * 1000;
  const timelineEnd = clockMs + HISTORY_SECONDS * 1000;

  const historySegments = useMemo(() => (state.history as DeskTrack[])
    .filter(track => track.subsonic_id && track.startedAt)
    .map((track, index) => {
      const startedAt = Date.parse(track.startedAt!) + leadMs;
      const endedAt = track.endedAt ? Date.parse(track.endedAt) + leadMs : NaN;
      const duration = Math.max(0, Number(track.duration) || 0);
      const playedSeconds = Number.isFinite(endedAt) && endedAt > startedAt
        ? Math.min(duration || (endedAt - startedAt) / 1000, (endedAt - startedAt) / 1000)
        : duration;
      const startAt = Number.isFinite(endedAt) && playedSeconds > 0 ? endedAt - playedSeconds * 1000 : startedAt;
      return { id: track.subsonic_id!, label: label(track), startAt, duration: playedSeconds,
        color: index % 2 ? colors.next : colors.current };
    })
    .filter(segment => segment.duration > 0 && segment.startAt < currentStartAt
      && segment.startAt + segment.duration * 1000 > currentStartAt - HISTORY_SECONDS * 1000)
    .sort((a, b) => a.startAt - b.startAt), [colors, currentStartAt, leadMs, state.history]);
  const historySeconds = historySegments.reduce((total, segment) => total + segment.duration, 0);

  const segments = useMemo(() => {
    const result: DeskSegment[] = [...historySegments];
    if (currentId && duration > 0) {
      const startAt = currentStartAt + nativeOffsetSec * 1000;
      result.push({ id: currentId, label: label(current), startAt, duration: duration,
        color: activeTransition ? colors.next : colors.current });
    }
    if (next?.subsonic_id && Number.isFinite(nextStart)) {
      const startAt = nextStart + (nextTransition ? nativeOffsetSec * 1000 : 0);
      const seconds = Math.max(0, Number(nextTransition?.incomingNativeDurationSec ?? next.duration) || 0);
      if (seconds > 0) result.push({ id: next.subsonic_id, label: label(next), startAt, duration: seconds,
        color: colors.next });
    }
    return result;
  }, [activeTransition, colors, current, currentId, currentStartAt, duration, historySegments, nativeOffsetSec, next, nextStart, nextTransition]);
  const currentBase = timelineOrigin + historySeconds * scale;
  const futureEnd = Math.max(60, ...segments.map(segment => (segment.startAt - currentStartAt) / 1000 + segment.duration));
  const timelineWidth = Math.max(viewportWidth, currentBase + futureEnd * scale + sidePadding);
  const timelineX = (at: number) => currentBase + ((at - currentStartAt) / 1000) * scale;

  useEffect(() => {
    if (!viewportWidth) return;
    let frame = 0;
    const maxScroll = Math.max(0, timelineWidth - viewportWidth);
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let lastTransform = '';
    const tick = () => {
      const elapsedSeconds = currentStartAt ? Math.max(0, (Date.now() + syncOffsetMs - currentStartAt) / 1000) : 0;
      const displayElapsed = reduceMotion.matches ? Math.floor(elapsedSeconds) : elapsedSeconds;
      const snappedSeconds = Math.floor(displayElapsed / 30) * 30;
      const scrollLeft = Math.min(sidePadding + (historySeconds + snappedSeconds) * scale, maxScroll);
      const transform = `translate3d(${-scrollLeft}px, 0, 0)`;
      if (transform !== lastTransform) {
        waveformTimeline.current?.style.setProperty('transform', transform);
        eventTimeline.current?.style.setProperty('transform', transform);
        stemsTimeline.current?.style.setProperty('transform', transform);
        lastTransform = transform;
      }
      playhead.current?.style.setProperty('left', `${25 + (displayElapsed - snappedSeconds) / 30 * 50}%`);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [currentStartAt, historySeconds, scale, sidePadding, syncOffsetMs, timelineWidth, viewportWidth]);

  const markers = useMemo(() => {
    const result: EventMarker[] = [];
    for (const turn of session.messages) {
      if (turn.role !== 'segment' || turn.meta?.carried === true) continue;
      const airedAt = typeof turn.meta?.airedAt === 'string' ? Date.parse(turn.meta.airedAt) + leadMs : NaN;
      const durationMs = Number(turn.meta?.durationMs);
      if (Number.isFinite(airedAt) && durationMs > 0 && airedAt < timelineEnd && airedAt + durationMs > timelineStart) {
        result.push({ kind: 'speech', at: airedAt, duration: durationMs, label: turn.text || 'Speech' });
      }
    }
    if (events.data?.jingle) result.push({ kind: 'jingle', at: Date.parse(events.data.jingle.airedAt) + leadMs,
      duration: events.data.jingle.durationMs ?? 0, label: 'Jingle' });
    if (events.data?.bed) result.push({ kind: 'bed', at: Date.parse(events.data.bed.airedAt) + leadMs,
      duration: events.data.bed.durationMs ?? 0, label: 'Bed' });
    for (const track of state.history as DeskTrack[]) {
      if (!track.stemSeam || !track.startedAt) continue;
      const at = Date.parse(track.startedAt) + leadMs;
      if (Number.isFinite(at) && at >= timelineStart && at <= timelineEnd) {
        result.push({ kind: 'transition', at, duration: 0, label: track.stemBeatsIn ? 'Stem Beats' : 'Stem Blend' });
      }
    }
    if (activeTransition && trackStartedAt != null) {
      result.push({ kind: 'transition', at: trackStartedAt, duration: 0,
        label: transitionName(activeTransition) });
    }
    if (next && Number.isFinite(nextStart)) result.push({ kind: 'transition', at: nextStart, duration: 0,
      label: transitionName(nextTransition), estimated: !nextTransition });
    return result.filter(marker => Number.isFinite(marker.at));
  }, [activeTransition, events.data, leadMs, next, nextStart, nextTransition, session.messages, state.history, timelineEnd, timelineStart, trackStartedAt]);

  const currentTransitionBeats = activeTransition?.kind === 'stem-beats' || (current?.stemBeatsIn === true && !activeTransition);
  const nextTransitionBeats = nextTransition?.kind === 'stem-beats' || (next?.stemSeam === true && next?.stemBeatsIn === true);
  const transitionLabel = activeTransition ? `${transitionName(activeTransition)} transition is playing`
    : nextTransition ? `${transitionName(nextTransition)} transition armed for this pair`
      : next ? 'Normal transition' : 'Waiting for the next track';
  const markerLeft = transitionStartAt == null ? null : timelineX(transitionStartAt);
  const markerWidth = visibleTransition ? Math.max(2, visibleTransition.clipSec * scale) : 2;
  const cueLabel = visibleTransition
    ? `${formatCueTime(visibleTransition.outgoingCueSec)} out → ${formatCueTime(visibleTransition.incomingCueSec)} in`
    : undefined;

  useLayoutEffect(() => {
    const width = `${Math.max(1, timelineWidth)}px`;
    waveformTimeline.current?.style.setProperty('width', width);
    eventTimeline.current?.style.setProperty('width', width);
    stemsTimeline.current?.style.setProperty('width', width);

    eventTimeline.current?.querySelectorAll<HTMLElement>('[data-marker-index]').forEach(element => {
      const marker = markers[Number(element.dataset.markerIndex)];
      if (!marker) return;
      element.style.setProperty('left', `${currentBase + ((marker.at - currentStartAt) / 1000) * scale}px`);
      if (marker.kind !== 'transition') {
        const markerColor = marker.kind === 'speech' ? cssRgb(colors.current)
          : marker.kind === 'jingle' ? cssRgb(colors.next)
            : marker.kind === 'bed' ? 'var(--ink-faint)' : 'var(--ink)';
        element.style.setProperty('width', `${Math.max(2, marker.duration / 1000 * scale)}px`);
        element.style.setProperty('background-color', marker.estimated ? '' : markerColor);
        element.style.setProperty('border-color', marker.estimated ? markerColor : '');
        element.style.setProperty('--marker-color', marker.estimated ? markerColor : '');
      }
    });

    const stem = stemsTimeline.current?.querySelector<HTMLElement>('[data-stem-marker="true"]');
    if (stem && markerLeft != null) {
      stem.style.setProperty('left', `${markerLeft}px`);
      stem.style.setProperty('width', `${markerWidth}px`);
    }
  }, [colors, currentBase, currentStartAt, markerLeft, markerWidth, markers, scale, timelineWidth]);
  const onWaveError = useMemo(() => () => setMessage('Could not load one of the current queue recordings.'), []);

  return <section className="min-w-0 space-y-2" aria-label="Mixing Desk">
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px]" aria-label="Timeline legend">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[var(--accent)]">Speech</span>
        <span className="text-[var(--accent2)]">Jingles</span>
        <span className="text-muted">Beds</span>
        <span className="text-muted">Transitions</span>
      </div>
      <span className="mono-num text-muted" title="Playback follows the listener stream buffer; queue timing is at the station edge.">
        Playback {formatTime(elapsed)}{duration ? ` / ${formatTime(duration)}` : ''}
      </span>
    </div>

    <div className={styles.eventsViewport} role="img" aria-label="Speech, jingle, bed, and transition timeline">
      <div ref={eventTimeline} className={styles.eventsTimeline}>
        <div className={styles.eventLane}>
          {markers.map((marker, index) => {
            if (marker.kind === 'transition') return <div key={`${marker.kind}-${marker.at}-${index}`}
              className={`${styles.transitionMarker} ${marker.estimated ? '' : styles.observedTransitionMarker}`}
              data-marker-index={index} title={marker.label}>
              <span className={styles.transitionLabel}>{marker.label}{marker.estimated ? ' · est.' : ''}</span>
            </div>;
            return <span key={`${marker.kind}-${marker.at}-${index}`} title={`${marker.estimated ? 'Estimated ' : ''}${marker.label}`}
              className={`${styles.eventMarker} ${marker.estimated ? styles.estimatedSpeechMarker : ''}`}
              data-marker-index={index} />;
          })}
        </div>
      </div>
    </div>

    <div ref={viewport} className={styles.viewport} aria-label="Scrolling recent, current, and next track waveforms">
      <div ref={waveformTimeline} className={styles.timeline}>
        {segments.map(segment => <TrackWave key={`${segment.id}-${segment.startAt}`} id={segment.id} title={segment.label} adminFetch={adminFetch} enabled={ready}
          color={segment.color} width={segment.duration * scale} visibleWidth={segment.duration * scale}
          pxPerSec={scale} left={timelineX(segment.startAt)} onError={onWaveError} />)}
      </div>
      <div ref={playhead} className={styles.playhead} aria-hidden="true" />
    </div>

    <div className={`${styles.eventsViewport} ${styles.stemsViewport}`} role="img" aria-label="Stem transition timeline">
      <div ref={stemsTimeline} className={styles.eventsTimeline}>
        {markerLeft != null && visibleTransition && <div className={styles.stemMarker} data-stem-marker="true"
          title={`${transitionName(visibleTransition)} · ${visibleTransition.clipSec.toFixed(1)} seconds · ${cueLabel}`}>
          <span>{transitionName(visibleTransition)}</span>
        </div>}
      </div>
      {!visibleTransition && <span className="absolute top-1 left-2 text-[10px] text-muted">No stem transition armed for this pair</span>}
    </div>

    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted">
        <span className="truncate text-ink">On air: {label(current)}</span>
        <span className="truncate">Next: {label(next)}</span>
        {(visibleTransition || current?.stemSeam || next?.stemSeam) && <span className="inline-flex items-center gap-1.5" role="status">
          <MixingDeskStatusIcon icon={activeTransition ? (currentTransitionBeats ? Disc3 : AudioLines) : (nextTransitionBeats ? Disc3 : AudioLines)}
            state="verified" label={transitionLabel} />
          {transitionLabel}
        </span>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1" role="group" aria-label="Timeline audio sync">
          <span className="hidden text-muted sm:inline">Timeline sync</span>
          <button type="button" aria-label="Move timeline earlier by 0.10 seconds" disabled={syncOffsetMs <= -MAX_SYNC_OFFSET_MS}
            onClick={() => setSyncOffsetMs(value => Math.max(-MAX_SYNC_OFFSET_MS, value - SYNC_STEP_MS))} className="h-7 min-w-7 border border-ink/25 text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-40">−</button>
          <output className="mono-num min-w-12 text-center text-muted" aria-live="polite">{syncOffsetMs >= 0 ? '+' : '−'}{Math.abs(syncOffsetMs / 1000).toFixed(2)} s</output>
          <button type="button" aria-label="Move timeline later by 0.10 seconds" disabled={syncOffsetMs >= MAX_SYNC_OFFSET_MS}
            onClick={() => setSyncOffsetMs(value => Math.min(MAX_SYNC_OFFSET_MS, value + SYNC_STEP_MS))} className="h-7 min-w-7 border border-ink/25 text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-40">+</button>
          <button type="button" onClick={() => setSyncOffsetMs(0)} disabled={syncOffsetMs === 0}
            className="h-7 border border-ink/25 px-2 text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-40">Reset</button>
        </div>
        <button type="button" aria-pressed={autoPreview} title="Automatically expand the stem preview during the transition"
          onClick={() => setAutoPreview(value => !value)} className={`min-h-7 px-2 font-semibold ${autoPreview ? 'text-[var(--accent)]' : 'text-muted'} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink`}>Auto</button>
        {previewPair && <button type="button" aria-expanded={showPreview} onClick={() => {
          if (showPreview) { setExpanded(false); if (autoWindow) setAutoPreview(false); }
          else setExpanded(true);
        }} className="min-h-7 px-2 font-semibold text-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">{showPreview ? 'Collapse' : 'Expand'}</button>}
      </div>
    </div>
    {cueLabel && <p className="text-[10px] text-muted">{transitionName(visibleTransition)} · {cueLabel} · {visibleTransition?.clipSec.toFixed(1)}s</p>}
    {previewPair && visibleTransition?.kind === 'stem-beats'
      && <StemBeatsPreviewPanel pair={previewPair} adminFetch={adminFetch} open={showPreview} onError={setMessage} />}
    {previewPair && visibleTransition?.kind === 'stem-blend'
      && <StemBlendPreviewPanel pair={previewPair} adminFetch={adminFetch} open={showPreview} onError={setMessage} />}
    {message && <p role="status" className="text-xs text-muted">{message}</p>}
  </section>;
}

function stemPreviewUrl(pair: { outgoingId: string; incomingId: string }, role: 'outgoing' | 'incoming', stem: 'drums' | 'bass' | 'other' | 'vocals', peaks = false) {
  const query = new URLSearchParams({ outgoingId: pair.outgoingId, incomingId: pair.incomingId, role, stem });
  return `/now-playing/stem-beats-preview${peaks ? '-peaks' : ''}?${query}`;
}

function stemBlendPreviewUrl(pair: { outgoingId: string; incomingId: string }, role: 'outgoing' | 'incoming', stem: 'drums' | 'bass' | 'other' | 'vocals', peaks = false) {
  const query = new URLSearchParams({ outgoingId: pair.outgoingId, incomingId: pair.incomingId, role, stem });
  return `/now-playing/stem-blend-preview${peaks ? '-peaks' : ''}?${query}`;
}

function StemBlendPreviewPanel({ pair, adminFetch, open, onError }: {
  pair: { outgoingId: string; incomingId: string };
  adminFetch: ReturnType<typeof useAdminAuth>['adminFetch'];
  open: boolean;
  onError: (message: string) => void;
}) {
  const [peaks, setPeaks] = useState<Record<string, Peaks>>({});
  const [audio, setAudio] = useState<{ key: string; url: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => { if (audio?.url) URL.revokeObjectURL(audio.url); }, [audio?.url]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setPeaks({}); setAudio(null); setLoading(true); setError(null);
    void (async () => {
      try {
        for (const role of ['outgoing', 'incoming'] as const) {
          for (const stem of ['drums', 'bass', 'other', 'vocals'] as const) {
            const key = `${role}-${stem}`;
            const response = await adminFetch(stemBlendPreviewUrl(pair, role, stem, true), { signal: controller.signal });
            if (!response.ok) throw new Error('The cached blend stems are unavailable for this pair.');
            const value = await response.json() as Peaks;
            if (!controller.signal.aborted) setPeaks(current => ({ ...current, [key]: value }));
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          const message = cause instanceof Error ? cause.message : 'Blend stem waveforms are unavailable.';
          setError(message); onError(message);
        }
      } finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [adminFetch, onError, open, pair]);

  async function loadAudio(role: 'outgoing' | 'incoming', stem: 'drums' | 'bass' | 'other' | 'vocals') {
    const key = `${role}-${stem}`;
    try {
      const response = await adminFetch(stemBlendPreviewUrl(pair, role, stem));
      if (!response.ok) throw new Error('The cached blend stem is no longer available.');
      const url = URL.createObjectURL(await response.blob());
      setAudio({ key, url }); setError(null);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Blend stem audio is unavailable.';
      setError(message); onError(message);
    }
  }

  return <div className="border-t border-ink/20 pt-2">
    <p className="text-[10px] text-muted">Cached Legacy or New Style source stems · outgoing tail and incoming head. Waveforms show source audio, not live mix levels.</p>
    {loading && <p role="status" className="mt-2 text-[10px] text-muted">Loading blend stem waveforms…</p>}
    {error && <p role="alert" className="mt-2 text-[10px] text-muted">{error}</p>}
    <div className="mt-2 grid gap-x-5 sm:grid-cols-2">
      {(['outgoing', 'incoming'] as const).map(role => <div key={role}>
        <h4 className="mb-1 text-[9px] font-bold tracking-[0.16em] text-muted uppercase">{role}</h4>
        {(['drums', 'bass', 'other', 'vocals'] as const).map(stem => {
          const key = `${role}-${stem}`; const waveform = peaks[key];
          return <div key={key} className="border-t border-ink/10 py-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-ink capitalize">{stem}</span>
              <button type="button" onClick={() => void loadAudio(role, stem)}
                className="shrink-0 text-[9px] font-semibold text-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
                {audio?.key === key ? 'Reload audio' : 'Load audio'}
              </button>
            </div>
            {waveform ? <div className="h-7 text-[var(--accent)]"><Waveform peaks={waveform.peaks} /></div>
              : <div className="h-7 border-y border-dashed border-ink/15" />}
            {audio?.key === key && <audio className="mt-1 h-8 w-full" controls preload="none" src={audio.url} aria-label={`Preview ${role} ${stem}`} />}
          </div>;
        })}
      </div>)}
    </div>
  </div>;
}

function StemBeatsPreviewPanel({ pair, adminFetch, open, onError }: {
  pair: { outgoingId: string; incomingId: string };
  adminFetch: ReturnType<typeof useAdminAuth>['adminFetch'];
  open: boolean;
  onError: (message: string) => void;
}) {
  const [peaks, setPeaks] = useState<Record<string, Peaks>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audio, setAudio] = useState<{ key: string; url: string } | null>(null);
  useEffect(() => () => { if (audio?.url) URL.revokeObjectURL(audio.url); }, [audio?.url]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setPeaks({});
    setAudio(null);
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        for (const role of ['outgoing', 'incoming'] as const) {
          for (const stem of ['drums', 'bass', 'other', 'vocals'] as const) {
            const key = `${role}-${stem}`;
            const response = await adminFetch(stemPreviewUrl(pair, role, stem, true), { signal: controller.signal });
            if (!response.ok) throw new Error('This preview expired or is no longer queued. Wait for another Stem Beats transition.');
            const value = await response.json() as Peaks;
            if (!controller.signal.aborted) setPeaks(current => ({ ...current, [key]: value }));
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          const text = cause instanceof Error ? cause.message : 'Stem waveforms are unavailable.';
          setError(text);
          onError(text);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [adminFetch, open, pair, onError]);

  async function loadAudio(role: 'outgoing' | 'incoming', stem: 'drums' | 'bass' | 'other' | 'vocals') {
    const key = `${role}-${stem}`;
    try {
      const response = await adminFetch(stemPreviewUrl(pair, role, stem));
      if (!response.ok) throw new Error('This preview expired or is no longer queued.');
      const url = URL.createObjectURL(await response.blob());
      setAudio({ key, url });
      setError(null);
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : 'Stem audio is unavailable.';
      setError(text);
      onError(text);
    }
  }

  return <div className="border-t border-ink/20 pt-2">
    <p className="text-[10px] text-muted">Stem Beats source windows · latest pair is retained for up to 30 minutes.</p>
    {loading && <p role="status" className="mt-2 text-[10px] text-muted">Loading stem waveforms…</p>}
    {error && <p role="alert" className="mt-2 text-[10px] text-muted">{error}</p>}
    <div className="mt-2 grid gap-x-5 sm:grid-cols-2">
      {(['outgoing', 'incoming'] as const).map(role => <div key={role}>
        <h4 className="mb-1 text-[9px] font-bold tracking-[0.16em] text-muted uppercase">{role}</h4>
        {(['drums', 'bass', 'other', 'vocals'] as const).map(stem => {
          const key = `${role}-${stem}`;
          const waveform = peaks[key];
          return <div key={key} className="border-t border-ink/10 py-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-ink capitalize">{stem}</span>
              <button type="button" onClick={() => void loadAudio(role, stem)}
                className="shrink-0 text-[9px] font-semibold text-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
                {audio?.key === key ? 'Reload audio' : 'Load audio'}
              </button>
            </div>
            {waveform ? <div className="h-7 text-[var(--accent)]"><Waveform peaks={waveform.peaks} /></div>
              : <div className="h-7 border-y border-dashed border-ink/15" />}
            {audio?.key === key && <audio className="mt-1 h-8 w-full" controls preload="none" src={audio.url} aria-label={`Preview ${role} ${stem}`} />}
          </div>;
        })}
      </div>)}
    </div>
  </div>;
}
