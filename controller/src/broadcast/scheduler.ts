import { prepareEpisodeContext, prepareUpcomingGeneratedShows, showPreparation, onPreparationChange, preparationIdentity, preparationSkillAt } from './show-preparation.js';
import { sweepPlacedDrops } from './voice-drop.js';
import { autoPlaylistShowKey } from './auto-playlist-show.js';
// Scheduler: the auto-playlist refresh, the per-minute talk tick over
// talk-scheduler.ts's slot table (every spoken segment the station produces on
// its own, plus the unconditional station-hour session roll), and the maintenance crons.

import cron, { type ScheduledTask } from 'node-cron';
import { config } from '../config.js';
import { writeFileAtomicSync } from '../util/atomic-file.js';
import { shuffle } from '../util/shuffle.js';
import { mapPool } from '../util/async-pool.js';
import * as subsonic from '../music/subsonic.js';
import * as playlistStore from '../music/playlists.js';
import * as silenceTrim from '../music/silence-trim.js';
import * as dj from '../llm/dj.js';
import * as library from '../music/library.js';
import { STATE_FILE_WATCHES } from '../music/library-file-watch.js';
import * as likes from './likes.js';
import { onCacheChange } from '../settings/store.js';
import { applyKnownTrackCeiling } from '../music/track-duration.js';
import * as settings from '../settings.js';
import { serialSteer } from '../music/steer.js';
import { jinglePlacement, jingleRotateOwner, rotateJingleDue } from './jingle-rotate.js';
import { normGenre, genreMatches, genreResolutionWarningOnce, inYearRange, preferEnergy, preferEnergyStrict, preferMood, applyStrictLocks, hasEraBound, eraSpan, type VocalMode } from '../music/show-filter.js';
import { freshnessBiasedOrder } from '../music/airing.js';
import { recencyWindowsForLibrary } from '../music/recency.js';
import { resolveShowPlaylistPool, resolveExcludedPlaylistIds } from '../music/show-playlist.js';
import { explicitGate, withoutExplicit } from '../music/explicit-policy.js';
import { allowsMoodPlaylistDiscovery } from '../music/discovery-policy.js';
import { getFullContext } from '../context.js';
import { queue } from './queue.js';
import { createPoolBuilder } from './auto-pool.js';
import { applyTrackFloor, capCueOutSec, trackLengthSeconds } from '../music/track-floor.js';
import { purgeSummary, runScheduledOrphanPurge } from '../music/orphan-purge.js';
import { allTrackIdsOrdered } from '../music/library-db.js';
import { airableAnchorTracks, coastFloor, COAST_MIN_SEC, pickFilters, rotationCoast, rotationOrder, showNoRepeatGuard, strictShowFiltersSliced } from '../music/show-recency.js';
import type { EnforcedFilters } from '../music/filter-coverage-policy.js';
import { knownDurationSec } from './queue/pure.js';
import { autoPlaylistShowLabel, createShowBuildTracker } from './auto-playlist-show.js';
import { createAutoPlaylistRefresh, type RefreshResult } from './auto-playlist-refresh.js';
import { coastContents, coastRepeats, HANDOVER_REASON_TEXT, onCoastHandover, type CoastContents, type HandoverReason } from './coast-handover.js';
import { isIdle } from './stream-idle.js';
import { noteCoastReloaded, noteCoastWritten } from './off-coast-policy.js';
import { autoPlaylistRefreshCron, createAutoPlaylistRefreshRunner } from './auto-playlist-maintenance.js';
import { hotMixSafeBuilt, reloadAutoPlaylist } from './liquidsoap-control.js';
import { hotMixOf } from '../music/hot-mix-policy.js';
import { safeSideOf } from '../music/hot-mix-grid.js';
import { gridSideFor } from '../music/track-bars.js';
import type { GridSide } from '../music/grid-side.js';
import { sliceYielder } from '../util/slice-yielder.js';
import { planSafeOut } from '../music/safe-out-policy.js';
import * as session from './session.js';
import { withoutStandIns } from './stand-in-policy.js';
import * as djAgent from './dj-agent.js';
import * as programme from './programme.js';
import { cleanupOldVoices } from '../audio/tts.js';
import { cleanupPauseTalkSilence } from '../audio/wav-silence.js';
import { warmHeavy } from '../audio/ttsHeavyClient.js';
import { shouldFire } from './dj-gate.js';
import { speakClockAllowed, stationIdDaypartStamp } from './clock-policy.js';
import { createStationIdPicker } from './station-ident.js';
import { VERBATIM_META } from './prompt-memory.js';
import { scheduledTalkAir, talkOnlyBetweenTracks, withTalkAir } from './talk-air.js';
import { mayReplacePendingTalk, type PendingTalk } from './queue/kinds.js';
import { talkTickPlan, type TalkAir, type TalkKind, type TalkPlan } from './talk-scheduler.js';
import { djCallsAllowed, trimHistory as trimListenerHistory } from './listeners.js';
import { autoVoiceAllowed } from './voice-policy.js';
import { optionalSegmentsAllowed } from './dj-budget.js';
import { agenticTick, skillCatalog, runCapability } from '../skills/_agent.js';
import { loadedCapabilities } from '../skills/loader.js';
import { skillEligible } from '../skills/eligibility.js';
import { getStationTimezone, onStationTimezoneChange, stationHourKey, stationHourStartProcessMinute, stationUtcOffsetMinutes } from '../time.js';
import { sessionRollDue, stationPosition, type StationPosition } from './session-roll-policy.js';
import { withTrace, pruneOldEvents } from '../observability/events.js';
import * as archives from './archives.js';
import * as stemCacheStore from '../music/stem-cache.js';
import * as stemBlendStore from './stem-blend.js';
import * as doctor from '../doctor.js';
import * as backup from '../backup/scheduled.js';
import { scheduledTagTick } from './tag-schedule.js';
import { yearJobTick } from './year-job.js';
import { autoEnableRealPath, realPathOptedIn } from '../music/navidrome-players.js';
import { onLibraryMountLost, proveLibraryMount } from '../music/library-mount.js';

// take() hard-stops at the target, so TARGET_POOL must exceed the sum of the
// non-show weights or the random top-up below becomes unreachable.
const TARGET_POOL = 40;
const MOOD_WEIGHT = 12;          // up to this many mood-tagged tracks per pool
const PLAYLIST_WEIGHT = 6;       // mood-matched Navidrome playlists
const EXPLORE_WEIGHT = 8;        // reserved library-wide random / unaired slot
const RECENT_WEIGHT = 4;         // recently-added albums
const FREQUENT_WEIGHT = 4;       // frequent / scrobble-favourite albums
const STARRED_WEIGHT = 6;        // hand-starred tracks
const AUTO_MAX_PER_ARTIST = 2;   // cap any one artist's share of the fallback pool
// A show pinning a genre/era or a playlist gets a dedicated dominant source;
// the off-genre sources shrink by SHOW_NARROW_FACTOR (#629). Keep these scaled
// with TARGET_POOL so a show's share of the pool stays ~constant.
const SHOW_GENRE_WEIGHT = 18;        // dedicated show-genre source (soft lean)
const SHOW_GENRE_STRICT_WEIGHT = 32; // strict: this source carries most of the pool
const SHOW_PLAYLIST_WEIGHT = 18;        // dedicated show-playlist source (soft)
const SHOW_PLAYLIST_STRICT_WEIGHT = 32; // strict: this source carries the pool
const SHOW_NARROW_FACTOR = 0.5;      // shrink mood/playlist/recent/etc. for shows
// In-flight Navidrome queries for the show-genre fan-out. Small on purpose;
// matches music/picker.ts.
const SHOW_GENRE_FETCH_CONCURRENCY = 4;

async function tracksFromAlbums(albums: any[], perAlbum: number, max: number, maxTrackSec: number | null) {
  const out: any[] = [];
  for (const a of albums) {
    if (out.length >= max) break;
    try {
      const songs = await subsonic.getAlbum(a.id);
      out.push(...shuffle(applyKnownTrackCeiling(songs, maxTrackSec)).slice(0, perAlbum));
    } catch {}
  }
  return out;
}

// Writes an M3U with mood-appropriate tracks for Liquidsoap's fallback source.
const playlistRefresh = createAutoPlaylistRefresh({
  isIdle,
  build: canPublish => withTrace({ kind: 'auto-playlist' }, () => refreshAutoPlaylistInner(canPublish)),
  onDeferred: () => queue.log('scheduler', 'Auto-playlist refresh deferred — programme idle-paused (coalescing until resume)'),
});
const autoPlaylistRefresh = createAutoPlaylistRefreshRunner(async () => {
  await refreshAutoPlaylist({ automatic: true });
}, playlistRefresh.isBusy);

export async function refreshAutoPlaylist({ automatic = false } = {}) {
  return playlistRefresh.request({ automatic });
}

export const flushPendingAutoPlaylist = playlistRefresh.flushPending;

// Which show the file on disk holds (#1111); rules in auto-playlist-show.ts.
const autoPlaylistBuild = createShowBuildTracker();

// Which tracks the file on disk holds, stamped by the build that wrote it.
// null until one lands in this process: the file is then a previous run's, so
// the handover check below cannot vouch for it and rebuilds.
let coastOnDisk: CoastContents | null = null;

// The auto-DJ stopped picking — nobody listening, the daily token cap's hard
// tier, or auto-pick switched off — so the station coasts on auto.m3u once the
// track on air ends (#1975, #1992). Rebuild the file when it holds anything the
// queue aired since it was built. A full rotation's always does; a sampled
// coast rarely does, and skipping it then keeps a departure from costing a
// Navidrome fan-out for nothing. A build still in flight is about to replace
// the file the stamp describes, and it read the air history before this
// boundary, when the queue's last pick was only queued, so the stamp cannot
// vouch for it: rebuild behind it. Returns whether it rebuilt.
export async function refreshCoastOnHandover(reason: HandoverReason): Promise<boolean> {
  const inFlight = playlistRefresh.isBusy();
  const repeats = coastOnDisk && !inFlight ? coastRepeats(coastOnDisk, queue.airedFromQueueSince(coastOnDisk.builtAt)) : null;
  if (repeats === 0) return false;
  const paused = `Auto-playlist: DJ picks paused (${HANDOVER_REASON_TEXT[reason]})`;
  queue.log('scheduler', inFlight
    ? `${paused} — a fallback build in flight started before picking stopped, requesting a refresh behind it`
    : repeats === null
      ? `${paused} — fallback on disk predates this run, requesting a refresh`
      : `${paused} — fallback holds ${repeats} track(s) aired since it was built, requesting a refresh`);
  return (await refreshAutoPlaylist({ automatic: true })) === 'refreshed';
}
onCoastHandover(reason => {
  void refreshCoastOnHandover(reason).catch(err => queue.log('error', `Fallback refresh at DJ pause failed: ${err.message}`));
});

// Rebuild the fallback only when the resolved active show is not the one
// auto.m3u holds. Called from rollSessionNow, the shared boundary sequence
// every show transition runs through — never a second cron. Returns whether it
// rebuilt.
export async function refreshAutoPlaylistOnShowChange(reason: string): Promise<boolean> {
  const liveCtx = await getFullContext();
  const active = settings.resolveActiveShow();
  const show = active ? { ...active, preparationIdentity: preparationIdentity(liveCtx) } : null;
  if (!autoPlaylistBuild.needsRebuild(show)) return false;
  const rollback = autoPlaylistBuild.claim(show);
  queue.log('scheduler',
    `Auto-playlist: active show changed to ${autoPlaylistShowLabel(show)} (${reason}) — requesting fallback refresh`);
  try {
    const result = await refreshAutoPlaylist({ automatic: true });
    if (result === 'deferred') {
      rollback();
      return false;
    }
  } catch (err: any) {
    rollback();  // still stale — the next boundary must retry
    throw err;
  }
  return true;
}

// All settings entrances (save, restore and load) publish through this seam.
// The epoch also catches A → B → A while a slow catalogue build is pending.
let autoPlaylistPolicyEpoch = 0;
const autoPlaylistPolicyKey = () => JSON.stringify({
  mode: settings.get().maxTrackLengthMode,
  max: settings.get().maxTrackSeconds,
  effectiveMax: settings.effectiveMaxTrackSec(),
  shows: settings.get().shows,
  schedule: settings.get().schedule,
  override: settings.get().scheduleOverride,
  timezone: settings.get().timezone,
  skills: settings.get().skills?.enabled,
  hosts: settings.get().personas.map(persona => [persona.id, persona.skills]),
});
let publishedAutoPlaylistPolicy = autoPlaylistPolicyKey();
onPreparationChange(() => {
  void refreshAutoPlaylist({ automatic: true }).catch(err => queue.log('error', `Episode fallback refresh failed: ${err.message}`));
  void replanAfterPreparation().catch(err => queue.log('error', `Programme replan after preparation failed: ${err.message}`));
});

// A preparation that settles after its episode was left pending (#2321), ready
// or out of retries, plans now, not at the next pick: the live episode, and an
// incoming one already armed on the boundary record (prepared at the record's
// look-ahead moment, as the pick cycle does). Both are idempotent; an unchanged
// subject buys nothing. `deps` is the plan generator seam for tests.
export async function replanAfterPreparation(deps: Parameters<typeof programme.ensurePlan>[2] = {}) {
  const live = await prepareEpisodeContext(await getFullContext());
  await programme.ensurePlan(live, undefined, deps);
  const pending = session.pendingHandoff();
  const at = pending && 'incomingPersonaId' in pending ? session.boundaryHandoffContextAt() : null;
  if (!at) return;
  await programme.prepareBoundaryPlan(await prepareEpisodeContext(await getFullContext(at)), deps);
}
onCacheChange(() => {
  const key = autoPlaylistPolicyKey();
  if (key === publishedAutoPlaylistPolicy) return;
  publishedAutoPlaylistPolicy = key;
  autoPlaylistPolicyEpoch++;
  void refreshAutoPlaylist({ automatic: true }).catch(err => queue.log('error', `Settings fallback refresh failed: ${err.message}`));
});

async function refreshAutoPlaylistInner(canPublish: () => boolean): Promise<RefreshResult> {
  // Before any air history is read, so a play that ends mid-build counts as
  // after it for the handover check.
  const builtAt = Date.now();
  const epoch = autoPlaylistPolicyEpoch;
  const policyKey = autoPlaylistPolicyKey();
  const ctx = await prepareEpisodeContext(await getFullContext());
  const mood = ctx.dominantMood;
  // Same library-scaled recency window as the live picker, keyed by BOTH id and
  // lowercased `title|artist` — an id-only filter lets duplicate copies of a
  // just-played song back in (#874).
  await library.load();
  const libStats = library.pickStats(); // only the recency-window inputs (#1723)
  // mirrorTotal, not `total` (tagged only), so an untagged 50k catalogue does
  // not read as empty.
  const windows = recencyWindowsForLibrary(libStats.distinctArtists, libStats.mirrorTotal || libStats.total);
  const { ids: recentIds, keys: recentKeys } = queue.recentlyPlayed(windows.trackHours);

  // The fallback steers by the active show's genre/era/energy, mirroring
  // music/picker.ts (#629).
  const active = settings.resolveActiveShow();
  const episodeSource = showPreparation.read({ context: ctx }).music;
  const show = active ? { ...active, preparationIdentity: preparationIdentity(ctx) } : null;
  const buildKey = autoPlaylistShowKey(show);
  // Multi-value lists (#929): OR within an attribute, AND across attributes.
  const showGenres: string[] = show?.genres ?? [];
  const eras = (show?.eras ?? []) as { fromYear: number | null; toYear: number | null }[];
  const showEnergies: string[] = show?.energies ?? [];
  // A genre or a year window narrows the pool; energy or vocals alone only
  // soft-leans (mirrors picker.hasMusicFilter). Strict opts every set filter
  // into a hard filter.
  const narrow = !!(show && (showGenres.length || hasEraBound(eras)));
  const showMoods: string[] = show?.moods ?? [];
  const showVocals = (show?.vocals ?? '') as VocalMode;
  const strict = !!(show?.filtersStrict && (showGenres.length || showMoods.length || showEnergies.length || showVocals || hasEraBound(eras)));
  // A clean show, applied where each source enters, so every never-starve step
  // below runs inside what may air. Not gated on `strict`.
  const clean = explicitGate<any>(show);

  // Show playlist anchor, resolved once. Strict → the pool is hard-filtered to
  // it at the end and the off-playlist random top-up is skipped; soft → it just
  // dominates. Null when the show pins no playlists.
  const playlistPool = show ? await resolveShowPlaylistPool(show) : null;
  const hasPlaylist = !!playlistPool?.tracks?.length;
  const strictPlaylist = hasPlaylist && !!show?.playlistStrict;
  const excludedIds = show ? await resolveExcludedPlaylistIds(show) : null;
  // Pinned anchor resolved to nothing → silently un-anchored; surface it.
  if (show?.playlistIds?.length && !playlistPool) {
    queue.log('picker', `show "${show.name}" pins ${show.playlistIds.length} playlist(s) but none resolved to tracks — auto-playlist anchor ignored. Stale playlist id (deleted/recreated in Navidrome?) or a Navidrome error; re-select the playlists in the show editor.`);
  }

  // Resolve the show's free-text genres to the library's exact tags. Entries
  // that fail to resolve drop out; none resolving disables the strict
  // hard-filter and the genre-targeted fetches (degrade to the normal pool).
  const genreNames: string[] = [];
  for (const g of showGenres) {
    try {
      const resolved = await subsonic.resolveGenreName(g);
      const warning = genreResolutionWarningOnce(g, resolved);
      if (warning) queue.log('scheduler', `Show "${show?.name ?? 'auto'}": ${warning}`);
      if (resolved) genreNames.push(resolved);
    } catch {}
  }
  const strictGenreNorms = strict ? genreNames.map(normGenre).filter(Boolean) : [];
  // The show's mood, energy and vocal filters as both pick paths enforce them
  // (#2709): each applies only when enough of the tracks the show can draw from
  // carry its data (music/filter-coverage-policy.ts). Judged by the pick paths'
  // own scan, page by page, so the coast and the DJ's picks reach one decision
  // for one show; a prepared episode judged its own tracks, which are then the
  // coast's only source. Null keeps the filters as set: a show that is not
  // strict, or a library read that failed, which is how the coast filtered
  // before #2709. Its locks never-starve, so it never empties the coast.
  let enforced: EnforcedFilters | null = null;
  if (strict && episodeSource) {
    enforced = pickFilters(episodeSource, null);
  } else if (strict) {
    try {
      enforced = await strictShowFiltersSliced(library.candidateFilterTrackBatches(), {
        show, playlistTracks: playlistPool?.tracks ?? null, excludedIds, resolvedGenres: genreNames,
      }, library.candidateFilterTracks);
    } catch (err) {
      queue.log('error', `Auto-playlist: could not read the library to judge show "${show?.name}"'s filter coverage (${err.message}) — applying its mood, energy and vocal filters as set`);
    }
  }
  const lockMoods: string[] = enforced ? enforced.moods : showMoods;
  const lockEnergies: string[] = enforced ? enforced.energies : showEnergies;
  const lockVocals: VocalMode = enforced ? enforced.vocals : showVocals;
  // The show the airable-anchor rule reads: its filters as decided above.
  const lockShow = show && enforced ? { ...show, ...enforced } : show;
  // Strict: hard-drop off-genre/off-era tracks per source, even if that empties
  // the source — this playlist airs with no LLM gatekeeper. Mood and energy use
  // per-source never-starve instead, since an untagged library would otherwise
  // drop everything. No-op in soft mode.
  const enforce = (items: any[]) => {
    let out = clean.pass(items);
    if (strictGenreNorms.length) out = out.filter((t: any) => genreMatches(t, strictGenreNorms));
    if (strict && hasEraBound(eras)) out = inYearRange(out, eras);
    if (strict && lockMoods.length) out = preferMood(out, lockMoods);
    if (strict && lockEnergies.length) out = preferEnergyStrict(out, lockEnergies);
    return out;
  };
  // Shrink the off-genre/off-playlist sources so the dedicated show source
  // dominates the pool.
  const nz = (cap: number) => ((narrow || hasPlaylist) ? Math.max(2, Math.ceil(cap * SHOW_NARROW_FACTOR)) : cap);

  // Length cap in seconds, show override or station default (#447). null = no cap.
  const { playbackMaxSec: maxDurationSec, selectionMaxSec } = settings.effectiveTrackLengthLimits(show);
  // Minimum track length (#1573) is a SELECTION filter, not a cue_out cut like
  // the cap: applied to the assembled pool below, never-starve.
  const minDurationSec = settings.effectiveMinTrackSec(show);

  // Full rotation (#1612), decided by the same guard the pick paths read, so
  // the coast continues the rotation they are walking instead of sampling round
  // it (#1919). Only `rotation` is read here; the window sizes are the pickers'.
  // A prepared episode's coast is its own source (below), so the episode's
  // rotation the pickers walk (#2320) never reaches it.
  const rotation = strictPlaylist && !episodeSource
    ? showNoRepeatGuard(0, 0, {
        show: lockShow,
        playlistTracks: playlistPool!.tracks,
        excludedIds,
        resolvedGenres: genreNames,
        minTrackSec: minDurationSec,
        maxTrackSec: selectionMaxSec,
      }).rotation ?? null
    : null;
  // Air history for every strict playlist: the rotation's order, and the
  // longest-waiting fill under the coast floor below.
  const airTimeOf = strictPlaylist ? queue.rotationAirTimes() : null;
  // Shuffled first so never-aired ties break at random.
  const rotationPool = rotation ? rotationCoast(shuffle(rotation), airTimeOf!, { cap: SHOW_PLAYLIST_STRICT_WEIGHT }) : null;

  // Balanced pool builder — recency/dedup/artist-cap guards on every candidate,
  // keyed on both id and `title|artist` (#874). Pure; scripts/auto-pool.test.ts.
  const builder = createPoolBuilder({
    recentIds,
    recentKeys,
    // A rotation's floor may need more than the usual pool to fill the hour.
    targetPool: Math.max(TARGET_POOL, rotationPool?.length ?? 0),
    maxPerArtist: AUTO_MAX_PER_ARTIST,
    selectionMaxSec,
  });
  const pool = builder.pool;
  const fromSource = builder.fromSource;
  const take: typeof builder.take = (label, items, cap, opts) =>
    builder.take(label, clean.pass(applyKnownTrackCeiling(items, selectionMaxSec)), cap, opts);
  // Replace the pool in place, aliasing-safe: a never-starve filter that hands
  // its input back would otherwise be cleared by `pool.length = 0`, emptying
  // the coast.
  const replacePool = (next: typeof pool) => {
    if (next === pool) return;
    pool.length = 0;
    pool.push(...next);
  };

  if (episodeSource) take('episode-artist', shuffle(episodeSource.tracks), TARGET_POOL, { neverStarve: true, maxPerArtist: Infinity });
  // A full rotation IS the coast: the tracks next due, carrying their own
  // recency. The other sources could only add in-playlist tracks out of turn.
  else if (rotationPool) take('show-rotation', rotationPool, rotationPool.length, { ignoreRecency: true, maxPerArtist: Infinity });
  else {
  // 0. Dedicated show-genre/era source, the dominant contributor when a show
  // pins a genre or year window. Both Navidrome queries filter server-side, so
  // this source is genre/era-pure. Placed first so genre-native tracks fill the
  // pool before the shrunk discovery sources.
  if (narrow) {
    try {
      // getRandomSongs takes ONE genre + ONE contiguous range, so multi-value
      // shows (#929) call per genre against the eras' coarse envelope and
      // post-filter to the exact window union.
      const span = eraSpan(eras);
      const randomSize = strict ? 60 : 40;
      const genreSetSize = strict ? 100 : 60;
      // Two fetches per genre, bounded fan-out; size budgets divide so the
      // collected total stays flat. Mirrors music/picker.ts §1e — keep in step.
      const targets: (string | undefined)[] = genreNames.length ? genreNames : [undefined];
      // Each fetch fails alone, as in music/picker.ts: a genre Navidrome cannot
      // answer loses only what that fetch would have brought, never the rest of
      // the source. The failures are named once per refresh, below.
      const failures: string[] = [];
      let fetches = 0;
      const fetched = async <T>(fetch: () => Promise<T[]>): Promise<T[]> => {
        fetches++;
        try {
          return clean.pass(await fetch());
        } catch (err) {
          failures.push(err.message);
          return [];
        }
      };
      const perGenre = await mapPool(targets, SHOW_GENRE_FETCH_CONCURRENCY, async (genreName) => {
        const got: any[] = [];
        got.push(...await fetched(() => subsonic.getRandomSongs({
          size: Math.ceil(randomSize / Math.max(1, genreNames.length)),
          genre: genreName,
          fromYear: span.fromYear ?? undefined,
          toYear: span.toYear ?? undefined,
        })));
        if (genreName) {
          // Sampled: a random page of the genre, not the same server-ordered
          // head every refresh.
          const g = await fetched(() => subsonic.getSongsByGenreSampled(genreName, { count: Math.ceil(genreSetSize / genreNames.length) }));
          const ranged = inYearRange(g, eras);
          got.push(...(ranged.length ? ranged : g));
        }
        return got;
      });
      if (failures.length) {
        queue.log('error', `Show-genre fetch failed: ${failures[0]} (${failures.length} of ${fetches} fetches)`);
      }
      const collected: any[] = perGenre.flat();
      // Tighten the coarse envelope to the exact union; never-starve back to
      // the envelope set when the union comes up empty.
      const exact = hasEraBound(eras) ? inYearRange(collected, eras) : collected;
      const leaned = enforce(preferEnergy(exact.length ? exact : collected, showEnergies));
      // neverStarve: the coast's only in-genre contributor.
      take('show-genre', shuffle(leaned), strict ? SHOW_GENRE_STRICT_WEIGHT : SHOW_GENRE_WEIGHT, { neverStarve: true });
    } catch (err) {
      queue.log('error', `Show-genre fetch failed: ${err.message}`);
    }
  }

  // 0b. Dedicated show-playlist source, dominant when the show is anchored to
  // Navidrome playlist(s). In strict mode the whole pool is filtered to these
  // ids at the end, so this is the universe — hence neverStarve, and
  // maxPerArtist lifted for THIS source only (a single-artist pinned playlist
  // is the point; lifting it on the builder would let an uncapped show-genre
  // source fill TARGET_POOL with tracks the end-filter then drops).
  if (hasPlaylist) {
    take('show-playlist', shuffle(playlistPool!.tracks), strictPlaylist ? SHOW_PLAYLIST_STRICT_WEIGHT : SHOW_PLAYLIST_WEIGHT, { neverStarve: true, maxPerArtist: strictPlaylist ? Infinity : AUTO_MAX_PER_ARTIST });
  }

  // 1. Mood-tagged from the LLM-built library (only if the tagger has run). A
  // multi-mood show pools all its moods equally (#929); autonomous hours keep
  // the single dominantMood.
  const poolMoods = showMoods.length ? showMoods : (mood ? [mood] : []);
  if (poolMoods.length) {
    const seenMoodIds = new Set<string>();
    const moodPool: any[] = [];
    for (const m of poolMoods) {
      for (const t of library.songsByMood(m)) {
        if (t?.id && seenMoodIds.has(t.id)) continue;
        if (t?.id) seenMoodIds.add(t.id);
        moodPool.push(t);
      }
    }
    take('mood', enforce(shuffle(preferEnergy(clean.pass(moodPool), showEnergies))), nz(MOOD_WEIGHT));
  }

  // 2. Navidrome playlists whose name matches the mood. Skipped when the show
  // pins its own playlists (0b) — mood-substring matching would leak other
  // shows' same-mood playlists into the pool (#642).
  if (poolMoods.length && allowsMoodPlaylistDiscovery({ hasPlaylistAnchor: !!show?.playlistIds?.length, playlistTracks: playlistPool?.tracks })) {
    try {
      const playlists = await playlistStore.getPlaylists();
      const matched = playlists.filter((p: any) =>
        poolMoods.some(m => p.name?.toLowerCase().includes(m.toLowerCase())));
      const tracks: any[] = [];
      for (const pl of matched.slice(0, 2)) {
        try {
          const songs = await playlistStore.getPlaylist(pl.id);
          tracks.push(...songs);
        } catch {}
      }
      take('playlist', enforce(shuffle(tracks)), nz(PLAYLIST_WEIGHT));
    } catch (err) {
      queue.log('error', `Playlist fetch failed: ${err.message}`);
    }
  }

  // 2b. Exploration slot — a reserved library-wide draw, freshness-ordered so
  // never-aired tracks lead. Skipped for a strict playlist show (random can't
  // be playlist-filtered).
  if (!strictPlaylist) {
    try {
      const wide = await subsonic.getRandomSongs({ size: EXPLORE_WEIGHT * 3 });
      take('explore', enforce(freshnessBiasedOrder(wide, library.lastAiredInfo(), Date.now())), nz(EXPLORE_WEIGHT));
    } catch (err) {
      queue.log('error', `Explore fetch failed: ${err.message}`);
    }
  }

  // 3. Recently-added albums — surfaces new music without any tagging.
  try {
    const recentAlbums = await subsonic.getRecentlyAddedAlbums({ size: 8 });
    const tracks = await tracksFromAlbums(shuffle(recentAlbums).slice(0, 4), 2, RECENT_WEIGHT * 2, selectionMaxSec);
    take('recent', enforce(tracks), nz(RECENT_WEIGHT));
  } catch (err) {
    queue.log('error', `Recent-albums fetch failed: ${err.message}`);
  }

  // 4. Frequent albums. The window rotates (offset 0/8/16 per refresh) because
  // the counts are fed by the station's own plays, so a fixed top-8 is a
  // positive-feedback loop. An empty deep window falls back to the top.
  try {
    const freqOffset = Math.floor(Math.random() * 3) * 8;
    let freqAlbums = await subsonic.getFrequentAlbums({ size: 8, offset: freqOffset });
    if (!freqAlbums.length && freqOffset > 0) freqAlbums = await subsonic.getFrequentAlbums({ size: 8 });
    const tracks = await tracksFromAlbums(shuffle(freqAlbums).slice(0, 4), 2, FREQUENT_WEIGHT * 2, selectionMaxSec);
    take('frequent', enforce(tracks), nz(FREQUENT_WEIGHT));
  } catch (err) {
    queue.log('error', `Frequent-albums fetch failed: ${err.message}`);
  }

  // 5. Starred — hand-curated. Only the operator's curation earns this weight
  // (likes.operatorStarred, gated on likes.influenceDj); a star a listener like
  // left behind is held back as the last filler below, because this coast is
  // the dead-air guard and the filter must never be what empties it.
  let listenerStarred: any[] = [];
  try {
    const starred = shuffle(await subsonic.getStarred());
    await likes.load();
    const curated = likes.operatorStarred(starred, settings.get()?.likes);
    const curatedIds = new Set(curated.map((s: any) => s?.id));
    listenerStarred = starred.filter((s: any) => !curatedIds.has(s?.id));
    take('starred', enforce(curated), nz(STARRED_WEIGHT));
  } catch (err) {
    queue.log('error', `Starred fetch failed: ${err.message}`);
  }

  // 6. Top up with random to TARGET_POOL, biased to the show's genre/era. A
  // strict playlist show skips this — random can't be playlist-filtered.
  if (pool.length < TARGET_POOL && !strictPlaylist) {
    try {
      let random: any[];
      if (narrow) {
        // Same per-genre split + coarse era envelope as the dedicated source.
        const span = eraSpan(eras);
        random = [];
        for (const genreName of genreNames.length ? genreNames : [undefined]) {
          random.push(...await subsonic.getRandomSongs({
            size: Math.ceil(TARGET_POOL / Math.max(1, genreNames.length)),
            genre: genreName,
            fromYear: span.fromYear ?? undefined,
            toYear: span.toYear ?? undefined,
          }));
        }
        const exact = hasEraBound(eras) ? inYearRange(random, eras) : random;
        random = exact.length ? exact : random;
      } else {
        random = await subsonic.getRandomSongs({ size: TARGET_POOL });
      }
      take('random', shuffle(random), TARGET_POOL);
    } catch (err) {
      queue.log('error', `Random fetch failed: ${err.message}`);
    }
    // Soft shows never-starve with unfiltered random; strict shows would rather
    // loop a short in-genre playlist.
    if (narrow && !strict && pool.length < TARGET_POOL) {
      try {
        take('random', shuffle(await subsonic.getRandomSongs({ size: TARGET_POOL })), TARGET_POOL);
      } catch {}
    }
  }

  // Listener-only stars as the last filler, only when every source above came
  // back empty (see 5).
  if (!pool.length && listenerStarred.length) take('starred', enforce(listenerStarred), TARGET_POOL);

  // Rested fallback (a small library): when every track has aired inside the
  // recency window, every source above comes back empty and the mixer airs the
  // emergency loop until someone queues a track by hand. Air the longest-rested
  // tracks instead, by when each last went to air (queue.rotationAirTimes: the
  // durable plays index under this process's own, with the on-air track and
  // everything queued stamped as just spent). A small library is a closed
  // catalogue, like a full rotation, so it takes the rotation's coast rule
  // (music/show-recency.ts rotationCoast): the longest-waiting half, never what
  // is on air or queued, topped up to an hour of audio from the next longest.
  // Liquidsoap randomizes the file, so the set is what counts, and the most
  // recent plays stay out of it. Recency is ignored; the clean show, length
  // ceiling, dedup and artist cap still apply. A strict playlist keeps its own
  // floor below.
  if (!pool.length && !strictPlaylist) {
    try {
      // Filtered as take() filters, before choosing, so what is chosen can air.
      const eligible = clean.pass(applyKnownTrackCeiling(await subsonic.getRandomSongs({ size: TARGET_POOL * 2 }), selectionMaxSec));
      const rested = rotationCoast(shuffle(eligible), queue.rotationAirTimes(), { cap: TARGET_POOL });
      take('rested', rested, TARGET_POOL, { ignoreRecency: true });
      if (pool.length) {
        queue.log('scheduler', `Auto-playlist: every track aired inside the recency window — repeating the ${pool.length} longest-rested (the most recent plays and the on-air track held back) instead of the emergency loop`);
      }
    } catch (err) {
      queue.log('error', `Rested fallback failed: ${err.message}`);
    }
  }

  }

  // A clean show with nothing to air, on every branch above: an episode has no
  // other source to fall back on. Everything else gives way first: one
  // library-wide draw that ignores the show's filters and recency, which a
  // strict playlist has not had. Only then does the filter itself: this coast
  // is the last dead-air guard, so the station keeps making sound, and says so.
  if (!pool.length && clean.held().length) {
    try {
      take('random', shuffle(await subsonic.getRandomSongs({ size: TARGET_POOL })), TARGET_POOL, { neverStarve: true });
    } catch (err) {
      queue.log('error', `Clean-show random fetch failed: ${err.message}`);
    }
    if (!pool.length) {
      builder.take('explicit-last-resort', shuffle(clean.held()), TARGET_POOL, { neverStarve: true, maxPerArtist: Infinity });
      queue.log('scheduler', `Auto-playlist: clean show "${show?.name}" has nothing else to air — keeping ${pool.length} track(s) tagged explicit so the station stays on air`);
    }
  }

  // Strict playlist: drop every off-playlist track, but never-starve to the
  // unfiltered pool if not one survived (dead-air guard). That fall-through
  // airs off-playlist tracks under a strict show's name, so it says so, loudly
  // (#2213): it happens when every pinned track is held back by another rule
  // (a clean show, the length limits) while other sources still have tracks.
  let strictUnenforced = false;
  if (strictPlaylist) {
    const inPl = pool.filter((t: any) => t?.id && playlistPool!.ids.has(t.id));
    if (inPl.length) replacePool(inPl);
    else if (pool.length) {
      strictUnenforced = true;
      // What held the pinned tracks back: the two rules a source applies
      // before take() (the clean show and the hard maximum length).
      const pinned = playlistPool!.tracks;
      const heldBy = [
        clean.on ? `${pinned.length - withoutExplicit(pinned, true).length} tagged explicit on a clean show` : '',
        selectionMaxSec ? `${pinned.length - applyKnownTrackCeiling(pinned, selectionMaxSec).length} over the ${selectionMaxSec}s maximum length` : '',
      ].filter(Boolean).join(', ');
      queue.log('scheduler', `Auto-playlist: STRICT playlist for show "${show?.name}" left nothing that may air (${pinned.length} pinned${heldBy ? `: ${heldBy}` : ''}) — coasting on ${pool.length} off-playlist track(s) so the station stays on air; the strict lock is NOT enforced until the show's rules let a pinned track through`);
    }
  }

  // Strict music filters on the FINAL pool: enforce() only hard-drops
  // genre/era per source, so mood/energy have to be re-applied here the way
  // music/picker.ts does — per-dimension never-starve, so one zero-coverage
  // dimension can't throw away the rest.
  if (strict) {
    const filtered = applyStrictLocks(pool, {
      genres: genreNames,   // resolved library tags ([] → no genre step)
      eras,
      moods: lockMoods,
      energies: lockEnergies,
      vocals: lockVocals,
    }, { starve: false });
    replacePool(filtered);
  }

  // Minimum track length, never-starve: this coast is the last dead-air guard,
  // so a floor that would empty the pool is skipped. 0/null leaves it untouched.
  if (minDurationSec) replacePool(applyTrackFloor(pool, minDurationSec, { starve: false }));

  // Excluded playlists (blocklist). The pick paths apply this as a hard filter;
  // here it never-starves, since this coast is the last dead-air guard.
  if (excludedIds) {
    const allowed = pool.filter((t: any) => t?.id && !excludedIds.has(t.id));
    if (allowed.length) replacePool(allowed);
  }

  // Never-collapse floor (#1919), every strict playlist: the recency-filtered
  // take above never-starves only on ZERO, so a playlist mostly heard inside
  // trackHours came out as 2-5 tracks that looped for an hour and more. Top up
  // to an hour of audio from the playlist's longest-waiting tracks, through the
  // same "can this anchor track air" rule the pickers count. A prepared episode
  // steers the airing, so its coast is left to its own source.
  if (strictPlaylist && !episodeSource) {
    const airable = rotation ?? airableAnchorTracks(playlistPool!.tracks, {
      show: lockShow, excludedIds, resolvedGenres: genreNames, minTrackSec: minDurationSec, maxTrackSec: selectionMaxSec,
    });
    const before = pool.length;
    // Copied as take() copies: the top-up rows are the memoised playlist's own
    // objects, and the loudness stamp below writes onto whatever it is handed.
    replacePool(coastFloor(pool, rotationOrder(shuffle(airable), airTimeOf!), airTimeOf!)
      .map((t: any, i) => (i < before ? t : { ...t, _source: 'floor' })));
    if (pool.length > before) {
      fromSource.floor = pool.length - before;
      queue.log('scheduler', `Auto-playlist: strict playlist fallback ran under an hour — topped up with ${pool.length - before} longest-waiting playlist track(s)`);
    }
  }

  // This fallback bypasses the drain, so it has to stamp what the drain would:
  // loudness gain (same resolver, so both paths level identically), the
  // max-track cue_out cap (#447) and the silence trim (music/silence-trim.ts).
  // No loudness / off / unmeasured → no stamp → unity and an untouched entry.
  replacePool(applyKnownTrackCeiling(pool, selectionMaxSec));
  if (selectionMaxSec && !pool.length) queue.log('scheduler', 'Auto-playlist empty: no eligible tracks under the hard maximum; using existing dead-air safety');
  for (const t of pool) await queue.applyLoudnessGain(t);

  // In a DJ Hot Mix show the coast ignores tempo (music/hot-mix-policy.ts), and
  // a coast track's exit is never beat-matched (the controller plans no seam
  // out of it), so each entry carries the safe transition (music/
  // safe-out-policy.ts, radio.liq HOT MIX SAFE OUT): its bass pot cut at a bar
  // line, the track cut a bar later, whatever follows entering at full there.
  // Only for a mixer that built it; anything the policy cannot place keeps its
  // plain crossfade.
  const safeCoast = hotMixOf(show) != null && await hotMixSafeBuilt();
  const sides = new Map<string, GridSide>();
  if (safeCoast) {
    // A first read fits the track's grid, a few ms each: in slices, so a whole
    // playlist of them never holds the event loop.
    const pause = sliceYielder();
    for (const t of pool as any[]) {
      if (t.id && !sides.has(t.id)) sides.set(t.id, gridSideFor(t.id));
      if (pause.due()) await pause.now();
    }
  }
  const lines = ['#EXTM3U', ...pool.map((t: any) => {
    const trim = silenceTrim.resolveSilenceTrim(t);
    let cueOutSec = trim.cueOutSec;
    let safeOut: { barSec: number; leadSec: number } | null = null;
    if (safeCoast) {
      const durationSec = knownDurationSec(t);
      const ends = [durationSec, trim.cueOutSec, capCueOutSec(durationSec, maxDurationSec)].filter((x): x is number => typeof x === 'number' && x > 0);
      const side = sides.get(t.id) ?? { ok: false as const, reason: 'a track outside the library' };
      const plan = ends.length
        ? planSafeOut({ a: { ...safeSideOf(side, t.bpm), endSec: Math.min(...ends), cueInSec: trim.cueInSec } })
        : null;
      if (plan) {
        safeOut = { barSec: plan.barSec, leadSec: plan.leadSec };
        cueOutSec = Math.min(cueOutSec ?? Infinity, plan.outCueSec);
      }
    }
    return subsonic.getAnnotatedUri(t, {
      // Same rule as the drain: stamp the cap only past this track's length.
      maxDurationSec: capCueOutSec(knownDurationSec(t), maxDurationSec),
      cueInSec: trim.cueInSec,
      cueOutSec,
      safeOut,
    });
  })];
  // Atomic replace, so a reload never reads a half-written playlist.
  // A pause can land during catalogue work. Do not publish or send the
  // telnet reload in that case; already-started work cannot be cancelled.
  const currentContext = { ...ctx, at: new Date().toISOString() };
  const currentShow = settings.resolveActiveShow();
  const currentKey = autoPlaylistShowKey(currentShow ? { ...currentShow, preparationIdentity: preparationIdentity(currentContext) } : null);
  if (!canPublish() || epoch !== autoPlaylistPolicyEpoch || policyKey !== autoPlaylistPolicyKey() || currentKey !== buildKey) {
    if (currentKey !== buildKey) setTimeout(() => { void refreshAutoPlaylist({ automatic: true }).catch(err => queue.log('error', `Episode fallback refresh failed: ${err.message}`)); }, 0);
    return 'deferred';
  }
  // Small IPC file: synchronous atomic commit leaves no policy-change gap
  // between the freshness check and rename. Catalogue work stays asynchronous.
  writeFileAtomicSync(config.liquidsoap.autoPlaylist, lines.join('\n'));
  const written = coastContents(pool, builtAt);
  coastOnDisk = written;
  // What an untracked play is checked against (#2213), stamped with the write.
  noteCoastWritten(written);
  // Reload over telnet; radio.liq's file watch only re-reads a write this
  // reload never reached. Off air, radio.liq replaces the playlist, dropping a
  // track the old one had already prepared; best-effort, so an unreachable
  // mixer never fails the refresh.
  const reloaded = await reloadAutoPlaylist();
  noteCoastReloaded(written, reloaded);
  if (!reloaded) queue.log('scheduler', 'Auto-playlist written but the mixer did not confirm the reload — the file watch re-reads it; an off-air playlist is replaced on the next refresh');

  const eraTag = eras
    .filter(e => e.fromYear != null || e.toYear != null)
    .map(e => `${e.fromYear ?? ''}-${e.toYear ?? ''}`)
    .join(',');
  // Surface a silently-degraded strict genre and a too-thin strict pool (#629).
  // The thin pool names every filter in force, not the genre alone: a mood,
  // energy, vocal or era filter can be what made the cut.
  if (strict && showGenres.length && !genreNames.length) {
    queue.log('scheduler', `Auto-playlist: strict genre(s) "${showGenres.join(', ')}" not found in library — fallback left unfiltered`);
  } else if (strict && genreNames.length && pool.length < TARGET_POOL) {
    const inForce = [
      `genre ${genreNames.join('/')}`,
      eraTag ? `years ${eraTag}` : '',
      lockMoods.length ? `mood ${lockMoods.join('/')}` : '',
      lockEnergies.length ? `energy ${lockEnergies.join('/')}` : '',
      lockVocals ? `${lockVocals} only` : '',
    ].filter(Boolean).join(', ');
    queue.log('scheduler', `Auto-playlist: only ${pool.length} tracks left under show "${show?.name}"'s strict filters (${inForce}) — looping a short fallback`);
  }
  if (strictPlaylist && pool.length < TARGET_POOL
    && pool.reduce((sec, t) => sec + (trackLengthSeconds(t) ?? 0), 0) < COAST_MIN_SEC) {
    queue.log('scheduler', `Auto-playlist: only ${pool.length} in-playlist tracks — looping a short playlist-pure fallback`);
  }

  const playlistTag = hasPlaylist
    ? (playlistPool!.names.length ? playlistPool!.names.join('/') : `${show?.playlistIds.length ?? 0} playlist(s)`)
    : '';
  const showInfo = show
    ? `, show=${show.name}${strict ? ' filters=strict' : ''}` +
      (showGenres.length ? ` genre=${(genreNames.length ? genreNames : showGenres).join(',')}` : '') +
      (eraTag ? ` year=${eraTag}` : '') +
      (showEnergies.length ? ` energy=${showEnergies.join(',')}` : '') +
      (hasPlaylist ? ` playlist=${playlistTag} (${strictPlaylist ? (strictUnenforced ? 'strict, unenforced' : 'strict') : 'soft'})` : '') +
      (clean.on ? ` clean=${clean.held().length} held back` : '')
    : '';
  queue.log('scheduler',
    `Auto-playlist refreshed: ${pool.length} tracks (` +
    Object.entries(fromSource).filter(([, v]) => v > 0).map(([k, v]) => `${k}=${v}`).join(' ') +
    `, mood=${mood || 'none'}${showInfo})`);
  // Every writer stamps, or the next boundary rebuilds a file already built for
  // this show (#1111).
  autoPlaylistBuild.built(show);
  return reloaded ? 'refreshed' : 'unreloaded';
}

// ---------------------------------------------------------------------------
// HOURLY TIME CHECK
// At the top of every hour, the DJ checks in.
// ---------------------------------------------------------------------------

// Gate-free runner — also called directly by the /dj/segment command route as
// an operator override. The cron wrapper below adds the frequency gate.
export async function runHourlyCheck({ showWelcome = false, automatic = false }: { showWelcome?: boolean; automatic?: boolean } = {}) {
  return withTrace({ kind: 'hourly' }, async () => {
    const ctx = await prepareEpisodeContext(await getFullContext());
    // Guest rotation: on a show with co-hosts the ordinary time check may come
    // from a guest. A show welcome belongs to the incoming host: it establishes
    // that show's voice, rather than making a guest appear to take it over.
    let speaker = showWelcome ? session.onAirPersona() : settings.pickOnAirSpeaker();
    const speechOwner = automatic
      ? session.captureAutomaticHostSpeech(speaker)
      : { persona: speaker, hostSpeech: null };
    speaker = speechOwner.persona;
    const script = await dj.generateHourlyTime({
      recap: queue.getDjRecap(),
      context: ctx,
      recentOpeners: queue.getRecentOpeners(),
      persona: speaker,
      showWelcome,
    });
    const outcome = await queue.announce(script, 'hourly-check', {
      persona: speaker, meta: { personaId: speaker?.id, personaName: speaker?.name }, hostSpeech: speechOwner.hostSpeech,
    });
    return outcome.accepted ? script : null;
  });
}

// Roll the DJ session against fresh context and run the boundary hooks (episode
// plan, persona mic-pass, programme intro). The shared boundary sequence: the
// talk tick runs it at :00, the schedule-override routes fire it in the
// background. Every step traps its own errors — node-cron doesn't catch async
// throws and the route callers are fire-and-forget.
//
// `airHandoff` false (the :00 tick) still rolls and plans but leaves the
// mic-pass pending for the next track boundary, since airing at wall-clock :00
// ducks mid-song. `manual` marks operator-driven call sites, which are exempt
// from the handover ordering rule; takeover EXPIRY is not (#1576). `reason`
// names the transition in the booth log's auto-playlist line.
export async function rollSessionNow(
  { airHandoff = true, manual: _manual = false, reason = 'session roll' }:
    { airHandoff?: boolean; manual?: boolean; reason?: string } = {},
) {
  // Whoever rolls, the talk tick now knows the station is rolled for this
  // hour and show, so a takeover route's roll is not repeated on the next tick
  // (session-roll-policy.ts).
  markRolledPosition();
  // auto.m3u follows the show too (#1111). Fire-and-forget: holding the audible
  // mic-pass behind Navidrome I/O would duck the outro it must land on. Ahead
  // of the roll (it needs no ctx) so a failed roll can't leave the previous
  // show's fallback on air.
  refreshAutoPlaylistOnShowChange(reason).catch(err =>
    queue.log('error', `Auto-playlist refresh on show change failed: ${err.message}`));
  let ctx: Awaited<ReturnType<typeof getFullContext>> | null = null;
  const priorSession = session.getSession();
  const previousShowId = priorSession?.show?.id ?? null;
  let showStarted = false;
  try {
    ctx = await prepareEpisodeContext(await getFullContext());
    await session.maybeRoll(ctx);
    // Only entering an actual scheduled show earns the optional hourly
    // welcome. A show ending into autonomous radio has nothing to welcome.
    showStarted = !!priorSession && !!ctx.activeShow?.id && ctx.activeShow.id !== previousShowId;
  } catch (err) {
    queue.log('error', `Session roll failed: ${err.message}`);
  }
  // If that roll crossed a persona boundary, air the two-voice mic-pass — when
  // this call site is allowed to (see `airHandoff`). It does its own
  // listener/budget gating and marks itself aired, so it's safe to call
  // unconditionally below (whichever call site rolls the session first drives
  // it — the others no-op). No ctx → the roll above didn't happen either;
  // leave the handoff pending for the next call site.
  if (!ctx) return { ctx: null, introAired: false, showStarted: false };
  // The normal :00 path preserves the next natural seam. This independent
  // deadline makes that preference finite when the outgoing track runs long:
  // after two minutes the queue generates and ducks the mic-pass over music.
  queue.armHandoffGenerationFallback();
  // Plan the episode BEFORE the mic-pass so a persona handoff into a
  // programme show can weave the episode angle into the greeting (the
  // greeting doubles as the show's intro on a persona-change boundary).
  try {
    await programme.ensurePlan(ctx);
  } catch (err) {
    queue.log('error', `Programme plan failed: ${err.message}`);
  }
  if (airHandoff && !session.boundaryHandoffAwaitsTrack()) {
    try {
      await djAgent.runPersonaHandoff(queue, ctx);
    } catch (err) {
      queue.log('error', `Persona handoff failed: ${err.message}`);
    }
    queue.armHandoffGenerationFallback();
  }
  // Programme shows: open the episode. The intro owns the top of the show's
  // first hour, so once it airs the generic time check stands down (#310).
  let introAired = false;
  try {
    introAired = await programme.onSessionSettled(queue, ctx);
  } catch (err) {
    queue.log('error', `Programme episode hook failed: ${err.message}`);
  }
  return { ctx, introAired, showStarted };
}

// Generate and air a between-track DJ link for whatever is playing now.
// Gate-free; used by the /dj/segment command route.
export async function runLink() {
  return withTrace({ kind: 'link' }, async () => {
    const current = queue.current?.track;
    if (!current) throw new Error('nothing is playing — no track to link from');
    const previous = queue.history[0]?.track || null;
    const ctx = await prepareEpisodeContext(await getFullContext());
    const speaker = settings.pickOnAirSpeaker();
    const script = await dj.generateLink({
      previous,
      current,
      context: ctx,
      // This link airs immediately, so ctx's clock is the air time.
      clockIsAirTime: true,
      // `current` is already playing, not a pick about to start — announce mode
      // pins to the "This is" form rather than "Next up".
      currentIsOnAir: true,
      lastLink: queue.getLastLinkText(),
      recap: queue.getDjRecap(),
      recentTracks: queue.getRecentTracks(),
      recentOpeners: queue.getRecentOpeners(),
      persona: speaker,
    });
    // Announce mode drops the link when the track has no artist name; say so
    // rather than answering the press with a silent success.
    if (!script) throw new Error('no link to air — this track has no artist name to announce');
    const outcome = await queue.announce(script, 'link', {
      persona: speaker, meta: { personaId: speaker?.id, personaName: speaker?.name },
    });
    return outcome.accepted ? script : null;
  });
}

// Banter: one structured LLM call writes a host/co-host exchange, which
// announceExchange renders per speaker and airs back-to-back.
//
// Gate-free runner — also the /dj/segment operator override, which is why it
// ignores the show's banter toggle; only the roster is non-negotiable, since a
// one-person exchange can't exist.
export async function runBanter() {
  return withTrace({ kind: 'banter' }, async () => {
    const { host, guests, show } = settings.getOnAirRoster();
    if (!host || !guests.length) {
      throw new Error('banter needs a show with guest co-hosts on air');
    }
    const ctx = await prepareEpisodeContext(await getFullContext());
    const lines = await dj.generateBanter({
      host, guests, show,
      current: queue.current?.track || null,
      context: ctx,
      recap: queue.getDjRecap(),
      recentOpeners: queue.getRecentOpeners(),
    });
    if (!lines) throw new Error('banter generation returned no usable exchange');
    const castNames = [host, ...guests].map(p => p.name);
    const ok = await queue.announceExchange(lines, 'banter', { castNames });
    const spoken = withoutStandIns(lines as { persona: { name: string }; text: string }[], castNames);
    // Every line was a stand-in: the gate dropped them and the booth log says
    // so. That is a refused segment like any other, not a failed render.
    if (!spoken.length) return null;
    if (!ok) throw new Error('banter exchange failed to render');
    return spoken.map(l => `${l.persona.name}: ${l.text}`).join('\n');
  });
}

// Whether a banter tick may fire at all, collapsed into one flag for the
// talk-slot planner, which owns the window/gap/logging state machine.
function banterEligible(now: Date): boolean {
  const { show, guests } = settings.getOnAirRoster();
  if (!show?.banter || !guests.length) return false;  // solo show, or not opted in
  if (!shouldFire('banter', now)) return false;
  if (!djCallsAllowed()) return false;  // nobody listening — save the tokens and the breath
  if (!optionalSegmentsAllowed()) return false;  // over the daily token budget
  return true;
}

// Segment director: a FILL row of the talk table (#1500), beside the jingle
// rotate — offered every fifth minute, no wall-clock placement, stands down on
// any minute a scheduled row wants. Its per-kind cooldowns and frequency floor
// stay in skills/_agent.ts.
function segmentEligible(): boolean {
  if (!autoVoiceAllowed()) return false;  // station voice is off — music only (manual /dj/skill still runs)
  if (programme.onAir()) return false;  // a programme episode owns its talk moments — the director stands down
  if (!djCallsAllowed()) return false;  // nobody listening — skip the segment director
  if (!optionalSegmentsAllowed()) return false;  // over the daily token budget — mute optional segments
  return true;
}

async function runSegmentTick() {
  await withTrace({ kind: 'segment' }, async () => {
    const ctx = await prepareEpisodeContext(await getFullContext());
    await agenticTick(ctx);
  });
}

// Programme beats. Placement is a STATION-clock fact: the talk tick samples
// the row every fifth station minute and dispatches on programme.dueBeat();
// beat flags make repeat ticks no-ops. The intro rides the session-settled
// hook. Gating lives in programme.ts.
//
// Gate-free manual runners (/dj/segment). Intro/outro re-mark their beat so the
// autonomous path doesn't re-open or re-close the show, but only once it aired:
// a refused press leaves the beat for the show. A manual feature deliberately
// doesn't consume the hour's planned beat.
export async function runProgrammeIntro() {
  const ctx = await prepareEpisodeContext(await getFullContext());
  await session.maybeRoll(ctx);
  await programme.ensurePlan(ctx);
  const out = await programme.runIntro(queue, ctx);
  if (out !== null) programme.markIntroAired();
  return out;
}

export async function runProgrammeFeature() {
  const ctx = await prepareEpisodeContext(await getFullContext());
  await session.maybeRoll(ctx);
  await programme.ensurePlan(ctx);
  return programme.runFeature(queue, ctx);
}

export async function runProgrammeOutro() {
  const ctx = await prepareEpisodeContext(await getFullContext());
  await session.maybeRoll(ctx);
  await programme.ensurePlan(ctx);
  const out = await programme.runOutro(queue, ctx);
  if (out !== null) session.markProgrammeBeat('outro');
  return out;
}

// Station ident. Gate-free runner — the /dj/segment route fires it immediately;
// the scheduled path passes atNextTrack so it holds for the next track boundary
// rather than ducking mid-vocal.
const pickStationId = createStationIdPicker();

// What the runner reads, behind one seam so station-ident.test.ts can drive it
// with fakes. Built per call: these bindings come from modules that import
// each other, so none is read while this module is still loading.
function stationIdDeps() {
  return {
    withTrace, prepareEpisodeContext, getFullContext, settings, session,
    pickStationId, stationIdDaypartStamp, speakClockAllowed, dj, queue,
  };
}
type StationIdDeps = ReturnType<typeof stationIdDeps>;

export function createStationIdRunner(deps: () => StationIdDeps = stationIdDeps) {
  return async function runStationId({ atNextTrack = false, automatic = false } = {}) {
    const d = deps();
    return d.withTrace({ kind: 'station-id' }, async () => {
      let speaker = d.settings.pickOnAirSpeaker();
      const speechOwner = automatic
        ? d.session.captureAutomaticHostSpeech(speaker)
        : { persona: speaker, hostSpeech: null };
      speaker = speechOwner.persona;
      // A verbatim ident is operator-typed words, so it carries the same
      // `meta.verbatim` stamp as a raw /dj/say: exempt from the stand-in gate and
      // withheld from every prompt, with its label stripped and text cleaned as that say is.
      // `noClockClaim` is the one thing the stamp does not give: no daypart was
      // offered, so the drift guard has nothing to refuse.
      // It needs no model, so it leaves before the context is fetched: a slow
      // or unreachable weather or music server never delays it.
      if (d.pickStationId.hasLines(speaker)) {
        const script = d.pickStationId(speaker)!;
        const opts = {
          persona: speaker, daypart: null, noClockClaim: true, hostSpeech: speechOwner.hostSpeech,
          meta: { personaId: speaker?.id, personaName: speaker?.name, ...VERBATIM_META },
        };
        const accepted = atNextTrack
          ? await d.queue.announceAtNextTrack(script, 'station-id', opts)
          : (await d.queue.announce(script, 'station-id', opts)).accepted;
        if (accepted && speaker) d.pickStationId.commit(speaker.id, script);
        return accepted ? script : null;
      }
      const ctx = await d.prepareEpisodeContext(await d.getFullContext());
      // A deferred ident can wait across several boundaries, so stamp the daypart
      // offered to the model and let the queue refuse the clip if it changed.
      const daypart = atNextTrack
        ? d.stationIdDaypartStamp(ctx.clock?.spokenDaypart, d.speakClockAllowed())
        : null;
      const script = await d.dj.generateStationId({
        recap: d.queue.getDjRecap(),
        context: ctx,
        recentOpeners: d.queue.getRecentOpeners(),
        persona: speaker,
      });
      const opts = { persona: speaker, daypart, hostSpeech: speechOwner.hostSpeech, meta: { personaId: speaker?.id, personaName: speaker?.name } };
      if (atNextTrack) {
        await d.queue.announceAtNextTrack(script, 'station-id', opts);
        return script;
      }
      const outcome = await d.queue.announce(script, 'station-id', opts);
      return outcome.accepted ? script : null;
    });
  };
}

export const runStationId = createStationIdRunner();

// TALK TICK — the one cron owning every spoken segment the station produces on
// its own. They compete for the listener's ear, so they are rows in one table
// (talk-scheduler.ts) driven by one per-minute tick (#1500). It carries
// placement, never policy: eligibility resolves through each policy module at
// fire time (talkEligible), and the director's own cadence stays in
// skills/_agent.ts. Everything below traps its own errors — a throw here would
// cost the minute every scheduled segment shares.

// Per-kind slot bookkeeping: which slot has already spoken (claimed BEFORE the
// await, since rendering can outlast a minute and the next tick would start a
// concurrent one), and which slot has already logged its stand-down reason, so
// it is said once rather than once a minute.
const talkFired: Partial<Record<TalkKind, string | null>> = {};
const talkLogged: Partial<Record<TalkKind, string | null>> = {};

// The station-hour session roll's outcome. The hourly row's window runs to
// :09, so a postponed check resolves on a tick where no roll happened but
// still needs the roll's result as a gate (#310). Keyed by STATION hour, like
// the roll itself (#2234), so it can't gate the next one; the row's window is
// on station minutes too (#2254), so it opens on the roll's own :00. A
// mid-hour roll (a schedule edit, a takeover expiring) replaces the hour's
// entry.
type SessionRoll = Awaited<ReturnType<typeof rollSessionNow>>;
let lastRoll: { hourKey: string; roll: SessionRoll } | null = null;

// Where the station was when the tick last looked, or when anything last
// rolled: its station hour (with the zone's UTC offset) and its active show.
// Seeded by startScheduler, not by the first tick (session-roll-policy.ts says
// why).
let lastTickHourKey: string | null = null;
let lastTickUtcOffset = 0;
let lastTickShowId: string | null = null;

function currentStationPosition(now = new Date()): StationPosition {
  return stationPosition(stationHourKey(now), stationUtcOffsetMinutes(now), settings.resolveActiveShow(now));
}

function lastTickPosition(): StationPosition | null {
  return lastTickHourKey === null
    ? null
    : { hourKey: lastTickHourKey, utcOffset: lastTickUtcOffset, showId: lastTickShowId };
}

function markRolledPosition(position = currentStationPosition()) {
  lastTickHourKey = position.hourKey;
  lastTickUtcOffset = position.utcOffset;
  lastTickShowId = position.showId;
}

// Whether a row due this minute may fire. The live gates, still owned by their
// own modules; resolved lazily by the planner for open, unfired rows only.
function talkEligible(kind: TalkKind, now: Date, rolled: SessionRoll | null): boolean {
  if (kind === 'hourly') {
    // A programme intro owns the top of the show's first hour, so the generic
    // time check stands down once it aired (#310). suppressHourly is asked
    // UNCONDITIONALLY, not behind `rolled` — the row retries to :09, and a
    // controller that booted at :03 has no roll to consult and would talk
    // straight over the intro. `introAired` is the extra signal for an intro
    // that aired in this very tick.
    if (programme.suppressHourly(now)) return false;
    if (rolled?.ctx && rolled.introAired) return false;
    if (!shouldFire('hourly', now)) return false;
    if (!djCallsAllowed()) return false;  // nobody listening — stay on the auto playlist
    if (!optionalSegmentsAllowed()) return false;  // over the daily token budget — mute optional segments
    return true;
  }
  if (kind === 'station-id') {
    if (!shouldFire('stationId', now)) return false;
    if (!djCallsAllowed()) return false;  // nobody listening — skip the ident
    if (!optionalSegmentsAllowed()) return false;  // over the daily token budget — mute optional segments
    return true;
  }
  if (kind === 'banter') return banterEligible(now);
  if (kind === 'segment') return segmentEligible();
  // The automatic jingle rotate (#1619). Deliberately none of the gates above:
  // a stinger costs no tokens and no TTS, so the daily budget has nothing to
  // say about it, and neither the mixer's rotate nor an operator press has ever
  // been listener-gated or muted by `tts.enabled` (voice-policy.ts names
  // `jingleRatio: 0` as the way to silence jingles, precisely because the voice
  // switch does not). Keeping those gates off is what makes the move from
  // radio.liq a move rather than a redesign. Whether there is a clip to draw is
  // NOT asked here — that is a readdir+stat sweep and this resolver is
  // synchronous; a rotate that comes due and finds nothing spends the offer
  // and skips, exactly as the mixer's own `source.available` gate did.
  if (kind === 'jingle') {
    const s = settings.get();
    return rotateJingleDue({
      owner: jingleRotateOwner(s),
      placement: jinglePlacement(s),
      ratio: Number(s?.jingleRatio) || 0,
      tracksSinceJingle: queue.rotateJingleTracksSince(),
    });
  }
  // Programme beats carry no frequency/listener/budget gate of their own — a
  // planned episode's beats are the show. `dueBeat` (the row's external slot)
  // has already said one is due.
  if (kind === 'programme') return programme.onAir(now);
  return false;
}

// Dispatch one fired row, with its resolved air mode in scope for everything it
// says.
//
// The scope (broadcast/talk-air.ts) is what makes `djTalkOnlyBetweenTracks`
// reach segments this function never sees: the segment director speaks from
// four sites inside skills/_agent.ts and a programme beat from two more in
// programme.ts, and queue.announce()/announceExchange() act on the scope rather
// than on a flag each of those would have to pass down. Manual runners are
// exempt because they are called from OUTSIDE it — the same exemption the voice
// switch, the clock switch and the frequency ladder already carry, by the same
// mechanism (the manual route never reaches the gate).
async function runTalkSlot(plan: Extract<TalkPlan, { act: 'fire' }>, rolled: SessionRoll | null) {
  // The station has just decided it is going to talk this minute, which is the
  // earliest honest signal that a heavy engine the sidecar idle-unloaded
  // (#1579) is about to be needed. The idle-pause release
  // (broadcast/stream-idle.ts) is the other signal and the better one — it
  // buys minutes — but it only exists when stream.idleWhenEmpty is ON, and
  // that defaults OFF, so a stock station warmed the sidecar nowhere at all
  // and paid every reload as a stall on the line itself. From here the load at
  // least overlaps writing the script and rendering it.
  //
  // Fired at the FIRE, never on an open window: the talk rows cover ~50
  // minutes of the hour, so warming whenever a window is open would reload the
  // model within a tick of every unload and quietly switch the feature off.
  // Fire-and-forget and total, exactly like the idle-pause call — a warm that
  // fails costs the render a model load, which is the un-warmed behaviour.
  //
  // The jingle rotate (#1619) is the one row this must skip. It is the table's
  // only row that is not speech — the clip is already rendered on disk and no
  // engine is reached at all — so warming for it would reload a model nothing
  // is about to use, which is the same "quietly switch the unload off" failure
  // the fire-not-window rule above exists to avoid.
  if (plan.kind !== 'jingle') void warmHeavy();
  const fire = () => withTalkAir(plan.air, () => runTalkSlotInner(plan, rolled));
  // An immediate fire is speech on its way to this song from the moment it
  // starts writing, so an overlay ID offered meanwhile must stand down. A
  // 'next-track' fire airs at the next seam, which no overlay can reach.
  return plan.kind !== 'jingle' && plan.air === 'immediate' ? queue.whileTalkInFlight(fire) : fire();
}

async function runTalkSlotInner(plan: Extract<TalkPlan, { act: 'fire' }>, rolled: SessionRoll | null) {
  try {
    switch (plan.kind) {
      case 'hourly':
        await runHourlyCheck({ showWelcome: settings.get().djBehaviour.showWelcome && !!rolled?.showStarted, automatic: true });
        return;
      case 'station-id':
        // Read off the PLAN, not hardcoded, so the table stays the only place
        // placement is decided.
        await runStationId({ atNextTrack: plan.air === 'next-track', automatic: true });
        return;
      case 'banter':
        await runBanter();
        return;
      case 'segment':
        await runSegmentTick();
        return;
      case 'jingle':
        // The planner has already decided the seam is this row's; the queue
        // owns the draw and the handoff (#1619).
        await queue.playRotateJingle();
        return;
      case 'programme': {
        const ctx = await prepareEpisodeContext(await getFullContext());
        if (plan.slot === 'feature') await programme.featureTick(queue, ctx);
        else await programme.outroTick(queue, ctx);
        return;
      }
    }
  } catch (err) {
    queue.log('error', `${TALK_FAILURE_LABEL[plan.kind](plan.slot)} failed: ${err.message}`);
  }
}

// Booth-log wording kept from the crons these rows replaced; operators grep it.
const TALK_FAILURE_LABEL: Record<TalkKind, (slot: string) => string> = {
  hourly: () => 'Hourly check',
  'station-id': () => 'Station ID',
  banter: () => 'Banter',
  segment: () => 'Segment tick',
  jingle: () => 'Jingle rotate',
  programme: slot => `Programme ${slot} tick`,
};

async function talkTick() {
  const now = new Date();

  // A new station hour, or a new active show, is the natural boundary for
  // STATE. UNCONDITIONAL and deliberately outside the table — not a talk
  // action, so a muted, empty or over-budget station must still roll (#1500
  // finding 3). It is NOT the boundary for the AIR: airHandoff false leaves the
  // mic-pass for the next track boundary. The STATION's hour, where the grid
  // changes, not the process's (#2234), and judged as "moved since the last
  // tick" rather than "minute 0" (#2254, session-roll-policy.ts).
  const position = currentStationPosition(now);
  if (sessionRollDue(lastTickPosition(), position)) {
    markRolledPosition(position);
    // rollSessionNow traps each step, but a rejection here must not take the
    // minute every scheduled segment shares — or the process — with it.
    const roll = await rollSessionNow({ airHandoff: false, reason: 'scheduled boundary' }).catch(err => {
      queue.log('error', `Session roll failed: ${err.message}`);
      return null;
    });
    lastRoll = roll ? { hourKey: stationHourKey(now), roll } : null;
  }
  const rolled = lastRoll?.hourKey === stationHourKey(now) ? lastRoll.roll : null;

  // runTalkSlot traps the segments themselves; this covers the planning.
  let plans: TalkPlan[] = [];
  try {
    plans = talkTickPlan({
      now,
      lastTalkBreakAt: queue.getLastTalkBreakAt(),
      // A cron fire generating for the boundary has no row and so no
      // _pendingVoice yet; count it as pending speech, or this tick's rows fire
      // into a boundary the cron is about to take and the queue declines them.
      pendingTalk: queue.pendingVoiceTalk() ?? skillCronTalkClaim(),
      eligible: kind => talkEligible(kind, now, rolled),
      externalSlot: kind => (kind === 'programme' ? programme.dueBeat(now) : null),
      // Read once per tick, not per row: the pending-clip hold is only coherent
      // if every row in the plan agrees about it.
      betweenTracksOnly: talkOnlyBetweenTracks(),
      fired: talkFired,
      logged: talkLogged,
    });
  } catch (err) {
    queue.log('error', `Talk tick planning failed: ${err.message}`);
  }

  // Sequential, in the table's dispatch order, so the running order is a
  // property of the table rather than of cron registration order.
  for (const plan of plans) {
    if (plan.act === 'wait') {
      if (plan.markLogged) talkLogged[plan.kind] = plan.markLogged;
      if (plan.log) queue.log('scheduler', plan.log);
      continue;
    }
    talkFired[plan.kind] = plan.slotKey;  // claim the slot before any await — see above
    await runTalkSlot(plan, rolled);
  }
}

async function cleanup() {
  try {
    await cleanupOldVoices();
  } catch (err) {
    queue.log('error', `Cleanup failed: ${err.message}`);
  }
  // Placed voice drops can wait in the queue past the voice sweep's hour, so
  // they live in their own folder and only a file no queued track holds goes.
  try {
    const removed = await sweepPlacedDrops(queue.placedDropFiles());
    if (removed) queue.log('scheduler', `Cleanup: removed ${removed} voice drop file(s) no queued track holds`);
  } catch (err) {
    queue.log('error', `Voice drop cleanup failed: ${err.message}`);
  }
  // Pause-and-talk's silence items. Their own sweep because they live outside
  // config.piper.outDir, and nothing else deletes them — ~3 MB apiece, several
  // an hour, on the volume session.json and the backup archive share.
  try {
    await cleanupPauseTalkSilence();
  } catch (err) {
    queue.log('error', `Pause-and-talk cleanup failed: ${err.message}`);
  }
  // Fold the library DB's WAL back in: without a periodic TRUNCATE checkpoint
  // a bulk write pass leaves it at its high-water mark and every query pays to
  // walk it (#786).
  try {
    library.checkpoint();
  } catch (err) {
    queue.log('error', `Library WAL checkpoint failed: ${err.message}`);
  }
  // Are library.db and playlists.db at their paths still the files this
  // controller has open? Said once in the booth log when one is not, said when it
  // clears, and again only if it recurs (music/library-file-watch.ts). Reports
  // only, never stops the cleanup.
  for (const watch of STATE_FILE_WATCHES) {
    try {
      const file = watch.check();
      if (file.announce) queue.log('error', file.announce);
      if (file.cleared) queue.log('scheduler', file.cleared);
    } catch (err) {
      console.warn(`[library] ${watch.file.name} file check failed: ${err.message}`);
    }
  }
  // Drop event day-files past the retention horizon.
  try {
    const removed = await pruneOldEvents();
    if (removed) queue.log('scheduler', `Cleanup: pruned ${removed} old event log file(s)`);
  } catch (err) {
    queue.log('error', `Event log prune failed: ${err.message}`);
  }
  try {
    const removed = await trimListenerHistory();
    if (removed) queue.log('scheduler', `Cleanup: dropped ${removed} listener-history row(s) past their retention`);
  } catch (err) {
    queue.log('error', `Listener history trim failed: ${err.message}`);
  }
  // Archive retention. 0 (the default) keeps everything.
  try {
    const days = settings.get().archive?.retentionDays || 0;
    if (days > 0) {
      const { removed, bytes } = await archives.pruneOlderThan(days);
      if (removed) {
        queue.log('scheduler',
          `Archive retention: removed ${removed} recording(s) older than ${days}d (${Math.round(bytes / 1_000_000)} MB freed)`);
      }
    }
  } catch (err) {
    queue.log('error', `Archive retention failed: ${err.message}`);
  }
  await stemCacheSweepTick();
  // Rendered transition clips are single-use, so anything over an hour old is
  // an orphan — except clips still queued for a seam that hasn't aired, which
  // can legitimately out-age the window.
  try {
    const removed = await stemBlendStore.cleanupOldClips(queue.pendingClipPaths());
    if (removed) queue.log('scheduler', `Transitions: removed ${removed} orphaned clip(s)`);
  } catch (err) {
    queue.log('error', `Transition clip sweep failed: ${err.message}`);
  }
}

// Nightly health check: caches the doctor assessment so the admin badge is
// populated before the operator opens the panel. LLM-free.
async function nightlyDoctor() {
  try {
    await withTrace({ kind: 'doctor' }, () => doctor.runDoctor());
  } catch (err) {
    queue.log('error', `Nightly health check failed: ${err.message}`);
  }
}

// Stem cache sweep — keep the per-track stems an older version saved inside the
// operator's byte budget, evicting by the music/stem-priority.ts ranking rather
// than by age. Most hours this reads the usage snapshot and walks nothing
// (stem-cache.ts); a full walk runs at least once a day, which is what catches
// dirs added or removed by hand. Run by the hourly cleanup.
async function stemCacheSweepTick() {
  try {
    const { removed, freedBytes, failedDirs, overBudgetBytes, offline } = await stemCacheStore.sweep();
    if (offline) queue.log('error', offline);
    if (removed) {
      queue.log('scheduler',
        `Stem cache: evicted ${removed} track dir(s) (${Math.round(freedBytes / 1_000_000)} MB freed)`);
    }
    // A sweep that couldn't reach the budget is an operator problem, not a
    // no-op (#1257) — say so every hour it persists. Usual cause: the
    // controller can't delete what the analyzer wrote (state/stems ownership).
    if (overBudgetBytes > 0) {
      const budgetGb = settings.get()?.audio?.stemCacheGb ?? 15;
      queue.log('error',
        `Stem cache: still ${(overBudgetBytes / 1024 ** 3).toFixed(1)} GB over its ${budgetGb} GB budget after the sweep` +
        (failedDirs ? ` — ${failedDirs} dir delete(s) failed; check ownership/permissions on state/stems` : ''));
    }
  } catch (err) {
    queue.log('error', `Stem cache sweep failed: ${err.message}`);
  }
}

// Orphan stem dirs: a track that left the library keeps its Demucs
// dirs forever unless the byte budget evicts them (sweep only trims over
// budget). This pass moves them to the quarantine and deletes what aged there
// a week. Off by default (audio.stemOrphanPurgeEnabled); the report says
// nothing on a quiet pass, and a refused pass (offline share, empty id set)
// is an operator-facing error because it means the purge is enabled against a
// cache it cannot see. 04:47 keeps it clear of the hourly cleanup at :02 and the
// 04:17 doctor.
export async function stemOrphanPurgeTick() {
  try {
    if (settings.get()?.audio?.stemOrphanPurgeEnabled !== true) return;
    const r = await runScheduledOrphanPurge(allTrackIdsOrdered());
    if (r.refused) { queue.log('error', `Stem orphan purge: ${purgeSummary(r)}`); return; }
    if (r.quarantined || r.deletedCount || r.released.length || r.failed) {
      queue.log('scheduler', `Stem orphan purge: ${purgeSummary(r)}`);
    }
  } catch (err) {
    queue.log('error', `Stem orphan purge failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Scheduled backups (#1570). Off by default; the cadence, name grammar and
// retention all live in backup/pure.ts and this tick only reports. Every
// failure is logged and swallowed — losing the scheduler to a backup would take
// the auto playlist, the talk tick and the takeover janitor with it.
async function scheduledBackupTick() {
  try {
    const r = await backup.runScheduledBackup();
    if (r.written) {
      queue.log('scheduler',
        `Scheduled backup: wrote ${r.written} (${Math.round(r.bytes / 1_000_000)} MB)`
        + (r.pruned.length ? `, removed ${r.pruned.length} older backup(s)` : ''));
    } else if (r.pruned.length) {
      // A retention lowered between cadence boundaries.
      queue.log('scheduler', `Scheduled backup retention: removed ${r.pruned.length} older backup(s)`);
    }
    if (r.sweptTemps.length) {
      // The only trace an operator gets that an expected backup never landed.
      queue.log('scheduler',
        `Scheduled backup: cleaned up ${r.sweptTemps.length} half-written backup file(s) `
        + 'left by an interrupted run');
    }
    // Reported even when a backup WAS written: a successful write plus a failed
    // prune is the disk quietly filling up.
    for (const e of r.errors) queue.log('error', `Scheduled backup: ${e}`);
  } catch (err) {
    queue.log('error', `Scheduled backup failed: ${err.message}`);
  }
}

// Per-skill cron tasks, from the `cron:` frontmatter in SKILL.md. A firing
// timer calls runCapability() directly, bypassing the frequency floor and
// cooldown like /dj/skill — but it is NOT an explicit operator action, so it
// still owes the station-wide talk gates (skillCronAllowed) and the per-skill
// eligibility rules. Both are re-read at FIRE time, not at registration.
// Rebuilt on every syncSkillCrons() call.
const skillCronTasks = new Map<string, ScheduledTask>();
let generatedShowPreparationTask: ScheduledTask | null = null;

// One cron fire at a time once fires are placed between tracks: the skill that
// owns the boundary and when it claimed it. A cron timer has no row in the slot
// table, so nothing in the planner makes two of them take turns for the one
// boundary; this does. A fire checks and sets it in one synchronous step before
// generation, and talkTick lifts it into the same hold a rendered clip gets
// (skillCronTalkClaim), so a row is not fired into a boundary the cron is about
// to take.
let skillCronTalkInFlight: { kind: string; at: number } | null = null;

// The claim as the planner's pending speech, or null. `queuedAt` is when the
// claim was TAKEN, not this tick, so the 20-minute pending bound
// (PENDING_VOICE_MAX_AGE_MS) applies to a claim exactly as it does to a
// rendered clip: a fire stuck generating stops holding rows once it is older
// than any clip would be allowed to wait.
export function skillCronTalkClaim(): PendingTalk | null {
  return skillCronTalkInFlight
    ? { kind: skillCronTalkInFlight.kind, queuedAt: skillCronTalkInFlight.at, generating: true }
    : null;
}

// Gates injected rather than read live so the rule can be pinned
// (scripts/skill-cron-gates.test.ts).
export interface SkillCronGates {
  voiceAllowed: boolean;
  programmeOnAir: boolean;
  djCallsAllowed: boolean;
  optionalSegmentsAllowed: boolean;
}

// Which gate closed, or null when the cron may fire. Separate from the boolean
// below because the reason has to reach the booth log — a registered cron that
// silently never speaks is undiagnosable.
export function skillCronStandDownReason(gates: SkillCronGates): string | null {
  if (!gates.voiceAllowed) return 'the station voice is off (music only)';
  if (gates.programmeOnAir) return 'a programme episode is on air';
  if (!gates.djCallsAllowed) return 'nobody is listening';
  if (!gates.optionalSegmentsAllowed) return 'the daily token budget is spent';
  return null;
}

export function skillCronAllowed(gates: SkillCronGates): boolean {
  return skillCronStandDownReason(gates) === null;
}

// Why a cron fire must stand down BEFORE generating once its speech is placed
// between tracks, or null when it may take the boundary. A cron timer has no
// row in the slot table, so the planner's pending-clip hold does not cover it:
// without this, a fire that finishes while a rendered segment waits drops that
// segment in holdForNextTrack (#2259). State is injected rather than read live
// so the rule can be pinned here, the same split as the gates above.
export function skillCronTalkStandDownReason(
  kind: string,
  air: TalkAir,
  generating: string | null,
  pending: PendingTalk | null,
  nowMs: number,
): string | null {
  if (air !== 'next-track') return null;
  if (generating) return `skill "${generating}" is generating for the boundary`;
  if (pending && !mayReplacePendingTalk(kind, pending, nowMs)) {
    return `${pending.kind} is already waiting for the next track boundary`;
  }
  return null;
}

// The part of a cron fire after its gates: claim the boundary, then speak at
// the placement the fire read. Exported so the placement can be pinned
// (scripts/skill-cron-placement.test.ts); syncSkillCrons is its only caller.
//
// With the switch ON, between-tracks placement puts the fire in competition
// with the slot table for the one boundary, and a cron timer has no row to be
// held by. It claims the boundary synchronously, immediately before generation,
// so a second fire stands down instead of rendering a clip the queue would
// decline, and so talkTick can hold its rows while this one generates. It then
// enters the 'next-track' scope itself, because announce()/announceExchange()
// read the scope and without it a cron skill airs immediately (#2259).
//
// With the switch OFF none of that runs: no claim and NO SCOPE. A scope is also
// what suppressScheduledSpeechDuringHandoff and the queue's one-boundary rule
// key on, so entering one for 'immediate' would change a default station's cron
// speech (dropped during a show handoff) under a switch it never turned on.
export async function speakSkillCron(kind: string, air: TalkAir, speak: () => Promise<void>): Promise<void> {
  if (air !== 'next-track') {
    await speak();
    return;
  }
  const refusal = skillCronTalkStandDownReason(
    kind, air, skillCronTalkInFlight?.kind ?? null, queue.pendingVoiceTalk(), Date.now(),
  );
  if (refusal) {
    queue.log('scheduler', `[skills] cron "${kind}" stood down — ${refusal}`);
    return;
  }
  skillCronTalkInFlight = { kind, at: Date.now() };
  try {
    await withTalkAir(air, speak);
  } finally {
    skillCronTalkInFlight = null;
  }
}

export function skillCronEligibility(cap: any, enabled: Record<string, boolean | undefined>, host: any, guests: any[], preparationSkill: string | null = null, eligibleSkillNames: readonly string[] | null = null) {
  return skillEligible({
    eligibleSkillNames,
    preparationSkill,
    seeded: cap.seeded,
    skill: cap.skill,
    enabled,
    personaSkills: host?.skills,
    requiresCohosts: !!cap.cohosts && !cap.toolCast && !cap.specialGuestNames?.length,
    hasCohosts: !!host && guests.length > 0,
  });
}

function syncGeneratedShowPreparationTask() {
  generatedShowPreparationTask?.destroy();
  generatedShowPreparationTask = cron.schedule('0 5 * * *', async () => {
    try {
      const count = await prepareUpcomingGeneratedShows();
      queue.log('scheduler', `[shows] daily preparation checked ${count} upcoming generated occurrence(s)`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      queue.log('error', `[shows] daily generated-show preparation failed: ${reason}`);
    }
  }, { timezone: getStationTimezone(), noOverlap: true });
}

export function syncSkillCrons() {
  // destroy(), not stop(): node-cron 4 keeps tasks in a process-global registry
  // and stop() only halts firing, leaking one dead task per skill per save.
  for (const task of skillCronTasks.values()) task.destroy();
  skillCronTasks.clear();
  for (const cap of loadedCapabilities()) {
    const expr: string | undefined = cap.cronExpression;
    if (!expr) continue;
    if (!cron.validate(expr)) {
      queue.log('error', `[skills] "${cap.kind}" has invalid cron expression "${expr}" — skipped`);
      continue;
    }
    const tz = getStationTimezone();
    const task = cron.schedule(expr, async () => {
      // Placement is read once, at the fire: speakSkillCron's boundary claim
      // and the scope announce() will see must agree.
      const air = scheduledTalkAir();
      try {
        const gated = skillCronStandDownReason({
          voiceAllowed: autoVoiceAllowed(),
          programmeOnAir: programme.onAir(),
          djCallsAllowed: djCallsAllowed(),
          optionalSegmentsAllowed: optionalSegmentsAllowed(),
        });
        if (gated) {
          queue.log('scheduler', `[skills] cron "${cap.kind}" stood down — ${gated}`);
          return;
        }
        // Same enabled, persona and Sub/Shows rules the autonomous director applies,
        // logged rather than silent — a stood-down cron leaves no other trace.
        const now = new Date();
        const { host, guests, show } = settings.getOnAirRoster(now);
        const eligible = skillCronEligibility(
          cap,
          settings.get().skills?.enabled || {},
          host,
          guests,
          preparationSkillAt(await getFullContext()),
          settings.subShowSkillAllowlist(show?.id),
        );
        if (!eligible.allowed) {
          queue.log('scheduler', `[skills] cron "${cap.kind}" stood down — ${eligible.reason}`);
          return;
        }
        await speakSkillCron(cap.kind, air, () =>
          withTrace({ kind: 'segment' }, async () => {
            const ctx = await prepareEpisodeContext(await getFullContext());
            await runCapability(cap.kind, ctx, { automaticHostSpeech: true });
          }),
        );
      } catch (err: any) {
        queue.log('error', `[skills] cron "${expr}" skill "${cap.kind}" failed: ${err.message}`);
      }
    }, { timezone: tz });
    skillCronTasks.set(cap.kind, task);
    queue.log('scheduler', `[skills] "${cap.kind}" cron registered: ${expr} (tz: ${tz})`);
  }
}

// Keeps the proof that the mixer can read MUSIC_LIBRARY_PATH current. Asks
// nothing on a station without the mount. Never throws.
export async function libraryMountTick() {
  await proveLibraryMount().catch((err: Error) => queue.log('error', `Library mount check failed: ${err.message}`));
}

// The coast was built from local paths the mixer may no longer open: left alone
// it stays dead until the next hourly refresh, and it is the leg that carries the
// music when dj_queue has nothing. Rebuilding it now writes streams.
onLibraryMountLost(() => {
  queue.log('scheduler', 'Library mount: the mixer can no longer read it, so tracks stream; rebuilding the fallback playlist');
  void refreshAutoPlaylist({ automatic: true }).catch((err: Error) =>
    queue.log('error', `Fallback refresh after losing the library mount failed: ${err.message}`));
});

// Keeps Navidrome's "Report Real Path" on for SUB/WAVE's own player rows when
// the operator opted in (musicSource.reportRealPath). On a timer, not once: a
// new client or user agent gets a fresh row with the flag off. Never throws.
export async function realPathTick() {
  if (!realPathOptedIn()) return;
  try {
    await autoEnableRealPath(line => queue.log('scheduler', line));
  } catch (err) {
    queue.log('error', `Report Real Path check failed: ${err.message}`);
  }
}

// Takeover janitor. resolveActiveShow already ignores an expired override, so
// correctness never depends on this tick — it is promptness and hygiene only.
async function overrideJanitor() {
  try {
    const ov = settings.get()?.scheduleOverride;
    if (!ov || Date.now() < ov.expiresAt) return;
    await settings.update({ scheduleOverride: null });
    queue.log('scheduler', '[takeover] override expired — back to the weekly schedule');
    await rollSessionNow({ reason: 'takeover expired' });
  } catch (err) {
    queue.log('error', `Takeover janitor failed: ${err.message}`);
  }
}

// The same hygiene for a steer that has run out: activeSteer() already ignores it.
export async function steerJanitor() {
  try {
    // In turn with Start and Clear, so it never clears a steer saved meanwhile.
    await serialSteer(async () => {
      const steer = settings.get()?.steer;
      const live = settings.activeSteer();
      // Opening tracks still waiting go with their steer, including one that ran
      // out while the controller was down (the load path drops it, not its tracks).
      await queue.removeOrphanSteerQueued(live ? String(live.startedAt) : null);
      if (!steer || live) return;
      await settings.update({ steer: null });
      queue.log('scheduler', '[steer] ended');
    });
  } catch (err) {
    queue.log('error', `Steer janitor failed: ${err.message}`);
  }
}

let autoPlaylistRefreshTask: ScheduledTask | null = null;

// (Re)registers the periodic coast refresh. destroy(), not stop(), for the
// reason syncSkillCrons gives. Returns the expression now in force.
function scheduleAutoPlaylistRefresh(): string {
  const expr = autoPlaylistRefreshCron(config.show.autoQueueRefreshMinutes, stationHourStartProcessMinute());
  autoPlaylistRefreshTask?.destroy();
  autoPlaylistRefreshTask = cron.schedule(expr, async () => {
    try {
      if (!await autoPlaylistRefresh.refreshScheduled()) {
        queue.log('scheduler', 'Auto-playlist periodic refresh skipped — a fallback build is already active');
      }
    } catch (err) {
      queue.log('error', `Periodic playlist failed: ${err.message}`);
    }
  });
  return expr;
}

export function startScheduler() {
  refreshAutoPlaylist({ automatic: true }).catch(err => queue.log('error', `Initial playlist failed: ${err.message}`));

  // Catch up on shows already booked before the controller started. The same
  // occurrence lock coalesces this with a schedule save or a live preparation.
  void prepareUpcomingGeneratedShows().then(count => {
    queue.log('scheduler', `[shows] startup preparation checked ${count} upcoming generated occurrence(s)`);
  }).catch(err => queue.log('error', `[shows] startup generated-show preparation failed: ${err.message}`));

  // The tick's baseline: the hour and show the station booted into. Seeded
  // here, not by the first tick, so a boot just before :00 still rolls at it
  // and a boot mid-hour does not roll for the hour it found.
  markRolledPosition();

  // Off the station's :00, which a zone change can move between process :00,
  // :15, :30 and :45, so the task is re-registered when the zone changes.
  let refreshCron = scheduleAutoPlaylistRefresh();
  onStationTimezoneChange(() => {
    const next = scheduleAutoPlaylistRefresh();
    if (next !== refreshCron) queue.log('scheduler', `Auto-playlist refresh moved off the station's :00: ${next}`);
    refreshCron = next;
  });

  // Every spoken segment the station produces on its own, plus the
  // unconditional station-hour session roll: one tick over one slot table (#1500).
  cron.schedule('* * * * *', talkTick);

  cron.schedule('*/5 * * * *', overrideJanitor);
  cron.schedule('*/5 * * * *', steerJanitor);
  cron.schedule('2 * * * *', cleanup, { noOverlap: true });
  cron.schedule('17 4 * * *', nightlyDoctor);

  // Hourly so a station only up part of the day still gets its daily snapshot;
  // the elapsed-time cadence lives in backup/pure.ts. :23 keeps it off the :02
  // cleanup and the */5 janitor. Off by default.
  cron.schedule('23 * * * *', scheduledBackupTick);
  // :41 keeps it off the :02 cleanup and the :23 backup. The boot pass waits a
  // minute so the controller's own first Subsonic calls have created its rows.
  cron.schedule('41 * * * *', realPathTick);
  setTimeout(() => { void realPathTick(); }, 60_000).unref();
  // Every minute, since a restart this controller didn't make can change the
  // mounts: until the next proof a stale one is the only thing that isn't safe.
  cron.schedule('* * * * *', libraryMountTick);
  void libraryMountTick();

  // Off by default; a daily pass because orphans accrue with library churn,
  // and one hour of quarantine skew costs nothing at this cadence.
  cron.schedule('47 4 * * *', stemOrphanPurgeTick, { noOverlap: true });

  // Scheduled tagging (#2282), off by default. Every five minutes at :04, :09 …
  // :59, clear of the */5 janitors, the :02 cleanup, :23 backup, :41 real-path
  // tick and the 04:17 / 04:47 nightly jobs; the policy starts the day's run on
  // the first tick at or after the set time (broadcast/tag-schedule.ts).
  // The daily original-year lookups (#2681) take their turn after it, so a tag
  // run due on the same tick gets the slot first (broadcast/year-job.ts).
  cron.schedule('4-59/5 * * * *', async () => {
    await scheduledTagTick();
    await yearJobTick();
  }, { noOverlap: true });

  syncSkillCrons();
  syncGeneratedShowPreparationTask();
  // Each task bakes the zone in at registration, so a live timezone change has
  // to re-register them. Subscribing at the source covers every writer.
  onStationTimezoneChange(() => {
    queue.log('scheduler', '[scheduler] station timezone changed — re-registering local-time tasks');
    syncSkillCrons();
    syncGeneratedShowPreparationTask();
  });

  queue.log('scheduler', `Scheduler started · auto-playlist: ${refreshCron} · cleanup: 2 * * * * · generated shows: 0 5 * * * (${getStationTimezone()}) · skills: ${skillCatalog().map((s: any) => s.name).join(', ')}`);
}
