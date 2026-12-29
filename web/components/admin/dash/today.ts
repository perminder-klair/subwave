// The day's programme from a station moment, for the Schedule today widget.
// Hours are station hours; a run that goes on past midnight is one entry.

import { SCHEDULE_DAYS, SCHEDULE_HOURS } from '../../../lib/schemas.generated';
import { blockAhead, blockAt, type Schedule } from '../schedule/lib';

export interface ProgrammeRow {
  /** Null: no show is booked, so default programming plays. */
  showId: string | null;
  day: number;
  start: number;
  /** Where it ends: another day when it runs on past midnight. */
  endDay: number;
  end: number;
  now: boolean;
}

/** What is on now, then everything else today, and at least `least` rows when
 *  the week has that many, so a late evening still says what comes next. */
export function programmeFrom(week: Schedule, day: number, hour: number, least = 3): ProgrammeRow[] {
  const rows: ProgrammeRow[] = [];
  let block = blockAt(week, day, hour);
  // A week is at most 168 runs; the walk never goes round again.
  for (let i = 0; i < SCHEDULE_DAYS * SCHEDULE_HOURS; i++) {
    const last = rows[rows.length - 1];
    if (last && last.showId === block.showId) {
      last.endDay = block.day;
      last.end = block.start + block.span;
    } else {
      if (block.day !== day && rows.length >= least) break;
      rows.push({
        showId: block.showId, day: block.day, start: block.start,
        endDay: block.day, end: block.start + block.span, now: i === 0,
      });
    }
    block = blockAhead(week, block.day, block.start, 1);
    if (block.day === day && block.start <= hour) break;
  }
  return rows;
}

/** Hours into the station's day, with the minutes. */
export function hoursInto(now: Date, midnight: Date): number {
  return Math.min(SCHEDULE_HOURS, Math.max(0, (now.getTime() - midnight.getTime()) / 3_600_000));
}
