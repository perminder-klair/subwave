// Mirroring likes to Navidrome is fire-and-forget (#991). Deleting likes must not unstar
// operator catalogue data; only their own un-heart with no remaining likes may do so.

import express from 'express';
import { queue } from '../broadcast/queue.js';
import * as webhooks from '../broadcast/webhooks.js';
import * as likes from '../broadcast/likes.js';
import { heardPlay } from '../broadcast/heard-play-policy.js';
import * as subsonic from '../music/subsonic.js';
import * as db from '../music/library-db.js';
import * as settings from '../settings.js';
import { likeStatusQuerySchema } from '../schemas/likes.js';
import { requireAdmin } from '../middleware/auth.js';
import { clientIp, LIMITER_MAX_KEYS } from '../middleware/ratelimit.js';
import { BoundedKeyMap } from '../util/bounded-key-map.js';

export const router = express.Router();

// Own limiter, deliberately NOT the /request one: a like must never eat a
// listener's request quota. The store's per-airing dedup is the real ceiling.
const LIKE_COOLDOWN_MS = 2_000;
const LIKE_HOURLY_CAP = 60;
const likeHistory = new BoundedKeyMap<{ last: number; hits: number[] }>({
  maxKeys: LIMITER_MAX_KEYS,
  // `last` is always the newest hit, so it alone says whether the record binds.
  isLive: (rec, now) => now - rec.last < 3_600_000,
});

export function checkLikeLimit(ip: string): { ok: boolean; retryAfter?: number } {
  const now = Date.now();
  const oneHourAgo = now - 3_600_000;
  const rec = likeHistory.get(ip) || { last: 0, hits: [] };
  rec.hits = rec.hits.filter((t) => t > oneHourAgo);
  if (rec.last && now - rec.last < LIKE_COOLDOWN_MS) {
    return { ok: false, retryAfter: Math.ceil((LIKE_COOLDOWN_MS - (now - rec.last)) / 1000) };
  }
  if (rec.hits.length >= LIKE_HOURLY_CAP) {
    return { ok: false, retryAfter: Math.ceil((rec.hits[0] + 3_600_000 - now) / 1000) };
  }
  rec.last = now;
  rec.hits.push(now);
  likeHistory.set(ip, rec, now);
  return { ok: true };
}

// Test seam.
export function likeLimiterKeyCount(): number {
  return likeHistory.size;
}

// `track.like` webhook: fired once per NEW like, after the like is stored,
// fire-and-forget. The track fields are track.play's. An admin body can carry
// any JSON, so every field leaves as a string or null; the store's own default
// title applies. Nothing here identifies a listener (no IP, no listenerKey), and
// nothing here may change the reply: the like is already stored.
const text = (v: unknown): string | null =>
  typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;

function notifyLike(track: Record<string, unknown> | null | undefined, via: 'listener' | 'operator', count: number) {
  try {
    webhooks.notify('track.like', {
      title: text(track?.title) || 'unknown',
      // Blank is null, as in track.play (`artist || null`).
      artist: text(track?.artist) || null,
      album: text(track?.album) || null,
      sourceTrackId: text(track?.id),
      via,
      count,
    });
  } catch (err) {
    console.error('[likes] track.like webhook failed:', (err as Error)?.message);
  }
}

// The play a like is about: the song the player names, or the one on air. A
// listener hears a change a buffer late, so a song that has just left the live
// edge is still playing for them and still takes a like (heard-play-policy.ts,
// the rule lyrics and peaks answer by). Null when it is none of those, or
// nothing on air has a library id.
//
// The airing is the queue row's own start, the same before and after the row
// becomes history, so one listener's like counts once across the change.
// now-playing.json has no start time, only `timestamp`, which stands in for a
// play the queue has no row for yet. The row's own start lands a little later,
// and the store reads the two as one airing (likes.ts SAME_AIRING_MS).
async function likeablePlay(asked: unknown) {
  const np = await queue.getNowPlaying();
  const onAirId = np?.subsonic_id ? String(np.subsonic_id) : null;
  const songId = typeof asked === 'string' && asked ? asked : onAirId;
  if (!songId) return null;
  const play = heardPlay(songId, onAirId, queue.current, queue.history);
  if (play === undefined) return null;
  // The row has the full Subsonic song; Liquidsoap reports id/title/artist only.
  const track = play?.track ?? { id: songId, title: np.title, artist: np.artist };
  const stamp = Number(np?.timestamp) * 1000;
  const startedAt = play ? play.startedAt : stamp > 0 ? new Date(stamp).toISOString() : null;
  return { songId, track, startedAt: startedAt ?? null, title: track.title, artist: track.artist };
}

router.post('/like', async (req, res) => {
  const cfg = settings.get()?.likes;
  if (!cfg?.enabled) return res.status(403).json({ error: 'Likes are disabled on this station' });

  const ip = clientIp(req);
  const gate = checkLikeLimit(ip);
  if (!gate.ok) {
    res.set('Retry-After', String(gate.retryAfter));
    return res.status(429).json({ error: 'Too many likes — slow down', retryAfter: gate.retryAfter });
  }

  try {
    const asked = req.body?.songId;
    const on = await likeablePlay(asked);
    // A stale tap must not like the wrong song: it is refused, with the song on now.
    const live = on || !asked ? on : await likeablePlay(null);
    if (!live) return res.status(409).json({ error: 'Nothing likeable on air right now' });
    if (!on) return res.status(409).json({ error: 'That track has ended', songId: live.songId });

    const result = await likes.recordLike({ track: on.track, startedAt: on.startedAt, ip });
    if (!result.ok) return res.status(409).json({ error: 'Nothing likeable on air right now' });

    if (!result.duplicate) notifyLike({ ...on.track, title: on.track?.title || on.title }, 'listener', result.count);

    if (!result.duplicate && cfg.starInNavidrome) {
      subsonic.star(on.songId).catch((err) =>
        console.error(`[likes] Navidrome star failed for ${on.songId}:`, err.message),
      );
    }

    res.json({
      ok: true,
      songId: on.songId,
      title: on.title,
      artist: on.artist,
      liked: true,
      alreadyLiked: result.duplicate,
      count: result.count,
    });
  } catch (err: any) {
    console.error('[likes] like failed:', err.message);
    res.status(500).json({ error: 'Could not record the like' });
  }
});

router.get('/like', async (req, res) => {
  const cfg = settings.get()?.likes;
  if (!cfg?.enabled) return res.json({ enabled: false });
  const query = likeStatusQuerySchema.safeParse(req.query ?? {});
  if (!query.success) return res.status(400).json({ error: 'songId must be a track id' });
  try {
    const on = await likeablePlay(query.data.songId);
    if (!on) return res.json({ enabled: true, songId: null, liked: false, count: 0 });
    const st = await likes.status({ songId: on.songId, startedAt: on.startedAt, ip: clientIp(req) });
    res.json({ enabled: true, songId: on.songId, liked: st.liked, count: st.count });
  } catch {
    res.json({ enabled: true, songId: null, liked: false, count: 0 });
  }
});

router.get('/likes', requireAdmin, async (req, res) => {
  await likes.load();
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '30'), 10) || 30));
  const cfg = settings.get()?.likes;
  res.json({
    totals: likes.stats(),
    top: likes.topLiked({ windowDays: cfg?.windowDays ?? 30, limit: 20 }),
    recent: likes.recent(limit),
  });
});

router.get('/likes/index', requireAdmin, async (_req, res) => {
  await likes.load();
  res.json({ songs: likes.index() });
});

// The admin library posts the row it already has; the lookups are the fallback
// for a caller that sends only an id.
async function resolveSnapshot(id: string, body: any) {
  const b = body && typeof body === 'object' ? body : {};
  if (b.title || b.artist) {
    return { id, title: b.title, artist: b.artist, album: b.album, genre: b.genre, year: b.year, duration: b.duration };
  }
  try {
    const row: any = db.getTrack(id);
    if (row) {
      return { id, title: row.title, artist: row.artist, album: row.album, genre: row.genre, year: row.year, duration: row.durationSec };
    }
  } catch { /* index unavailable — fall through to Navidrome */ }
  try {
    const song: any = await subsonic.getSong(id);
    if (song) return { ...song, id };
  } catch { /* Navidrome down — a bare snapshot still records the like */ }
  return { id, title: 'unknown' };
}

router.post('/likes/song/:id', requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  if (!id) return res.status(400).json({ error: 'A song id is required' });
  try {
    const track = await resolveSnapshot(id, req.body);
    const result = await likes.operatorLike(track);
    if (!result.ok) return res.status(400).json({ error: 'A song id is required' });
    if (result.added) notifyLike(track, 'operator', result.count);
    if (result.added && settings.get()?.likes?.starInNavidrome) {
      subsonic.star(id).catch((err) =>
        console.error(`[likes] Navidrome star failed for ${id}:`, err.message),
      );
    }
    res.json({ ok: true, songId: id, operator: true, added: result.added, count: result.count });
  } catch (err: any) {
    console.error('[likes] operator like failed:', err.message);
    res.status(500).json({ error: 'Could not record the like' });
  }
});

router.delete('/likes/song/:id/operator', requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  try {
    const result = await likes.operatorUnlike(id);
    // Only when the operator's heart was the LAST like standing — see header.
    if (result.removed && result.count === 0 && settings.get()?.likes?.starInNavidrome) {
      subsonic.unstar(id).catch((err) =>
        console.error(`[likes] Navidrome unstar failed for ${id}:`, err.message),
      );
    }
    res.json({ ok: true, songId: id, operator: false, removed: result.removed, count: result.count });
  } catch (err: any) {
    console.error('[likes] operator unlike failed:', err.message);
    res.status(500).json({ error: 'Could not remove the like' });
  }
});

router.delete('/likes/song/:id', requireAdmin, async (req, res) => {
  const removed = await likes.removeSong(String(req.params.id));
  res.json({ ok: true, removed });
});

router.delete('/likes', requireAdmin, async (_req, res) => {
  const removed = await likes.clear();
  res.json({ ok: true, removed });
});
