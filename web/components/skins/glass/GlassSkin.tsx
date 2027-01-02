'use client';

// Glass: a room full of fog, a wall of type drifting through it, and one big
// lens. The cover fills the room under the fog, the track's title and artist
// cross it as two rows of very large type, and the lens in the middle is a
// porthole: behind it the same picture is clear, and the glass bends and
// magnifies the type as it passes. The lens is also the only transport, the
// tune-in button (the browser's audio-unblock gesture, useTuneInGate).
//
// The glass is components/liquid-glass (vendored; its README says what the
// engine can see, which is why the scene is only images, flat colour, radial
// gradients, text and clipping boxes). Clear glass is a WebGL2 picture of the
// DOM behind it. Over a still page that picture is retaken only when the page
// changes; while the type drifts the lens asks for one every frame (`live`),
// so it asks only while the drift really runs: playing, motion allowed.
//
// The music moves the room (useGlassPulse.ts): a kick swells the lens and
// splits its colours, flashes the porthole, parts the two rows and thumps the
// ring, and a loud passage thins the fog. In a track's last seconds the lens
// looks ahead: the next sleeve comes up in the porthole.
//
// Lyrics are read through the lens (GlassLyrics.tsx): the line being sung
// takes the title's row and is pulled through the glass a word at a time.
//
// The dive (F, or the header's aperture, remembered as `subwave:glass-dive`)
// is this skin's focus mode. Everything but the room goes: the wall grows to
// fill it, the sleeves just played and coming up hang in the fog, and the lens
// leaves its post. It follows the pointer; left alone it reads the lyrics,
// travelling from word to word, or walks the room to the music. Whatever it
// passes over is clear and magnified. A press anywhere, or Escape, comes back.
// It runs only while sound is coming out, so the lens is always there to tune
// in with.
//
// Lite mode stops all of it (hooks/useGlassOn.ts): the lens is a plain ring
// over the same porthole, the type stands still, and a Pi kiosk pays nothing
// for the engine. Geometry and the drift are in Glass.module.css.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useReducedMotion } from 'motion/react';
import { Aperture, Captions, CaptionsOff, Heart, LoaderCircle, Play, Send, Square, Volume2, VolumeX, X } from 'lucide-react';
import { GlassBadge } from '@/components/liquid-glass/glass-badge';
import { GlassLayer, type GlassOptics } from '@/components/liquid-glass/glass-layer';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider';
import {
  usePlayerActions,
  usePlayerAudio,
  usePlayerFeed,
} from '@/components/player/PlayerCore';
import { useTuneInGate } from '@/components/player/useTuneInGate';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useCoverSrc } from '@/hooks/useCoverSrc';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import { useElapsed } from '@/hooks/useElapsed';
import { useGlassOn } from '@/hooks/useGlassOn';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import { cn } from '@/lib/cn';
import { useClock, useIsIOS } from '@/lib/hooks';
import { REQUEST_NAME_MAX } from '@/lib/schemas.generated';
import { fmtTime, normalizeStationLocale } from '@/lib/format';
import { createColorProbe, readThemeRgb, watchTheme } from '@/lib/theme-rgb';
import {
  foldBpm,
  lastVoiceLine,
  listenerCountOf,
  listenPhase,
  progressRatio,
  stationIdentity,
  trackMeta,
  turnClock,
} from '../shared';
import { useLyricsPreference, useTrackLyrics } from '../lyrics';
import LyricsSettings, { usePopoverDismiss } from '../LyricsSettings';
import { useRequestSlip, useSkinCalm, useTrackLike, useVolumeNudge } from '../sharedHooks';
import { useWheelSteps } from '../useDial';
import type { SkinProps } from '../types';
import GlassLyrics from './GlassLyrics';
import { sleeveIds, type Point } from './motion';
import { useGlassPulse } from './useGlassPulse';
import styles from './Glass.module.css';

/** The theme accent as `rgb()`: RangeSlider draws its fill in WebGL and takes
 *  a colour, not a CSS variable. Follows theme switches. */
function useAccentRgb(): string {
  const [rgb, setRgb] = useState('rgb(255 77 46)');
  useEffect(() => {
    const probe = createColorProbe();
    if (!probe) return;
    const read = () => {
      const [r, g, b] = readThemeRgb(document.documentElement, probe).accent;
      setRgb(`rgb(${r} ${g} ${b})`);
    };
    read();
    return watchTheme(read);
  }, []);
  return rgb;
}

/* The clock and elapsed time tick every second, so each lives in the leaf
   that shows it rather than re-rendering the whole face. */
function Elapsed({ startedAt }: { startedAt: number | null }) {
  return fmtTime(useElapsed(startedAt));
}

/** The track's progress, as a ring around the lens. Nothing is drawn of it
 *  when the duration is unknown. */
function ProgressRing({ startedAt, duration }: { startedAt: number | null; duration: number | undefined }) {
  const ratio = progressRatio(useElapsed(startedAt), duration);
  const arcRef = useRef<SVGCircleElement | null>(null);
  useDynamicStyle(arcRef, { strokeDashoffset: ratio == null ? 1 : Math.round((1 - ratio) * 1000) / 1000 });
  return (
    <svg className={styles.ring} viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="49" fill="none" stroke="var(--ink)" strokeOpacity="0.16" strokeWidth="0.6" />
      <circle
        ref={arcRef}
        cx="50" cy="50" r="49" fill="none"
        stroke="var(--accent)" strokeWidth="1.2" strokeLinecap="round"
        pathLength={1} strokeDasharray="1"
      />
    </svg>
  );
}

/* How wide a glyph of the wall's type runs, in em, near enough to pace it. */
const GLYPH_EM = 0.52;
/* The type moves this far on each beat, in em. */
const EM_PER_BEAT = 0.42;

/** One row of the wall: the text over and over, drifting at the track's tempo.
 *  The row holds the run twice, and the drift moves it by one run. */
function TypeRow({ text, bpm, moving, className }: {
  text: string;
  bpm: number;
  moving: boolean;
  className: string;
}) {
  const unit = `${text}  /  `;
  const reps = Math.min(12, Math.max(2, Math.ceil(44 / unit.length)));
  const run = unit.repeat(reps);
  const seconds = Math.round((run.length * GLYPH_EM) / (EM_PER_BEAT * (bpm / 60)));
  const rowRef = useRef<HTMLDivElement | null>(null);
  useDynamicStyle(rowRef, { '--glass-drift': `${seconds}s` });
  return (
    <div ref={rowRef} className={cn(styles.row, styles.drift, !moving && styles.held, className)}>
      <span>{run}</span>
      <span>{run}</span>
    </div>
  );
}

/* What the clear glass bends: this skin's own box. Rooted at the page, the
   picture comes back blank, because the player shell is a pinned (fixed) box
   and the engine pictures those apart from the page. */
const ROOM = '[data-glass-room]';

/* The lens: a dome that bends in from a deep bevel, splits the colours at its
   rim and magnifies its middle a little. */
const LENS_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.42,
  refraction: 2.2,
  dispersion: 1.1,
  zoom: 1.12,
  rimShine: 0.75,
  shadow: 1.3,
};

/* The lens shows the next sleeve for this long before the track ends. */
const PEEK_S = 12;

/** The lens looking ahead: the next track's cover, over the porthole's own,
 *  through a track's last seconds. Keyed by its picture, so at the change it
 *  is simply gone: the porthole beneath already shows the same sleeve. */
function Peek({ src, startedAt, duration }: { src: string; startedAt: number | null; duration: number | undefined }) {
  const elapsed = useElapsed(startedAt);
  const near = !!duration && elapsed > 0 && duration - elapsed <= PEEK_S;
  return <img key={src} src={src} alt="" className={cn(styles.fill, styles.peek, near && styles.peekOn)} />;
}

/** One sleeve hung in a dive's fog. Nothing where the track has no art. */
function Sleeve({ id, className }: { id: string; className: string | undefined }) {
  const src = useCoverSrc(id);
  if (!src) return null;
  return (
    <div className={cn(styles.sleeve, className)}>
      <img src={src} alt="" />
    </div>
  );
}

/** The dive is a listener's own preference, remembered per browser. */
const DIVE_KEY = 'subwave:glass-dive';

/** A small control in the header, beside the theme switcher. */
function HeaderItem({ label, title, pressed, expanded, disabled, onClick, buttonRef, children }: {
  label: string;
  title: string;
  pressed?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  onClick: () => void;
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      title={title}
      aria-pressed={pressed}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'v3-focus grid size-9 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-[var(--overlay)] disabled:cursor-default disabled:opacity-40',
        pressed || expanded ? 'text-ink' : 'text-muted hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

function Clock({ timezone, locale }: { timezone: string | null; locale: ReturnType<typeof normalizeStationLocale> }) {
  const clock = useClock();
  return clock ? turnClock(clock.getTime(), timezone, locale) : null;
}

/** One dock control. The dock's glass is one body behind all of them, so each
 *  is a plain button. */
function DockItem({ label, pressed, disabled, onClick, children }: {
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className="v3-focus grid size-12 cursor-pointer place-items-center rounded-full text-ink hover:bg-[var(--overlay)] disabled:cursor-default disabled:opacity-60"
    >
      {children}
    </button>
  );
}

export default function GlassSkin(_props: SkinProps) {
  const {
    nowPlaying, context, dj, activeShow, listeners, state, session,
    trackStartedAt, timezone, locale,
  } = usePlayerFeed();
  const { tunedIn, status, volume, muted, offline } = usePlayerAudio();
  const { toggleMute, setVolume } = usePlayerActions();
  const { showTuneIn, handleTune } = useTuneInGate();
  const glass = useGlassOn();
  const reducedMotion = useReducedMotion();
  const calm = useSkinCalm();
  const accent = useAccentRgb();
  const roomRef = useRef<HTMLDivElement | null>(null);
  // The lens's optics, one object for good: the pulse writes a kick into it
  // and the engine reads it on every frame, with no render between.
  const [optics] = useState<GlassOptics>(() => ({ ...LENS_OPTICS }));
  const wordRef = useRef<Point | null>(null);

  const stationLocale = normalizeStationLocale(locale);
  const listenerCount = listenerCountOf(listeners);
  const { stationName, djName, showName } = stationIdentity(dj, activeShow, context);
  const meta = trackMeta(nowPlaying);
  const voice = lastVoiceLine(session.messages);
  const upNext = state.upcoming?.[0];
  const phase = listenPhase({ offline, tunedIn, status });
  const playing = phase === 'live';
  const onAir = !showTuneIn && !offline;
  const coverSrc = useCoverSrc(offline ? null : nowPlaying?.subsonic_id);

  const adjustVolume = useVolumeNudge();
  const like = useTrackLike();
  const slip = useRequestSlip({
    sent: 'Request received. The DJ is on it.',
    refused: 'Request refused.',
    failed: 'Network error. Request not sent.',
  });
  const [asking, setAsking] = useState(false);
  const reqInputRef = useRef<HTMLInputElement | null>(null);
  const openRequest = () => {
    setAsking(true);
    // After the form mounts.
    requestAnimationFrame(() => reqInputRef.current?.focus());
  };

  // The dive. Hydrated after mount, so the server render and the first client
  // render agree on the face.
  const [divePref, setDivePref] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem(DIVE_KEY) === '1') setDivePref(true);
    } catch {}
  }, []);
  const setDive = (next: boolean) => {
    setDivePref(next);
    try { localStorage.setItem(DIVE_KEY, next ? '1' : '0'); } catch {}
  };
  const dive = divePref && playing;

  // Lyrics. One answer for the track, shared by the wall and the settings.
  const lyricsOn = state.lyrics?.enabled === true;
  const lyricsPref = useLyricsPreference();
  const showLyrics = lyricsOn && lyricsPref.shown && onAir;
  const lyricsTrack = useTrackLyrics(showLyrics ? nowPlaying?.subsonic_id : null);
  const [singing, setSinging] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const lyricsButtonRef = useRef<HTMLButtonElement | null>(null);
  const lyricsPopoverRef = useRef<HTMLDivElement | null>(null);
  const closeLyrics = useCallback(() => setLyricsOpen(false), []);
  usePopoverDismiss(lyricsOpen, closeLyrics, lyricsPopoverRef, lyricsButtonRef);

  const ios = useIsIOS();
  const volumeWheel = useWheelSteps<HTMLDivElement>(steps => { if (!ios) adjustVolume(steps / 100); }, 20);

  useKeyboardShortcuts({
    space: handleTune,
    k: handleTune,
    arrowup: () => adjustVolume(0.05),
    arrowdown: () => adjustVolume(-0.05),
    m: toggleMute,
    r: dive ? undefined : openRequest,
    f: playing ? () => setDive(!divePref) : undefined,
    // Only in a dive, so Escape still reaches the request form otherwise.
    escape: dive ? () => setDive(false) : undefined,
    ...(lyricsOn ? { l: () => void lyricsPref.toggle() } : {}),
  });

  const host = showName ? `${showName} with ${djName}` : `with ${djName}`;
  const title = offline ? 'Off air' : showTuneIn ? stationName : (nowPlaying?.title ?? 'Tuning…');
  const subtitle = offline
    ? 'The stream will be back.'
    : showTuneIn
      ? 'Press the lens to tune in.'
      : [nowPlaying?.artist, nowPlaying?.album].filter(Boolean).join(' · ');
  // The wall's two rows: what is playing, or the station before it is.
  const wallTop = title;
  const wallBottom = onAir ? (nowPlaying?.artist || stationName) : (showName || djName);
  const bpm = foldBpm(nowPlaying?.bpm, 70, 140);
  // The lens repaints every frame only while the type really moves.
  const live = glass && playing && !reducedMotion;
  useGlassPulse({ roomRef, on: playing && !calm, dive, bpm, base: LENS_OPTICS, optics, wordRef });

  const nextCover = useCoverSrc(onAir ? upNext?.subsonic_id : null);
  const sleeves = dive ? sleeveIds(nowPlaying?.subsonic_id, state.history ?? [], state.upcoming ?? []) : null;
  const sleeveLayer = sleeves && (
    <div className={cn(styles.fill, styles.sleeves)}>
      {sleeves.played.map((id, i) => <Sleeve key={id} id={id} className={styles[`played${i}`]} />)}
      {sleeves.next.map((id, i) => <Sleeve key={id} id={id} className={cn(styles.coming, styles[`next${i}`])} />)}
    </div>
  );
  // A dive's wall: the room's own words, row over row.
  const wall = [wallTop, wallBottom, nowPlaying?.album || stationName, showName || djName, wallTop, wallBottom];

  const scenePicture = (
    coverSrc
      ? <img key={coverSrc} src={coverSrc} alt="" className={styles.fill} />
      : <div className={cn(styles.fill, styles.pools)} />
  );

  const tuneLabel = tunedIn ? 'Tune out' : 'Tune in';

  const dock = (
    <>
      <DockItem label={muted ? 'Unmute' : 'Mute'} pressed={muted} onClick={toggleMute}>
        {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
      </DockItem>
      {like.available && (
        <DockItem
          label={like.liked ? 'Liked' : 'Like this track'}
          pressed={like.liked}
          disabled={like.pending || like.liked}
          onClick={() => void like.like()}
        >
          <Heart className={cn('size-4', like.liked && 'fill-current text-[var(--accent)]')} />
        </DockItem>
      )}
    </>
  );

  return (
    <div ref={roomRef} data-glass-room="" className={cn(styles.room, dive && styles.dive, 'absolute inset-0 overflow-hidden bg-bg text-ink')}>
      <div className={styles.scene} aria-hidden="true">
        {scenePicture}
        <div className={styles.fog} />
        {sleeveLayer}
        <div className={cn(styles.lensBox, styles.porthole)}>
          {scenePicture}
          {nextCover && !dive && <Peek src={nextCover} startedAt={trackStartedAt} duration={nowPlaying?.duration} />}
          <div className={styles.veil} />
          {sleeveLayer}
        </div>
        {dive ? (
          wall.map((text, i) => (
            <TypeRow
              key={`w${i}:${text}`}
              text={text}
              bpm={bpm}
              moving={playing}
              className={cn(styles.wall, styles[`wall${i}`], i % 2 === 1 && styles.back, singing && styles.hush)}
            />
          ))
        ) : (
          <>
            {!singing && (
              <TypeRow key={`t:${wallTop}`} text={wallTop} bpm={bpm} moving={playing} className={styles.rowTitle ?? ''} />
            )}
            <TypeRow key={`a:${wallBottom}`} text={wallBottom} bpm={bpm} moving={playing} className={cn(styles.rowArtist, styles.back)} />
          </>
        )}
        {showLyrics && (
          <GlassLyrics
            track={lyricsTrack}
            trackStartedAt={trackStartedAt}
            dive={dive}
            calm={calm}
            roomRef={roomRef}
            wordRef={wordRef}
            onSinging={setSinging}
          />
        )}
      </div>

      <header
        inert={dive}
        className={cn(
          'absolute inset-x-0 top-0 z-10 flex items-center gap-3 px-[max(1.25rem,env(safe-area-inset-left))] pt-[calc(env(safe-area-inset-top)+1rem)] text-sm',
          styles.chrome, dive && styles.away,
        )}
      >
        {/* The glass badge's words never stop, and while they run the engine draws
            every frame. So it is glass only while the station plays here, when the
            lens is moving too; at rest it is this pill, the same size. */}
        {glass && playing ? (
          <GlassBadge className="shrink-0 bg-[var(--accent)] text-[var(--on-accent)]">
            Live
          </GlassBadge>
        ) : (
          <span className="inline-flex h-[22px] w-16 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-xs leading-none font-semibold tracking-[-0.01em] text-[var(--on-accent)]">
            {offline ? 'Off' : 'Live'}
          </span>
        )}
        <div className="min-w-0 flex-1 truncate">
          <span className="font-semibold">{stationName}</span>
          <span className="text-muted"> · {host}</span>
        </div>
        <span className="hidden text-muted tabular-nums sm:inline">
          <Clock timezone={timezone} locale={stationLocale} />
        </span>
        {lyricsOn && (
          <HeaderItem
            buttonRef={lyricsButtonRef}
            label="Lyrics settings"
            title="Lyrics (L shows or hides them)"
            expanded={lyricsOpen}
            onClick={() => setLyricsOpen(open => !open)}
          >
            {lyricsPref.shown ? <Captions className="size-4" /> : <CaptionsOff className="size-4" />}
          </HeaderItem>
        )}
        <HeaderItem
          label="Dive"
          title={playing ? 'Dive into the room (F)' : 'Tune in to dive'}
          pressed={divePref}
          disabled={!playing}
          onClick={() => setDive(!divePref)}
        >
          <Aperture className="size-4" />
        </HeaderItem>
        <ThemeSwitcher />
      </header>

      {lyricsOn && lyricsOpen && !dive && (
        <div
          ref={lyricsPopoverRef}
          role="dialog"
          aria-label="Lyrics settings"
          className="absolute top-[calc(env(safe-area-inset-top)+3.75rem)] right-[max(1.25rem,env(safe-area-inset-right))] z-30 w-[min(340px,calc(100cqw-2.5rem))] rounded-3xl border border-[var(--line)] bg-[color-mix(in_oklab,var(--bg)_94%,transparent)] p-4"
        >
          <LyricsSettings shown={lyricsPref.shown} onToggle={lyricsPref.toggle} track={lyricsTrack} />
        </div>
      )}

      {onAir && !dive && <ProgressRing startedAt={trackStartedAt} duration={nowPlaying?.duration} />}

      <button
        type="button"
        data-glass-host=""
        aria-label={tuneLabel}
        onClick={handleTune}
        inert={dive}
        className={cn(styles.lensBox, styles.lens, 'v3-focus group grid place-items-center')}
      >
        {glass && (
          <GlassLayer
            material="clear"
            backdrop={ROOM}
            tint={0}
            live={live}
            pulse={nowPlaying?.subsonic_id ?? ''}
            optics={optics}
          />
        )}
        {/* The one mark on the glass. It steps back while the music plays, so
            the lens stays a window, and returns under the pointer or focus. */}
        <span
          className={cn(
            'grid size-16 place-items-center rounded-full bg-[color-mix(in_oklab,var(--bg)_82%,transparent)] text-ink shadow-lg transition-opacity duration-300',
            playing && 'opacity-45 group-hover:opacity-100 group-focus-visible:opacity-100',
            dive && 'hidden',
          )}
        >
          {phase === 'connecting'
            ? <LoaderCircle className="size-6 motion-safe:animate-spin" />
            : tunedIn
              ? <Square className="size-5 fill-current" strokeWidth={0} />
              : <Play className="size-6 translate-x-0.5 fill-current" strokeWidth={0} />}
        </span>
      </button>

      {dive && (
        /* The way back: the whole room is one button, under a lens that has
           the pointer's place. */
        <button
          type="button"
          autoFocus
          onClick={() => setDive(false)}
          className={cn(styles.leave, !calm && styles.follow, 'group absolute inset-0 z-20 border-0 bg-transparent p-0 outline-none')}
        >
          <span className={cn(styles.hint, 'absolute bottom-[calc(env(safe-area-inset-bottom)+1.5rem)] left-1/2 -translate-x-1/2 rounded-full bg-[color-mix(in_oklab,var(--bg)_82%,transparent)] px-4 py-1.5 text-xs text-ink group-focus-visible:opacity-100 group-focus-visible:ring-2 group-focus-visible:ring-[var(--accent)]')}>
            Press anywhere, or Esc, to come back
          </span>
        </button>
      )}

      <main
        inert={dive}
        className={cn(styles.below, styles.chrome, dive && styles.away, 'flex flex-col items-center gap-4 overflow-hidden px-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)]')}
      >
        <div className="flex w-full max-w-[520px] flex-col items-center gap-1 text-center">
          <h1 className="m-0 line-clamp-2 max-w-full text-xl leading-tight font-semibold tracking-tight text-balance">{title}</h1>
          {subtitle && <p className="m-0 max-w-full truncate text-sm text-ink/75">{subtitle}</p>}
          {onAir && (
            <p className="m-0 max-w-full truncate text-xs text-muted tabular-nums">
              <Elapsed startedAt={trackStartedAt} />
              {nowPlaying?.duration ? ` / ${fmtTime(nowPlaying.duration)}` : ''}
              {[...meta.facts, ...meta.moods].map(f => ` · ${f}`).join('')}
              {listenerCount != null ? ` · ${listenerCount} listening` : ''}
            </p>
          )}
        </div>

        <div className="mt-auto flex w-full max-w-[440px] flex-col gap-3">
          {(voice || upNext?.title) && !asking && (
            <div className={cn(styles.spare, 'flex flex-col gap-1 text-center text-sm')}>
              {voice && (
                <p className="m-0 line-clamp-2 text-ink/75 italic">
                  <span className="font-semibold text-ink not-italic">{voice.speaker ?? djName}:</span> “{voice.text}”
                </p>
              )}
              {upNext?.title && (
                <p className="m-0 truncate text-muted">
                  Up next: {upNext.title}{upNext.artist ? ` · ${upNext.artist}` : ''}
                </p>
              )}
            </div>
          )}

          {asking ? (
            <form
              className="flex flex-col gap-2 rounded-3xl border border-[var(--line)] bg-[color-mix(in_oklab,var(--bg)_82%,transparent)] p-3"
              onSubmit={e => { e.preventDefault(); void slip.send(); }}
              onKeyDown={e => { if (e.key === 'Escape') setAsking(false); }}
            >
              {slip.ack ? (
                <div className="flex items-center gap-3 px-1">
                  <p className="m-0 min-w-0 flex-1 text-sm">{slip.ack}</p>
                  {!slip.closed && (
                    <button type="button" onClick={slip.reset} className="v3-focus cursor-pointer text-sm font-semibold text-[var(--accent)]">
                      New request
                    </button>
                  )}
                  <button type="button" aria-label="Close" onClick={() => setAsking(false)} className="v3-focus grid size-8 cursor-pointer place-items-center rounded-full text-muted hover:text-ink">
                    <X className="size-4" />
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <input
                      ref={reqInputRef}
                      value={slip.text}
                      onChange={e => slip.setText(e.target.value)}
                      placeholder="Ask the DJ for a song or a mood"
                      aria-label="Your request"
                      className="v3-focus h-10 min-w-0 flex-1 rounded-full border border-[var(--line)] bg-[var(--field)] px-4 text-sm text-ink placeholder:text-muted"
                    />
                    <button type="button" aria-label="Close" onClick={() => setAsking(false)} className="v3-focus grid size-10 shrink-0 cursor-pointer place-items-center rounded-full text-muted hover:text-ink">
                      <X className="size-4" />
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      value={slip.name}
                      onChange={e => slip.setName(e.target.value)}
                      placeholder="Your name (optional)"
                      aria-label="Your name"
                      maxLength={REQUEST_NAME_MAX}
                      className="v3-focus h-10 min-w-0 flex-1 rounded-full border border-[var(--line)] bg-[var(--field)] px-4 text-sm text-ink placeholder:text-muted"
                    />
                    <button
                      type="submit"
                      aria-label="Send request"
                      disabled={slip.sending || !slip.text.trim()}
                      className="v3-focus grid size-10 shrink-0 cursor-pointer place-items-center rounded-full bg-[var(--accent)] text-[var(--on-accent)] disabled:cursor-default disabled:opacity-50"
                    >
                      <Send className="size-4" />
                    </button>
                  </div>
                </>
              )}
            </form>
          ) : (
            /* One row: mute and like share a body of glass, the volume runs
               between, and the request is the one tinted action. */
            <div className="flex items-center gap-3">
              <div
                role="toolbar"
                aria-label="Sound"
                data-glass-host=""
                className="flex shrink-0 rounded-full border border-[var(--line)] bg-[var(--field)]"
              >
                {glass && (
                  <GlassLayer material="clear" backdrop={ROOM} tint={0.25} swell={false} />
                )}
                {dock}
              </div>
              <div ref={volumeWheel} className={cn('min-w-0 flex-1', styles.volume)}>
                {ios ? (
                  // The page can't move the level there (#298): say what does.
                  <p className="m-0 flex items-center gap-2 text-xs text-muted">
                    <Volume2 className="size-4 shrink-0" aria-hidden="true" />
                    Use your device’s volume buttons
                  </p>
                ) : glass ? (
                  <RangeSlider
                    label="Volume"
                    showValue={false}
                    size="sm"
                    value={Math.round(volume * 100)}
                    onChange={v => setVolume(v / 100)}
                    color={accent}
                  />
                ) : (
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(volume * 100)}
                    onChange={e => setVolume(Number(e.target.value) / 100)}
                    aria-valuetext={`${Math.round(volume * 100)}%`}
                    aria-label="Volume"
                    className="h-11 w-full cursor-pointer accent-[var(--accent)]"
                  />
                )}
              </div>
              {glass ? (
                <GlassButton
                  size="lg"
                  material="tinted"
                  onClick={openRequest}
                  className="bg-[var(--accent)] text-[var(--on-accent)]"
                >
                  Request
                </GlassButton>
              ) : (
                <button
                  type="button"
                  onClick={openRequest}
                  className="v3-focus h-12 shrink-0 cursor-pointer rounded-full bg-[var(--accent)] px-6 font-semibold text-[var(--on-accent)]"
                >
                  Request
                </button>
              )}
            </div>
          )}
        </div>
      </main>
      {/* Screen readers hear the playing state from the lens's label. */}
      <span className="sr-only" aria-live="polite">{playing ? `Playing ${title}` : ''}</span>
    </div>
  );
}
