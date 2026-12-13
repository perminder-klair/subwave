// What a Dash Requests row says about one request, kept out of the component so
// it is tested on its own.
import { fmtClockMinute } from '../../../lib/format';
import type { StationLocale } from '../../../lib/types';

// routes/request.ts writes `path` (which route answered) and `pickSource` (how
// that route chose). They often say the same thing ("agent" and "agent"), so
// the row shows the route once, in words, and the choice only when it adds
// something: "agent:off-topic" under the agent reads "off-topic".
const PATH_LABELS: Record<string, string> = {
  agent: 'DJ agent',
  cascade: 'rules',
  chat: 'chat',
  'more-like-this': 'more like this',
};

export function requestHow(path: string | null | undefined, pickSource: string | null | undefined): {
  route: string | null;
  detail: string | null;
} {
  const route = path ? (PATH_LABELS[path] ?? path) : null;
  let detail = pickSource?.trim() || null;
  if (detail && path) {
    if (detail === path) detail = null;
    else if (detail.startsWith(`${path}:`)) detail = detail.slice(path.length + 1) || null;
  }
  // A chat the agent answered.
  if (path === 'chat' && detail === 'agent-chat') detail = 'answered by the agent';
  if (!route && detail) return { route: detail, detail: null };
  return { route, detail };
}

// How long the request took to answer, from `ms`.
export function fmtTook(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const whole = Math.round(s);
  return `${Math.floor(whole / 60)} min ${String(whole % 60).padStart(2, '0')} s`;
}

// When it was asked, on the station's clock: "Thu 19 Nov · 08:30". The day is
// there because the list reaches back several days.
export function fmtRequestWhen(
  t: string | number | null | undefined,
  tz?: string | null,
  locale?: StationLocale | null,
): string {
  if (t == null) return '';
  const date = new Date(t);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      weekday: 'short', day: 'numeric', month: 'short',
      ...(tz ? { timeZone: tz } : {}),
    }).formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
    return `${part('weekday')} ${part('day')} ${part('month')} · ${fmtClockMinute(date, tz, locale)}`;
  } catch {
    return '';
  }
}

// ─── The request line ───────────────────────────────────────────────────────
// The card's summary and grouping. A request was either answered (`resolved`:
// a track went to air, or the DJ replied to a question) or it was not; nothing
// here reads more into a status than that.

interface RequestLike {
  t?: string;
  status?: string;
  ms?: number | null;
}

export type RequestFilter = 'all' | 'answered' | 'missed';

export const requestAnswered = (r: Pick<RequestLike, 'status'>): boolean => r.status === 'resolved';

export function filterRequests<T extends RequestLike>(requests: readonly T[], filter: RequestFilter): T[] {
  if (filter === 'all') return [...requests];
  return requests.filter(r => requestAnswered(r) === (filter === 'answered'));
}

export interface RequestTally {
  total: number;
  answered: number;
  missed: number;
  /** The middle answer time of the requests that carry one, or null. */
  medianMs: number | null;
}

export function requestTally(requests: readonly RequestLike[]): RequestTally {
  const answered = requests.filter(requestAnswered).length;
  const times = requests
    .map(r => r.ms)
    .filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms >= 0)
    .sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  const medianMs = !times.length ? null : times.length % 2 ? times[mid]! : (times[mid - 1]! + times[mid]!) / 2;
  return { total: requests.length, answered, missed: requests.length - answered, medianMs };
}

/** The station's calendar day a request was asked on, as a sortable key
 *  ("2026-11-19"), or '' when its time can't be read. */
export function requestDayKey(t: string | number | null | undefined, tz?: string | null): string {
  if (t == null) return '';
  const date = new Date(t);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      year: 'numeric', month: '2-digit', day: '2-digit', ...(tz ? { timeZone: tz } : {}),
    }).format(date);
  } catch {
    return '';
  }
}

/** The heading over a day's requests: "Today", "Yesterday", else "Thu 19 Nov",
 *  all on the station's calendar. */
export function requestDayLabel(t: string | number | null | undefined, now: number, tz?: string | null): string {
  const key = requestDayKey(t, tz);
  if (!key) return 'Undated';
  if (key === requestDayKey(now, tz)) return 'Today';
  if (key === requestDayKey(now - 86_400_000, tz)) return 'Yesterday';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      weekday: 'short', day: 'numeric', month: 'short', ...(tz ? { timeZone: tz } : {}),
    }).formatToParts(new Date(t!));
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
    return `${part('weekday')} ${part('day')} ${part('month')}`;
  } catch {
    return key;
  }
}

/** Consecutive requests gathered under the station day they were asked on,
 *  in the order given (the list arrives newest first). */
export function groupByDay<T extends RequestLike>(
  requests: readonly T[],
  now: number,
  tz?: string | null,
): { label: string; rows: T[] }[] {
  const groups: { label: string; rows: T[] }[] = [];
  for (const r of requests) {
    const label = requestDayLabel(r.t, now, tz);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.rows.push(r);
    else groups.push({ label, rows: [r] });
  }
  return groups;
}
