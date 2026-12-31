// Build the fallback pool from injected sources. Apply recency and dedup by both ID and
// title/artist key, then per-source artist caps. #874.

import { aboveKnownTrackCeiling } from '../music/track-duration.js';
import { artistKey, trackKey } from '../music/recency.js';

export interface PoolBuilderOpts {
  recentIds: Set<string>;
  recentKeys: Set<string>;   // lowercased `title|artist` of recent plays
  targetPool: number;        // stop accepting once the pool reaches this size
  selectionMaxSec?: number | null;
  maxPerArtist: number;      // cap any one artist's share of the pool
}

export interface TakeOpts {
  // On an empty first pass, retry ignoring recency. Dedicated show sources
  // only: scheduler's strict end-filters never-starve on an empty in-filter
  // set, so a narrow pinned playlist inside the recency window would coast
  // entirely off-playlist. Dedup and the artist cap still apply on the retry.
  neverStarve?: boolean;
  // Skip the recency window for THIS source: one that carries its own (a full
  // playlist rotation's longest-waiting order, #1919). Re-filtered by the
  // station's trackHours, a 109-track rotation came out as a 2-track loop.
  ignoreRecency?: boolean;
  // Lift the artist cap for THIS source only — a strict-playlist show pinned an
  // exact set, so a single-artist playlist is the point. Scoped per take()
  // because the other sources still run on such a show, and an uncapped
  // off-playlist source would fill the pool with tracks the end-filter drops.
  maxPerArtist?: number;
}

export interface PoolBuilder {
  pool: any[];                          // accumulated candidates (with `_source`)
  fromSource: Record<string, number>;   // per-source accepted counts (for logging)
  // Pull up to `cap` fresh candidates from `items` under label `label`, applying
  // the recency / dedup / artist-cap guards. Mutates `pool` and `fromSource`.
  take: (label: string, items: any[], cap: number, opts?: TakeOpts) => void;
}

export function createPoolBuilder(opts: PoolBuilderOpts): PoolBuilder {
  const { recentIds, recentKeys, targetPool, maxPerArtist } = opts;
  const pool: any[] = [];
  const fromSource: Record<string, number> = {};
  const artistInPool = new Map<string, number>();
  const poolIds = new Set<string>();
  const poolKeys = new Set<string>();

  const pull = (label: string, items: any[], cap: number, ignoreRecency: boolean, artistCap: number): number => {
    let n = 0;
    for (const t of items) {
      if (n >= cap || pool.length >= targetPool) break;
      if (!t?.id || aboveKnownTrackCeiling(t, opts.selectionMaxSec)) continue;
      // Key only when the song has a title (mirrors queue.recentlyPlayed) so a
      // title-less row can't collapse an artist's whole catalogue.
      const tk = t.title ? trackKey(t) : '';
      if (!ignoreRecency && (recentIds.has(t.id) || (tk && recentKeys.has(tk)))) continue;
      if (poolIds.has(t.id) || (tk && poolKeys.has(tk))) continue;
      const ak = artistKey(t);
      if (ak && (artistInPool.get(ak) || 0) >= artistCap) continue;
      pool.push({ ...t, _source: label });
      poolIds.add(t.id);
      if (tk) poolKeys.add(tk);
      fromSource[label] = (fromSource[label] || 0) + 1;
      if (ak) artistInPool.set(ak, (artistInPool.get(ak) || 0) + 1);
      n++;
    }
    return n;
  };

  const take = (label: string, items: any[], cap: number, takeOpts: TakeOpts = {}) => {
    const artistCap = takeOpts.maxPerArtist ?? maxPerArtist;
    const n = pull(label, items, cap, !!takeOpts.ignoreRecency, artistCap);
    if (n === 0 && takeOpts.neverStarve && !takeOpts.ignoreRecency) pull(label, items, cap, true, artistCap);
  };

  return { pool, fromSource, take };
}
