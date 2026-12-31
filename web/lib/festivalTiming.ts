// The Festivals panel's "now" badge, "up next" countdown and date label.
// Whether a festival is on is the controller's own rule (festivalActiveOn in
// the mirrored settings schema), so the badge cannot disagree with
// getFestivalContext about which days a festival covers. The panel judges the
// browser's date, not the station's timezone, as it always has.

import {
  festivalActiveOn, festivalDateUtc, festivalEnd, festivalRule,
  type SettingsFestivalDates, type SettingsFestivalRule,
} from './schemas.generated';

export type FestivalDates = SettingsFestivalDates;

const DAY_MS = 86400000;
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_WEEKS: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', [-1]: 'last' };
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `active`: on today. `until`: whole days to the next start date (0 = today). */
export function festivalTiming(f: FestivalDates, now: Date): { active: boolean; until: number } {
  const t0 = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const diffs = [-1, 0, 1].map(dy => (festivalDateUtc(f, now.getFullYear() + dy) - t0) / DAY_MS);
  return {
    active: festivalActiveOn(f, {
      year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate(),
    }),
    until: Math.min(...diffs.filter(d => d >= 0)),
  };
}

/**
 * The month and day the calendar lists a festival under. One that moves every
 * year is listed on its next date, or the one it is on for now.
 */
export function festivalListDate(
  f: FestivalDates, now: Date,
): { year: number; month: number; day: number; weekday: string } | null {
  if (!festivalRule(f)) return null;
  const t0 = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const at = [-1, 0, 1]
    .map(dy => festivalDateUtc(f, now.getFullYear() + dy))
    .find(t => t + (f.windowDays || 0) * DAY_MS >= t0);
  if (at == null) return null;
  const d = new Date(at);
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    weekday: SHORT_DAYS[d.getUTCDay()]!,
  };
}

/** "Thu 26 Nov 2026": when a festival that moves is next on, for the editor. */
export function festivalNextLabel(f: FestivalDates, now: Date): string | null {
  const d = festivalListDate(f, now);
  return d && `${d.weekday} ${d.day} ${SHORT_MONTHS[d.month - 1]} ${d.year}`;
}

function ruleLabel(rule: SettingsFestivalRule): string {
  if (rule.kind === 'weekday') return `${SHORT_WEEKS[rule.week]} ${SHORT_DAYS[rule.weekday]}`;
  if (rule.offset === 0) return 'Easter';
  return `Easter ${rule.offset < 0 ? '−' : '+'}${Math.abs(rule.offset)}d`;
}

/**
 * The row's date note: "28 Nov – 2 Jan" for a range, "±3d" for a window, else
 * null. A festival that moves says its rule first: "4th Thu", "Easter −2d ±1d".
 */
export function festivalSpanLabel(f: FestivalDates): string | null {
  const end = festivalEnd(f);
  if (end) {
    return `${f.day} ${SHORT_MONTHS[f.month - 1]} – ${end.day} ${SHORT_MONTHS[end.month - 1]}`;
  }
  const rule = festivalRule(f);
  return [rule && ruleLabel(rule), f.windowDays ? `±${f.windowDays}d` : null].filter(Boolean).join(' ') || null;
}
