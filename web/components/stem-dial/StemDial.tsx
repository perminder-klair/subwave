'use client';

// The stem dial (geometry.ts has its shape and rules). It paints one moment
// through its handle's `draw` and keeps no clock, so its owner can play or scrub
// it. The layers are built once; a frame writes only transform, opacity and the
// meter lines, through the DOM, never React state.
//
// It is a picture: hidden from a screen reader, and out of the keyboard's way.
// Whoever shows it also says what it says in words, with a real button for
// anything a press on a ring does.
//
// The light on the metal stays put and only the names and cut patterns turn. If
// the shine turned too, it would stop reading as metal. The disc in the middle
// is the station's own mark: it is never swapped, muted or recoloured.

import { useId, useImperativeHandle, useLayoutEffect, useRef, type PointerEvent, type Ref } from 'react';
import { useReducedMotion } from 'motion/react';
import { cn } from '@/lib/cn';
import { useLiteMode } from '@/hooks/useLiteMode';
import type { StemName } from '../admin/mixing-desk/stem-preview';
import { REACH, RINGS, ringAt, swapPose, type DialRing } from './geometry';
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
  /** How loud the singing is, 0 to 1. It lights the glass. */
  voice: number;
}
export interface StemDialHandle { draw(state: DialState): void }

const TILT = 50; // degrees, as StemDial.module.css `[data-tilted]`
const TAU = Math.PI * 2;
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
  return <div className={cn(styles.ring, styles[material])} data-stem={ring.stem} data-side={side}>
    {[1, 2, 3, 4].map(n => <div key={n} className={styles.edge} data-layer={n} />)}
    <div className={styles.face}>
      {ring.stem === 'vocals' && <><div className={styles.glow} /><div className={styles.glint} /></>}
      <svg viewBox={VIEW} data-turns="">
        <defs><path id={id} d={`M${-r} 0A${r} ${r} 0 0 0 ${r} 0`} /></defs>
        <Cut stem={ring.stem} />
        {song && Array.from({ length: ring.copies }, (_, i) =>
          <text key={i} className={styles.name} fontSize={ring.size} letterSpacing=".6" textAnchor="middle" transform={`rotate(${(360 / ring.copies) * i})`}>
            <textPath href={`#${id}`} startOffset="50%">{`${song} · ${ring.label}`}</textPath>
          </text>)}
      </svg>
    </div>
  </div>;
}

export function StemDial({ ref, className, songs, warm = 'to', tilted = false, loose = false, hot = null, onHover, onPress }: {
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
  /** The ring to pick out from the others. */
  hot?: StemName | null;
  onHover?: (stem: StemName | null) => void;
  onPress?: (stem: StemName) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { lite } = useLiteMode();
  const still = !!useReducedMotion() || lite;
  const last = useRef<DialState | null>(null);

  const paint = useRef<(state: DialState) => void>(() => {});
  useLayoutEffect(() => {
    const host = root.current;
    if (!host) return;
    const all = <E extends HTMLElement | SVGElement>(selector: string) => [...host.querySelectorAll<E>(selector)];
    const turning = all<SVGElement>('[data-turns]');
    const under = host.querySelector<HTMLElement>('[data-under]');
    const glows = all<HTMLElement>(`.${styles.glow}`);
    const parts = RINGS.map(ring => ({
      ring,
      from: host.querySelector<HTMLElement>(`[data-stem="${ring.stem}"][data-side="from"]`)!,
      to: host.querySelector<HTMLElement>(`[data-stem="${ring.stem}"][data-side="to"]`)!,
      meter: host.querySelector<SVGElement>(`[data-meter="${ring.stem}"]`)!,
      ghost: host.querySelector<SVGElement>(`[data-ghost="${ring.stem}"]`)!,
    }));
    const lift = (z: number) => `translateZ(calc(var(--dial) * ${(z / (2 * REACH)).toFixed(5)}))`;
    paint.current = state => {
      last.current = state;
      for (const el of turning) el.style.transform = `rotate(${still ? 0 : state.turn}rad)`;
      for (const { ring, from, to, meter, ghost } of parts) {
        const { since, share, muted } = state.rings[ring.stem];
        // Holding still: no push and no throw, one ring simply gives way.
        const pose = swapPose(still ? (since < 0 ? -1 : 1) : since);
        if (since < 0 && state.dissolve > 0) pose.to = { z: 0.2, opacity: state.dissolve };
        const hop = still || muted ? 0 : state.beat * ring.hop;
        for (const [el, { z, opacity }, seated] of [[from, pose.from, since < 0], [to, pose.to, since >= 0]] as const) {
          el.style.transform = lift(z + (seated ? hop : 0));
          el.style.opacity = opacity.toFixed(3);
          el.style.visibility = opacity <= 0 ? 'hidden' : 'visible';
          el.toggleAttribute('data-muted', muted);
        }
        meter.setAttribute('stroke-dasharray', `${Math.max(0, Math.min(1, share)).toFixed(4)} 2`);
        meter.style.visibility = share > 0.002 ? 'visible' : 'hidden';
        ghost.toggleAttribute('data-on', muted);
      }
      for (const glow of glows) glow.style.opacity = state.voice.toFixed(3);
      if (under) {
        under.style.opacity = state.waiting.toFixed(3);
        under.style.transform = `${lift(-7.5)} scale(${(1 + 0.08 * (still ? 1 : state.waiting)).toFixed(4)})`;
      }
    };
    if (last.current) paint.current(last.current);
  }, [still]);
  useImperativeHandle(ref, () => ({ draw: state => paint.current(state) }), []);

  const under = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const unit = (2 * REACH) / box.width;
    return ringAt((e.clientX - box.left) * unit - REACH, (e.clientY - box.top) * unit - REACH, tilted ? TILT : 0);
  };
  const rim = RINGS.at(-1)!;
  const held = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const letGo = () => {
    held.current = null;
    root.current?.removeAttribute('data-held');
    for (const name of ['--rx', '--ry']) root.current?.style.removeProperty(name);
  };
  const hold = (e: PointerEvent<HTMLDivElement>) => {
    if (!loose || e.pointerType === 'touch' || e.button !== 0) return;
    held.current = { x: e.clientX, y: e.clientY, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const from = held.current;
    if (!from) {
      if (e.pointerType === 'mouse') onHover?.(under(e));
      return;
    }
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (!from.moved && Math.hypot(dx, dy) < 5) return;
    from.moved = true;
    const { style } = e.currentTarget;
    e.currentTarget.setAttribute('data-held', '');
    style.setProperty('--rx', `${Math.max(-60, Math.min(70, (tilted ? TILT : 0) - dy * 0.5)).toFixed(1)}deg`);
    style.setProperty('--ry', `${Math.max(-60, Math.min(60, dx * 0.5)).toFixed(1)}deg`);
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
    onPointerLeave={() => { if (!held.current) onHover?.(null); }}>
    <div className={styles.deck}>
      <div data-under="" className={cn(styles.under, styles[warm === 'to' ? rim.warm : rim.cool])} />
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
        <svg viewBox={VIEW} data-turns="">
          <circle r="14.4" fill="#d9d6cf" />
          {RAYS.map((d, i) => <path key={d} d={d} fill={i % 2 ? '#161412' : '#ece6dc'} />)}
          <circle r="5.1" fill="#ece6dc" /><circle r="4.6" fill="#df3a34" />
        </svg>
      </div>
    </div>
  </div>;
}
