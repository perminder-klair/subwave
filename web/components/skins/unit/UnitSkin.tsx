'use client';

// Unit SW-9, a tabletop receiver: keys, knobs and a grille on a milled plate,
// and one black window with every live fact on it. This file is the layout,
// once for the desk and once for the phone, both always mounted. The hardware
// is UnitParts, the pull-out windows UnitWindows, and the window's lower half
// is one of three pictures the fader picks (display.ts): UnitScreen draws the
// levels and the wave, UnitWords the lyrics. The DJ talking takes that half
// over from any of them.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Heart, Play, SlidersHorizontal } from 'lucide-react';
import styles from './Unit.module.css';
import {
  usePlayerActions,
  usePlayerAudio,
  usePlayerFeed,
} from '@/components/player/PlayerCore';
import { useTuneInGate } from '@/components/player/useTuneInGate';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import { useCoverColors } from '@/hooks/useCoverColors';
import { useCoverSrc } from '@/hooks/useCoverSrc';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import { cn } from '@/lib/cn';
import { fmtClockMinute, normalizeStationLocale } from '@/lib/format';
import { requestsClosedMessage } from '@/lib/requestsOpen';
import {
  contextLine,
  entryTime,
  lastVoiceLine,
  listenPhase,
  listenerCountOf,
  stationIdentity,
  trackMeta,
  turnClock,
} from '../shared';
import { CAP_CENTRE, CAP_CENTRE_16 } from '../capCentre';
import LyricsSettings, { usePopoverDismiss } from '../LyricsSettings';
import { lyricsNote, plainLyricsReady, syncedLyricsReady, useTrackLyrics } from '../lyrics';
import { useDjOnAir, useRequestSlip, useTrackLike, useVolumeNudge } from '../sharedHooks';
import { useDial, useVolumeDial } from '../useDial';
import type { SkinProps } from '../types';
import { displayMode, displayStops, readDisplayMode, saveDisplayMode, type DisplayMode } from './display';
import { DisplayFader, Grille, HardKey, Knob, TrackLine, TrackProgress } from './UnitParts';
import UnitScreen from './UnitScreen';
import { BoothWindow, RequestWindow, TimelineWindow, type UnitModal } from './UnitWindows';
import { OnMic, UnitLyrics } from './UnitWords';

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export default function UnitSkin(_props: SkinProps) {
  const {
    nowPlaying, context, dj, activeShow, listeners, state, session,
    trackStartedAt, timezone, locale,
  } = usePlayerFeed();
  const { audioRef, tunedIn, status, volume, muted, offline, signal } = usePlayerAudio();
  const { toggleMute, setVolume } = usePlayerActions();
  const { showOverlay, showTuneIn, tuneInFromOverlay, handleTune } = useTuneInGate();

  const stationLocale = normalizeStationLocale(locale);
  const listenerCount = listenerCountOf(listeners);
  const { stationName, djName, showName } = stationIdentity(dj, activeShow, context);
  const meta = trackMeta(nowPlaying);
  const history = (state.history ?? []).slice(0, 60);
  const upNext = (state.upcoming ?? [])[0];
  const phase = listenPhase({ offline, tunedIn, status });
  const playing = phase === 'live';

  const title = offline ? 'off air' : (nowPlaying?.title ?? 'scanning the dial…');
  const artist = offline ? '' : (nowPlaying?.artist ?? '');
  const trackLine = (facts: string[]) => (
    <TrackLine
      startedAt={trackStartedAt}
      duration={nowPlaying?.duration}
      facts={facts.join(' · ')}
      note={phase === 'offline' ? 'signal lost' : phase === 'connecting' ? 'tuning…' : null}
    />
  );
  // A phone's line has no room for the genre.
  const phoneFacts = trackMeta(nowPlaying && { ...nowPlaying, genre: null }).facts;
  const nextLine = upNext?.title ? `next: ${upNext.title}` : "next: the dj's call";
  const footerRight = `${showName || 'freeform'} · ${djName}`;
  const showLine = [
    showName || 'freeform',
    `with ${djName}`,
    contextLine(context) || (offline ? 'off air' : 'on air'),
  ].join(' · ');

  // Seeded in an effect, not at render, so SSR markup can't mismatch the
  // client's clock on hydration.
  const [clockNow, setClockNow] = useState<Date | null>(null);
  useEffect(() => {
    setClockNow(new Date());
    const id = window.setInterval(() => setClockNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const clock = clockNow ? fmtClockMinute(clockNow, timezone, stationLocale) : '--:--';

  const [modal, setModal] = useState<UnitModal>(null);
  const toggleModal = (m: Exclude<UnitModal, null>) =>
    setModal(cur => (cur === m ? null : m));

  // Offset 0 shows [now, then the three most recent]; each step scrolls one
  // entry deeper. Clamped at render so a shrinking history can't strand it.
  const [logOffset, setLogOffset] = useState(0);
  const maxLogOffset = Math.max(0, history.length + 1 - 4);
  const logAt = Math.min(logOffset, maxLogOffset);
  const logDial = useDial<HTMLDivElement>({
    label: 'Play log — turn to scroll history',
    value: logAt,
    onChange: setLogOffset,
    valueText: logAt ? `${logAt} back` : 'now',
    min: 0,
    max: maxLogOffset,
    step: 1,
    pageStep: 4,
    dragPx: 24,
    wheelPx: 40,
  });
  // The desk and the phone each draw the volume knob, both always mounted.
  const deskVolume = useVolumeDial<HTMLDivElement>(volume, setVolume);
  const phoneVolume = useVolumeDial<HTMLDivElement>(volume, setVolume);

  const like = useTrackLike();
  const adjustVolume = useVolumeNudge();
  const slip = useRequestSlip({
    sent: 'Receipt logged — the booth has your request.',
    refused: 'The booth waved this one off.',
    failed: 'The booth line is down — try again in a moment.',
  });
  const reqInputRef = useRef<HTMLInputElement | null>(null);
  const openRequest = () => {
    setModal('req');
    requestAnimationFrame(() => reqInputRef.current?.focus());
  };

  // What the window shows. Seeded in an effect, so SSR markup matches.
  const lyricsOn = state.lyrics?.enabled === true;
  const stops = useMemo(() => displayStops(lyricsOn), [lyricsOn]);
  const [storedMode, setStoredMode] = useState<string | null>(null);
  useEffect(() => setStoredMode(readDisplayMode()), []);
  const mode = displayMode(storedMode, stops);
  const pickMode = useCallback((next: DisplayMode) => {
    setStoredMode(next);
    saveDisplayMode(next);
  }, []);

  // The fader is this skin's own lyrics switch, so the one the other skins
  // share is neither read nor written here.
  const lyricsTrack = useTrackLyrics(mode === 'lyrics' && !offline ? nowPlaying?.subsonic_id : null);
  const lyricsReady = mode === 'lyrics' && (syncedLyricsReady(lyricsTrack) || plainLyricsReady(lyricsTrack));
  const [timingOpen, setTimingOpen] = useState(false);
  const timingRef = useRef<HTMLDivElement | null>(null);
  // Whichever layout's button opened it.
  const timingButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeTiming = useCallback(() => setTimingOpen(false), []);
  const canTime = mode === 'lyrics' && syncedLyricsReady(lyricsTrack);
  const showTiming = timingOpen && canTime;
  usePopoverDismiss(showTiming, closeTiming, timingRef, timingButtonRef);

  const voice = useMemo(() => lastVoiceLine(session.messages), [session.messages]);
  const onMic = useDjOnAir() && !offline && !!voice;

  useKeyboardShortcuts({
    space: handleTune,
    k: handleTune,
    arrowup: () => adjustVolume(0.05),
    arrowdown: () => adjustVolume(-0.05),
    m: toggleMute,
    t: () => toggleModal('timeline'),
    b: () => toggleModal('booth'),
    r: () => { if (!showTuneIn) openRequest(); },
    d: () => pickMode(stops[(stops.indexOf(mode) + 1) % stops.length] ?? 'levels'),
    ...(lyricsOn ? { l: () => pickMode(mode === 'lyrics' ? 'levels' : 'lyrics') } : {}),
    escape: () => setModal(null),
  });

  const coverUrl = useCoverSrc(offline ? null : nowPlaying?.subsonic_id);
  const coverColors = useCoverColors(coverUrl);

  // The grille artwork rides root CSS vars, never inline styles. They change
  // once a track; anything that changes faster (the progress fill, the knob
  // pointers) sets its var on itself, as a root var restyles every node.
  const rootRef = useRef<HTMLDivElement | null>(null);
  useDynamicStyle(rootRef, {
    '--u-cover': coverUrl ? `url("${coverUrl}")` : null,
    '--u-tint': coverUrl ? coverColors.vibrant : null,
  });
  const volAngle = `${(-135 + clamp01(volume) * 270).toFixed(1)}deg`;
  const volReadout = `${Math.round(volume * 100)}%`;

  const playLed = phase === 'live' ? 'on' : phase === 'connecting' ? 'blink' : 'off';
  const requestLed = requestsClosedMessage(state) ? 'off' : 'on';
  const boothLed = onMic ? 'voice' : undefined;

  const keys = {
    timeline: (small: boolean, className: string) => (
      <HardKey
        label="timeline" aria="Open the timeline window" small={small} className={className}
        onClick={() => toggleModal('timeline')} down={modal === 'timeline'}
      />
    ),
    booth: (small: boolean, className: string) => (
      <HardKey
        label="booth" aria="Open the booth window" accent led={boothLed} small={small} className={className}
        onClick={() => toggleModal('booth')} down={modal === 'booth'}
      />
    ),
    play: (small: boolean, className: string) => (
      <HardKey
        label="play" aria={tunedIn ? 'Tune out' : 'Tune in'} led={playLed} small={small} className={className}
        onClick={handleTune} down={tunedIn} pressed={playing}
      />
    ),
    mute: (small: boolean, className: string) => (
      <HardKey
        label={muted ? 'muted' : 'mute'} aria={muted ? 'Unmute' : 'Mute'} small={small} className={className}
        onClick={toggleMute} down={muted}
      />
    ),
    req: (small: boolean, className: string) => (
      <HardKey
        label="req" aria="Open the request window" led={requestLed} small={small} className={className}
        onClick={() => (modal === 'req' ? setModal(null) : openRequest())} down={modal === 'req'}
      />
    ),
  };

  const fader = <DisplayFader stops={stops} mode={mode} onChange={pickMode} />;

  // The window's lower half. Words leave the desk a strip of screen under
  // them, so the sound stays in sight; a phone's window has room for one.
  const words = (phone: boolean) =>
    onMic && voice ? <OnMic key={`${voice.t}:${voice.text}`} text={voice.text} djName={djName} phone={phone} />
      : lyricsReady ? <UnitLyrics track={lyricsTrack} trackStartedAt={trackStartedAt} phone={phone} />
        : null;
  const hasWords = onMic || lyricsReady;
  const screen = (className: string) => (
    <UnitScreen
      picture={mode === 'wave' ? 'wave' : 'levels'}
      playing={playing}
      bpm={nowPlaying?.bpm}
      audioRef={audioRef}
      className={className}
    />
  );
  // Lyrics asked for and none to show: the footer says why.
  const lyricsMissing = mode === 'lyrics' && !lyricsReady && !offline;
  const footerLeft = lyricsMissing ? lyricsNote(lyricsTrack, true) : nextLine;

  const timingButton = canTime && (
    <button
      type="button"
      onClick={e => {
        timingButtonRef.current = e.currentTarget;
        setTimingOpen(open => !open);
      }}
      aria-expanded={showTiming}
      aria-haspopup="dialog"
      aria-label="Lyrics timing"
      title="Lyrics timing"
      className="v3-focus flex flex-none cursor-pointer items-center border-0 bg-transparent p-0 text-[#8a8478] hover:text-[#f4f0e6]"
    >
      <SlidersHorizontal className="size-3.5" />
    </button>
  );

  const wordmark = (sizeClass: string) => (
    <span
      className={cn(
        styles.engraved,
        'font-display font-extrabold tracking-[0.12em]',
        sizeClass,
      )}
    >
      {stationName.toUpperCase()}
    </span>
  );

  // Lamps sit on the type's cap centre (see CAP_CENTRE): centred on the line
  // box instead, they hung a pixel or so below the capitals.
  const onAirLamp = (dot: string, textClass?: string) => (
    <span className={cn('flex items-baseline gap-2', textClass)}>
      <span
        className={cn(styles.lamp, offline ? styles.lampIdle : styles.lampLive, CAP_CENTRE, dot)}
        aria-hidden="true"
      />
      {offline ? 'off air' : 'on air'}
    </span>
  );

  const windows = (
    <>
      {modal === 'timeline' && <TimelineWindow onClose={() => setModal(null)} />}
      {modal === 'booth' && <BoothWindow onClose={() => setModal(null)} />}
      {modal === 'req' && (
        <RequestWindow onClose={() => setModal(null)} slip={slip} inputRef={reqInputRef} />
      )}
    </>
  );

  return (
    <div
      ref={rootRef}
      className={cn(styles.chassis, 'absolute inset-0 flex flex-col overflow-hidden font-sans')}
    >
      <div className={cn(styles.striation, 'pointer-events-none absolute inset-0')} aria-hidden="true" />

      <div className="relative hidden min-h-0 flex-1 flex-col gap-[18px] p-5 lg:flex">
        <div className="flex h-[30px] flex-none items-center justify-between px-1.5">
          <div className="flex min-w-0 items-baseline gap-4">
            {wordmark('text-[18px]')}
            <span
              className={cn(
                styles.engravedSoft,
                'truncate font-mono text-[10px] font-bold tracking-[0.22em] uppercase',
              )}
            >
              {showLine}
            </span>
          </div>
          <div
            className={cn(
              styles.engravedSoft,
              'flex flex-none items-baseline gap-[22px] font-mono text-[9px] font-bold tracking-[0.2em] uppercase',
            )}
          >
            {onAirLamp('size-[9px]')}
            <span className="flex items-baseline gap-2">
              <span
                className={cn(
                  styles.lamp,
                  tunedIn && signal.latencyMs != null ? styles.lampNet : styles.lampIdle,
                  CAP_CENTRE,
                  'size-[9px]',
                )}
                aria-hidden="true"
              />
              {tunedIn && signal.latencyMs != null ? `net ${signal.latencyMs} ms` : 'net standby'}
            </span>
            <span className="flex items-baseline gap-2">
              <span className={cn(styles.lamp, styles.lampIdle, CAP_CENTRE, 'size-[9px]')} aria-hidden="true" />
              {listenerCount ?? '—'} listening
            </span>
            <ThemeSwitcher className={CAP_CENTRE_16} />
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-2 gap-[18px]">
          <div className="flex min-h-0 min-w-0 flex-col gap-4">
            <div className="grid flex-none grid-cols-4 gap-3">
              <div className="flex flex-col gap-3">
                {keys.timeline(false, 'h-[clamp(52px,8vh,74px)] text-[12px]')}
                {keys.booth(false, 'h-[clamp(52px,8vh,74px)]')}
              </div>
              {keys.play(false, 'h-[clamp(116px,17.5vh,160px)]')}
              {keys.mute(false, 'h-[clamp(116px,17.5vh,160px)]')}
              {keys.req(false, 'h-[clamp(116px,17.5vh,160px)]')}
            </div>

            <Grille hasArt={!!coverUrl} talking={onMic} className="min-h-10 flex-1" />

            <div
              className={cn(
                styles.rail,
                'grid flex-none grid-cols-[108px_minmax(0,1fr)_108px] items-end gap-[22px] px-[22px] py-[18px]',
              )}
            >
              <Knob caption="volume" readout={volReadout} angle={volAngle} dial={deskVolume} accent />
              {fader}
              <Knob
                caption="log"
                readout={logAt ? `${logAt} back` : 'now'}
                angle={`${24 + logAt * 18}deg`}
                dial={logDial}
              />
            </div>

            <div className="grid flex-none grid-cols-4 gap-3">
              {logAt === 0 && (
                <button
                  type="button"
                  onClick={() => { if (like.available) void like.like(); }}
                  disabled={!like.available || like.pending || like.liked}
                  aria-pressed={like.liked}
                  aria-label={like.liked ? 'You liked this track' : 'Like this track'}
                  title={like.available && !like.liked ? 'Like this track' : undefined}
                  className={cn(
                    styles.key,
                    'v3-focus relative flex flex-col gap-2 border-0 p-3.5 px-4 text-left',
                    like.available && !like.liked ? 'cursor-pointer' : 'cursor-default',
                  )}
                >
                  <span className="flex items-center gap-1 font-mono text-[9px] font-bold tracking-[0.16em] text-[var(--accent)] uppercase">
                    now
                  </span>
                  <span className="line-clamp-2 h-[2.37em] pb-[0.07em] font-display text-[clamp(13px,1.25vw,20px)] leading-[1.15] font-extrabold break-words text-[var(--u-keytext)]">
                    {title}
                  </span>
                  <span className="truncate font-mono text-[9px] tracking-[0.12em] text-[var(--u-keytext-dim)] uppercase">
                    {artist || 'live stream'}
                  </span>
                  {like.available ? (
                    <span
                      className={cn(
                        'absolute top-3 right-3 flex items-center gap-1 font-mono text-[9px] font-bold text-[var(--accent)] tabular-nums',
                        like.pending && 'opacity-60',
                      )}
                      aria-hidden="true"
                    >
                      {like.count > 0 && like.count}
                      <Heart className={cn('size-3.5', like.liked && 'fill-current')} />
                    </span>
                  ) : (
                    <span className={cn(styles.ledOn, 'absolute right-3 bottom-3 size-2 rounded-full')} aria-hidden="true" />
                  )}
                </button>
              )}
              {history.slice(Math.max(0, logAt - 1), Math.max(0, logAt - 1) + (logAt === 0 ? 3 : 4)).map((h, i) => (
                <div
                  key={`${entryTime(h) ?? i}-${h.title ?? i}`}
                  className={cn(styles.key, 'relative flex flex-col gap-2 p-3.5 px-4')}
                >
                  <span className="font-mono text-[9px] font-bold tracking-[0.16em] text-[var(--u-keytext-dim)]">
                    {turnClock(entryTime(h), timezone, stationLocale)}
                  </span>
                  <span className="line-clamp-2 h-[2.37em] pb-[0.07em] font-display text-[clamp(13px,1.25vw,20px)] leading-[1.15] font-extrabold break-words text-[var(--u-keytext)]">
                    {h.title ?? '—'}
                  </span>
                  <span className="truncate font-mono text-[9px] tracking-[0.12em] text-[var(--u-keytext-dim)] uppercase">
                    {h.artist ?? ''}
                  </span>
                  <span className={cn(styles.ledOff, 'absolute right-3 bottom-3 size-2 rounded-full')} aria-hidden="true" />
                </div>
              ))}
              {history.length === 0 && logAt === 0 && (
                <div
                  className={cn(
                    styles.key,
                    'col-span-3 flex items-center px-4 font-mono text-[10px] tracking-[0.14em] text-[var(--u-keytext-dim)] uppercase',
                  )}
                >
                  the log fills as the night plays on
                </div>
              )}
            </div>
          </div>

          <div
            className={cn(
              styles.glass,
              'relative flex min-h-0 min-w-0 flex-col gap-[clamp(12px,2vh,22px)] overflow-hidden p-[clamp(20px,2.5vw,36px)]',
            )}
          >
            <div className={cn(styles.glassSheen, 'pointer-events-none absolute inset-0')} aria-hidden="true" />
            <div
              className={cn(
                styles.doto,
                styles.dotGlow,
                'line-clamp-2 text-[clamp(40px,5.6vw,88px)] leading-[0.94] break-words text-[#f4f0e6] uppercase',
              )}
            >
              {title}
            </div>
            <div className={cn(styles.doto, 'flex flex-col gap-2 leading-[1.15]')}>
              <span className="truncate text-[clamp(19px,2.3vw,34px)] text-[#cfc9bb] uppercase">
                {artist || (offline ? 'tune back soon' : meta.facts.join(' · ') || 'one live stream')}
              </span>
              <span className="truncate text-[clamp(15px,1.75vw,26px)] text-[var(--accent)] uppercase">
                {trackLine(meta.facts)}
              </span>
            </div>
            <TrackProgress startedAt={trackStartedAt} duration={nowPlaying?.duration} />
            <div className="flex min-h-[96px] flex-1 flex-col gap-[clamp(12px,2vh,22px)]">
              {words(false)}
              {screen(hasWords ? 'h-[clamp(40px,9vh,84px)] flex-none' : 'flex-1')}
            </div>
            <div
              className={cn(
                styles.doto,
                'flex flex-none items-baseline justify-between gap-4 text-[clamp(13px,1.3vw,19px)] tracking-[0.06em] text-[#8a8478] uppercase',
              )}
            >
              <span className="min-w-0 truncate">{footerLeft}</span>
              <span className="flex min-w-0 items-center gap-3">
                <span className="truncate text-right">{footerRight}</span>
                {timingButton}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto lg:hidden">
        <div
          className={cn(
            styles.engravedSoft,
            'flex h-8 flex-none items-center justify-between px-[18px] font-mono text-[10px] tracking-[0.12em] uppercase',
          )}
        >
          <span className="tabular-nums">{clock}</span>
          <span className="flex items-baseline gap-2.5">
            {onAirLamp('size-[7px]')}
            <span>{listenerCount ?? '—'} listening</span>
            <ThemeSwitcher className={CAP_CENTRE_16} />
          </span>
        </div>

        <div className="flex flex-none items-baseline justify-between px-4 pb-3">
          {wordmark('text-[19px]')}
          <span
            className={cn(
              styles.engravedSoft,
              'min-w-0 truncate pl-3 font-mono text-[8px] font-bold tracking-[0.2em] uppercase',
            )}
          >
            {showName || 'freeform'} · {djName}
          </span>
        </div>

        <div
          className={cn(
            styles.glass,
            // Short phones drop the grille, and the window takes its room.
            'relative mx-4 flex flex-none flex-col gap-3 overflow-hidden px-[18px] pt-[18px] pb-3.5 [@media(max-height:690px)]:flex-[1_0_auto]',
          )}
        >
          <div className={cn(styles.glassSheen, 'pointer-events-none absolute inset-0')} aria-hidden="true" />
          <div
            className={cn(
              styles.doto,
              styles.dotGlow,
              'line-clamp-2 text-[38px] leading-none break-words text-[#f4f0e6] uppercase [@media(max-height:690px)]:text-[32px]',
            )}
          >
            {title}
          </div>
          <div className={cn(styles.doto, 'flex flex-col gap-1 text-[19px] leading-[1.15]')}>
            <span className="truncate text-[#cfc9bb] uppercase">
              {artist || (offline ? 'tune back soon' : 'one live stream')}
            </span>
            <span className="truncate text-[var(--accent)] uppercase">{trackLine(phoneFacts)}</span>
          </div>
          <div className="flex h-[92px] flex-col [@media(max-height:690px)]:h-auto [@media(max-height:690px)]:min-h-20 [@media(max-height:690px)]:flex-1 [@media(max-height:740px)]:h-[80px]">
            {words(true) ?? screen('flex-1')}
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className={cn(styles.doto, 'truncate text-[13px] text-[#8a8478] uppercase')}>
              {footerLeft}
            </span>
            <span className="flex flex-none items-center gap-3">
              {timingButton}
              {like.available && (
                <button
                  type="button"
                  onClick={() => void like.like()}
                  disabled={like.pending || like.liked}
                  aria-pressed={like.liked}
                  aria-label={like.liked ? 'You liked this track' : 'Like this track'}
                  className={cn(
                    'v3-focus flex flex-none items-center gap-1 border-0 bg-transparent p-0 font-mono text-[12px] font-bold',
                    like.liked ? 'text-[var(--accent)]' : 'cursor-pointer text-[#8a8478]',
                    like.pending && 'opacity-60',
                  )}
                >
                  <Heart className={cn('size-3.5', like.liked && 'fill-current')} />
                  {like.count > 0 && <span className="text-[10px] tabular-nums">{like.count}</span>}
                </button>
              )}
            </span>
          </div>
        </div>

        <div
          className={cn(
            styles.rail,
            'mx-4 mt-3.5 grid flex-none grid-cols-[96px_minmax(0,1fr)] items-center gap-[18px] px-[18px] py-4 [@media(max-height:740px)]:py-2.5',
          )}
        >
          <Knob caption="volume" readout={volReadout} angle={volAngle} dial={phoneVolume} accent phone />
          {fader}
        </div>

        <Grille hasArt={!!coverUrl} talking={onMic} className="mx-4 mt-3.5 min-h-0 flex-1 [@media(max-height:690px)]:hidden" />

        <div className="mx-4 mt-3.5 grid flex-none grid-cols-3 gap-2.5">
          {keys.play(true, 'h-[62px] [@media(max-height:740px)]:h-[52px]')}
          {keys.mute(true, 'h-[62px] [@media(max-height:740px)]:h-[52px]')}
          {keys.req(true, 'h-[62px] [@media(max-height:740px)]:h-[52px]')}
        </div>
        <div className="mx-4 mt-2.5 mb-4 grid flex-none grid-cols-2 gap-2.5">
          {keys.timeline(true, 'h-14 [@media(max-height:740px)]:h-[46px]')}
          {keys.booth(true, 'h-14 [@media(max-height:740px)]:h-[46px]')}
        </div>
      </div>

      {windows}

      {showTiming && !showOverlay && (
        <div
          ref={timingRef}
          role="dialog"
          aria-label="Lyrics timing"
          className={cn(
            styles.windowShadow,
            'absolute right-4 bottom-4 z-30 w-[min(340px,calc(100%-2rem))] border border-ink bg-bg p-4 lg:right-14 lg:bottom-[92px]',
          )}
        >
          <LyricsSettings shown onToggle={() => pickMode('levels')} track={lyricsTrack} />
        </div>
      )}

      {/* The tap is the browser's audio-unblock gesture. */}
      {showOverlay && !offline && (
        <button
          type="button"
          onClick={tuneInFromOverlay}
          className="absolute inset-0 z-40 grid w-full cursor-pointer place-items-center border-0 bg-[var(--bg)]/95 p-6"
        >
          <span className="grid w-full max-w-[420px] justify-items-stretch gap-4">
            <span className={cn(styles.glass, 'relative flex flex-col gap-3 overflow-hidden p-6 text-left')}>
              <span className={cn(styles.glassSheen, 'pointer-events-none absolute inset-0')} aria-hidden="true" />
              <span
                className={cn(
                  styles.doto,
                  styles.dotGlow,
                  'truncate text-[34px] leading-none text-[#f4f0e6] uppercase',
                )}
              >
                {stationName}
              </span>
              <span className={cn(styles.doto, 'truncate text-[15px] text-[var(--accent-2,var(--accent))] uppercase')}>
                {nowPlaying?.title ? `now: ${nowPlaying.title}` : 'one live broadcast'}
              </span>
              <UnitScreen picture="levels" playing={false} bpm={null} audioRef={audioRef} className="h-16" />
            </span>
            <span
              className={cn(
                styles.engraved,
                'flex items-center justify-center gap-2 font-mono text-[11px] font-bold tracking-[0.22em] uppercase',
              )}
            >
              <Play className="size-2.5 fill-current" strokeWidth={0} />
              power on · tune in
            </span>
          </span>
        </button>
      )}
    </div>
  );
}
