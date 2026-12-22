'use client';

import { memo, useId, type ReactNode, type Ref } from 'react';
import { cn } from '@/lib/cn';
import { LOOKS, type BulbKind, type BuddyMood, type Extra, type Eyes, type Look, type MouthKind } from './looks';
import type { Pose } from './motion';
import { add, apply, at, core, facesOf, flat, line, mul, pitchM, plane, r2, rollM, screen, yawM, type Box, type Frame, type Side, type V3 } from './space';
import styles from './BoothBuddy.module.css';

// DJ Doc, drawn standing in one Pose. The booth's mascot is a little monitor
// with a screen for a face, a speaker cone on each side and a record on its
// head. `full` puts a lab coat, a stethoscope and two hands under it and stands
// it on a turntable; the plain build is the head on two feet, which is all that
// reads at the size of a line of text.
//
// Every part is a solid in space.ts, projected and shaded for the way it faces,
// so it can be turned to any angle, its back included. Order is by hand, not by
// a depth buffer: a convex box drops its own hidden faces, and the few parts
// that can pass behind another (hands, headphone cups, the hat) say which side
// of it they are on.
//
// Colour comes from the theme (BoothBuddy.module.css). Loops that aren't about
// direction (breathing, blinking, the record) stay in CSS, where reduced motion
// and lite mode already stop them.

/** The viewer looks down on it by this many degrees. */
const CAMERA = 13;

// The head: half extents, and how far its corners are rounded.
const HW = 28;
const HH = 23;
const HD = 19;
const HEAD: Box = { c: [0, 0, 0], h: [HW, HH, HD] };
const HEAD_R = 6.5;

const LEG_BADGE = 9;
const LEG_FULL = 7;
const TORSO_H = 13;
const TORSO_W = 15.5;
const TORSO_D = 11;
/** The height of the chin above the floor. */
const CHIN = { badge: LEG_BADGE, full: LEG_FULL + TORSO_H * 2 - 1.5 };
/** The body only comes part of the way round after the head. */
const BODY_FOLLOW = 0.35;

const RECORD = { c: [-4, HH, 2] as V3, r: 15.5 };
const ANTENNA: V3 = [HW - 7.5, HH, -HD + 7.5];

// The face's artwork, in the front plane's own units (u across, v down).
const W = HW * 2;
const H = HH * 2;
const EYE_Y = 17;
const EYE_X = [W / 2 - 9.5, W / 2 + 9.5] as const;
const MOUTH = { x: W / 2, y: 28 };

/** The drawing's box, in its own units, for each build. */
const VIEW = {
  badge: { x: -44, y: -80, w: 88, h: 90 },
  full: { x: -62, y: -116, w: 124, h: 146 },
};
/** The head's width with its outline: what `size` maps to px. */
const SPAN = HW * 2 + 5;

type Art = Partial<Record<Side, (w: number, h: number) => ReactNode>>;

interface SolidProps {
  f: Frame;
  b: Box;
  /** Corner radius, and how heavy the pen round the outside is. */
  r: number;
  pen?: number;
  /** The class that paints it, and the one that paints its rounded edges. */
  tone?: string;
  edge?: string;
  /** Gradient id to paint the rounded edges with instead, so the far ones fall
   *  away. Opaque: the path is filled and stroked, and a see-through one would
   *  count twice where the two overlap. */
  falloff?: string;
  art?: Art;
}

/** A rounded box: its outline, its lit edges, then each face shaded for the way
 *  it points with that face's artwork on it. */
function Solid({ f, b, r, pen = 2, tone, edge, falloff, art }: SolidProps) {
  const d = core(f, b, r);
  const inset = r * 0.5;
  return (
    <>
      <path d={d} strokeWidth={(r + pen) * 2} className={styles.pen} />
      {falloff ? (
        <path d={d} strokeWidth={r * 2} fill={`url(#${falloff})`} stroke={`url(#${falloff})`} strokeLinejoin="round" />
      ) : (
        <path d={d} strokeWidth={r * 2} className={edge} />
      )}
      {facesOf(f, b).map(face => {
        const box = { x: inset, y: inset, width: face.w - inset * 2, height: face.h - inset * 2, rx: r * 0.8 };
        // Level at a face turned halfway to the lamp; brighter towards it,
        // darker away.
        const k = face.lit - 0.5;
        return (
          <g key={face.side} transform={face.t}>
            <rect {...box} className={tone} />
            <rect {...box} className={k > 0 ? styles.lit : styles.dim} opacity={r2(k > 0 ? k * 0.75 : Math.min(0.5, -k * 0.5))} />
            {art?.[face.side]?.(face.w, face.h)}
          </g>
        );
      })}
    </>
  );
}

/** An Archimedean spiral for the dizzy eyes, as a path. */
function spiral(cx: number, cy: number): string {
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= 28; i++) {
    const a = (i / 28) * Math.PI * 4.5;
    const r = 0.4 + (a / (Math.PI * 4.5)) * 4.4;
    out.push([r2(cx + Math.cos(a) * r), r2(cy + Math.sin(a) * r)]);
  }
  return line(out);
}

/** A four-point sparkle. */
const star = (x: number, y: number, s: number) =>
  `M${x} ${y - s}Q${x} ${y} ${x + s} ${y}Q${x} ${y} ${x} ${y + s}Q${x} ${y} ${x - s} ${y}Q${x} ${y} ${x} ${y - s}Z`;

function Eye({ kind, cx, side }: { kind: Eyes; cx: number; side: 0 | 1 }) {
  const y = EYE_Y;
  switch (kind) {
    case 'happy':
      return <path d={`M${cx - 4.5} ${y + 2.5}Q${cx} ${y - 4.5} ${cx + 4.5} ${y + 2.5}`} strokeWidth={2.8} className={styles.line} />;
    case 'closed':
      return <path d={`M${cx - 4.5} ${y}Q${cx} ${y + 3.5} ${cx + 4.5} ${y}`} strokeWidth={2.4} className={styles.line} />;
    case 'squeeze': {
      // > <
      const s = side === 0 ? 1 : -1;
      return <path d={`M${cx - 3.5 * s} ${y - 4}L${cx + 3 * s} ${y}L${cx - 3.5 * s} ${y + 4}`} strokeWidth={2.6} className={styles.line} />;
    }
    case 'wide':
      return (
        <>
          <rect x={cx - 5.5} y={y - 6} width="11" height="12" rx="2.5" className={styles.glow} />
          <rect x={cx - 2} y={y - 1.5} width="4" height="4.5" rx="1" className={styles.screen} />
        </>
      );
    case 'swirl':
      return <path d={spiral(cx, y)} strokeWidth={1.4} className={styles.line} />;
    case 'quizzical':
      return side === 1 ? (
        <rect x={cx - 4.5} y={y - 6} width="9" height="11" rx="2.2" className={styles.glow} />
      ) : (
        <rect x={cx - 3.5} y={y - 3.5} width="7" height="8" rx="2" className={styles.glow} />
      );
    case 'up':
      return <rect x={cx - 2} y={y - 7} width="7" height="9" rx="2" className={styles.glow} />;
    default:
      return <rect x={cx - 3.5} y={y - 4.5} width="7" height="9" rx="2" className={styles.glow} />;
  }
}

function Mouth({ kind }: { kind: MouthKind }) {
  const { x, y } = MOUTH;
  switch (kind) {
    case 'grin':
      return <path d={`M${x - 8} ${y - 2.5}H${x + 8}Q${x + 7.5} ${y + 6.5} ${x} ${y + 6.5}Q${x - 7.5} ${y + 6.5} ${x - 8} ${y - 2.5}Z`} className={styles.glow} />;
    case 'talk':
      return <rect x={x - 5.5} y={y - 3.5} width="11" height="7.5" rx="3" className={cn(styles.glow, styles.talk)} />;
    case 'o':
      return <ellipse cx={x} cy={y} rx="3" ry="3.5" className={styles.glow} />;
    case 'gasp':
      return <ellipse cx={x} cy={y + 0.5} rx="4" ry="5" className={styles.glow} />;
    case 'wavy':
      return <path d={`M${x - 7} ${y}Q${x - 3.5} ${y - 3} ${x} ${y}Q${x + 3.5} ${y + 3} ${x + 7} ${y}`} strokeWidth={2.2} className={styles.line} />;
    case 'small':
      return <ellipse cx={x} cy={y} rx="2.3" ry="1.6" className={styles.glow} />;
    case 'flat':
      return <path d={`M${x - 4.5} ${y}H${x + 4.5}`} strokeWidth={2.4} className={styles.line} />;
    default:
      return <path d={`M${x - 6.5} ${y - 1.5}Q${x} ${y + 4.5} ${x + 6.5} ${y - 1.5}`} strokeWidth={2.6} className={styles.line} />;
  }
}

function Brows({ kind }: { kind: 'worried' | 'raised' }) {
  const [l, r] = EYE_X;
  const y = EYE_Y - 7;
  if (kind === 'raised') {
    return <path d={`M${r - 4.5} ${y - 1}Q${r} ${y - 4.5} ${r + 4.5} ${y - 1}`} strokeWidth={1.8} className={styles.line} />;
  }
  return (
    <path
      d={`M${l - 4} ${y + 2}L${l + 3.5} ${y - 2.5}M${r - 3.5} ${y - 2.5}L${r + 4} ${y + 2}`}
      strokeWidth={2}
      className={styles.line}
    />
  );
}

/** The face: a screen set into the front, lit by the mood. The features slide
 *  behind the glass with the eyes, and the reflection slides over it against
 *  the turn, which is most of what makes the glass look like glass. */
function FaceArt({ look, pose, glass, glowId }: { look: Look; pose: Pose; glass: string; glowId: string }) {
  const blinks = look.eyes === 'dot' || look.eyes === 'up' || look.eyes === 'quizzical';
  const ex = r2(pose.eyeX * 4.2);
  const ey = r2(pose.eyeY * 2.4);
  const slide = r2(-pose.yaw * 0.32);
  return (
    <>
      <rect x="4.4" y="4.4" width={W - 8.8} height={H - 12.8} rx="6.4" className={styles.bezel} />
      <rect x="5.6" y="5.6" width={W - 11.2} height={H - 15.2} rx="5.4" className={styles.screen} />
      <rect x="5.6" y="5.6" width={W - 11.2} height={H - 15.2} rx="5.4" fill={`url(#${glowId})`} />
      <g clipPath={`url(#${glass})`}>
        <g transform={`translate(${ex} ${ey})`}>
          {look.cheeks && (
            <>
              <ellipse cx="12.5" cy="25.5" rx="3.6" ry="2" className={styles.cheek} />
              <ellipse cx={W - 12.5} cy="25.5" rx="3.6" ry="2" className={styles.cheek} />
            </>
          )}
          <g className={cn(blinks && styles.blink, look.eyes === 'scan' && styles.scan)}>
            {EYE_X.map((cx, i) => (
              <Eye key={i} kind={look.eyes} cx={cx} side={i as 0 | 1} />
            ))}
          </g>
          {look.brows && <Brows kind={look.brows} />}
          {/* The mouth sits nearer the glass, so it slides less. */}
          <g transform={`translate(${r2(-ex * 0.3)} ${r2(-ey * 0.3)})`}>
            <Mouth kind={look.mouth} />
          </g>
        </g>
        <path d={`M${10 + slide} 4H${23 + slide}L${10 + slide} 40H${-3 + slide}ZM${27 + slide} 4H${30 + slide}L${17 + slide} 40H${14 + slide}Z`} className={styles.gloss} />
      </g>
      {/* The chin: a level meter, three bars lit at rest. */}
      {[0, 1, 2, 3, 4].map(i => (
        <rect
          key={i}
          x={W / 2 - 11 + i * 4.6}
          y={H - 6.2}
          width="3.4"
          height="2.6"
          rx="0.6"
          className={cn(i < 3 ? styles.meterOn : styles.meterOff, look.spin && styles[`meter${i}`])}
        />
      ))}
    </>
  );
}

/** A speaker cone, one on each side of the head. */
function ConeArt(w: number, h: number) {
  const x = w / 2;
  const y = h / 2;
  return (
    <>
      <circle cx={x} cy={y} r="13.5" className={styles.coneRim} />
      <circle cx={x} cy={y} r="11.6" className={styles.cone} />
      <circle cx={x} cy={y} r="8.4" strokeWidth={0.9} className={styles.coneFold} />
      <circle cx={x} cy={y} r="4.4" className={styles.coneCap} />
      <circle cx={x - 1.3} cy={y - 1.4} r="1.3" className={styles.shine} />
    </>
  );
}

/** Round the back: vents, a maker's plate and the two jacks. */
function BackArt(w: number, h: number) {
  return (
    <>
      {[10, 14.5, 19].map(v => <rect key={v} x="12" y={v} width={w - 24} height="2.2" rx="1.1" className={styles.slot} />)}
      <rect x={w / 2 - 14} y="26" width="28" height="8" rx="1.6" className={styles.plate} />
      <text x={w / 2} y="32" fontSize={5.6} fontWeight={800} letterSpacing="0.12em" textAnchor="middle" className={styles.plateText}>DJ DOC</text>
      <circle cx={w / 2 - 5} cy={h - 7} r="2" className={styles.bulb} />
      <circle cx={w / 2 + 5} cy={h - 7} r="2" className={styles.cheek} />
    </>
  );
}

/** The record it wears, lying on top of the head, so it turns in its space. */
function RecordHat({ f, spin, cover, clip, scratch }: { f: Frame; spin: boolean; cover: string | null; clip: string; scratch: number }) {
  const { c, r } = RECORD;
  const disc = (lift: number) => plane(f, add(c, [0, lift, 0]), [1, 0, 0], [0, 0, 1]);
  return (
    <g data-part="record">
      <circle transform={disc(0.4)} r={r + 1.7} className={styles.penFill} />
      <circle transform={disc(1.6)} r={r + 1.7} className={styles.penFill} />
      <g transform={disc(2.8)}>
        <circle r={r} className={styles.vinyl} />
        {/* The sheen is the room's light, so it stays put while the disc turns. */}
        <path d={`M0 0L${r2(-r * 0.95)} ${r2(-r * 0.3)}A${r} ${r} 0 0 1 ${r2(-r * 0.6)} ${r2(-r * 0.8)}ZM0 0L${r2(r * 0.95)} ${r2(r * 0.3)}A${r} ${r} 0 0 1 ${r2(r * 0.6)} ${r2(r * 0.8)}Z`} className={styles.sheen} />
        <g key={scratch} className={cn(scratch > 0 && styles.scratch)}>
          <g className={cn(spin && styles.spin)}>
            <circle r={r * 0.82} strokeWidth={0.6} className={styles.groove} />
            <circle r={r * 0.62} strokeWidth={0.6} className={styles.groove} />
            <circle r={6.2} className={styles.label} />
            {cover && <image href={cover} x={-6.2} y={-6.2} width={12.4} height={12.4} preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clip})`} />}
            {!cover && <circle cx={3.4} cy={-2} r={1.2} className={styles.vinyl} />}
            <circle r={0.9} className={styles.penFill} />
          </g>
        </g>
      </g>
    </g>
  );
}

function Antenna({ f, bulb, sway }: { f: Frame; bulb: BulbKind; sway: number }) {
  const [bx, by] = screen(f, ANTENNA);
  const [kx, ky] = screen(f, add(ANTENNA, [0, 8, 0]));
  const [tx, ty0] = screen(f, add(ANTENNA, [0, 15, 0]));
  const x = r2(tx + sway);
  const y = r2(ty0 + Math.abs(sway) * 0.25);
  const d = `M${bx} ${by}Q${kx} ${ky} ${x} ${y}`;
  const paint = bulb === 'alarm' ? styles.alarmBulb : bulb === 'dim' ? styles.dimBulb : styles.bulb;
  return (
    <g data-part="antenna">
      <path d={d} strokeWidth={4.6} className={styles.stalkPen} />
      <path d={d} strokeWidth={2.2} className={styles.stalk} />
      {(bulb === 'pulse' || bulb === 'alarm') && <circle cx={x} cy={y} r="4.6" className={cn(paint, styles.halo)} />}
      <circle cx={x} cy={y} r="6" className={styles.penFill} />
      <circle cx={x} cy={y} r="4.6" className={cn(paint, bulb === 'blink' && styles.flash, bulb === 'alarm' && styles.alarm)} />
      <circle cx={r2(x - 1.5)} cy={r2(y - 1.6)} r="1.4" className={styles.shine} />
      {/* A thumb-sized target for a poke. */}
      <circle cx={x} cy={y} r="9" className={styles.hit} />
    </g>
  );
}

const BAND_R = { x: HW + 4, y: HH + 9 };

/** A cup and the length of band above it, on one side of the head. */
function Cup({ f, side }: { f: Frame; side: -1 | 1 }) {
  const band: Array<[number, number]> = [];
  for (let i = 0; i <= 4; i++) band.push(screen(f, bandAt(side === -1 ? (i / 4) * 0.27 : 1 - (i / 4) * 0.27)));
  return (
    <>
      <path d={line(band)} strokeWidth={7} className={styles.bandPen} />
      <path d={line(band)} strokeWidth={4} className={styles.band} />
      <Solid
        f={f}
        b={{ c: [side * (HW + 3), -2, 0], h: [4.5, 11, 9.5] }}
        r={4}
        pen={1.6}
        tone={styles.metal}
        edge={styles.metalEdge}
        art={{ [side === 1 ? 'right' : 'left']: (w: number, h: number) => (
          <>
            <circle cx={w / 2} cy={h / 2} r="5.6" className={styles.bulb} />
            <circle cx={w / 2} cy={h / 2} r="2.4" className={styles.metal} />
          </>
        ) }}
      />
    </>
  );
}

/** A point on the headband, 0 at the viewer's left cup to 1 at the right. */
function bandAt(t: number): V3 {
  const a = Math.PI * t;
  // Squared off, to clear the corners of a square head.
  const s = Math.sin(a) ** 0.55;
  const c = Math.cos(a);
  return [-Math.sign(c) * Math.abs(c) ** 0.55 * BAND_R.x, s * BAND_R.y, 0];
}

function Band({ f }: { f: Frame }) {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= 12; i++) pts.push(screen(f, bandAt(0.24 + (i / 12) * 0.52)));
  return (
    <>
      <path d={line(pts)} strokeWidth={7} className={styles.bandPen} />
      <path d={line(pts)} strokeWidth={4} className={styles.band} />
    </>
  );
}

/** What floats round the head. Placed from the middle of the head on screen,
 *  on the side it is turned away from, so it never covers its face. */
function ExtraArt({ kind, x, y, face }: { kind: Extra; x: number; y: number; face: -1 | 1 }) {
  const away = -face;
  switch (kind) {
    case 'zz':
      return (
        <g transform={`translate(${x + 34} ${y - 24})`}>
          <text fontSize={13} fontWeight={800} className={cn(styles.zz, styles.z1)}>z</text>
          <text x="8" y="-10" fontSize={17} fontWeight={800} className={cn(styles.zz, styles.z2)}>z</text>
        </g>
      );
    case 'sweat':
      return (
        <g transform={`translate(${x + away * 38} ${y - 16})`}>
          <path d="M0 -6.5C-2.7 -2.5 -4.4 0 -4.4 2.2A4.4 4.4 0 0 0 4.4 2.2C4.4 0 2.7 -2.5 0 -6.5Z" strokeWidth={1} className={cn(styles.drop, styles.drip)} />
        </g>
      );
    case 'dots':
      return (
        <g transform={`translate(${x + 37} ${y - 25})`}>
          <circle r="2.2" className={cn(styles.spark, styles.dot1)} />
          <circle cx="6" cy="-7" r="2.9" className={cn(styles.spark, styles.dot2)} />
          <circle cx="13" cy="-15" r="3.7" className={cn(styles.spark, styles.dot3)} />
        </g>
      );
    case 'sparkle':
      return (
        <g transform={`translate(${x} ${y})`}>
          <path d={star(-41, -23, 6)} className={cn(styles.spark, styles.twinkle)} />
          <path d={star(43, -17, 4.8)} className={cn(styles.spark, styles.twinkle2)} />
        </g>
      );
    case 'question':
      return (
        <text x={x + 34} y={y - 24} fontSize={20} fontWeight={800} className={cn(styles.spark, styles.bob)}>?</text>
      );
    case 'waves':
      return (
        <g transform={`translate(${x + face * 38} ${y + 5}) scale(${face} 1)`}>
          <path d="M0 -7Q4.5 0 0 7" strokeWidth={2.2} className={cn(styles.wave, styles.wave1)} />
          <path d="M5 -12Q12 0 5 12" strokeWidth={2.2} className={cn(styles.wave, styles.wave2)} />
        </g>
      );
    case 'stars':
      return (
        <g transform={`translate(${x} ${y - 31})`}>
          <g className={styles.orbit}>
            <ellipse rx="27" ry="8" strokeWidth={0.9} className={styles.ring} />
            <path d={star(-25, 1, 4.2)} className={styles.spark} />
            <path d={star(16, -6, 3.6)} className={styles.spark} />
            <path d={star(11, 7, 3.1)} className={styles.spark} />
          </g>
        </g>
      );
  }
}

/** The lab coat: a shirt in the V, lapels, buttons and a scope on the pocket. */
function CoatFront(w: number, h: number) {
  const m = w / 2;
  return (
    <>
      <path d={`M${m - 7} 1.5H${m + 7}L${m} 13Z`} className={styles.shirt} />
      <path d={`M${m - 8} 1.5L${m} 14L${m + 8} 1.5M${m} 14V${h - 2}`} strokeWidth={1.1} className={styles.seam} />
      <circle cx={m + 2.4} cy={h - 3.4} r="0.9" className={styles.seamFill} />
      <rect x={m + 4.5} y="10.5" width="8" height="6.6" rx="1.2" strokeWidth={0.9} className={styles.pocket} />
      <path d={`M${m + 5.4} 14H${m + 7}L${m + 8} 11.8L${m + 9.2} 15.8L${m + 10} 14H${m + 11.6}`} strokeWidth={0.8} className={styles.trace} />
    </>
  );
}

function CoatBack(w: number, h: number) {
  return (
    <>
      <path d={`M${w / 2} ${h * 0.55}V${h - 1.5}`} strokeWidth={1.1} className={styles.seam} />
      <path d={`M${w / 2 - 6} ${h * 0.42}H${w / 2 + 6}`} strokeWidth={1.6} className={styles.seam} />
    </>
  );
}

const smooth = (a: readonly number[], k: readonly number[], b: readonly number[]) => `M${a[0]} ${a[1]}Q${k[0]} ${k[1]} ${b[0]} ${b[1]}`;

/** Pegs round the platter's rim, the strobe dots of a real one: they are what
 *  shows it turning. */
const DOTS = 28;
const PLATTER = { r: 41, h: 6 };

/** The turntable it stands on. Its deck turns with the figure. */
function Platter({ floor }: { floor: Frame }) {
  const disc = (y: number) => plane(floor, [0, y, 0], [1, 0, 0], [0, 0, 1]);
  const dots: ReactNode[] = [];
  for (let i = 0; i < DOTS; i++) {
    const a = (i / DOTS) * Math.PI * 2;
    const p: V3 = [Math.sin(a) * PLATTER.r, -PLATTER.h * 0.5, Math.cos(a) * PLATTER.r];
    const z = apply(floor.m, [Math.sin(a), 0, Math.cos(a)])[2];
    if (z < 0.08) continue;
    const [x, y] = screen(floor, p);
    dots.push(<ellipse key={i} cx={x} cy={y} rx={r2(1.5 * z)} ry="1.4" className={styles.strobe} />);
  }
  const ry = PLATTER.r * Math.sin((CAMERA * Math.PI) / 180);
  const top = 0;
  const low = r2(PLATTER.h * Math.cos((CAMERA * Math.PI) / 180));
  const R = PLATTER.r;
  const rim = (r: number, k: number) => `M${-r} ${top}A${r} ${r2(k)} 0 0 1 ${r} ${top}V${low}A${r} ${r2(k)} 0 0 1 ${-r} ${low}Z`;
  return (
    <g data-part="platter">
      <ellipse cy={low + 5} rx={R + 7} ry={r2(ry + 5)} className={styles.shadow} />
      <path d={rim(R, ry)} strokeWidth={3.6} className={styles.pen} />
      <path d={rim(R, ry)} className={styles.metal} />
      {dots}
      <g transform={disc(0)}>
        <circle r={R} className={styles.metalEdge} strokeWidth={0} />
        <circle r={R - 2} className={styles.vinyl} />
        {[36, 32, 28, 24].map(r => <circle key={r} r={r} strokeWidth={0.7} className={styles.groove} />)}
        <circle r={19} className={styles.label} />
        <path d="M0 -19V-39M0 19V39" strokeWidth={1.4} className={styles.groove} />
      </g>
    </g>
  );
}

export interface FigureProps {
  mood: BuddyMood;
  pose: Pose;
  /** px of the head, front on; everything scales from it. */
  size: number;
  full?: boolean;
  /** Art for the record's label. */
  cover?: string | null;
  /** Bumped each time the record is scratched. */
  scratch?: number;
  /** Bob in time: the caller sets `--bb-beat` on the svg. */
  groove?: boolean;
  ref?: Ref<SVGSVGElement>;
  className?: string;
}

export default memo(function Figure({ mood, pose, size, full = false, cover = null, scratch = 0, groove = false, ref, className }: FigureProps) {
  const uid = useId();
  const id = (k: string) => `${uid}${k}`;
  const look = LOOKS[mood] ?? LOOKS.content;
  const view = full ? VIEW.full : VIEW.badge;
  const s = size / SPAN;

  const camera = pitchM(-CAMERA);
  const body: Frame = { m: mul(camera, yawM(pose.turn + pose.yaw * BODY_FOLLOW)), o: [0, 0, 0] };
  const headM = mul(mul(mul(camera, yawM(pose.turn + pose.yaw)), pitchM(pose.pitch)), rollM(pose.roll));
  const neck = apply(camera, [0, full ? CHIN.full : CHIN.badge, 0]);
  const head: Frame = { m: headM, o: add(neck, apply(headM, [0, HH, 0])) };

  const [hx, hy] = flat(head.o);
  const nose = apply(headM, [0, 0, 1]);
  const rightOut = apply(headM, [1, 0, 0])[2] > 0;
  const hatOnTop = apply(headM, [0, 1, 0])[2] > 0;

  const hat = (
    <>
      {/* The antenna stands behind the record; turned round, it's in front. */}
      {nose[2] >= 0 && <Antenna f={head} bulb={look.bulb} sway={pose.sway} />}
      <RecordHat f={head} spin={!!look.spin} cover={cover} clip={id('label')} scratch={scratch} />
      {nose[2] < 0 && <Antenna f={head} bulb={look.bulb} sway={pose.sway} />}
    </>
  );

  const leg = full ? LEG_FULL : LEG_BADGE;
  const legs = [-1, 1].map(side => ({ side, z: at(body, [side * 8, 0, 0])[2] })).sort((a, b) => a.z - b.z);

  // Arms: from the shoulder, bending out and down, to a mitt.
  const chest: V3 = [0, LEG_FULL + TORSO_H, 0];
  const arms = full
    ? pose.hands.map((hand, i) => {
      const side = i === 0 ? -1 : 1;
      const shoulder = add(chest, [side * (TORSO_W - 1), 5, 0]);
      const palm = add(chest, hand);
      const elbow: V3 = [
        (shoulder[0] + palm[0]) / 2 + side * 7,
        (shoulder[1] + palm[1]) / 2 - 6,
        (shoulder[2] + palm[2]) / 2 - 1,
      ];
      const depth = at(body, [palm[0] * 0.7 + shoulder[0] * 0.3, chest[1], palm[2] * 0.7])[2] - at(body, chest)[2];
      const d = smooth(screen(body, shoulder), screen(body, elbow), screen(body, palm));
      const [px, py] = screen(body, palm);
      return {
        key: i,
        front: depth > -1,
        raised: hand[1] > 6,
        node: (
          <g key={i} data-part="body">
            <path d={d} strokeWidth={12.4} className={styles.sleevePen} />
            <path d={d} strokeWidth={9} className={styles.sleeve} />
            <circle cx={px} cy={py} r="7" className={styles.penFill} />
            <circle cx={px} cy={py} r="5.4" className={styles.mitt} />
            <circle cx={r2(px - 1.6)} cy={r2(py - 1.8)} r="1.5" className={styles.shine} />
          </g>
        ),
      };
    })
    : [];
  const armsWhere = (front: boolean, raised?: boolean) =>
    arms.filter(a => a.front === front && (raised === undefined || a.raised === raised)).map(a => a.node);

  // The stethoscope hangs on the chest, or reaches out when it is listening.
  const chestOut = apply(body.m, [0, 0, 1])[2] > 0.12;
  let scope: ReactNode = null;
  if (full && chestOut) {
    const p = (v: V3) => screen(body, add(chest, v));
    const fork = p([0, 0, TORSO_D + 1.6]);
    const tubes = [
      smooth(p([-10, 11, 5]), p([-10, 1, TORSO_D + 2]), fork),
      smooth(p([10, 11, 5]), p([10, 1, TORSO_D + 2]), fork),
    ];
    const reach = look.eyes === 'scan';
    const end: V3 = reach ? add(pose.hands[1], [0, 0, 5]) : [-5.5, -6, TORSO_D + 1.2];
    tubes.push(smooth(fork, p(reach ? [12, -14, TORSO_D + 8] : [0, -8, TORSO_D + 2]), p(end)));
    const [ex, ey] = p(end);
    const bell = (
      <>
        <circle cx={ex} cy={ey} r="5.4" className={styles.penFill} />
        <circle cx={ex} cy={ey} r="4.2" className={styles.bell} />
        <circle cx={ex} cy={ey} r="2.1" className={styles.bulb} />
      </>
    );
    scope = (
      <>
        {tubes.map((d, i) => <path key={i} d={d} strokeWidth={2.4} className={styles.tube} />)}
        {bell}
      </>
    );
  }

  return (
    <svg
      ref={ref}
      aria-hidden="true"
      focusable="false"
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      width={r2(view.w * s)}
      height={r2(view.h * s)}
      className={cn('v3-buddy', styles.root, className)}
      data-mood={mood}
    >
      <defs>
        <linearGradient id={id('body')} x1="0" y1="0" x2="0.85" y2="1">
          <stop offset="0.3" className={styles.bodyNear} />
          <stop offset="1" className={styles.bodyFar} />
        </linearGradient>
        <linearGradient id={id('coat')} x1="0" y1="0" x2="0.85" y2="1">
          <stop offset="0.3" className={styles.coatNear} />
          <stop offset="1" className={styles.coatFar} />
        </linearGradient>
        <radialGradient id={id('glow')} cx="0.5" cy="0.45" r="0.7">
          <stop offset="0" className={styles.glowStop} stopOpacity="0.26" />
          <stop offset="1" className={styles.glowStop} stopOpacity="0" />
        </radialGradient>
        <clipPath id={id('glass')}><rect x="5.6" y="5.6" width={W - 11.2} height={H - 15.2} rx="5.4" /></clipPath>
        <clipPath id={id('label')}><circle r="6.2" /></clipPath>
      </defs>

      {full ? <Platter floor={{ m: mul(camera, yawM(pose.turn)), o: [0, 0, 0] }} /> : <ellipse cy="1" rx="27" ry="7" className={styles.shadow} />}

      <g className={groove && (look.move === 'breathe' || look.move === 'nod') ? styles.groovy : styles[look.move]}>
        {legs.map(({ side }) => (
          <Solid
            key={side}
            f={body}
            b={{ c: [side * (full ? 7.5 : 12), leg / 2 + 0.5, 1], h: [4.8, leg / 2 + 1.5, 6] }}
            r={2.6}
            pen={1.8}
            tone={styles.metal}
            edge={styles.metalEdge}
          />
        ))}

        {full && (
          <>
            {armsWhere(false)}
            <g data-part="body">
              <Solid
                f={body}
                b={{ c: chest, h: [TORSO_W, TORSO_H, TORSO_D] }}
                r={5}
                pen={1.8}
                tone={styles.coat}
                falloff={id('coat')}
                art={{ front: CoatFront, back: CoatBack }}
              />
              {scope}
            </g>
            {armsWhere(true, false)}
          </>
        )}

        <g data-part="face">
          {look.headphones && <Cup f={head} side={rightOut ? -1 : 1} />}
          {!hatOnTop && hat}
          <Solid
            f={head}
            b={HEAD}
            r={HEAD_R}
            tone={styles.body}
            falloff={id('body')}
            art={{
              front: () => <FaceArt look={look} pose={pose} glass={id('glass')} glowId={id('glow')} />,
              back: BackArt,
              left: ConeArt,
              right: ConeArt,
            }}
          />
          {hatOnTop && hat}
          {look.headphones && (
            <>
              <Band f={head} />
              <Cup f={head} side={rightOut ? 1 : -1} />
            </>
          )}
        </g>
        {full && armsWhere(true, true)}
        {look.extra && <ExtraArt kind={look.extra} x={hx} y={hy} face={nose[0] < 0 ? -1 : 1} />}
      </g>
    </svg>
  );
});
