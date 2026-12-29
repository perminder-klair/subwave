// A thumbnail of each widget for the Add gallery, drawn in the page's own ink
// with one touch of the accent: what it looks like, not an icon for it.

import type { ReactNode } from 'react';
import type { DashWidgetId } from './catalog';

const RED = 'var(--accent)';
const bars = (xs: number[], y: number, w: number, hs: number[], fill = 'currentColor') => xs.map((x, i) => (
  <rect key={x} x={x} y={y - hs[i]! / 2} width={w} height={hs[i]!} fill={fill} stroke="none" />
));

const DRAWN: Record<DashWidgetId, ReactNode> = {
  'mixing-desk': <>
    <circle cx="15" cy="18" r="10" fill="currentColor" /><circle cx="15" cy="18" r="3.4" fill={RED} />
    {bars([30, 33, 36, 39, 42, 45, 48], 18, 1.8, [6, 14, 9, 18, 11, 16, 7])}
  </>,
  'talk-desk': <>
    <rect x="10" y="6" width="9" height="15" rx="4.5" fill={RED} /><path d="M7 16a7.5 7.5 0 0 0 15 0M14.5 24v5M10 29h9" />
    <path d="M29 11h21M29 18h21M29 25h12" />
  </>,
  'booth-log': <>{[8, 15, 22, 29].map((y, i) => <g key={y}><circle cx="9" cy={y} r="1.8" fill={i === 1 ? RED : 'currentColor'} stroke="none" /><path d={`M15 ${y}h${[32, 24, 34, 18][i]}`} /></g>)}</>,
  segments: <>{[0, 1, 2, 3, 4, 5].map(i => <rect key={i} x={7 + (i % 3) * 15.5} y={i < 3 ? 6 : 19.5} width="12" height="10.5" fill={i === 1 ? RED : 'none'} stroke={i === 1 ? RED : 'currentColor'} />)}</>,
  steer: <><circle cx="28" cy="18" r="12" /><circle cx="28" cy="18" r="3" fill={RED} stroke="none" /><path d="M28 21v9M25.2 16.8l-8.4-3.4M30.8 16.8l8.4-3.4" /></>,
  takeover: <><path d="M6 26h13M37 26h13" strokeWidth="6" opacity="0.4" /><path d="M21 14h14" stroke={RED} strokeWidth="8" /><path d="M28 30v-8M25 25l3-3 3 3" /></>,
  broadcast: <><rect x="6" y="11" width="15" height="14" fill="currentColor" /><rect x="21" y="11" width="14" height="14" /><rect x="35" y="11" width="14" height="14" /><circle cx="13.5" cy="18" r="2.4" fill={RED} stroke="none" /></>,
  listeners: <>{[[7, 40, RED], [16, 28, 'currentColor'], [25, 16, 'currentColor']].map(([y, w, c]) => <path key={y} d={`M7 ${y}h${w}`} strokeWidth="4.5" stroke={String(c)} />)}</>,
  requests: <><path d="M8 6h40v18H24l-7 6v-6H8z" /><path d="M15 12h26M15 18h15" stroke={RED} /></>,
  apps: <><rect x="6" y="7" width="29" height="19" /><path d="M14 30h13" /><rect x="39" y="10" width="11" height="20" rx="2" fill={RED} stroke={RED} /></>,
  doctor: <><path d="M5 20h12l4-11 6 19 5-13 3 5h16" stroke={RED} /><path d="M5 31h46" opacity="0.4" /></>,
  'library-coverage': <><path d="M7 9h42M7 18h42M7 27h42" strokeWidth="4.5" opacity="0.2" /><path d="M7 9h36M7 27h14" strokeWidth="4.5" /><path d="M7 18h27" strokeWidth="4.5" stroke={RED} /></>,
  'schedule-today': <><path d="M6 12h13" strokeWidth="8" /><path d="M20 12h9M44 12h7" strokeWidth="8" opacity="0.25" /><path d="M30 12h13" strokeWidth="8" opacity="0.6" /><path d="M25 5v14" stroke={RED} strokeWidth="2" /><path d="M6 25h30M6 30h22" /></>,
  skyline: <><circle cx="41" cy="9" r="4" fill={RED} stroke="none" /><path d="M5 31V19h9v-6h9v9h7V12h10v10h11v9z" fill="currentColor" /><path d="M18 13V5" /><path d="M17 17h2M17 21h2M33 17h2M36 21h2M9 24h2M44 26h2" stroke="var(--bg)" strokeWidth="2" /></>,
};

export function WidgetSketch({ id }: { id: DashWidgetId }) {
  return (
    <svg viewBox="0 0 56 36" aria-hidden="true" className="block h-auto w-full border border-separator-strong bg-[var(--bg)]" fill="none" stroke="currentColor" strokeWidth="1.5">
      {DRAWN[id]}
    </svg>
  );
}
