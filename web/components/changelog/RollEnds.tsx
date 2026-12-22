import Link from 'next/link';
import { monthName, type Roll } from '@/lib/changelog';
import s from './changelog.module.css';

// The shelf: every month's roll seen from its end, drawn as the paper wound on
// its spool. The winding is the measurement, one turn for every ten changes.

const CORE = 10;
const PITCH = 1.7; // paper thickness, in px, exaggerated enough to see
const PER_TURN = 10;

/** The winding as half-circle arcs, each a half-turn further out. */
function winding(count: number): { d: string; r: number } {
  const halves = Math.max(2, Math.round((count / PER_TURN) * 2));
  let x = CORE;
  let d = `M${CORE} 0`;
  for (let i = 1; i <= halves; i++) {
    const next = (CORE + (i * PITCH) / 2) * (i % 2 ? -1 : 1);
    const r = Math.abs(next - x) / 2;
    d += `A${r.toFixed(2)} ${r.toFixed(2)} 0 0 1 ${next.toFixed(2)} 0`;
    x = next;
  }
  return { d, r: Math.abs(x) + 2 };
}

export default function RollEnds({ rolls, current }: { rolls: Roll[]; current: string }) {
  return (
    <nav aria-label="Rolls by month">
      <ol className={s.shelf}>
        {rolls.map((roll, i) => {
          const { d, r } = winding(roll.count);
          const size = Math.ceil(r * 2);
          return (
            <li key={roll.month}>
              <Link
                href={i === 0 ? '/changelog' : `/changelog/${roll.month}`}
                className={s.end}
                aria-current={roll.month === current ? 'page' : undefined}
              >
                <svg width={size} height={size} viewBox={`${-r} ${-r} ${r * 2} ${r * 2}`} aria-hidden="true">
                  <circle r={r - 1} className={s.endFace} />
                  <path d={d} className={s.endPaper} />
                  <circle r={CORE - 2} className={s.endCore} />
                  <path d="M-3 -3H3V3H-3Z" className={s.endHole} />
                </svg>
                <b>{monthName(roll.month).split(' ')[0]}</b>
                <span>{roll.count} changes</span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
