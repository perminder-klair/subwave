import { IsoBox } from '../iso/IsoBox';
import { project } from '../iso/geometry';
import iso from '../iso/Iso.module.css';
import { cn } from '@/lib/cn';
import type { Part } from './stops';

// The four parts of a station, drawn with the isometric kit on one shared
// floor: each stands in its own slot, so the big drawing (HandOverFigure.tsx)
// and the small one beside a part's name (PartIcon) are the same object.

/** The floor both places share, in world units. */
export const FLOOR = 170;

/** Where each part stands: its footprint on the floor. */
export const SLOTS: Record<Part, { x: number; y: number; w: number; d: number }> = {
  server: { x: 14, y: 14, w: 60, d: 50 },
  records: { x: 100, y: 16, w: 54, d: 44 },
  brain: { x: 16, y: 98, w: 44, d: 56 },
  voice: { x: 118, y: 118, w: 38, d: 38 },
};

const CRATE_H = 21;

/** One crate, `level` up the pile: slatted sides, and sleeves across the top. */
export function Crate({ level = 0 }: { level?: number }) {
  const { x, y, w, d } = SLOTS.records;
  const slats = (len: number) => `M0 ${CRATE_H / 3}H${len}M0 ${(CRATE_H / 3) * 2}H${len}`;
  let sleeves = '';
  for (let i = 1; i < 12; i++) sleeves += `M${6 + i * 3.5} 5V${d - 5}`;
  return (
    <IsoBox
      {...SLOTS.records}
      x={x}
      y={y}
      z={level * CRATE_H}
      h={CRATE_H}
      top={
        <>
          <rect x="4" y="4" width={w - 8} height={d - 8} className={iso.fW} />
          <path d={sleeves} strokeWidth={1.1} />
        </>
      }
      left={
        <>
          <path d={slats(w)} />
          <rect x={w / 2 - 8} y="2.4" width="16" height="4" rx="2" className={cn(iso.fInk, iso.ns)} />
        </>
      }
      right={<path d={slats(d)} />}
    />
  );
}

/** The rack: three units, and the mast on top of it. */
function Server() {
  const h = 66;
  const { x, y, w, d } = SLOTS.server;
  const [mx, my] = project(x + w / 2, y + d / 2, h);
  const top = my - 54;
  const unit = h / 3;
  return (
    <>
      <IsoBox
        {...SLOTS.server}
        z={0}
        h={h}
        left={[0, 1, 2].map((i) => (
          <g key={i} transform={`translate(0 ${i * unit})`}>
            <rect x="4" y="3" width={w - 8} height={unit - 5} className={iso.fBg} />
            <circle cx="11" cy={unit / 2} r="2.4" className={i === 0 ? iso.fAcc : iso.fInk} />
            <path
              d={i === 1 ? 'M20 15V8M27 15V11M34 15V6M41 15V9M48 15V12' : `M20 ${unit / 2 - 3}H50M20 ${unit / 2 + 3}H50`}
              strokeWidth={i === 1 ? 2.4 : 0.8}
            />
          </g>
        ))}
        right={<path d={`M10 12H${d - 10}M10 18H${d - 10}M10 24H${d - 10}M10 30H${d - 10}`} />}
      />
      <path
        d={`M${mx - 9} ${my + 3}L${mx} ${top}L${mx + 9} ${my + 3}M${mx - 6} ${my - 14}L${mx + 5} ${my - 24}M${mx + 6} ${my - 14}L${mx - 5} ${my - 24}M${mx - 6} ${my - 14}H${mx + 6}`}
        strokeWidth={1.4}
      />
      <path
        d={`M${mx - 8} ${top - 7}A11 11 0 0 0 ${mx - 8} ${top + 9}M${mx + 8} ${top - 7}A11 11 0 0 1 ${mx + 8} ${top + 9}M${mx - 15} ${top - 13}A21 21 0 0 0 ${mx - 15} ${top + 15}M${mx + 15} ${top - 13}A21 21 0 0 1 ${mx + 15} ${top + 15}`}
        strokeWidth={2}
        className={iso.sAcc}
      />
      <circle cx={mx} cy={top} r="3.6" className={cn(iso.fAcc, iso.ns)} />
    </>
  );
}

/** The machine a language model wants: a tower that is mostly fans. */
function Brain() {
  const h = 62;
  const { w, d } = SLOTS.brain;
  return (
    <IsoBox
      {...SLOTS.brain}
      z={0}
      h={h}
      top={<path d={`M8 10H${w - 8}M8 18H${w - 8}M8 26H${w - 8}M8 34H${w - 8}M8 42H${w - 8}`} />}
      left={
        <>
          <rect x="7" y="7" width={w - 14} height="9" className={iso.fBg} />
          <circle cx={w / 2} cy="29" r="4.4" className={iso.fAcc} />
          <path d={`M8 44H${w - 8}M8 50H${w - 8}M8 56H${w - 8}`} />
        </>
      }
      right={[17, 45].map((cy) => (
        <g key={cy} transform={`translate(${d / 2} ${cy})`}>
          <circle r="12.5" className={iso.fW} />
          <path d="M0 0C-5 -5 -4 -10 2 -11M0 0C5 -5 10 -4 11 2M0 0C5 5 4 10 -2 11M0 0C-5 5 -10 4 -11 -2" strokeWidth={1.3} />
          <circle r="2.8" className={cn(iso.fInk, iso.ns)} />
        </g>
      ))}
    />
  );
}

/** A studio microphone on a desk stand. */
function Voice() {
  const { x, y, w, d } = SLOTS.voice;
  const [cx, cy] = project(x + w / 2, y + d / 2, 5);
  const top = cy - 68;
  return (
    <>
      <IsoBox {...SLOTS.voice} z={0} h={5} />
      <path d={`M${cx} ${cy}V${top + 49}`} strokeWidth={3.4} />
      <path d={`M${cx - 17} ${top + 24}V${top + 32}A17 17 0 0 0 ${cx + 17} ${top + 32}V${top + 24}`} strokeWidth={2.2} />
      <rect x={cx - 12} y={top} width="24" height="42" rx="12" strokeWidth={1.5} className={iso.fBg} />
      <path
        d={`M${cx - 11} ${top + 9}H${cx + 11}M${cx - 12} ${top + 15}H${cx + 12}M${cx - 5} ${top + 2}V${top + 20}M${cx} ${top}V${top + 20}M${cx + 5} ${top + 2}V${top + 20}`}
      />
      <rect x={cx - 12} y={top + 21} width="24" height="5" className={cn(iso.fAcc)} />
    </>
  );
}

export function PartArt({ part }: { part: Part }) {
  if (part === 'server') return <Server />;
  if (part === 'brain') return <Brain />;
  if (part === 'voice') return <Voice />;
  return <Crate />;
}

// Each part framed on its own, from where its slot lands on screen.
const FRAMES: Record<Part, string> = {
  records: '26 32 116 88',
  server: '-52 -92 116 164',
  brain: '-122 -10 96 124',
  voice: '-40 60 80 100',
};

export function PartIcon({ part, className }: { part: Part; className?: string }) {
  return (
    <svg viewBox={FRAMES[part]} className={cn(iso.sheet, className)} aria-hidden="true" focusable="false">
      <g className={iso.pen}>
        <PartArt part={part} />
      </g>
    </svg>
  );
}
