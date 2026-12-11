// Which prompts see the full calendar date (day of the month, the month and
// the year) and which see only the weekday. One decision, made here for every
// writer.
//
// Models say whatever the prompt hands them. With "Day: Monday, 30 November"
// in every context block, a Greek station aired the full date in 12 links and
// a handoff greeting in one day, against a house rule asking for it only in
// the hourly time check. A rule in the persona cannot outweigh a fact the
// prompt supplies every time, so the fact is withheld instead: the hourly
// check is the one spoken writer that is handed the date, and every other
// spoken line (links, intros, idents, sign-offs, handoff greetings, ad-libs,
// banter, programme beats and plan, segments) gets the weekday and the season.
//
// Exempt, because the date is their subject:
// - a skill whose subject is the date (`DATE_SUBJECT_SKILLS`: curiosity's "on
//   this day", album-anniversary). Keyed by kind in code, not read from the
//   skill's files, for the reason abstain-policy.ts gives: state/skills is
//   seeded once, so an upgraded station keeps its old SKILL.md. An operator
//   settles it per skill with a `fullDate: true|false` frontmatter line, which
//   wins. The autonomous director, which offers many skills in one prompt,
//   gets the weekday; a date-subject skill's own tool data carries the date
//   (segment-tools.ts withSkillDate), so the date arrives only when that skill
//   is used.
// - operator-facing prompts nobody hears (`operator`: the say suggestions).
//
// Tool data keeps its own dates (a feed item's `published` day, the weather
// forecast's days): those are facts the skill fetched, not this block.
//
// "Full" is weekday, day, month and year (#2503). The year was left out at
// first, and a model then dated an "on this day" item from 2025 against its
// own training year and stood down, calling it a fact "from the future". A
// writer with the full date is handed the year, and a date-subject skill's
// tool data carries it too (`today`, plus `yearsAgo` on each dated item, from
// the station's date: stationYear / withYearsAgo below), so the model never
// does the arithmetic against a year it guessed.
//
// The weekday-only writers are not given the year, deliberately: a year in
// every context block would be a fact a model says on air, which is the
// problem this module exists to stop. Their prompts still carry dated source
// data, though: a news feed item's `published` day (skills/feed.ts) in the
// director's and the news skill's prompts, and the `Release year:` Sleeve Note
// on links (prompts/sleeve-notes.ts). A model guessing its training year read
// those the way it read the "on this day" item, so each keeps its absolute
// date and gains a relative form beside it, counted from the station's date
// (#2513): `publishedAgo` ("1 day ago") on a feed item, from withPublishedAgo
// below for every skill's data, and "Release year: 2025 (last year)" from
// releaseYearAgo. Neither hands the prompt a year it did not already carry.

import { declaredBool } from '../skills/abstain-policy.js';

export type DateDetail = 'full' | 'weekday';

// Prompt writers handed the full date. Everything else, including a writer
// that names nothing, gets the weekday: a new spoken prompt that forgets to
// ask must not bring the date back.
const FULL_DATE_WRITERS: ReadonlySet<string> = new Set(['hourly-check', 'operator']);

export function dateDetailFor(writer?: string | null): DateDetail {
  return writer && FULL_DATE_WRITERS.has(writer) ? 'full' : 'weekday';
}

const DATE_SUBJECT_SKILLS: ReadonlySet<string> = new Set(['curiosity', 'album-anniversary']);

export interface DatedSkill {
  kind?: unknown;
  config?: Record<string, unknown> | null;
}

/** Whether a skill's subject is the date: its own prompt and tool data carry it. */
export function skillWantsFullDate(cap: DatedSkill | null | undefined): boolean {
  const operator = declaredBool(cap?.config?.fullDate);
  if (operator !== undefined) return operator;
  return DATE_SUBJECT_SKILLS.has(String(cap?.kind ?? ''));
}

/** The date detail of a prompt written for one skill. */
export function skillDateDetail(cap: DatedSkill | null | undefined): DateDetail {
  return skillWantsFullDate(cap) ? 'full' : 'weekday';
}

/**
 * The full date as prompts state it, "Monday, 7 December 2026": the context
 * block's full `Day:` line and a date-subject skill's `today` (segment-tools.ts
 * withSkillDate) both build it here, so the two never drift apart. The year is
 * left off when the context has no station-zone `iso` day; null when the day,
 * month or weekday is missing.
 */
export function fullDateText(date: { dayLabel?: unknown; dayOfMonth?: unknown; monthLabel?: unknown; iso?: unknown } | null | undefined): string | null {
  if (!date?.dayLabel || !date?.monthLabel || !date?.dayOfMonth) return null;
  const year = stationYear(date);
  return `${date.dayLabel}, ${date.dayOfMonth} ${date.monthLabel}${year != null ? ` ${year}` : ''}`;
}

/** The station's year, from the date context's station-zone `iso` day, or null. */
export function stationYear(date: { iso?: unknown } | null | undefined): number | null {
  const m = /^(\d{4})-\d{2}-\d{2}$/.exec(String(date?.iso ?? ''));
  return m ? Number(m[1]) : null;
}

// How long ago a past year was, from the station's year; null for a year that
// is not a whole number, or one after the station's (never a negative count).
function yearsBefore(year: unknown, now: number): number | null {
  const y = typeof year === 'string' && /^\d{1,4}$/.test(year.trim()) ? Number(year) : year;
  return typeof y === 'number' && Number.isInteger(y) && y <= now ? now - y : null;
}

/**
 * A date-subject skill's result with `yearsAgo` beside each year it reports,
 * from the station's year: curiosity's `items[].year`, album-anniversary's
 * `releasedYear`. Keyed by kind, like DATE_SUBJECT_SKILLS, because state/skills
 * keeps the tool.mjs a station first booted with. A count the tool already
 * gave is kept, and so is album-anniversary's own `years`, which is that
 * count: a second one could disagree with it around New Year (a seeded copy
 * counts from the host clock), so none is added beside it. Anything else is
 * returned as it came.
 */
export function withYearsAgo(cap: DatedSkill | null | undefined, data: any, now: number | null): any {
  if (now == null || !data || typeof data !== 'object' || Array.isArray(data)) return data;
  const kind = String(cap?.kind ?? '');
  if (kind === 'curiosity' && Array.isArray(data.items)) {
    let changed = false;
    const items = data.items.map((item: any) => {
      if (!item || typeof item !== 'object' || Array.isArray(item) || 'yearsAgo' in item) return item;
      const ago = yearsBefore(item.year, now);
      if (ago == null) return item;
      changed = true;
      return { ...item, yearsAgo: ago };
    });
    return changed ? { ...data, items } : data;
  }
  if (kind === 'album-anniversary' && !('yearsAgo' in data) && !('years' in data)) {
    const ago = yearsBefore(data.releasedYear, now);
    return ago == null ? data : { ...data, yearsAgo: ago };
  }
  return data;
}

// Days between two station-calendar days, YYYY-MM-DD each; null for anything else.
function daysBetween(from: string, to: string): number | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/;
  const a = day.exec(from);
  const b = day.exec(to);
  if (!a || !b) return null;
  const ms = Date.UTC(+b[1], +b[2] - 1, +b[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3]);
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : null;
}

/** How long ago a station day was, from today's station day: "today", "1 day ago", "N days ago"; null when it is unknown or after today. */
export function daysAgoText(day: unknown, today: unknown): string | null {
  const n = daysBetween(String(day ?? ''), String(today ?? ''));
  if (n == null || n < 0) return null;
  return n === 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`;
}

/**
 * Any skill's data with `publishedAgo` beside each feed item's `published`
 * day, counted from the station's `iso` day. The generated feed tool's shape,
 * `headlines[]`, is the dated one; keyed by shape rather than kind, because any
 * skill with a `feed:` line gets that tool. `published` itself is kept, a
 * `publishedAgo` the tool wrote is kept, a day after today gets none (a feed's
 * clock ahead of ours), and anything else is returned as it came.
 */
export function withPublishedAgo<T>(data: T, today: unknown): T {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  const headlines = (data as { headlines?: unknown }).headlines;
  if (!Array.isArray(headlines)) return data;
  let changed = false;
  const dated = headlines.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || 'publishedAgo' in item) return item;
    const ago = daysAgoText((item as { published?: unknown }).published, today);
    if (ago == null) return item;
    changed = true;
    return { ...item, publishedAgo: ago };
  });
  return changed ? { ...data, headlines: dated } : data;
}

/** A release year counted from the station's year: "this year", "last year", "N years ago"; null when either is unknown or the release is after it. */
export function releaseYearAgo(year: unknown, now: number | null): string | null {
  if (now == null) return null;
  const ago = yearsBefore(year, now);
  if (ago == null) return null;
  return ago === 0 ? 'this year' : ago === 1 ? 'last year' : `${ago} years ago`;
}
