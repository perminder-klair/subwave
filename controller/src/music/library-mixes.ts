// The operator Library's Mixes list: what plays well after a track, best first.
//
// The rule is music/mix-fit.ts, which bands mix.mixCompat, the score the pick
// paths and the crossfade read. This file is the read around it:
//
//  1. The target is one library record. Its tempo and the key it ENDS in come
//     from library.bpmKeyFor, as a pick path reads them.
//  2. Candidates are every measured track whose tempo is within reach of the
//     target's (as written, at half time or at double time), read as id, tempo
//     and key from a covering index (library-db/mix-pool.ts). A track with an
//     unrelated tempo is not listed whatever its key.
//  3. They are ranked on those three columns alone, and only the rows that
//     make the page are read in full, a page of ids at a time.
//
// So a candidate is judged on its whole-track key (`musicalKey`, the key its
// row shows), where a pick path would use the key it opens in. That key is in
// key_ranges_json, deep in the wide row, and reading it for every candidate
// would put half the library's analysis JSON through the controller's only
// thread on each request (#1937). mixCompat falls back to the whole-track key
// itself when a track carries no opening key, so this is its own fallback.
//
// What a pick may not be offered is not listed: a never-play track, a row a
// walk is holding (library.servableByIds), the station archive, and the
// target itself.
//
// One row per recording (music/recording-dedupe.ts): a second copy of a song
// on another album (its "Bonus Track Version") is left out, and so is another
// copy of the target. The rows are offered in rank order, so the better-ranked
// copy stays; a tied pair lists the plain edition. Copies are left out as the
// page fills, so a page still holds `limit` rows when the library has them.

import * as db from './library-db.js';
import * as library from './library.js';
import * as blocklist from './blocklist.js';
import * as subsonic from './subsonic.js';
import { RecordingSet } from './recording-dedupe.js';
import { byFit, isCloseEnough, mixMissing, mixScorer, outgoingKey, tempoInReach, tempoWindows, whyOf, type Fit, type MixScore } from './mix-fit.js';

export const MIXES_DEFAULT_LIMIT = 40;
// The browse page's most.
export const MIXES_MAX_LIMIT = 200;
// The most wide rows one request reads while filling its page. A never-play
// rule can block most of a library, and each ranked candidate it blocks is a
// wide row read to find that out. Past this the page is what was found.
const MAX_ROWS_READ = 1000;

type AdminRow = ReturnType<typeof library.adminRow> & { blockedBy: blocklist.BlockRef | null };

export interface MixRow extends AdminRow {
  fit: Fit;
  /** Whether `fit` reaches CLOSE_ENOUGH_FIT: a list with no such row has nothing close enough to mix. */
  closeEnough: boolean;
  compat: number;
  deltaBpm: number;
  factor: MixScore['factor'];
  keySteps: number;
  why: string;
}

export interface MixesAnswer {
  /** The track mixed out of. Listed even when it is on the never-play list. */
  target: AdminRow;
  /** False when the target has no tempo or no Camelot key: nothing can be ranked. */
  analysed: boolean;
  /** What the target lacks, when `analysed` is false. */
  missing: Array<'bpm' | 'key'>;
  /** What the rows were ranked against: the target's tempo and the key it ends in. */
  against: { bpm: number; key: string } | null;
  rows: MixRow[];
}

/** What mixes after `afterId`, best first. null when the library holds no such track. */
export function mixesAfter(afterId: string, limit: number = MIXES_DEFAULT_LIMIT): MixesAnswer | null {
  const record = db.getTrack(afterId);
  if (!record) return null;
  const target: AdminRow = { ...library.adminRow(record), bpm: record.tailBpm ?? record.outro?.bpm ?? record.bpm, blockedBy: blocklist.hitOf(record) };
  const cur = library.bpmKeyFor({ id: afterId }, 'tail');
  const score = mixScorer(cur);
  if (!score) return { target, analysed: false, missing: mixMissing(cur), against: null, rows: [] };
  const against = { bpm: cur.bpm as number, key: outgoingKey(cur) as string };

  // One bucket per fit, so only the fits the page reaches are sorted.
  const buckets = new Map<Fit, Array<{ id: string; score: MixScore }>>();
  for (const [id, bpm, key] of db.mixPool(tempoWindows(against.bpm))) {
    if (id === afterId) continue;
    const s = score(bpm, key);
    if (!s || !tempoInReach(s)) continue;
    const bucket = buckets.get(s.fit);
    if (bucket) bucket.push({ id, score: s });
    else buckets.set(s.fit, [{ id, score: s }]);
  }

  const want = Math.min(Math.max(limit, 1), MIXES_MAX_LIMIT);
  const scoreOf = new Map<string, MixScore>();
  const kept = new RecordingSet<MixRow>((a, b) => byFit(scoreOf.get(a.id) as MixScore, scoreOf.get(b.id) as MixScore) === 0);
  kept.claim(target);
  const rows = kept.rows;
  let read = 0;
  for (const fit of [5, 4, 3, 2, 1] as const) {
    const ranked = (buckets.get(fit) ?? []).sort((a, b) => byFit(a.score, b.score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (let at = 0; at < ranked.length && rows.length < want && read < MAX_ROWS_READ;) {
      const page = ranked.slice(at, at + Math.min(want - rows.length, MAX_ROWS_READ - read));
      at += page.length;
      read += page.length;
      const scores = new Map(page.map(p => [p.id, p.score]));
      for (const rec of library.servableByIds(page.map(p => p.id))) {
        if (subsonic.isStationArchive(rec)) continue;
        const s = scores.get(rec.id) as MixScore;
        scoreOf.set(rec.id, s);
        kept.offer({
          ...library.adminRow(rec),
          bpm: rec.headBpm ?? rec.bpm,
          blockedBy: null,
          fit: s.fit,
          closeEnough: isCloseEnough(s.fit),
          compat: s.compat,
          deltaBpm: s.deltaBpm,
          factor: s.factor,
          keySteps: s.keySteps,
          why: whyOf(s),
        });
      }
    }
    if (rows.length >= want || read >= MAX_ROWS_READ) break;
  }
  return { target, analysed: true, missing: [], against, rows };
}
