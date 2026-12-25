'use client';

// Platter: the song on air as a record, and the page is mostly record. Its
// grooves are cut from how loud the song is along its length, so a chorus is
// there to see before it comes, and a song's colours are its sleeve's. The
// title, the clock and the controls stand beside it; the request slip and what
// was just played are filed at the page's edge (Sleeve.tsx).
//
// Focus mode (F, or a press on the record) is the dive: the camera swoops down
// to the needle and rides the groove, where the song's words are written along
// the wall. It needs the needle down, so it waits for the sound; remembered, it
// goes down by itself once there is some. A change of songs brings it up, and
// it goes back.
//
// GrooveCanvas draws all of it on one canvas behind the page. With no real GPU
// the record is FlatDeck, and there is no dive.

import { useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { ArrowDownToLine, ArrowUpFromLine, Captions, CaptionsOff, Heart, Play, Square, Volume2, VolumeX } from 'lucide-react';
import { usePlayerActions, usePlayerAudio, usePlayerFeed } from '@/components/player/PlayerCore';
import { useTuneInGate } from '@/components/player/useTuneInGate';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import { useCoverSrc } from '@/hooks/useCoverSrc';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import { useElapsed } from '@/hooks/useElapsed';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { cn } from '@/lib/cn';
import { fmtTime, normalizeStationLocale } from '@/lib/format';
import { useAnalyser } from '@/lib/hooks';
import {
  contextLine, lastVoiceLine, listenPhase, listenerCountOf, progressRatio, stationIdentity, trackMeta, tuningStatus,
} from '../shared';
import { lyricMoment, plainLyricsReady, syncedLyricsReady, useLyricClock, useLyricsPreference, useTrackLyrics, type TrackLyrics } from '../lyrics';
import LyricsSettings, { usePopoverDismiss } from '../LyricsSettings';
import { useDjOnAir, useRequestSlip, useSkinCalm, useTrackLike, useVolumeNudge } from '../sharedHooks';
import { useVolumeDial } from '../useDial';
import type { SkinProps } from '../types';
import FlatDeck from './FlatDeck';
import GrooveCanvas, { type Needle } from './GrooveCanvas';
import Sleeve, { type Side } from './Sleeve';
import { wallLines } from './groove';
import { useSongShape } from './useSongShape';
import styles from './Platter.module.css';

/** The dive is a listener's own preference, remembered per browser. */
const FOCUS_KEY = 'subwave:platter-focus';
/** Down in the groove the controls go after this long with nothing touched. */
const IDLE_MS = 3500;
/** How often a still picture (lite, reduced motion) is drawn again. */
const STILL_SEC = 5;

const ROUND = 'v3-focus flex size-12 flex-none items-center justify-center gap-2 rounded-full border border-ink';

const NO_LINES: ReturnType<typeof wallLines> = [];

function Clock({ startedAt, duration, offline }: { startedAt: number | null; duration: number | undefined; offline: boolean }) {
  const elapsed = useElapsed(startedAt);
  if (offline) return null;
  return (
    <span className="text-[15px] tabular-nums">
      {fmtTime(elapsed)}
      <span className="text-muted">{duration ? ` of ${fmtTime(duration)}` : ' so far'}</span>
    </span>
  );
}

/** The flat deck with its own clock, so the second's tick stays in it. */
function TickingDeck({ startedAt, duration, ...deck }: {
  startedAt: number | null; duration: number | undefined; playing: boolean; stationName: string; title: string; artist: string;
}) {
  return <FlatDeck ratio={progressRatio(useElapsed(startedAt), duration)} {...deck} />;
}

/** The line being sung, in plain type. On the page it takes the DJ's place; in
 *  the groove it is the whole of what the wall shows a word at a time. */
function SungLine({ track, startedAt, onLine, className }: {
  track: TrackLyrics; startedAt: number | null; onLine: (index: number) => void; className?: string;
}) {
  const at = useLyricClock(track, startedAt, 250);
  const { current } = lyricMoment(track.lyrics, at);
  useEffect(() => { onLine(current); }, [current, onLine]);
  const text = track.lyrics?.lines[current]?.text.trim();
  return <p className={cn('m-0', className)}>{text || '\u00a0'}</p>;
}

export default function PlatterSkin(_props: SkinProps) {
  const {
    nowPlaying, context, dj, activeShow, listeners, state, session, trackStartedAt, timezone, locale,
  } = usePlayerFeed();
  const { audioRef, tunedIn, status, volume, muted, offline } = usePlayerAudio();
  const { toggleMute, setVolume } = usePlayerActions();
  const { showOverlay, tuneInFromOverlay, handleTune } = useTuneInGate();
  const calm = useSkinCalm();

  const phase = listenPhase({ offline, tunedIn, status });
  const playing = phase === 'live';
  const listenerCount = listenerCountOf(listeners);
  const { stationName, djName, showName } = stationIdentity(dj, activeShow, context);
  const { facts } = trackMeta(nowPlaying);
  const voice = lastVoiceLine(session.messages);
  const talking = useDjOnAir() && playing && !!voice;
  const next = state.upcoming?.[0];
  const songId = offline ? null : nowPlaying?.subsonic_id;
  const coverSrc = useCoverSrc(songId);
  const title = offline ? 'Off air' : (nowPlaying?.title ?? 'Finding the song');
  const artist = offline ? '' : (nowPlaying?.artist ?? '');
  const songKey = offline ? null : songId ? `s:${songId}` : nowPlaying?.title ? `t:${nowPlaying.title}` : null;

  const adjustVolume = useVolumeNudge();
  const like = useTrackLike();
  const slip = useRequestSlip({
    sent: 'Got it. The booth has your note.',
    refused: 'The booth passed on this one.',
    failed: 'That didn’t reach the booth. Try again in a moment.',
  });

  /* The picture, or the flat deck: unknown until the canvas has tried. */
  const [real, setReal] = useState<boolean | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const { read } = useAnalyser(audioRef, playing && !calm && real === true);
  const shape = useSongShape(songId);
  const needle: Needle = playing ? 'down' : tunedIn && !offline ? 'over' : 'parked';

  /* The dive. Hydrated after mount, so the server's render and the first one
     here agree. */
  const [focus, setFocusState] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem(FOCUS_KEY) === '1') setFocusState(true);
    } catch {}
  }, []);
  const setFocus = (on: boolean) => {
    setFocusState(on);
    try { localStorage.setItem(FOCUS_KEY, on ? '1' : '0'); } catch {}
  };
  const canDive = real === true && tunedIn && !offline;
  const dive = focus && canDive;
  // Where the camera is, which a song coming on, or one still tuning in, holds
  // up here: the page is there for as long as it is.
  const [down, setDown] = useState(false);
  const under = dive && down;

  /* The sleeve. */
  const [side, setSide] = useState<Side | null>(null);
  const askRef = useRef<HTMLInputElement | null>(null);

  /* Lyrics: one answer for the wall, the line in type and the settings. */
  const lyricsOn = state.lyrics?.enabled === true;
  const lyricsPref = useLyricsPreference();
  const showLyrics = lyricsOn && lyricsPref.shown && !offline;
  const lyricsTrack = useTrackLyrics(showLyrics ? songId : null);
  const synced = showLyrics && syncedLyricsReady(lyricsTrack);
  const plain = showLyrics && plainLyricsReady(lyricsTrack) ? lyricsTrack.lyrics : null;
  const offsetMs = lyricsTrack.station.offsetMs + lyricsTrack.deviceOffsetMs;
  const lines = useMemo(
    () => (synced ? wallLines(lyricsTrack.lyrics, offsetMs) : NO_LINES),
    [synced, lyricsTrack.lyrics, offsetMs],
  );
  const [lineAt, setLineAt] = useState(-1);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const lyricsButtonRef = useRef<HTMLButtonElement | null>(null);
  const lyricsPopoverRef = useRef<HTMLDivElement | null>(null);
  const closeLyrics = useCallback(() => setLyricsOpen(false), []);
  usePopoverDismiss(lyricsOpen, closeLyrics, lyricsPopoverRef, lyricsButtonRef);

  /* A still picture goes out of date slowly from above, and by the line below. */
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (!calm || !playing) return;
    const id = window.setInterval(() => setBeat(b => b + 1), STILL_SEC * 1000);
    return () => window.clearInterval(id);
  }, [calm, playing]);

  /* Down there the controls stand back once nothing is touched. */
  const [idle, setIdle] = useState(false);
  const quiet = under && idle && !side && !lyricsOpen;
  const quietRef = useRef(quiet);
  quietRef.current = quiet;
  // A press that finds them gone only brings them back: a finger has no way to
  // see that it is on Stop.
  const wakingRef = useRef(false);
  useEffect(() => {
    if (!under) { setIdle(false); return; }
    let timer = 0;
    const touch = (e?: Event) => {
      if (e?.type === 'pointerdown') wakingRef.current = quietRef.current;
      else if (e?.type === 'keydown') wakingRef.current = false;
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), IDLE_MS);
    };
    touch();
    const events = ['pointermove', 'pointerdown', 'keydown', 'focusin'] as const;
    // Captured, so it is settled whether a press wakes them before they hear it.
    events.forEach(e => window.addEventListener(e, touch, { capture: true, passive: true }));
    return () => {
      window.clearTimeout(timer);
      wakingRef.current = false;
      events.forEach(e => window.removeEventListener(e, touch, { capture: true }));
    };
  }, [under]);
  const unlessWaking = (e: SyntheticEvent) => {
    if (!wakingRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    // Spent: a screen reader's click comes with no press before it.
    if (e.type === 'click') wakingRef.current = false;
  };
  const wakes = { onPointerDownCapture: unlessWaking, onClickCapture: unlessWaking };

  useKeyboardShortcuts({
    space: handleTune,
    k: handleTune,
    arrowup: () => adjustVolume(0.05),
    arrowdown: () => adjustVolume(-0.05),
    m: toggleMute,
    r: () => { if (!showOverlay) setSide('ask'); },
    f: () => { if (canDive) setFocus(!focus); },
    ...(lyricsOn ? { l: () => void lyricsPref.toggle() } : {}),
    // Only while there is something to close, so Escape still reaches menus.
    escape: side ? () => setSide(null) : dive ? () => setFocus(false) : undefined,
  });

  const fader = useVolumeDial<HTMLDivElement>(volume, setVolume, {
    axis: 'x',
    dragPx: el => el.getBoundingClientRect().width / 100,
    jump: e => {
      const r = e.currentTarget.getBoundingClientRect();
      const at = ((e.clientX - r.left) / r.width) * 100;
      return Math.abs(at - volume * 100) * (r.width / 100) > 12 ? at : null;
    },
  });
  useDynamicStyle(fader.node, { '--vf': volume });

  const swap = calm
    ? { initial: false as const, animate: { opacity: 1, y: 0 }, exit: {}, transition: { duration: 0 } }
    : { initial: { opacity: 0, y: 16 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -8 }, transition: { duration: 0.4, ease: [0.22, 1, 0.36, 1] as const } };

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden bg-bg font-sans text-ink">
      {real !== false && (
        <GrooveCanvas
          boxRef={boxRef}
          songKey={songKey}
          startedAt={trackStartedAt}
          duration={nowPlaying?.duration}
          bpm={nowPlaying?.bpm}
          title={title}
          artist={artist}
          stationName={stationName}
          coverSrc={coverSrc}
          shape={shape}
          lines={lines}
          needle={needle}
          dive={dive}
          calm={calm}
          still={calm ? (under ? `line ${lineAt} ${beat}` : beat) : 0}
          read={read}
          onSupport={setReal}
          onDown={setDown}
        />
      )}

      <header {...wakes} className={cn('relative z-10 flex flex-none items-center justify-between gap-6 px-5 py-3 sm:px-8', styles.fades, quiet && styles.faded)}>
        <div className="flex min-w-0 items-baseline gap-3">
          <span className={cn('truncate text-[17px] font-extrabold', under && 'rounded-full bg-bg px-3 py-1')}>{stationName}</span>
          <span className={cn('hidden items-baseline gap-2 text-[13px] whitespace-nowrap text-muted sm:flex', under && 'sm:hidden')}>
            {tuningStatus(phase, muted)}
            {listenerCount != null && ` · ${listenerCount} listening`}
          </span>
        </div>
        <div className={cn('flex shrink-0 items-center gap-1 rounded-full', under && 'bg-bg px-2')}>
          <span className={cn('mr-3 hidden max-w-[36vw] truncate text-[13px] text-muted md:block', under && 'md:hidden')}>
            {[showName && `${showName} with ${djName}`, contextLine(context)].filter(Boolean).join(' · ')}
          </span>
          {lyricsOn && (
            <button
              ref={lyricsButtonRef}
              type="button"
              onClick={() => setLyricsOpen(open => !open)}
              aria-expanded={lyricsOpen}
              aria-haspopup="dialog"
              aria-label="Lyrics settings"
              title="Lyrics (L shows or hides them)"
              className={cn('v3-focus grid size-10 cursor-pointer place-items-center rounded-full border-0 bg-transparent hover:text-ink', lyricsPref.shown || lyricsOpen ? 'text-ink' : 'text-muted')}
            >
              {lyricsPref.shown ? <Captions className="size-[18px]" aria-hidden="true" /> : <CaptionsOff className="size-[18px]" aria-hidden="true" />}
            </button>
          )}
          {canDive && (
            <button
              type="button"
              onClick={() => setFocus(!focus)}
              aria-pressed={dive}
              aria-label="Focus mode: go down into the groove"
              title={dive ? 'Come back up (F)' : 'Down into the groove (F)'}
              className={cn('v3-focus grid size-10 cursor-pointer place-items-center rounded-full border-0 bg-transparent hover:text-ink', dive ? 'text-ink' : 'text-muted')}
            >
              {dive ? <ArrowUpFromLine className="size-[18px]" aria-hidden="true" /> : <ArrowDownToLine className="size-[18px]" aria-hidden="true" />}
            </button>
          )}
          <ThemeSwitcher />
        </div>
      </header>

      <main className="relative flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* The record's box. The canvas reads where it is; the button on it is
            the record's own press. */}
        <div ref={boxRef} className="relative flex min-h-[34%] flex-1 items-center justify-center lg:min-h-0 lg:flex-none lg:basis-[58%]">
          {real === false && (
            <div className="w-[min(78%,38dvh)] lg:w-[min(88%,76dvh)]">
              <TickingDeck startedAt={trackStartedAt} duration={nowPlaying?.duration} playing={playing} stationName={stationName} title={title} artist={artist} />
            </div>
          )}
          {canDive && !dive && (
            <button type="button" tabIndex={-1} aria-hidden="true" onClick={() => setFocus(true)} className="absolute inset-0 size-full cursor-zoom-in border-0 bg-transparent" />
          )}
        </div>

        <section
          aria-label="Now playing"
          inert={under}
          className={cn('relative z-10 flex min-w-0 flex-none flex-col px-5 pr-14 sm:px-8 sm:pr-16 lg:flex-1 lg:justify-center lg:pr-20 lg:pb-24 lg:pl-4', styles.fades, under && styles.gone, side && styles.aside)}
        >
          <AnimatePresence mode="wait" initial={false}>
            <m.div key={songKey ?? title} {...swap}>
              <h1 className={cn('m-0 line-clamp-4 font-display font-extrabold text-balance wrap-anywhere', title.length > 26 ? 'text-[clamp(28px,min(4.1vw,8dvh),62px)]' : 'text-[clamp(34px,min(6vw,11dvh),92px)]', 'pb-[0.1em] leading-[1.06]')}>{title}</h1>
              {artist && <p className="mt-3 mb-0 truncate text-[clamp(16px,1.5vw,21px)] font-bold">{artist}</p>}
              {!offline && (nowPlaying?.album || nowPlaying?.year) && (
                <p className="m-0 truncate text-[15px] text-muted">{[nowPlaying.album, nowPlaying.year].filter(Boolean).join(', ')}</p>
              )}
            </m.div>
          </AnimatePresence>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[15px] lg:mt-5">
            <Clock startedAt={trackStartedAt} duration={nowPlaying?.duration} offline={offline} />
            {facts.length > 0 && !offline && <span className="hidden text-muted sm:inline">{facts.join(' · ')}</span>}
          </div>
          <div className="mt-4 min-h-[2.9em] max-w-[34rem] text-[clamp(15px,1.35vw,19px)] leading-[1.45] lg:mt-8">
            {synced && !talking && !under
              ? <SungLine track={lyricsTrack} startedAt={trackStartedAt} onLine={setLineAt} className="line-clamp-2 text-balance" />
              : voice && !offline && (
                <p className={cn('m-0 line-clamp-2 lg:line-clamp-4', !talking && 'text-muted')}>
                  <b className="text-ink">{djName}{talking ? ', on air' : ''}</b>{' '}
                  {voice.text}
                </p>
              )}
          </div>
          {next?.title && !offline && (
            <p className="mt-3 mb-0 truncate text-[14px] text-muted lg:mt-6 [@media(max-height:680px)]:hidden">
              Next on the platter: <b className="text-ink">{next.title}{next.artist ? `, ${next.artist}` : ''}</b>
            </p>
          )}
        </section>

        {/* In the groove: whatever is being said or sung, whole. */}
        {under && (
          <>
            <button type="button" tabIndex={-1} aria-hidden="true" onClick={() => setFocus(false)} className="absolute inset-0 size-full cursor-zoom-out border-0 bg-transparent" />
            <div className={cn('pointer-events-none absolute inset-x-5 bottom-28 z-10 text-center lg:right-10 lg:left-[58%] lg:pl-4 lg:text-left', styles.caption)}>
              {talking && voice
                ? <p className="m-0 line-clamp-3"><b>{djName}, on air</b> {voice.text}</p>
                : synced && <SungLine track={lyricsTrack} startedAt={trackStartedAt} onLine={setLineAt} />}
            </div>
          </>
        )}
        <p className="sr-only" aria-live="polite">{dive ? `${title}${artist ? `, ${artist}` : ''}` : ''}</p>

        {/* In the page's flow below lg even in the groove: out of it, the
            record's box would grow and the record jump as the dive begins. */}
        <div
          {...wakes}
          className={cn(
            'relative z-10 flex flex-none items-center gap-2.5 px-5 pt-4 pb-5 sm:px-8 lg:absolute lg:bottom-6 lg:left-[58%] lg:p-0 lg:pl-4',
            styles.fades,
            quiet && styles.faded,
            // The gate's own button stands where these do.
            showOverlay && !offline && 'invisible',
          )}
        >
          <button
            type="button"
            onClick={handleTune}
            disabled={offline}
            aria-label={tunedIn ? 'Tune out' : 'Tune in'}
            className={cn(
              'v3-focus flex h-14 cursor-pointer items-center gap-2.5 rounded-full border px-4 text-[15px] font-extrabold disabled:cursor-default disabled:opacity-50 sm:px-6',
              tunedIn ? 'border-ink bg-bg text-ink hover:bg-[var(--field)]' : 'border-[var(--accent)] bg-[var(--accent)] text-[var(--primary-foreground)] hover:brightness-110',
            )}
          >
            {tunedIn ? <Square className="size-4 fill-current" strokeWidth={0} aria-hidden="true" /> : <Play className="size-5 fill-current" strokeWidth={0} aria-hidden="true" />}
            {tunedIn ? (playing ? 'Stop' : 'Tuning') : 'Play'}
          </button>
          {like.available && (
            <button
              type="button"
              onClick={() => void like.like()}
              disabled={like.pending || like.liked}
              aria-pressed={like.liked}
              aria-label={like.liked ? 'Liked' : 'Like this track'}
              className={cn(ROUND, like.liked ? 'bg-ink text-bg' : 'cursor-pointer bg-bg hover:bg-[var(--field)]', like.count > 0 && 'w-auto px-4', like.pending && 'opacity-60')}
            >
              <Heart className={cn('size-5', like.liked && 'fill-current')} aria-hidden="true" />
              {like.count > 0 && <span className="text-[14px] font-bold tabular-nums">{like.count}</span>}
            </button>
          )}
          <button
            type="button"
            onClick={toggleMute}
            aria-pressed={muted}
            aria-label={muted ? 'Unmute' : 'Mute'}
            className={cn(ROUND, 'cursor-pointer', muted ? 'bg-ink text-bg' : 'bg-bg hover:bg-[var(--field)]')}
          >
            {muted ? <VolumeX className="size-5" aria-hidden="true" /> : <Volume2 className="size-5" aria-hidden="true" />}
          </button>
          {/* Over the picture the fader brings its own ground. */}
          <div className={cn('rounded-full', under && 'border border-ink bg-bg px-3 sm:px-4')}>
          <div
            {...fader.props}
            className="v3-focus relative h-12 w-[clamp(56px,17vw,150px)] flex-none cursor-pointer touch-none select-none lg:w-[clamp(72px,9vw,150px)]"
          >
            <span className={styles.faderSlot} aria-hidden="true" />
            <span className={styles.faderFill} aria-hidden="true" />
            <span className={styles.faderCap} aria-hidden="true" />
          </div>
          </div>
        </div>
        <Sleeve
          open={side}
          onOpen={setSide}
          away={under}
          slip={slip}
          askRef={askRef}
          djName={djName}
          history={(state.history ?? []).slice(0, 24)}
          timezone={timezone}
          locale={normalizeStationLocale(locale)}
          words={plain}
        />
      </main>

      {lyricsOn && lyricsOpen && !showOverlay && (
        <div ref={lyricsPopoverRef} role="dialog" aria-label="Lyrics settings" className="absolute top-14 right-6 z-30 w-[min(340px,calc(100vw-2rem))] border border-ink bg-bg p-4">
          <LyricsSettings shown={lyricsPref.shown} onToggle={lyricsPref.toggle} track={lyricsTrack} />
        </div>
      )}

      {/* The tap is the browser's audio-unblock gesture. The record waits
          behind it with its arm up, and the tap is what lowers it. */}
      {showOverlay && !offline && (
        <button type="button" onClick={tuneInFromOverlay} className="group absolute inset-0 z-40 grid w-full cursor-pointer content-end justify-items-center border-0 bg-transparent p-5 lg:justify-items-start lg:pb-6 lg:pl-[calc(58%+1rem)]">
          <span className="flex min-h-16 items-center gap-3 rounded-full bg-[var(--accent)] px-8 text-[18px] font-extrabold text-[var(--primary-foreground)] shadow-[0_10px_34px_rgba(0,0,0,.28)] group-hover:brightness-110">
            <Play className="size-5 fill-current" strokeWidth={0} aria-hidden="true" />
            Drop the needle
          </span>
        </button>
      )}
    </div>
  );
}
