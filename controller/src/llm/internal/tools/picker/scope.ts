// Pass one PickerScope from pickViaSelectionRoute to every tool. Field-by-field handoffs
// previously dropped vocalLock silently (#1300 FR 13); add constraints to this shape.

import * as library from '../../../../music/library.js';
import * as embeddings from '../../../../music/embeddings.js';
import { filterPickerCandidates, trackKey } from '../../../../music/recency.js';
import { applyStrictLocks, type VocalMode } from '../../../../music/show-filter.js';
import { withoutExplicit } from '../../../../music/explicit-policy.js';
import { chooseSyncedFirst, fitsTempoWindow, withinTempoWindow, type TempoWindow } from '../../../../music/hot-mix-policy.js';
import { chooseOnHotMix, type HotMixFacts } from '../../../../music/hot-mix-facts.js';
import { PHRASE_READY_FLAG, preferPhraseReady } from '../../../../music/phrase-ready-policy.js';
import { applyKnownTrackCeiling } from '../../../../music/track-duration.js';
import { applyTrackFloor } from '../../../../music/track-floor.js';
import { freshnessBiasedOrder } from '../../../../music/airing.js';
import { leanBpmOf, leanTowardsTempo } from '../../../../music/tempo-lean.js';
import { SEED_NOT_A_PICK_CLAUSE } from '../../../../util/pick-seed.js';
import { selectionFlows } from '../../../../music/sub-flow-selection.js';
import { slim } from './slim.js';
import { intersectEpisodeSource, type ArtistEpisodeSource } from '../../../../music/episode-source.js';

export interface PickerScope {
  automaticFlows: boolean;
  flowUnavailable: boolean;
  flowStartMs: number | null;
  flowMaxTrackSec: number | null;
  flowAllowAboveMax: boolean;
  flowAvoidArtistRoots: Set<string>;
  flowRecentAlbums: Set<string>;
  // Resolved once through the cached OpenSubsonic extension probe. False on
  // requests and unsupported servers, so no discovery pass hits a dead tool.
  sonicSimilarity: boolean;
  episodeSource: ArtistEpisodeSource | null;
  recentIds: Set<string>;
  // lowercased "title|artist" — backfilled entries lack ids
  recentKeys: Set<string>;
  // The request path only: another copy of a recent or queued song, under an id
  // `recentIds` can't hold (queue.requestRepeats). collect() adds the ids it
  // names to `recentIds`, so every reader of that set treats the copy as recent.
  repeatOf: ((song: any) => unknown) | null;
  // Count-based HARD no-repeat set (last N distinct plays), non-relaxable: a
  // track here survives the starvation cascade, so the agent cannot re-pick a
  // just-played song. From show-recency.hardRecentFor: the last N distinct
  // plays, or a full rotation's own airings (#1919); empty on the request path
  // (requests exempt).
  hardRecentIds: Set<string>;
  // lowercased "title|artist" — blocks id-less backfilled plays
  hardRecentKeys: Set<string>;
  // The five show locks below apply only for a strict show (one filtersStrict
  // toggle governs all of them), are any-of lists, and are HARD in collect() —
  // no per-tool never-starve. null/empty = no lock. None is set on the request
  // path: an explicit listener ask wins.
  genreLock: string[] | null;
  // Unknown-year tracks drop (#929).
  eraLock: { fromYear?: number | null; toYear?: number | null }[] | null;
  moodLock: string[] | null;
  // Analysed bands; unknowns drop.
  energyLock: string[] | null;
  vocalLock: VocalMode | null;
  // Minimum track length in seconds (#1573), show floor else station default,
  // resolved by settings.effectiveMinTrackSec. NOT gated on filtersStrict — it
  // is the twin of the max-track-length cap, which no show opts into either.
  // HARD here; the pool picker never-starves on the same floor behind it.
  // null = no floor, and not set on the request path.
  minTrackSec: number | null;
  maxTrackSec: number | null;
  // A clean show: tracks tagged explicit drop from every tool's results (music/
  // explicit-policy.ts). NOT gated on filtersStrict, and the one show rule the
  // request path keeps, because a listener's ask must not air what the operator
  // ruled out. HARD here, like the excluded playlists.
  excludeExplicit: boolean;
  // DJ Hot Mix (music/hot-mix-policy.ts): the tempo window this pick may draw
  // from, around the show curve's tempo where it airs or the track it follows.
  // HARD in every tool's results, unknown tempos included, with the curve's
  // target offered first; the pool picker behind the agent keeps the nearest
  // tempos instead of starving. NOT gated on filtersStrict, and not set on the
  // request path. null = not a Hot Mix pick.
  tempoWindow?: TempoWindow | null;
  // A Hot Mix show's phrase-ready preference (music/phrase-ready-policy.ts):
  // the show's phraseBars while hotMix.preferPhraseReady is on, else null. A
  // PREFERENCE in every tool's results: tracks a phrase mix can place come
  // first and carry `phrase_ready`, nothing is dropped. null = off, and not
  // set on the request path.
  phraseReadyBars?: number | null;
  // Union of a strict playlist-anchored show's pinned Navidrome playlists; every
  // tool's candidates are intersected with it, HARD with no never-starve to
  // off-playlist, because a playlist is an exact set and showPlaylistTracks is
  // the guaranteed in-set source. null = no lock; not set on the request path.
  playlistLock: Set<string> | null;
  // The show's playlist union tracks; registers the showPlaylistTracks tool. Set
  // in BOTH strict (with playlistLock) and soft (prompt preference only) modes.
  playlistTracks: any[] | null;
  // A strict-filter show's whole eligible catalogue (music/show-recency.ts
  // strictShowLibraryPool), before recency. Registers showPoolTracks when it is
  // small enough to hand over whole. null when the show is not strict, or when
  // a strict playlist or a prepared episode already names the source; not set
  // on the request path.
  showPool: any[] | null;
  // Configured pins, including an unresolved playlist anchor.
  hasPlaylistAnchor: boolean;
  hasPinnedMoods: boolean;
  // Ids from the show's excluded playlists, dropped from every tool's results so
  // the agent never sees a blocklisted track. null = no exclusions.
  excludedIds: Set<string> | null;
  // Tracks listeners liked recently (likes.djFavourites — the likes.influenceDj
  // opt-in, windowed and capped by likes.windowDays/maxTracks); registers the
  // listenerFavourites tool. A preference source, never a lock: the tracks still
  // pass every lock and recency guard in collect(). null on the request path,
  // where the listener's own ask is the only steer.
  listenerFavourites: Array<{ track: any; count: number }> | null;
  // The active sonic journey's waypoint vector. When present the
  // tracksTowardJourney tool is registered closing over it, so the agent sees
  // only the tracks near it.
  audioWaypoint: number[] | null;
  // The tempo of the track this pick follows, set only while New Style Stem
  // Blend runs: every shuffled source then leans towards it (music/tempo-lean.ts).
  // A preference, never a lock. null = no lean; not set on the request path.
  tempoAnchorBpm: number | null;
  // Request path only: registers identifyRequestedTrack. No-op unless a
  // web-search provider is ready. Never set on the per-track picker.
  resolveReferences: boolean;
  // Request-only evidence budget shared by every identifyRequestedTrack tool
  // invocation in one agent run. This prevents a model retry from exceeding
  // the three-search provider budget.
  evidenceSearch?: { limit: number; used: number; seen: Set<string> };
  // Request path only: the listener's cleaned words. searchLibrary looks the
  // recording they name up itself (#2195), so a named track never hangs on how
  // the model worded its query. Data: it picks library rows and reaches no
  // prompt or tool answer. null on every pick path.
  requestText: string | null;
}

// Every field defaults to "no constraint". Spread over a partial so there is
// exactly one place a new field's default lives.
const NO_SCOPE: PickerScope = {
  automaticFlows: false, flowUnavailable: false, flowStartMs: null, flowMaxTrackSec: null, flowAllowAboveMax: false,
  flowAvoidArtistRoots: new Set(), flowRecentAlbums: new Set(),
  sonicSimilarity: false,
  episodeSource: null,
  recentIds: new Set(),
  recentKeys: new Set(),
  repeatOf: null,
  hardRecentIds: new Set(),
  hardRecentKeys: new Set(),
  genreLock: null,
  eraLock: null,
  moodLock: null,
  energyLock: null,
  vocalLock: null,
  minTrackSec: null,
  maxTrackSec: null,
  excludeExplicit: false,
  playlistLock: null,
  playlistTracks: null,
  showPool: null,
  hasPlaylistAnchor: false,
  hasPinnedMoods: false,
  excludedIds: null,
  listenerFavourites: null,
  audioWaypoint: null,
  tempoAnchorBpm: null,
  resolveReferences: false,
  evidenceSearch: undefined,
  requestText: null,
};

export function pickerScope(partial: Partial<PickerScope> = {}): PickerScope {
  return { ...NO_SCOPE, ...partial };
}

// What each tool module is handed: the scope plus the shared machinery — the
// `seen` accumulator, the filter/slim/record pipeline, the empty-result note
// builder, and the index-coverage flags the conditional tools gate on.
type CollectOptions = {
  maxPerArtist?: number;
  // Shared by the calls of one read that comes in parts, so the per-artist cap
  // holds over all of them. Counts accepted tracks only.
  artistCounts?: Map<string, number>;
  order?: 'source';
  // What the listener named: offered though it just played, whatever else the
  // run has shown, so the request path can refuse it by name.
  keepRecent?: boolean;
  preferredEnergy?: string;
  similarity?: { kind: 'audio' | 'text'; reference: string };
};

export interface PickerContext {
  scope: PickerScope;
  // id → slim song across all tool calls; the picker resolves the agent's final
  // id choice against this.
  seen: Map<string, any>;
  // Typed dependency failures observed by tools. The request path uses this
  // to distinguish an evidence miss from a configured provider outage.
  failures: unknown[];
  evidenceSearch: { limit: number; used: number; seen: Set<string> };
  // Async for a Hot Mix pick alone, which reads its tempos in slices; any other
  // answers in the call itself, awaited or not.
  collect(list: any, cap?: number, opts?: CollectOptions): Promise<any[]>;
  // Widen source fetches under strict show locks, before collect's hard filter.
  candidateLimit(limit: number): number;
  emptyResult(matched: number, hint: string): { tracks: any[]; note: string; rule: string };
  seedSimilarity(songId: string, primary: 'audio' | 'text'): Promise<{ tracks: any[]; matched: number; fellBack: boolean }>;
  // Id-level union of the recency sets, pushed INTO KNN queries. The key-based
  // sets can't ride along (vec0 rows carry only ids); collect() catches those
  // post-hoc.
  knnExclude: Set<string>;
  stats: { total?: number; withEmbedding?: number; withAudioEmbedding?: number; [k: string]: any };
  hasTextEmbeddings: boolean;
  hasAudioEmbeddings: boolean;
  hasEmbeddingProvider: boolean;
  // True when most of the text index is label-only vectors, i.e. "semantic
  // similarity" is really artist-string proximity. The text-similarity tools
  // adjust their descriptions accordingly.
  textIndexDegraded: boolean;
}

// The context as built. `collect` and `seedSimilarity` answer in the call
// itself outside a Hot Mix pick, so a caller that knows its scope reads them
// directly; a tool sees the PickerContext type, and awaits.
export type BuiltPickerContext = Omit<PickerContext, 'collect' | 'seedSimilarity'> & {
  collect(list: any, cap?: number, opts?: CollectOptions): any;
  seedSimilarity(songId: string, primary: 'audio' | 'text'): any;
};

export function buildPickerContext(scope: PickerScope): BuiltPickerContext {
  const {
    recentIds, recentKeys, hardRecentIds, hardRecentKeys,
    genreLock, eraLock, moodLock, energyLock, vocalLock,
    minTrackSec, maxTrackSec, excludeExplicit, tempoWindow, playlistLock, excludedIds,
  } = scope;

  const seen = new Map<string, any>();
  // The ids in `seen` a Hot Mix seam can match the bars of.
  const syncedSeen = new Set<string>();
  const failures: unknown[] = [];
  const evidenceSearch = scope.evidenceSearch || { limit: 3, used: 0, seen: new Set<string>() };
  // Read from `seen` itself, not counted in collect(): a caller may merge
  // another registry's candidates into this map (dj-agent's genre steer).
  const holdsFresh = () => {
    for (const [id, song] of seen) {
      if (!recentIds.has(id) && !(song?.title && recentKeys.has(trackKey(song)))) return true;
    }
    return false;
  };

  // #1655: only ~7% of the reported library passed instrumental + low energy.
  // A bounded 5x fetch gives the hard filters more neighbours to work with,
  // without increasing the model's cap or adding retries.
  // Unlocked runs, and request runs outside a clean show, retain their historical
  // source sizes.
  const hasDiscoveryLock = !!(genreLock?.length || eraLock?.length || moodLock?.length || energyLock?.length || vocalLock || excludeExplicit || tempoWindow || playlistLock);
  const candidateLimit = (limit: number) => hasDiscoveryLock ? limit * 5 : limit;

  // Pushed into every KNN query so a heavily-aired cluster answers with its next
  // neighbours out instead of thinning toward empty.
  const knnExclude: Set<string> = new Set([...recentIds, ...hardRecentIds]);

  // Filter recents, slim, and record into `seen` so the picker can resolve the
  // agent's final id choice to a full track. Drops recently-played tracks (by
  // id/key) and tracks already surfaced this pick; artists are NOT filtered (see
  // the buildPickerTools note in index.ts). cap=8 keeps per-tool input tokens
  // down; `seen` still accumulates across the whole loop.
  //
  // `maxPerArtist` (default 3) is a CAP, deliberately not an artist-recency strip
  // (#618 — a strip gutted the similarity tools to ~1 survivor on niche
  // catalogues): one artist just can't fill all 8 slots, which is what a
  // label-only embedding index does on a keyless install. The two single-artist
  // tools (topSongsByArtist, recentByArtist) opt out. A strict PLAYLIST show opts
  // out wholesale — playlistLock has already intersected the pool with the
  // operator's pinned set, and a single-artist playlist is the point of pinning.
  const collect = (list: any, cap = 8, opts: CollectOptions = {}): any[] | Promise<any[]> => {
    // Strict show: filter BEFORE recency + cap, so the 8 the agent sees are
    // genre-/era-/mood-/energy-pure. Each lock is HARD (starve:true) — a tool
    // with no match contributes nothing and emptyResult steers the model
    // elsewhere. Dead-air is guarded at wider scopes: a run with zero candidates
    // falls to the pool picker, and behind that the auto.m3u coast. The locks are
    // pre-resolved and coverage-gated in pickViaSelectionRoute, so an un-analysed library
    // can't starve every tool for the whole show.
    //
    // Ordering is a freshness-biased shuffle (music/airing.ts): a KNN tool's
    // top-60 must not reach the model in similarity order, or the cap of 8 pins
    // the same neighbours every pick. Randomness stays dominant; with no play
    // history this is a plain shuffle. recentByArtist keeps source order so
    // its newest eligible releases survive the cap.
    const items: any[] = Array.isArray(list) ? list : [];
    const source = selectionFlows(intersectEpisodeSource(items, scope.episodeSource), scope);
    const ordered = opts.order === 'source' ? source : freshnessBiasedOrder(source, library.lastAiredInfo(), Date.now());
    let pool = applyStrictLocks(withoutExplicit(ordered, excludeExplicit), {
      genres: genreLock, eras: eraLock, moods: moodLock, energies: energyLock, vocals: vocalLock,
    }, { starve: true });
    // Minimum track length (#1573): hard, and BEFORE the playlist lock, so a
    // pinned playlist's own 40-second interlude drops too — the floor is about
    // what the station will AIR, not which source a track came from.
    pool = pool.filter(track => track.subFlow || (applyKnownTrackCeiling([track], maxTrackSec).length && applyTrackFloor([track], minTrackSec, { starve: true }).length));
    if (playlistLock) pool = pool.filter((s: any) => s?.id && playlistLock.has(s.id));
    // Blocklisted playlists drop AFTER the playlist lock, so exclusion overrides
    // the anchor. No never-starve: a show that excludes its whole pool leaves
    // `seen` empty and the LLM pick is skipped, with the auto.m3u coast behind it.
    if (excludedIds) pool = pool.filter((s: any) => s?.id && !excludedIds.has(s.id));
    if (scope.repeatOf) {
      for (const s of pool) if (s?.id && !recentIds.has(s.id) && scope.repeatOf(s)) recentIds.add(s.id);
    }
    // The caller's running artist count, as the last choice left it. A Hot Mix
    // choice may run more than once, so it counts on a copy until it stands.
    let artistCounts = opts.artistCounts;
    const choose = (facts: HotMixFacts | null) => {
      let list = pool;
      // Hot Mix: hard, after every other lock so the window judges only what could
      // air. Its own order (the curve's target first) comes before the energy
      // preference below, which reorders within it. Each tempo is the Hot Mix
      // resolver's (library.mixTempoFor): a head estimate is unknown here, so out.
      if (tempoWindow) list = withinTempoWindow(list, tempoWindow, facts!.tempoOf);
      // The Stem Blend lean, after every filter above, so it only reorders what the
      // show allows, and before the energy preference, which still leads. A
      // source-ordered list is an answer, not a draw. Never on a Hot Mix show: its
      // window above already set the order.
      if (!tempoWindow && opts.order !== 'source') {
        list = leanTowardsTempo(list, scope.tempoAnchorBpm, song => leanBpmOf(song, 'head'),
          library.lastAiredInfo(), Date.now());
      }
      // A mood's energy request is a preference: matches first, then the same
      // mood fills remaining slots. Explicit locks above still exclude bands.
      // One collector preserves the per-artist cap across both groups.
      if (opts.preferredEnergy) {
        const matches = (s: any) => (s.energy ?? library.get(s.id)?.energy) === opts.preferredEnergy;
        list = [...list.filter(matches), ...list.filter(s => !matches(s))];
      }
      // Hot Mix's phrase-ready preference, last, so it outranks the orders above
      // and keeps each within its tier; before the cap, so the tracks a phrase
      // mix can place survive it.
      if (scope.phraseReadyBars != null) list = preferPhraseReady(list, facts!.tierOf);
      const rules = {
        recentIds,
        recentKeys,
        hardRecentIds,
        hardRecentKeys,
        // Read here, after the Hot Mix facts: a tool running beside this one may
        // have shown a track meanwhile.
        seenIds: new Set(seen.keys()),
        // Relax track recency for the list, not per source (#2320): once `seen`
        // holds a fresh candidate, a source left with only just-played tracks
        // contributes nothing rather than letting them in beside it.
        allowTrackRelaxation: opts.keepRecent || !holdsFresh(),
        maxPerArtist: scope.episodeSource ? Infinity : opts.maxPerArtist ?? (playlistLock ? Infinity : 3),
        cap,
      };
      const pick = (from: any[], relax = rules.allowTrackRelaxation) => {
        if (facts && opts.artistCounts) artistCounts = new Map(opts.artistCounts);
        return filterPickerCandidates(from, { ...rules, allowTrackRelaxation: relax, ...(artistCounts ? { artistCounts } : {}) });
      };
      if (!tempoWindow) return pick(list);
      return chooseSyncedFirst(list, facts!.syncedOf, from => pick(from, false), from => pick(from), syncedSeen.size > 0);
    };
    const record = (accepted: any[], facts: HotMixFacts | null) => {
      if (opts.artistCounts && artistCounts && artistCounts !== opts.artistCounts) {
        for (const [artist, count] of artistCounts) opts.artistCounts.set(artist, count);
      }
      const out: any[] = [];
      for (const s of accepted) {
        const score = s._similarity;
        const similarity = opts.similarity && typeof score === 'number' && Number.isFinite(score)
          && score >= -1 && score <= 1
          ? { ...opts.similarity, score: Math.round(score * 10000) / 10000 } : null;
        const slimmed: Record<string, unknown> = slim({ ...s, ...(similarity ? { similarity } : {}) }, { hotMix: !!tempoWindow });
        if (scope.phraseReadyBars != null && facts!.tierOf(s) === 0) slimmed[PHRASE_READY_FLAG] = true;
        seen.set(s.id, slimmed);
        if (tempoWindow && facts!.syncedOf(s)) syncedSeen.add(s.id);
        out.push(slimmed);
      }
      return out;
    };
    if (!tempoWindow && scope.phraseReadyBars == null) return record(choose(null), null);
    // Still changing after every read: the window stays hard.
    return chooseOnHotMix(pool, { tempo: !!tempoWindow, bars: scope.phraseReadyBars ?? null, within: tempoWindow }, choose, list => list,
      (accepted, current, facts) => record(current || !tempoWindow
        ? accepted : accepted.filter(t => fitsTempoWindow(library.mixTempoFor(t), tempoWindow)), facts));
  };

  // On an empty tool result, say WHY and what to try next: a bare [] draws a
  // fabricated id. `matched` is the pre-recency-filter count, so the note can
  // distinguish "nothing matches" from "matches exist but were all filtered" —
  // opposite next moves. A strict lock is anything that can drop a candidate the
  // source DID return, so all of them count here, not just recency.
  const hasStrictLock = !!(genreLock?.length || eraLock?.length || moodLock?.length || energyLock?.length || vocalLock || playlistLock || excludedIds || minTrackSec || maxTrackSec || excludeExplicit || tempoWindow);
  // The seed clause rides here as well as on the schema field (#1247): this is
  // the message in context at the moment the model fails, and "never invent a
  // song id" is satisfied by echoing the on-air seed. Wording from
  // util/pick-seed.ts.
  const emptyResult = (matched: number, hint: string) => ({
    tracks: [] as any[],
    note: matched > 0
      ? `${matched} matching track(s) exist but were all played recently, already shown this pick${hasStrictLock ? `, or outside this show's strict filters${tempoWindow ? ' or its Hot Mix tempo window' : ''}` : ''} — ${hint}`
      : hint,
    rule: `Never invent a song id — only ids returned by a tool are valid picks. ${SEED_NOT_A_PICK_CLAUSE}`,
  });

  // Index counts snapshotted once at tool-build time; pickViaSelectionRoute awaits
  // library.load() first, so stats() never returns its empty-sentinel zeros
  // here. Tools whose backing index is empty are conditionally registered —
  // offering a dead tool spends the discovery call on a guaranteed-empty result.
  // pickStats(), not the dashboard's stats(): this runs on every pick (#1723).
  const stats = library.pickStats();
  const hasTextEmbeddings = (stats.withEmbedding ?? 0) > 0;
  const hasAudioEmbeddings = (stats.withAudioEmbedding ?? 0) > 0;
  const hasEmbeddingProvider = embeddings.isAvailable();
  // Same 50% threshold the coverage UI calls similarityThin.
  const labelShare = library.labelOnlyShare();
  const textIndexDegraded = labelShare != null && labelShare > 0.5;

  // Seed-similarity with a cross-index rescue (#1247). An empty seed tool corners
  // a forced-tool provider — it gets one discovery call, and the only well-formed
  // id left in context is the on-air seed. Index registration keys on whether an
  // index holds ANY vectors, never on whether it covers THIS seed, and coverage
  // is routinely partial, so answer from the other index and say so.
  //
  // Gated on the primary returning NOTHING AT ALL (no vector for the seed). A
  // primary that matched but was filtered by recency keeps emptyResult, whose
  // note steers correctly and describes a different situation.
  const seedSimilarity = (songId: string, primary: 'audio' | 'text') => {
    const after = <T,>(rows: any[] | Promise<any[]>, then: (tracks: any[]) => T) => (rows instanceof Promise ? rows.then(then) : then(rows));
    const K = candidateLimit(60);
    const seed = library.get(songId);
    const reference = seed?.title
      ? `seed track: “${seed.title}”${seed.artist ? ` by ${seed.artist}` : ''}` : 'discovery seed';
    const audioFirst = primary === 'audio';
    const lookup = (which: 'audio' | 'text') =>
      which === 'audio'
        ? library.tracksLikeThisAudio(songId, K, { excludeIds: knnExclude })
        : library.tracksLikeThis(songId, K, { excludeIds: knnExclude });
    const list = lookup(primary);
    if (list.length) return after(collect(list, 8, { similarity: { kind: primary, reference } }), tracks => ({ tracks, matched: list.length, fellBack: false }));
    const nothing = { tracks: [] as any[], matched: 0, fellBack: false };
    const other = audioFirst ? 'text' : 'audio';
    const otherIndexed = audioFirst ? hasTextEmbeddings : hasAudioEmbeddings;
    if (otherIndexed) {
      const alt = lookup(other);
      if (alt.length) {
        // Only report the rescue if something SURVIVED the recency/lock filters.
        // A raw alt count with empty tracks would render emptyResult's matched>0
        // note about an index the model never asked, glued to a "no embedding
        // yet" hint about the one it did. Falling through to 0 keeps it coherent.
        return after(collect(alt, 8, { similarity: { kind: other, reference } }), rescued =>
          (rescued.length ? { tracks: rescued, matched: alt.length, fellBack: true } : nothing));
      }
    }
    return nothing;
  };

  return { scope, seen, failures, evidenceSearch, collect, candidateLimit, emptyResult, seedSimilarity, knnExclude, stats, hasTextEmbeddings, hasAudioEmbeddings, hasEmbeddingProvider, textIndexDegraded };
}
