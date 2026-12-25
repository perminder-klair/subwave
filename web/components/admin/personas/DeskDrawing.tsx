import type { Ref } from 'react';
import { cn } from '@/lib/cn';
import { IsoBox } from '../../iso/IsoBox';
import { boxFaces, project } from '../../iso/geometry';
import iso from '../../iso/Iso.module.css';
import styles from './DeskDrawing.module.css';

// The persona's desk: two decks, a mixer and the mic. The mic is always inked,
// because every persona has one; the decks and mixer stay in construction lines
// until DJ mode puts them to work. Decoration: the words are beside it.

const DESK = { x: 0, y: 0, z: 0, w: 236, d: 104, h: 14 };
const DECK_R = 40;
const DECKS = [{ id: 'a', cx: 46 }, { id: 'b', cx: 190 }] as const;
const DECK_CY = 54;
const MIXER = { x: 96, y: 8, z: DESK.h, w: 44, d: 88, h: 9 };
/** How far the crossfader travels, in the mixer's own plane. */
export const FADER_TRAVEL = 22;

const plane = (z: number) => boxFaces({ x: 0, y: 0, z, w: 0, d: 0, h: 0 }).T;

interface DeskDrawingProps {
  /** The decks are working: inked and turning. */
  live: boolean;
  /** The crossfader, moved by the demo along its slot (0 to FADER_TRAVEL). */
  crossfader?: Ref<SVGGElement>;
  className?: string;
}

export function DeskDrawing({ live, crossfader, className }: DeskDrawingProps) {
  const pen = cn(iso.pen, styles.pen, !live && iso.penOff);
  const [micX, micY] = project(118, 0, DESK.h);
  return (
    <svg viewBox="-98 -66 312 250" className={cn(iso.sheet, 'block h-auto w-full', className)} aria-hidden="true">
      <g className={iso.pen}>
        <IsoBox {...DESK} />
      </g>

      {/* The mic, on its stand behind the mixer. */}
      <g className={iso.pen}>
        <path d={`M${micX} ${micY}V${micY - 66}l-26 14`} strokeWidth={2} />
        <g transform={`translate(${micX - 33} ${micY - 47}) rotate(-28)`}>
          <rect x="-13" y="-8" width="26" height="16" rx="8" strokeWidth={1.3} className={iso.fBg} />
          <path d="M-7 -6V6M-3 -8V8M1 -8V8" />
        </g>
      </g>

      {DECKS.map(({ id, cx }) => (
        <g key={id} className={pen}>
          <g transform={plane(DESK.h)}>
            <circle cx={cx} cy={DECK_CY} r={DECK_R} className={iso.fR} />
          </g>
          <g transform={plane(DESK.h + 5)}>
            <circle cx={cx} cy={DECK_CY} r={DECK_R} strokeWidth={1.3} className={live ? iso.fInk : iso.fBg} />
            <g className={cn(styles.record, live && styles.spin)}>
              {/* The full disc again, unpainted, so the group turns on its centre. */}
              <circle cx={cx} cy={DECK_CY} r={DECK_R} className={cn(iso.fNone, iso.ns)} />
              {[33, 27, 21].map(r => (
                <circle key={r} cx={cx} cy={DECK_CY} r={r} strokeWidth={0.5} className={live ? iso.sBg : undefined} />
              ))}
              {/* A streak of light on the grooves: the only thing that shows it turning. */}
              <path
                d={`M${cx + 18} ${DECK_CY}h18M${cx - 18} ${DECK_CY}h-18`}
                strokeWidth={2.4}
                className={live ? iso.sBg : undefined}
              />
              <circle cx={cx} cy={DECK_CY} r={13} className={live && id === 'b' ? iso.fAcc : iso.fBg} />
              <path d={`M${cx} ${DECK_CY - 4}v-6`} strokeWidth={1.6} />
            </g>
            <circle cx={cx} cy={DECK_CY} r={1.8} className={iso.fInk} />
          </g>
          {/* Tonearm, a little above the record. */}
          <g transform={plane(DESK.h + 10)}>
            <circle cx={cx + 36} cy={12} r={6} className={iso.fBg} />
            <path d={`M${cx + 36} 12L${cx + 34} 46L${cx + 22} 64`} strokeWidth={2.4} className={live ? iso.sAcc : undefined} />
          </g>
        </g>
      ))}

      <g className={pen}>
        <IsoBox
          {...MIXER}
          top={(
            <>
              {[12, 32].map(x => [10, 22, 34].map(y => (
                <g key={`${x}-${y}`}>
                  <circle cx={x} cy={y} r={3.8} className={iso.fW} />
                  <path d={`M${x} ${y}v-3.6`} />
                </g>
              )))}
              {[12, 32].map((x, i) => (
                <g key={x}>
                  <path d={`M${x} 44v20`} />
                  <rect x={x - 4} y={i ? 56 : 45} width="8" height="4" className={live ? iso.fInk : iso.fBg} />
                </g>
              ))}
              <path d={`M11 76h${FADER_TRAVEL}`} strokeWidth={1.4} />
              <g ref={crossfader}>
                <rect x="8" y="70" width="6" height="12" className={live ? iso.fAcc : iso.fBg} />
              </g>
            </>
          )}
        />
      </g>
    </svg>
  );
}
