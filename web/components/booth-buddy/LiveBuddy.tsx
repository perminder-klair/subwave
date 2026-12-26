'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useReducedMotion } from 'motion/react';
import { cn } from '@/lib/cn';
import { useLiteMode } from '@/hooks/useLiteMode';
import { useDynamicStyle } from '@/hooks/useDynamicStyle';
import Figure from './Figure';
import type { BuddyMood } from './looks';
import { BuddyMotion, bobSeconds, gazeTo, restPose, type Gaze, type Pose } from './motion';
import styles from './LiveBuddy.module.css';

// DJ Doc, awake. It looks at, in order: the thing it was told to (`lookAt`),
// the pointer, whatever the keyboard focused, and once those go quiet it
// glances about on its own. `playful` makes it a button that can be poked,
// scratched, twanged and spun until it is dizzy.
//
// A frame is only asked for while something is moving: the springs settle and
// the loop stops until the next pointer move, glance or mood. Reduced motion
// and lite mode get the still pose for the same mood and target, no listeners.
// The moves in the CSS (bobbing, blinking) loop for as long as they are on, so a
// buddy that is always on screen `rests`: they play for a while after its mood
// or `stir` changes or someone comes near, then stop.

export type PokePart = 'record' | 'antenna' | 'face' | 'body' | 'platter' | 'spin';

export interface LiveBuddyProps {
  mood: BuddyMood;
  size: number;
  full?: boolean;
  cover?: string | null;
  /** The tempo on air: it bobs along. */
  bpm?: number | null;
  /** Degrees it faces with nothing to look at. */
  restYaw?: number;
  /** A selector for the one thing to look at, over the pointer. */
  lookAt?: string | null;
  /** Wear `mood` for `ms` whenever `id` changes. */
  cue?: { id: string | number; mood: BuddyMood; ms: number } | null;
  playful?: boolean;
  /** Hold still once nothing has happened for a while. */
  rests?: boolean;
  /** One that `rests` moves again for a while whenever this changes. */
  stir?: string | null;
  /** `streak` counts pokes in quick succession, from 1. */
  onPoke?: (part: PokePart, streak: number) => void;
  className?: string;
}

/** A pointer that has been still this long is no longer interesting. */
const POINTER_STALE_MS = 6000;
const STREAK_MS = 1400;
const DIZZY_STREAK = 6;
const DIZZY_MS = 2600;
/** Degrees of spin per px dragged. */
const DRAG_DEG = 0.75;
const DRAG_SLOP = 5;
/** How long a buddy that `rests` keeps moving after something happens. */
const REST_AFTER_MS = 8000;

/** Places to glance when nothing is going on, as yaw offsets and pitches. */
const GLANCES: ReadonlyArray<Gaze> = [
  { yaw: 0, pitch: 4 }, { yaw: -34, pitch: 2 }, { yaw: 30, pitch: -6 }, { yaw: -14, pitch: 14 }, { yaw: 16, pitch: 0 },
];

const partOf = (t: EventTarget | null): PokePart =>
  ((t instanceof Element && t.closest('[data-part]')?.getAttribute('data-part')) as PokePart | null) || 'face';

export default function LiveBuddy({
  mood, size, full = false, cover = null, bpm = null, restYaw = 14, lookAt = null, cue = null, playful = false, rests = false, stir = null, onPoke, className,
}: LiveBuddyProps) {
  const reduced = useReducedMotion();
  const { lite } = useLiteMode();
  const still = !!reduced || lite;

  const svg = useRef<SVGSVGElement>(null);
  const motion = useRef<BuddyMotion | null>(null);
  const wake = useRef<() => void>(() => {});

  const poked = useRef(onPoke);
  useEffect(() => { poked.current = onPoke; }, [onPoke]);

  const [flash, setFlash] = useState<BuddyMood | null>(null);
  const flashTimer = useRef<number | null>(null);
  const [near, setNear] = useState(false);
  const [scratch, setScratch] = useState(0);
  // Someone coming over wakes a sleeper.
  const worn: BuddyMood = flash ?? (mood === 'sleepy' && near ? 'curious' : mood);

  // While the DJ speaks it speaks along, however long that is.
  const lively = !rests || worn === 'onair';
  const [resting, setResting] = useState(false);
  useEffect(() => {
    setResting(false);
    if (lively) return;
    const t = window.setTimeout(() => setResting(true), REST_AFTER_MS);
    return () => window.clearTimeout(t);
  }, [lively, worn, near, stir]);

  const [pose, setPose] = useState<Pose>(() => restPose(mood, { yaw: restYaw, pitch: 0 }));

  const wear = useCallback((next: BuddyMood, ms: number) => {
    if (flashTimer.current != null) window.clearTimeout(flashTimer.current);
    setFlash(next);
    flashTimer.current = window.setTimeout(() => {
      flashTimer.current = null;
      setFlash(null);
    }, ms);
  }, []);
  useEffect(() => () => {
    if (flashTimer.current != null) window.clearTimeout(flashTimer.current);
  }, []);

  // A cue plays when it changes, never for the one it mounted with.
  const cueId = cue?.id ?? null;
  const [seenCue, setSeenCue] = useState(cueId);
  useEffect(() => {
    if (cueId === seenCue) return;
    setSeenCue(cueId);
    if (cue && seenCue != null) wear(cue.mood, cue.ms);
  }, [cue, cueId, seenCue, wear]);

  // What the frame loop reads, so a new mood or target doesn't rebuild it.
  const live = useRef({ worn, restYaw, lookAt, size });
  useEffect(() => {
    live.current = { worn, restYaw, lookAt, size };
    wake.current();
  }, [worn, restYaw, lookAt, size]);
  const dozing = useRef(false);
  useEffect(() => { dozing.current = resting; }, [resting]);

  useEffect(() => {
    const headAt = (): { x: number; y: number; seen: boolean } | null => {
      const r = svg.current?.getBoundingClientRect();
      if (!r || !r.width) return null;
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height * (full ? 0.45 : 0.54),
        seen: r.bottom > 0 && r.top < window.innerHeight,
      };
    };
    const centreOf = (el: Element | null) => {
      const r = el?.getBoundingClientRect();
      return r && (r.width || r.height) ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    };

    let pointer: { x: number; y: number; t: number } | null = null;
    let focused: Element | null = null;
    let glance: Gaze | null = null;

    const gaze = (): Gaze => {
      const { restYaw: yaw, lookAt: sel } = live.current;
      const rest = { yaw, pitch: 0 };
      const head = headAt();
      if (!head) return rest;
      const told = sel ? centreOf(document.querySelector(sel)) : null;
      const point = told ?? (pointer && performance.now() - pointer.t < POINTER_STALE_MS ? pointer : null) ?? centreOf(focused);
      if (point) return gazeTo(point.x - head.x, point.y - head.y);
      return glance ? { yaw: yaw * 0.4 + glance.yaw, pitch: glance.pitch } : rest;
    };

    if (still) {
      motion.current = null;
      wake.current = () => setPose(restPose(live.current.worn, gaze()));
      wake.current();
      return () => { wake.current = () => {}; };
    }

    const m = new BuddyMotion(live.current.worn, { yaw: live.current.restYaw, pitch: 0 });
    motion.current = m;
    let raf = 0;
    let last = 0;
    const frame = (t: number) => {
      raf = 0;
      const dt = last ? (t - last) / 1000 : 1 / 60;
      last = t;
      // Scrolled away: hold still until something wakes it in view.
      if (headAt()?.seen === false) {
        last = 0;
        return;
      }
      m.aim(live.current.worn, gaze());
      const moving = m.step(dt);
      setPose(m.pose());
      if (m.takeDizzy()) {
        wear('dizzy', DIZZY_MS);
        poked.current?.('spin', 1);
      }
      if (moving) raf = requestAnimationFrame(frame);
      else last = 0;
    };
    const go = () => { if (!raf) raf = requestAnimationFrame(frame); };
    wake.current = go;

    const onMove = (e: globalThis.PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY, t: performance.now() };
      focused = null;
      glance = null;
      const head = headAt();
      setNear(!!head && Math.hypot(e.clientX - head.x, e.clientY - head.y) < live.current.size * 1.6);
      go();
    };
    const onFocus = (e: FocusEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el?.matches(':focus-visible')) return;
      focused = el;
      pointer = null;
      go();
    };
    const onLeave = () => {
      pointer = null;
      setNear(false);
      go();
    };
    // Layout moved under it: whatever it is watching is somewhere else now.
    const onShift = () => { if (live.current.lookAt || focused || pointer) go(); };

    let idle = 0;
    const lookAbout = () => {
      idle = window.setTimeout(lookAbout, (2600 + Math.random() * 3800) * (dozing.current ? 5 : 1));
      if (document.hidden || (pointer && performance.now() - pointer.t < POINTER_STALE_MS)) return;
      pointer = null;
      glance = GLANCES[Math.floor(Math.random() * GLANCES.length)] ?? null;
      go();
    };
    idle = window.setTimeout(lookAbout, 1800);

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('focusin', onFocus);
    window.addEventListener('scroll', onShift, { passive: true, capture: true });
    window.addEventListener('resize', onShift);
    document.documentElement.addEventListener('pointerleave', onLeave);
    go();
    return () => {
      window.clearTimeout(idle);
      if (raf) cancelAnimationFrame(raf);
      wake.current = () => {};
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('focusin', onFocus);
      window.removeEventListener('scroll', onShift, { capture: true });
      window.removeEventListener('resize', onShift);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, [full, still, wear]);

  const streak = useRef({ n: 0, t: 0 });
  const grip = useRef<{ x: number; t: number; part: PokePart; dragging: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  // A drag ends in a click on the same button; that one isn't a poke.
  const dragged = useRef(false);

  const poke = (part: PokePart) => {
    const now = performance.now();
    const n = now - streak.current.t < STREAK_MS ? streak.current.n + 1 : 1;
    streak.current = { n, t: now };
    if (n >= DIZZY_STREAK) {
      streak.current.n = 0;
      wear('dizzy', DIZZY_MS);
    } else if (part === 'record') {
      setScratch(s => s + 1);
      wear('happy', 1100);
    } else if (part === 'antenna') {
      motion.current?.twang(n % 2 ? 340 : -340);
      wear('curious', 1100);
    } else if (part === 'platter') {
      motion.current?.shove(560);
      wake.current();
    } else {
      wear(part === 'body' ? 'happy' : 'poked', part === 'body' ? 1000 : 650);
    }
    wake.current();
    onPoke?.(part, n);
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    dragged.current = false;
    grip.current = { x: e.clientX, t: e.timeStamp, part: partOf(e.target), dragging: false };
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const g = grip.current;
    const m = motion.current;
    if (!g || !m) return;
    const dx = e.clientX - g.x;
    if (!g.dragging) {
      if (Math.abs(dx) < DRAG_SLOP) return;
      g.dragging = true;
      dragged.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      m.hold();
      setDragging(true);
    }
    m.drag(dx * DRAG_DEG, (e.timeStamp - g.t) / 1000);
    g.x = e.clientX;
    g.t = e.timeStamp;
    wake.current();
  };
  const letGo = () => {
    if (grip.current?.dragging) {
      motion.current?.release();
      setDragging(false);
      wake.current();
    }
    if (dragged.current) grip.current = null;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    motion.current?.shove(e.key === 'ArrowRight' ? 560 : -560);
    wake.current();
  };

  const beat = bobSeconds(bpm);
  useDynamicStyle(svg, { '--bb-beat': beat == null ? null : `${beat}s` });

  const figure = (
    <Figure
      ref={svg}
      mood={worn}
      pose={pose}
      size={size}
      full={full}
      cover={cover}
      scratch={scratch}
      groove={beat != null}
      className={cn(resting && styles.resting, !playful && className)}
    />
  );
  if (!playful) return figure;
  return (
    <button
      type="button"
      aria-label="Poke DJ Doc"
      aria-keyshortcuts="ArrowLeft ArrowRight"
      title="Poke it, or drag to spin"
      className={cn(styles.grab, dragging && styles.grabbing, className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onKeyDown={onKeyDown}
      onClick={e => {
        if (dragged.current) {
          dragged.current = false;
          return;
        }
        // A key press has no pointer behind it: that's a poke in the face.
        poke(e.detail === 0 ? 'face' : grip.current?.part ?? 'face');
        grip.current = null;
      }}
    >
      {figure}
    </button>
  );
}
