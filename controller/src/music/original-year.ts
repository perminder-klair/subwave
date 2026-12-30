// The year facet's runner: ask MusicBrainz for each track's original year and
// record the outcome (library-db recordOriginalYearOutcome). Shared by the
// tagger's enrichment phase, Reconcile, the daily job (year-lookups.ts) and
// `npm run analyze -- --facets year`.
// The rules (what an answer means, when a failed lookup is retried) are in
// music/original-year-policy.ts; which tracks are due is the year facet row
// (library-db/facets.ts yearLookupDueIds).

import * as subsonic from './subsonic.js';
import * as musicbrainz from './musicbrainz.js';
import * as discogs from './discogs.js';
import { YEAR_REASKS_PER_DAY, type OriginalYearOutcome } from './original-year-policy.js';
import * as db from './library-db.js';
import * as settings from '../settings.js';
import { zonedISODate } from '../time.js';
import { reportProgress } from './tagger-progress.js';
import { mapPool } from '../util/async-pool.js';
import type { Step } from './run-log.js';

// MusicBrainz first; Discogs only when MusicBrainz answered that it has no year
// and a token is set. A MusicBrainz error is the outcome as it stands: Discogs
// is not asked, because its year would be kept for good (KEPT_YEAR_SOURCES) and
// one MusicBrainz blip would then lock in the rougher answer where the retry
// schedule would have reached MusicBrainz again. An unanswered Discogs is never
// read as a miss either: after a MusicBrainz miss it makes the result an error.
export async function lookupOriginalYearAnySource(track: {
  title?: string | null;
  artist?: string | null;
  mbid?: string | null;
  year?: number | null;
}): Promise<OriginalYearOutcome> {
  const mb = await musicbrainz.lookupOriginalYear(track);
  if (mb.kind !== 'not-found') return { ...mb, source: 'musicbrainz' };
  const dg = await discogs.lookupDiscogsYear(track);
  // A Discogs that took no part (no token, a refused one) leaves MusicBrainz's miss.
  return dg.kind === 'not-found' && !dg.source ? { kind: 'not-found', source: 'musicbrainz' } : dg;
}

export interface YearPassStats {
  asked: number;
  found: number;
  // Of `found`, the years only Discogs knew.
  discogs: number;
  notFound: number;
  errors: number;
}

// The operator's two settings for it (settings.embedding.enrichment).
export function yearLookupSettings(): { enabled: boolean; retryDays: number } {
  const cfg = (settings.get() as {
    embedding?: { enrichment?: { originalYear?: boolean; originalYearRetryDays?: number } };
  }).embedding?.enrichment;
  return { enabled: cfg?.originalYear !== false, retryDays: cfg?.originalYearRetryDays ?? 0 };
}

// The lookups an automatic pass owes now, in the order it asks them; [] when
// the operator switched lookups off. The answers asked again are held to what
// is left of today's YEAR_REASKS_PER_DAY, which tag runs, Reconcile and the
// daily job (broadcast/year-job.ts) share.
export function dueYearIds(opts: { limit?: number } = {}): string[] {
  const { enabled, retryDays } = yearLookupSettings();
  if (!enabled) return [];
  const reaskLimit = YEAR_REASKS_PER_DAY - db.yearReasksOn(zonedISODate());
  return db.yearLookupDueIds(Date.now(), { retryDays, reaskLimit, limit: opts.limit });
}

// Where the lookups go.
export function yearSources(): string {
  return discogs.discogsToken() && !discogs.discogsRefused() ? 'MusicBrainz, then Discogs' : 'MusicBrainz';
}

// Effectively serial whatever the pool width: every MusicBrainz request waits
// its turn on one chain (musicbrainz.ts). Whoever planned the list decided what
// is due, so a track in it is asked even when it carries an old "not found"
// (gating on that stamp here kept a due miss from ever being re-asked, #2681);
// a trusted, resolved or manual year never is. `automatic` counts the settled
// answers it re-asks against the day's cap; an operator's explicit run doesn't.
// With `step`, the run-log step it runs in says the scope and the result; without
// one (the daily job, an Analyse run) it prints its own lines.
export async function runYearLookups(
  ids: readonly string[],
  opts: { automatic?: boolean; concurrency?: number; label?: string; step?: Step } = {},
): Promise<YearPassStats> {
  const stats: YearPassStats = { asked: 0, found: 0, discogs: 0, notFound: 0, errors: 0 };
  if (!ids.length) return stats;
  const label = opts.label ?? '[tag]';
  const log = (line: string) => { if (!opts.step) console.log(`${label} ${line}`); };
  log(`original years: ${ids.length} era-suspect tracks to resolve via ${yearSources()}${musicbrainz.MIN_GAP_MS ? ' (~1/s)' : ''}`);
  reportProgress({ phase: 'enrich', label: 'Resolving original years', done: 0, total: ids.length });
  await mapPool([...ids], Math.max(1, Math.min(opts.concurrency ?? 4, 4)), async (id) => {
    const t = db.getTrack(id);
    if (!t || !musicbrainz.needsOriginalYearLookup(t, true)) return;
    const reask = opts.automatic === true && db.yearDueFor(id, Date.now(), yearLookupSettings().retryDays) === 'reask';
    let mbid: string | null = null;
    try {
      mbid = (await subsonic.getSong(id))?.musicBrainzId || null;
    } catch { /* MBID is optional — the search path covers it */ }
    const outcome = await lookupOriginalYearAnySource({ title: t.title, artist: t.artist, mbid, year: t.year });
    db.recordOriginalYearOutcome(id, outcome);
    if (reask) db.countYearReask(zonedISODate());
    stats.asked += 1;
    if (outcome.kind === 'found') {
      stats.found += 1;
      if (outcome.source === 'discogs') stats.discogs += 1;
    }
    else if (outcome.kind === 'not-found') stats.notFound += 1;
    else stats.errors += 1;
    if (stats.asked % 25 === 0) {
      log(`original years ${stats.asked}/${ids.length} (${stats.found} resolved, ${stats.errors} errors)`);
      opts.step?.progress(stats.asked, ids.length, 'original years');
      reportProgress({ phase: 'enrich', label: 'Resolving original years', done: stats.asked, total: ids.length });
    }
  });
  log(
    `original years done: ${stats.found} found` +
      (stats.discogs ? ` (${stats.discogs} from Discogs)` : '') +
      `, ${stats.notFound} not found, ${stats.errors} errors` +
      (stats.errors ? ' (retried later: 1 h, 1 day, then 7 days)' : ''),
  );
  return stats;
}
