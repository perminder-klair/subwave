'use client';

// The stem dial (geometry.ts has its shape and rules). It paints one moment
// through its handle's `draw` and keeps no clock, so its owner can play or scrub
// it. The layers are built once; a frame writes only transform, opacity and the
// meter lines, through the DOM, never React state, and only what has changed.
//
// What a phone pays for is layers, and boxes drawn off screen first. In a real 3D
// scene (`preserve-3d`) Chromium draws every piece off screen on every frame, and
// so does any browser with a mask that has a layer inside it. So the record is
// flat: one leaning plane, where a ring off the platter is only moved and scaled
// to look it (geometry.ts `seenFlat`), its metal has the mask painted in, and the
// names turn beside it, not in it. It is `solid`, the real scene, only while a
// mouse has it tipped, or lifts a ring where it holds still, or it is on its way
// to or from its lean.
//
// It is a picture: hidden from a screen reader, and out of the keyboard's way.
// Whoever shows it also says what it says in words, with a real button for
// anything a press on a ring does.
//
// The light on the metal stays put and only the names and cut patterns turn. If
// the shine turned too, it would stop reading as metal. The disc in the middle
// is the station's own mark: it is never swapped, muted or recoloured.

import { useId, useImperativeHandle, useLayoutEffect, useRef, type CSSProperties, type PointerEvent, type Ref, type TransitionEvent } from 'react';
import { useReducedMotion } from 'motion/react';
import { cn } from '@/lib/cn';
import { useLiteMode } from '@/hooks/useLiteMode';
import type { StemName } from '../admin/mixing-desk/stem-preview';
import { PUSH, REACH, RINGS, giveUnder, ringAt, ringName, seenFlat, swapPose, type DialRing } from './geometry';
import styles from './StemDial.module.css';

export interface DialState {
  /** Radians. */
  turn: number;
  /** 1 on a beat, falling to 0. Only for two songs that share one. */
  beat: number;
  /** How much of the next record's rim shows underneath, 0 to 1. */
  waiting: number;
  /** How far the whole record has faded into the next, 0 to 1: a plain
   *  crossfade, which swaps no ring. */
  dissolve: number;
  rings: Record<StemName, {
    /** Seconds since this part changed songs; below 0 before it does. */
    since: number;
    /** The next song's share of it, 0 to 1. */
    share: number;
    muted: boolean;
  }>;
  /** How loud the singing is, or the DJ on the listener's record, 0 to 1. It
   *  lights the glass. */
  voice: number;
}
export interface StemDialHandle {
  draw(state: DialState): void;
  /** The record's own matrix while it is in the hand or springing back, and
   *  null at rest, for a page that lies in the same plane. */
  lean(): DOMMatrixReadOnly | null;
}

const TILT = 50; // degrees, as StemDial.module.css `[data-tilted]`
const TAU = Math.PI * 2;
const SPARE = 0.8; // round a ring, for its soft edge
const THICK = 7.07; // as the lowest `.edge` slice
// A leaning ring's thickness, as slices drawn in its own plane.
const SLICES = Array.from({ length: 8 }, (_, i) => seenFlat((-THICK * (i + 1)) / 8, TILT));
const dials = (units: number) => `calc(var(--dial) * ${(units / (2 * REACH)).toFixed(5)})`;
const VIEW = `${-REACH} ${-REACH} ${2 * REACH} ${2 * REACH}`;
const at = (r: number, a: number) => `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
const GROOVES = Array.from({ length: 14 }, (_, i) => Number((77.6 + i * 0.9).toFixed(1)));
const KNURL = Array.from({ length: 96 }, (_, i) => [1, -1].map(way => {
  const a = (i * TAU) / 96;
  return `M${at(56.4, a)}Q${at(61.6, a + way * 0.0775)} ${at(66.6, a + way * 0.155)}`;
}).join('')).join('');
const STROBE = (TAU * 98.6) / 64;
const RAYS = Array.from({ length: 40 }, (_, i) => `M0 0L${at(13.5, (i * TAU) / 40)}A13.5 13.5 0 0 1 ${at(13.5, ((i + 1) * TAU) / 40)}Z`);

function Cut({ stem }: { stem: StemName }) {
  if (stem === 'drums') return <>
    {GROOVES.map(r => <circle key={r} r={r} className={styles.cut} strokeWidth=".34" />)}
    <circle r="98.6" className={styles.scribe} strokeWidth="1" strokeDasharray={`${(STROBE * 0.18).toFixed(3)} ${(STROBE * 0.82).toFixed(3)}`} />
  </>;
  if (stem === 'other') return <>
    <path d={KNURL} className={styles.cut} strokeWidth=".62" />
    <circle r="67.1" className={styles.scribe} strokeWidth=".3" />
  </>;
  if (stem === 'bass') return <>{[37.6, 50.8].map(r => <circle key={r} r={r} className={styles.cut} strokeWidth=".7" />)}</>;
  return null;
}

function Ring({ ring, side, material, song }: { ring: DialRing; side: 'from' | 'to'; material: DialRing['warm']; song: string | undefined }) {
  const id = useId();
  // Read from below: along the bottom arc, tops toward the middle.
  const r = ring.name + ring.size * 0.36;
  const name = song ? ringName(ring, song) : null;
  const half = ring.outer + SPARE;
  const size = {
    '--span': (half / REACH).toFixed(5),
    '--spare': (SPARE / (2 * REACH)).toFixed(5),
    '--wall': ((ring.outer - ring.inner) / (2 * REACH)).toFixed(5),
  } as CSSProperties;
  // eslint-disable-next-line react/forbid-dom-props -- the ring's own measures, as custom properties
  return <div className={cn(styles.ring, styles[material])} style={size} data-stem={ring.stem} data-side={side}>
    {[1, 2, 3, 4].map(n => <div key={n} className={styles.edge} data-layer={n} />)}
    {side === 'from' && <svg viewBox={`${-half} ${-half} ${2 * half} ${2 * half}`} className={styles.wall}>
      {/* Rounded, so the server and the browser write the same. */}
      {SLICES.map(({ y, k }, i) => <circle key={i} cy={y.toFixed(3)} r={((k * (ring.inner + ring.outer)) / 2).toFixed(3)} strokeWidth={(k * (ring.outer - ring.inner)).toFixed(3)} />)}
    </svg>}
    <div className={styles.face}>
      <div className={styles.metal} />
      {ring.stem === 'vocals' && <div className={styles.glint} />}
    </div>
    {ring.stem === 'vocals' && <div className={styles.glow} />}
    <svg className={styles.face} viewBox={`${-half} ${-half} ${2 * half} ${2 * half}`} data-turns="">
      <defs><path id={id} d={`M${-r} 0A${r} ${r} 0 0 0 ${r} 0`} /></defs>
      <Cut stem={ring.stem} />
      {name && Array.from({ length: name.copies }, (_, i) =>
        <text key={i} className={styles.name} fontSize={ring.size} letterSpacing=".6" textAnchor="middle" transform={`rotate(${(360 / name.copies) * i})`}>
          <textPath href={`#${id}`} startOffset="50%">{name.text}</textPath>
        </text>)}
    </svg>
  </div>;
}

const rim = RINGS.at(-1)!;
const PLATTER = 0.97 * REACH; // as `.platter`
/** All that shows of it at rest: the outer ring's, below the platter. */
const RIM = SLICES.map(({ y, k }) => `0 ${dials(y)} 0 ${dials(k * rim.outer - PLATTER)} var(--rim)`).join(', ');

export function StemDial({ ref, className, songs, warm = 'to', tilted = false, loose = false, gives = false, hot = null, onHover, onPress, onTip }: {
  ref?: Ref<StemDialHandle>;
  /** Give it a size with `--dial`. */
  className?: string;
  /** The words on the rings. Leave them out below about 200 px, where they are only fuzz. */
  songs?: readonly [string, string];
  /** Which song has the steel, brass and red glass. The next one by default,
   *  since the accent means "coming in" on every desk. */
  warm?: 'from' | 'to';
  /** Leans it back, which shows a swap best. */
  tilted?: boolean;
  /** Can be tipped about with a mouse; it springs back when let go. */
  loose?: boolean;
  /** Gives a little under a mouse, and lifts the ring it is on. */
  gives?: boolean;
  /** The ring to pick out from the others. */
  hot?: StemName | null;
  onHover?: (stem: StemName | null) => void;
  onPress?: (stem: StemName) => void;
  /** It has just been tipped: `lean` has something to say until it is back. */
  onTip?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { lite } = useLiteMode();
  // Holding still is about the rings. The record itself still eases to its lean
  // in lite mode, so what is under way is asked of the deck, never told from this.
  const still = !!useReducedMotion() || lite;
  const last = useRef<DialState | null>(null);

  const paint = useRef<(state: DialState) => void>(() => {});
  const setSolid = (on: boolean) => {
    if (!root.current || root.current.hasAttribute('data-solid') === on) return;
    root.current.toggleAttribute('data-solid', on);
    if (last.current) paint.current(last.current);
  };
  /** Whether the record is on its way to or from a lean. Asking applies any style
   *  just written, so a move that is about to start counts. */
  const leaning = () => !!root.current?.querySelector(`.${styles.deck}`)?.getAnimations()
    .some(move => move instanceof CSSTransition && move.transitionProperty === 'transform');
  const leant = useRef(tilted);
  useLayoutEffect(() => {
    if (leant.current !== tilted && leaning()) root.current?.setAttribute('data-solid', '');
    leant.current = tilted;
  }, [tilted]);
  useLayoutEffect(() => {
    const host = root.current;
    if (!host) return;
    const all = <E extends HTMLElement | SVGElement>(selector: string) => [...host.querySelectorAll<E>(selector)];
    const turning = all<SVGElement>('[data-turns]');
    const under = host.querySelector<HTMLElement>('[data-under]');
    const platter = host.querySelector<HTMLElement>(`.${styles.platter}`);
    const glows = all<HTMLElement>(`.${styles.glow}`);
    const parts = RINGS.map(ring => ({
      ring,
      from: host.querySelector<HTMLElement>(`[data-stem="${ring.stem}"][data-side="from"]`)!,
      wall: host.querySelector<SVGElement>(`[data-stem="${ring.stem}"] .${styles.wall}`)!,
      to: host.querySelector<HTMLElement>(`[data-stem="${ring.stem}"][data-side="to"]`)!,
      meter: host.querySelector<SVGElement>(`[data-meter="${ring.stem}"]`)!,
      ghost: host.querySelector<SVGElement>(`[data-ghost="${ring.stem}"]`)!,
    }));
    // Most of the record stands still in most frames, and a write that changes
    // nothing still costs a style pass.
    const written = new Map<Element, Record<string, string>>();
    const put = (el: HTMLElement | SVGElement, name: string, value: string) => {
      const had = written.get(el) ?? {};
      if (had[name] === value) return;
      written.set(el, { ...had, [name]: value });
      if (name === 'stroke-dasharray') el.setAttribute(name, value);
      else el.style.setProperty(name, value);
    };
    paint.current = state => {
      last.current = state;
      const solid = host.hasAttribute('data-solid');
      const lift = (z: number) => {
        if (solid) return `translateZ(${dials(z)})`;
        const { y, k } = seenFlat(z, tilted ? TILT : 0);
        return `translateY(${dials(y)}) scale(${k.toFixed(5)})`;
      };
      for (const el of turning) put(el, 'transform', `rotate(${still ? 0 : state.turn}rad)`);
      for (const { ring, from, to, wall, meter, ghost } of parts) {
        const { since, share, muted } = state.rings[ring.stem];
        // Holding still: no push and no throw, one ring simply gives way.
        const pose = swapPose(still ? (since < 0 ? -1 : 1) : since);
        if (since < 0 && state.dissolve > 0) pose.to = { z: 0.2, opacity: state.dissolve };
        const hop = still || muted ? 0 : state.beat * ring.hop;
        for (const [el, { z, opacity }, seated] of [[from, pose.from, since < 0], [to, pose.to, since >= 0]] as const) {
          put(el, 'transform', lift(z + (seated ? hop : 0)));
          // Under the platter it is out of sight. Never `visibility`: hiding a
          // ring drops its picture, to be painted again as its swap starts.
          put(el, 'opacity', !solid && z < -0.01 ? '0' : opacity.toFixed(3));
          el.toggleAttribute('data-muted', muted);
        }
        // Flat, it is over the others because it is told so.
        put(from, 'z-index', !solid && pose.from.z > 0 ? '1' : 'auto');
        // Its whole thickness, so not before it is clear of the platter.
        put(wall, 'opacity', solid || !tilted || muted ? '0' : Math.max(0, Math.min(1, (pose.from.z - 2) / (THICK - 2))).toFixed(3));
        put(meter, 'stroke-dasharray', `${Math.max(0, Math.min(1, share)).toFixed(3)} 2`);
        put(meter, 'visibility', share > 0.002 ? 'visible' : 'hidden');
        ghost.toggleAttribute('data-on', muted);
      }
      for (const glow of glows) put(glow, '--voice', state.voice.toFixed(3));
      if (under) {
        put(under, 'opacity', state.waiting.toFixed(3));
        put(under, 'transform', `${lift(-7.5)} scale(${(1 + 0.08 * (still ? 1 : state.waiting)).toFixed(4)})`);
      }
      if (platter) {
        // The outer ring's thickness is painted, so it changes in a few steps.
        const { since, muted } = state.rings[rim.stem];
        const next = since >= (still ? 0 : -PUSH) ? 1 : Math.round(state.dissolve * 8) / 8;
        put(platter, '--rim', muted ? '#0000' : `color-mix(in srgb, var(--rim-to) ${next * 100}%, var(--rim-from))`);
      }
    };
    if (last.current) paint.current(last.current);
  }, [still, tilted]);

  const place = (e: PointerEvent<HTMLDivElement>): [number, number] => {
    const box = e.currentTarget.getBoundingClientRect();
    const unit = (2 * REACH) / box.width;
    return [(e.clientX - box.left) * unit - REACH, (e.clientY - box.top) * unit - REACH];
  };
  const under = (e: PointerEvent<HTMLDivElement>) => ringAt(...place(e), tilted ? TILT : 0);
  const held = useRef<{ x: number; y: number; moved: boolean; rx: number; ry: number } | null>(null);
  // Where the mouse has it leaning, while it is over the record.
  const given = useRef<{ rx: number; ry: number } | null>(null);
  const turnTo = (rx: number, ry: number) => {
    root.current?.style.setProperty('--rx', `${rx.toFixed(1)}deg`);
    root.current?.style.setProperty('--ry', `${ry.toFixed(1)}deg`);
  };
  const tipped = useRef(false);
  useImperativeHandle(ref, () => ({
    draw: state => paint.current(state),
    lean: () => {
      const deck = tipped.current && root.current?.querySelector(`.${styles.deck}`);
      if (!deck) return null;
      const { transform } = getComputedStyle(deck);
      const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform);
      if (!held.current && !given.current && Math.abs(matrix.m13) + Math.abs(matrix.m23) < 1e-4) tipped.current = false;
      return tipped.current ? matrix : null;
    },
  }), []);
  const settle = (e: TransitionEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.propertyName !== 'transform' || held.current || given.current) return;
    // A move cut short by the next one ends here too, with that one under way.
    if (!leaning()) setSolid(false);
  };
  const tip = () => {
    setSolid(true);
    if (tipped.current) return;
    tipped.current = true;
    onTip?.();
  };
  const letGo = () => {
    held.current = null;
    given.current = null;
    root.current?.removeAttribute('data-held');
    for (const name of ['--rx', '--ry']) root.current?.style.removeProperty(name);
    // With no spring back there is no end of one to wait for.
    if (!leaning()) setSolid(false);
  };
  const hold = (e: PointerEvent<HTMLDivElement>) => {
    if (!loose || e.pointerType === 'touch' || e.button !== 0) return;
    held.current = { x: e.clientX, y: e.clientY, moved: false, rx: given.current?.rx ?? (tilted ? TILT : 0), ry: given.current?.ry ?? 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const from = held.current;
    if (!from) {
      if (e.pointerType !== 'mouse') return;
      const stem = under(e);
      onHover?.(stem);
      if (!gives) return;
      if (stem) e.currentTarget.setAttribute('data-over', stem);
      else e.currentTarget.removeAttribute('data-over');
      if (still) {
        setSolid(true);
        return;
      }
      given.current = giveUnder(...place(e));
      turnTo(given.current.rx, given.current.ry);
      tip();
      return;
    }
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (!from.moved && Math.hypot(dx, dy) < 5) return;
    from.moved = true;
    tip();
    e.currentTarget.setAttribute('data-held', '');
    turnTo(Math.max(-60, Math.min(70, from.rx - dy * 0.5)), Math.max(-60, Math.min(60, from.ry + dx * 0.5)));
  };
  const release = (e: PointerEvent<HTMLDivElement>) => {
    const moved = held.current?.moved;
    if (held.current) letGo();
    const stem = moved ? null : under(e);
    if (stem) onPress?.(stem);
  };
  return <div ref={root} aria-hidden="true" className={cn(styles.dial, className)}
    data-tilted={tilted || undefined} data-hot={hot ?? undefined} data-still={still || undefined} data-pressable={onPress ? '' : undefined} data-loose={loose || undefined}
    onPointerDown={hold} onPointerMove={move} onPointerUp={release} onPointerCancel={letGo}
    onPointerLeave={() => {
      if (held.current) return;
      onHover?.(null);
      root.current?.removeAttribute('data-over');
      if (given.current || still) letGo();
    }}>
    <div className={styles.deck} onTransitionEnd={settle} onTransitionCancel={settle}>
      <div data-under="" className={cn(styles.under, styles[warm === 'to' ? rim.warm : rim.cool])} />
      {/* eslint-disable-next-line react/forbid-dom-props -- the thickness is worked out in geometry.ts, as custom properties */}
      <div className={styles.platter} style={{
        '--rim-slices': RIM,
        '--rim-from': `var(--edge-${warm === 'from' ? rim.warm : rim.cool})`,
        '--rim-to': `var(--edge-${warm === 'to' ? rim.warm : rim.cool})`,
      } as CSSProperties} />
      <svg viewBox={VIEW} className={styles.meters}>
        {RINGS.map(ring => <g key={ring.stem}>
          <circle r={ring.meter} className={styles.meterFrom} />
          <circle r={ring.meter} className={styles.meterTo} data-meter={ring.stem} pathLength="1" transform="rotate(-90)" strokeDasharray="0 2" />
          <circle r={(ring.inner + ring.outer) / 2} className={styles.ghost} data-ghost={ring.stem} />
        </g>)}
      </svg>
      {[...RINGS].reverse().flatMap(ring => (['from', 'to'] as const).map(side =>
        <Ring key={`${ring.stem}-${side}`} ring={ring} side={side} song={songs?.[side === 'from' ? 0 : 1]}
          material={side === warm ? ring.warm : ring.cool} />))}
      <div className={cn(styles.ring, styles.hub)}>
        <svg viewBox="-15 -15 30 30" data-turns="">
          <circle r="14.4" fill="#d9d6cf" />
          {RAYS.map((d, i) => <path key={d} d={d} fill={i % 2 ? '#161412' : '#ece6dc'} />)}
          <circle r="5.1" fill="#ece6dc" /><circle r="4.6" fill="#df3a34" />
        </svg>
      </div>
    </div>
  </div>;
}
