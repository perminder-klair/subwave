'use client';

// Platter — the flagship vinyl face: a reference turntable beside the column
// of facts. Focus mode (desktop, F) folds the column away and lifts the deck
// into 30° isometric (IsoDeck), handing the column's facts to the things on
// and round it, and while a song has lyrics moves the deck over to turn them
// as a wheel in the stage's left third (PlatterLyrics).

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { ArrowUpRight, Captions, CaptionsOff, Heart, PanelRightClose, PanelRightOpen, Play, Square } from 'lucide-react';
import { useMediaQuery } from 'usehooks-ts';
import styles from './Platter.module.css';
import IsoDeck from './IsoDeck';
import PlatterLyrics from './PlatterLyrics';
import {
  usePlayerActions,
  usePlayerAudio,
  usePlayerFeed,
} from '@/components/player/PlayerCore';
import { useTuneInGate } from '@/components/player/useTuneInGate';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useElapsed } from '@/hooks/useElapsed';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/cn';
import { REQUEST_NAME_MAX } from '@/lib/schemas.generated';
import { fmtTime, normalizeStationLocale } from '@/lib/format';
import { useStationClient } from '@/lib/stationClient';
import {
  contextLine,
  entryTime,
  lastVoiceLine,
  listenerCountOf,
  progressRatio,
  stationIdentity,
  trackMeta,
  turnClock,
} from '../shared';
import { CAP_CENTRE, CAP_CENTRE_16 } from '../capCentre';
import { useLyricsPreference, useTrackLyrics } from '../lyrics';
import LyricsSettings, { usePopoverDismiss } from '../LyricsSettings';
import { useDjOnAir, useRequestSlip, useSkinMotion, useTrackLike, useVolumeNudge } from '../sharedHooks';
import type { SkinProps } from '../types';

/** Focus mode is a listener's own preference, remembered per browser. */
const FOCUS_KEY = 'subwave:platter-focus';
/** Tailwind's lg: the width the deck and the column sit side by side from. */
const DESKTOP = '(min-width: 64rem)';

/* Shares the tonearm's easing curve (Platter.module.css) so the deck reads as
   one mechanism. */
const DECK_EASE = [0.22, 1, 0.36, 1] as const;
const SLEEVE_DROP = {
  initial: { opacity: 0, scale: 1.04, y: -6 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0 },
  transition: { duration: 0.32, ease: DECK_EASE },
};
/* Lite: mount straight at rest — a zero-duration transition still paints
   `initial` for a frame, flashing a blank sleeve on every change. */
const SLEEVE_CUT = {
  initial: false,
  animate: { opacity: 1, scale: 1, y: 0 },
  // Nothing on the way out either: a fade-to-zero is still an animation.
  exit: {},
  transition: { duration: 0 },
};
const LABEL_SETTLE = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -6 },
  transition: { duration: 0.28, delay: 0.06, ease: DECK_EASE },
};
const LABEL_CUT = {
  initial: false,
  animate: { opacity: 1, y: 0 },
  // Nothing on the way out either: a fade-to-zero is still an animation.
  exit: {},
  transition: { duration: 0 },
};

/** Ticks round the record, lit where the song has been: the flat face's twin
 *  of the iso deck's ring (iso.ts ringTicks), from twelve o'clock clockwise.
 *  Two paths, so a second's tick moves one segment between them and nothing
 *  else is touched; with no length to measure against, none light. */
const RING_TICKS = 72;
function ProgressRing({ ratio }: { ratio: number | null }) {
  const lit = ratio == null ? 0 : Math.round(Math.min(1, Math.max(0, ratio)) * RING_TICKS);
  let on = '', off = '';
  for (let i = 0; i < RING_TICKS; i++) {
    const a = ((i * 360) / RING_TICKS - 90) * (Math.PI / 180);
    const c = Math.cos(a), sn = Math.sin(a);
    const r1 = i < lit ? 49.4 : 48.8;
    const seg = `M${(50 + c * 46.6).toFixed(2)} ${(50 + sn * 46.6).toFixed(2)}L${(50 + c * r1).toFixed(2)} ${(50 + sn * r1).toFixed(2)}`;
    if (i < lit) on += seg; else off += seg;
  }
  return (
    <svg viewBox="0 0 100 100" className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
      <path d={off} className={styles.tick} />
      <path d={on} className={styles.tickLit} />
    </svg>
  );
}

/** Sized to fill its square container so it scales fluidly; reused (parked,
 *  not playing) inside the tune-in gate. The arm reads --pf, set on the arm
 *  itself. */
function Deck({
  playing,
  ratio = null,
  stationName,
  title,
  artist,
}: {
  playing: boolean;
  ratio?: number | null;
  stationName: string;
  title: string;
  artist: string;
}) {
  const armRef = useRef<SVGSVGElement | null>(null);
  useDynamicStyle(armRef, { '--pf': ratio ?? 0 });
  return (
    <div className="[container-type:inline-size] relative aspect-square w-[min(52vw,29vh,210px)] lg:w-[min(42vw,76vh,680px)]">
      <ProgressRing ratio={ratio} />

      <div
        className={cn('absolute inset-[6%] rounded-full', styles.vinyl, styles.record, playing && styles.playing)}
        aria-hidden="true"
      >
        <div className="absolute inset-[26.5%] rounded-full border-2 border-[var(--accent)]" />
        <div className="absolute inset-[28%] flex flex-col items-center justify-center gap-[2%] rounded-full border border-[#0c0a09] bg-[#ece5d6] px-[6%] text-center text-[#161412]">
          <span className="font-mono text-[clamp(6px,1.3cqw,9px)] font-bold tracking-[0.26em] text-[var(--accent)]">
            {stationName}
          </span>
          <span className="line-clamp-2 font-display text-[clamp(13px,3.1cqw,22px)] leading-[0.95] font-extrabold italic">
            {title}
          </span>
          <span className="truncate font-mono text-[clamp(5px,1.1cqw,8px)] tracking-[0.2em] text-[#7a736a] uppercase">
            {artist}
          </span>
          <span className="my-[2%] size-[6%] rounded-full bg-[#0c0a09]" />
          <span className="font-mono text-[clamp(5px,0.95cqw,7px)] tracking-[0.22em] text-[#7a736a]">
            SIDE A · 45 RPM
          </span>
        </div>
      </div>

      <div
        className={cn('pointer-events-none absolute inset-[6%] rounded-full', styles.sheen, playing && styles.playing)}
        aria-hidden="true"
      />

      <div
        className="absolute top-1/2 left-1/2 size-[2.3%] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#0c0a09] bg-[#b9b1a1]"
        aria-hidden="true"
      />

      {/* Match the pivot at 86% 19% to .arm transform-origin in Platter.module.css.
          The arm is drawn in its own frame: the pivot at the origin and the
          tube running down +y, turned 18.5° to lie across the record. The
          stylus tip sits 53.3 down that axis, which is what .armLive's sweep
          is tuned to (outer groove to the label's edge), so a redraw keeps
          it there. */}
      <svg
        ref={armRef}
        viewBox="0 0 100 100"
        className={cn(
          'pointer-events-none absolute inset-0 h-full w-full overflow-visible',
          styles.arm,
          playing ? styles.armLive : styles.armRest,
        )}
        aria-hidden="true"
      >
        {/* The arm's shadow on the record and the deck: its silhouette, set
            down and to the right, where the plinth's own shadow falls. */}
        <g transform="translate(87.1 20.7) rotate(18.5)" className={styles.armShade}>
          <line x1="0" y1="-9" x2="0" y2="42" strokeWidth={2.3} strokeLinecap="round" />
          <rect x="-2.7" y="-12.5" width="5.4" height="7" rx="0.9" />
          <rect x="-2.3" y="-5" width="4.6" height="9.5" rx="0.7" transform="translate(0 47) rotate(10)" />
        </g>
        <g transform="translate(86 19) rotate(18.5)">
          {/* The base plate, which a turn about its own centre leaves still. */}
          <circle r="6.4" strokeWidth={0.6} className="fill-[#b9b1a1] stroke-ink" />
          <circle r="5.2" strokeWidth={0.3} className="fill-none stroke-ink opacity-40" />
          {/* Counterweight and its stub, behind the pivot. */}
          <line x1="0" y1="0" x2="0" y2="-9" strokeWidth={1.9} strokeLinecap="round" className="stroke-ink" />
          <rect x="-2.7" y="-12.5" width="5.4" height="7" rx="0.9" strokeWidth={0.6} className="fill-[#22201d] stroke-ink" />
          <line x1="-2.7" y1="-7.4" x2="2.7" y2="-7.4" strokeWidth={0.35} className="stroke-[#e6e0d2] opacity-60" />
          <line x1="-2.7" y1="-10.6" x2="2.7" y2="-10.6" strokeWidth={0.35} className="stroke-[#e6e0d2] opacity-30" />
          {/* The tube: an ink outline under a pale core. */}
          <line x1="0" y1="0" x2="0" y2="42.5" strokeWidth={2.3} strokeLinecap="round" className="stroke-ink" />
          <line x1="0" y1="0" x2="0" y2="42.5" strokeWidth={1.1} strokeLinecap="round" className="stroke-[#e6e0d2]" />
          {/* The gimbal over the pivot. */}
          <circle r="3.8" strokeWidth={0.7} className="fill-[#d9d2c4] stroke-ink" />
          <circle r="2.5" strokeWidth={0.3} className="fill-none stroke-ink opacity-50" />
          <circle r="1.2" className="fill-ink" />
          {/* The headshell, offset as a real one is, its finger lift on the
              outside and the stylus under its nose in the accent. */}
          <g transform="translate(0 47) rotate(10)">
            <line x1="2.3" y1="-2.6" x2="5.6" y2="-3.7" strokeWidth={1.3} strokeLinecap="round" className="stroke-ink" />
            <line x1="2.3" y1="-2.6" x2="5.6" y2="-3.7" strokeWidth={0.55} strokeLinecap="round" className="stroke-[#e6e0d2]" />
            <rect x="-2.3" y="-5" width="4.6" height="9.5" rx="0.7" strokeWidth={0.6} className="fill-[#22201d] stroke-ink" />
            <line x1="-2.3" y1="-2.4" x2="2.3" y2="-2.4" strokeWidth={0.35} className="stroke-[#e6e0d2] opacity-50" />
            <circle cx="-1" cy="-3.7" r="0.45" className="fill-[#e6e0d2] opacity-70" />
            <circle cx="1" cy="-3.7" r="0.45" className="fill-[#e6e0d2] opacity-70" />
            <line x1="1.2" y1="4.5" x2="1.39" y2="6.15" strokeWidth={1.1} strokeLinecap="round" className="stroke-[var(--accent)]" />
          </g>
        </g>
      </svg>
    </div>
  );
}

export default function PlatterSkin(_props: SkinProps) {
  const client = useStationClient();
  const {
    nowPlaying, context, dj, activeShow, listeners, state, session,
    trackStartedAt, timezone, locale,
  } = usePlayerFeed();
  const { tunedIn, status, volume, muted, offline, signal } = usePlayerAudio();
  const { toggleMute, setVolume } = usePlayerActions();
  const { showTuneIn, showOverlay, tuneInFromOverlay, handleTune } = useTuneInGate();

  const elapsed = useElapsed(trackStartedAt);
  const listenerCount = listenerCountOf(listeners);
  const { stationName, djName, showName } = stationIdentity(dj, activeShow, context);
  const meta = trackMeta(nowPlaying);
  const ratio = progressRatio(elapsed, nowPlaying?.duration);
  const voice = lastVoiceLine(session.messages);
  const upNext = (state.upcoming ?? []).slice(0, 2);
  const history = (state.history ?? []).slice(0, 24);
  const stationLocale = normalizeStationLocale(locale);
  const playing = tunedIn && status === 'playing' && !offline;

  const title = offline ? '— off air —' : (nowPlaying?.title ?? 'Scanning the dial…');
  const artist = offline ? '' : (nowPlaying?.artist ?? '');

  // One key per airing: offline and the placeholder collapse to constants so a
  // transient null from the 5s /state poll can't re-drop the sleeve mid-track.
  const trackKey = offline
    ? 'offline'
    : nowPlaying?.subsonic_id
      ? `s:${nowPlaying.subsonic_id}`
      : nowPlaying?.title
        ? `t:${nowPlaying.title}`
        : 'placeholder';
  // Lite mode's CSS kill can't reach motion — gate the change ourselves.
  const spins = useSkinMotion();
  const sleeveSwap = spins ? SLEEVE_DROP : SLEEVE_CUT;
  const labelSwap = spins ? LABEL_SETTLE : LABEL_CUT;

  const adjustVolume = useVolumeNudge();
  const like = useTrackLike();

  const faderRef = useRef<HTMLDivElement | null>(null);
  const setVolFromPointer = useCallback(
    (clientY: number) => {
      const el = faderRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const frac = 1 - (clientY - r.top) / r.height;
      setVolume(Math.min(1, Math.max(0, Math.round(frac * 100) / 100)));
    },
    [setVolume],
  );

  // Progress and volume ride CSS vars (never an inline style attr), each set
  // on the element whose children read it: on the skin's root, the progress
  // var's change every second restyled the whole skin.
  const progRef = useRef<HTMLDivElement | null>(null);
  useDynamicStyle(progRef, { '--pf': ratio ?? 0 });
  useDynamicStyle(faderRef, { '--vf': volume });

  const slip = useRequestSlip({
    sent: 'Slip on the platter — the booth has your note.',
    refused: 'The booth waved this one off.',
    failed: 'The booth line is down — try again in a moment.',
  });
  const reqInputRef = useRef<HTMLInputElement | null>(null);

  // Focus mode lives on the desktop layout only: below lg the deck and the
  // column already stack, and there's no column beside the deck to fold. The
  // preference is hydrated in an effect to avoid an SSR mismatch, and the
  // media query answers false until mount for the same reason.
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem(FOCUS_KEY) === '1') setFocus(true);
    } catch {}
  }, []);
  const desktop = useMediaQuery(DESKTOP, { initializeWithValue: false });
  const focusOn = focus && desktop;
  const toggleFocus = () => {
    setFocus(v => {
      const next = !v;
      try { localStorage.setItem(FOCUS_KEY, next ? '1' : '0'); } catch {}
      return next;
    });
  };
  const reduced = useReducedMotion();
  const stageMoves = spins && !reduced;
  const onMic = useDjOnAir();
  const talk = playing && onMic && !!voice;

  // Lyrics live in focus mode alone, where the folded column leaves them
  // room, so the station is asked only there. One answer for the wheel and
  // its settings. L shows or hides them; the header's button opens the
  // settings.
  const lyricsOn = state.lyrics?.enabled === true && focusOn;
  const lyricsPref = useLyricsPreference();
  const showLyrics = lyricsOn && lyricsPref.shown && !offline;
  const lyricsTrack = useTrackLyrics(showLyrics ? nowPlaying?.subsonic_id : null);
  // While this track has lyrics the deck gives them the stage's left third.
  const [lyricsPresent, setLyricsPresent] = useState(false);
  const deckAside = showLyrics && lyricsPresent;
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const lyricsButtonRef = useRef<HTMLButtonElement | null>(null);
  const lyricsPopoverRef = useRef<HTMLDivElement | null>(null);
  const closeLyrics = useCallback(() => setLyricsOpen(false), []);
  usePopoverDismiss(lyricsOpen, closeLyrics, lyricsPopoverRef, lyricsButtonRef);

  useKeyboardShortcuts({
    space: handleTune,
    k: handleTune,
    arrowup: () => adjustVolume(0.05),
    arrowdown: () => adjustVolume(-0.05),
    m: toggleMute,
    r: () => {
      if (showTuneIn) return;
      // The slip lives in the folded column: unfold it first. The keydown is
      // a discrete event, so React commits before the next frame.
      if (focusOn) { toggleFocus(); requestAnimationFrame(() => reqInputRef.current?.focus()); }
      else reqInputRef.current?.focus();
    },
    f: () => { if (desktop) toggleFocus(); },
    ...(lyricsOn ? { l: () => void lyricsPref.toggle() } : {}),
    // Only while focus is on, so Escape still reaches menus otherwise.
    escape: focusOn ? toggleFocus : undefined,
  });

  // The column's facts, worded for the things round the deck.
  const next = upNext[0];
  const isoDeck = focusOn ? (
    <IsoDeck
      playing={playing}
      arm={playing ? 'play' : tunedIn && !offline ? 'cue' : 'rest'}
      ratio={offline ? null : ratio}
      stationName={stationName}
      title={title}
      artist={artist}
      detail={offline ? 'nothing on the stream' : [artist, nowPlaying?.album, nowPlaying?.year].filter(Boolean).join(' · ')}
      elapsed={offline ? '--:--' : fmtTime(elapsed)}
      duration={nowPlaying?.duration && !offline ? fmtTime(nowPlaying.duration) : 'live'}
      facts={offline ? [] : [...meta.facts.filter(f => f.endsWith('BPM')), ...meta.facts.filter(f => !f.endsWith('BPM'))]}
      coverUrl={nowPlaying?.subsonic_id && !offline ? client.coverUrl(nowPlaying.subsonic_id) : null}
      next={next && !offline
        ? { title: next.title ?? '—', artist: next.artist ?? '', coverUrl: next.subsonic_id ? client.coverUrl(next.subsonic_id) : null }
        : null}
      label={offline
        ? `${stationName} turntable — off air`
        : [
            `Now spinning: ${title}${artist ? ` by ${artist}` : ''}`,
            nowPlaying?.duration ? `${fmtTime(elapsed)} of ${fmtTime(nowPlaying.duration)}` : null,
            next?.title ? `next: ${next.title}${next.artist ? ` by ${next.artist}` : ''}` : null,
          ].filter(Boolean).join('; ')}
    />
  ) : null;

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden bg-bg font-sans text-ink">
      <div className="flex flex-none items-center justify-between gap-x-6 border-b border-ink px-5 py-3 sm:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex-none text-[15px] font-extrabold tracking-[0.14em]">{stationName.toUpperCase()}</span>
        </div>
        {/* One baseline for the run; the icons sit on its cap centre. The run
            is hidden below md, so the palette's nudge (CAP_CENTRE_16) starts there
            too — alone, it centres as a box. */}
        <div className="flex shrink-0 items-baseline gap-3 font-mono text-[11px]">
          <div className="hidden items-baseline gap-3 tracking-[0.16em] uppercase md:flex">
            {showName && (
              <span className="flex min-w-0 items-baseline gap-1.5">
                <Play className={cn('size-2.5 flex-none fill-current', CAP_CENTRE)} />
                <span className="max-w-[22vw] truncate">{showName}</span>
              </span>
            )}
            <span className="text-[var(--accent)]">with {djName}</span>
            <span className="max-w-[24vw] truncate border-l border-soft-border pl-3 text-muted">
              {contextLine(context) || (offline ? 'off air' : 'on air')}
            </span>
          </div>
          {lyricsOn && (
            <button
              ref={lyricsButtonRef}
              type="button"
              onClick={() => setLyricsOpen(open => !open)}
              aria-expanded={lyricsOpen}
              aria-haspopup="dialog"
              aria-label="Lyrics settings"
              title="Lyrics (L shows or hides them)"
              className={cn(
                'v3-focus inline-flex shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 leading-none hover:text-ink',
                CAP_CENTRE_16,
                lyricsPref.shown || lyricsOpen ? 'text-ink' : 'text-muted',
              )}
            >
              {lyricsPref.shown
                ? <Captions className="size-4" aria-hidden="true" />
                : <CaptionsOff className="size-4" aria-hidden="true" />}
            </button>
          )}
          <button
            type="button"
            onClick={toggleFocus}
            aria-pressed={focusOn}
            aria-label="Focus mode"
            title={focusOn ? 'Show the column (F)' : 'Focus — fold the column away (F)'}
            className={cn(
              'v3-focus hidden shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 leading-none lg:inline-flex',
              CAP_CENTRE_16,
              focusOn ? 'text-[var(--accent)]' : 'text-muted hover:text-ink',
            )}
          >
            {focusOn
              ? <PanelRightOpen className="size-4" aria-hidden="true" />
              : <PanelRightClose className="size-4" aria-hidden="true" />}
          </button>
          <ThemeSwitcher className="md:-my-2 md:translate-y-[calc(50%-0.5cap)]" />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <div
          className={cn(
            'relative flex flex-none flex-col items-center gap-3 border-b border-ink px-6 py-3 lg:flex-1 lg:flex-row lg:justify-center lg:gap-0 lg:border-b-0 lg:py-10',
            styles.deckTable,
            focusOn ? 'lg:w-full' : 'lg:w-[46%] lg:max-w-[760px] lg:border-r',
          )}
        >
          {/* The sleeve's colours, thrown faintly on the table round the
              record. One still, blurred image, so it is painted once; lite
              mode goes without. */}
          {!focusOn && spins && nowPlaying?.subsonic_id && !offline && (
            <div className={cn('pointer-events-none absolute inset-0 overflow-hidden', styles.wash)} aria-hidden="true">
              <img
                key={nowPlaying.subsonic_id}
                src={client.coverUrl(nowPlaying.subsonic_id)}
                alt=""
                className="absolute inset-0 size-full scale-110 object-cover opacity-40 blur-3xl saturate-150"
              />
            </div>
          )}

          <span className="absolute top-5 left-6 font-mono text-[9px] tracking-[0.24em] text-muted uppercase">
            {focusOn ? 'direct drive · drawn at 30°' : 'direct drive · quartz lock'}
          </span>

          {focusOn ? (
            <div
              className={cn(
                'absolute top-12 right-6 bottom-6',
                deckAside ? 'left-[33%]' : 'left-6',
                stageMoves && cn(styles.stageIn, styles.stageSlides),
              )}
            >
              {isoDeck}
            </div>
          ) : (
            <div className="flex w-full items-center justify-center pt-8 lg:contents">
              <Deck playing={playing} ratio={ratio} stationName={stationName} title={title} artist={artist} />
            </div>
          )}

          {/* The song's lines give the DJ the floor: mounted throughout, so
              a talk break never refetches them or moves the deck back, and
              hidden while the caption is up in their third. */}
          {showLyrics && (
            <div className={cn('contents', talk && 'invisible')}>
              <PlatterLyrics track={lyricsTrack} trackStartedAt={trackStartedAt} onPresenceChange={setLyricsPresent} />
            </div>
          )}

          {/* Focus mode's subtitles: the DJ's words only while they're on
              the mic, in the corner the drawing leaves empty. */}
          <AnimatePresence>
            {focusOn && talk && voice && (
              <m.div
                key="caption"
                initial={stageMoves ? { opacity: 0, y: -6 } : false}
                animate={{ opacity: 1, y: 0 }}
                exit={stageMoves ? { opacity: 0 } : {}}
                transition={{ duration: stageMoves ? 0.3 : 0, ease: DECK_EASE }}
                className={cn('absolute top-14 left-8 flex max-w-[min(34%,420px)] flex-col gap-2 border border-ink bg-bg px-4 py-3', styles.slab)}
              >
                <span className="flex items-center gap-2 font-mono text-[10px] font-bold tracking-[0.18em] text-[var(--accent)] uppercase">
                  <span className={cn('size-[7px] rounded-full bg-[var(--accent)]', styles.pulse, styles.playing)} />
                  on air — {djName}
                </span>
                <span className="line-clamp-4 font-display text-[17px] leading-snug italic">“{voice.text}”</span>
              </m.div>
            )}
          </AnimatePresence>

          <div className="flex w-full items-end justify-between gap-4 lg:contents">
            <div className="flex items-end gap-3 lg:absolute lg:bottom-6 lg:left-6">
              <button
                type="button"
                onClick={handleTune}
                aria-label={tunedIn ? 'Tune out' : 'Tune in'}
                className={cn(
                  'v3-focus flex size-20 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-full border border-ink',
                  styles.isoKey,
                  tunedIn ? cn('bg-[var(--accent)] text-bg', styles.isoKeyDown) : 'bg-bg text-ink hover:bg-[var(--field)]',
                )}
              >
                {tunedIn
                  ? <Square className="size-6 fill-current" strokeWidth={0} />
                  : <Play className="ml-1 size-7 fill-current" strokeWidth={0} />}
                <span className="font-mono text-[8px] font-bold tracking-[0.22em]">{tunedIn ? 'STOP' : 'START'}</span>
              </button>
              <button
                type="button"
                onClick={toggleMute}
                aria-pressed={muted}
                aria-label={muted ? 'Unmute' : 'Mute'}
                className={cn(
                  'v3-focus grid size-14 cursor-pointer place-items-center rounded-full border border-ink font-mono text-[9px] font-bold tracking-[0.1em]',
                  styles.isoKey,
                  muted ? cn('bg-ink text-bg', styles.isoKeyDown) : 'bg-bg hover:bg-[var(--field)]',
                )}
              >
                {muted ? 'MUTED' : 'MUTE'}
              </button>
              {like.available && (
                <button
                  type="button"
                  onClick={() => void like.like()}
                  disabled={like.pending || like.liked}
                  aria-pressed={like.liked}
                  aria-label={like.liked ? 'Liked' : 'Like this track'}
                  className={cn(
                    'v3-focus flex size-14 flex-col items-center justify-center rounded-full border border-ink font-mono text-[9px] font-bold tracking-[0.1em]',
                    styles.isoKey,
                    like.liked ? cn('bg-[var(--accent)] text-bg', styles.isoKeyDown) : 'cursor-pointer bg-bg hover:bg-[var(--field)]',
                    like.pending && 'opacity-60',
                  )}
                >
                  <Heart className={cn('size-4', like.liked && 'fill-current')} />
                  {like.count > 0 && <span className="tabular-nums">{like.count}</span>}
                </button>
              )}
            </div>

            <div className="flex flex-col items-center gap-2 lg:absolute lg:right-6 lg:bottom-6">
              <div
                ref={faderRef}
                role="slider"
                aria-label="Volume"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(volume * 100)}
                tabIndex={0}
                onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); setVolFromPointer(e.clientY); }}
                onPointerMove={e => { if (e.buttons) setVolFromPointer(e.clientY); }}
                onKeyDown={e => {
                  if (e.key === 'ArrowUp') { e.preventDefault(); adjustVolume(0.05); }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); adjustVolume(-0.05); }
                }}
                className={cn('v3-focus relative h-16 w-7 cursor-pointer touch-none border border-ink bg-bg lg:h-36', styles.slab)}
              >
                <span className="pointer-events-none absolute top-2 bottom-2 left-1/2 w-px -translate-x-1/2 bg-soft-border" aria-hidden="true" />
                <span className="pointer-events-none absolute top-2 left-1 h-px w-[3px] bg-[var(--accent)]" aria-hidden="true" />
                <span className="pointer-events-none absolute bottom-2 left-1 h-px w-[3px] bg-[var(--accent)]" aria-hidden="true" />
                <span className={cn('pointer-events-none absolute inset-x-0 bottom-0 bg-[var(--muted)]', styles.faderFill)} aria-hidden="true" />
                <span className={cn('pointer-events-none absolute -right-[3px] -left-[3px] h-3 -translate-y-1/2 border border-ink bg-ink', styles.faderThumb)} aria-hidden="true" />
              </div>
              <span className="font-mono text-[8px] font-bold tracking-[0.2em] text-muted uppercase">vol {Math.round(volume * 100)}</span>
            </div>
          </div>
        </div>

        <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-hidden p-4 lg:gap-4 lg:overflow-hidden lg:p-6', focusOn && 'hidden')}>
          <div className="flex items-start gap-5">
            <div className={cn('relative size-[104px] flex-none border border-ink bg-[var(--field)] sm:size-[128px]', styles.slab)}>
              {nowPlaying?.subsonic_id && !offline ? (
                <AnimatePresence mode="popLayout" initial={false}>
                  <m.img
                    key={nowPlaying.subsonic_id}
                    src={client.coverUrl(nowPlaying.subsonic_id)}
                    alt=""
                    {...sleeveSwap}
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                </AnimatePresence>
              ) : (
                <div className="grid h-full w-full place-items-center font-mono text-[9px] text-muted">Sleeve</div>
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="font-mono text-[10px] font-bold tracking-[0.22em] text-[var(--accent)] uppercase">
                now spinning
              </span>
              <AnimatePresence mode="popLayout" initial={false}>
                <m.div key={trackKey} {...labelSwap} className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-display text-[clamp(30px,5vw,54px)] leading-[0.98] font-extrabold italic">
                    {title}
                  </span>
                  {artist && (
                    <span className="truncate font-mono text-[14px] tracking-[0.14em] uppercase">{artist}</span>
                  )}
                  {!offline && (nowPlaying?.album || nowPlaying?.year) && (
                    <span className="truncate font-mono text-[11px] tracking-[0.12em] text-muted uppercase">
                      {[nowPlaying.album, nowPlaying.year].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </m.div>
              </AnimatePresence>
            </div>
          </div>

          {(meta.facts.length > 0 || meta.moods.length > 0) && !offline && (
            <div className={cn('flex gap-[7px] overflow-x-auto lg:flex-wrap lg:overflow-visible', styles.chipRow)}>
              {meta.facts.map(f => (
                <span key={f} className="shrink-0 border border-ink px-2.5 py-1 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap">{f}</span>
              ))}
              {meta.moods.map(m => (
                <span key={m} className="shrink-0 border border-[var(--accent)] px-2.5 py-1 font-mono text-[10px] tracking-[0.1em] whitespace-nowrap text-[var(--accent)] uppercase">
                  {m}
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center gap-3">
            <span className="font-mono text-[13px] font-bold tabular-nums">{fmtTime(elapsed)}</span>
            <div ref={progRef} className="relative h-[6px] flex-1 bg-[color-mix(in_oklab,var(--ink)_14%,var(--bg))]">
              <div className={cn('absolute inset-y-0 left-0 bg-[var(--accent)]', ratio == null ? 'w-full opacity-40' : styles.progFill)} />
              {ratio != null && <div className={cn('absolute top-[-5px] h-[13px] w-[3px] bg-ink', styles.progHead)} />}
            </div>
            <span className="font-mono text-[13px] text-muted tabular-nums">
              {nowPlaying?.duration ? fmtTime(nowPlaying.duration) : 'live'}
            </span>
          </div>

          <div className="h-px bg-soft-border" />

          <div className={cn('relative flex flex-col border border-ink bg-surface', styles.slab)}>
            <div className="border-b border-[var(--line)] px-3.5 py-2.5 font-mono text-[9px] font-bold tracking-[0.22em] text-muted uppercase">
              next on the platter
            </div>
            {upNext.length > 0 ? (
              upNext.map((t, i) => (
                <div
                  key={`${t.title ?? i}-${i}`}
                  className={cn(
                    'flex items-center gap-3 px-3.5 py-2.5',
                    i < upNext.length - 1 && 'border-b border-soft-border max-lg:border-b-0',
                    i > 0 && 'hidden lg:flex',
                  )}
                >
                  <span className={cn('font-mono text-[9px] tracking-[0.18em]', i === 0 ? 'text-[var(--accent)]' : 'text-accent-2')}>
                    {i === 0 ? 'CUED' : 'THEN'}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-bold">{t.title ?? '—'}</div>
                    {t.artist && <div className="truncate text-[11px] text-muted">{t.artist}</div>}
                  </div>
                </div>
              ))
            ) : (
              <div className="px-3.5 py-2.5 font-mono text-[11px] text-muted">
                nothing cued — {djName} decides at the run-out
              </div>
            )}
          </div>

          {voice && (
            <div className={cn('relative hidden flex-none flex-col gap-2 border border-ink bg-surface px-4 py-3.5 lg:flex', styles.slab)}>
              <span className="flex items-center gap-2 font-mono text-[10px] font-bold tracking-[0.18em] text-[var(--accent)] uppercase">
                <span className={cn('size-[7px] rounded-full bg-[var(--accent)]', styles.pulse, playing && styles.playing)} />
                on air — {djName}
              </span>
              <span className="text-[15px] leading-relaxed italic">“{voice.text}”</span>
            </div>
          )}

          <div className={cn('relative hidden min-h-0 flex-1 flex-col border border-ink bg-surface lg:flex', styles.slab)}>
            <div className="flex-none border-b border-[var(--line)] px-3.5 py-2.5 font-mono text-[9px] font-bold tracking-[0.22em] text-muted uppercase">
              recently spun
            </div>
            <ScrollArea type="auto" className="min-h-0 flex-1">
              {history.length > 0 ? (
                history.map((h, i) => (
                  <div
                    key={`${entryTime(h) ?? ''}-${h.title ?? i}`}
                    className="flex items-center gap-3 border-b border-soft-border px-3.5 py-2 last:border-b-0"
                  >
                    <span className="size-1.5 flex-none rounded-full border border-[var(--accent-2)]" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14px] font-bold">{h.title ?? '—'}</div>
                      {h.artist && <div className="truncate text-[11px] text-muted">{h.artist}</div>}
                    </div>
                    <span className="flex-none font-mono text-[10px] text-muted tabular-nums">
                      {turnClock(entryTime(h), timezone, stationLocale)}
                    </span>
                  </div>
                ))
              ) : (
                <div className="px-3.5 py-2.5 font-mono text-[11px] text-muted">
                  the platter's been quiet — nothing spun yet this session
                </div>
              )}
            </ScrollArea>
          </div>

          <form
            className={cn('relative border border-ink bg-surface px-4 py-3', styles.slab)}
            onSubmit={e => { e.preventDefault(); void slip.send(); }}
          >
            {slip.ack ? (
              <div className="flex flex-col gap-2">
                <div className="text-[13px] leading-relaxed italic">{slip.ack}</div>
                {!slip.closed && (
                  <button
                    type="button"
                    onClick={slip.reset}
                    className="v3-focus cursor-pointer self-start border-0 bg-transparent p-0 font-mono text-[10px] font-bold tracking-[0.14em] text-muted uppercase hover:text-ink"
                  >
                    new slip
                  </button>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex items-baseline gap-3">
                  <span className="w-[76px] flex-none font-mono text-[10px] font-bold tracking-[0.16em] text-muted uppercase">Dear DJ —</span>
                  <input
                    ref={reqInputRef}
                    value={slip.text}
                    onChange={e => slip.setText(e.target.value)}
                    placeholder="a song, an artist, a feeling…"
                    className="v3-focus min-w-0 flex-1 border-0 border-b border-soft-border bg-transparent pb-1 text-[13px] text-ink italic outline-none placeholder:text-muted"
                  />
                  <button
                    type="submit"
                    disabled={slip.sending || !slip.text.trim()}
                    className={cn(
                      'v3-focus flex-none border-0 bg-transparent p-0 font-mono text-[10px] font-bold tracking-[0.14em] uppercase',
                      slip.sending || !slip.text.trim()
                        ? 'cursor-default text-muted opacity-60'
                        : 'cursor-pointer text-[var(--accent)] hover:opacity-80',
                    )}
                  >
                    {slip.sending ? 'sending…' : <span className="flex items-center gap-1">send <ArrowUpRight className="size-3" /></span>}
                  </button>
                </div>
                <div className="flex items-baseline gap-3">
                  <span className="w-[76px] flex-none font-mono text-[10px] font-bold tracking-[0.16em] text-muted uppercase">Yours —</span>
                  <input
                    value={slip.name}
                    onChange={e => slip.setName(e.target.value)}
                    placeholder="your name (optional)"
                    maxLength={REQUEST_NAME_MAX}
                    className="v3-focus min-w-0 flex-1 border-0 border-b border-soft-border bg-transparent pb-1 text-[12px] text-ink italic outline-none placeholder:text-muted/70"
                  />
                </div>
              </div>
            )}
          </form>
        </div>
      </div>

      <div className="flex flex-none items-center gap-4 border-t border-ink bg-[var(--field)] px-6 py-3 font-mono text-[10px] tracking-[0.16em] uppercase">
        <span className={cn('flex items-center gap-2 font-bold', offline ? 'text-muted' : 'text-[var(--accent)]')}>
          <span className={cn('size-2 rounded-full', offline ? 'bg-[var(--muted)]' : cn('bg-[var(--accent)]', styles.pulse, playing && styles.playing))} />
          {offline ? 'off air' : playing ? 'tuned · locked' : 'standby'}
        </span>
        {listenerCount != null && (
          <span className="flex items-center gap-1.5 border-l border-soft-border pl-4 text-muted">
            <svg viewBox="0 0 24 24" className="size-3.5 fill-none stroke-current" strokeWidth={2} aria-hidden="true">
              <path d="M4 14v-2a8 8 0 0 1 16 0v2" strokeLinecap="round" />
              <rect x="2.5" y="13" width="4" height="7.5" rx="1.5" />
              <rect x="17.5" y="13" width="4" height="7.5" rx="1.5" />
            </svg>
            {listenerCount}
            <span className="sr-only">listening</span>
          </span>
        )}
        {signal.latencyMs != null && tunedIn && !offline && (
          <span className="text-muted">sig {signal.latencyMs} ms · {signal.quality}</span>
        )}
        <span className="ml-auto hidden text-muted sm:inline">stereo · 96 kHz</span>
      </div>

      {lyricsOn && lyricsOpen && !showOverlay && (
        <div
          ref={lyricsPopoverRef}
          role="dialog"
          aria-label="Lyrics settings"
          className={cn('absolute top-14 right-6 z-30 w-[min(340px,calc(100vw-2rem))] border border-ink bg-bg p-4', styles.slab)}
        >
          <LyricsSettings shown={lyricsPref.shown} onToggle={lyricsPref.toggle} track={lyricsTrack} />
        </div>
      )}

      {/* The tap is the browser's audio-unblock gesture. */}
      {showOverlay && !offline && (
        <button
          type="button"
          onClick={tuneInFromOverlay}
          className="absolute inset-0 z-40 grid w-full cursor-pointer place-items-center border-0 bg-[var(--bg)]/95 p-6"
        >
          <span className="grid justify-items-center gap-6">
            <Deck playing={false} stationName={stationName} title={nowPlaying?.title ?? 'one live stream'} artist={artist} />
            <span className="grid justify-items-center gap-1.5 text-center">
              <span className="flex items-center gap-2 font-mono text-[11px] font-bold tracking-[0.24em] text-[var(--accent)] uppercase">
                <Play className="size-2.5 fill-current" strokeWidth={0} />
                drop the needle
              </span>
              <span className="font-mono text-[11px] tracking-[0.2em] text-muted uppercase">tap to tune in</span>
            </span>
          </span>
        </button>
      )}
    </div>
  );
}
