'use client';

// Skyline: the station as a town at its own hour. A window is lit for every
// listener, the billboard carries the song, the mast's lamp is the stream, and
// dragging the sky runs the day so the billboard reads out the programme.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { cn } from '../../../lib/cn';
import { Btn, Card } from '../ui';
import { CITY, CITY_H, CITY_W, litWindows, MAST_ROOF, MAST_TOP, MAST_X, skyAt } from './skyline';
import css from './skyline.module.css';

// How long the sky stays where it was dragged.
const LOOK_MS = 6_000;

export interface Billboard {
  over: string;
  title: string;
  under?: string;
}

export function SkylineCard({ hour, listeners, onAir, talking, weather, weatherText, now, programmeAt }: {
  /** The station's hour, with its minutes: 18.5 is half past six. */
  hour: number;
  /** Null until the count is known. */
  listeners: number | null;
  onAir: boolean;
  talking: boolean;
  weather: string | undefined;
  weatherText: string | null;
  now: Billboard;
  programmeAt: (hour: number) => Billboard;
}) {
  const [look, setLook] = useState<number | null>(null);
  useEffect(() => {
    if (look === null) return;
    const id = window.setTimeout(() => setLook(null), LOOK_MS);
    return () => window.clearTimeout(id);
  }, [look]);

  const shown = look ?? hour;
  const sky = skyAt(shown);
  const sign = look === null ? now : programmeAt(look);
  const { lit, each } = litWindows(listeners ?? 0);
  const sceneRef = useRef<HTMLDivElement>(null);
  useDynamicStyle(sceneRef, {
    '--day': sky.day.toFixed(3),
    '--glow': sky.glow.toFixed(3),
    '--x': `${(sky.x * 100).toFixed(2)}%`,
    '--y': `${Math.round(132 - sky.height * 112)}px`,
  });

  const room = listeners === null ? 'counting the windows'
    : listeners === 0 ? 'every window dark: nobody listening yet'
      : `${lit.size} ${lit.size === 1 ? 'window' : 'windows'} lit, ${each === 1 ? 'one for every listener' : `${each} listeners to a window`}`;

  return (
    <Card title="Skyline" foldKey="dash-skyline" sub="your town, on your air" bodyClass="grid content-start gap-2">
      <div ref={sceneRef} className={cn(css.scene, look !== null && css.away)}>
        <div className={css.sky} />
        <div className={css.dusk} />
        <svg className={cn(css.town, css.stars)} viewBox={`0 0 ${CITY_W} ${CITY_H}`} aria-hidden="true">
          {CITY.stars.map(s => <circle key={`${s.x}-${s.y}`} cx={s.x} cy={s.y} r={s.r} fill="#e8e4f5" />)}
        </svg>
        <span className={cn(css.body, sky.body === 'sun' ? css.sun : css.moon)} />
        <Weather kind={weather} />
        <svg className={css.town} viewBox={`0 0 ${CITY_W} ${CITY_H}`} aria-hidden="true">
          {CITY.back.map(b => <rect key={b.x} x={b.x} y={CITY_H - b.h} width={b.w} height={b.h} className={css.back} />)}
          <path
            d={`M${MAST_X - 11} ${CITY_H - MAST_ROOF.h} L${MAST_X} ${MAST_TOP} L${MAST_X + 11} ${CITY_H - MAST_ROOF.h} M${MAST_X - 8} ${MAST_TOP + 52} L${MAST_X + 6} ${MAST_TOP + 36} M${MAST_X + 8} ${MAST_TOP + 52} L${MAST_X - 6} ${MAST_TOP + 36} M${MAST_X - 4} ${MAST_TOP + 26} H${MAST_X + 4}`}
            className={css.mast}
          />
          {talking && <>
            <circle cx={MAST_X} cy={MAST_TOP} r="30" className={css.ring} />
            <circle cx={MAST_X} cy={MAST_TOP} r="30" className={css.ring} />
          </>}
          <circle cx={MAST_X} cy={MAST_TOP} r="3.4" className={onAir ? css.lampOn : css.lamp} />
          {CITY.front.map(b => <rect key={b.x} x={b.x} y={CITY_H - b.h} width={b.w} height={b.h} className={css.front} />)}
          {CITY.panes.map((p, i) => (
            <rect key={`${p.x}-${p.y}`} x={p.x} y={p.y} width="5" height="7" className={cn(css.pane, lit.has(i) && css.lit)} />
          ))}
        </svg>
        <div className={cn(css.sign, 'font-mono text-[10px]')} aria-hidden="true">
          <Line className="tracking-[0.14em] uppercase opacity-70">{sign.over}</Line>
          <Line className="text-[13px] font-bold">{sign.title}</Line>
          <Line className="opacity-80">{sign.under}</Line>
        </div>
        <input
          type="range"
          min={0}
          max={23.75}
          step={0.25}
          value={shown}
          onChange={e => setLook(Number(e.target.value))}
          aria-label="Look through today’s programme"
          aria-valuetext={[sign.over, sign.title, sign.under].filter(Boolean).join(', ')}
          className={css.scrub}
        />
      </div>
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
        <span>{room}{weatherText && look === null && ` · ${weatherText}`}</span>
        <span className="ml-auto">
          {look === null ? 'drag the sky to run the day' : <Btn sm onClick={() => setLook(null)}>Back to now</Btn>}
        </span>
      </div>
    </Card>
  );
}

function Line({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn('truncate', className)}>{children}</div>;
}

const CLOUDS = [[470, 44, 1], [640, 26, 0.8], [905, 40, 1.1], [1090, 22, 0.7], [1270, 52, 1], [300, 30, 0.9], [120, 56, 1], [1480, 34, 0.9]] as const;

/** The weather outside, as the station has it. Still, like the rest. */
function Weather({ kind }: { kind: string | undefined }) {
  if (!kind || kind === 'clear' || kind === 'unknown') return null;
  if (kind === 'foggy') {
    return <div className={cn(css.weather, 'bg-[linear-gradient(transparent_35%,rgb(200_205_214/0.75))]')} />;
  }
  const falls = kind !== 'cloudy';
  return (
    <svg className={cn(css.town, css.weather, falls ? css.gloom : css.dull)} viewBox={`0 0 ${CITY_W} ${CITY_H}`} aria-hidden="true">
      {falls && CITY.stars.flatMap((s, i) => [0, 1].map(k => {
        const x = (s.x + k * 811) % CITY_W;
        const y = s.y * 1.6 + 30;
        return kind === 'snowy'
          ? <circle key={`${i}-${k}`} cx={x} cy={y} r="1.6" fill="#f4f6fb" opacity="0.85" />
          : <path key={`${i}-${k}`} d={`M${x} ${y} l-4 13`} stroke="#c9d8ea" strokeWidth="1.2" opacity="0.6" />;
      }))}
      {kind === 'stormy' && <path d="M985 58 l-13 26 h11 l-9 24 27 -33 h-12 l10 -17 z" fill="#ffe08a" />}
      {CLOUDS.map(([x, y, k]) => (
        <path
          key={x}
          transform={`translate(${x} ${y}) scale(${k})`}
          d="M0 22 a12 12 0 0 1 10 -19 a18 18 0 0 1 33 -2 a13 13 0 0 1 21 9 a8 8 0 0 1 2 12 z"
          fill={falls ? '#8d97a8' : '#e6e9ee'}
          opacity="0.85"
        />
      ))}
    </svg>
  );
}
