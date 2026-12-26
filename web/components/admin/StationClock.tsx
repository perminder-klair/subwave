'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { cn } from '@/lib/cn';
import type { StationLocale } from '@/lib/format';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../ui/hover-card';
import { clockFace, secondsAt, viewerTime, type ClockFace } from './station-clock';
import styles from './StationClock.module.css';

// The station's clock in the top bar, a broadcast studio's: a small dial whose
// rim fills with the seconds, and minutes and hours that roll. The seconds only
// change: a roll a second had every admin page drawing for a quarter of its
// life. In the last five seconds of
// an hour and on the hour it pulses with the six pips. Hovering (or focusing)
// it brings down the full dial, with a lamp for every second.
//
// It waits for the station's timezone before it says anything, and measures the
// flex slot it is given to choose the date and time, the time, or the dial
// alone: viewport breakpoints miss the sidebar's and the breadcrumb's widths.

interface StationClockProps {
  tz: string | null;
  locale: StationLocale;
  /** The show on air, for the card. */
  show?: string | null;
}

const PLACEHOLDER = '--:--:--';
const TEXT = 'inline-flex items-center gap-2 text-[12px] font-bold whitespace-nowrap tabular-nums';

type Fit = 'full' | 'short' | 'dial';

const turn = (parts: number, of: number, r: number, c = 0): [number, number] => {
  const a = (parts / of) * Math.PI * 2;
  return [Math.round((c + Math.sin(a) * r) * 100) / 100, Math.round((c - Math.cos(a) * r) * 100) / 100];
};

function MiniDial({ face }: { face: ClockFace | null }) {
  const [hx, hy] = turn(face ? (face.hour % 12) + face.minute / 60 : 0, 12, 4.6, 12);
  const [mx, my] = turn(face?.minute ?? 0, 60, 6.6, 12);
  return (
    <svg viewBox="0 0 24 24" className="size-6 flex-none" aria-hidden="true">
      <circle cx="12" cy="12" r="10.4" strokeWidth={1.6} className={styles.rim} />
      {/* Second n lights the rim up to n/60; pathLength makes that the unit. */}
      {face && face.second > 0 && (
        <circle cx="12" cy="12" r="10.4" pathLength={60} strokeDasharray={`${face.second} 60`} strokeWidth={1.9} transform="rotate(-90 12 12)" className={styles.sweep} />
      )}
      {face && (
        <>
          <path d={`M12 12L${hx} ${hy}`} strokeWidth={1.9} className={styles.hand} />
          <path d={`M12 12L${mx} ${my}`} strokeWidth={1.3} className={styles.hand} />
          <circle cx="12" cy="12" r="1.3" className={styles.hub} />
        </>
      )}
    </svg>
  );
}

/** The studio dial: a lamp per second, lit up to now, and the hours outside. */
function StudioDial({ face, time }: { face: ClockFace; time: string }) {
  const lamps = [];
  for (let i = 0; i < 60; i++) {
    const [cx, cy] = turn(i, 60, 78);
    lamps.push(<circle key={i} cx={cx} cy={cy} r="2.7" className={i <= face.second ? styles.lampOn : styles.lamp} />);
  }
  return (
    <div className="relative mx-auto w-[11.5rem]">
      <svg viewBox="-92 -92 184 184" className="block w-full" aria-hidden="true">
        {Array.from({ length: 12 }, (_, i) => {
          const [cx, cy] = turn(i, 12, 88);
          return <circle key={i} cx={cx} cy={cy} r="2.5" className={i === face.hour % 12 ? styles.hourLampOn : styles.hourLamp} />;
        })}
        <g>{lamps}</g>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1">
        {face.day ? <Sun size={14} aria-hidden="true" className="text-muted" /> : <Moon size={14} aria-hidden="true" className="text-muted" />}
        <Digits text={time} rolls="all" className={cn('text-[24px] leading-none font-bold tabular-nums', face.pip && styles.pip)} />
        <span className="text-[11px] text-muted">{face.date}</span>
      </div>
    </div>
  );
}

/** A rolling character is keyed by itself, so only the digits that change roll;
 *  a still one keeps its node. */
function Digits({ text, rolls, className }: { text: string; rolls: 'all' | 'minutes' | 'none'; className?: string }) {
  const [from, to] = secondsAt(text);
  return (
    <span className={cn('inline-flex overflow-hidden whitespace-pre', className)} aria-hidden="true">
      {[...text].map((ch, i) => {
        const roll = rolls === 'all' || (rolls === 'minutes' && (i < from || i >= to));
        return <span key={roll ? `${i}${ch}` : i} className={cn(styles.digit, roll && styles.roll)}>{ch}</span>;
      })}
    </span>
  );
}

/** `still` for the copies that are only measured: hidden, a roll still draws. */
function Face({ face, fit, still }: { face: ClockFace | null; fit: Fit; still?: boolean }) {
  return (
    <>
      <MiniDial face={face} />
      {fit === 'full' && face && <span className="font-normal text-muted">{face.date}</span>}
      {fit !== 'dial' && <Digits text={face?.time ?? PLACEHOLDER} rolls={still ? 'none' : 'minutes'} className={cn(!face && 'text-muted', !still && face?.pip && styles.pip)} />}
    </>
  );
}

export default function StationClock({ tz, locale, show }: StationClockProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // Re-aimed at each second's edge: a plain interval drifts and would skip
    // one, and with it a pip.
    let id = 0;
    const tick = () => {
      setNow(Date.now());
      id = window.setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    };
    tick();
    return () => window.clearTimeout(id);
  }, []);
  const face = tz ? clockFace(now, tz, locale) : null;

  const slotRef = useRef<HTMLSpanElement>(null);
  const fullRef = useRef<HTMLSpanElement>(null);
  const shortRef = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<Fit | null>(null);

  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    const measure = () => {
      const avail = slot.clientWidth;
      const width = (r: typeof fullRef) => r.current?.offsetWidth ?? Infinity;
      setFit(width(fullRef) <= avail ? 'full' : width(shortRef) <= avail ? 'short' : avail >= 24 ? 'dial' : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // Observe the slot (sidebar toggle, window resize, neighbours growing)
    // AND the two measuring copies (the text itself changing width — a new
    // weekday, a font finishing loading).
    const ro = new ResizeObserver(measure);
    ro.observe(slot);
    if (fullRef.current) ro.observe(fullRef.current);
    if (shortRef.current) ro.observe(shortRef.current);
    return () => ro.disconnect();
  }, []);

  const [open, setOpen] = useState(false);
  const mine = face ? viewerTime(now, tz, locale) : null;

  return (
    <span ref={slotRef} className="relative flex min-w-0 flex-1 items-center justify-end">
      <span className="pointer-events-none invisible absolute inset-0 overflow-hidden" aria-hidden="true">
        <span ref={fullRef} className={cn(TEXT, 'absolute top-0 left-0')}><Face face={face} fit="full" still /></span>
        <span ref={shortRef} className={cn(TEXT, 'absolute top-0 left-0')}><Face face={face} fit="short" still /></span>
      </span>
      {fit && (
        <HoverCard openDelay={180} closeDelay={120} open={open && !!face} onOpenChange={setOpen}>
          <HoverCardTrigger asChild>
            <button
              type="button"
              // A tap has no hover to open it with.
              onClick={() => setOpen(true)}
              className={cn(TEXT, 'cursor-default border-0 bg-transparent p-0 text-ink focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--accent)]')}
              // To the minute, so it isn't a new name every second.
              aria-label={face ? `Station time ${face.time.replace(/(\d+:\d+):\d+/, '$1')}, ${face.date}` : 'Waiting for the station timezone'}
            >
              <Face face={face} fit={fit} />
            </button>
          </HoverCardTrigger>
          {face && (
            <HoverCardContent
              align="end"
              sideOffset={14}
              collisionPadding={12}
              className="w-64 rounded-none border-ink bg-[var(--bg)] p-4 text-[12px] tracking-normal text-ink normal-case"
            >
              <StudioDial face={face} time={face.time} />
              <dl className="m-0 mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-t border-[color:var(--separator-strong)] pt-3">
                {show && <Row name="On air" value={show} />}
                <Row name="Top of the hour" value={face.pip ? 'now' : `in ${face.toTheHour} min`} />
                <Row name="Station zone" value={(tz ?? '').replace(/_/g, ' ')} />
                {mine && <Row name="Your time" value={mine} />}
              </dl>
            </HoverCardContent>
          )}
        </HoverCard>
      )}
    </span>
  );
}

function Row({ name, value }: { name: string; value: string }) {
  return (
    <>
      <dt className="text-muted">{name}</dt>
      <dd className="m-0 truncate text-right font-bold" title={value}>{value}</dd>
    </>
  );
}
