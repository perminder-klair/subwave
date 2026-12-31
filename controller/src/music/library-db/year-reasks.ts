// What the year facet keeps about asking settled answers again (#2681), in one
// small table: that the legacy misses were marked, and how many answers were
// re-asked on the last station day. In library.db, not a state file, so the
// tagger child and the daily job count against the same figure and a restart
// forgets neither. The rules are music/original-year-policy.ts.

import type Database from 'better-sqlite3';
import { requireDb } from './handle.js';
import { LEGACY_MISS_SOURCE } from '../original-year-policy.js';

const LEGACY_MARKED = 'legacy-misses-marked';
const REASKED = 'reasked';

const read = (d: Database.Database, key: string): string | null =>
  (d.prepare('SELECT value FROM year_lookup_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;

const write = (d: Database.Database, key: string, value: string) =>
  d.prepare(
    `INSERT INTO year_lookup_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);

// Create the table, and once per library mark the misses stamped before #2288,
// which stored a network error as "not found". They are the not-found rows
// with no lookup host: every answer since records one, and an upgrade derived
// the old ones with none ('seed' when the whole table was created). Only the
// row's source moves, so no year, checked stamp or text vector is touched, and
// a track leaves the group with its next answer however often the station
// restarts in between. Called on every open, after ensureFacetStatus. Returns
// the rows marked.
export function ensureYearReasks(d: Database.Database): number {
  d.exec('CREATE TABLE IF NOT EXISTS year_lookup_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  if (read(d, LEGACY_MARKED) != null) return 0;
  const marked = d.transaction(() => {
    if (read(d, LEGACY_MARKED) != null) return 0;
    const n = d.prepare(
      `UPDATE track_facet_status SET source = ?
        WHERE facet = 'year' AND status = 'unmeasurable' AND reason = 'not-found'
          AND (source IS NULL OR source = 'seed')`,
    ).run(LEGACY_MISS_SOURCE).changes;
    write(d, LEGACY_MARKED, new Date().toISOString());
    return n;
  }).immediate();
  if (marked) console.log(`[library-db] ${marked} original-year misses from before errors were kept apart will be asked again`);
  return marked;
}

// Answers the automatic passes asked again on station day `day` (YYYY-MM-DD).
export function yearReasksOn(day: string): number {
  try {
    const v = JSON.parse(read(requireDb(), REASKED) ?? 'null');
    return v?.day === day && Number.isFinite(v.count) ? v.count : 0;
  } catch {
    return 0;
  }
}

export function countYearReask(day: string): void {
  write(requireDb(), REASKED, JSON.stringify({ day, count: yearReasksOn(day) + 1 }));
}
