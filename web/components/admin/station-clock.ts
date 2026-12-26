// The top bar's station clock, worked out: the wall clock in the station's zone,
// broken into the pieces StationClock.tsx draws. Pure; pinned by
// station-clock.test.ts. The zone is the station's, never the browser's, so it
// reads the time the DJ speaks (#418).

import { fmtClock, fmtStationDateTime, type StationLocale } from '@/lib/format';

export interface ClockFace {
  hour: number;
  minute: number;
  second: number;
  /** "Tue 22 Dec". */
  date: string;
  /** The time in the station's 12h/24h convention, seconds included. */
  time: string;
  /** Whole minutes until the clock next strikes, 1 to 60. Shows change there. */
  toTheHour: number;
  /** Which of the six pips is sounding: five short ones, then the hour. */
  pip: number | null;
  day: boolean;
}

/** Where the seconds sit in a printed time, whatever follows them ("9:41:07 pm"). */
export function secondsAt(time: string): [from: number, to: number] {
  const m = /^\d+:\d+:/.exec(time);
  return m ? [m[0].length, m[0].length + 2] : [0, 0];
}

export function clockFace(now: number, tz: string | null, locale: StationLocale): ClockFace {
  const at = (type: Intl.DateTimeFormatPartTypes): number => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', ...(tz ? { timeZone: tz } : {}),
    }).formatToParts(new Date(now));
    return Number(parts.find(p => p.type === type)?.value ?? 0);
  };
  const [hour, minute, second] = [at('hour'), at('minute'), at('second')];
  return {
    hour,
    minute,
    second,
    date: fmtStationDateTime(now, tz, locale).split(' · ')[0] ?? '',
    time: fmtClock(now, tz, locale),
    toTheHour: 60 - minute,
    pip: minute === 59 && second >= 55 ? second - 54 : minute === 0 && second === 0 ? 6 : null,
    day: hour >= 6 && hour < 20,
  };
}

/** The viewer's own clock, or null when it already agrees with the station's. */
export function viewerTime(now: number, tz: string | null, locale: StationLocale, viewerTz?: string): string | null {
  const minute = (zone: string | null | undefined) =>
    new Intl.DateTimeFormat('en-GB', {
      weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(zone ? { timeZone: zone } : {}),
    }).format(new Date(now));
  if (!tz || minute(tz) === minute(viewerTz)) return null;
  return fmtClock(now, viewerTz, locale).replace(/(\d+:\d+):\d+/, '$1');
}
