import { IsoBox } from '../iso/IsoBox';
import { poly, project } from '../iso/geometry';
import iso from '../iso/Iso.module.css';
import { cn } from '@/lib/cn';
import { Crate, FLOOR, PartArt, SLOTS } from './parts';
import type { Part } from './stops';
import c from './cloud.module.css';

// Two floors, yours and ours, and the four parts of a station standing on one
// or the other. A part that changes hands lifts and slides across; the slot it
// left keeps its dashed outline, which in this kit means "not here". Where a
// part stands is `data-ours` and a transform in cloud.module.css (--sep there
// is SEPARATION here), so the still frame is right with no script or motion.

/** How far apart the two floors' centres are, in the drawing's units. */
const SEPARATION = 336;

// Back to front, so a nearer part covers a farther one.
const ORDER: Part[] = ['server', 'records', 'brain', 'voice'];

function Floor({ ours }: { ours?: boolean }) {
  let boards = '';
  for (let i = 1; i < 6; i++) boards += `M0 ${(FLOOR / 6) * i}H${FLOOR}`;
  return (
    <g transform={ours ? `translate(${SEPARATION} 0)` : undefined}>
      <IsoBox
        x={0}
        y={0}
        z={-12}
        w={FLOOR}
        d={FLOOR}
        h={12}
        topFill={ours ? iso.fAcc : undefined}
        top={ours ? null : <path d={boards} strokeWidth={0.5} opacity={0.45} />}
      />
      {ORDER.map((p) => {
        const { x, y, w, d } = SLOTS[p];
        return (
          <path
            key={p}
            d={poly([project(x, y, 0), project(x + w, y, 0), project(x + w, y + d, 0), project(x, y + d, 0)])}
            strokeWidth={1}
            strokeDasharray="4 3.5"
          />
        );
      })}
    </g>
  );
}

// The key: one line from the brain on our floor to the server on yours. It
// leaves our floor at its left edge, sags across the gap and runs along the
// boards to the front of the rack.
const at = (x: number, y: number, dx = 0) => {
  const [sx, sy] = project(x, y, 0);
  return `${(sx + dx).toFixed(1)} ${sy}`;
};
const LEAD = `M${at(18, 128, SEPARATION)}L${at(0, 128, SEPARATION)}C${at(-30, 158, SEPARATION)} ${at(206, 104)} ${at(FLOOR, 86)}L${at(46, 86)}L${at(46, 64)}`;

/** A transistor radio. It never leaves your place: listening is the job left. */
function Radio() {
  const [ax, ay] = project(108, 143, 17);
  return (
    <>
      <path d={`M${ax} ${ay}L${ax + 13} ${ay - 25}`} strokeWidth={1.3} />
      <IsoBox
        x={78}
        y={140}
        z={0}
        w={32}
        d={12}
        h={17}
        left={
          <>
            <circle cx="9" cy="9" r="5.5" className={iso.fW} />
            <path d="M18 6H28M18 9H28M18 12H28" />
          </>
        }
      />
    </>
  );
}

export default function HandOverFigure({ ours, crates }: { ours: readonly Part[]; crates: number }) {
  const leased = ours.includes('brain') && !ours.includes('server');
  return (
    <svg viewBox="-154 -100 644 286" className={cn(iso.sheet, c.figure)} aria-hidden="true" focusable="false">
      <g className={iso.pen}>
        <Floor />
        <Floor ours />
        <path d={LEAD} pathLength={1} className={c.lead} data-on={leased || undefined} />
        {ORDER.map((p) => (
          <g key={p}>
            {p === 'voice' && <Radio />}
            <g className={c.mover} data-part={p} data-ours={ours.includes(p)}>
              <g className={c.hop}>
                <PartArt part={p} />
                {p === 'records' &&
                  [1, 2, 3, 4].map((level) => (
                    <g key={level} className={c.extra} data-on={level < crates || undefined}>
                      <Crate level={level} />
                    </g>
                  ))}
              </g>
            </g>
          </g>
        ))}
      </g>
    </svg>
  );
}
