// When a show's mood, energy or vocal filter has enough data behind it to be a
// filter at all (#2701). The one place that is decided: the show editor's count
// (show-candidates.ts), both DJ pick paths and the show's own catalogue
// (show-recency.strictShowCatalogue), the sonic journey's destination
// (journey-destination.ts), and since #2709 the auto.m3u coast
// (show-recency.strictShowFiltersSliced), the in-order walk and a prepared
// artist episode (show-recency.closedSetFilters) all read it, so they cannot
// disagree about a show.
//
// These three come from passes that run over a library gradually (the tagger,
// the analyzer, opt-in Demucs), so "no data" is normal and is not "no match".
// Judged on the whole library, three tagged Rock tracks switched the mood filter
// on for a Jazz show with no tagged track, and took it from 427 tracks to 0.
// So coverage is judged on the tracks the show can draw from, its strict pinned
// playlist or else the library, that pass its genre and era.
//
// It answers only "is there data here", never "does the data match": a covered
// show whose moods match nothing keeps its filter and filters to nothing.
//
// Pure over rows the caller has already read. It must never read the library:
// on a pick those rows are the strict show's own catalogue scan.

import { genreMatches, hasEraBound, inYearRange, normGenre, type FilterTrack, type VocalMode, type YearRange } from './show-filter.js';

// How many of a show's genre-and-era tracks must carry the data before that
// filter applies: this share of them, or this many, whichever is fewer. Below it
// the filter would mostly choose between tagged and untagged tracks, not between
// moods, and hold the show to a handful: for a 427-track show 10% is 43 tracks,
// and a mood usually matches only some of those. The count is for a big library,
// where a small share is already plenty (2,000 tagged of 50,000 is 4%).
export const MIN_FILTER_COVERAGE_SHARE = 0.1;
export const MIN_FILTER_COVERAGE_TRACKS = 100;

export type CoverageFacet = 'mood' | 'energy' | 'vocal';

export interface FilterCoverage {
  // Tracks passing the show's genre and era filters, and how many carry each.
  total: number;
  mood: number;
  energy: number;
  vocal: number;
}

export type CoverageShow = {
  moods?: string[] | null;
  energies?: string[] | null;
  vocals?: string | null;
};

// The show's filters with every stood-down one cleared: what may be enforced.
export interface EnforcedFilters {
  moods: string[];
  energies: string[];
  vocals: VocalMode;
}

export type CoverageScope = { genres?: readonly string[] | null; eras?: YearRange[] | null };

// `genres` are resolved library tags; one that resolved to nothing is no filter.
// `into` adds a page to a running tally, so a paged read pays for the walk page
// by page instead of in one block of the event loop (57 ms at 100k tracks).
export function measureFilterCoverage(
  rows: readonly FilterTrack[],
  { genres, eras }: CoverageScope,
  into: FilterCoverage = { total: 0, mood: 0, energy: 0, vocal: 0 },
): FilterCoverage {
  const targets = (genres ?? []).map(normGenre).filter(Boolean);
  const era = hasEraBound(eras) ? eras! : null;
  const out = into;
  for (const row of rows) {
    if (targets.length && !genreMatches(row, targets)) continue;
    if (era && !inYearRange([row], era).length) continue;
    out.total++;
    // Each reads what its filter reads: both mood columns, and any energy, a
    // propagated one on an untagged row included. Vocals count measured heads
    // only (docs/internals/music.md, #1655).
    if (row.moods?.length || row.audioMoods?.length) out.mood++;
    if (row.energy) out.energy++;
    if (row.vocalRanges != null) out.vocal++;
  }
  return out;
}

// Covered tracks a filter needs over `total`. The epsilon keeps a float product
// just over a whole number (0.1 * 70) from asking for one track more.
export function coverageNeeded(total: number): number {
  return Math.min(MIN_FILTER_COVERAGE_TRACKS, Math.ceil(total * MIN_FILTER_COVERAGE_SHARE - 1e-9));
}

// Nothing passing genre and era is nothing to judge, so the filter stands down:
// the show is empty either way, and an un-mirrored library must not lock out the
// tracks Navidrome still returns.
export function hasFilterCoverage(coverage: FilterCoverage, facet: CoverageFacet): boolean {
  return coverage.total > 0 && coverage[facet] >= coverageNeeded(coverage.total);
}

// Whether the show can play only its pinned playlist, which is then what its
// coverage is judged on. A strict playlist that resolved to nothing is no lock on
// the pick paths, and a soft one can be left, so both are judged on the library.
export function judgedOnPlaylist(
  show: { playlistStrict?: boolean } | null | undefined,
  playlistTracks: readonly FilterTrack[] | null | undefined,
): playlistTracks is readonly FilterTrack[] {
  return !!show?.playlistStrict && !!playlistTracks?.length;
}

// A playlist's tracks as library rows. A playlist arrives as raw Subsonic
// children, which carry none of what the station measured, so read as they are a
// fully tagged playlist looks untagged. `libraryRows` may hold other tracks too;
// a track the library does not have stays as it came.
export function playlistCoverageRows(
  playlistTracks: readonly FilterTrack[],
  libraryRows: readonly FilterTrack[],
): FilterTrack[] {
  const wanted = new Set(playlistTracks.map(track => track.id));
  const byId = new Map<string | undefined, FilterTrack>();
  for (const row of libraryRows) if (wanted.has(row.id)) byId.set(row.id, row);
  return playlistTracks.map(track => byId.get(track.id) ?? track);
}

function vocalMode(raw: unknown): VocalMode {
  return raw === 'instrumental' || raw === 'vocal' ? raw : '';
}

// Whether the show sets a filter coverage decides. One that sets none skips the walk.
export function setsCoverageFilter(show: CoverageShow | null | undefined): boolean {
  return !!(show?.moods?.length || show?.energies?.length || vocalMode(show?.vocals));
}

// null = never measured, because the show sets none of the three.
export function enforcedFilters(show: CoverageShow | null | undefined, coverage: FilterCoverage | null): EnforcedFilters {
  if (!coverage) return { moods: [], energies: [], vocals: '' };
  return {
    moods: hasFilterCoverage(coverage, 'mood') ? (show?.moods ?? []) : [],
    energies: hasFilterCoverage(coverage, 'energy') ? (show?.energies ?? []) : [],
    vocals: hasFilterCoverage(coverage, 'vocal') ? vocalMode(show?.vocals) : '',
  };
}

// Measure and decide, for a caller holding every row at once.
export function judgeFilterCoverage(
  show: CoverageShow | null | undefined,
  rows: readonly FilterTrack[],
  scope: CoverageScope,
): { coverage: FilterCoverage | null; enforced: EnforcedFilters } {
  const coverage = setsCoverageFilter(show) ? measureFilterCoverage(rows, scope) : null;
  return { coverage, enforced: enforcedFilters(show, coverage) };
}

// The show editor's line for each filter that is set but standing down.
// `onPlaylist` = judged on the pinned playlist (judgedOnPlaylist).
export function standDownWarnings(
  show: CoverageShow | null | undefined,
  coverage: FilterCoverage | null,
  onPlaylist = false,
): string[] {
  if (!coverage) return [];
  const facets: Array<[CoverageFacet, boolean, string, string]> = [
    ['mood', !!show?.moods?.length, 'mood', 'mood tags'],
    ['energy', !!show?.energies?.length, 'energy', 'an energy level'],
    ['vocal', !!vocalMode(show?.vocals), 'vocal', 'vocal analysis'],
  ];
  const n = (value: number) => value.toLocaleString('en-US');
  return facets
    .filter(([facet, set]) => set && !hasFilterCoverage(coverage, facet))
    .map(([facet, , name, data]) => {
      const where = onPlaylist ? " in this show's pinned playlists" : '';
      if (!coverage.total) return `No track${where} matches this show's genres and years, so the ${name} filter is not active.`;
      return `${n(coverage[facet])} of ${n(coverage.total)} tracks${where} matching this show's genres and years have ${data}, so the ${name} filter is not active. It needs ${n(coverageNeeded(coverage.total))}.`;
    });
}
