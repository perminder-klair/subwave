// One row per recording in an operator listing. A library can hold the same
// recording on more than one album (an album and its "Bonus Track Version", a
// single and the album it came from), each copy its own track id, and a
// ranked list that names both shows the same song twice.
//
// Two rows are the same recording when their titles and their artists match,
// case and accents aside (recency.nameKey, with the accents taken off), and
// their durations are within DURATION_SLACK_SEC. A row missing any of the three
// is never a copy of anything: a guess here would hide a different song.
//
// The list is offered in rank order, and the first copy is the one kept. When
// a later copy ties with it (the caller says what a tie is) and the kept one
// sits on a reissue while the later one does not (album-kind.isReissueTitle,
// the rule the Era tab already reads), the later one takes its place, so a
// tied pair lists the plain edition.
//
// A recording can be claimed without being listed (`claim`): the Mixes list
// claims its target, so another copy of the track being mixed out of is never
// suggested as what plays after it.

import { nameKey } from './recency.js';
import { isReissueTitle } from './album-kind.js';

/** Copies of one recording can differ by a second or so of padding. */
export const DURATION_SLACK_SEC = 2;

export interface RecordingFacts {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  /** Seconds, as a Library row's `duration`. */
  duration?: number | null;
}

const fold = (s: unknown) => nameKey(String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, ''));

/** The title-and-artist key two copies share, or null when either is missing. */
export function recordingKey(row: RecordingFacts): string | null {
  const title = fold(row.title);
  const artist = fold(row.artist);
  return title && artist ? `${artist}\u0000${title}` : null;
}

const knownDuration = (d: unknown): d is number => typeof d === 'number' && Number.isFinite(d) && d > 0;

/** Whether two rows are copies of one recording. */
export function sameRecording(a: RecordingFacts, b: RecordingFacts): boolean {
  const key = recordingKey(a);
  return key !== null && key === recordingKey(b)
    && knownDuration(a.duration) && knownDuration(b.duration)
    && Math.abs(a.duration - b.duration) <= DURATION_SLACK_SEC;
}

/** Rows offered best first, kept one per recording. */
export class RecordingSet<T extends RecordingFacts> {
  readonly rows: T[] = [];
  // By key: each kept or claimed row, and where it sits in `rows` (-1 claimed).
  private readonly byKey = new Map<string, Array<{ row: RecordingFacts; at: number }>>();

  /** @param tied whether two rows rank equal, so the plain edition may win. */
  constructor(private readonly tied: (kept: T, later: T) => boolean = () => false) {}

  /** Hold a recording out of the list without listing it. */
  claim(row: RecordingFacts): void {
    const key = recordingKey(row);
    if (key) this.slot(key).push({ row, at: -1 });
  }

  /** Offer the next row in rank order: listed, dropped as a copy, or put in place of a tied reissue copy. */
  offer(row: T): void {
    const key = recordingKey(row);
    if (!key) { this.rows.push(row); return; }
    const slot = this.slot(key);
    const copy = slot.find(k => sameRecording(k.row, row));
    if (!copy) {
      slot.push({ row, at: this.rows.length });
      this.rows.push(row);
      return;
    }
    if (copy.at < 0) return;
    const kept = this.rows[copy.at];
    if (isReissueTitle(kept.album) && !isReissueTitle(row.album) && this.tied(kept, row)) {
      this.rows[copy.at] = row;
      copy.row = row;
    }
  }

  private slot(key: string) {
    let s = this.byKey.get(key);
    if (!s) this.byKey.set(key, s = []);
    return s;
  }
}

/** `rows`, best first, one per recording. */
export function onePerRecording<T extends RecordingFacts>(rows: Iterable<T>, tied?: (kept: T, later: T) => boolean): T[] {
  const set = new RecordingSet<T>(tied);
  for (const row of rows) set.offer(row);
  return set.rows;
}
