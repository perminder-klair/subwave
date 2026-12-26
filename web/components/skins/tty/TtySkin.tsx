'use client';

// TTY — the station as a live process. Panes and an htop-style key bar by
// default; focus mode (F, or the status line's toggle, remembered as
// `subwave:tty-focus`) hands the window to an ANSI landscape that plays along
// with the music, chosen for the station's hour and weather unless the
// listener picks one ([ and ]).
//
// The whole face is one grid of characters on one canvas. view.ts draws the
// console with tui (vercel-labs/tui) — panes, rules, meters, the scrolling
// booth log, the key bar, the boot screen — and term/tuiScreen.ts hands its
// cells to the painter (term/AsciiCanvas.tsx); the pictures (the scope, the
// cover, focus mode's scene) are then drawn into the rects the view left for
// them. Everything a listener uses is real DOM laid over the grid cell for
// cell: a transparent <button> on each key and toggle, the request prompt's
// <input>s, the theme switcher, a raw <img> cover, and the scroll surfaces.
// So taps, Tab order, focus rings, screen readers, the mobile keyboard and
// the station gate's `inert` all work as on any other skin, and the canvas
// is aria-hidden, with the same facts kept as text beside it.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes } from 'react';
import type { Frame } from 'tui';
import {
  usePlayerActions,
  usePlayerAudio,
  usePlayerFeed,
} from '@/components/player/PlayerCore';
import { useTuneInGate } from '@/components/player/useTuneInGate';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useElapsed } from '@/hooks/useElapsed';
import { useClock } from '@/lib/hooks';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import { REQUEST_NAME_MAX } from '@/lib/schemas.generated';
import { fmtTime, normalizeStationLocale } from '@/lib/format';
import { useCoverSrc } from '@/hooks/useCoverSrc';
import { cn } from '@/lib/cn';
import {
  boothLines,
  contextLine,
  entryTime,
  lastVoiceLine,
  listenerCountOf,
  progressRatio,
  stationIdentity,
  trackMeta,
  turnClock,
} from '../shared';
import {
  useDjOnAir, useRequestSlip, useSkinCalm, useTrackLike, useVolumeNudge,
} from '../sharedHooks';
import { RepeatButton } from '../RepeatButton';
import { useVolumeDial, useWheelSteps } from '../useDial';
import type { SkinProps } from '../types';
import type { StageInfo } from './focus';
import {
  INSTRUMENTS, createInstrumentState, drawInstrument, isChart, isInstrument, type InstrumentId,
} from './instruments';
import { useStoredPref } from './prefs';
import {
  SCENES, autoSceneId, isScenePick, periodForHour, sceneById, weatherOf, type ScenePick,
} from './scenes';
import { createStage } from './stage';
import AsciiCanvas, { type GridLayout, type PaintEnv } from './term/AsciiCanvas';
import { fitBanner, type BannerMask } from './term/banner';
import { Grid } from './term/grid';
import { STILL_SIGNAL } from './term/signal';
import { createTuiScreen } from './term/tuiScreen';
import { useSignal } from './term/useSignal';
import { useAsciiCover } from './useAsciiCover';
import {
  bootRest, createTtyMotion, drawTty, type ScrollId, type TargetId, type TtyLayout, type TtyModel,
} from './view';

const isFlag = (v: unknown): v is '1' | '0' => v === '1' || v === '0';
const SCENE_ORDER: readonly ScenePick[] = ['auto', ...SCENES.map(s => s.id)];

/** The glyph size: a phone gets a few more columns, a desktop a little more
 *  air. */
const ttyFont = (w: number): number => (w < 520 ? 11 : w < 1000 ? 12 : 13);
const LINE_HEIGHT = 1.3;
/** Rows a wheel notch, or an arrow key on a focused log, scrolls. */
const WHEEL_ROW_PX = 33;
const SCROLL_NAMES: Record<ScrollId, string> = { booth: 'Booth log', history: 'Recently played' };

const EMPTY_LAYOUT: TtyLayout = { targets: [], scrolls: [], theme: null, cover: null, scope: null, volume: null, scene: null, request: null };

/** The hour on the station's clock, for picking a scene when the feed hasn't
 *  named the day period. */
function stationHour(d: Date, timeZone: string | null | undefined): number {
  try {
    return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: timeZone ?? undefined }).format(d));
  } catch {
    return d.getHours();
  }
}

/** What the DOM layer needs from a layout: when this changes, React renders. */
function layoutKey(l: TtyLayout): string {
  return JSON.stringify([
    l.targets.map(t => [t.id, t.rect, t.label, t.pressed, t.disabled, t.title]),
    l.scrolls, l.theme, l.cover, l.request,
  ]);
}

/** Places an overlay element on a cell rect: the rect goes on it as CSS
 *  variables (`--x`… in cells), and CELL turns them into pixels with the
 *  overlay's `--cw`/`--ch`. Inline styles are off-limits (issue #50). */
const onCells = (r: Rect) => (el: HTMLElement | null) => {
  if (!el) return;
  el.style.setProperty('--x', String(r.x));
  el.style.setProperty('--y', String(r.y));
  el.style.setProperty('--w', String(r.columns));
  el.style.setProperty('--h', String(r.rows));
};
/** Rect → a stable callback ref, so a render that keeps an element's rect
 *  hands React the same ref and it isn't detached and re-attached. `also`
 *  must itself be stable; `tag` keeps two such refs on one rect apart. */
function useCellRefs() {
  const cache = useRef(new Map<string, (el: HTMLElement | null) => void>());
  return (r: Rect, also?: (el: HTMLElement | null) => void, tag = ''): ((el: HTMLElement | null) => void) => {
    const key = `${tag}:${r.x},${r.y},${r.columns},${r.rows}`;
    let ref = cache.current.get(key);
    if (!ref) {
      if (cache.current.size > 256) cache.current.clear();
      const place = onCells(r);
      ref = also ? el => { also(el); place(el); } : place;
      cache.current.set(key, ref);
    }
    return ref;
  };
}
type Rect = { x: number; y: number; columns: number; rows: number };

const CELL = 'absolute top-[calc(var(--y)*var(--ch))] left-[calc(var(--x)*var(--cw))] h-[calc(var(--h)*var(--ch))] w-[calc(var(--w)*var(--cw))]';

/** A scrolling region: its wheel reads by distance (useWheelSteps). */
function WheelBox({ boxRef, onTurn, ...rest }: HTMLAttributes<HTMLDivElement> & {
  boxRef: (el: HTMLElement | null) => void;
  onTurn: (steps: number) => void;
}) {
  const wheelRef = useWheelSteps<HTMLDivElement>(onTurn, WHEEL_ROW_PX);
  const ref = useCallback((el: HTMLDivElement | null) => {
    boxRef(el);
    return wheelRef(el);
  }, [boxRef, wheelRef]);
  return <div ref={ref} {...rest} />;
}

/** The meter the view draws, as a fader: press along it, drag or scroll. */
function VolumeMeter({ boxRef, volume, setVolume }: {
  boxRef: (el: HTMLElement | null) => void;
  volume: number;
  setVolume: (v: number) => void;
}) {
  const { props, node } = useVolumeDial<HTMLDivElement>(volume, setVolume, {
    axis: 'x',
    dragPx: el => el.getBoundingClientRect().width / 100,
    jump: e => {
      const r = e.currentTarget.getBoundingClientRect();
      return ((e.clientX - r.left) / r.width) * 100;
    },
  });
  useLayoutEffect(() => { boxRef(node.current); }, [boxRef, node]);
  return (
    <div
      {...props}
      className={cn(CELL, "v3-focus cursor-pointer touch-none select-none before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']")}
    />
  );
}

/** The overlay's own box and cell size, from the painter's layout. */
const onGrid = (g: GridLayout) => (el: HTMLElement | null) => {
  if (!el) return;
  el.style.setProperty('--cw', `${g.cellW}px`);
  el.style.setProperty('--ch', `${g.cellH}px`);
  el.style.setProperty('--gx', `${g.left}px`);
  el.style.setProperty('--gy', `${g.top}px`);
  el.style.setProperty('--gw', `${g.cols * g.cellW}px`);
  el.style.setProperty('--gh', `${g.rows * g.cellH}px`);
  el.style.setProperty('--fs', `${g.fontSize}px`);
};

type Base = Omit<TtyModel, 't' | 'aspect' | 'banner' | 'signal'>;

export default function TtySkin(_props: SkinProps) {
  const {
    nowPlaying, context, dj, activeShow, listeners, state, session,
    trackStartedAt, timezone, stationTimezone, locale,
  } = usePlayerFeed();
  const { tunedIn, status, volume, muted, offline, signal } = usePlayerAudio();
  const { toggleMute, setVolume } = usePlayerActions();
  const { showTuneIn, showOverlay, tuneInFromOverlay, handleTune } = useTuneInGate();

  const elapsed = useElapsed(trackStartedAt);
  const clock = useClock();
  const stationLocale = normalizeStationLocale(locale);
  const listenerCount = listenerCountOf(listeners);
  const { stationName, djName, showName } = stationIdentity(dj, activeShow, context);
  const meta = trackMeta(nowPlaying);
  const ratio = progressRatio(elapsed, nowPlaying?.duration);
  const booth = boothLines(session.messages, 24);
  const upNext = state.upcoming?.[0];
  const playing = tunedIn && status === 'playing' && !offline;

  const adjustVolume = useVolumeNudge();
  const like = useTrackLike();
  const calm = useSkinCalm();

  // The pictures wait for this (every stored pref lands in the same commit):
  // with focus saved, they'd build the panes' scope and cover only for the
  // stage to replace them a commit later.
  const [focusPref, setFocusPref, prefsLoaded] = useStoredPref('subwave:tty-focus', '0', isFlag);
  const focus = focusPref === '1';
  const toggleFocus = () => setFocusPref(focus ? '0' : '1');
  const [scenePick, setScenePick] = useStoredPref<ScenePick>('subwave:tty-scene', 'auto', isScenePick);
  const cycleScene = (dir: 1 | -1) => {
    const i = SCENE_ORDER.indexOf(scenePick);
    setScenePick(SCENE_ORDER[(i + dir + SCENE_ORDER.length) % SCENE_ORDER.length]!);
  };
  const [instrument, setInstrument] = useStoredPref<InstrumentId>('subwave:tty-scope', 'spectrum', isInstrument);
  const cycleInstrument = () => {
    const i = INSTRUMENTS.findIndex(x => x.id === instrument);
    setInstrument(INSTRUMENTS[(i + 1) % INSTRUMENTS.length]!.id);
  };

  // The scene's time of day is the station's, like context.time.period, so it
  // stays put when the listener reads the clock in their own zone.
  const period = context?.time?.period ?? (clock ? periodForHour(stationHour(clock, stationTimezone)) : undefined);
  const weather = weatherOf(context?.weather?.condition);
  const sceneId = scenePick === 'auto' ? autoSceneId(period, weather) : scenePick;
  const scene = sceneById(sceneId);

  const sample = useSignal({ active: playing, calm, bpm: nowPlaying?.bpm, trackStartedAt });

  const onMic = useDjOnAir();
  const voice = useMemo(() => lastVoiceLine(session.messages), [session.messages]);

  const [reqOpen, setReqOpen] = useState(false);
  const [logDeep, setLogDeep] = useState(false);
  const [rawCover, setRawCover] = useState(false);
  const [hover, setHover] = useState<TargetId | null>(null);
  const [scroll, setScroll] = useState<Record<ScrollId, number | null>>({ booth: null, history: null });
  const slip = useRequestSlip({
    sent: 'request received — the DJ is on it.',
    refused: 'request refused.',
    failed: 'network error — request not sent.',
  });

  useKeyboardShortcuts(
    {
      space: handleTune,
      k: handleTune,
      arrowup: () => adjustVolume(0.1),
      arrowdown: () => adjustVolume(-0.1),
      m: toggleMute,
      r: () => setReqOpen(true),
      f: toggleFocus,
      l: focus ? undefined : () => setLogDeep(d => !d),
      v: focus ? undefined : cycleInstrument,
      '[': focus ? () => cycleScene(-1) : undefined,
      ']': focus ? () => cycleScene(1) : undefined,
      // Only while focus is on, so Escape still reaches menus otherwise.
      escape: focus ? toggleFocus : undefined,
    },
    { disabled: showTuneIn || reqOpen },
  );

  // A printable key or Enter tunes in — deliberately NOT literally any key:
  // Tab keeps focus traversal (keyboard users must still be able to leave the
  // gate) and F-keys/Escape/arrows stay with the browser. A press another
  // shortcut map already claimed is ceded to it, and this handler
  // preventDefaults its own accepts, so one keypress can't do both.
  useEffect(() => {
    if (!showTuneIn || offline) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.defaultPrevented) return;
      if (e.key.length !== 1 && e.key !== 'Enter') return;
      e.preventDefault();
      tuneInFromOverlay();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showTuneIn, offline]);

  const history = (state.history ?? []).slice(0, logDeep ? 40 : 12);
  const coverId = nowPlaying?.subsonic_id;
  const coverUrl = useCoverSrc(offline ? null : coverId);
  useEffect(() => { setRawCover(false); }, [coverUrl]);
  const paintCover = useAsciiCover(coverUrl, () => setRawCover(true));


  const albumLine = [nowPlaying?.album, nowPlaying?.year].filter(Boolean).join(' · ');
  const stage: StageInfo = {
    title: offline ? 'off air' : nowPlaying?.title ?? 'scanning…',
    byline: offline
      ? 'nothing on the stream'
      : [nowPlaying?.artist, albumLine].filter(Boolean).join(' — '),
    facts: offline ? '' : [...meta.facts, ...meta.moods].join(' · '),
    elapsed: fmtTime(elapsed),
    duration: fmtTime(nowPlaying?.duration),
    ratio: offline ? null : ratio,
    status: offline ? 'off air' : playing ? 'on air' : tunedIn ? 'tuning' : 'standby',
    live: playing,
  };
  const caption = playing && onMic && voice ? { who: djName, text: voice.text } : null;
  const covered = showOverlay && !offline;

  const tuneLabel = offline
    ? 'off air'
    : tunedIn
      ? (status === 'playing' ? 'tuned ●' : 'tuning…')
      : 'tune in';

  const base: Base = {
    calm,
    station: stationName,
    show: showName || null,
    dj: djName,
    context: [contextLine(context), clock ? turnClock(clock.getTime(), timezone, stationLocale) : '']
      .filter(Boolean).join(' · '),
    offline,
    tunedIn,
    playing,
    status: stage.status,
    boot: covered,
    focus: prefsLoaded && focus,
    track: {
      title: nowPlaying?.title ?? null,
      artist: nowPlaying?.artist ?? null,
      album: albumLine,
      facts: meta.facts,
      moods: meta.moods,
      elapsed: fmtTime(elapsed),
      duration: fmtTime(nowPlaying?.duration),
      ratio,
    },
    booth: booth.map(line => ({
      time: turnClock(line.t, timezone, stationLocale),
      text: line.text,
      kind: line.kind,
      speaker: line.speaker ?? djName,
      carried: line.carried,
      boundary: line.boundary,
    })),
    upNext: upNext?.title ? { title: upNext.title, artist: upNext.artist ?? null, requestedBy: upNext.requestedBy ?? null } : null,
    history: history.map(h => ({ time: turnClock(entryTime(h), timezone, stationLocale), title: h.title ?? '?', artist: h.artist ?? null })),
    logDeep,
    instrument,
    coverShown: prefsLoaded,
    coverAvailable: !!coverUrl,
    rawCover,
    scene: {
      file: scene.file,
      hint: scenePick === 'auto'
        ? `auto · ${period?.replace('-', ' ') ?? 'station clock'}${weather !== 'clear' ? ` · ${weather}` : ''}`
        : 'pinned',
    },
    keys: {
      tuneLabel,
      tunePressed: tunedIn && !offline,
      tuneDisabled: offline,
      tuneName: offline ? 'Off air' : tunedIn ? 'Stop listening' : 'Tune in',
      muted,
      like: { available: like.available, liked: like.liked, count: like.count, pending: like.pending },
      volume,
      listeners: listenerCount ?? null,
      signal: signal.latencyMs != null ? `sig ${signal.latencyMs}ms · ${signal.quality}` : null,
    },
    request: {
      open: reqOpen,
      prompt: `listener@${stationName.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'subwave'}:~$ req`,
      ack: slip.ack ?? null,
      sending: slip.sending,
      closed: slip.closed,
    },
    scroll,
    hover,
  };

  // The painter reads everything through refs: a new render never restarts it.
  const live = useRef({ base, sceneId, weather, stage, caption, instrument, sample, paintCover });
  live.current = { base, sceneId, weather, stage, caption, instrument, sample, paintCover };

  const [grid, setGrid] = useState<GridLayout | null>(null);
  const [layout, setLayout] = useState<TtyLayout>(EMPTY_LAYOUT);
  const painter = useRef<{ paint: (g: Grid, t: number, env: PaintEnv) => number } | null>(null);
  painter.current ??= (() => {
    let model: TtyModel | null = null;
    let out: TtyLayout = EMPTY_LAYOUT;
    let published = '';
    const motion = createTtyMotion();
    const screen = createTuiScreen((f: Frame) => { if (model) out = drawTty(f, model, motion); });
    const stagePaint = createStage();
    const instruments = createInstrumentState();
    const banners = new Map<string, BannerMask | null>();
    let cover: Grid | null = null;
    let sky: Grid | null = null;

    return {
      paint(g, t, env) {
        const L = live.current;
        const aspect = env.cellW / env.cellH;
        const banner = (text: string, maxCols: number, maxRows: number) => {
          const key = `${text}|${maxCols}|${maxRows}|${env.fontFamily}|${aspect.toFixed(3)}`;
          if (!banners.has(key)) {
            if (banners.size > 24) banners.clear();
            banners.set(key, fitBanner(text, env.fontFamily, aspect, maxCols, maxRows));
          }
          return banners.get(key) ?? null;
        };
        const sig = L.base.calm ? STILL_SIGNAL : L.sample(performance.now());
        model = { ...L.base, t, aspect, banner, signal: sig };
        screen.draw(g, t);

        // The chart instruments are the view's; the pictures are drawn here.
        if (out.scope && !L.base.boot && !isChart(L.instrument)) {
          const r = out.scope;
          drawInstrument(L.instrument, g, sig, t, instruments, { x: r.x, y: r.y, w: r.columns, h: r.rows });
        }
        if (out.cover && !L.base.boot && !L.base.rawCover) {
          const r = out.cover;
          if (cover?.cols !== r.columns || cover.rows !== r.rows) cover = new Grid(r.columns, r.rows);
          cover.clear();
          L.paintCover(cover, env.theme.bg);
          g.blit(cover, r.x, r.y);
        }
        if (out.scene && !L.base.boot) {
          const r = out.scene;
          if (sky?.cols !== r.columns || sky.rows !== r.rows) sky = new Grid(r.columns, r.rows);
          sky.clear();
          stagePaint(sky, t, {
            sceneId: L.sceneId, weather: L.weather, info: L.stage, caption: L.caption, sig, calm: L.base.calm,
            fontFamily: env.fontFamily, aspect,
          });
          g.blit(sky, r.x, r.y);
        }

        const key = layoutKey(out);
        if (key !== published) {
          published = key;
          setLayout(out);
        }
        return bootRest(model);
      },
    };
  })();

  // Lite mode paints one frame and repaints when this changes.
  const still = calm ? JSON.stringify([base, sceneId, weather, stage, caption]) : null;

  const actions: Record<TargetId, () => void> = {
    boot: tuneInFromOverlay,
    focus: toggleFocus,
    tune: handleTune,
    mute: toggleMute,
    like: () => void like.like(),
    request: () => setReqOpen(true),
    scope: cycleInstrument,
    log: () => setLogDeep(d => !d),
    'scene-prev': () => cycleScene(-1),
    'scene-next': () => cycleScene(1),
    'vol-down': () => adjustVolume(-0.125),
    'vol-up': () => adjustVolume(0.125),
    cover: () => setRawCover(v => !v),
    'req-close': () => { slip.reset(); setReqOpen(false); },
  };

  const scrollBy = (id: ScrollId, rows: number) => {
    const region = layout.scrolls.find(s => s.id === id);
    if (!region) return;
    const most = Math.max(0, region.total - region.rows);
    const rest = region.rest === 'end' ? most : 0;
    setScroll(prev => {
      const next = Math.max(0, Math.min(most, (prev[id] ?? rest) + rows));
      return { ...prev, [id]: next === rest ? null : next };
    });
  };
  const drag = useRef<{ id: ScrollId; y: number } | null>(null);

  const reqField = useRef<HTMLInputElement | null>(null);
  const asking = layout.request != null;
  useEffect(() => { if (asking) reqField.current?.focus(); }, [asking]);
  const onFieldKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') void slip.send();
    if (e.key === 'Escape') setReqOpen(false);
  };
  const fieldClass = cn(CELL, 'v3-focus m-0 min-w-0 border-0 bg-transparent p-0 font-mono [font-size:inherit] [line-height:inherit] text-ink outline-none placeholder:text-muted');
  const cellRef = useCellRefs();
  const gridRef = useMemo(() => (grid ? onGrid(grid) : undefined), [grid]);
  const keepReqField = useCallback((el: HTMLElement | null) => { reqField.current = el as HTMLInputElement | null; }, []);

  // A focused log scrolls from the keyboard. Its keys stop here, so the
  // arrows don't also reach the volume shortcut on window.
  const onScrollKey = (id: ScrollId, rows: number) => (e: React.KeyboardEvent<HTMLDivElement>) => {
    const page = Math.max(1, rows - 1);
    const by: Record<string, number> = {
      ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity,
    };
    const step = by[e.key];
    if (step === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    scrollBy(id, Number.isFinite(step) ? step : step < 0 ? -1e6 : 1e6);
  };

  return (
    <div className="absolute inset-0 overflow-hidden bg-bg p-3 font-mono text-ink sm:p-6">
      <div className="relative h-full w-full">
        <AsciiCanvas
          paint={(g, t, env) => painter.current!.paint(g, t, env)}
          fontSize={ttyFont}
          fps={20}
          still={calm}
          stillAt={focus ? 7.3 : 4}
          frame={still ?? covered}
          lineHeight={LINE_HEIGHT}
          glow
          onLayout={setGrid}
          className="absolute inset-0"
        />

        {grid && !covered && (
          <div
            ref={gridRef}
            className="absolute top-(--gy) left-(--gx) h-(--gh) w-(--gw) text-(length:--fs) leading-(--ch)"
          >
            {layout.scrolls.map(s => (
              <WheelBox
                key={s.id}
                boxRef={cellRef(s.rect)}
                // Turning a wheel away from you goes back up the page.
                onTurn={steps => scrollBy(s.id, -steps)}
                role="region"
                tabIndex={0}
                aria-label={`${SCROLL_NAMES[s.id]}: the arrow keys scroll it`}
                onKeyDown={onScrollKey(s.id, s.rows)}
                className={cn(CELL, 'v3-focus touch-none')}
                onPointerDown={e => { drag.current = { id: s.id, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId); }}
                onPointerMove={e => {
                  const d = drag.current;
                  if (!d || d.id !== s.id) return;
                  const rows = Math.trunc((d.y - e.clientY) / grid.cellH);
                  if (rows) { d.y -= rows * grid.cellH; scrollBy(s.id, rows); }
                }}
                onPointerUp={() => { drag.current = null; }}
                onPointerCancel={() => { drag.current = null; }}
              />
            ))}

            {layout.cover && rawCover && coverUrl && (
              <img ref={cellRef(layout.cover)} src={coverUrl} alt="" className={cn(CELL, 'object-cover')} />
            )}

            {layout.volume && <VolumeMeter boxRef={cellRef(layout.volume)} volume={volume} setVolume={setVolume} />}

            {layout.targets.filter(t => t.id !== 'boot').map((t, i) => (t.id === 'vol-down' || t.id === 'vol-up' ? (
              <RepeatButton
                key={t.id}
                aria-label={t.label}
                onStep={actions[t.id]}
                onPointerEnter={() => setHover(t.id)}
                onPointerLeave={() => setHover(h => (h === t.id ? null : h))}
                buttonRef={cellRef(t.rect)}
                // One cell drawn, a fingertip to press.
                className={cn(CELL, "v3-focus cursor-pointer border-0 bg-transparent p-0 before:absolute before:-inset-x-2.5 before:-inset-y-3 before:content-['']")}
              />
            ) : (
              <button
                key={`${t.id}-${i}`}
                type="button"
                aria-label={t.label}
                aria-pressed={t.pressed}
                disabled={t.disabled}
                title={t.title}
                onClick={actions[t.id]}
                onPointerEnter={() => setHover(t.id)}
                onPointerLeave={() => setHover(h => (h === t.id ? null : h))}
                ref={cellRef(t.rect)}
                className={cn(CELL, 'v3-focus cursor-pointer border-0 bg-transparent p-0 disabled:cursor-default')}
              />
            )))}

            {layout.theme && (
              <div ref={cellRef(layout.theme)} className={cn(CELL, 'flex items-center justify-end')}>
                <ThemeSwitcher />
              </div>
            )}

            {layout.request && (
              <>
                <input
                  ref={cellRef(layout.request.text, keepReqField, 'req')}
                  value={slip.text}
                  onChange={e => slip.setText(e.target.value)}
                  onKeyDown={onFieldKey}
                  aria-label="Request a song"
                  placeholder="artist, song, or a vibe… [enter] send · [esc] cancel"
                  className={fieldClass}
                />
                <input
                  ref={cellRef(layout.request.name)}
                  value={slip.name}
                  onChange={e => slip.setName(e.target.value)}
                  onKeyDown={onFieldKey}
                  aria-label="Your name (optional)"
                  placeholder="your name (optional)"
                  maxLength={REQUEST_NAME_MAX}
                  className={fieldClass}
                />
              </>
            )}
          </div>
        )}

        <div className="sr-only">
          <p>
            {stationName}{showName ? `, ${showName}` : ''}, with {djName}.
            {base.context ? ` ${base.context}.` : ''}
            {listenerCount != null ? ` ${listenerCount} listening.` : ''}
          </p>
          <p>
            {offline
              ? 'Off air.'
              : `Now playing: ${nowPlaying?.title ?? 'unknown'}${nowPlaying?.artist ? ` by ${nowPlaying.artist}` : ''}.`}
            {!offline && nowPlaying?.duration ? ` ${fmtTime(elapsed)} of ${fmtTime(nowPlaying.duration)}.` : ''}
            {caption ? ` ${caption.who} on the mic: ${caption.text}` : ''}
          </p>
          {upNext?.title && <p>Up next: {upNext.title}{upNext.artist ? ` by ${upNext.artist}` : ''}.</p>}
          {slip.ack && <p role="status">{slip.ack}</p>}
          {!focus && base.booth.length > 0 && (
            <>
              <h2>Booth log</h2>
              <ul>
                {base.booth.map((line, i) => (
                  <li key={i}>
                    {line.boundary
                      ? line.text
                      : `${line.time} ${line.kind === 'voice' ? `${line.speaker}: “${line.text}”` : line.text}`}
                  </li>
                ))}
              </ul>
            </>
          )}
          {!focus && base.history.length > 0 && (
            <>
              <h2>Recently played</h2>
              <ul>
                {base.history.map((h, i) => (
                  <li key={i}>{h.time} {h.title}{h.artist ? ` by ${h.artist}` : ''}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>

      {/* The tap/keypress is the browser's audio-unblock gesture. */}
      {covered && (
        <button
          type="button"
          aria-label="Tune in"
          onClick={tuneInFromOverlay}
          className="absolute inset-0 z-40 block h-full w-full cursor-pointer border-0 bg-transparent p-0"
        />
      )}
    </div>
  );
}
