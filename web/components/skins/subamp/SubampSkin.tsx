'use client';

// The inline play button provides the browser audio-unblock gesture.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { ArrowUpRight, ChevronDown, ChevronUp, Heart, Play, Square, X } from 'lucide-react';
import styles from './Subamp.module.css';
import Analyzer from './Analyzer';
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import {
  usePlayerActions,
  usePlayerAudio,
  usePlayerFeed,
} from '@/components/player/PlayerCore';
import { useTuneInGate } from '@/components/player/useTuneInGate';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useCoverColors } from '@/hooks/useCoverColors';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import { useElapsed } from '@/hooks/useElapsed';
import { useClock } from '@/lib/hooks';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import { cn } from '@/lib/cn';
import { REQUEST_NAME_MAX } from '@/lib/schemas.generated';
import { fmtTime, normalizeStationLocale, type StationLocale } from '@/lib/format';
import { useStationClient } from '@/lib/stationClient';
import type { StationContext } from '@/lib/types';
import {
  boothLines,
  contextLine,
  entryTime,
  listenerCountOf,
  stationIdentity,
  trackMeta,
  turnClock,
} from '../shared';
import { useRequestSlip, useSkinMotion, useTrackLike, useVolumeNudge } from '../sharedHooks';
import type { SkinProps } from '../types';

/* Opacity only, so MotionConfig's reducedMotion="user" won't touch it (it drops
   transforms and preserves opacity); this skin checks useReducedMotion itself. */
const LATCH = { opacity: [1, 0.25, 1, 0.4, 1] };
const LATCH_TRANSITION = { duration: 0.18, times: [0, 0.2, 0.45, 0.7, 1] };
const STEADY = { opacity: 1 };
const ART_FLASH = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.09 },
};
/* Lite: mount at rest; a zero-duration transition still paints `initial` for a
   frame, flashing an empty art panel on every change. */
const ART_CUT = {
  initial: false,
  animate: { opacity: 1 },
  // Nothing on the way out either: a fade-to-zero is still an animation.
  exit: {},
  transition: { duration: 0 },
};

/* The clock and the elapsed time each tick once a second, on two unaligned
   timers, so each lives in the leaf that shows it: at the skin root they
   re-rendered the whole deck, both 24-row panes included, twice a second (see
   useElapsed). */

function Elapsed({ startedAt }: { startedAt: number | null }) {
  return fmtTime(useElapsed(startedAt));
}

function ClockLine({ timezone, locale, context }: {
  timezone: string | null;
  locale: StationLocale;
  context: StationContext | null;
}) {
  const clock = useClock();
  return [clock ? turnClock(clock.getTime(), timezone, locale) : '', contextLine(context)]
    .filter(Boolean).join(' · ');
}

function Grip() {
  return (
    <span
      className="h-1.5 min-w-4 flex-1 bg-[repeating-linear-gradient(90deg,var(--soft-border)_0_2px,transparent_2px_5px)]"
      aria-hidden="true"
    />
  );
}

function Window({ title, children, className }: { title: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(true);
  return (
    <div className={cn('bg-bg', styles.plate, className)}>
      <div
        onDoubleClick={() => setOpen(o => !o)}
        className={cn('flex shrink-0 items-center gap-2.5 px-2.5 py-1 select-none', styles.titlebar)}
      >
        <Grip />
        <span className="truncate text-[9px] font-bold tracking-[0.24em] uppercase">{title}</span>
        <Grip />
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          aria-label={open ? 'Roll window up' : 'Roll window down'}
          className="v3-focus cursor-pointer border border-[var(--line)] bg-transparent px-0.5 py-px text-muted hover:text-ink"
        >
          {open ? <ChevronUp className="size-2.5" strokeWidth={3} /> : <ChevronDown className="size-2.5" strokeWidth={3} />}
        </button>
        <span className="border border-[var(--line)] px-0.5 py-px text-muted opacity-60" aria-hidden="true">
          <X className="size-2.5" strokeWidth={3} />
        </span>
      </div>
      {open && children}
    </div>
  );
}

export default function SubampSkin(_props: SkinProps) {
  const client = useStationClient();
  const {
    nowPlaying, context, dj, activeShow, listeners, state, session,
    trackStartedAt, timezone, locale,
  } = usePlayerFeed();
  const { audioRef, tunedIn, status, volume, muted, offline, signal } = usePlayerAudio();
  const { toggleMute, setVolume } = usePlayerActions();
  const { showTuneIn, tuneInFromOverlay, handleTune } = useTuneInGate();

  const stationLocale = normalizeStationLocale(locale);
  const listenerCount = listenerCountOf(listeners);
  const { stationName, djName, showName } = stationIdentity(dj, activeShow, context);
  const meta = trackMeta(nowPlaying);
  const booth = boothLines(session.messages, 24);
  const upNext = state.upcoming?.[0];
  const history = (state.history ?? []).slice(0, 24).reverse(); // oldest first
  const playing = tunedIn && status === 'playing' && !offline;

  const adjustVolume = useVolumeNudge();
  const like = useTrackLike();

  // Null art resolves the tint to transparent, so off-air/no-art degrades to
  // the plain desk.
  const coverSrc = nowPlaying?.subsonic_id ? client.coverUrl(nowPlaying.subsonic_id) : null;
  const coverColors = useCoverColors(coverSrc);
  const deskRef = useRef<HTMLDivElement | null>(null);
  useDynamicStyle(deskRef, { '--sw-amp-tint': coverColors.vibrant });

  const slip = useRequestSlip({
    sent: 'request received — the DJ is on it.',
    refused: 'request refused.',
    failed: 'network error — request not sent.',
  });
  const reqInputRef = useRef<HTMLInputElement | null>(null);

  useKeyboardShortcuts({
    space: handleTune,
    k: handleTune,
    arrowup: () => adjustVolume(0.05),
    arrowdown: () => adjustVolume(-0.05),
    m: toggleMute,
    r: () => reqInputRef.current?.focus(),
  });

  // Keyed so a track change restarts the scroll from the left.
  const marqueeText = offline
    ? `OFF AIR ▪ ${stationName} ▪ THE STREAM WILL BE BACK ▪▸ `
    : showTuneIn
      ? `PRESS PLAY TO TUNE IN ▪ ${stationName} ▪ ONE LIVE STREAM ▪▸ `
      : [
          [nowPlaying?.title, nowPlaying?.artist].filter(Boolean).join(' — '),
          [nowPlaying?.album, nowPlaying?.year].filter(Boolean).join(' · '),
          stationName,
          showName ? `${showName} WITH ${djName}` : `WITH ${djName}`,
        ].filter(Boolean).join(' ▪ ').toUpperCase() + ' ▪▸ ';

  const digits = showTuneIn || offline ? '--:--' : <Elapsed startedAt={trackStartedAt} />;

  // The latch fires on every keyed-plate remount, including first paint;
  // suppress that one so tuning in doesn't blink.
  const painted = useRef(false);
  useEffect(() => { painted.current = true; }, []);
  // Lite mode's CSS kill can't reach motion and reduced motion can't reach an
  // opacity-only animation, so both are asked here, unconditionally: combining
  // them with && would make the second a conditional hook call.
  const mayAnimate = useSkinMotion();
  const reduced = useReducedMotion();
  const latching = mayAnimate && !reduced;
  const latch = latching && painted.current ? LATCH : STEADY;
  const artSwap = latching ? ART_FLASH : ART_CUT;

  return (
    <div className={cn('absolute inset-0 overflow-hidden font-mono text-ink lg:overflow-y-auto', styles.shell)}>
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(70%_70%_at_50%_42%,color-mix(in_oklab,var(--accent)_12%,transparent),transparent)]"
        aria-hidden="true"
      />
      <div
        ref={deskRef}
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(70%_60%_at_50%_38%,color-mix(in_oklab,var(--sw-amp-tint,transparent)_18%,transparent),transparent)]"
        aria-hidden="true"
      />

      <div className="absolute top-7 left-9 hidden text-[10px] tracking-[0.24em] text-muted uppercase lg:block">
        {stationName} — {showName ? `${showName} with ${djName}` : `with ${djName}`}
      </div>
      {/* Baseline-aligned so the palette sits on the run's cap centre (see
          CAP_CENTRE_16); the run only shows from lg, so the nudge starts there. */}
      <div className="absolute top-3 right-3 z-10 flex items-baseline gap-3 text-[10px] lg:top-7 lg:right-9">
        <span className="hidden tracking-[0.24em] text-muted uppercase lg:inline">
          <ClockLine timezone={timezone} locale={stationLocale} context={context} />
        </span>
        <ThemeSwitcher className="lg:-my-2 lg:translate-y-[calc(50%-0.5cap)]" />
      </div>
      <div className="relative mx-auto flex h-full w-full max-w-[580px] flex-col gap-2 px-3 pt-9 pb-3 lg:h-auto lg:min-h-full lg:justify-center lg:py-14">
        <Window title={<>SUBAMP ▪ LIVE BROADCAST DECK</>} className="flex-none">
          <div className="flex flex-col gap-3 px-4 py-3.5">
            <div className="flex items-stretch gap-3.5">
              <div className="flex flex-col justify-center gap-1">
                <div className="text-[clamp(28px,5vw,40px)] leading-none font-extrabold tracking-[0.06em]">{digits}</div>
                <div className="text-[10px] tracking-[0.14em] text-muted">
                  {nowPlaying?.duration && !showTuneIn && !offline ? `/ ${fmtTime(nowPlaying.duration)} · ` : ''}LIVE ONLY
                </div>
              </div>
              <div className="h-16 min-w-0 flex-1 border border-[var(--line)] px-2 py-1.5">
                <Analyzer audioRef={audioRef} active={playing} />
              </div>
              <div className="relative hidden h-16 w-16 flex-none self-center border border-[var(--line)] sm:block">
                {nowPlaying?.subsonic_id && !offline ? (
                  <AnimatePresence mode="popLayout" initial={false}>
                    <m.img
                      key={nowPlaying.subsonic_id}
                      src={client.coverUrl(nowPlaying.subsonic_id)}
                      alt=""
                      {...artSwap}
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  </AnimatePresence>
                ) : (
                  <div className="grid h-full w-full place-items-center text-[8px] text-muted">art</div>
                )}
              </div>
            </div>

            {/* Remount on text changes to restart the CSS scroll. */}
            <m.div
              key={marqueeText}
              animate={latch}
              transition={LATCH_TRANSITION}
              className="overflow-hidden border border-[var(--line)] bg-[var(--field)] px-0 py-1.5"
            >
              <div key={marqueeText} className={styles.marqueeTrack}>
                <span className="px-2.5 text-[12px] tracking-[0.12em]">{marqueeText}</span>
                <span className="px-2.5 text-[12px] tracking-[0.12em]" aria-hidden="true">{marqueeText}</span>
              </div>
            </m.div>

            <div className="flex flex-wrap items-center gap-2">
              {meta.facts.map(f => (
                <span key={f} className="border border-[var(--line)] px-1.5 py-0.5 text-[10px] tracking-[0.1em]">{f}</span>
              ))}
              {meta.moods.map(m => (
                <span key={m} className="border border-[var(--accent)] px-1.5 py-0.5 text-[10px] tracking-[0.1em] text-[var(--accent)] uppercase">{m}</span>
              ))}
              <span className="ml-auto flex items-center gap-1.5 text-[10px] font-bold tracking-[0.18em] text-[var(--accent)]">
                <span className={cn('h-2 w-2 rounded-full', offline ? 'bg-[var(--muted)]' : 'bg-[var(--accent)]')} />
                {offline ? 'DOWN' : 'LIVE'}
              </span>
              <span className="text-[10px] tracking-[0.14em] text-muted">
                STEREO{signal.latencyMs != null && tunedIn ? ` · ${signal.latencyMs} MS` : ''}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => { if (showTuneIn) tuneInFromOverlay(); else if (!tunedIn) handleTune(); }}
                aria-label="Tune in"
                className={cn(
                  'v3-focus grid h-[34px] w-11 cursor-pointer place-items-center border text-[13px]',
                  tunedIn
                    ? 'border-[var(--line)] bg-[var(--field)] text-muted'
                    : 'border-[var(--accent)] bg-[var(--accent)] text-bg',
                )}
              >
                <Play className="size-3.5 fill-current" strokeWidth={0} />
              </button>
              <button
                type="button"
                onClick={() => { if (tunedIn) handleTune(); }}
                aria-label="Tune out"
                className={cn(
                  'v3-focus grid h-[34px] w-11 place-items-center border border-[var(--line)] bg-[var(--field)] text-[11px]',
                  tunedIn ? 'cursor-pointer text-ink hover:bg-[var(--overlay)]' : 'cursor-default text-muted',
                )}
              >
                <Square className="size-3 fill-current" strokeWidth={0} />
              </button>
              <button
                type="button"
                onClick={toggleMute}
                aria-pressed={muted}
                className={cn(
                  'v3-focus grid h-[34px] w-11 cursor-pointer place-items-center border text-[9px] font-bold tracking-[0.1em]',
                  muted ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-[var(--line)] bg-[var(--field)] hover:bg-[var(--overlay)]',
                )}
              >
                MUTE
              </button>
              {like.available && (
                <button
                  type="button"
                  onClick={() => void like.like()}
                  disabled={like.pending || like.liked}
                  aria-pressed={like.liked}
                  aria-label={like.liked ? 'Liked' : 'Like this track'}
                  className={cn(
                    'v3-focus grid h-[34px] w-11 place-items-center border text-[13px]',
                    like.liked
                      ? 'border-[var(--accent)] text-[var(--accent)]'
                      : 'cursor-pointer border-[var(--line)] bg-[var(--field)] hover:bg-[var(--overlay)]',
                    like.pending && 'opacity-60',
                  )}
                >
                  <Heart className={cn('size-3.5', like.liked && 'fill-current')} />
                </button>
              )}
              <button
                type="button"
                onClick={() => reqInputRef.current?.focus()}
                className="v3-focus grid h-[34px] w-11 cursor-pointer place-items-center border border-[var(--accent)] bg-[var(--field)] text-[9px] font-bold tracking-[0.1em] text-[var(--accent)] hover:bg-[var(--overlay)]"
              >
                REQ
              </button>
              {/* Keep VOL last so it takes the second row on narrow decks. */}
              <div className="ml-2 flex min-w-[120px] flex-1 items-center gap-2">
                <span className="text-[9px] font-bold tracking-[0.16em] text-muted">VOL</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(volume * 100)}
                  onChange={e => setVolume(Number(e.target.value) / 100)}
                  aria-label="Volume"
                  className={styles.range}
                />
                <span className="w-6 text-right text-[10px]">{Math.round(volume * 100)}</span>
              </div>
            </div>
          </div>
        </Window>

        <Window title={<>BOOTH FEED ▪ {djName.toUpperCase()}</>} className="flex min-h-0 flex-1 flex-col lg:block lg:flex-none">
          {/* A definite height lets the scroll region resolve. */}
          <Conversation className={cn('min-h-0 flex-1 lg:h-[240px]', styles.screen)}>
            <ConversationContent className="flex flex-col gap-2 px-4 py-3">
              {booth.length === 0 && (
                <div className="text-[11px] text-muted">waiting for the booth…</div>
              )}
              {/* After a show boundary the previous show's tail is dimmed and
                  voiced under its own host, below a rule (#1690). */}
              {booth.map((line, i) => line.boundary ? (
                <div key={`${line.t ?? i}-${i}`} role="separator" className="truncate text-[11px] text-muted">
                  ──── {line.text} ────
                </div>
              ) : (
                <div key={`${line.t ?? i}-${i}`} className={cn('text-[12px] leading-relaxed break-words', line.carried && 'opacity-60')}>
                  {line.kind === 'voice' ? (
                    <>
                      <span className="text-muted">{turnClock(line.t, timezone, stationLocale)}</span>{' '}
                      <span className="font-bold text-[var(--accent)]">{(line.speaker ?? djName).toUpperCase()} ●</span>{' '}
                      “{line.text}”
                    </>
                  ) : (
                    <span className="text-[11px] text-muted">
                      {turnClock(line.t, timezone, stationLocale)} {line.kind === 'dj' ? 'dj' : 'sys'} ▸ {line.text}
                    </span>
                  )}
                </div>
              ))}
            </ConversationContent>
            <ConversationScrollButton className="bottom-2 size-7 rounded-none border-soft-border bg-[var(--field)] text-ink hover:bg-[var(--overlay)]" />
          </Conversation>
        </Window>

        <Window
          title={<>STATION LOG{listenerCount != null ? ` ▪ ${listenerCount} LISTENING` : ''}</>}
          className="flex min-h-0 flex-1 flex-col lg:block lg:flex-none"
        >
          <Conversation className={cn('min-h-0 flex-1 lg:h-[200px]', styles.screen)}>
            <ConversationContent className="flex flex-col gap-1.5 py-2.5 pr-5 pl-4">
              {history.map((h, i) => (
                <div key={`${h.t ?? i}-${h.title ?? i}`} className="flex gap-2.5 text-[11px] tracking-[0.06em] text-muted uppercase">
                  <span>{i + 1}.</span>
                  <span className="min-w-0 flex-1 truncate">
                    {h.title ?? '?'}{h.artist ? ` — ${h.artist}` : ''}
                  </span>
                  <span>{turnClock(entryTime(h), timezone, stationLocale)}</span>
                </div>
              ))}
              <div className="-ml-4 flex gap-2.5 bg-[var(--field)] py-0.5 pl-4 text-[11px] font-bold tracking-[0.06em] text-[var(--accent)] uppercase">
                <span>{history.length + 1}.</span>
                <span className="min-w-0 flex-1 truncate">
                  <Play className="inline size-2.5 fill-current" strokeWidth={0} /> {offline ? '— off air —' : (nowPlaying?.title ?? 'scanning…')}
                  {!offline && nowPlaying?.artist ? ` — ${nowPlaying.artist}` : ''}
                </span>
                <span><Elapsed startedAt={trackStartedAt} /></span>
              </div>
              {upNext?.title && (
                <div className="flex gap-2.5 text-[11px] tracking-[0.06em] text-muted uppercase">
                  <span>{history.length + 2}.</span>
                  <span className="min-w-0 flex-1 truncate">
                    {upNext.title}{upNext.artist ? ` — ${upNext.artist}` : ''}
                  </span>
                  <span>queued</span>
                </div>
              )}
            </ConversationContent>
            <ConversationScrollButton className="bottom-2 size-7 rounded-none border-soft-border bg-[var(--field)] text-ink hover:bg-[var(--overlay)]" />
          </Conversation>

          <form
            className="mx-4 mb-3 flex shrink-0 flex-col gap-1.5 border-t border-[var(--line)] pt-2"
            onSubmit={e => { e.preventDefault(); void slip.send(); }}
          >
              <div className="flex items-baseline gap-2.5">
                <span className="w-[68px] flex-none text-[10px] tracking-[0.14em] text-muted select-none">DEAR DJ —</span>
                {slip.ack ? (
                  <>
                    {/* A closed line wraps: it is all the slip says, and one
                        line cuts it mid-sentence. */}
                    <span className={cn('min-w-0 flex-1 text-[11px] italic', !slip.closed && 'truncate')}>{slip.ack}</span>
                    {!slip.closed && (
                      <button
                        type="button"
                        onClick={slip.reset}
                        className="v3-focus cursor-pointer border-0 bg-transparent p-0 text-[10px] font-bold tracking-[0.14em] text-muted uppercase hover:text-ink"
                      >
                        new
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <input
                      ref={reqInputRef}
                      value={slip.text}
                      onChange={e => slip.setText(e.target.value)}
                      placeholder="something with a 303 in it…"
                      className="v3-focus min-w-0 flex-1 border-0 border-b border-[var(--line)] bg-transparent pb-0.5 font-mono text-[11px] text-ink italic outline-none placeholder:text-muted"
                    />
                    <button
                      type="submit"
                      disabled={slip.sending || !slip.text.trim()}
                      className={cn(
                        'v3-focus border-0 bg-transparent p-0 text-[10px] font-bold tracking-[0.14em] uppercase',
                        slip.sending || !slip.text.trim()
                          ? 'cursor-default text-muted opacity-60'
                          : 'cursor-pointer text-[var(--accent)] hover:opacity-80',
                      )}
                    >
                      {slip.sending ? '…' : <span className="flex items-center gap-1">SEND <ArrowUpRight className="size-3" /></span>}
                    </button>
                  </>
                )}
              </div>
              {!slip.ack && (
                <div className="flex items-baseline gap-2.5">
                  <span className="w-[68px] flex-none text-[10px] tracking-[0.14em] text-muted select-none">FROM —</span>
                  <input
                    value={slip.name}
                    onChange={e => slip.setName(e.target.value)}
                    placeholder="your name (optional)"
                    maxLength={REQUEST_NAME_MAX}
                    className="v3-focus min-w-0 flex-1 border-0 border-b border-[var(--line)] bg-transparent pb-0.5 font-mono text-[11px] text-ink italic outline-none placeholder:text-muted/70"
                  />
                </div>
              )}
            </form>
        </Window>
      </div>
    </div>
  );
}
