'use client';

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type WaveSurfer from 'wavesurfer.js';
import { useQueryClient } from '@tanstack/react-query';
import { AudioLines, AudioWaveform } from 'lucide-react';
import { useLiteMode } from '../../../hooks/useLiteMode';
import { restSlot } from '../../../lib/restFrames';
import { useAdminStationFeed } from '../AdminStationFeed';
import { adminJson, adminResponse, useAdminQuery } from '../../../lib/admin-query';
import { useAdminAuth } from '../../../lib/adminAuth';
import { createColorProbe, mix, resolveCssColor, watchTheme, type Rgb } from '../../../lib/theme-rgb';
import { useDial } from '../../skins/useDial';
import { PlayheadGrip } from './PlayheadGrip';
import styles from './NowPlayingWaveform.module.css';
import { deckElapsedSeconds, finishedTrackSpan, segmentOffsets, queuedTransition, stemTransitionWindow,
  storedWaveformScale, trackLayoutSpan, waveformSnapPosition, displayWaveformPeaks } from './waveform-timeline';
import { DeskRecord } from './DeskRecord';
import { FlowRecord } from './FlowRecord';
import desk from './DeskRecord.module.css';
import { LiveStemPreview } from './LiveStemPreview';
import { EventMarkers, type PlacedMarker, type TimedMarker } from './EventMarkers';
import { deskSwaps } from './desk-dial';
import { SETTLE_WAIT_MS, incomingTint, lanesCloseAt, lanesOpenAt, lanesShown, plainChangeWords, settleTimes, spanZoom, stemChangeWords, type ViewPick } from './desk-view';
import { Placed } from './Placed';
import { useDeskNow } from './useDeskNow';
import { stemSourceSeconds, stemDetailVisible, stemPairKey, stemStyle, waveformKeys, type StemName, type StemTransition } from './stem-preview';
import { useVisualEvents, type VisualEvents } from './visual-events';

const HISTORY_SECONDS = 30;
const PLAYHEAD_START_SECONDS = 15;
/** With the 15 px of beat ticks over it, the height of `.viewport`. */
const WAVEFORM_HEIGHT = 92;
const VIEWPORT_HEIGHT = WAVEFORM_HEIGHT + 15;
const SYNC_OFFSET_KEY = 'subwave.mixing-desk.sync-offset-ms';
const SYNC_STEP_MS = 100;
const MAX_SYNC_OFFSET_MS = 10_000;
/** The drag's own step: under a pixel of travel, so the playhead stays under the hand. */
const SYNC_DRAG_STEP_MS = 10;
/** `--desk-out` and `--desk-in` (globals.css) in Classic's dark, until they are read. */
const DEFAULT_COLORS: { out: Rgb; in: Rgb } = { out: [111, 182, 239], in: [240, 202, 142] };
const EMPTY_SPEECH_FORECASTS: NonNullable<VisualEvents['speechForecasts']> = [];
type DeckTrack = { id: string; duration: number; playbackSpan?: number; overlapAfterSec?: number;
  startedAt: number; playedSeconds?: number };
type TransitionMarker = { airedAt: number; label: string };
type WaveformPeakResponse = {
  durationSec: number;
  peaks: number[];
  scale?: string;
  beatsMs?: number[];
  downbeatsMs?: number[];
};

type DeskGrid = { revision: string | null; beatsMs: number[]; downbeatsMs: number[] };

type DeckAudio = NonNullable<VisualEvents['deckAudio']>[number];

function audioPlaybackSpan(audio: DeckAudio | undefined, duration: number): number {
  return Math.max(0, Math.min(duration || audio?.sourceOut || 0, audio?.sourceOut ?? Infinity) - (audio?.sourceIn ?? 0))
    + (audio?.clip?.seconds ?? 0) + (audio?.lead?.seconds ?? 0);
}

function formatTime(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  return `${Math.floor(safeSeconds / 60)}:${String(safeSeconds % 60).padStart(2, '0')}`;
}

function formatOffset(ms: number): string {
  return `${ms >= 0 ? '+' : '−'}${Math.abs(ms / 1000).toFixed(2)} s`;
}

function describeOffset(ms: number): string {
  return `Timeline offset ${ms >= 0 ? 'later' : 'earlier'} by ${Math.abs(ms / 1000).toFixed(2)} seconds`;
}

function trackSpan(track: DeckTrack): number {
  return track.playedSeconds ?? track.playbackSpan ?? track.duration;
}

function finishTrack(track: DeckTrack, endedAt: number): DeckTrack {
  const playedSeconds = finishedTrackSpan(track.startedAt, endedAt,
    track.playbackSpan ?? track.duration, track.overlapAfterSec);
  return { ...track, playedSeconds };
}

function cssRgb([r, g, b]: Rgb): string {
  return `rgb(${r} ${g} ${b})`;
}

// Memoised: a playhead drag renders the desk on every move, and a track can
// carry hundreds of beat ticks.
const DeckSegment = memo(function DeckSegment({ id, adminFetch, color, pxPerSec, expectedDuration, playedSeconds, onDuration, onError,
  sourceIn = 0, mixClip, clipRole, mix }: {
  id: string;
  adminFetch: (path: string, init?: RequestInit) => Promise<Response>;
  color: string;
  pxPerSec: number;
  expectedDuration: number;
  sourceIn?: number;
  mixClip?: string;
  mix?: StemTransition;
  clipRole?: 'entry' | 'lead';
  playedSeconds?: number;
  onDuration: (id: string, seconds: number) => void;
  onError: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const segment = useRef<HTMLDivElement>(null);
  const player = useRef<WaveSurfer | null>(null);
  const waveformData = useRef<WaveformPeakResponse | null>(null);
  const [missingMix, setMissingMix] = useState(false);
  const [decodedDuration, setDecodedDuration] = useState<number | null>(null);
  const queryClient = useQueryClient();
  const gridKey = waveformKeys.grid(id);
  const { data: beatGrid } = useAdminQuery<DeskGrid>({
    key: gridKey, adminFetch, staleTime: 0,
    refetchInterval: query => query.state.data?.revision ? 30_000 : 15_000,
    request: async (fetcher, signal) => {
      const previous = queryClient.getQueryData<DeskGrid>(gridKey);
      const query = new URLSearchParams({ id });
      if (previous?.revision) query.set('revision', previous.revision);
      const result = await adminJson<DeskGrid & { unchanged?: true }>(
        fetcher, `/now-playing/beat-grid?${query}`, undefined, signal);
      // `unchanged` answers the revision `previous` named, and carries no beats.
      return result.unchanged && previous ? previous : result;
    },
  });
  const duration = decodedDuration ?? expectedDuration;
  const { fileStart, gridStart } = segmentOffsets(sourceIn, clipRole, expectedDuration);
  const width = Math.max(1, duration * pxPerSec);
  const visibleWidth = Math.max(1, (playedSeconds ?? Math.max(0, duration - fileStart)) * pxPerSec);
  const renderOptions = useRef({ pxPerSec, color });

  useLayoutEffect(() => {
    segment.current?.style.setProperty('width', `${visibleWidth}px`);
    host.current?.style.setProperty('width', `${width}px`);
    host.current?.style.setProperty('transform', `translateX(${-fileStart * pxPerSec}px)`);
  }, [width, visibleWidth, fileStart, pxPerSec]);

  useLayoutEffect(() => {
    renderOptions.current = { pxPerSec, color };
    const data = waveformData.current;
    const instance = player.current;
    if (!instance) return;
    instance.setOptions({ width: data ? Math.max(1, data.durationSec * pxPerSec) : width, minPxPerSec: pxPerSec, waveColor: color, progressColor: color });
    // setOptions redraws the previous buffer. Reload local peaks only if a
    // wider layout has exhausted the samples available to the renderer.
    const buffer = instance.getDecodedData();
    if (storedWaveformScale(data?.scale) && data && buffer && buffer.length < Math.ceil(data.durationSec * pxPerSec / 5)) {
      const peaks = displayWaveformPeaks(data.peaks, data.durationSec, pxPerSec);
      void instance.load('', [peaks], data.durationSec).catch(() => {
        if (player.current === instance) onError();
      });
    }
  }, [width, pxPerSec, color, onError]);

  useEffect(() => {
    if (!host.current) return;
    const abort = new AbortController();
    let instance: WaveSurfer | null = null;
    void (async () => {
      try {
        const endpoint = mixClip ? `/now-playing/stem-mix-peaks?clip=${encodeURIComponent(mixClip)}`
          : `/now-playing/waveform-peaks?decode=1&id=${encodeURIComponent(id)}`;
        // Audio previews and waveform decoding are imperative downloads.
        // admin-query-imperative: now-playing-waveform-peaks
        const response = await adminResponse(adminFetch, endpoint, { signal: abort.signal });
        const waveform = await response.json() as WaveformPeakResponse;
        if (!Array.isArray(waveform.peaks) || !(waveform.durationSec > 0)) return;
        if (abort.signal.aborted || !host.current) return;
        const { default: WaveSurfer } = await import('wavesurfer.js');
        if (abort.signal.aborted || !host.current) return;
        const options = renderOptions.current;
        waveformData.current = waveform;
        instance = WaveSurfer.create({
          container: host.current,
          height: WAVEFORM_HEIGHT,
          width: Math.max(1, waveform.durationSec * options.pxPerSec),
          minPxPerSec: options.pxPerSec,
          fillParent: false,
          waveColor: options.color,
          progressColor: options.color,
          cursorWidth: 0,
          barWidth: 3,
          barGap: 2,
          barRadius: 2,
          interact: false,
          hideScrollbar: true,
          peaks: [storedWaveformScale(waveform.scale) ? displayWaveformPeaks(waveform.peaks, waveform.durationSec, options.pxPerSec) : Float32Array.from(waveform.peaks)],
          duration: waveform.durationSec,
        });
        player.current = instance;
        instance.on('redrawcomplete', () => {
          // Keep normal canvas sampling; the timeline moves in physical pixels.
          instance?.getWrapper().querySelectorAll('canvas').forEach(canvas => { canvas.style.imageRendering = 'auto'; });
        });
        instance.once('ready', () => {
          const actual = instance?.getDuration() ?? 0;
          if (actual > 0) {
            setDecodedDuration(actual);
            if (!mixClip) onDuration(id, actual);
          }
        });
      } catch {
        if (!abort.signal.aborted) {
          if (mixClip) setMissingMix(true);
          else onError();
        }
      }
    })();
    return () => {
      abort.abort();
      if (player.current === instance) {
        player.current = null;
        waveformData.current = null;
      }
      instance?.destroy();
    };
  }, [adminFetch, id, mixClip, onDuration, onError]);

  const downbeats = useMemo(() => new Set(beatGrid?.downbeatsMs ?? []), [beatGrid]);

  return <div ref={segment} className={styles.segment} data-track-id={id}>
    {missingMix && <span className="text-muted">Stem transition</span>}
    <div ref={host} className={styles.waveformHost} />
    {beatGrid?.beatsMs.length ? <svg className={styles.beatOverlay}
      viewBox={`0 0 ${Math.max(1, visibleWidth)} ${VIEWPORT_HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
      {beatGrid.beatsMs.map((at, index) => {
        let seconds = at / 1000 - gridStart;
        if (mix?.timing && clipRole && !mix.timing.loop) {
          const side = clipRole === 'entry' ? 'incoming' : 'outgoing';
          const offset = side === 'incoming' ? mix.incomingAtSec : 0;
          const sourceAt = (t: number) => stemSourceSeconds(mix, side, offset + t);
          let low = 0, high = Math.min(expectedDuration, mix.durationSec - offset) - 1e-6;
          const first = sourceAt(low), last = sourceAt(high);
          if (first == null || last == null || at / 1000 < first || at / 1000 > last) return null;
          // Invert the renderer's tempo ramp for this source beat.
          for (let step = 0; step < 20; step++) {
            const mid = (low + high) / 2;
            if ((sourceAt(mid) ?? Infinity) < at / 1000) low = mid;
            else high = mid;
          }
          seconds = high;
        }
        const x = seconds * pxPerSec;
        if (x < 0 || x > visibleWidth) return null;
        const downbeat = downbeats.has(at);
        return <line key={`${at}-${index}`} data-downbeat={downbeat || undefined} className={downbeat ? styles.downbeatTick : styles.beatTick}
          x1={x} x2={x} y1="1" y2={downbeat ? 14 : 6} />;
      })}
    </svg> : null}
  </div>;
});

/** The desk on the song on air. `children` puts it on the tape, above the queue. */
export default function NowPlayingWaveform({ children }: {
  children: (onAir: ReactNode) => ReactNode;
}) {
  const { nowPlaying, trackStartedAt, leadMs, session, state } = useAdminStationFeed();
  const { adminFetch, hydrated, needsAuth } = useAdminAuth();
  const { lite } = useLiteMode();
  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(null);
  const waveformTimeline = useRef<HTMLDivElement>(null);
  const eventTimeline = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const leadingPadding = useRef<HTMLDivElement>(null);
  const trailingPadding = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [currentDuration, setCurrentDuration] = useState(nowPlaying?.duration ?? 0);
  const sourceDurations = useRef(new Map<string,number>());
  const [nextDuration, setNextDuration] = useState(0);
  const [bufferedDuration, setBufferedDuration] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [observedTransitions, setObservedTransitions] = useState<TransitionMarker[]>([]);
  const [colors, setColors] = useState(DEFAULT_COLORS);
  const [historyTracks, setHistoryTracks] = useState<DeckTrack[]>([]);
  const [trimmedHistorySeconds, setTrimmedHistorySeconds] = useState(0);
  const [message, setMessage] = useState('');
  const [syncOffsetMs, setSyncOffsetMs] = useState(0);
  const [syncReady, setSyncReady] = useState(false);
  const [hotStem, setHotStem] = useState<StemName | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  /** The view the operator picked for one pair, over the desk's own timing. */
  const [viewPick, setViewPick] = useState<ViewPick | null>(null);
  const currentId = nowPlaying?.subsonic_id;
  // The station queue can lead the listener's on-air track by the stream buffer.
  const flowOnAir = [state.current, ...state.history].find(item => item?.subsonic_id === currentId && item?.flow)?.flow;
  const events = useVisualEvents().data;
  const deckAudioRef = useRef(events?.deckAudio);
  deckAudioRef.current = events?.deckAudio;
  const jingle = events?.jingle ?? null;
  const bed = events?.bed ?? null;
  const stemTransition = events?.stemTransition ?? null;
  const preparedSpeech = events?.preparedSpeech === true;
  const speechPreparing = events?.speechPreparing === true;
  const speechForecasts = events?.speechForecasts ?? EMPTY_SPEECH_FORECASTS;
  const next = state.upcoming[0];
  const nextId = next?.subsonic_id && next.subsonic_id !== currentId ? next.subsonic_id : undefined;
  // /state leads this listener by its stream buffer. Keep the live queue's
  // current deck mounted between it leaving upcoming and becoming audible.
  const queuedCurrent = currentId && state.current?.subsonic_id !== currentId ? state.current : null;
  const bufferedId = queuedCurrent?.subsonic_id;
  const currentStartedAt = trackStartedAt ?? 0;

  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(SYNC_OFFSET_KEY));
      if (Number.isFinite(saved)) setSyncOffsetMs(Math.max(-MAX_SYNC_OFFSET_MS, Math.min(MAX_SYNC_OFFSET_MS, saved)));
    } catch { /* sync stays session-local when storage is unavailable */ }
    setSyncReady(true);
  }, []);
  useEffect(() => {
    if (!syncReady) return;
    try { window.localStorage.setItem(SYNC_OFFSET_KEY, String(syncOffsetMs)); }
    catch { /* the control still works until this page closes */ }
  }, [syncOffsetMs, syncReady]);
  const transition = queuedTransition(state, currentId, leadMs);
  const stemWindow = stemTransition ? stemTransitionWindow(stemTransition, transition?.airedAt, leadMs) : null;
  const stemStartConfirmed = stemWindow?.confirmed === true;
  const confirmedStemStartAt = stemStartConfirmed ? stemWindow?.startAt ?? null : null;
  const deckAudio = events?.deckAudio;
  const audioFor = (id: string | undefined) => deckAudio?.find(track => track.id === id);
  const currentAudio = audioFor(currentId);
  const sourceSpan = (id: string | undefined, duration: number) => audioPlaybackSpan(audioFor(id), duration);
  const currentPlaybackSpan = currentAudio
    ? sourceSpan(currentId, currentDuration)
    : currentStartedAt > 0 && stemTransition?.outgoingId === currentId && stemWindow
      ? Math.max(0, (stemWindow.startAt - currentStartedAt) / 1000) : currentDuration;
  const currentOverlapSec = currentAudio?.crossSec ?? 0;
  const previousPlayback = useRef({ currentId, nextId, transition });
  const sidePadding = viewportWidth / 2;
  const pxPerSec = viewportWidth / (HISTORY_SECONDS * 2);
  const timelineOrigin = sidePadding + PLAYHEAD_START_SECONDS * pxPerSec;
  // The playhead is the sync control's handle: drag it onto what you hear. It
  // keeps time while it is held, so it can be lined up against passing beats.
  // No wheel: scrolling the dash past it must not change a saved setting.
  const { props: syncHandle, turning: syncing } = useDial<HTMLDivElement>({
    label: 'Timeline sync',
    value: syncOffsetMs,
    onChange: setSyncOffsetMs,
    valueText: describeOffset(syncOffsetMs),
    min: -MAX_SYNC_OFFSET_MS,
    max: MAX_SYNC_OFFSET_MS,
    step: SYNC_DRAG_STEP_MS,
    keyStep: SYNC_STEP_MS,
    pageStep: 1000,
    axis: 'x',
    dragPx: Math.max(0.01, pxPerSec * SYNC_DRAG_STEP_MS / 1000),
    wheelPx: null,
  });
  const viewSeconds = useRef(0);
  /** The timeline pixel at the left edge of the view. */
  const viewLeft = useRef(0);
  const activeTrack = useRef<DeckTrack | null>(currentId ? {
    id: currentId, duration: currentDuration, playbackSpan: currentPlaybackSpan,
    overlapAfterSec: currentOverlapSec, startedAt: currentStartedAt,
  } : null);
  if (activeTrack.current) {
    const activeAudio = audioFor(activeTrack.current.id);
    if (activeAudio) {
      activeTrack.current.overlapAfterSec = activeAudio.crossSec ?? 0;
      activeTrack.current.playbackSpan = activeTrack.current.id === currentId
        ? currentPlaybackSpan : audioPlaybackSpan(activeAudio, activeTrack.current.duration);
    }
  }
  const outgoingTrack = activeTrack.current && activeTrack.current.id !== currentId
    ? finishTrack(activeTrack.current, currentStartedAt)
    : null;
  const visibleHistoryTracks = outgoingTrack
    ? [...historyTracks.filter(track => track.id !== outgoingTrack.id), outgoingTrack]
    : historyTracks;
  const historyRef = useRef(historyTracks);
  const currentIdRef = useRef(currentId);
  const nextIdRef = useRef(nextId);
  const bufferedIdRef = useRef(bufferedId);
  currentIdRef.current = currentId;
  nextIdRef.current = nextId;
  bufferedIdRef.current = bufferedId;

  const updateTrackDuration = useMemo(() => (id: string, duration: number) => {
    sourceDurations.current.set(id,duration);
    const playbackSpan = audioPlaybackSpan(deckAudioRef.current?.find(track => track.id === id), duration);
    if (currentIdRef.current === id) {
      if (activeTrack.current?.id === id) {
        activeTrack.current.duration = duration;
        activeTrack.current.playbackSpan = playbackSpan;
      }
      setCurrentDuration(duration);
    } else if (nextIdRef.current === id) {
      setNextDuration(duration);
    } else if (bufferedIdRef.current === id) {
      setBufferedDuration(duration);
    } else {
      const updated = historyRef.current.map(track => track.id === id ? { ...track, duration, playbackSpan } : track);
      historyRef.current = updated;
      setHistoryTracks(updated);
    }
  }, []);

  useEffect(() => {
    const previous = previousPlayback.current;
    if (currentId && previous.currentId && currentId !== previous.currentId
      && previous.nextId === currentId && previous.transition && currentStartedAt > 0) {
      const label = previous.transition.armed ? previous.transition.label : 'Track change';
      setObservedTransitions(markers => [...markers, { airedAt: currentStartedAt, label }]
        .filter(marker => marker.airedAt >= Date.now() - HISTORY_SECONDS * 1000));
    }
    previousPlayback.current = { currentId, nextId, transition };
  }, [currentId, currentStartedAt, nextId, transition]);

  useEffect(() => {
    if (!currentId) return;
    if (activeTrack.current?.id === currentId) {
      activeTrack.current.startedAt = currentStartedAt;
      activeTrack.current.playbackSpan = currentPlaybackSpan;
      activeTrack.current.overlapAfterSec = currentOverlapSec;
      return;
    }
    const previous = activeTrack.current ? finishTrack(activeTrack.current, currentStartedAt) : null;
    if (previous) {
      const cutoff = currentStartedAt - HISTORY_SECONDS * 1000;
      const candidates = [...historyRef.current, previous];
      const retained = candidates.filter(track => track.startedAt + trackSpan(track) * 1000 > cutoff);
      const trimmed = candidates.filter(track => track.startedAt + trackSpan(track) * 1000 <= cutoff);
      const trimmedSeconds = trimmed.reduce((total, track) => total
        + trackLayoutSpan(trackSpan(track), track.overlapAfterSec), 0);
      historyRef.current = retained;
      setHistoryTracks(retained);
      if (trimmedSeconds) setTrimmedHistorySeconds(value => value + trimmedSeconds);
    }
    activeTrack.current = {
      id: currentId,
      duration: nowPlaying?.duration ?? 0,
      playbackSpan: currentPlaybackSpan,
      overlapAfterSec: currentOverlapSec,
      startedAt: currentStartedAt,
    };
  }, [currentId, currentStartedAt, currentPlaybackSpan, currentOverlapSec, nowPlaying?.duration]);

  useEffect(() => {
    const cutoff = Date.now() - HISTORY_SECONDS * 1000;
    setObservedTransitions(previous => {
      const retained = previous.filter(marker => marker.airedAt > cutoff);
      return retained.length === previous.length ? previous : retained;
    });
    const expired = historyRef.current.filter(track => track.startedAt + trackSpan(track) * 1000 <= cutoff);
    if (!expired.length) return;
    const retained = historyRef.current.filter(track => track.startedAt + trackSpan(track) * 1000 > cutoff);
    historyRef.current = retained;
    setHistoryTracks(retained);
    setTrimmedHistorySeconds(value => value + expired.reduce((total, track) => total
      + trackLayoutSpan(trackSpan(track), track.overlapAfterSec), 0));
  }, [elapsed]);

  const historySeconds = visibleHistoryTracks.reduce((total, track) => total
    + trackLayoutSpan(trackSpan(track), track.overlapAfterSec), 0);
  const bufferedSpan = sourceSpan(bufferedId, bufferedDuration);
  const nextSpan = sourceSpan(nextId, nextDuration);
  const totalTimelineSec = trimmedHistorySeconds + historySeconds
    + trackLayoutSpan(currentPlaybackSpan, currentOverlapSec)
    + trackLayoutSpan(bufferedSpan, audioFor(bufferedId)?.crossSec)
    + trackLayoutSpan(nextSpan, audioFor(nextId)?.crossSec);
  const timelineWidth = Math.max(viewportWidth, sidePadding * 2 + (PLAYHEAD_START_SECONDS + totalTimelineSec) * pxPerSec);
  // One list keeps a preloaded WaveSurfer instance mounted as its role changes.
  const deckTracks = [...visibleHistoryTracks];
  if (currentId && hydrated && !needsAuth) deckTracks.push({ id: currentId, duration: currentDuration,
    playbackSpan: currentPlaybackSpan, overlapAfterSec: currentOverlapSec,
    playedSeconds: currentPlaybackSpan, startedAt: currentStartedAt });
  if (bufferedId && bufferedId !== currentId && bufferedId !== nextId && hydrated && !needsAuth)
    deckTracks.push({ id: bufferedId, duration: bufferedDuration, playbackSpan: sourceSpan(bufferedId, bufferedDuration),
      overlapAfterSec: audioFor(bufferedId)?.crossSec, startedAt: 0 });
  if (nextId && hydrated && !needsAuth) deckTracks.push({ id: nextId, duration: nextDuration, playbackSpan: nextSpan,
    overlapAfterSec: audioFor(nextId)?.crossSec, startedAt: 0 });

  useLayoutEffect(() => {
    waveformTimeline.current?.style.setProperty('width', `${timelineWidth}px`);
    eventTimeline.current?.style.setProperty('width', `${timelineWidth}px`);
    leadingPadding.current?.style.setProperty('width', `${timelineOrigin + trimmedHistorySeconds * pxPerSec}px`);
    trailingPadding.current?.style.setProperty('width', `${sidePadding}px`);
  }, [timelineWidth, timelineOrigin, sidePadding, trimmedHistorySeconds, pxPerSec]);

  useEffect(() => {
    const probe = createColorProbe();
    if (!probe || !viewportElement) return;
    // Read where the desk sits: the admin declares the two songs' colours.
    const update = () => {
      const theme = getComputedStyle(viewportElement);
      const read = (token: string, fallback: Rgb) => resolveCssColor(probe, theme.getPropertyValue(token).trim(), fallback);
      const next = { out: read('--desk-out', DEFAULT_COLORS.out), in: read('--desk-in', DEFAULT_COLORS.in) };
      setColors(previous => cssRgb(previous.out) === cssRgb(next.out) && cssRgb(previous.in) === cssRgb(next.in) ? previous : next);
    };
    update();
    return watchTheme(update);
  }, [viewportElement]);

  useEffect(() => {
    if (!viewportElement) return;
    const element = viewportElement;
    const resize = () => setViewportWidth(element.clientWidth);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewportElement]);

  useEffect(() => {
    setCurrentDuration(sourceDurations.current.get(currentId ?? '') ?? nowPlaying?.duration ?? 0);
    setNextDuration(sourceDurations.current.get(next?.subsonic_id ?? '') ?? next?.duration ?? 0);
    setBufferedDuration(sourceDurations.current.get(queuedCurrent?.subsonic_id ?? '') ?? queuedCurrent?.duration ?? 0);
    setMessage('');
  }, [currentId, next?.subsonic_id, needsAuth, nowPlaying?.duration, next?.duration,
    queuedCurrent?.subsonic_id, queuedCurrent?.duration]);



  useEffect(() => {
    if (!currentDuration) return;
    const update = () => setElapsed(currentStartedAt ? Math.max(0, (Date.now() - currentStartedAt) / 1000) : 0);
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [currentDuration, currentStartedAt]);

  useEffect(() => {
    const element = viewportElement;
    if (!element || !viewportWidth) return;
    let frame = 0;
    const maxScroll = Math.max(0, timelineWidth - viewportWidth);
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    let lastTransform = '';
    let slot = -1;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      // The playhead creeps along at some 15 px a second; only a hand on it is quicker.
      if (!syncing && restSlot(now) === slot) return;
      slot = restSlot(now);
      // The offset goes on after the reduced-motion step, or a drag would move a second at a time.
      const liveElapsed = currentStartedAt
        ? deckElapsedSeconds((Date.now() - currentStartedAt) / 1000, lite || motionPreference.matches) + syncOffsetMs / 1000 : 0;
      const { snappedSeconds, playheadPercent } = waveformSnapPosition(liveElapsed, syncing ? viewSeconds.current : undefined);
      viewSeconds.current = snappedSeconds;
      const scrollLeft = Math.min(sidePadding + (trimmedHistorySeconds + historySeconds + snappedSeconds) * pxPerSec, maxScroll);
      viewLeft.current = scrollLeft;
      const transform = `translate3d(${-scrollLeft}px, 0, 0)`;
      if (lastTransform !== transform) {
        waveformTimeline.current?.style.setProperty('transform', transform);
        eventTimeline.current?.style.setProperty('transform', transform);
        lastTransform = transform;
      }
      playhead.current?.style.setProperty('left', `${playheadPercent}%`);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [currentStartedAt, viewportElement, viewportWidth, timelineWidth, pxPerSec, sidePadding, trimmedHistorySeconds, historySeconds, syncOffsetMs, syncing, lite]);

  const markers = useMemo(() => {
    if (!currentStartedAt || !currentDuration) return [];
    const speech: TimedMarker[] = (session.messages || []).flatMap(turn => {
      if (turn.role !== 'segment' || turn.kind === 'jingle') return [];
      const airedAt = typeof turn.meta?.airedAt === 'string' ? Date.parse(turn.meta.airedAt) + leadMs : NaN;
      const durationMs = Number(turn.meta?.durationMs);
      return Number.isFinite(airedAt) && Number.isFinite(durationMs) && durationMs > 0
        ? [{ kind: 'speech', airedAt, durationMs, label: turn.text || 'Speech', voiceId: typeof turn.meta?.voiceId === 'string' ? turn.meta.voiceId : undefined }]
        : [];
    });
    const airedVoiceIds = new Set(speech.flatMap(marker => marker.voiceId ? [marker.voiceId] : []));
    const forecasts: TimedMarker[] = speechForecasts.flatMap(forecast => {
      const airedAt = Date.parse(forecast.expectedAt) + leadMs;
      return airedVoiceIds.has(forecast.voiceId) || !Number.isFinite(airedAt) || forecast.durationMs <= 0
        ? []
        : [{ kind: 'speech', airedAt, durationMs: forecast.durationMs, label: forecast.text || 'Speech', voiceId: forecast.voiceId, estimated: true }];
    });
    const jingles: TimedMarker[] = jingle
      ? [{ kind: 'jingle', airedAt: Date.parse(jingle.airedAt) + leadMs, durationMs: jingle.durationMs, label: 'Jingle' }]
      : [];
    const beds: TimedMarker[] = bed
      ? [{ kind: 'bed', airedAt: Date.parse(bed.airedAt) + leadMs, durationMs: bed.durationMs ?? 0, label: 'Bed' }]
      : [];
    return [...speech, ...forecasts, ...jingles, ...beds].filter(marker => Number.isFinite(marker.airedAt) && (marker.kind === 'bed' || marker.durationMs > 0));
  }, [bed, currentDuration, currentStartedAt, jingle, leadMs, session.messages, speechForecasts]);

  const timelineX = (at: number) => timelineOrigin + (trimmedHistorySeconds + historySeconds + (at - currentStartedAt) / 1000) * pxPerSec;
  const placedMarkers = markers.flatMap((marker): PlacedMarker[] => {
    const timelineStart = currentStartedAt - (trimmedHistorySeconds + historySeconds) * 1000;
    const timelineEnd = currentStartedAt + (currentDuration + bufferedDuration + nextDuration) * 1000;
    if (marker.airedAt < timelineStart || marker.airedAt > timelineEnd) return [];
    const start = Math.max(timelineStart, marker.airedAt);
    const end = marker.airedAt + marker.durationMs;
    if (marker.kind !== 'bed' && end <= start) return [];
    const left = timelineX(start);
    return [{ ...marker, left, width: Math.max(2, end > start ? timelineX(end) - left : 2) }];
  });

  const crossSec = visibleHistoryTracks.at(-1)?.overlapAfterSec ?? 0;
  const stemComesIn = !!stemTransition && !!currentId && stemTransition.incomingId === currentId;
  // The change the song on air is part of ends here, and its colours settle after
  // it. The latest end seen for this song is kept: the station forgets a clip
  // while its song is still in the incoming colour.
  const changeEnd = useRef<{ id: string | undefined; at: number }>({ id: undefined, at: 0 });
  const endsAt = Math.max(currentStartedAt > 0 ? currentStartedAt + crossSec * 1000 : 0, stemComesIn && stemWindow ? stemWindow.endAt : 0);
  changeEnd.current = { id: currentId, at: changeEnd.current.id === currentId ? Math.max(changeEnd.current.at, endsAt) : endsAt };
  const settleFrom = changeEnd.current.at + SETTLE_WAIT_MS;
  const openAt = stemWindow ? lanesOpenAt(stemWindow.startAt) : 0;
  const closeAt = stemWindow ? lanesCloseAt(stemWindow.endAt) : 0;
  const now = useDeskNow([openAt, stemWindow?.startAt ?? 0, stemWindow?.endAt ?? 0, closeAt, ...settleTimes(settleFrom)], syncOffsetMs, stemWindow?.startAt);

  const tint = currentStartedAt > 0 ? incomingTint(now, settleFrom) : 0;
  const songColors = useMemo(() => ({ out: cssRgb(colors.out), in: cssRgb(colors.in), onAir: cssRgb(mix(colors.out, colors.in, tint)) }), [colors, tint]);
  const colorOf = (track: DeckTrack) => track.id === currentId ? songColors.onAir
    : track.id === nextId || track.id === bufferedId ? songColors.in : songColors.out;

  const detailVisible = !!stemTransition && stemDetailVisible(stemTransition, currentId, visibleHistoryTracks, now, HISTORY_SECONDS, stemWindow);
  // The stem change this song is part of: going out in it, or come in by it and not yet settled.
  const recordStem = stemTransition && (stemTransition.outgoingId === currentId || (stemComesIn && now < settleFrom)) ? stemTransition : null;
  const swaps = useMemo(() => stemTransition && deskSwaps(stemTransition), [stemTransition]);
  const pairKey = stemTransition ? stemPairKey(stemTransition) : null;
  const lanesReady = detailVisible && !!recordStem && !!pairKey && !!stemWindow && now < closeAt;
  // By itself, but never out from under an operator who is syncing by ear.
  const lanesOpen = lanesReady && lanesShown(viewPick, pairKey, now, openAt, syncing || syncOpen);
  const blending = !!stemWindow && stemStartConfirmed && now >= stemWindow.startAt && now < stemWindow.endAt;

  // Just before the views change places, aim the zoom at the blend, so the
  // waveform grows into its parts and the parts shrink back into the waveform.
  const blendLeft = stemWindow && currentStartedAt > 0 ? timelineX(stemWindow.startAt) : null;
  const blendWidth = stemTransition ? stemTransition.durationSec * pxPerSec : 0;
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const { scale, origin } = blendLeft == null || !viewportWidth ? spanZoom(0, 0)
      : spanZoom((blendLeft - viewLeft.current) / viewportWidth, blendWidth / viewportWidth);
    // The hidden view takes its new aim at once, before either one moves.
    element.toggleAttribute('data-aiming', true);
    element.style.setProperty('--zoom', String(scale));
    element.style.setProperty('--zoom-origin', `${origin * 100}%`);
    void element.offsetWidth;
    element.toggleAttribute('data-aiming', false);
    element.toggleAttribute('data-lanes', lanesOpen);
    // Only as the view changes: a zoom under way keeps the aim it started with. And
    // on a new element: the queue card moves the desk once its seam read lands
    // (SeamCard), and the new stage has to be told which view is showing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lanesOpen, viewportElement]);

  const pairTracks = [state.current, ...state.history, ...state.upcoming, nowPlaying];
  const songOf = (id: string | undefined) => pairTracks.find(track => track?.subsonic_id === id);
  const nameOf = (track: { title?: string; artist?: string } | null | undefined) => [track?.title, track?.artist].filter(Boolean).join(' — ');
  // For one listener buffer /state is already a song ahead, and the seam into
  // that song has left it. Keep the last thing it said about that seam.
  const seam = useRef<{ id: string | undefined; label: string | null; at: number | null }>({ id: undefined, label: null, at: null });
  const comingId = queuedCurrent ? queuedCurrent.subsonic_id : nextId;
  if (transition) seam.current = { id: comingId, label: transition.armed ? transition.label : null, at: transition.airedAt };
  const known = seam.current.id === comingId ? seam.current : null;
  const incomingSong = songOf(recordStem?.incomingId);
  const change = recordStem && now < (stemWindow?.endAt ?? Infinity)
    ? stemChangeWords(recordStem, stemWindow && currentStartedAt > 0 ? (now - stemWindow.startAt) / 1000 : null, stemStartConfirmed,
      songOf(recordStem.outgoingId)?.title || 'The last song', nameOf(incomingSong) || 'the next song')
    : plainChangeWords(comingId ? nameOf(songOf(comingId)) || 'the next song' : null, known?.label ?? null, known?.at ? (known.at - now) / 1000 : null);

  const onError = useMemo(() => () => setMessage('Could not load one of the current queue recordings.'), [setMessage]);
  let trackOffsetSeconds = 0;
  // A queue promotion and history expiry both change the array index.
  // Keep the most recent occurrence mounted through both changes.
  const trackSegments = deckTracks.flatMap((track, trackIndex) => {
    const repeat = deckTracks.slice(trackIndex + 1).filter(other => other.id === track.id).length;
    const audio = audioFor(track.id);
    const clip = audio?.clip;
    const color = colorOf(track);
    const span = track.playedSeconds ?? sourceSpan(track.id, track.duration);
    const overlapAfterSec = Math.min(span, track.overlapAfterSec ?? audio?.crossSec ?? 0);
    const left = timelineOrigin + (trimmedHistorySeconds + trackOffsetSeconds) * pxPerSec;
    trackOffsetSeconds += trackLayoutSpan(span, overlapAfterSec);
    const clipSpan = Math.min(span, clip?.seconds ?? 0);
    const nativeSpan = Math.max(0, sourceSpan(track.id, track.duration) - (clip?.seconds ?? 0) - (audio?.lead?.seconds ?? 0));
    const sourceSeconds = Math.min(span - clipSpan, nativeSpan);
    const leadSpan = Math.min(Math.max(0, span - clipSpan - sourceSeconds), audio?.lead?.seconds ?? 0);
    const segmentWidth = Math.max(0, clipSpan + sourceSeconds + leadSpan) * pxPerSec;
    const segments = [
      ...(clip && clipSpan > 0 ? [<DeckSegment key={clip.file} id={track.id} mixClip={clip.file} clipRole="entry"
        mix={stemTransition?.incomingId === track.id ? stemTransition : undefined}
        adminFetch={adminFetch} color={color} pxPerSec={pxPerSec} expectedDuration={clip.seconds}
        playedSeconds={clipSpan} sourceIn={audio?.sourceIn}
        onDuration={updateTrackDuration} onError={onError} />] : []),
      <DeckSegment key={track.id} id={track.id} adminFetch={adminFetch} color={color} pxPerSec={pxPerSec}
        expectedDuration={track.duration} playedSeconds={sourceSeconds}
        sourceIn={audio?.sourceIn} onDuration={updateTrackDuration} onError={onError} />,
      ...(audio?.lead && leadSpan > 0 ? [<DeckSegment key={audio.lead.file} id={track.id}
        mixClip={audio.lead.file} clipRole="lead" mix={stemTransition?.outgoingId === track.id ? stemTransition : undefined} adminFetch={adminFetch} color={color} pxPerSec={pxPerSec}
        expectedDuration={audio.lead.seconds} playedSeconds={leadSpan} sourceIn={audio.sourceIn + nativeSpan}
        onDuration={updateTrackDuration} onError={onError} />] : []),
    ];
    return [<div key={`${track.id}-${repeat}`} className={styles.trackSegments}
      ref={element => {
        if (!element) return;
        element.style.left = `${left}px`;
        element.style.width = `${segmentWidth}px`;
      }}>
      {segments}
    </div>];
  });

  const blendBand = blendLeft != null && stemTransition && (currentId === stemTransition.outgoingId || stemComesIn)
    && <Placed as="div" className={styles.blendBand} role="img" left={`${blendLeft}px`} width={`${blendWidth}px`}
      aria-label={`${stemStartConfirmed ? 'Observed' : 'Planned'} ${stemStyle(stemTransition)} stem transition`}
      title={`${stemStyle(stemTransition)} · ${stemTransition.durationSec.toFixed(1)} seconds`} />;

  return children(<section className={desk.frame} aria-label="On Air waveform and timeline">
    <div className={desk.row}>
      {flowOnAir && currentId ? <FlowRecord trackId={currentId} index={flowOnAir.index} size={flowOnAir.size} label={flowOnAir.label} durations={flowOnAir.durations} startedAt={currentStartedAt} duration={currentDuration} syncOffsetMs={syncOffsetMs} /> :
      <DeskRecord onAirId={currentId} onAirAt={currentStartedAt} crossSec={crossSec} settleFrom={settleFrom}
        stem={recordStem} swaps={swaps} startAt={currentStartedAt > 0 ? stemWindow?.startAt ?? null : null} sure={stemStartConfirmed}
        incoming={incomingSong?.title || 'the next song'} syncOffsetMs={syncOffsetMs} hot={hotStem} onHot={setHotStem} />}
      <div className="min-w-0 space-y-2">
        <div className="flex h-5 min-w-0 items-baseline justify-between gap-3 whitespace-nowrap">
          <span className="min-w-0 truncate text-[13px] text-ink">
            <span className="mr-1 text-[11px] font-bold text-vermilion">On air</span>{' '}
            <Placed as="strong" color={`color-mix(in oklab, var(--desk-in-name) ${tint * 100}%, var(--desk-out-name))`}>{nowPlaying?.title || '—'}</Placed>{nowPlaying?.artist ? <span className="text-muted"> — {nowPlaying.artist}</span> : null}
          </span>
          {lanesOpen
            ? <span className="max-w-1/2 min-w-0 truncate text-[11px]">
              <span className={styles.outgoingName}>{songOf(stemTransition?.outgoingId)?.title || 'Last song'} above</span>
              {/* A phone has room for one; the sentence under it names the other in its colour. */}
              <span className="max-sm:hidden"><span className="text-muted"> · </span>
                <span className={styles.incomingName}>{incomingSong?.title || 'next song'} below</span></span>
            </span>
            : <span className="shrink-0 text-[11px] text-muted tabular-nums" aria-label="Listener playback time"
              title="Playback includes the station’s listener buffer. The Queue shows station time.">
              {formatTime(elapsed)}{sourceDurations.current.has(currentId ?? '') && ` of ${formatTime(currentDuration)}`}
            </span>}
        </div>

        {/* One box of a fixed height for both views: they change places inside
            it, so nothing on the page moves when a blend opens by itself. */}
        <div ref={stage} className={styles.stage}>
          <div className={styles.waves} inert={lanesOpen}>
            <div className={styles.eventsViewport} role="img" aria-label="Speech, jingle and bed timeline">
              <div ref={eventTimeline} className={styles.eventsTimeline}>
                <div className={styles.eventLane}><EventMarkers markers={placedMarkers} unit="px" length={timelineWidth} /></div>
              </div>
            </div>
            <div className={styles.deck}>
              <div ref={setViewportElement} className={styles.viewport} aria-label="Scrolling current and next track waveforms">
                <div ref={waveformTimeline} className={styles.timeline}>
                  <div ref={leadingPadding} className="shrink-0" aria-hidden="true" />
                  {trackSegments}
                  <div ref={trailingPadding} className="shrink-0" aria-hidden="true" />
                  {blendBand}
                  {observedTransitions.map(marker => <Placed as="div" key={marker.airedAt} className={`${styles.transitionMarker} ${styles.observedTransitionMarker}`} role="img"
                    aria-label={`Observed incoming entry: ${marker.label}`} title={`Observed incoming entry: ${marker.label}`} data-observed="true"
                    left={`${timelineX(marker.airedAt)}px`}>
                    <span className={styles.transitionLabel}>{marker.label}</span>
                  </Placed>)}
                  {transition && !blendBand && currentStartedAt > 0 && <Placed as="div" className={styles.transitionMarker} role="img"
                    aria-label={`Estimated incoming entry: ${transition.label}`} title={`Estimated incoming entry: ${transition.label}. Timing may change before it airs.`}
                    data-transition-armed={transition.armed} left={`${timelineX(transition.airedAt)}px`} />}
                </div>
              </div>
              <div ref={playhead} className={styles.playhead} data-playhead="" data-syncing={syncing || undefined}>
                <span className={styles.playheadNeedle} aria-hidden="true" />
                <div {...syncHandle} className={styles.playheadHandle} title="Drag onto what you hear to sync the timeline">
                  <PlayheadGrip syncing={syncing} />
                </div>
                {syncing && <span className={styles.playheadReadout} aria-hidden="true">{formatOffset(syncOffsetMs)}</span>}
              </div>
            </div>
            <div className={styles.syncControls} role="group" aria-label="Timeline audio sync">
              {preparedSpeech ? <span className={styles.speechStatus} title="Prepared speech can still be dropped before it airs." role="status">Speech ready</span>
                : speechPreparing && <span className={styles.speechStatus} role="status">Preparing speech</span>}
              {syncOpen && <>
                <button type="button" aria-label="Move timeline earlier by 0.10 seconds"
                  disabled={syncOffsetMs <= -MAX_SYNC_OFFSET_MS} onClick={() => setSyncOffsetMs(value => Math.max(-MAX_SYNC_OFFSET_MS, value - SYNC_STEP_MS))}>−</button>
                {/* The handle speaks for itself while it moves. */}
                <output aria-live={syncing ? 'off' : 'polite'} aria-label={describeOffset(syncOffsetMs)}>
                  {formatOffset(syncOffsetMs)}
                </output>
                <button type="button" aria-label="Move timeline later by 0.10 seconds"
                  disabled={syncOffsetMs >= MAX_SYNC_OFFSET_MS} onClick={() => setSyncOffsetMs(value => Math.min(MAX_SYNC_OFFSET_MS, value + SYNC_STEP_MS))}>+</button>
                <button type="button" disabled={syncOffsetMs === 0} onClick={() => setSyncOffsetMs(0)}>Reset</button>
              </>}
              <button type="button" className={styles.syncToggle} aria-expanded={syncOpen} onClick={() => setSyncOpen(value => !value)}>
                {syncOpen ? 'Done' : syncOffsetMs ? `Synced ${formatOffset(syncOffsetMs)}` : 'Sync to what I hear'}
              </button>
            </div>
          </div>
          <div className={styles.parts} inert={!lanesOpen}>
            {detailVisible && stemTransition && stemWindow && <LiveStemPreview key={pairKey} transition={stemTransition}
              startAt={confirmedStemStartAt} active={blending} syncOffsetMs={syncOffsetMs} adminFetch={adminFetch}
              events={markers} eventsFrom={stemWindow.startAt} hot={hotStem} onHot={setHotStem} />}
          </div>
        </div>
      </div>
    </div>
    <div className={styles.change}>
      <div className="min-w-0 flex-1">
        <p className={styles.changeLead}>{change.lead} {change.song && <strong className={styles.incomingName}>{change.song}</strong>}</p>
        <p className={styles.changeDetail}>{message || change.detail}</p>
      </div>
      {lanesReady && pairKey && <button type="button" className={styles.viewToggle} aria-label={lanesOpen ? 'Show waveform' : 'Show parts'}
        onClick={() => setViewPick({ pair: pairKey, lanes: !lanesOpen, early: now < openAt })}>
        {lanesOpen ? <AudioLines size={15} aria-hidden="true" /> : <AudioWaveform size={15} aria-hidden="true" />}
        <span className="max-sm:hidden">{lanesOpen ? 'Show waveform' : 'Show parts'}</span>
      </button>}
    </div>
  </section>);
}
