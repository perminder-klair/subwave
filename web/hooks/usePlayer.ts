'use client';

import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { gaEvent } from '@/lib/gaEvents';
import { isIOSDevice } from '@/lib/platform';
import { useStationOrigin } from '@/lib/stationOrigin';
import { withStreamAuth } from '@/lib/stationAuth';
import { loadVolumePref, saveVolumePref } from '@/lib/volume';
import { createPausedMediaUrl } from '@/lib/pausedMedia';
import { useStationClient } from '@/lib/stationClient';
import { SKIP_CUSHION_SECONDS } from '@/lib/idleSkip';
import { skipIdleSilence } from '@/lib/idleSkipPlayback';
import { HAVE_FUTURE_DATA, WATCHDOG_MS, watchdogCall } from '@/lib/streamWatchdog';
import { NO_BACKOFF, connectionClosed, connectionStarted, reachedPlaying } from '@/lib/reconnectBackoff';

// Idle cutoff (#343). A forgotten tab counts as a listener and holds the DJ's
// pause-when-empty gate open, so tune out after this long with no pointer/key/focus activity.
const IDLE_TUNE_OUT_MS = 8 * 60 * 60 * 1000;
const IDLE_CHECK_INTERVAL_MS = 60_000;

function freshStreamUrl(streamUrl: string, generation: number): string {
  const url = new URL(streamUrl, document.baseURI);
  url.searchParams.set('t', `${Date.now()}-${generation}`);
  return withStreamAuth(url.href);
}

export type PlayerStatus = 'idle' | 'connecting' | 'playing';

export interface Player {
  audioRef: RefObject<HTMLAudioElement | null>;
  /** Ref callback the consumer MUST put on its <audio> element instead of audioRef:
   *  it keeps audioRef on the live node AND tells the hook when that node is replaced
   *  so the media listeners re-attach (#1232). Stable identity. */
  attachAudio: (el: HTMLAudioElement | null) => void;
  tunedIn: boolean;
  playbackState: MediaSessionPlaybackState;
  status: PlayerStatus;
  volume: number;
  setVolume: Dispatch<SetStateAction<number>>;
  tune: () => void;
  play: () => void;
  pause: () => void;
  stop: () => void;
  toggleMute: () => void;
  muted: boolean;
  // True when the idle cutoff, not the listener, tore playback down. Cleared on the next tune().
  idleStopped: boolean;
}

export interface UsePlayerOptions {
  initialVolume?: number;
  /** Whether the station is configured to serve `/stream.opus` (the setting, not a
   *  live mount probe). null/undefined = not known yet; the upgrade waits. */
  opusEnabled?: boolean | null;
  /** The station's advertised stream.bufferSeconds (useStationFeed.bufferMs).
   *  0/undefined = not known yet, and nothing is skipped. */
  bufferSeconds?: number;
  /** Told how many ms of that buffer the current connection skipped (#2072),
   *  and 0 whenever a connection starts or ends. useStationFeed takes it as
   *  `leadTrimMs`, so listener surfaces track this listener's real offset. */
  onLeadTrim?: (ms: number) => void;
}

// Owns the <audio> element + tune-in state. The consumer renders the <audio> tag, so skins can tap it.
export function usePlayer({ initialVolume = 1, opusEnabled = null, bufferSeconds = 0, onLeadTrim }: UsePlayerOptions = {}): Player {
  const { streams } = useStationOrigin();
  const client = useStationClient();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const gen = useRef(0);
  const tunedInRef = useRef(false);
  const pausedMediaUrl = useRef<string | null>(null);
  const watchdogTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [playbackState, setPlaybackState] = useState<MediaSessionPlaybackState>('none');
  const [status, setStatus] = useState<PlayerStatus>('idle');
  const tunedIn = playbackState === 'playing';

  const clearWatchdog = useCallback(() => {
    if (watchdogTimer.current !== null) clearTimeout(watchdogTimer.current);
    watchdogTimer.current = null;
  }, []);
  const releasePausedMedia = useCallback(() => {
    if (pausedMediaUrl.current) URL.revokeObjectURL(pausedMediaUrl.current);
    pausedMediaUrl.current = null;
  }, []);
  const unloadAudio = useCallback((el: HTMLAudioElement) => {
    el.pause();
    el.removeAttribute('src');
    el.load();
    releasePausedMedia();
  }, [releasePausedMedia]);
  // The skip over a woken station's stale idle silence (#2072): one run per
  // connection, cancelled when the connection ends. The latest buffer, client
  // and trim callback are read through refs, so play() and the watchdog's
  // reconnect always see them.
  const idleSkipCancel = useRef<(() => void) | null>(null);
  const bufferSecondsRef = useRef(bufferSeconds);
  const clientRef = useRef(client);
  const onLeadTrimRef = useRef(onLeadTrim);
  useEffect(() => { bufferSecondsRef.current = bufferSeconds; }, [bufferSeconds]);
  useEffect(() => { clientRef.current = client; }, [client]);
  useEffect(() => { onLeadTrimRef.current = onLeadTrim; }, [onLeadTrim]);
  // Back to 1x and to the advertised offset.
  const endIdleSkip = useCallback(() => {
    idleSkipCancel.current?.();
    idleSkipCancel.current = null;
    onLeadTrimRef.current?.(0);
  }, []);
  // audioRef.current mirrored into state so the listener effect can depend on it:
  // refs don't notify on attach, so a swapped element has to announce itself.
  const [audioEl, setAudioEl] = useState<HTMLAudioElement | null>(null);
  const attachAudio = useCallback((el: HTMLAudioElement | null) => {
    if (audioRef.current === el) return;
    // Ref detachment covers unmount and the private-player gate. Disconnect the
    // old node immediately; no pending play promise may keep it on the mount.
    if (audioRef.current) {
      ++gen.current;
      tunedInRef.current = false;
      clearWatchdog();
      endIdleSkip();
      unloadAudio(audioRef.current);
      setPlaybackState('none');
      setStatus('idle');
    }
    audioRef.current = el;
    setAudioEl(el);
  }, [clearWatchdog, endIdleSkip, unloadAudio]);
  // SSR + first render use the MP3 URL so markup agrees; the effect below upgrades to Opus.
  const [streamUrl, setStreamUrl] = useState<string>(streams.mp3);
  const [volume, setVolume] = useState(initialVolume);
  const [idleStopped, setIdleStopped] = useState(false);
  const preMuteVolume = useRef(initialVolume || 1);

  // Refs mirror the latest state the stall watchdog reads, so its listeners register once.
  const streamUrlRef = useRef(streamUrl);
  const streamsRef = useRef(streams);
  const volumeRef = useRef(volume);
  // Media clock at arm time — the baseline the fire compares against.
  const watchdogArmedAt = useRef(0);
  // The reconnect delay for a stream that closed or errored (lib/reconnectBackoff.ts).
  const backoff = useRef(NO_BACKOFF);
  // Last listener activity, read by the idle sweep. Seeded by the sweep effect at mount
  // (render must stay pure) so a fresh tab gets the full idle window.
  const lastActivityAt = useRef(0);
  // The idle sweep mounts once but must call the latest stop() — bridge with a ref.
  const stopRef = useRef<() => void>(() => {});
  // Set if the optional Opus mount fails to load; pins to MP3 so the watchdog stops retrying.
  const opusFailedRef = useRef(false);
  useEffect(() => { streamUrlRef.current = streamUrl; }, [streamUrl]);
  useEffect(() => { streamsRef.current = streams; }, [streams]);
  useEffect(() => { volumeRef.current = volume; }, [volume]);

  // Call right after setting a fresh src. Only the MP3 mount is sized: it is
  // CBR, so its burst is bufferSeconds long. Opus is CBR too since #2138, but on
  // an older broadcast image it is VBR, and idle silence costs it so few bytes
  // that its burst reaches back past the pause into the music before it
  // (measured). The player can't tell which it is tuned to, so an Opus listener
  // plays it out as before.
  const startIdleSkip = useCallback((el: HTMLAudioElement) => {
    endIdleSkip();
    const buffer = bufferSecondsRef.current;
    if (streamUrlRef.current !== streamsRef.current.mp3 || !(buffer > SKIP_CUSHION_SECONDS)) return;
    idleSkipCancel.current = skipIdleSilence(el, {
      bufferSeconds: buffer,
      readState: signal => clientRef.current.state({ signal }),
      onTrim: ms => onLeadTrimRef.current?.(ms),
    });
  }, [endIdleSkip]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  // Restore the listener's last-used volume (#783). Effect-only, so SSR and first paint
  // stay on the default; `hydrated` keeps it from racing the persist effect below.
  const hydratedRef = useRef(false);
  useEffect(() => {
    const stored = loadVolumePref();
    if (stored !== null) {
      setVolume(stored);
      preMuteVolume.current = stored > 0 ? stored : preMuteVolume.current;
    }
    hydratedRef.current = true;
  }, []);

  // Debounced so a knob drag collapses to one write. The cleanup also keeps the mount
  // pass's default from reaching localStorage before the restore effect's setVolume lands.
  useEffect(() => {
    if (!hydratedRef.current) return;
    const id = setTimeout(() => saveVolumePref(volume), 300);
    return () => clearTimeout(id);
  }, [volume]);

  // Upgrade only when Opus is enabled and canPlayType returns probably. Exclude iOS and Firefox
  // because chained Ogg fails at crossfades (#212). The setting needs a mixer restart, so errors
  // fall back to MP3. Apply upgrades on the next tune/reconnect, never to playing audio (#1232,
  // #1234).
  useEffect(() => {
    if (opusEnabled !== true) return;
    if (!streams.opus || opusFailedRef.current) return;
    const ua = navigator.userAgent;
    // Desktop/Android Firefox + Gecko forks carry "Firefox" in the UA; Firefox-for-iOS
    // reports "FxiOS" and is already caught by isIOSDevice() below.
    const isFirefox = /firefox/i.test(ua);
    if (isIOSDevice() || isFirefox) return;
    const tester = document.createElement('audio');
    const opusOk = tester.canPlayType('audio/ogg; codecs=opus');
    if (opusOk === 'probably') {
      setStreamUrl(streams.opus);
    }
  }, [streams.opus, opusEnabled]);

  // Drive `status` from the <audio> element's own events and reconnect when it
  // wedges. 'playing' clears the watchdog; 'waiting'/'stalled' arm a 5s timer
  // that re-sets src once the media clock stops moving (lib/streamWatchdog.ts);
  // 'error' and 'ended' reconnect with backoff. Re-runs when the element is
  // replaced (attachAudio).
  useEffect(() => {
    const el = audioEl;
    if (!el) return;

    const isLive = () => tunedInRef.current && audioRef.current === el;

    const reconnect = (rewatch: boolean) => {
      clearWatchdog();
      if (!isLive()) return;
      const audio = el;
      const call = watchdogCall(audio, watchdogArmedAt.current, rewatch);
      if (call === 'stand-down') return;
      // The media clock moved while the watchdog was pending, so the listener is hearing
      // audio. Re-setting src would cut sound for nothing; reconcile the UI instead (#1232),
      // and look again, since the bytes behind that clock may already be gone. The backoff
      // needs no word here: a later close judges this connection by its time since `playing`.
      if (call === 'keep-watching') {
        setStatus('playing');
        armWatchdog(WATCHDOG_MS, true);
        return;
      }
      const myGen = ++gen.current;
      backoff.current = connectionStarted(backoff.current);
      audio.src = freshStreamUrl(streamUrlRef.current, myGen);
      startIdleSkip(audio);
      audio.volume = volumeRef.current;
      setStatus('connecting');
      const p = audio.play();
      Promise.resolve(p).catch((err: unknown) => {
        const name = err && typeof err === 'object' && 'name' in err ? (err as { name?: string }).name : undefined;
        if (gen.current === myGen && name !== 'AbortError') {
          if (name === 'NotAllowedError') stopRef.current();
          console.error('Reconnect failed:', err);
        }
      });
    };

    const armWatchdog = (delay: number, rewatch = false) => {
      if (!isLive()) return;
      clearWatchdog();
      // Sample the media clock so the fire can tell a dead stream from late bytes.
      watchdogArmedAt.current = audioRef.current?.currentTime ?? 0;
      watchdogTimer.current = setTimeout(() => reconnect(rewatch), delay);
    };
    const reconnectWithBackoff = () => {
      const { delayMs, next } = connectionClosed(backoff.current, Date.now());
      backoff.current = next;
      armWatchdog(delayMs);
    };

    const onPlaying = () => {
      if (!isLive() || el.paused) return;
      clearWatchdog();
      backoff.current = reachedPlaying(backoff.current, Date.now());
      setStatus('playing');
    };
    // 'waiting' is a PLAYBACK event: the element ran out of decoded audio and has gone silent.
    const onWaiting = () => {
      if (!isLive()) return;
      setStatus(s => (s === 'playing' ? 'connecting' : s));
      armWatchdog(WATCHDOG_MS);
    };
    // 'stalled' is a NETWORK event (no bytes for ~3s) and fires routinely on a
    // live mount while playback continues from buffer, so no second 'playing' is
    // coming. Arm the watchdog only (#1232).
    const onStalled = () => {
      armWatchdog(WATCHDOG_MS);
    };
    // timeupdate fires only while the clock actually moves, so it reconciles a status left
    // on 'connecting' by event sequences the handlers above don't model.
    const onTimeUpdate = () => {
      if (!isLive() || el.paused || el.readyState < HAVE_FUTURE_DATA) return;
      setStatus(s => (s === 'connecting' ? 'playing' : s));
    };
    const onError = () => {
      if (!el.error || audioRef.current !== el) return;
      if (!isLive()) {
        // If local decoding fails, release the workaround and stay disconnected.
        if (pausedMediaUrl.current) unloadAudio(el);
        return;
      }
      setStatus('connecting');
      // A failing Opus mount (commonly a 404 when Opus is off server-side) falls back
      // permanently to MP3 rather than reconnecting to the dead URL on every retry.
      const { mp3, opus } = streamsRef.current;
      if (opus && streamUrlRef.current === opus) {
        opusFailedRef.current = true;
        streamUrlRef.current = mp3;
        setStreamUrl(mp3);
      }
      reconnectWithBackoff();
    };
    // A live mount has no end, so 'ended' means the server closed the connection and the
    // buffer has played out: Icecast's killclient, a source restart, or on Firefox an RST
    // whose 'error' came while the buffer was still audible. Nothing fires after it.
    const onEnded = () => {
      if (!isLive()) return;
      setStatus('connecting');
      reconnectWithBackoff();
    };
    el.addEventListener('playing', onPlaying);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('stalled', onStalled);
    el.addEventListener('timeupdate', onTimeUpdate);
    el.addEventListener('error', onError);
    el.addEventListener('ended', onEnded);
    return () => {
      clearWatchdog();
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('waiting', onWaiting);
      el.removeEventListener('stalled', onStalled);
      el.removeEventListener('timeupdate', onTimeUpdate);
      el.removeEventListener('error', onError);
      el.removeEventListener('ended', onEnded);
    };
  }, [audioEl, clearWatchdog, startIdleSkip, unloadAudio]);

  // Idle cutoff (#343): a tab with no activity for IDLE_TUNE_OUT_MS is tuned out
  // so it doesn't sit on the mount as a phantom listener. Sweeps once a minute.
  useEffect(() => {
    const markActivity = () => { lastActivityAt.current = Date.now(); };
    markActivity(); // seed: mount counts as the start of the idle window
    const onVisibility = () => {
      if (document.visibilityState === 'visible') markActivity();
    };
    window.addEventListener('pointerdown', markActivity);
    window.addEventListener('keydown', markActivity);
    document.addEventListener('visibilitychange', onVisibility);
    const sweep = setInterval(() => {
      if (!tunedInRef.current) return;
      if (Date.now() - lastActivityAt.current < IDLE_TUNE_OUT_MS) return;
      setIdleStopped(true);
      stopRef.current();
    }, IDLE_CHECK_INTERVAL_MS);
    return () => {
      clearInterval(sweep);
      window.removeEventListener('pointerdown', markActivity);
      window.removeEventListener('keydown', markActivity);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Full teardown for OS Stop, the idle cutoff and element removal.
  const stop = () => {
    ++gen.current;
    tunedInRef.current = false;
    clearWatchdog();
    endIdleSkip();
    setPlaybackState('none');
    setStatus('idle');
    if (audioRef.current) unloadAudio(audioRef.current);
    else releasePausedMedia();
  };
  stopRef.current = stop;

  const pause = () => {
    if (!tunedInRef.current) return;
    ++gen.current;
    tunedInRef.current = false;
    clearWatchdog();
    endIdleSkip();
    setPlaybackState('paused');
    setStatus('idle');
    const el = audioRef.current;
    if (!el) return;
    // Never wait for play(): a connecting stream may leave that promise pending.
    // Swapping source cancels it and closes the live connection, even mid-tune.
    el.pause();
    const localUrl = createPausedMediaUrl(el);
    if (localUrl) {
      pausedMediaUrl.current = localUrl;
      el.src = localUrl;
      el.load();
      // Deliberately no play(), autoplay or loop on the silent clip.
    } else {
      unloadAudio(el);
    }
  };

  const play = () => {
    if (!audioRef.current) return;
    const el = audioRef.current;
    // A system interruption can pause the native element without delivering our
    // OS pause command. Play must rejoin live in that case too.
    if (tunedInRef.current && !el.paused) return;
    const myGen = ++gen.current;
    gaEvent('stream_play');
    // A fresh tune-in is listener activity: restart the idle window, clear the idle prompt, reset backoff.
    lastActivityAt.current = Date.now();
    setIdleStopped(false);
    backoff.current = NO_BACKOFF;
    clearWatchdog();
    el.src = freshStreamUrl(streamUrlRef.current, myGen);
    el.load();
    startIdleSkip(el);
    releasePausedMedia();
    el.volume = volume;
    // Commands and event handlers read this synchronously, including repeated
    // media-session presses before React has committed the next render.
    tunedInRef.current = true;
    setPlaybackState('playing');
    setStatus('connecting');
    const p = el.play();
    Promise.resolve(p).catch((err: unknown) => {
      // AbortError just means a later stop() interrupted this play — benign.
      const name = err && typeof err === 'object' && 'name' in err ? (err as { name?: string }).name : undefined;
      if (gen.current === myGen && name !== 'AbortError') {
        // Decoder/network errors belong to onError's retry/Opus fallback path.
        // A gesture refusal cannot recover unattended, so release the stream.
        if (name === 'NotAllowedError') stop();
        console.error('Play failed:', err);
      }
    });
  };

  // Skin buttons and keyboard shortcuts toggle; OS commands never toggle.
  const tune = () => {
    if (tunedInRef.current) pause();
    else play();
  };

  // Mute is volume 0; toggling restores the last non-zero level.
  const toggleMute = () => {
    if (volume > 0) {
      preMuteVolume.current = volume;
      setVolume(0);
    } else {
      setVolume(preMuteVolume.current || 1);
    }
  };

  return { audioRef, attachAudio, tunedIn, playbackState, status, volume, setVolume, tune, play, pause, stop, toggleMute, muted: volume === 0, idleStopped };
}
