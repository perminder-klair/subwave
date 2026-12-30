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
import { YEAR_REASKS_PER_DAY, isCompilationReleaseGroup, releaseGroupYearApplies, type OriginalYearOutcome } from './original-year-policy.js';
import * as db from './library-db.js';
import * as settings from '../settings.js';
import { zonedISODate } from '../time.js';
import { reportProgress } from './tagger-progress.js';
import { mapPool } from '../util/async-pool.js';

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

// The release-group year pass (#2402): an album with a MusicBrainz id is
// asked once, however ordinary it looks, and the release group's
// first-release-date becomes the tracks' original year when it is at least two
// years earlier than their tagged year. Every album answered (matched or
// settled miss) is remembered in album_year_lookup; an error stamps nothing, so
// a later pass asks again.
export interface AlbumYearPassStats {
  albums: number;
  found: number;
  notFound: number;
  errors: number;
  tracks: number;
}

export function dueAlbumYearCandidates(opts: { limit?: number } = {}): db.AlbumYearCandidate[] {
  const { enabled } = yearLookupSettings();
  if (!enabled) return [];
  return db.albumYearCandidates(opts.limit);
}

// At most `limit` due items across both year lanes, for the daily job's gate.
export function dueYearJobCount(limit: number): number {
  const trackIds = dueYearIds({ limit });
  const left = Math.max(0, limit - trackIds.length);
  return trackIds.length + dueAlbumYearCandidates({ limit: left }).length;
}

export async function runAlbumYearLookups(opts: { limit?: number } = {}): Promise<AlbumYearPassStats> {
  const stats: AlbumYearPassStats = { albums: 0, found: 0, notFound: 0, errors: 0, tracks: 0 };
  const candidates = dueAlbumYearCandidates(opts);
  if (!candidates.length) return stats;
  console.log(`[tag] original years: ${candidates.length} album release groups to resolve via MusicBrainz${musicbrainz.MIN_GAP_MS ? ' (~1/s)' : ''}`);
  for (const c of candidates) {
    const outcome = await musicbrainz.lookupReleaseGroupYear({
      releaseGroupId: c.releaseGroupId,
      releaseId: c.releaseMbid,
    });
    if (outcome.kind === 'error') {
      stats.errors += 1;
      continue;
    }
    stats.albums += 1;
    const learned = outcome.releaseGroupId ? `rg:${outcome.releaseGroupId}` : null;
    if (c.releaseMbid && outcome.releaseGroupId) db.setAlbumReleaseGroupId(c.releaseMbid, outcome.releaseGroupId);
    const keys = learned && learned !== c.albumKey ? [c.albumKey, learned] : [c.albumKey];
    if (outcome.kind === 'not-found') {
      stats.notFound += 1;
      db.recordAlbumYearLookup(keys);
      continue;
    }
    stats.found += 1;
    const compilation = isCompilationReleaseGroup(outcome.secondaryTypes);
    for (const t of db.albumYearTrackRows(c.releaseGroupId, c.releaseMbid)) {
      if (t.originalYearSource != null && t.originalYearSource !== 'album-tag') continue;
      if (!releaseGroupYearApplies({
        firstYear: outcome.year,
        taggedYear: t.year,
        secondaryTypes: outcome.secondaryTypes,
      })) continue;
      if (db.setReleaseGroupOriginalYear(t.id, outcome.year)) stats.tracks += 1;
    }
    db.recordAlbumYearLookup(keys, { firstYear: outcome.year, compilation });
  }
  console.log(
    `[tag] original years (release groups) done: ${stats.found} found, ${stats.notFound} not found, ` +
    `${stats.errors} errors, ${stats.tracks} track(s) updated`,
  );
  return stats;
}

// Effectively serial whatever the pool width: every MusicBrainz request waits
// its turn on one chain (musicbrainz.ts). Whoever planned the list decided what
// is due, so a track in it is asked even when it carries an old "not found"
// (gating on that stamp here kept a due miss from ever being re-asked, #2681);
// a trusted, resolved or manual year never is. `automatic` counts the settled
// answers it re-asks against the day's cap; an operator's explicit run doesn't.
export async function runYearLookups(
  ids: readonly string[],
  opts: { automatic?: boolean; concurrency?: number; label?: string } = {},
): Promise<YearPassStats> {
  const stats: YearPassStats = { asked: 0, found: 0, discogs: 0, notFound: 0, errors: 0 };
  if (!ids.length) return stats;
  const label = opts.label ?? '[tag]';
  const sources = discogs.discogsToken() && !discogs.discogsRefused() ? 'MusicBrainz, then Discogs' : 'MusicBrainz';
  console.log(`${label} original years: ${ids.length} era-suspect tracks to resolve via ${sources}${musicbrainz.MIN_GAP_MS ? ' (~1/s)' : ''}`);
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
      console.log(`${label} original years ${stats.asked}/${ids.length} (${stats.found} resolved, ${stats.errors} errors)`);
      reportProgress({ phase: 'enrich', label: 'Resolving original years', done: stats.asked, total: ids.length });
    }
  });
  console.log(
    `${label} original years done: ${stats.found} found` +
      (stats.discogs ? ` (${stats.discogs} from Discogs)` : '') +
      `, ${stats.notFound} not found, ${stats.errors} errors` +
      (stats.errors ? ' (retried later: 1 h, 1 day, then 7 days)' : ''),
  );
  return stats;
}
