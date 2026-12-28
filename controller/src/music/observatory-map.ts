// The Observatory's map, built once per library rather than once per read.
//
// Reading, packing and serialising every tagged row is a few hundred
// milliseconds of the event loop at 20k tracks, and the answer is megabytes. A
// station on air used to pay for it on every visit and every refresh, because
// each airing changed the play counts inside it. The rows are kept apart from
// that history now (routes/library/observatory.ts), so:
//
// - the built answer is held and reused while mapToken() stands still;
// - `rev` is a digest of the content, so a write that changed nothing the map
//   shows, or a restart, still answers a browser's copy with a 304.
//
// Held for as long as a page is reading it (an open one asks every five
// minutes), then let go: at the hard ceiling the answer is about 100 MB.

import { createHash } from 'node:crypto';
import * as db from './library-db.js';
import * as library from './library.js';
import * as subsonic from './subsonic.js';
import { packMapRows } from './observatory-payload.js';

const HOLD_MS = 10 * 60_000;
// Two sizes at once: a second browser may ask for another MAP SIZE.
const HOLD_SIZES = 2;

export interface ObservatoryMap {
  rev: string;
  json: string;
  /** What the history read needs of each row, in the map's order. */
  rows: Array<{ id: string; title: string | null; artist: string | null }>;
}

interface Held extends ObservatoryMap {
  token: string;
  timer: ReturnType<typeof setTimeout>;
}
const held = new Map<number, Held>();

function hold(max: number, map: ObservatoryMap, token: string): ObservatoryMap {
  const old = held.get(max);
  if (old) clearTimeout(old.timer);
  held.delete(max);
  const timer = setTimeout(() => held.delete(max), HOLD_MS);
  timer.unref();
  held.set(max, { ...map, token, timer });
  for (const [size, entry] of held) {
    if (held.size <= HOLD_SIZES) break;
    clearTimeout(entry.timer);
    held.delete(size);
  }
  return map;
}

export function heldMap(max: number): ObservatoryMap | null {
  return held.get(max) ?? null;
}

export function observatoryMap(max: number, limits: { defaultMax: number; hardMax: number }): ObservatoryMap {
  const token = db.mapToken();
  const have = held.get(max);
  if (have && have.token === token) return hold(max, have, token);

  // `fresh`: a value held from before a write would be kept under the token after it.
  const stats = library.stats({ fresh: true });
  const sampled = stats.total > max;
  const rows = (sampled ? db.allTaggedSampled(max, stats.total) : db.allTagged())
    .filter((t) => !subsonic.isStationArchive(t))
    .slice(0, max);
  const body = JSON.stringify({
    packed: packMapRows(rows),
    truncated: sampled,
    sampled,
    max,
    ...limits,
    stats: {
      total: stats.total,
      distinctArtists: stats.distinctArtists,
      byMood: stats.byMood,
      byEnergy: stats.byEnergy,
      byGenre: stats.byGenre,
      bySource: stats.bySource,
      withEmbedding: stats.withEmbedding,
      withAudioEmbedding: stats.withAudioEmbedding,
      updatedAt: stats.updatedAt,
    },
  });
  const rev = createHash('sha256').update(body).digest('base64url').slice(0, 16);
  return hold(max, {
    rev,
    json: `{"rev":"${rev}",${body.slice(1)}`,
    rows: rows.map(({ id, title, artist }) => ({ id, title, artist })),
  }, token);
}
