import { prepareEpisodeContext, showPreparation } from '../broadcast/show-preparation.js';
import type { ArtistEpisodeSource } from './episode-source.js';
// The "pool path": build a balanced candidate pool from the Subsonic and
// library sources in buildCandidates(), one LLM call to pick one. Fallback for the session DJ agent.

import * as subsonic from './subsonic.js';
import { selectionFlows, flowForPrompt, type FlowSelection } from './sub-flow-selection.js';
import { pickerScope, type PickerScope } from '../llm/tools.js';
import * as playlistStore from './playlists.js';
import { clearPickerSourceCache } from '../llm/tools.js';
import { shortlistOffers } from './shortlist-offers.js';
import * as library from './library.js';
import { isInstrumental } from './lyric-vocal.js';
import * as dj from '../llm/dj.js';
import { nearestId } from '../llm/sdk.js';
import { logEvent } from '../observability/events.js';
import * as settings from '../settings.js';
import { bpmCompat, keyCompat } from './mix.js';
import { shuffle } from '../util/shuffle.js';
import { mapPool } from '../util/async-pool.js';
import { artistRootKey, creditInRoots, filterPickerCandidates, recencyWindowsForLibrary, trackKey } from './recency.js';
import { albumKeyFor } from './album-facts.js';
import { applyKnownTrackCeiling } from './track-duration.js';
import { applyTrackFloor } from './track-floor.js';
import { AIRING_RANK_WEIGHT, freshness, freshnessBiasedOrder, lastAiredMsOf, unairedFlag, type AiredIndex } from './airing.js';
import { normGenre, genreMatches, genreResolutionWarningOnce, preferGenre, preferEra, inYearRange, preferEnergy, preferEnergyStrict, preferMood, preferVocals, applyStrictLocks, hasEraBound, eraSpan, type YearRange, type VocalMode } from './show-filter.js';
import { explicitGate } from './explicit-policy.js';
import { chooseSyncedFirst, describeTempoWindow, hotMixOf, hotMixRankTarget, nearestTempoFallback, tempoWindowFor, type TempoWindow } from './hot-mix-policy.js';
import { PHRASE_READY_FLAG, phraseReadyBarsOf, preferPhraseReady } from './phrase-ready-policy.js';
import { phraseReadyTiers } from './phrase-ready.js';
import { chooseOnHotMix, type HotMixFacts } from './hot-mix-facts.js';
import { showRunPosition } from '../broadcast/show-boundary.js';
import { resolveShowPlaylistPool, resolveExcludedPlaylistIds, type PlaylistPool } from './show-playlist.js';
import { allowsMoodPlaylistDiscovery } from './discovery-policy.js';
import { episodeUnderSteer, openingArtistSpan, spaceOpeningList, steeredShow } from './steer.js';
import type { Steer } from '../schemas/steer.js';
import type { EnforcedFilters } from './filter-coverage-policy.js';
import { hardRecentFor, pickFilters, showNoRepeatGuard, strictShowCatalogueSliced } from './show-recency.js';
import * as likes from '../broadcast/likes.js';
import { ARTIST_VARIETY_WINDOW } from '../broadcast/dj-agent/artist-guard.js';
import { groundPickNote, onAirPickNoteLanguage } from '../broadcast/dj-agent/pick-note.js';
import { pickNoteLanguageClause } from '../broadcast/dj-agent/pick-reason-language.js';

// Raw Subsonic child, slimTrack library row, or Last.fm stub. A structural
// superset of show-filter's FilterTrack and recency's CandidateLike.
interface Candidate {
  subFlow?: FlowSelection;
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  // Album-cooldown surface. A missing flag is "no evidence", not a compilation.
  albumArtist?: string | null;
  isCompilation?: boolean | null;
  yearUntrusted?: boolean | null;
  year?: number | string | null;
  genre?: string | null;
  explicitStatus?: string | null;
  duration?: number | null;
  // Library rows spell it `durationSec`; both names must stay or the #1573
  // floor reads library rows as unknown.
  durationSec?: number | null;
  moods?: string[] | null;
  energy?: string | null;
  paceMean?: number | null;
  bpm?: number | null;
  key?: string | null;
  structure?: unknown[] | null;
  _source?: string | null;
  _similarity?: number | null;
}

interface QueueEntry {
  track: Candidate;
}

const CANDIDATE_CAP = 18;
const HISTORY_DEPTH = 4;

// Per-source caps so the LLM sees a balanced mix rather than 15 similar songs.
const CAP_SIMILAR = 8;
const CAP_MOOD_LIBRARY = 10;
const CAP_PLAYLIST = 6;
const CAP_RECENT = 4;
const CAP_FREQUENT = 4;
const CAP_SIMILAR_ARTIST = 4;
const CAP_EMBEDDING_SIMILAR = 4;
const CAP_SONIC_SIMILAR = 4;
const CAP_AUDIO_SIMILAR = 4;
const CAP_LIKED = 4;
const CAP_EXPLORE = 4;
const CAP_MOOD_WILDCARD = 3;
// Show-dedicated sources dominate; other discovery sources shrink by
// SHOW_NARROW_FACTOR. Strict raises the cap so matches still fill CANDIDATE_CAP.
const CAP_SHOW_GENRE = 12;
const CAP_SHOW_GENRE_STRICT = 24;
const CAP_SHOW_PLAYLIST = 12;
const CAP_SHOW_PLAYLIST_STRICT = 24;
const SHOW_NARROW_FACTOR = 0.5;
// In-flight Navidrome queries per multi-genre show. Small on purpose.
const SHOW_GENRE_FETCH_CONCURRENCY = 4;

const CACHE_TTL_MS = 30 * 60 * 1000;
// Shorter TTL for an EMPTY result, so a transient blank clears quickly.
const EMPTY_CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map();
let cacheGeneration = 0;
async function memo(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return hit.val;
  const generation = cacheGeneration;
  const val = await fn();
  const isEmpty = Array.isArray(val) ? val.length === 0 : val == null;
  if (generation === cacheGeneration) {
    cache.set(key, { val, until: Date.now() + (isEmpty ? Math.min(EMPTY_CACHE_TTL_MS, ttl) : ttl) });
  }
  return val;
}

// Must be called when the Navidrome creds change: entries hold old server ids.
export function clearPoolCache() {
  cacheGeneration++;
  cache.clear();
  clearPickerSourceCache();
  offered.clear();
  shortlistOffers.clear();
}

// Offered-but-not-picked memory: a capped ranking penalty decaying with the
// memo window; the chosen track's entry clears. A penalty, never a filter.
const OFFER_PENALTY = 0.15;
const OFFER_PENALTY_CAP = 0.45;
const offered = new Map<string, { count: number; at: number }>();

function offerPenalty(id: string | undefined, nowMs: number): number {
  if (!id) return 0;
  const e = offered.get(id);
  if (!e || nowMs - e.at > CACHE_TTL_MS) return 0;
  return Math.min(OFFER_PENALTY_CAP, e.count * OFFER_PENALTY);
}

function recordOffered(ids: Array<string | undefined>) {
  const now = Date.now();
  // Lazy sweep so the map tracks the live memo window, not all time.
  if (offered.size > 500) {
    for (const [id, e] of offered) {
      if (now - e.at > CACHE_TTL_MS) offered.delete(id);
    }
  }
  for (const id of ids) {
    if (!id) continue;
    const e = offered.get(id);
    offered.set(id, { count: (e?.count ?? 0) + 1, at: now });
  }
}

// Prefers the analyzer's numbers over the candidate's own ID3-derived fields
// (#862), and carries the boundary keys (keyStart/keyEnd).
function analysisFor(t: Candidate, side: 'head' | 'tail' | 'track'): { bpm: number | null; key: string | null; keyStart?: string | null; keyEnd?: string | null } {
  return library.bpmKeyFor(t, side);
}

// Soft re-rank, never a filter: random base nudged up for tempo/harmonic
// compatibility and freshness. Key compares the pair the transition meets.
function softRankByCompat(pool: Candidate[], current: { bpm: number | null; key: string | null; keyEnd?: string | null }, aired: AiredIndex, analysisOf: (t: Candidate) => ReturnType<typeof analysisFor>): Candidate[] {
  const now = Date.now();
  const hasAnchor = current.bpm != null || current.key != null;
  return pool
    .map((t) => {
      const compat = hasAnchor
        ? (() => {
            const a = analysisOf(t);
            return 0.4 * bpmCompat(current.bpm, a.bpm) + 0.3 * keyCompat(current.keyEnd ?? current.key, a.keyStart ?? a.key);
          })()
        : 0;
      const fresh = AIRING_RANK_WEIGHT * freshness(lastAiredMsOf(t, aired), now);
      return { t, score: Math.random() + compat + fresh - offerPenalty(t.id, now) };
    })
    .sort((x, y) => y.score - x.score)
    .map((s) => s.t);
}

// Show music-steering filters, never-starve by default; `strict`
// (show.filtersStrict) filters discovery sources too. Lists are OR within an
// attribute, AND across them (#929); empty list = no constraint. `enforced` is what
// the strict steps may apply of moods, energies and vocals once coverage is judged
// (filter-coverage-policy.ts); the soft leans keep reading the show's own lists.
type ShowFilter = { moods: string[]; genres: string[]; eras: YearRange[]; energies: string[]; vocals: VocalMode; strict?: boolean; excludeExplicit?: boolean; enforced?: EnforcedFilters | null; tempoWindow?: TempoWindow | null; phraseReadyBars?: number | null } | null;
export type StrictGenreResolution = { genres: string[]; warnings: string[] };

// Exported for the in-order walk (music/playlist-order-next.ts), which needs the
// same free-text → library-tag resolution to apply the same strict genre lock.
// Reads only `strict` and `genres`, hence the narrow parameter.
export async function resolveStrictGenres(showFilter: Pick<NonNullable<ShowFilter>, 'genres' | 'strict'> | null): Promise<StrictGenreResolution> {
  const genres: string[] = [];
  const warnings: string[] = [];
  if (!showFilter?.strict || !showFilter.genres.length) return { genres, warnings };
  for (const g of showFilter.genres) {
    try {
      const resolved = await subsonic.resolveGenreName(g);
      const warning = genreResolutionWarningOnce(g, resolved);
      if (warning) warnings.push(warning);
      if (resolved) genres.push(resolved);
    } catch {}
  }
  return { genres, warnings };
}

function hasMusicFilter(f: ShowFilter): boolean {
  return !!f && (f.genres.length > 0 || hasEraBound(f.eras));
}

function notRecent(recentIds: Set<string>) {
  return (t: Candidate) => t && t.id && !recentIds.has(t.id);
}

// Fresh-only sample, no never-starve: starvation is handled at wider scopes
// (the pool's relaxation cascade, the explore slot, the auto.m3u coast).
function sampleFreshCandidates(items: Candidate[], recentIds: Set<string>, cap: number): Candidate[] {
  return items.filter(notRecent(recentIds)).slice(0, cap);
}

// Unlike sampleFresh, dedicated show sources never-starve: they are the pool's
// only in-filter contributors. `hardRecent` (never-pickable) must be pruned
// BEFORE the cap or a full-rotation anchor (#1612) misses its last track.
function sampleShowSource(
  items: Candidate[],
  recentIds: Set<string>,
  cap: number,
  hardRecent: { ids: Set<string>; keys: Set<string> } | null = null,
): Candidate[] {
  let base = items;
  if (hardRecent && (hardRecent.ids.size || hardRecent.keys.size)) {
    const pickable = items.filter((t) =>
      !(t?.id && hardRecent.ids.has(t.id)) && !hardRecent.keys.has(trackKey(t)));
    if (pickable.length) base = pickable;
  }
  const fresh = base.filter(notRecent(recentIds));
  return (fresh.length > 0 ? fresh : base).slice(0, cap);
}

async function tracksFromAlbums(albums: { id: string }[], perAlbum: number, max: number, maxTrackSec: number | null) {
  const out: Candidate[] = [];
  for (const a of albums) {
    if (out.length >= max) break;
    try {
      const songs = await subsonic.getAlbum(a.id);
      out.push(...shuffle(applyKnownTrackCeiling(songs, maxTrackSec)).slice(0, perAlbum));
    } catch {}
  }
  return out;
}

async function buildCandidates(mood: string | null | undefined, recentIds: Set<string>, recentKeys: Set<string>, recentArtistRoots: Set<string>, recentAlbums: Set<string>, currentTrack: Candidate | null, rankTarget: { bpm: number | null; key: string | null } | null = null, audioWaypoint: number[] | null = null, showFilter: ShowFilter = null, hardRecentIds: Set<string> = new Set(), hardRecentKeys: Set<string> = new Set(), playlistPool: PlaylistPool | null = null, playlistStrict = false, blockedArtists: Set<string> = new Set(), strictGenreResolution: StrictGenreResolution = { genres: [], warnings: [] }, lengthLimits: { minTrackSec: number | null; maxTrackSec: number | null } = { minTrackSec: null, maxTrackSec: null }, exhaustiveRotation = false, excludedIds: Set<string> | null = null, episodeSource: ArtistEpisodeSource | null = null, hasPlaylistAnchor = false, flowScope: PickerScope | null = null, requireFreshArtist = false) {
  await library.load();
  const { minTrackSec, maxTrackSec } = lengthLimits;
  // A clean show, applied where each source enters: every never-starve step
  // below then runs inside what may air, so those are what give way.
  const clean = explicitGate<Candidate>(showFilter);
  // Prohibited rows must not consume a source's finite sampling slots.
  const sampleFresh = (items: Candidate[], ids: Set<string>, cap: number) =>
    sampleFreshCandidates(clean.pass(applyKnownTrackCeiling(items, maxTrackSec)), ids, cap);
  // knnExclude pushes the recency union INTO the KNN queries so an aired
  // cluster answers with the next neighbours out, not with fewer rows.
  const aired = library.lastAiredInfo();
  const nowMs = Date.now();
  const knnExclude: Set<string> = new Set([...recentIds, ...hardRecentIds]);
  const pool: Candidate[] = [];
  const sources: Record<string, number> = {};
  const add = (label: string, items: Candidate[]) => {
    if (!items?.length) return;
    items = clean.pass(applyKnownTrackCeiling(items, maxTrackSec));
    pool.push(...items.map((t) => ({ ...t, _source: label })));
    sources[label] = (sources[label] || 0) + items.length;
  };
  // Strict hard-filters the final pool to the anchor; soft lets it dominate.
  const hasPlaylist = !!playlistPool?.tracks?.length;
  const strictPlaylist = hasPlaylist && playlistStrict;
  const narrow = hasMusicFilter(showFilter) || hasPlaylist;
  const nz = (cap: number) => (narrow ? Math.max(2, Math.ceil(cap * SHOW_NARROW_FACTOR)) : cap);

  const strict = !!(showFilter?.strict
    && (showFilter.genres.length || showFilter.moods.length || showFilter.energies.length
      || showFilter.vocals || hasEraBound(showFilter.eras)));
  // Free-text genres resolved to exact library tags once, up front. None
  // resolving means no genre filter at all, so a misspelling can't strand the show.
  const strictGenres = strictGenreResolution.genres;
  const enforced = showFilter?.enforced ?? showFilter;
  const genreWarnings = strictGenreResolution.warnings;
  // Hard-prefer every set filter in strict mode; a no-op otherwise. Each
  // prefer* never-starves, so leaning a source can only tighten it.
  const lean = (items: Candidate[]): Candidate[] => {
    let out = clean.pass(items);
    if (!strict) return out;
    if (strictGenres.length) out = preferGenre(out, strictGenres);
    out = preferEra(out, showFilter!.eras);
    out = preferMood(out, enforced!.moods);
    out = preferEnergyStrict(out, enforced!.energies);
    out = preferVocals(out, enforced!.vocals);
    return out;
  };

  if (episodeSource) add('episode-artist', episodeSource.tracks);
  else {
  // 1. Similar-songs from the expected predecessor — strongest contextual signal.
  if (currentTrack?.id) {
    try {
      const similar = await subsonic.getSimilarSongs(currentTrack.id, {
        count: 20,
      });
      // Freshness-biased, never the server's Last.fm rank (which pins the
      // same top-8 per seed).
      add('similar', sampleFresh(freshnessBiasedOrder(lean(similar), aired, nowMs), recentIds, nz(CAP_SIMILAR)));
    } catch {}
  }

  // 1b. Embedding-KNN over the library; [] when the seed has no vector yet.
  if (currentTrack?.id) {
    try {
      const knn = library.tracksLikeThis(currentTrack.id, 30, { excludeIds: knnExclude });
      add('embedding-similar', sampleFresh(freshnessBiasedOrder(lean(knn), aired, nowMs), recentIds, nz(CAP_EMBEDDING_SIMILAR)));
    } catch {}
  }

  // 1c. Sonic-similarity — OpenSubsonic `sonicSimilarity`; no-op when absent.
  if (currentTrack?.id) {
    try {
      if (await subsonic.supportsSonicSimilarity()) {
        const sonic = await subsonic.getSonicSimilarTracks(currentTrack.id, { count: 20 });
        add('sonic-similar', sampleFresh(freshnessBiasedOrder(lean(sonic), aired, nowMs), recentIds, nz(CAP_SONIC_SIMILAR)));
      }
    } catch {}
  }

  // 1d. Audio-KNN (CLAP) over the waveform. With a sonic journey active the
  // anchor is the journey's waypoint vector, so the pool drifts to the destination.
  if (audioWaypoint && audioWaypoint.length) {
    try {
      const knn = library.tracksByAudioVector(audioWaypoint, 30, { excludeIds: knnExclude });
      add('audio-journey', sampleFresh(freshnessBiasedOrder(lean(knn), aired, nowMs), recentIds, nz(CAP_AUDIO_SIMILAR)));
    } catch {}
  } else if (currentTrack?.id) {
    try {
      const knn = library.tracksLikeThisAudio(currentTrack.id, 30, { excludeIds: knnExclude });
      add('audio-similar', sampleFresh(freshnessBiasedOrder(lean(knn), aired, nowMs), recentIds, nz(CAP_AUDIO_SIMILAR)));
    } catch {}
  }

  // 1d-bis. Listener favourites (#991), behind likes.influenceDj. Never a lock.
  try {
    const favs = likes.djFavourites(settings.get()?.likes).map((f) => f.track);
    add('listener-liked', sampleFresh(lean(shuffle(favs)), recentIds, nz(CAP_LIKED)));
  } catch {}

  // 1e. Show genres / decades. getRandomSongs takes ONE genre + ONE year range,
  // so it is one call per genre against eraSpan, then inYearRange, then energy-prefer.
  if (hasMusicFilter(showFilter)) {
    try {
      // Reuse the strict-resolved tags when already paid for above.
      const genreNames: string[] = strict ? [...strictGenres] : [];
      if (!genreNames.length && showFilter!.genres.length) {
        for (const g of showFilter!.genres) {
          try {
            const resolved = await subsonic.resolveGenreName(g);
            if (resolved) genreNames.push(resolved);
          } catch {}
        }
      }
      const span = eraSpan(showFilter!.eras);
      const randomSize = strict ? 60 : 40;
      const genreSetSize = strict ? 100 : 60;
      // Size budgets DIVIDED so the total is the same for 1 genre or 15.
      const targets: (string | undefined)[] = genreNames.length ? genreNames : [undefined];
      const perGenre = await mapPool(targets, SHOW_GENRE_FETCH_CONCURRENCY, async (genreName) => {
        const got: Candidate[] = [];
        try {
          got.push(...clean.pass(await subsonic.getRandomSongs({
            size: Math.ceil(randomSize / Math.max(1, genreNames.length)),
            genre: genreName,
            fromYear: span.fromYear ?? undefined,
            toYear: span.toYear ?? undefined,
          })));
        } catch {}
        if (genreName) {
          try {
            const g = clean.pass(await subsonic.getSongsByGenreSampled(genreName, { count: Math.ceil(genreSetSize / genreNames.length) }));
            const ranged = inYearRange(g, showFilter!.eras);
            got.push(...(ranged.length ? ranged : g));
          } catch {}
        }
        return got;
      });
      const collected: Candidate[] = perGenre.flat();
      // Tighten the envelope to the exact union, never-starve.
      const exact = hasEraBound(showFilter!.eras) ? inYearRange(collected, showFilter!.eras) : collected;
      const leaned = lean(preferEnergy(exact.length ? exact : collected, showFilter!.energies));
      add('show-genre', sampleShowSource(shuffle(applyKnownTrackCeiling(leaned, maxTrackSec)), recentIds, strict ? CAP_SHOW_GENRE_STRICT : CAP_SHOW_GENRE));
    } catch {}
  }

  // 1f. Show-anchored Navidrome playlist(s); in strict mode the whole universe.
  if (hasPlaylist) {
    add('show-playlist', sampleShowSource(shuffle(clean.pass(applyKnownTrackCeiling(playlistPool!.tracks, maxTrackSec))), recentIds, strictPlaylist ? CAP_SHOW_PLAYLIST_STRICT : CAP_SHOW_PLAYLIST, exhaustiveRotation ? { ids: hardRecentIds, keys: hardRecentKeys } : null));
  }

  // 2. Mood-tagged library. A multi-mood show pools ALL its moods equally (#929).
  const poolMoods = showFilter?.moods.length ? showFilter.moods : (mood ? [mood] : []);
  if (poolMoods.length) {
    const seenMoodIds = new Set<string>();
    const moodPool: Candidate[] = [];
    for (const m of poolMoods) {
      for (const t of library.songsByMood(m)) {
        if (t?.id && seenMoodIds.has(t.id)) continue;
        if (t?.id) seenMoodIds.add(t.id);
        moodPool.push(t);
      }
    }
    const moodHits = shuffle(lean(preferEnergy(clean.pass(moodPool), showFilter?.energies)));
    add('mood-library', sampleFresh(moodHits, recentIds, CAP_MOOD_LIBRARY));

    // Autonomous hours only (a show's pinned moods are operator intent): only
    // ~8 moods ever become dominantMood, so walk the rest of the vocabulary.
    if (!showFilter?.moods.length) {
      try {
        const others = settings.moodVocab().filter((m: string) => !poolMoods.includes(m));
        if (others.length) {
          const wild = others[Math.floor(Math.random() * others.length)];
          add('mood-wildcard', sampleFresh(shuffle(library.songsByMood(wild)), recentIds, CAP_MOOD_WILDCARD));
        }
      } catch {}
    }
  }

  // 3. Mood-matched Navidrome playlists. Skipped when the show pins its own
  // (1f): name-contains matching leaks other shows' playlists in (#642).
  if (poolMoods.length && allowsMoodPlaylistDiscovery({ hasPlaylistAnchor, playlistTracks: playlistPool?.tracks })) {
    try {
      const playlists = await memo('playlists', CACHE_TTL_MS, () => playlistStore.getPlaylists());
      const matched = playlists.filter((p: { name?: string | null }) =>
        poolMoods.some(m => p.name?.toLowerCase().includes(m.toLowerCase())));
      const plTracks: Candidate[] = [];
      for (const pl of matched.slice(0, 2)) {
        try {
          const songs = await memo(`playlist:${pl.id}`, CACHE_TTL_MS, () =>
            playlistStore.getPlaylist(pl.id),
          );
          plTracks.push(...songs);
        } catch {}
      }
      add('playlist', sampleFresh(lean(shuffle(plTracks)), recentIds, nz(CAP_PLAYLIST)));
    } catch {}
  }

  // 4. Recently-added albums. The memo must cache a WIDE (~40-track) pool;
  // memoising the CAP_RECENT slice freezes the same 4 tracks for the whole TTL.
  // Album sampling applies the hard ceiling, so the cache key must include it.
  try {
    const recentPool = await memo(`recent-track-pool:${maxTrackSec ?? 0}`, CACHE_TTL_MS, async () => {
      const albums = await subsonic.getRecentlyAddedAlbums({ size: 12 });
      return tracksFromAlbums(shuffle(albums), 3, 40, maxTrackSec);
    });
    add('recent', sampleFresh(lean(shuffle(recentPool)), recentIds, nz(CAP_RECENT)));
  } catch {}

  // 5. Frequent albums — scrobble-backed favourites, same wide-pool pattern.
  try {
    const freqPool = await memo(`frequent-track-pool:${maxTrackSec ?? 0}`, CACHE_TTL_MS, async () => {
      // Rotate the window (offset 0/12/24 per TTL): play counts are fed by
      // the station itself, so a fixed top-12 is a feedback loop.
      const offset = Math.floor(Math.random() * 3) * 12;
      let albums = await subsonic.getFrequentAlbums({ size: 12, offset });
      if (!albums.length && offset > 0) albums = await subsonic.getFrequentAlbums({ size: 12 });
      return tracksFromAlbums(shuffle(albums), 3, 40, maxTrackSec);
    });
    add('frequent', sampleFresh(lean(shuffle(freqPool)), recentIds, nz(CAP_FREQUENT)));
  } catch {}

  // 6. Similar-artist top songs — adjacency through Last.fm artist graph.
  if (currentTrack?.artist) {
    try {
      const similarArtistTracks = await memo(
        `similar-artist:${currentTrack.artist}`,
        CACHE_TTL_MS,
        async () => {
          const matches = await subsonic.searchArtists(currentTrack.artist, {
            artistCount: 1,
          });
          if (matches.length === 0) return [];
          const info = await subsonic.getArtistInfo(matches[0].id, {
            count: 5,
          });
          const similars = (info?.similarArtist || []).slice(0, 2);
          const collected: Candidate[] = [];
          for (const sa of similars) {
            try {
              const top = await subsonic.getTopSongs(sa.name, { count: 5 });
              collected.push(...top);
            } catch {}
          }
          return collected;
        },
      );
      add(
        'similar-artist',
        // Freshness-ordered: the memo holds a popularity-ranked slice.
        sampleFresh(freshnessBiasedOrder(lean(similarArtistTracks), aired, nowMs), recentIds, nz(CAP_SIMILAR_ARTIST)),
      );
    } catch {}
  }

  // 7. Exploration slot — the pool's only library-wide draw. Skipped for a
  // strict-playlist show, mirroring the coast's identical source in
  // scheduler.ts §2b; keep the two in step. Strict GENRE shows keep it.
  if (!strictPlaylist) {
    try {
      const wide = await subsonic.getRandomSongs({ size: 12 });
      add('explore', sampleFresh(
        lean(freshnessBiasedOrder(wide, aired, nowMs)),
        recentIds,
        nz(CAP_EXPLORE),
      ));
    } catch {}
  }

  // 8. Fallback if the pool is still thin — starred + random. Starred means the
  // operator's curation (likes.operatorStarred, gated on likes.influenceDj): a
  // star a listener like left behind does not earn the slot. It is still
  // music, though, so it comes back as the last filler when nothing else did —
  // this pool is never-starve scope, and the filter must not be what empties it.
  if (pool.length < 8) {
    let listenerStarred: any[] = [];
    try {
      const starred = await subsonic.getStarred();
      await likes.load();
      const curated = likes.operatorStarred(starred, settings.get()?.likes);
      const curatedIds = new Set(curated.map((s: any) => s?.id));
      listenerStarred = starred.filter((s: any) => !curatedIds.has(s?.id));
      add('starred', sampleFresh(shuffle(curated), recentIds, 4));
    } catch {}
    try {
      const random = await subsonic.getRandomSongs({ size: 10 });
      add('random', sampleFresh(random, recentIds, 4));
    } catch {}
    if (!pool.length && listenerStarred.length) {
      add('starred', sampleFresh(shuffle(listenerStarred), recentIds, 4));
    }
  }

  }

  // Strict playlist: drop off-playlist candidates before ranking, never-starving
  // to the unfiltered pool only if none survived. Recency still applies below.
  // Exclusions must precede soft preferences and the cap. Otherwise an excluded
  // fresh artist can hide the only eligible (recent-artist) candidate from the
  // never-starve cascade, then disappear at the final exclusion check.
  let selectionPool = excludedIds ? pool.filter(t => t.id && !excludedIds.has(t.id)) : pool;
  let playlistInfo: { names: string[]; matched: number; total: number } | null = null;
  if (strictPlaylist) {
    const inPl = selectionPool.filter((t) => t?.id && playlistPool!.ids.has(t.id));
    if (inPl.length) selectionPool = inPl;
  }

  if (flowScope) selectionPool = selectionFlows(selectionPool, flowScope);

  // Strict filters re-applied to the FINAL merged pool: lean() never-starves per
  // source, so a zero-match source passed its whole result through. starve:false
  // is per dimension, so one empty tag class can't undo the others' purity.
  if (strict) {
    selectionPool = applyStrictLocks(selectionPool, {
      genres: strictGenres,
      eras: showFilter!.eras,
      moods: enforced!.moods,
      energies: enforced!.energies,
      vocals: enforced!.vocals,
    }, { starve: false });
  }

  // Cap per artist; a strict playlist anchor is intentionally single-artist.
  const MAX_PER_ARTIST = episodeSource || strictPlaylist ? Infinity : 3;
  // Soft re-rank runs BEFORE the cap so compatible tracks survive the slice.
  const curAnalysis = rankTarget
    || (currentTrack?.id ? analysisFor(currentTrack, 'tail') : { bpm: null, key: null });
  // Minimum track length (#1573) — a SELECTION filter, unlike the max cap's
  // cue_out cut. never-starve here: the wider scope behind the agent's hard floor.
  const ceiling = flowScope?.maxTrackSec ?? maxTrackSec;
  const underCeiling = selectionPool.filter(track => track.subFlow || applyKnownTrackCeiling([track], ceiling).length);
  const normalFloor = new Set(applyTrackFloor(underCeiling, minTrackSec, { starve: false }));
  const longEnough = underCeiling.filter(track => track.subFlow || normalFloor.has(track));
  // Hot Mix: the window, or never-starve to the nearest tempos (compatible key
  // first among near-equals). This is the wider scope behind the agent's hard
  // window, so it keeps the music going rather than leaving the slot empty. The
  // re-rank aims at the window's anchor tempo (the curve's, with one) and the
  // predecessor's key, every tempo through the Hot Mix resolver.
  const tempoWindow = showFilter?.tempoWindow ?? null;
  const hotMix = !!tempoWindow;
  const phraseReadyBars = showFilter?.phraseReadyBars ?? null;
  const predecessor = tempoWindow && currentTrack?.id ? analysisFor(currentTrack, 'tail') : null;
  const rankAim = rankTarget ?? hotMixRankTarget(tempoWindow, curAnalysis) ?? curAnalysis;
  // Judged against a programme's target on the whole track's tempo, else on
  // the side that meets the predecessor.
  const side = rankTarget ? 'track' : 'head';
  const choose = (facts: HotMixFacts | null) => {
    const analysisOf = (t: Candidate) => (hotMix ? { ...analysisFor(t, side), bpm: facts!.tempoOf(t) } : analysisFor(t, side));
    let mixable = longEnough;
    let tempoRelaxed = false;
    if (tempoWindow) {
      const fit = nearestTempoFallback(longEnough, tempoWindow, (t) => {
        const a = analysisOf(t);
        return { bpm: a.bpm, key: a.keyStart ?? a.key };
      }, predecessor?.keyEnd ?? predecessor?.key ?? null);
      mixable = fit.tracks;
      tempoRelaxed = fit.relaxed && longEnough.length > 0;
    }
    // Hot Mix's phrase-ready preference (music/phrase-ready-policy.ts): after the
    // soft re-rank, which it keeps within each tier, and before the cap.
    const ranked = softRankByCompat(mixable, rankAim, library.lastAiredInfo(), analysisOf);
    const rules = {
      recentIds,
      recentKeys,
      recentArtistRoots,
      // The SAME queue.recentAlbumKeys set the agent path's guard uses.
      recentAlbums,
      // Pool sources are mostly raw Subsonic children with no compilation flag.
      albumKeyOf: albumKeyFor,
      hardRecentIds,
      hardRecentKeys,
      artistCounts: new Map<string, number>(),
      maxPerArtist: MAX_PER_ARTIST,
      cap: CANDIDATE_CAP,
      // Empty except on the agent path's artist-guard rescue (#1187). Enforced
      // inside the filter so the relaxation cascade keeps walking.
      blockedArtists,
      // The spacing rescue (#2688) stops where artist spacing would relax. Both
      // flags: the cascade's last stage drops the track guard AND spacing.
      allowArtistRelaxation: !requireFreshArtist,
      allowTrackRelaxation: !requireFreshArtist,
    };
    const pick = (from: Candidate[]) => filterPickerCandidates(from, rules);
    const list = phraseReadyBars == null ? ranked : preferPhraseReady(ranked, facts!.tierOf);
    const final = tempoWindow
      ? chooseSyncedFirst(list, facts!.syncedOf,
        (from) => filterPickerCandidates(from, { ...rules, allowArtistRelaxation: false, allowTrackRelaxation: false }), pick)
      : pick(list);
    return { final, tempoRelaxed };
  };
  // Never-starve scope: an answer whose tempos were still changing is kept.
  const { final, tempoRelaxed } = hotMix || phraseReadyBars != null
    ? await chooseOnHotMix(longEnough, { tempo: hotMix, bars: phraseReadyBars }, choose, (a) => a.final, (a) => a)
    : choose(null);

  // Strict-genre diagnostics; `resolved` is null when no genre mapped to a tag.
  let strictInfo: { requested: string; resolved: string | null; matched: number; total: number; warnings: string[] } | null = null;
  if (strict && showFilter?.genres.length) {
    const targets = strictGenres.map(normGenre).filter(Boolean);
    strictInfo = {
      requested: showFilter.genres.join(', '),
      resolved: strictGenres.length ? strictGenres.join(', ') : null,
      matched: targets.length ? final.filter((t) => genreMatches(t, targets)).length : 0,
      total: final.length,
      warnings: genreWarnings,
    };
  }

  if (hasPlaylist) {
    playlistInfo = {
      names: playlistPool!.names,
      matched: final.filter((t) => t?.id && playlistPool!.ids.has(t.id)).length,
      total: final.length,
    };
  }

  return { candidates: final, sources, strictInfo, playlistInfo, explicitHeld: clean.held().length, tempoRelaxed };
}

// The on-air track and the last HISTORY_DEPTH plays, most recent first, with
// their moods and energy: the arc of the set. Shared by the pool prompt and the
// Track Shortlist's selection context — neither has the Agentic route's session
// history to read it from.
export function summariseRecent(queue: { current?: QueueEntry | null; history: QueueEntry[] }) {
  const items: QueueEntry[] = [];
  if (queue.current) items.push(queue.current);
  items.push(...queue.history.slice(0, HISTORY_DEPTH));
  return items
    .filter((i) => i?.track?.title)
    .map((i) => {
      const tags = i.track.id ? library.getPlaybackMeta(i.track.id) : null;
      // Omitted, not nulled: nulls on un-tagged entries are wasted tokens.
      return {
        title: i.track.title,
        artist: i.track.artist,
        moods: tags?.moods?.length ? tags.moods : undefined,
        energy: tags?.energy || undefined,
      };
    });
}

// Drop the album line when it only echoes the title.
function slimAlbum(album: string | null | undefined, title: string | null | undefined): string | undefined {
  if (!album) return undefined;
  const stripped = String(album).replace(/\s*-\s*(Single|EP)$/i, '').trim();
  return stripped.toLowerCase() === String(title || '').trim().toLowerCase() ? undefined : album;
}

// The Hot Mix window for a pool pick, or null when the show is not mixed: the
// curve's tempo at the pick's air time, else the predecessor's tempo through
// the Hot Mix resolver. The position scan runs only for a show that draws a
// curve.
function hotMixWindow(show: any, anchor: any, at: Date): TempoWindow | null {
  const hm = hotMixOf(show);
  if (!hm) return null;
  return tempoWindowFor(
    show,
    anchor ? library.mixTempoFor(anchor) : null,
    hm.curve.length ? showRunPosition(at.getTime()) : null,
  );
}

// Build a candidate pool, ask the LLM to choose one; null when it can't.
// Guard-rescue artist exclusions (#1187) hold through the whole starvation
// cascade. Preserve the anchor as well as the rejected credit.
// `requireFreshArtist` answers null, before the model call, rather than relax
// artist spacing (#2688).
export async function pickViaPool(queue, ctx, rankTarget: { bpm: number | null; key: string | null } | null = null, audioWaypoint: number[] | null = null, opts: { avoidArtist?: string | null; avoidAnchorArtist?: string | null; requireFreshArtist?: boolean; preview?: { steer: Steer; count: number; episode?: boolean; startNow?: boolean } } = {}): Promise<any> {
  await library.load();
  // A preview works out a steer's opening tracks without airing anything: it
  // runs under the PROPOSED steer, writes no booth lines, charges no candidate
  // its "offered" penalty, and fails loudly instead of falling back, because
  // its answer is shown to the operator as what will play. `episode: false`
  // says the show in `ctx` is not the one on air now (a start that ends a
  // takeover), so no prepared episode belongs to it: the show preparation
  // only knows the live show's, which would be the outgoing takeover's.
  const preview = opts.preview ?? null;
  if (preview) queue = Object.create(queue, { log: { value: () => {} } });
  const ownEpisode = preview?.episode !== false;
  ctx = ownEpisode ? await prepareEpisodeContext(ctx) : { ...ctx, episodeEditorial: '' };
  // Judged where the pick will air: the context's own instant when it has one.
  const pickAt = ctx?.at ? new Date(ctx.at) : new Date();
  const steer = preview ? preview.steer : settings.activeSteer(pickAt.getTime());
  let episodeSource: ReturnType<typeof showPreparation.read>['music'] | null = null;
  if (ownEpisode) ({ episodeSource, context: ctx } = episodeUnderSteer(ctx, steer, (c) => showPreparation.read({ context: c }).music));
  const stats = library.pickStats(); // per pick: the narrow, cached counts (#1723)
  // Sized off the MIRROR, not `stats.total`, which counts only tagged tracks.
  const librarySize = stats.mirrorTotal || stats.total;
  const windows = recencyWindowsForLibrary(stats.distinctArtists, librarySize);
  const { ids: recentIds, keys: recentKeys } = queue.recentlyPlayed(windows.trackHours);
  // Same configured SLOTS and name fold as the agent guard. 0 disables this
  // preference; the old library-scaled hours window did not honour that knob.
  const varietyWindow = settings.get().llm?.artistVarietyWindow ?? ARTIST_VARIETY_WINDOW;
  const recentArtistRoots: Set<string> = episodeSource ? new Set() : queue.neighbourArtistRoots(varietyWindow);
  // Album cooldown: operator-set hours, not library-scaled. 0 = empty set.
  const recentAlbums = queue.recentAlbumKeys(settings.get().picker?.albumHours ?? 0);
  // Snapshot the predecessor this pick is expected to follow: the queued tail
  // wins over the track on air. Later queue mutations are not revalidated here.
  // A preview follows the tail its Start will queue behind: with "start now",
  // not a DJ pick that Start is about to drop (queue.tailTrack).
  // One line: scripts/picker-show-source.test.ts evaluates this initializer.
  const currentTrack = preview ? queue.tailTrack(preview.startNow === true) : queue.upcoming?.at(-1)?.track ?? queue.current?.track ?? null;
  // Prefer the show already resolved into ctx: near a boundary that is a
  // look-ahead, so the pool follows the show on air when the pick plays.
  const activeShow = steeredShow(ctx?.activeShow !== undefined ? ctx.activeShow : settings.resolveActiveShow(pickAt), steer);
  const showFilter: ShowFilter = activeShow
    ? {
        moods: activeShow.moods ?? [],
        genres: activeShow.genres ?? [],
        eras: activeShow.eras ?? [],
        energies: activeShow.energies ?? [],
        vocals: (activeShow.vocals ?? '') as VocalMode,
        strict: activeShow.filtersStrict,
        excludeExplicit: activeShow.excludeExplicit,
        // Hot Mix: around the curve's tempo at the pick's air time, else the
        // predecessor this pick follows (music/hot-mix-policy.ts).
        tempoWindow: hotMixWindow(activeShow, currentTrack, pickAt),
        // Its phrase-ready preference: a ranking, never a filter.
        phraseReadyBars: phraseReadyBarsOf(activeShow),
      }
    : null;
  const playlistPool = activeShow ? await resolveShowPlaylistPool(activeShow) : null;
  const playlistStrict = !!activeShow?.playlistStrict;
  const excludedIds = activeShow ? await resolveExcludedPlaylistIds(activeShow) : null;
  // Resolve once, before both capacity and candidate filtering.
  const strictGenreResolution = await resolveStrictGenres(showFilter);
  // Minimum track length (#1573). Must resolve BEFORE the no-repeat guard
  // below, which counts the rotation this floor has already thinned.
  const minTrackSec = settings.effectiveMinTrackSec(activeShow);
  const maxTrackSec = settings.effectiveTrackLengthLimits(activeShow).selectionMaxSec;
  // Same catalogue and same filter-coverage decision as the agent path: the
  // episode's own while one steers (#2709).
  const showCatalogue = await strictShowCatalogueSliced(library.candidateFilterTrackBatches(), {
    show: activeShow, playlistTracks: playlistPool?.tracks ?? null, excludedIds, resolvedGenres: strictGenreResolution.genres, minTrackSec, maxTrackSec,
  }, library.candidateFilterTracks);
  const enforced = pickFilters(episodeSource, showCatalogue);
  if (showFilter) showFilter.enforced = enforced;
  // Count-based hard no-repeat guard (last N distinct plays), non-relaxable. A
  // resolved strict playlist clamps to its own post-exclusion identity count;
  // soft/unresolved anchors stay library-scoped. Mirrors the agent.
  const noRepeat = showNoRepeatGuard(
    settings.get().llm?.noRepeatWindow ?? 0,
    librarySize,
    {
      show: activeShow && { ...activeShow, ...enforced },
      playlistTracks: playlistPool?.tracks ?? null,
      episodeTracks: episodeSource?.tracks,
      episodeAiringStartedAt: episodeSource?.airingStartedAt,
      excludedIds,
      resolvedGenres: strictGenreResolution.genres,
      minTrackSec,
      maxTrackSec,
      showLibraryPool: showCatalogue?.pool ?? null,
    },
  );
  const effN = noRepeat.window;
  // Same history as the agent path: a full rotation's own airings (#1919).
  const { ids: hardRecentIds, keys: hardRecentKeys } = hardRecentFor(noRepeat, queue);
  // Pinned anchor resolved to nothing: same warning as the agent path.
  if (activeShow?.playlistIds?.length && !playlistPool) {
    queue.log('picker', `show "${activeShow.name}" pins ${activeShow.playlistIds.length} playlist(s) but none resolved to tracks — anchor ignored${playlistStrict ? ' (STRICT toggle has no effect)' : ''}. Stale playlist id (deleted/recreated in Navidrome?) or a Navidrome error; re-select the playlists in the show editor.`);
  }
  const blockedArtists = new Set<string>();
  for (const artist of [opts.avoidArtist, opts.avoidAnchorArtist]) {
    // Preserve both the rejected credit and the actual anchor. Matching one
    // combined credit does not imply matching another that shares its act.
    const key = artistRootKey({ artist });
    if (key) blockedArtists.add(key);
  }
  const flowScope = pickerScope({
      automaticFlows: true,
      flowUnavailable: !!queue.current?.flow || !!queue.upcoming?.some(item => item.flow),
      flowStartMs: ctx?.flowStartMs ?? Date.now(),
      flowMaxTrackSec: settings.effectiveMaxTrackSec(activeShow),
      flowAvoidArtistRoots: new Set([...recentArtistRoots, ...blockedArtists]),
      flowRecentAlbums: recentAlbums,
      flowAllowAboveMax: activeShow?.flowAllowAboveMax ?? settings.get().picker.flowAllowAboveMax,
      excludeExplicit: activeShow?.excludeExplicit === true,
      recentIds, recentKeys, hardRecentIds, hardRecentKeys, excludedIds, episodeSource,
      minTrackSec, maxTrackSec,
      playlistLock: playlistStrict && playlistPool ? new Set(playlistPool.tracks.map(track => track.id)) : null,
      ...(activeShow?.filtersStrict ? {
        genreLock: strictGenreResolution.genres, eraLock: activeShow.eras,
        moodLock: activeShow.moods, energyLock: activeShow.energies,
        vocalLock: activeShow.vocals as VocalMode,
      } : {}),
  });
  const { candidates: rawCandidates, sources, strictInfo, playlistInfo, explicitHeld, tempoRelaxed } = await buildCandidates(ctx.dominantMood, recentIds, recentKeys, recentArtistRoots, recentAlbums, currentTrack, rankTarget, audioWaypoint, showFilter, hardRecentIds, hardRecentKeys, playlistPool, playlistStrict, blockedArtists, strictGenreResolution, { minTrackSec, maxTrackSec: flowScope.flowAllowAboveMax ? null : maxTrackSec }, noRepeat.exhaustive, excludedIds, episodeSource, !!activeShow?.playlistIds?.length, flowScope, !!opts.requireFreshArtist);
  if (showFilter?.tempoWindow && !preview) {
    queue.log('picker', tempoRelaxed
      ? `Hot Mix "${activeShow?.name}": nothing inside ${describeTempoWindow(showFilter.tempoWindow)} — taking the nearest tempos, compatible key first`
      : `Hot Mix "${activeShow?.name}": tempo window ${describeTempoWindow(showFilter.tempoWindow)}`);
  }

  // Excluded playlists: hard drop, no never-starve fallback.
  const candidates = excludedIds ? rawCandidates.filter(track => track.id && !excludedIds.has(track.id)) : rawCandidates;

  if (candidates.length === 0) {
    // The slot is still the guard's to fill, so none of the lines below hold.
    if (opts.requireFreshArtist) {
      queue.log('picker', `pool holds no eligible artist outside the spacing window (${varietyWindow} slots), skipping LLM pick`);
      return null;
    }
    const avoided = [opts.avoidArtist, opts.avoidAnchorArtist].filter(Boolean).join('", "');
    queue.log('picker', avoided
      ? `no candidates available excluding "${avoided}", skipping LLM pick`
      : 'no candidates available, skipping LLM pick');
    // Hard here, as the excluded playlists are: null leaves this slot to the
    // coast, the one place a clean show can give way.
    if (explicitHeld) queue.log('picker', `clean show "${activeShow?.name}": nothing left once ${explicitHeld} track(s) tagged explicit were held back — leaving this slot to the auto-playlist`);
    return null;
  }

  if (candidates.some(c => creditInRoots(c, recentArtistRoots))) {
    queue.log('picker', `artist spacing relaxed (window ${varietyWindow} slots): no candidate survived spacing with the active selection rules; keeping music available`);
    if (!preview) logEvent('pick.artistSpacingRelaxed', {
      agent: 'pool', basis: 'recent-window', window: varietyWindow,
      reason: 'no-eligible-fresh-artist', candidates: candidates.length,
    });
  }

  queue.log(
    'picker',
    `pool ${candidates.length} (${Object.entries(sources)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ')})${effN > 0 ? ` no-repeat=${effN}${noRepeat.exhaustive ? ' (full rotation)' : ''}` : ''}`,
  );

  if (strictInfo) {
    for (const w of strictInfo.warnings) queue.log('picker', `Show genre: ${w}`);
    if (!strictInfo.resolved) {
      queue.log('picker', `strict genre "${strictInfo.requested}" not found in library — falling back to unfiltered pool`);
    } else if (strictInfo.matched === 0) {
      queue.log('picker', `strict genre ${strictInfo.resolved}: 0 in-genre candidates — falling back to off-genre to keep the stream alive`);
    } else if (strictInfo.matched < strictInfo.total) {
      queue.log('picker', `strict genre ${strictInfo.resolved}: ${strictInfo.matched}/${strictInfo.total} in-genre (off-genre allowed as fallback)`);
    } else {
      queue.log('picker', `strict genre ${strictInfo.resolved}: ${strictInfo.matched}/${strictInfo.total} in-genre`);
    }
  }

  if (playlistInfo) {
    const tag = playlistInfo.names.length ? playlistInfo.names.join(', ') : `${activeShow!.playlistIds.length} playlist(s)`;
    if (playlistStrict && playlistInfo.matched === 0) {
      queue.log('picker', `strict playlist [${tag}]: 0 in-playlist candidates — falling back to keep the stream alive`);
    } else {
      queue.log('picker', `playlist [${tag}]: ${playlistInfo.matched}/${playlistInfo.total} in-playlist${playlistStrict ? ' (strict)' : ''}`);
    }
  }

  // Every candidate reaching the model accrues its soft penalty.
  if (!preview) recordOffered(candidates.map((c) => c.id));

  const airedNow = library.lastAiredInfo();
  // A DJ Hot Mix pick: every tempo the model reads is the Hot Mix resolver's.
  const mixPick = !!showFilter?.tempoWindow;
  // The phrase-ready flag, on a show with the preference only (absent, never
  // false, everywhere else).
  const phraseReady = showFilter?.phraseReadyBars != null ? phraseReadyTiers(candidates, showFilter.phraseReadyBars) : null;

  const recentPlays = summariseRecent(queue);
  // Guarded: picker-test.mjs uses a stub queue with no such method.
  const recentTransitions = typeof queue.recentTransitionChoices === 'function'
    ? queue.recentTransitionChoices()
    : [];

  let pickRaw;
  try {
    // Same show-brief plumbing as the agent picker, whose fallback this is.
    pickRaw = await dj.pickNextTrack({
      // The reason is the Booth's pick line: in the on-air persona's language
      // (pick-reason-language.ts), '' and so unchanged for English.
      noteLanguageClause: pickNoteLanguageClause(onAirPickNoteLanguage(), 'the "reason" field'),
      count: preview?.count ?? 1,
      artistSpan: openingArtistSpan(varietyWindow),
      steer: steer?.prompt || null,
      show: activeShow
        ? {
            name: activeShow.name,
            topic: activeShow.topic,
            moods: activeShow.moods,
            genres: activeShow.genres,
            eras: activeShow.eras,
            energies: activeShow.energies,
            vocals: activeShow.vocals,
            filtersStrict: activeShow.filtersStrict,
            // Read by the effects gate only (settings.pickEffectsActive): a
            // Hot Mix show's seams are the mixer's, never the DJ's gestures.
            hotMix: activeShow.hotMix,
          }
        : null,
      candidates: candidates.map(c => {
        // A Hot Mix pick shows the Hot Mix resolver's tempo, or none.
        const a = library.pickAnalysis(c, analysisFor(c, rankTarget ? 'track' : 'head'), mixPick);
        // Omitted, not false, when unaired can't be proven.
        const neverAired = unairedFlag(c, airedNow);
        // Join tags/analysis from the library store: Subsonic-sourced candidates
        // carry none, so without it half the pool competes blind (#862).
        const rec = c.id ? library.get(c.id) : null;
        const moods = (Array.isArray(c.moods) && c.moods.length ? c.moods : rec?.moods) || [];
        return {
          id: c.id,
          title: c.title,
          artist: c.artist,
          // Absent-when-empty throughout; nulls cost hundreds of tokens.
          album: slimAlbum(c.album, c.title),
          year: c.year || undefined,
          // All genre tags comma-joined, not just the primary one.
          genre: subsonic.songGenres(c).join(', ') || undefined,
          moods: moods.length ? moods : undefined,
          energy: c.energy || rec?.energy || undefined,
          // Seconds. The CAP is an on-air cue_out cut, never a pool filter
          // (#447), so the model is the only place the upper end is weighed.
          secs: c.duration ?? rec?.duration_sec ?? undefined,
          flow: flowForPrompt(c.subFlow),
          bpm: a.bpm ?? undefined,
          key: a.key ?? undefined,
          // Perceptual energy 0..1 (mean pace), decoupled from BPM.
          pace: c.paceMean ?? rec?.paceMean ?? undefined,
          // Mirrors the agent picker's `sections`.
          sections: library.sectionCount(c) ?? library.sectionCount(rec) ?? undefined,
          // Instrumental flag from the shared measured-duration policy.
          instrumental: isInstrumental(rec) ?? undefined,
          unaired: neverAired,
          source: c._source || null,
          // Cosine similarity to the expected predecessor, KNN sources only.
          similarity: c._similarity != null ? Math.round(c._similarity * 100) / 100 : undefined,
          ...(c.id && phraseReady?.get(c.id) === 0 ? { [PHRASE_READY_FLAG]: true } : {}),
        };
      }),
      recentPlays,
      context: ctx,
      // The expected predecessor: the criteria judge the transition from it.
      current: currentTrack ? (() => {
        const ca = library.pickAnalysis(currentTrack, analysisFor(currentTrack, rankTarget ? 'track' : 'tail'), mixPick);
        const crec = currentTrack.id ? library.get(currentTrack.id) : null;
        return {
          title: currentTrack.title,
          artist: currentTrack.artist,
          bpm: ca.bpm ?? undefined,
          key: ca.key ?? undefined,
          pace: currentTrack.paceMean ?? crec?.paceMean ?? undefined,
        };
      })() : null,
      recentTransitions,
    });
  } catch (err) {
    if (preview) throw err;
    // Top candidate rather than null: null drops the stream to auto.m3u.
    queue.log('error', `picker LLM failed: ${err.message} — falling back to first pool candidate`);
    if (candidates[0]?.id) offered.delete(candidates[0].id);
    return {
      song: candidates[0],
      reason: 'fallback (LLM pick failed)',
      source: candidates[0]._source,
    };
  }

  if (preview) {
    const known = candidates.map(c => c.id).filter((id): id is string => Boolean(id));
    const asked: unknown[] = Array.isArray(pickRaw?.ids) ? pickRaw.ids : [pickRaw?.id];
    const picks: any[] = [];
    for (const raw of asked.slice(0, preview.count)) {
      const id = typeof raw === 'string' ? (known.includes(raw) ? raw : nearestId(raw, known)) : null;
      const song = id ? candidates.find(c => c.id === id) : null;
      if (song && !picks.includes(song)) picks.push(song);
    }
    // A strict playlist falls back to the wider pool rather than starve a live
    // pick; a preview must not present such a track as the playlist's.
    const inPlaylist = steer?.playlistId && playlistPool ? picks.filter(song => playlistPool.ids.has(song.id)) : picks;
    if (picks.length && !inPlaylist.length) throw new Error('nothing in the playlist is eligible right now');
    if (!inPlaylist.length) throw new Error('the model named no track from the pool');
    // One call chose the whole list, so its own tracks are spaced here, against
    // what the same pool offered (music/steer.ts). An artist episode is one
    // artist by design, and a live pick spaces nothing inside it either.
    const offered = steer?.playlistId && playlistPool ? candidates.filter(song => !!song.id && playlistPool.ids.has(song.id)) : candidates;
    const spaced = episodeSource
      ? { picks: inPlaylist, held: [], relaxed: false }
      : spaceOpeningList(inPlaylist, offered, openingArtistSpan(varietyWindow));
    return { picks: spaced.picks, pool: candidates.length, held: spaced.held.length, spacingRelaxed: spaced.relaxed };
  }

  let chosen = candidates.find(c => c.id === pickRaw?.id);
  // Near-miss repair (#939): an id 1-3 edits away is a mistranscription.
  if (!chosen && pickRaw?.id) {
    const fixed = nearestId(pickRaw.id, candidates.map(c => c.id).filter((id): id is string => Boolean(id)));
    if (fixed) {
      logEvent('pick.repaired', { agent: 'pool', from: pickRaw.id, to: fixed });
      queue.log('picker', `pool pick id "${pickRaw.id}" repaired to near-miss match "${fixed}"`);
      chosen = candidates.find(c => c.id === fixed);
    }
  }
  if (!chosen) {
    queue.log(
      'error',
      `picker returned unknown id ${pickRaw?.id}; falling back to first candidate`,
    );
    if (candidates[0]?.id) offered.delete(candidates[0].id);
    return {
      song: candidates[0],
      reason: 'fallback (LLM returned invalid id)',
    };
  }

  if (chosen.id) offered.delete(chosen.id);
  return {
    song: chosen,
    // A reason that names another candidate as this one (#1978) is dropped,
    // and the session records the plain `Selected "<title>".` instead.
    reason: groundPickNote(queue, pickRaw.reason, { track: chosen, candidates, pickAnchor: currentTrack, show: activeShow, route: 'pool' }) || null,
    source: chosen._source,
    // Present only when effects were active; applyMixTransition validates it.
    transition: pickRaw.transition ?? null,
  };
}
