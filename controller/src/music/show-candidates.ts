import * as library from './library.js';
import * as settings from '../settings.js';
import * as subsonic from './subsonic.js';
import { applyStrictLocks, hasEraBound, type VocalMode } from './show-filter.js';
import { excludesExplicit, withoutExplicit } from './explicit-policy.js';
import type { VocalEvidence } from './lyric-vocal.js';
import { applyKnownTrackCeiling } from './track-duration.js';
import { applyTrackFloor } from './track-floor.js';
import { judgedOnPlaylist, judgeFilterCoverage, playlistCoverageRows, standDownWarnings } from './filter-coverage-policy.js';
import { resolveExcludedPlaylistIds, resolveShowPlaylistPool } from './show-playlist.js';
import { hotMixOf, withinCurveReach } from './hot-mix-policy.js';
import { hotMixTempoCensus } from './hot-mix-grid.js';
import { wholeBeatGridEnabled } from './whole-beat-grid.js';

export type Candidate = { id?: string; title?: string | null; artist?: string | null; year?: number | null; originalYear?: number | null; isCompilation?: boolean | null; yearUntrusted?: boolean | null; genres?: string[] | null; genre?: string | null; moods?: string[] | null; audioMoods?: string[] | null; energy?: string | null; duration?: number | null; durationSec?: number | null; explicitStatus?: string | null } & VocalEvidence;
type Locks = { genres: string[]; eras: Array<{ fromYear?: number | null; toYear?: number | null }>; moods: string[]; energies: string[]; vocals: VocalMode | null };
export interface ShowCandidateDiagnostic { strict: boolean; library: { indexed: number; matchingFilters: number; afterExclusions: number; effective: number }; playlist: null | { total: number; matchingFilters: number; afterExclusions: number; effective: number }; warnings: string[] }

function hasMusicFilter(show: any): boolean { return !!(show?.genres?.length || show?.moods?.length || show?.energies?.length || show?.vocals || hasEraBound(show?.eras)); }
function filtered(rows: Candidate[], locks: Locks): Candidate[] { return applyStrictLocks(rows, locks, { starve: true }); }
function exclude(rows: Candidate[], ids: Set<string> | null): Candidate[] { return ids?.size ? rows.filter(row => row.id && !ids.has(row.id)) : rows; }

// Pure count funnel. It deliberately excludes recency and journey state: those
// are transient discovery constraints, not properties of a show configuration.
export function buildShowCandidateDiagnostic({ show, libraryRows, playlistRows, excludedIds, locks, minTrackSec = null, maxTrackSec = null, warnings = [] }: { show: any; libraryRows: Candidate[]; playlistRows: Candidate[] | null; excludedIds: Set<string> | null; locks: Locks; minTrackSec?: number | null; maxTrackSec?: number | null; warnings?: string[] }): ShowCandidateDiagnostic {
  const strict = show?.filtersStrict === true && hasMusicFilter(show);
  // Minimum track length (#1573) applies FIRST and to both universes, before the
  // strict split, because unlike the music locks it is not gated on
  // filtersStrict. starve:true — a diagnostic reports what the FILTERS do; the
  // warning below says the station still plays if that leaves nothing.
  //
  // It does NOT move the funnel's INPUT figures: `library.indexed` counts the
  // indexed library and `playlist.total` the playlist. The floor's effect shows
  // up as the drop to the steps below.
  // A clean show's explicit filter is the same kind of step, ahead of it.
  const airable = (rows: Candidate[]) => applyTrackFloor(applyKnownTrackCeiling(withoutExplicit(rows, excludesExplicit(show)), maxTrackSec), minTrackSec, { starve: true });
  const libraryPool = airable(libraryRows);
  const playlistPool = playlistRows ? airable(playlistRows) : null;
  const libraryFiltered = filtered(libraryPool, locks);
  const playlistFiltered = playlistPool ? filtered(playlistPool, locks) : null;
  const libraryEffective = exclude(strict ? libraryFiltered : libraryPool, excludedIds);
  const playlistEffective = playlistFiltered == null ? null : exclude(strict ? playlistFiltered : playlistPool!, excludedIds);
  const playlistStrict = !!(show?.playlistStrict && playlistRows);
  return {
    strict,
    library: { indexed: libraryRows.length, matchingFilters: libraryFiltered.length, afterExclusions: exclude(libraryFiltered, excludedIds).length, effective: playlistStrict ? (playlistEffective?.length ?? 0) : libraryEffective.length },
    playlist: playlistRows == null ? null : { total: playlistRows.length, matchingFilters: playlistFiltered!.length, afterExclusions: exclude(playlistFiltered!, excludedIds).length, effective: playlistEffective!.length },
    warnings,
  };
}

export async function diagnoseShowCandidates(show: any): Promise<ShowCandidateDiagnostic> {
  await library.load();
  const libraryRows = library.candidateFilterTracks();
  const warnings: string[] = [];
  const genres: string[] = [];
  for (const requested of show?.genres ?? []) {
    try { const resolved = await subsonic.resolveGenreName(requested); if (resolved) genres.push(resolved); else warnings.push(`Genre “${requested}” is not present in the library, so it is not an active lock.`); }
    catch { warnings.push(`Could not resolve genre “${requested}”; it is not counted as an active lock.`); }
  }
  const eras = hasEraBound(show?.eras) ? show.eras : [];
  const [playlistPool, excludedIds] = await Promise.all([resolveShowPlaylistPool(show), resolveExcludedPlaylistIds(show)]);
  // The same decision the pick paths make, so this count is what they play. One
  // per show: the library and playlist lines are both counted under it.
  const playlistTracks = playlistPool?.tracks;
  const onPlaylist = judgedOnPlaylist(show, playlistTracks);
  const { coverage, enforced } = judgeFilterCoverage(show, onPlaylist ? playlistCoverageRows(playlistTracks, libraryRows) : libraryRows, { genres, eras });
  warnings.push(...standDownWarnings(show, coverage, onPlaylist));
  const locks: Locks = { genres, eras, moods: enforced.moods, energies: enforced.energies, vocals: enforced.vocals || null };
  if (show?.playlistIds?.length && !playlistPool) warnings.push('None of the pinned playlists could be resolved to tracks.');
  if (show?.filtersStrict !== true && hasMusicFilter(show)) warnings.push('Strict filter is off: matching filters is advisory; the show may draw from the wider library.');
  // The floor the pick paths run under (#1573), resolved through the same
  // settings resolver both pickers use so the count cannot promise tracks a pick
  // would refuse. Named in a warning, since an unexplained drop reads as a
  // broken library.
  const minTrackSec = settings.effectiveMinTrackSec(show);
  const maxTrackSec = settings.effectiveTrackLengthLimits(show).selectionMaxSec;
  if (maxTrackSec) warnings.push(`Tracks with known duration above ${maxTrackSec}s are excluded. Unknown durations pass. An empty eligible pool stays empty; the station relies on its dead-air safety.`);
  if (minTrackSec) warnings.push(`Minimum track length is ${minTrackSec}s, so shorter tracks are excluded from the counts below. If that leaves nothing, the station still plays: the pool picker and the offline fallback both keep going rather than go quiet.`);
  // The count alone cannot tell "held back nothing" from "nothing to hold back".
  if (excludesExplicit(show)) {
    const tagged = libraryRows.length - withoutExplicit(libraryRows, true).length;
    warnings.push(tagged
      ? `${tagged} library track${tagged === 1 ? ' is' : 's are'} tagged explicit and held back from the counts below. Untagged tracks still count.`
      : 'No library track is tagged explicit yet, so most tracks will pass. Tags are only read when you run Reconcile with Navidrome on the Library page: it does not run by itself.');
  }
  if (hotMixOf(show)) {
    const mixNote = hotMixTempoNote(show, libraryRows, wholeBeatGridEnabled() ? (await hotMixTempoCensus()).tempos : null);
    if (mixNote) warnings.push(mixNote);
  }
  return buildShowCandidateDiagnostic({ show, libraryRows, playlistRows: playlistTracks ?? null, excludedIds, locks, minTrackSec, maxTrackSec, warnings });
}

// A DJ Hot Mix show judges tempo only through the Hot Mix resolver (music/
// hot-mix-policy.ts mixTempoOf, the trusted fitted grid's tempo,
// hot-mix-grid.ts hotMixTempoCensus): how much of the library it can judge,
// and, with a curve, how much of that ever fits its windows. `tempos` null:
// whole-track beat grids are off, so it can judge none. Null for any other
// show.
export function hotMixTempoNote(show: any, libraryRows: readonly Candidate[], tempos: ReadonlyMap<string, number> | null): string | null {
  const hm = hotMixOf(show);
  if (!hm) return null;
  if (!tempos) {
    return 'Hot Mix judges tempo on whole-track beat grids, which are off (Settings → Library → Beat grids): no track has a tempo it trusts, so the DJ\'s discovery tools offer nothing, the pool picker behind them picks without a tempo step, and every transition is the safe one.';
  }
  let known = 0;
  let reach = 0;
  for (const row of libraryRows) {
    const bpm = row.id ? tempos.get(row.id) : undefined;
    if (bpm == null) continue;
    known++;
    if (withinCurveReach(bpm, hm)) reach++;
  }
  const head = `Hot Mix judges tempo on the whole-track beat grid only: ${known} of ${libraryRows.length} library tracks have a tempo it trusts, and the rest are left out of its picks.`;
  if (!hm.curve.length) return head;
  const lo = Math.min(...hm.curve.map((p) => p.bpm));
  const hi = Math.max(...hm.curve.map((p) => p.bpm));
  const span = lo === hi ? `${lo} BPM` : `${lo}-${hi} BPM`;
  return `${head} ${reach} of them sit within ±${hm.maxStepPct}% of the curve (${span}).`;
}
