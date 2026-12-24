'use client';

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type WaveSurfer from 'wavesurfer.js';
import { ArrowLeftToLine, ArrowRightToLine, AudioLines, Disc3 } from 'lucide-react';
import { useStationFeed } from '../../../hooks/useStationFeed';
import { adminJson, adminResponse, useAdminQuery } from '../../../lib/admin-query';
import { useAdminAuth } from '../../../lib/adminAuth';
import { createColorProbe, mix, readThemeRgb, watchTheme } from '../../../lib/theme-rgb';
import { useDial } from '../../skins/useDial';
import { PlayheadGrip } from './PlayheadGrip';
import styles from './NowPlayingWaveform.module.css';
import { deckElapsedSeconds, finishedTrackSpan, segmentOffsets, queuedTransition, stemTransitionWindow,
  storedWaveformScale, trackLayoutSpan, waveformSnapPosition, displayWaveformPeaks } from './waveform-timeline';
import { DeskRecord } from './DeskRecord';
import desk from './DeskRecord.module.css';
import { LiveStemPreview } from './LiveStemPreview';
import { cueStatusLabel, gridStatusLabel, MixingDeskStatusIcon, pairStatusLabel, showsStemBeatsCues } from './MixingDeskStatusIcon';
import { stemSourceSeconds, stemDetailVisible, stemPairKey, stemPhase, stemStyle, waveformKeys, type StemName, type StemTransition } from './stem-preview';

const HISTORY_SECONDS = 30;
const PLAYHEAD_START_SECONDS = 15;
const WAVEFORM_HEIGHT = 44;
const SYNC_OFFSET_KEY = 'subwave.mixing-desk.sync-offset-ms';
const SYNC_STEP_MS = 100;
const MAX_SYNC_OFFSET_MS = 10_000;
/** The drag's own step: under a pixel of travel, so the playhead stays under the hand. */
const SYNC_DRAG_STEP_MS = 10;
const DEFAULT_COLORS = { current: '#d94b2a', next: '#d94b2a' };
type TimedMarker = { kind: 'speech' | 'jingle' | 'bed'; airedAt: number; durationMs: number; label: string; voiceId?: string; estimated?: boolean };
type VisualEvents = {
  preparedSpeech?: boolean;
  speechPreparing?: boolean;
  speechForecasts?: Array<{ voiceId: string; expectedAt: string; durationMs: number; text: string }>;
  jingle?: { airedAt: string; durationMs: number } | null;
  bed?: { airedAt: string; durationMs?: number } | null;
  stemTransition?: StemTransition | null;
  deckAudio?: Array<{ id: string; startedAt?: string; sourceIn: number; sourceOut?: number; crossSec?: number;
    clip?: { file: string; seconds: number }; lead?: { file: string; seconds: number } }>;
  stemStatus?: {
    currentHeadGrid: boolean | null;
    currentTailGrid: boolean | null;
    incomingCue: 'unavailable' | 'suitable' | 'unknown';
    outgoingCue: 'unavailable' | 'suitable' | 'unknown';
    regular: 'unavailable' | 'suitable' | 'verified' | 'unknown';
    stemBeats: 'unavailable' | 'suitable' | 'verified' | 'unknown';
  } | null;
};
const EMPTY_SPEECH_FORECASTS: NonNullable<VisualEvents['speechForecasts']> = [];
type DeckTrack = { id: string; duration: number; playbackSpan?: number; overlapAfterSec?: number;
  startedAt: number; colorRole: 'accent' | 'accent2'; playedSeconds?: number };
type TransitionMarker = { airedAt: number; label: string };
type WaveformPeakResponse = {
  durationSec: number;
  peaks: number[];
  scale?: string;
  beatsMs?: number[];
  downbeatsMs?: number[];
};

type DeckAudio = NonNullable<VisualEvents['deckAudio']>[number];

export type MixingDeskRender = {
  onAir: ReactNode;
  stemPreviewForId?: string;
  renderStemPreview: (open: boolean) => ReactNode;
};

function audioPlaybackSpan(audio: DeckAudio | undefined, duration: number): number {
  return Math.max(0, Math.min(duration || audio?.sourceOut || 0, audio?.sourceOut ?? Infinity) - (audio?.sourceIn ?? 0))
    + (audio?.clip?.seconds ?? 0) + (audio?.lead?.seconds ?? 0);
}

export function MixingDeskStatus() {
  const { nowPlaying } = useStationFeed();
  const { adminFetch, hydrated, needsAuth } = useAdminAuth();
  const currentId = nowPlaying?.subsonic_id;
  const visualEvents = useAdminQuery<VisualEvents>({
    key: waveformKeys.events(currentId),
    adminFetch,
    enabled: !!currentId && hydrated && !needsAuth,
    staleTime: 0,
    refetchInterval: 1000,
    placeholderData: previous => previous,
    request: (fetcher, signal) => adminJson<VisualEvents>(fetcher,
      `/now-playing/visual-events?id=${encodeURIComponent(currentId!)}`, undefined, signal),
  });
  const status = visualEvents.data?.stemStatus;
  if (!currentId) return null;
  const useBeatsCues = showsStemBeatsCues(status?.regular, status?.stemBeats);
  const headState = useBeatsCues ? status?.incomingCue ?? 'unknown'
    : status?.currentHeadGrid == null ? 'unknown' : status.currentHeadGrid ? 'ready' : 'unavailable';
  const tailState = useBeatsCues ? status?.outgoingCue ?? 'unknown'
    : status?.currentTailGrid == null ? 'unknown' : status.currentTailGrid ? 'ready' : 'unavailable';
  const headLabel = useBeatsCues ? cueStatusLabel('Incoming', headState) : gridStatusLabel('Current head', headState);
  const tailLabel = useBeatsCues ? cueStatusLabel('Outgoing', tailState) : gridStatusLabel('Current tail', tailState);
  return <div className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Current to next track stem status">
    <MixingDeskStatusIcon icon={ArrowLeftToLine} grid={!useBeatsCues} cue={useBeatsCues} label={headLabel} state={headState} />
    <MixingDeskStatusIcon icon={ArrowRightToLine} grid={!useBeatsCues} cue={useBeatsCues} label={tailLabel} state={tailState} />
    <MixingDeskStatusIcon icon={AudioLines} label={pairStatusLabel('Stem Blend', status?.regular ?? 'unknown')}
      state={status?.regular ?? 'unknown'} />
    <MixingDeskStatusIcon icon={Disc3} label={pairStatusLabel('Stem Beats', status?.stemBeats ?? 'unknown')}
      state={status?.stemBeats ?? 'unknown'} />
  </div>;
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

function cssRgb([r, g, b]: readonly number[]): string {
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
  const [beatGrid, setBeatGrid] = useState<{ beatsMs: number[]; downbeatsMs: number[] } | null>(null);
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
        // admin-query-imperative: now-playing-waveform-peaks
        const endpoint = mixClip ? `/now-playing/stem-mix-peaks?clip=${encodeURIComponent(mixClip)}`
          : `/now-playing/waveform-peaks?decode=1&id=${encodeURIComponent(id)}`;
        const [response, gridResponse] = await Promise.all([
          adminResponse(adminFetch, endpoint, { signal: abort.signal }),
          mixClip
            ? adminResponse(adminFetch, `/now-playing/waveform-peaks?id=${encodeURIComponent(id)}`, { signal: abort.signal })
              .then(result => result.json() as Promise<WaveformPeakResponse>).catch(() => null)
            : Promise.resolve(null),
        ]);
        const waveform = await response.json() as WaveformPeakResponse;
        if (!Array.isArray(waveform.peaks) || !(waveform.durationSec > 0)) {
          setBeatGrid({ beatsMs: [], downbeatsMs: [] });
          return;
        }
        if (abort.signal.aborted || !host.current) return;
        const grid = mixClip ? gridResponse : waveform;
        if (grid) setBeatGrid({ beatsMs: grid.beatsMs ?? [], downbeatsMs: grid.downbeatsMs ?? [] });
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
      viewBox={`0 0 ${Math.max(1, visibleWidth)} 59`} preserveAspectRatio="none" aria-hidden="true">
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

export default function NowPlayingWaveform({ children }: {
  children: (desk: MixingDeskRender) => ReactNode;
}) {
  const { nowPlaying, trackStartedAt, leadMs, session, state } = useStationFeed();
  const { adminFetch, hydrated, needsAuth } = useAdminAuth();
  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(null);
  const waveformTimeline = useRef<HTMLDivElement>(null);
  const eventTimeline = useRef<HTMLDivElement>(null);
  const stemsTimeline = useRef<HTMLDivElement>(null);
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
  const [colorPhase, setColorPhase] = useState(false);
  const [historyTracks, setHistoryTracks] = useState<DeckTrack[]>([]);
  const [trimmedHistorySeconds, setTrimmedHistorySeconds] = useState(0);
  const [message, setMessage] = useState('');
  const [syncOffsetMs, setSyncOffsetMs] = useState(0);
  const [syncReady, setSyncReady] = useState(false);
  const [hotStem, setHotStem] = useState<StemName | null>(null);
  const currentId = nowPlaying?.subsonic_id;
  const visualEvents = useAdminQuery<VisualEvents>({
    key: [...waveformKeys.events(currentId), leadMs],
    adminFetch,
    enabled: !!currentId && hydrated && !needsAuth,
    staleTime: 0,
    refetchInterval: 1000,
    placeholderData: previous => previous,
    request: (fetcher, signal) => adminJson<VisualEvents>(fetcher,
      `/now-playing/visual-events?id=${encodeURIComponent(currentId!)}&leadMs=${leadMs}`, undefined, signal),
  });
  const events = visualEvents.data;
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
  const activeTrack = useRef<DeckTrack | null>(currentId ? {
    id: currentId, duration: currentDuration, playbackSpan: currentPlaybackSpan,
    overlapAfterSec: currentOverlapSec, startedAt: currentStartedAt, colorRole: colorPhase ? 'accent2' : 'accent',
  } : null);
  if (activeTrack.current) {
    const activeAudio = audioFor(activeTrack.current.id);
    if (activeAudio) {
      activeTrack.current.overlapAfterSec = activeAudio.crossSec ?? 0;
      activeTrack.current.playbackSpan = activeTrack.current.id === currentId
        ? currentPlaybackSpan : audioPlaybackSpan(activeAudio, activeTrack.current.duration);
    }
  }
  const phaseRole = colorPhase ? 'accent2' : 'accent';
  const currentRole = activeTrack.current && activeTrack.current.id !== currentId
    ? (activeTrack.current.colorRole === 'accent' ? 'accent2' : 'accent')
    : phaseRole;
  const nextRole = currentRole === 'accent' ? 'accent2' : 'accent';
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
      setColorPhase(value => !value);
    }
    activeTrack.current = {
      id: currentId,
      duration: nowPlaying?.duration ?? 0,
      playbackSpan: currentPlaybackSpan,
      overlapAfterSec: currentOverlapSec,
      startedAt: currentStartedAt,
      colorRole: previous ? (previous.colorRole === 'accent' ? 'accent2' : 'accent') : currentRole,
    };
  }, [currentId, currentRole, currentStartedAt, currentPlaybackSpan, currentOverlapSec, nowPlaying?.duration]);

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
    playedSeconds:currentPlaybackSpan,startedAt: currentStartedAt, colorRole: currentRole });
  if (bufferedId && bufferedId !== currentId && bufferedId !== nextId && hydrated && !needsAuth)
    deckTracks.push({ id: bufferedId, duration: bufferedDuration, playbackSpan: sourceSpan(bufferedId, bufferedDuration),
      overlapAfterSec: audioFor(bufferedId)?.crossSec, startedAt: 0, colorRole: nextRole });
  if (nextId && hydrated && !needsAuth) deckTracks.push({ id: nextId, duration: nextDuration, playbackSpan: nextSpan,
    overlapAfterSec: audioFor(nextId)?.crossSec, startedAt: 0, colorRole: bufferedId ? currentRole : nextRole });

  useLayoutEffect(() => {
    waveformTimeline.current?.style.setProperty('width', `${timelineWidth}px`);
    eventTimeline.current?.style.setProperty('width', `${timelineWidth}px`);
    stemsTimeline.current?.style.setProperty('width', `${timelineWidth}px`);
    leadingPadding.current?.style.setProperty('width', `${timelineOrigin + trimmedHistorySeconds * pxPerSec}px`);
    trailingPadding.current?.style.setProperty('width', `${sidePadding}px`);
  }, [timelineWidth, timelineOrigin, sidePadding, trimmedHistorySeconds, pxPerSec]);

  useEffect(() => {
    const probe = createColorProbe();
    if (!probe) return;
    const update = () => {
      const theme = readThemeRgb(document.documentElement, probe);
      const current = cssRgb(theme.accent);
      const secondary = theme.accent.every((channel, index) => channel === theme.accent2[index])
        ? mix(theme.accent, theme.ink, 0.35)
        : theme.accent2;
      const next = cssRgb(secondary);
      setColors(previous => previous.current === current && previous.next === next ? previous : { current, next });
    };
    update();
    return watchTheme(update);
  }, []);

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
    const tick = () => {
      // The offset goes on after the reduced-motion step, or a drag would move a second at a time.
      const liveElapsed = currentStartedAt
        ? deckElapsedSeconds((Date.now() - currentStartedAt) / 1000, motionPreference.matches) + syncOffsetMs / 1000 : 0;
      const { snappedSeconds, playheadPercent } = waveformSnapPosition(liveElapsed, syncing ? viewSeconds.current : undefined);
      viewSeconds.current = snappedSeconds;
      const scrollLeft = Math.min(sidePadding + (trimmedHistorySeconds + historySeconds + snappedSeconds) * pxPerSec, maxScroll);
      const transform = `translate3d(${-scrollLeft}px, 0, 0)`;
      if (lastTransform !== transform) {
        waveformTimeline.current?.style.setProperty('transform', transform);
        eventTimeline.current?.style.setProperty('transform', transform);
        stemsTimeline.current?.style.setProperty('transform', transform);
        lastTransform = transform;
      }
      playhead.current?.style.setProperty('left', `${playheadPercent}%`);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [currentStartedAt, viewportElement, viewportWidth, timelineWidth, pxPerSec, sidePadding, trimmedHistorySeconds, historySeconds, syncOffsetMs, syncing]);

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

  const eventMarkers = markers.map((marker, index) => {
    const timelineStart = currentStartedAt - (trimmedHistorySeconds + historySeconds) * 1000;
    const timelineEnd = currentStartedAt + (currentDuration + bufferedDuration + nextDuration) * 1000;
    if (marker.airedAt < timelineStart || marker.airedAt > timelineEnd) return null;
    const start = Math.max(timelineStart, marker.airedAt);
    const end = marker.airedAt + marker.durationMs;
    if (marker.kind !== 'bed' && end <= start) return null;
    const left = timelineOrigin + (trimmedHistorySeconds + historySeconds + (start - currentStartedAt) / 1000) * pxPerSec;
    const width = marker.kind === 'bed' && marker.durationMs <= 0
      ? 2
      : Math.max(2, ((end - start) / 1000) * pxPerSec);
    const label = marker.kind === 'speech' ? (marker.estimated ? 'Estimated speech' : 'Speech') : marker.kind === 'jingle' ? 'Jingle' : 'Bed';
    return <span key={`${marker.kind}-${marker.voiceId ?? marker.airedAt}-${index}`} title={`${label}: ${marker.label}${marker.estimated ? ' · timing may change' : ''}`}
      className={`${styles.eventMarker} ${marker.estimated ? styles.estimatedSpeechMarker : ''}`} data-event-kind={marker.kind} data-estimated={marker.estimated || undefined}
      ref={element => {
        if (!element) return;
        element.style.left = `${left}px`;
        element.style.width = `${width}px`;
        const color = marker.kind === 'speech' ? colors.current : marker.kind === 'jingle' ? colors.next : 'var(--ink)';
        element.style.setProperty('--marker-color', color);
        if (marker.estimated) element.style.removeProperty('background-color');
        else element.style.backgroundColor = color;
      }} />;
  });

  const clockMs = currentStartedAt + elapsed * 1000 + syncOffsetMs;
  const detailVisible = !!stemTransition && stemDetailVisible(stemTransition,currentId,visibleHistoryTracks,clockMs,HISTORY_SECONDS,stemWindow);
  const pairKey = stemTransition ? stemPairKey(stemTransition) : null;
  const mixPosition = currentStartedAt > 0 && confirmedStemStartAt != null ? (clockMs-confirmedStemStartAt)/1000 : null;
  const pairTracks = [state.current,...state.history,...state.upcoming];
  const trackLabel = (id: string | undefined) => {
    const track = pairTracks.find(track => track?.subsonic_id === id);
    return track ? [track.title,track.artist].filter(Boolean).join(' — ') : 'Track';
  };
  const outgoingRole = currentId === stemTransition?.incomingId ? nextRole : currentRole;
  // The record's stem change: this song going out, or coming in until its clip ends.
  const recordStem = stemTransition && (stemTransition.outgoingId === currentId
    || (stemTransition.incomingId === currentId && (!stemWindow || clockMs < stemWindow.endAt + 1000))) ? stemTransition : null;
  const stemColors = outgoingRole === 'accent' ? colors : {current:colors.next,next:colors.current};
  const stemBar = stemWindow && stemTransition && currentStartedAt > 0
    && (currentId === stemTransition.outgoingId || currentId === stemTransition.incomingId)
    ? (() => {
      const duration = stemTransition.durationSec;
      const startAt = stemWindow.startAt;
      const left = timelineOrigin + (trimmedHistorySeconds + historySeconds + (startAt - currentStartedAt) / 1000) * pxPerSec;
      const width = duration * pxPerSec;
      const incomingAt = Math.max(0, Math.min(duration, stemTransition.incomingAtSec));
      const outgoingUntil = Math.max(incomingAt, Math.min(duration, stemTransition.outgoingUntilSec));
      const observed = currentId === stemTransition.incomingId;
      return <div className={styles.stemMarker} role="img"
        aria-label={`${observed ? 'Observed' : 'Planned'} ${stemStyle(stemTransition)} stem transition`}
        title={`${observed ? 'Observed' : 'Planned'} ${stemStyle(stemTransition)} stem transition · ${duration.toFixed(1)} seconds`}
        ref={element => {
          if (!element) return;
          element.style.left = `${left}px`;
          element.style.width = `${width}px`;
          element.style.setProperty('--out-width', `${incomingAt / duration * 100}%`);
          element.style.setProperty('--overlap-width', `${(outgoingUntil - incomingAt) / duration * 100}%`);
          element.style.setProperty('--outgoing-color', stemColors.current);
          element.style.setProperty('--incoming-color', stemColors.next);
        }}><span>{stemTransition.kind === 'stem-beats' ? 'Stem Beats' : stemStyle(stemTransition)}</span></div>;
    })()
    : null;

  const onError = useMemo(() => () => setMessage('Could not load one of the current queue recordings.'), [setMessage]);
  let trackOffsetSeconds = 0;
  // A queue promotion and history expiry both change the array index.
  // Keep the most recent occurrence mounted through both changes.
  const trackSegments = deckTracks.flatMap((track, trackIndex) => {
    const repeat = deckTracks.slice(trackIndex + 1).filter(other => other.id === track.id).length;
    const audio = audioFor(track.id);
    const clip = audio?.clip;
    const color = colors[track.colorRole === 'accent' ? 'current' : 'next'];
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

  const onAir = <section className={desk.frame} aria-label="On Air waveform and timeline"><div className={desk.row}>
    <DeskRecord onAirId={currentId} warm={(recordStem ? outgoingRole : currentRole) === 'accent'}
      crossSec={visibleHistoryTracks.at(-1)?.overlapAfterSec ?? 0}
      stem={recordStem} startAt={currentStartedAt > 0 ? stemWindow?.startAt ?? null : null} sure={stemStartConfirmed}
      incoming={pairTracks.find(track => track?.subsonic_id === recordStem?.incomingId)?.title || 'the next song'}
      syncOffsetMs={syncOffsetMs} hot={hotStem} onHot={setHotStem} />
    <div className="min-w-0 space-y-2">
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="shrink-0 text-[9px] font-bold tracking-[0.2em] text-vermilion uppercase">On Air</span>
      <span className="min-w-0 truncate text-[12px] text-ink">
        <strong>{nowPlaying?.title || '—'}</strong>{nowPlaying?.artist ? <span className="text-muted"> — {nowPlaying.artist}</span> : null}
      </span>
    </div>
    <div aria-label="Speech, jingle and bed timeline">
      <div className={styles.eventLegend}>
        <span ref={element => { if (element) element.style.color = colors.current; }}>Speech</span>
        <span ref={element => { if (element) element.style.color = colors.next; }}>Jingles</span>
        <span className="text-ink">Beds</span>
        <span className={styles.estimatedLegend}><i aria-hidden="true" ref={element => {
          if (element) element.style.setProperty('--marker-color', colors.current);
        }} />Estimated speech</span>
        {preparedSpeech && <span className={styles.preparedSpeech} title="Prepared speech can still be dropped before it airs." role="status">Speech ready</span>}
        {speechPreparing && <span className={styles.preparedSpeech} role="status">Speech preparing</span>}
        <span className={styles.trackTime} aria-label="Listener playback time"
          title="Playback includes the station’s listener buffer. The Queue shows station time.">
          Playback {formatTime(elapsed)}{sourceDurations.current.has(currentId ?? '') && ` · Source ${formatTime(currentDuration)}`}
        </span>
      </div>
      <div className={styles.eventsViewport} role="img" aria-label="Speech, jingle and bed events">
        <div ref={eventTimeline} className={styles.eventsTimeline}>
          <div className={styles.eventLane}>{eventMarkers}</div>
        </div>
      </div>
    </div>
    <div className={styles.deck}>
      <div ref={setViewportElement} className={styles.viewport} aria-label="Scrolling current and next track waveforms">
        <div ref={waveformTimeline} className={styles.timeline}>
          <div ref={leadingPadding} className="shrink-0" aria-hidden="true" />
          {trackSegments}
          <div ref={trailingPadding} className="shrink-0" aria-hidden="true" />
          {observedTransitions.map(marker => <div key={marker.airedAt} className={`${styles.transitionMarker} ${styles.observedTransitionMarker}`} role="img"
            aria-label={`Observed incoming entry: ${marker.label}`} title={`Observed incoming entry: ${marker.label}`} data-observed="true"
            ref={element => {
              if (!element) return;
              element.style.left = `${timelineOrigin + (trimmedHistorySeconds + historySeconds + (marker.airedAt - currentStartedAt) / 1000) * pxPerSec}px`;
            }}>
            <span className={styles.transitionLabel}>{marker.label}</span>
          </div>)}
          {transition && currentStartedAt > 0 && <div className={styles.transitionMarker} role="img"
            aria-label={`Estimated incoming entry: ${transition.label}`} title={`Estimated incoming entry: ${transition.label}. Timing may change before it airs.`}
            data-transition-armed={transition.armed}
            ref={element => {
              if (!element) return;
              element.style.left = `${timelineOrigin + (trimmedHistorySeconds + historySeconds + (transition.airedAt - currentStartedAt) / 1000) * pxPerSec}px`;
            }}>
            <span className={styles.transitionLabel}>{transition.label} · est.</span>
          </div>}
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
    <div aria-label="Stem transition timing">
      <div className={styles.eventsViewport} role="img" aria-label="Stem transition">
        <div ref={stemsTimeline} className={styles.eventsTimeline}>
          <div className={`${styles.eventLane} ${styles.stemLane}`}>{stemBar}</div>
        </div>
      </div>
      <div className={styles.stemFooter}>
        <div className={styles.stemActions}>
          <div className={styles.syncControls} role="group" aria-label="Timeline audio sync">
            <span className="hidden sm:inline">Timeline sync</span>
            <button type="button" aria-label="Move timeline earlier by 0.10 seconds"
              disabled={syncOffsetMs <= -MAX_SYNC_OFFSET_MS} onClick={() => setSyncOffsetMs(value => Math.max(-MAX_SYNC_OFFSET_MS, value - SYNC_STEP_MS))}>−</button>
            {/* The handle speaks for itself while it moves. */}
            <output aria-live={syncing ? 'off' : 'polite'} aria-label={describeOffset(syncOffsetMs)}>
              {formatOffset(syncOffsetMs)}
            </output>
            <button type="button" aria-label="Move timeline later by 0.10 seconds"
              disabled={syncOffsetMs >= MAX_SYNC_OFFSET_MS} onClick={() => setSyncOffsetMs(value => Math.min(MAX_SYNC_OFFSET_MS, value + SYNC_STEP_MS))}>+</button>
            <button type="button" className={styles.syncReset} disabled={syncOffsetMs === 0} onClick={() => setSyncOffsetMs(0)}>Reset</button>
          </div>
        </div>
      </div>
    </div>
    {message && <p className="text-xs text-muted" role="status">{message}</p>}
    </div>
  </div></section>;

  const renderStemPreview = (open: boolean) => {
    if (!open || !detailVisible || !stemTransition || !pairKey) return null;
    return <div className={styles.transitionPreview}>
      <div className={styles.stemDescription} role="status">
        <strong>{stemStyle(stemTransition)}</strong>
        <span>{stemStartConfirmed ? stemPhase(stemTransition, mixPosition) : 'Planned · awaiting mixer start'}</span>
        {!stemTransition.timing && !stemTransition.regular && !stemTransition.legacyTiming && <span>Timing estimated</span>}
      </div>
      <LiveStemPreview key={pairKey}
        transition={stemTransition} startAt={confirmedStemStartAt} nowMs={clockMs} syncOffsetMs={syncOffsetMs} adminFetch={adminFetch} colors={stemColors}
        outgoing={trackLabel(stemTransition.outgoingId)} incoming={trackLabel(stemTransition.incomingId)}
        hot={hotStem} onHot={setHotStem} />
    </div>;
  };

  return children({
    onAir,
    stemPreviewForId: detailVisible && stemTransition?.incomingId ? stemTransition.incomingId : undefined,
    renderStemPreview,
  });
}
