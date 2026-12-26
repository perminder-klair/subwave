'use client';

// AXO — the player as a hi-fi stack drawn in pen at 30° isometric. The
// drawing is the interface (see AxoScene); the column beside it is a brushed
// plate in Unit SW-9's hardware carrying the facts a drawing can't, the
// now-playing card on display glass, and the dimmed glass before tune-in is
// the gate. Focus
// mode (desktop, F) folds the column away and hands the now-playing card to the
// open dust cover, lit as a screen (screen.ts lays it out), which plays a song's
// timed lyrics along with it (lidLyrics.ts).
// Desktop and mobile are two trees switched by CSS rather than a JS media
// query, so SSR paints the right one first. Each tree has a drawing of its own
// (a portrait tablet's mobile tree draws the desk scene), but once hydrated
// only the one on screen stays mounted: each is some 450 SVG nodes and a
// loop, and the skin re-renders every second.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Captions, CaptionsOff, PanelLeftClose, PanelLeftOpen, Play, X } from 'lucide-react';
import styles from './Axo.module.css';
import AxoScene, { type AxoSceneProps } from './AxoScene';
import type { LidScreenInfo } from './screen';
import {
  usePlayerActions,
  usePlayerAudio,
  usePlayerFeed,
} from '@/components/player/PlayerCore';
import { useTuneInGate } from '@/components/player/useTuneInGate';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCoverSrc } from '@/hooks/useCoverSrc';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import { useElapsed } from '@/hooks/useElapsed';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { cn } from '@/lib/cn';
import { fmtTime, normalizeStationLocale } from '@/lib/format';
import { REQUEST_NAME_MAX } from '@/lib/schemas.generated';
import {
  contextLine,
  entryTime,
  isPowered,
  lastVoiceLine,
  listenPhase,
  listenerCountOf,
  progressRatio,
  stationIdentity,
  trackMeta,
  tuningStatus,
  turnClock,
} from '../shared';
import { CAP_CENTRE, CAP_CENTRE_16 } from '../capCentre';
import {
  useDjOnAir,
  useRequestSlip,
  useSkinCalm,
  useTrackLike,
  useVolumeNudge,
  type RequestSlip,
} from '../sharedHooks';
import { syncedLyricsReady, useLyricsPreference, useTrackLyrics } from '../lyrics';
import LyricsSettings, { usePopoverDismiss } from '../LyricsSettings';
import type { SkinProps } from '../types';

const OFFLINE_COPY = 'Nothing is on the stream right now. Power is disabled until the station comes back.';

/** Focus mode is a listener's own preference, remembered per browser. */
const FOCUS_KEY = 'subwave:axo-focus';

/** Clip a label to the width of the window it's printed in. */
function fit(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function counterOf(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Which drawing the viewport shows, by the breakpoints the trees below are
 *  switched on: the desktop tree from lg, a portrait tablet's desk scene from
 *  sm, the phone's scene otherwise. */
type Layout = 'desk' | 'tablet' | 'mobile';
const DESK_QUERY = '(min-width: 64rem)';
const TABLET_QUERY = '(min-width: 40rem) and (orientation: portrait)';

function subscribeLayout(onChange: () => void): () => void {
  const lists = [DESK_QUERY, TABLET_QUERY].map(q => window.matchMedia(q));
  for (const l of lists) l.addEventListener('change', onChange);
  return () => { for (const l of lists) l.removeEventListener('change', onChange); };
}

function layoutNow(): Layout {
  if (window.matchMedia(DESK_QUERY).matches) return 'desk';
  return window.matchMedia(TABLET_QUERY).matches ? 'tablet' : 'mobile';
}

/** Null through SSR and hydration, so all three drawings hydrate as the
 *  server printed them; the one on screen after that. */
function useLayout(): Layout | null {
  return useSyncExternalStore(subscribeLayout, layoutNow, () => null);
}

export default function AxoSkin(_props: SkinProps) {
  const {
    nowPlaying, context, dj, activeShow, listeners, state, session,
    trackStartedAt, timezone, locale,
  } = usePlayerFeed();
  const { tunedIn, status, volume, muted, offline, signal, audioRef } = usePlayerAudio();
  const { toggleMute, setVolume } = usePlayerActions();
  const { showTuneIn, showOverlay, tuneInFromOverlay, handleTune } = useTuneInGate();

  const elapsed = useElapsed(trackStartedAt);
  const ratio = progressRatio(elapsed, nowPlaying?.duration);
  const listenerCount = listenerCountOf(listeners);
  const { stationName, djName, showName } = stationIdentity(dj, activeShow, context);
  const meta = trackMeta(nowPlaying);
  const voice = lastVoiceLine(session.messages);
  const onMic = useDjOnAir();
  const upNext = (state.upcoming ?? []).slice(0, 2);
  const history = (state.history ?? []).slice(0, 3);
  const stationLocale = normalizeStationLocale(locale);

  const phase = listenPhase({ offline, tunedIn, status });
  const live = phase === 'live';
  const powered = isPowered(phase);
  const talk = live && onMic && !!voice;
  const calm = useSkinCalm();
  const cover = useCoverSrc(offline ? null : nowPlaying?.subsonic_id);

  const title = offline ? '— off air —' : (nowPlaying?.title ?? 'Scanning the dial…');
  const artist = offline ? '' : (nowPlaying?.artist ?? '');
  const eyebrow = phase === 'standby'
    ? 'standby · press power to listen'
    : phase === 'connecting'
      ? 'tuning in…'
      : muted
        ? 'now playing — muted'
        : 'now playing — side a';
  const statusText = tuningStatus(phase, muted);
  // The display scrolls a line too long for its window, so this only caps it.
  const lcd = fit(
    offline
      ? 'OFF AIR · NO SIGNAL'
      : phase === 'standby'
        ? 'STANDBY · PRESS POWER'
        : phase === 'connecting'
          ? 'TUNING IN…'
          : [title, artist].filter(Boolean).join(' — ').toUpperCase(),
    64,
  );

  const adjustVolume = useVolumeNudge();
  const like = useTrackLike();

  const [reqOpen, setReqOpen] = useState(false);
  const slip = useRequestSlip({
    sent: `On tape. ${djName} will play it back.`,
    refused: 'The booth waved this one off.',
    failed: 'The tape jammed — the booth line is down. Try again in a moment.',
  });
  const closeReq = () => { setReqOpen(false); slip.reset(); };

  // Focus mode (desktop): the column folds away and the dust cover becomes a
  // screen carrying its facts. Hydrated in an effect to avoid an SSR mismatch;
  // `focusMoved` holds the column's glide back until the listener toggles, so
  // a remembered focus mode doesn't animate shut on every load.
  const [focus, setFocus] = useState(false);
  const [focusMoved, setFocusMoved] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem(FOCUS_KEY) === '1') setFocus(true);
    } catch {}
  }, []);
  const toggleFocus = () => {
    setFocusMoved(true);
    setLyricsOpen(false);
    setFocus(v => {
      const next = !v;
      try { localStorage.setItem(FOCUS_KEY, next ? '1' : '0'); } catch {}
      return next;
    });
  };

  // Lyrics live on the cover's screen, so the station is asked only while it
  // is up. L shows or hides them; the header's button opens their settings.
  const layout = useLayout();
  // Focus mode is drawn on the desktop tree alone. Off it, F would save a mode
  // nobody can see, and Escape would spend itself undoing one.
  const desk = layout === 'desk';
  const lyricsOn = state.lyrics?.enabled === true && focus && desk;
  const lyricsPref = useLyricsPreference();
  const showLyrics = lyricsOn && lyricsPref.shown && !offline;
  const lyricsTrack = useTrackLyrics(showLyrics ? nowPlaying?.subsonic_id : null);
  const lyricsButtonRef = useRef<HTMLButtonElement | null>(null);
  const lyricsPopoverRef = useRef<HTMLDivElement | null>(null);
  const closeLyrics = useCallback(() => setLyricsOpen(false), []);
  usePopoverDismiss(lyricsOpen, closeLyrics, lyricsPopoverRef, lyricsButtonRef);
  const song = useMemo(
    () => (focus ? { track: lyricsTrack, startedAt: trackStartedAt, sing: live && !talk } : null),
    [focus, lyricsTrack, trackStartedAt, live, talk],
  );

  useKeyboardShortcuts({
    space: handleTune,
    k: handleTune,
    arrowup: () => adjustVolume(0.05),
    arrowdown: () => adjustVolume(-0.05),
    m: toggleMute,
    r: () => { if (!showTuneIn) setReqOpen(true); },
    f: desk ? toggleFocus : undefined,
    ...(lyricsOn ? { l: () => void lyricsPref.toggle() } : {}),
    // Only while the card is up or focus is on, so Escape still reaches
    // menus otherwise. The card closes first.
    escape: reqOpen ? closeReq : desk && focus ? toggleFocus : undefined,
  });

  const shows = (l: Layout) => layout == null || layout === l;

  // The scene is memoised, so all it's handed must hold still between ticks.
  // The tune-in gate's handlers are new every render, so it gets fixed ones
  // that call the latest.
  const gate = useRef({ tuneInFromOverlay, handleTune });
  gate.current = { tuneInFromOverlay, handleTune };
  const onGateTap = useCallback(() => gate.current.tuneInFromOverlay(), []);
  const onPower = useCallback(() => gate.current.handleTune(), []);
  const onRequest = useCallback(() => setReqOpen(true), []);
  const likeTrack = like.like;
  const onLike = useCallback(() => void likeTrack(), [likeTrack]);
  const likeState = useMemo(
    () => ({ available: like.available, liked: like.liked, count: like.count, pending: like.pending }),
    [like.available, like.liked, like.count, like.pending],
  );

  const scene: Omit<AxoSceneProps, 'variant'> = {
    phase,
    talk,
    muted,
    volume,
    ratio,
    counter: live ? counterOf(elapsed) : '--:--',
    duration: nowPlaying?.duration ? fmtTime(nowPlaying.duration) : 'LIVE',
    lcd,
    tapeLabel: fit((artist || stationName).toUpperCase(), 22),
    djName,
    bpm: typeof nowPlaying?.bpm === 'number' ? nowPlaying.bpm : null,
    songId: nowPlaying?.subsonic_id ?? null,
    cover,
    calm,
    audioRef,
    like: likeState,
    gateTap: showOverlay && !offline,
    onGateTap,
    onPower,
    onMute: toggleMute,
    onVolume: setVolume,
    onRequest,
    onLike,
  };

  // The column's facts, worded for the cover's screen.
  const next = upNext[0];
  const screen: LidScreenInfo | null = focus
    ? {
        eyebrow: talk ? `on air — ${djName}` : offline ? 'off air · no signal' : eyebrow,
        onAir: talk,
        title,
        artist,
        detail: offline ? '' : [nowPlaying?.album, nowPlaying?.year].filter(Boolean).join(' · '),
        elapsed: offline ? '--:--' : fmtTime(elapsed),
        duration: nowPlaying?.duration && !offline ? fmtTime(nowPlaying.duration) : 'live',
        ratio: offline ? null : ratio,
        foot: offline
          ? null
          : talk && voice
            ? { kind: 'quote', text: voice.text }
            : next
              ? { kind: 'next', text: [next.title ?? '—', next.artist].filter(Boolean).join(' — ') }
              : null,
      }
    : null;

  const progress = (size: 'lg' | 'sm') => (
    <Progress size={size} elapsed={elapsed} ratio={ratio} duration={nowPlaying?.duration} />
  );

  const eyebrowEl = offline ? (
    <span className="font-mono text-[10px] font-bold tracking-[0.24em] text-muted uppercase">off air</span>
  ) : (
    <span className="font-mono text-[10px] font-bold tracking-[0.24em] text-[var(--accent)] uppercase">{eyebrow}</span>
  );


  const onAirTag = (
    <span className="flex items-center gap-2 font-mono text-[10px] font-bold tracking-[0.18em] text-[var(--accent)] uppercase">
      <span className={cn('size-[7px] rounded-full', styles.ledOn, styles.pulse)} />
      on air — {djName}
    </span>
  );

  const statusBar = (pad: string) => (
    <div className={cn('flex flex-none items-center gap-4 border-t border-ink bg-field font-mono text-[10px] tracking-[0.16em] uppercase', pad)}>
      <span className={cn('flex items-center gap-2 font-bold whitespace-nowrap', powered ? 'text-[var(--accent)]' : 'text-muted')}>
        <span className={cn('size-2 rounded-full', powered ? styles.ledOn : styles.ledOff)} />
        {statusText}
      </span>
      {listenerCount != null && (
        <span className="flex items-center gap-1.5 text-muted sm:border-l sm:border-soft-border sm:pl-4">
          <svg viewBox="0 0 24 24" className="size-3.5 fill-none stroke-current" strokeWidth={2} aria-hidden="true">
            <path d="M4 14v-2a8 8 0 0 1 16 0v2" strokeLinecap="round" />
            <rect x="2.5" y="13" width="4" height="7.5" rx="1.5" />
            <rect x="17.5" y="13" width="4" height="7.5" rx="1.5" />
          </svg>
          {listenerCount}
          <span className="sr-only">listening</span>
        </span>
      )}
      {live && signal.latencyMs != null && (
        <span className="hidden whitespace-nowrap text-muted lg:inline">sig {signal.latencyMs} ms · {signal.quality}</span>
      )}
      <span className="ml-auto whitespace-nowrap text-muted">{muted ? 'muted' : `vol ${Math.round(volume * 100)}`}</span>
    </div>
  );

  return (
    <div className="absolute inset-0 overflow-hidden bg-bg font-sans text-ink">
      {/* ── Desktop ─────────────────────────────────────────────── */}
      <div className="absolute inset-0 hidden flex-col lg:flex">
        <div className="flex flex-none items-center justify-between gap-6 border-b border-ink px-8 py-1.5">
          <div className="flex min-w-0 items-baseline gap-3.5">
            <span className="font-display text-[22px] font-extrabold tracking-[0.02em]">{stationName.toUpperCase()}</span>
            <span className="font-mono text-[10px] tracking-[0.24em] whitespace-nowrap text-muted uppercase">axo-1 · hi-fi stack</span>
          </div>
          {/* One baseline for the run; the icons sit on its cap centre. */}
          <div className="flex shrink-0 items-baseline gap-3 font-mono text-[11px]">
            <div className="flex items-baseline gap-3 tracking-[0.16em] uppercase">
              {showName && (
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <Play className={cn('size-2.5 flex-none fill-current', CAP_CENTRE)} />
                  <span className="max-w-[18vw] truncate">{showName}</span>
                </span>
              )}
              <span className="whitespace-nowrap text-[var(--accent)]">with {djName}</span>
              {contextLine(context) && (
                <span className="max-w-[22vw] truncate border-l border-soft-border pl-3 text-muted">{contextLine(context)}</span>
              )}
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
              aria-pressed={focus}
              aria-label="Focus mode"
              title={focus ? 'Show the column (F)' : 'Focus — fold the column away (F)'}
              className={cn(
                'v3-focus inline-flex shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 leading-none',
                CAP_CENTRE_16,
                focus ? 'text-[var(--accent)]' : 'text-muted hover:text-ink',
              )}
            >
              {focus
                ? <PanelLeftOpen className="size-4" aria-hidden="true" />
                : <PanelLeftClose className="size-4" aria-hidden="true" />}
            </button>
            <ThemeSwitcher className={CAP_CENTRE_16} />
          </div>
        </div>

        <div className="flex min-h-0 flex-1">
          <div
            className={cn(
              'flex-none overflow-hidden border-r border-ink',
              styles.plate,
              styles.side,
              focus && styles.sideFocus,
              focusMoved && styles.sideMoves,
            )}
          >
            {/* A short window can't hold every bay, so the plate scrolls. A
                browser makes a scrolling box a tab stop by itself; folded away
                it is still here for a screen reader, but must not be one. */}
            <div
              tabIndex={focus ? -1 : undefined}
              role="group"
              aria-label="Now playing, booth and queue"
              className={cn(
                'v3-focus flex h-full w-[clamp(380px,32vw,460px)] flex-col gap-[26px] overflow-x-hidden overflow-y-auto overscroll-contain px-6 pt-8 pb-6',
                styles.sideScroll,
              )}
            >
              <div className={cn(styles.bay, styles.glassBay, !powered && styles.dimGlass, 'flex flex-none flex-col gap-2.5 px-5 pt-6 pb-5')}>
                <span className={styles.legend}>Display</span>
                {eyebrowEl}
                <div className={cn(styles.dotTitle, 'line-clamp-3 text-[clamp(30px,2.9vw,42px)] leading-[1.08] text-balance')}>
                  {title}
                </div>
                {offline ? (
                  <span className="text-[15px] leading-relaxed text-pretty text-muted">{OFFLINE_COPY}</span>
                ) : (
                  <>
                    {artist && <span className="truncate font-mono text-[14px] tracking-[0.14em] uppercase">{artist}</span>}
                    {(nowPlaying?.album || nowPlaying?.year) && (
                      <span className="truncate font-mono text-[11px] tracking-[0.12em] text-muted uppercase">
                        {[nowPlaying.album, nowPlaying.year].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    {(meta.facts.length > 0 || meta.moods.length > 0) && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {meta.facts.map(f => <Badge key={f} variant="ink" className="whitespace-nowrap">{f}</Badge>)}
                        {meta.moods.map(m => <Badge key={m} variant="accent" className="whitespace-nowrap">{m}</Badge>)}
                      </div>
                    )}
                    {progress('lg')}
                  </>
                )}
              </div>

              {!offline && (
                <>
                  {voice && (
                    <div className={cn(styles.bay, 'flex flex-none flex-col gap-2.5 px-4 pt-5 pb-4')}>
                      <span className={styles.legend}>Booth</span>
                      {talk ? (
                        <>
                          {onAirTag}
                          <span className="line-clamp-5 font-display text-[22px] leading-[1.35] font-medium text-pretty italic">
                            “{voice.text}”
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="font-mono text-[10px] font-bold tracking-[0.18em] text-muted uppercase">
                            last on air · {turnClock(voice.t, timezone, stationLocale)} — {djName}
                          </span>
                          <span className="line-clamp-4 font-display text-[17px] leading-[1.45] font-medium text-pretty italic">
                            “{voice.text}”
                          </span>
                        </>
                      )}
                    </div>
                  )}
                  <div className={cn(styles.bay, 'flex flex-none flex-col pt-2.5')}>
                    <span className={styles.legend}>Next on the stack</span>
                    {upNext.length > 0 ? (
                      upNext.map((t, i) => (
                        <div
                          key={`${t.title ?? i}-${i}`}
                          className={cn('flex items-center gap-3 px-3.5 py-2.5', i < upNext.length - 1 && 'border-b border-soft-border')}
                        >
                          <span className={cn('font-mono text-[9px] tracking-[0.18em]', i === 0 ? 'text-[var(--accent)]' : 'text-muted')}>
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
                        nothing cued — {djName} picks at the run-out
                      </div>
                    )}
                  </div>
                </>
              )}

              {!talk && history.length > 0 && (
                <div className={cn(styles.bay, 'flex w-full flex-none flex-col gap-0.5 px-3.5 pt-4 pb-1.5')}>
                  <span className={styles.legend}>Recently spun</span>
                  {history.map((h, i) => (
                    <div
                      key={`${entryTime(h) ?? ''}-${h.title ?? i}`}
                      className="flex gap-3 border-b border-soft-border py-[5px] text-[13px] last:border-b-0"
                    >
                      <span className="pt-0.5 font-mono text-[10px] text-muted tabular-nums">
                        {turnClock(entryTime(h), timezone, stationLocale)}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        <b>{h.title ?? '—'}</b>
                        {h.artist && <> — {h.artist}</>}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className={cn('relative min-w-0 flex-1', styles.gridDesk)}>
            <span className="absolute top-5 left-6 font-mono text-[9px] tracking-[0.24em] whitespace-nowrap text-muted uppercase">
              receiver · tape deck · turntable — 30° iso
            </span>
            <div className="absolute inset-x-4 top-9 bottom-3">
              {shows('desk') && <AxoScene variant="desk" {...scene} screen={screen} song={song} />}
            </div>
            {reqOpen && (
              <div className="absolute right-6 bottom-6 flex w-[360px] flex-col border border-ink bg-bg shadow-drawer">
                <RequestCard slip={slip} onClose={closeReq} layout="desk" />
              </div>
            )}
          </div>
        </div>

        {statusBar('px-6 py-3')}

        {lyricsOn && lyricsOpen && (
          <div
            ref={lyricsPopoverRef}
            role="dialog"
            aria-label="Lyrics settings"
            className="absolute top-14 right-6 z-30 w-[340px] border border-ink bg-bg p-4 shadow-drawer"
          >
            <LyricsSettings shown={lyricsPref.shown} onToggle={lyricsPref.toggle} track={lyricsTrack} timedOnly />
          </div>
        )}
        {/* The drawing is hidden from a screen reader, so the words on its
            screen are here to be read. */}
        {showLyrics && syncedLyricsReady(lyricsTrack) && (
          <section aria-label="Lyrics" className="sr-only">
            {lyricsTrack.lyrics?.lines.map((line, i) => line.text.trim() && <p key={i}>{line.text}</p>)}
          </section>
        )}
      </div>

      {/* ── Mobile ──────────────────────────────────────────────── */}
      <div className="absolute inset-0 flex flex-col lg:hidden">
        <div className="flex flex-none items-center gap-3 border-b border-ink py-1 pr-2 pl-4">
          <span className="max-w-[60%] flex-none truncate font-display text-[18px] font-extrabold tracking-[0.02em]">
            {stationName.toUpperCase()}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-[10px] tracking-[0.16em] text-muted uppercase">
            {showName && <><Play className="inline size-2 fill-current align-[calc(0.5cap-4px)]" /> {showName} · </>}
            <span className="text-[var(--accent)]">with {djName}</span>
          </span>
          <ThemeSwitcher />
        </div>

        {/* The drawing takes every pixel the facts don't need, and frames
            the whole stack. A portrait tablet draws the desk scene, with its
            notes. A phone turned sideways puts the drawing beside the facts
            instead, where stacking would shrink it to a few pixels. */}
        <div className="flex min-h-0 flex-1 flex-col landscape:flex-row">
          <div
            className={cn(
              'relative min-h-0 w-full flex-1 border-b border-ink',
              'landscape:w-[52%] landscape:flex-none landscape:border-r landscape:border-b-0',
              styles.gridMob,
            )}
          >
            <div className="absolute inset-x-0 inset-y-1.5 sm:portrait:hidden">
              {shows('mobile') && <AxoScene variant="mobile" {...scene} />}
            </div>
            <div className="absolute inset-x-4 inset-y-3 hidden sm:portrait:block">
              {shows('tablet') && <AxoScene variant="desk" {...scene} />}
            </div>
          </div>

          {/* Rows never shrink: squeezed, a clamped title collapses to
              nothing. The column clips at the bottom instead. */}
          <div className={cn(styles.plate, 'flex flex-none flex-col gap-2 overflow-hidden px-3 py-2.5 *:shrink-0 sm:portrait:px-6 sm:portrait:pb-4 landscape:min-w-0 landscape:flex-1 landscape:justify-center')}>
            <div className={cn(styles.bay, styles.glassBay, !powered && styles.dimGlass, 'flex flex-col gap-1.5 px-3.5 py-2.5')}>
              {eyebrowEl}
              <div className={cn(styles.dotTitle, 'line-clamp-1 text-[22px] leading-[1.15] landscape:line-clamp-2')}>
                {title}
              </div>
              {offline ? (
                <span className="line-clamp-2 text-[13px] leading-snug text-muted">{OFFLINE_COPY}</span>
              ) : (
                <>
                  {artist && (
                    <span className="truncate font-mono text-[11px] tracking-[0.14em] uppercase">
                      {artist}
                      {nowPlaying?.year && <span className="text-muted"> · {nowPlaying.year}</span>}
                    </span>
                  )}
                  {progress('sm')}
                </>
              )}
            </div>
            {talk && voice && (
              <div className="flex flex-col gap-1 px-1">
                {onAirTag}
                <span className="line-clamp-2 font-display text-[14px] leading-[1.35] font-medium italic">
                  “{voice.text}”
                </span>
              </div>
            )}
            {!talk && !offline && upNext[0] && (
              <div className="flex items-center gap-3 px-1">
                <span className="font-mono text-[9px] tracking-[0.18em] text-[var(--accent)]">CUED</span>
                <div className="min-w-0 flex-1 truncate text-[13px]">
                  <b>{upNext[0].title ?? '—'}</b>
                  {upNext[0].artist && <> — {upNext[0].artist}</>}
                </div>
              </div>
            )}
          </div>
        </div>

        {statusBar('px-4 py-2')}

        {reqOpen && (
          <div className="absolute inset-x-0 bottom-0 z-10 flex flex-col border-t border-ink bg-bg shadow-drawer">
            <RequestCard slip={slip} onClose={closeReq} layout="mobile" />
          </div>
        )}
      </div>
    </div>
  );
}

/** On the glass: a lit fill, and a cream mark where the song has got to. The
 *  track carries --pf itself: on the skin's root, its change every second
 *  restyled every node of the drawing too. */
function Progress({ size, elapsed, ratio, duration }: {
  size: 'lg' | 'sm';
  elapsed: number;
  ratio: number | null;
  duration: number | undefined;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  useDynamicStyle(trackRef, { '--pf': ratio ?? 0 });
  return (
    <div className={cn('flex items-center', size === 'lg' ? 'gap-3 pt-1.5' : 'gap-2.5')}>
      <span className={cn('font-mono font-bold tabular-nums', size === 'lg' ? 'text-[13px]' : 'text-[12px]')}>
        {fmtTime(elapsed)}
      </span>
      <div ref={trackRef} className={cn('relative h-[5px] flex-1', styles.progTrack)}>
        <div className={cn('absolute inset-y-0 left-0', styles.progFill, ratio == null && 'w-full opacity-40')} />
        {ratio != null && <div className={cn('absolute -top-[4px] h-[13px] w-[3px]', styles.progMark, styles.progHead)} />}
      </div>
      <span className={cn('font-mono text-muted tabular-nums', size === 'lg' ? 'text-[13px]' : 'text-[12px]')}>
        {duration ? fmtTime(duration) : 'live'}
      </span>
    </div>
  );
}

/** The REC key's card: compose, send, then the booth's answer. */
function RequestCard({
  slip,
  onClose,
  layout,
}: {
  slip: RequestSlip;
  onClose: () => void;
  layout: 'desk' | 'mobile';
}) {
  const mob = layout === 'mobile';
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    // Only the visible tree's card takes focus; the hidden one has no box.
    const el = inputRef.current;
    if (el && el.offsetParent !== null) el.focus();
  }, []);

  return (
    <>
      <div className={cn('flex items-center justify-between border-b border-ink', mob ? 'py-1.5 pr-0.5 pl-4' : 'px-3.5 py-2.5')}>
        <span className="flex items-center gap-2 font-mono text-[10px] font-bold tracking-[0.22em] uppercase">
          <span className="size-[7px] rounded-full bg-[var(--accent)]" />
          rec · ask the dj
        </span>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className={cn(
            'v3-focus cursor-pointer border-0 bg-transparent p-0 leading-none text-muted hover:text-ink',
            mob && 'flex h-9 w-11 items-center justify-center',
          )}
        >
          <X className={mob ? 'size-5' : 'size-4'} />
        </button>
      </div>
      {slip.ack ? (
        <div className={cn('flex flex-col gap-2.5', mob ? 'px-4 pt-3.5 pb-5' : 'p-3.5')}>
          <span className="font-display text-[16px] leading-normal italic">{slip.ack}</span>
          {!slip.closed && (
            <button
              type="button"
              onClick={slip.reset}
              className={cn(
                'v3-focus cursor-pointer self-start border-0 bg-transparent p-0 font-mono text-[10px] font-bold tracking-[0.14em] text-muted uppercase hover:text-ink',
                mob && 'min-h-11',
              )}
            >
              another
            </button>
          )}
        </div>
      ) : (
        <form
          className={cn('flex flex-col gap-2.5', mob ? 'px-4 pt-3.5 pb-5' : 'p-3.5')}
          onSubmit={e => { e.preventDefault(); void slip.send(); }}
          onKeyDown={e => { if (e.key === 'Escape') onClose(); }}
        >
          <Input
            ref={inputRef}
            value={slip.text}
            onChange={e => slip.setText(e.target.value)}
            placeholder="a song, an artist, a feeling…"
            aria-label="Your request"
            className={mob ? 'h-11' : undefined}
          />
          <Input
            value={slip.name}
            onChange={e => slip.setName(e.target.value)}
            placeholder="your name (optional)"
            aria-label="Your name"
            maxLength={REQUEST_NAME_MAX}
            className={mob ? 'h-11' : undefined}
          />
          <div className={cn('flex gap-2 pt-1', mob ? 'flex-col' : 'justify-end')}>
            {!mob && (
              <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            )}
            <Button
              type="submit"
              variant="accent"
              disabled={slip.sending || !slip.text.trim()}
              className={mob ? 'h-11 w-full' : undefined}
            >
              {slip.sending ? 'Recording…' : 'Record request'}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
