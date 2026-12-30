// What could follow the end of the queue: the DJ's own shortlist, for an
// operator choosing by hand (GET /dj/next-tracks, the Studio's NEXT UP).
//
// It asks the question a Track Shortlist pick asks, through the same scope and
// source plan, so a suggestion passes the show, recency and never-play guards
// a pick passes. It is a read, and must change nothing the next pick sees:
//
//  - No model call. The searches a model prepares for a live Shortlist
//    (shortlist-search-preparation.ts) are left empty.
//  - No episode preparation, booth line or used-up warning (livePickerScope's
//    `readOnly`).
//  - A DJ-mode run is not advanced, so its target isn't known here: the tail
//    track's own tempo and ending key are the target.
//  - No candidate is charged an "offered" penalty, and none is read either.
//    The rows carry their fit, so the order has to be the fit's.
//
// The album cooldown and one-row-per-recording are applied here because a pick
// applies the first after its model has chosen and never needs the second.
//
// The sources shuffle, so asking twice answers differently. One answer is kept
// for each tail track and show, shared by every caller, and each read checks
// its rows again against the queue and the never-play list.
import * as settings from '../settings.js';
import * as library from '../music/library.js';
import * as subsonic from '../music/subsonic.js';
import { getFullContext } from '../context.js';
import { SHORTLIST_PASSES_DEFAULT } from '../schemas/settings.js';
import { albumKeyFor } from '../music/album-facts.js';
import { unairedFlag } from '../music/airing.js';
import { mixScorer, whyOf, type Fit, type MixScore } from '../music/mix-fit.js';
import { seamKeys } from '../music/mix.js';
import { hotMixOf, hotMixRankTarget } from '../music/hot-mix-policy.js';
import { nextTrackReasons, whyLine, type NextTrackReason } from '../music/next-track-reasons.js';
import { RecordingSet } from '../music/recording-dedupe.js';
import { artistRootKey, type CandidateLike } from '../music/recency.js';
import { buildShortlist, type ShortlistCandidate } from '../music/shortlist.js';
import { CandidateOffers } from '../music/shortlist-offers.js';
import { onFreshAlbum } from './dj-agent/album-guard.js';
import { ARTIST_VARIETY_WINDOW } from './dj-agent/artist-guard.js';
import { livePickerScope } from './dj-agent.js';
import { pickShowDate } from './queue/pure.js';
import { showPreparation } from './show-preparation.js';
import type { SessionContext } from './session.js';

export const NEXT_TRACKS_DEFAULT_LIMIT = 3;
export const NEXT_TRACKS_MAX_LIMIT = 12;

const KEEP_MS = 10 * 60_000;
// A short list is as likely a music server that didn't answer as a small
// library, so it is asked again soon.
const KEEP_SHORT_MS = 30_000;
// Someone is waiting: less than a live pick gives a source (10 s each), and one
// limit over the whole build. The show's playlists, its genres and the server's
// features are looked up before any source runs, and each of those waits as
// long as the music server's own timeout (30 s) when it hangs.
const SOURCE_TIMEOUT_MS = 4_000;
const BUILD_TIMEOUT_MS = 8_000;

type AdminRow = ReturnType<typeof library.adminRow>;
export interface NextTrackRow extends AdminRow {
  blockedBy: null;
  /** The Mixes fit, 5 best. null when either track isn't analysed. */
  fit: Fit | null;
  reasons: NextTrackReason[];
  /** The first two reasons, for a client that shows one line. */
  why: string;
}

export interface NextTracksAnswer {
  /**
   * `nothing`: no track to suggest. None passed the guards, the music server
   * didn't answer in time, or it named only tracks the library hasn't read yet.
   * `empty`: nothing on air or queued to follow.
   */
  status: 'ready' | 'nothing' | 'empty';
  after: { id: string; title: string | null; artist: string | null; from: 'queue' | 'on-air' } | null;
  /** When a track queued now would start. null when a length ahead of it is unknown. */
  airsAt: string | null;
  /** The show on air then. */
  show: { id: string; name: string } | null;
  rows: NextTrackRow[];
}

interface Built {
  key: string;
  at: number;
  /** Best first, with the source that found each. */
  found: Array<{ id: string; source: string | null }>;
}

let kept: Built | null = null;
let building: { key: string; work: Promise<Built> } | null = null;

/** Test seam: forget the kept answer. */
export function forgetNextTracks(): void {
  kept = null;
  building = null;
}

const fresh = (built: Built, now: number) =>
  now - built.at < (built.found.length < NEXT_TRACKS_DEFAULT_LIMIT ? KEEP_SHORT_MS : KEEP_MS);

/** What `work` answers, or null once the signal fires. The work is left to finish behind it. */
function orNullAt<T>(signal: AbortSignal, work: Promise<T>): Promise<T | null> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) resolve(null);
    signal.addEventListener('abort', () => resolve(null), { once: true });
    work.then(resolve, reject);
  });
}

async function scopeAfter(queue: any, tail: any, showAt: Date | null) {
  const context = await getFullContext(showAt ?? undefined);
  const { scope, activeShow } = await livePickerScope(queue, { showAt, context, pickAnchor: tail, readOnly: true });
  return { context, scope, activeShow };
}

/** Scores a track as the one after `tail`, with the tempo and keys it was judged
 *  on. `hotMix`: the show has DJ Hot Mix, whose picks go by the measured grids. */
function mixAfter(tail: any, hotMix: boolean) {
  const cur = library.pickAnalysis(tail, library.bpmKeyFor(tail, 'tail'), hotMix);
  const score = mixScorer(cur);
  return (track: any): { bpm: number | null; mix: MixScore | null } => {
    const next = library.pickAnalysis(track, library.bpmKeyFor(track, 'head'), hotMix);
    return { bpm: next.bpm, mix: score?.(next.bpm, seamKeys(cur, next).to) ?? null };
  };
}

async function shortlistAfter(queue: any, tail: any, showAt: Date | null, timeoutMs: number): Promise<Built['found']> {
  const signal = AbortSignal.timeout(timeoutMs);
  const scoped = await orNullAt(signal, scopeAfter(queue, tail, showAt));
  // Without its scope a list can't be held to the show, so there is none.
  if (!scoped) return [];
  const { context, scope, activeShow } = scoped;
  const llm = settings.get().llm;
  const { candidates } = await buildShortlist({
    scope,
    currentTrackId: tail.id,
    currentArtist: tail.artist ?? null,
    discoveryPasses: llm?.shortlistPasses ?? SHORTLIST_PASSES_DEFAULT,
    moods: activeShow?.moods,
    energies: activeShow?.energies,
    genres: activeShow?.genres ?? scope.genreLock,
    eras: activeShow?.eras,
    dominantMood: context.dominantMood,
    recentArtistRoots: queue.neighbourArtistRoots(llm?.artistVarietyWindow ?? ARTIST_VARIETY_WINDOW),
    rotationSeed: Math.floor(Math.random() * 0x100000000),
    // In a DJ Hot Mix show, the tempo a pick aims at there: the curve's, else the
    // tail's measured grid. Any other show, the tail's own analysis.
    transitionTarget: hotMixRankTarget(scope.tempoWindow, library.pickAnalysis(tail, library.bpmKeyFor(tail, 'tail'), !!scope.tempoWindow)),
  }, new CandidateOffers(), { sourceTimeoutMs: SOURCE_TIMEOUT_MS, signal });

  // A track with a key and no tempo still scores on its key in the shortlist's
  // order, but shows no fit, so it goes below every row that shows one.
  const after = mixAfter(tail, !!scope.tempoWindow);
  const cooled = offRecentAlbums(candidates, queue).map(track => ({ track, fits: after(track).mix !== null }));
  const ranked = [...cooled.filter(c => c.fits), ...cooled.filter(c => !c.fits)].map(c => c.track);
  // An episode or a strict playlist may be one artist by design.
  const ordered = scope.episodeSource || scope.playlistLock ? ranked : oneArtistEachFirst(ranked);
  return ordered.map(c => ({ id: c.id, source: c.shortlistSources[0] ?? null }));
}

// Yields when every candidate is off a recent album, as the album guard does.
function offRecentAlbums(candidates: ShortlistCandidate[], queue: any): ShortlistCandidate[] {
  const recent: Set<string> = queue.recentAlbumKeys(Number(settings.get().picker?.albumHours) || 0);
  if (!recent.size) return candidates;
  const off = candidates.filter(c => onFreshAlbum(c, recent, albumKeyFor));
  return off.length ? off : candidates;
}

/** The best track of each artist, then the rest. An untagged track is nobody's second. */
export function oneArtistEachFirst<T extends CandidateLike>(ranked: readonly T[]): T[] {
  const heard = new Set<string>();
  const first: T[] = [];
  const again: T[] = [];
  for (const track of ranked) {
    const artist = artistRootKey(track);
    (artist && heard.has(artist) ? again : first).push(track);
    if (artist) heard.add(artist);
  }
  return [...first, ...again];
}

function foundFor(key: string, work: () => Promise<Built['found']>): Promise<Built> {
  if (kept?.key === key && fresh(kept, Date.now())) return Promise.resolve(kept);
  if (building?.key === key) return building.work;
  const mine = {
    key,
    work: work().then((found) => {
      const built = { key, at: Date.now(), found };
      // A newer tail may have started its own build meanwhile.
      if (building === mine) kept = built;
      return built;
    }).finally(() => { if (building === mine) building = null; }),
  };
  building = mine;
  return mine.work;
}

function rowsFrom(built: Built, tail: any, queue: any, limit: number, hotMix: boolean): NextTrackRow[] {
  const now = Date.now();
  const inQueue: Set<string> = queue.queuedIds();
  const playedSince: Set<string> = queue.recentlyPlayed((now - built.at) / 3_600_000).ids;
  const sourceOf = new Map(built.found.map(f => [f.id, f.source]));
  const after = mixAfter(tail, hotMix);
  const aired = library.lastAiredInfo();

  const list = new RecordingSet<NextTrackRow>();
  // Another copy of a song that is waiting or on air is the same song.
  for (const item of [queue.current, ...queue.upcoming]) if (item?.track) list.claim(item.track);
  const ids = built.found.map(f => f.id).filter(id => !inQueue.has(id) && !playedSince.has(id));
  for (const record of library.servableByIds(ids)) {
    if (subsonic.isStationArchive(record)) continue;
    const { bpm, mix } = after(record);
    const reasons = nextTrackReasons({
      mix: mix && whyOf(mix),
      source: sourceOf.get(record.id) ?? null,
      lastPlayedAtMs: library.trackPlayStatsFor(record)?.lastPlayedAtMs ?? null,
      neverAired: !!unairedFlag(record, aired),
      nowMs: now,
    });
    list.offer({ ...library.adminRow(record), bpm, blockedBy: null, fit: mix?.fit ?? null, reasons, why: whyLine(reasons) });
  }
  return list.rows.slice(0, limit);
}

export async function nextTracks(
  queue: any,
  limit: number = NEXT_TRACKS_DEFAULT_LIMIT,
  { timeoutMs = BUILD_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<NextTracksAnswer> {
  const tail = queue.tailTrack(false);
  if (!tail?.id) return { status: 'empty', after: null, airsAt: null, show: null, rows: [] };
  await library.load();

  const now = Date.now();
  const leadSec: number | null = queue.secondsUntilQueuedTail(false);
  // A pick's own clock, without its stop at the next show change: a pick is
  // made a track or two ahead, but an operator's queue can run past two shows.
  const showAt = pickShowDate(now, leadSec, null);
  const at = showAt ?? new Date(now);
  // The show as picks see it, any steer applied, so an edit to it asks again.
  const show = settings.resolvePickShow(at);
  const episode = showPreparation.read({ context: { at: at.toISOString() } as SessionContext }).music?.identity ?? null;
  const key = JSON.stringify([tail.id, show, episode]);
  const built = await foundFor(key, () => shortlistAfter(queue, tail, showAt, timeoutMs));

  const rows = rowsFrom(built, tail, queue, Math.min(Math.max(limit, 1), NEXT_TRACKS_MAX_LIMIT), hotMixOf(show) !== null);
  return {
    status: rows.length ? 'ready' : 'nothing',
    after: {
      id: tail.id, title: tail.title ?? null, artist: tail.artist ?? null,
      from: queue.upcoming.length ? 'queue' : 'on-air',
    },
    airsAt: leadSec == null ? null : new Date(now + leadSec * 1000).toISOString(),
    show: show?.id ? { id: show.id, name: show.name } : null,
    rows,
  };
}
