// What the Dash's Booth log shows of a session turn, kept out of the component
// so it is tested on its own. The log is one timeline, newest first, and a
// turn is one of three things an operator looks for: something SAID on air,
// something PLAYED, or the DJ's own working (a pick's reasoning, an event).
import { isOperatorTurn, isShowBoundary, turnClass } from '../../../lib/sessionFeed';
import type { SessionTurn } from '../../../lib/types';

export type BoothLane = 'said' | 'played' | 'working';
export type BoothFilter = 'all' | BoothLane;

export const BOOTH_FILTERS: { id: BoothFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'said', label: 'Said' },
  { id: 'played', label: 'Played' },
  { id: 'working', label: 'Working' },
];

export function boothLane(turn: SessionTurn): BoothLane {
  switch (turnClass(turn)) {
    case 'voice': return 'said';
    case 'track': return 'played';
    default: return 'working';
  }
}

export interface BoothRow {
  turn: SessionTurn;
  /** The turn's index in the session, stable under new turns. */
  i: number;
  lane: BoothLane;
}

/** The session's turns newest first, each with its ORIGINAL index (a display
 *  index would shift under every new turn and remount the list), less the
 *  lanes the filter leaves out. A show boundary and an operator's press stay
 *  under every filter: they are what the turns around them are read against. */
export function boothRows(turns: readonly SessionTurn[], filter: BoothFilter): BoothRow[] {
  const rows: BoothRow[] = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    const lane = boothLane(turn);
    if (filter !== 'all' && lane !== filter && !isShowBoundary(turn) && !isOperatorTurn(turn)) continue;
    rows.push({ turn, i, lane });
  }
  return rows;
}

export function boothCounts(turns: readonly SessionTurn[]): Record<BoothFilter, number> {
  const counts: Record<BoothFilter, number> = { all: turns.length, said: 0, played: 0, working: 0 };
  for (const turn of turns) counts[boothLane(turn)] += 1;
  return counts;
}

/** "3 min" between two turns when the booth sat quiet that long, else null.
 *  Only a gap worth a glance is named: five minutes or more. */
export function quietGap(newer: SessionTurn, older: SessionTurn): string | null {
  const a = new Date(newer.t ?? NaN).getTime();
  const b = new Date(older.t ?? NaN).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  const minutes = Math.floor((a - b) / 60_000);
  if (minutes < 5) return null;
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}
