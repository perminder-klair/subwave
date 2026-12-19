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
// Lite mode stops all of it (hooks/useGlassOn.ts): the lens is a plain ring
// over the same porthole, the type stands still, and a Pi kiosk pays nothing
// for the engine. Geometry and the drift are in Glass.module.css.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useReducedMotion } from 'motion/react';
import { Heart, LoaderCircle, Play, Send, Square, Volume2, VolumeX, X } from 'lucide-react';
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
import { useClock } from '@/lib/hooks';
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
import { useRequestSlip, useTrackLike, useVolumeNudge } from '../sharedHooks';
import type { SkinProps } from '../types';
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
  const accent = useAccentRgb();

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

  useKeyboardShortcuts({
    space: handleTune,
    k: handleTune,
    arrowup: () => adjustVolume(0.05),
    arrowdown: () => adjustVolume(-0.05),
    m: toggleMute,
    r: openRequest,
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
    <div data-glass-room="" className={cn(styles.room, 'absolute inset-0 overflow-hidden bg-bg text-ink')}>
      <div className={styles.scene} aria-hidden="true">
        {scenePicture}
        <div className={styles.fog} />
        <div className={cn(styles.lensBox, styles.porthole)}>
          {scenePicture}
          <div className={styles.veil} />
        </div>
        <TypeRow key={`t:${wallTop}`} text={wallTop} bpm={bpm} moving={playing} className={styles.rowTitle ?? ''} />
        <TypeRow key={`a:${wallBottom}`} text={wallBottom} bpm={bpm} moving={playing} className={styles.rowArtist ?? ''} />
      </div>

      <header className="absolute inset-x-0 top-0 z-10 flex items-center gap-3 px-[max(1.25rem,env(safe-area-inset-left))] pt-[calc(env(safe-area-inset-top)+1rem)] text-sm">
        {glass ? (
          <GlassBadge className="shrink-0 bg-[var(--accent)] text-[var(--on-accent)]">
            {offline ? 'Off' : 'Live'}
          </GlassBadge>
        ) : (
          <span className="shrink-0 rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-xs font-semibold text-[var(--on-accent)]">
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
        <ThemeSwitcher />
      </header>

      {onAir && <ProgressRing startedAt={trackStartedAt} duration={nowPlaying?.duration} />}

      <button
        type="button"
        data-glass-host=""
        aria-label={tuneLabel}
        onClick={handleTune}
        className={cn(styles.lensBox, styles.lens, 'v3-focus group grid place-items-center')}
      >
        {glass && (
          <GlassLayer
            material="clear"
            backdrop={ROOM}
            tint={0}
            live={live}
            pulse={nowPlaying?.subsonic_id ?? ''}
            optics={LENS_OPTICS}
          />
        )}
        {/* The one mark on the glass. It steps back while the music plays, so
            the lens stays a window, and returns under the pointer or focus. */}
        <span
          className={cn(
            'grid size-16 place-items-center rounded-full bg-[color-mix(in_oklab,var(--bg)_82%,transparent)] text-ink shadow-lg transition-opacity duration-300',
            playing && 'opacity-45 group-hover:opacity-100 group-focus-visible:opacity-100',
          )}
        >
          {phase === 'connecting'
            ? <LoaderCircle className="size-6 motion-safe:animate-spin" />
            : tunedIn
              ? <Square className="size-5 fill-current" strokeWidth={0} />
              : <Play className="size-6 translate-x-0.5 fill-current" strokeWidth={0} />}
        </span>
      </button>

      <main className={cn(styles.below, 'flex flex-col items-center gap-4 overflow-hidden px-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)]')}>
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
              <div className="min-w-0 flex-1">
                {glass ? (
                  <RangeSlider
                    label=""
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
                    aria-label="Volume"
                    className="w-full accent-[var(--accent)]"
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
