// The Dash's Listeners card, in sums: who is tuned in, counted three ways
// (where from, on what, on which mount) and how long the longest has stayed.
// Pure, so the counting is tested without Icecast. A row is one listener: the
// controller has already folded Safari's two sockets into one.
import { deviceLabel, type ListenerConnection } from '../../../lib/clientLabel';

export interface TallyPart {
  key: string;
  count: number;
  /** Share of the listeners counted, 0..1. */
  share: number;
}

/** Listeners counted by `keyOf`, most first, ties by name. A listener whose
 *  key is empty is counted under `unknown`, last. */
export function tallyBy(
  rows: readonly ListenerConnection[],
  keyOf: (row: ListenerConnection) => string | undefined,
  unknown = '—',
): TallyPart[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = keyOf(row)?.trim() || unknown;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count, share: rows.length ? count / rows.length : 0 }))
    .sort((a, b) => {
      if ((a.key === unknown) !== (b.key === unknown)) return a.key === unknown ? 1 : -1;
      return b.count - a.count || a.key.localeCompare(b.key);
    });
}

export const byCountry = (rows: readonly ListenerConnection[]): TallyPart[] => tallyBy(rows, r => r.country);
/** By device class (`deviceLabel`, as the Stats page counts them), so the
 *  breakdown stays a handful of parts instead of one per raw client string. */
export const byDevice = (rows: readonly ListenerConnection[]): TallyPart[] =>
  tallyBy(rows, r => deviceLabel(r.userAgent));
export const byMount = (rows: readonly ListenerConnection[]): TallyPart[] => tallyBy(rows, r => r.mount);

/** The longest anyone has been connected, in seconds; 0 for an empty room. */
export function longestSeconds(rows: readonly ListenerConnection[]): number {
  return rows.reduce((max, r) => (Number.isFinite(r.connectedSeconds) ? Math.max(max, r.connectedSeconds) : max), 0);
}

/** A listener's stay as a share of the longest one, 0..1, never so small the
 *  bar disappears for someone who has only just tuned in. */
export function stayShare(seconds: number, longest: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0 || longest <= 0) return 0;
  return Math.max(0.03, Math.min(1, seconds / longest));
}
