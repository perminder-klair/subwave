// The admin queue: search and browse for a track, queue one or a whole block,
// and move, clear or remove what is queued.

import express from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import { recordOperatorPress } from '../../broadcast/operator-lines.js';
import { operatorOnAir } from '../../middleware/operator-on-air.js';
import * as subFlows from '../../music/sub-flow.js';
import { discardFlow } from '../../music/sub-flow-playback.js';
import { flowPlaybackStatus } from '../../broadcast/liquidsoap-control.js';
import * as blocklist from '../../music/blocklist.js';
import { queue } from '../../broadcast/queue.js';
import * as subsonic from '../../music/subsonic.js';
import * as playlistStore from '../../music/playlists.js';
import * as library from '../../music/library.js';
import { isInstrumental } from '../../music/lyric-vocal.js';
import * as settings from '../../settings.js';
import { validateBody } from '../../middleware/validate.js';
import { queueClearBodySchema, queueMoveBodySchema, type QueueClearBody, type QueueEditRefusal, type QueueMoveBody } from '../../schemas/queue-edit.js';
import { mapPool } from '../../util/async-pool.js';
import { recentAlbumsQuery, recentAlbumsPage } from '../../music/recent-albums.js';
import { randomUUID } from 'node:crypto';
import * as silenceTrim from '../../music/silence-trim.js';
import { nextShowBoundaryMs } from '../../broadcast/show-boundary.js';
import { planBlock, blockLabel, blockPlayableSec, type BlockSong } from '../../broadcast/block-queue.js';
import { queueBlockSchema, QUEUE_BLOCK_ARTIST_LIMIT_DEFAULT, QUEUE_BLOCK_MAX_TRACKS, type QueueBlockBody } from '../../schemas/dj.js';

export const router = express.Router();

// The subset of a Subsonic song toAdminRow reads to build a queue-ready row.
interface AdminSong {
  id: string;
  // Raw-Subsonic only; the never-play match prefers these over the name
  // fallback, so keep them even though no admin row renders them.
  albumId?: string | null;
  artistId?: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  year?: number | null;
  genre?: string | null;
  duration?: number | null;
  path?: string | null;
  size?: number | null;
  replayGain?: { trackGain?: number | null; trackPeak?: number | null } | null;
}

// ── Queue editing (S2, subwave-pro#26) ─────────────────────────────────────
// Rules in broadcast/queue-edit-policy.ts. Every answer, success or refusal,
// carries the order as it is now (`queueRev` and `upcoming`, the same rows as
// GET /state), so a console redraws from it rather than guessing. Admin only;
// a token will need the `air` scope (S6).

const QUEUE_EDIT_STATUS: Record<QueueEditRefusal, number> = {
  flow: 409,
  'queue-changed': 409,
  'not-queued': 409,
  committed: 409,
  'break-armed': 409,
  'ai-pick': 403,
  'out-of-range': 400,
  'mixer-busy': 503,
};

const QUEUE_EDIT_MESSAGES: Record<QueueEditRefusal, string> = {
  flow: 'a Flow moves only as one sequence: its tracks stay together, nothing goes between them, and once it is with the mixer the order around it holds',
  'queue-changed': 'the queue changed before your edit, so nothing moved: this is the order now',
  'not-queued': 'that row is no longer in the queue',
  committed: 'that track has already left the queue for the mixer: nothing can move it or go ahead of it',
  'break-armed': 'a pause-and-talk break is queued ahead of that track, so it cannot move',
  'ai-pick': 'in Auto the DJ\'s own picks keep their places: move your rows around them, or switch to Manual',
  'out-of-range': 'there is no place there to move it to',
  'mixer-busy': 'the mixer was busy with the queue just then, so nothing moved: try again in a moment',
};

/** The order as it is now: the revision and the upcoming rows of GET /state. */
function queueOrderNow() {
  const snap = queue.snapshot() as { queueRev: string; upcoming: unknown[] };
  return { queueRev: snap.queueRev, upcoming: snap.upcoming };
}

function refuseQueueEdit(res: express.Response, reason: QueueEditRefusal) {
  return res.status(QUEUE_EDIT_STATUS[reason]).json({ error: QUEUE_EDIT_MESSAGES[reason], reason, ...queueOrderNow() });
}

// Play next, one place up or down, or to an index.
// Body: { qid, to: 'next' | 'up' | 'down' | number, expectRev }.
// 200 { ok, moved, landedAfterCommitted, queueRev, upcoming }. `moved: false`
// when the row was already there; `landedAfterCommitted` when Play next put it
// second, behind the one track already on its way to air.
router.post('/dj/queue/move', requireAdmin, operatorOnAir, validateBody(queueMoveBodySchema), async (req, res) => {
  const { qid, to, expectRev } = req.body as QueueMoveBody;
  try {
    const result = await queue.moveUpcoming(qid, to, expectRev);
    if (!result.ok) return refuseQueueEdit(res, result.reason);
    if (result.moved) {
      recordOperatorPress(result.direction === 'next'
        ? { action: 'play-next', track: result.track }
        : { action: 'move', direction: result.direction === 'up' ? 'up' : 'down', track: result.track });
    }
    res.json({ ok: true, moved: result.moved, landedAfterCommitted: result.landedAfterCommitted, ...queueOrderNow() });
  } catch (err) {
    queue.log('error', `/dj/queue/move failed: ${(err as Error).message}`);
    res.status(502).json({ error: (err as Error).message, ...queueOrderNow() });
  }
});

// Clear upcoming. Body: { expectRev }.
// 200 { ok, removed, kept: [{ qid, reason }], queueRev, upcoming }. The one
// track already on its way to air stays (`committed`), and in Auto so do
// listener requests (`listener-request`).
router.post('/dj/queue/clear', requireAdmin, operatorOnAir, validateBody(queueClearBodySchema), async (req, res) => {
  const { expectRev } = req.body as QueueClearBody;
  try {
    const result = await queue.clearUpcoming(expectRev);
    if (!result.ok) return refuseQueueEdit(res, result.reason);
    if (result.removed > 0) recordOperatorPress({ action: 'clear', removed: result.removed });
    res.json({ ok: true, removed: result.removed, kept: result.kept, ...queueOrderNow() });
  } catch (err) {
    queue.log('error', `/dj/queue/clear failed: ${(err as Error).message}`);
    res.status(502).json({ error: (err as Error).message, ...queueOrderNow() });
  }
});

// Remove a not-yet-aired track. 409 once it has left Liquidsoap's dj_queue (that
// is /dj/skip territory). Admin-only, mirroring skip.
//
// S2 adds two optional query parameters, so an older console's bare
// DELETE works exactly as before: `qid` names the row (a track id is not unique
// in a block), and `expectRev` makes it a checked edit, refused with 409
// `queue-changed` and the order now when the queue moved first. A checked
// remove answers with the order now as well.
router.delete('/dj/queue/:trackId', requireAdmin, operatorOnAir, async (req, res) => {
  const qid = typeof req.query?.qid === 'string' && req.query.qid ? req.query.qid : null;
  const expectRev = typeof req.query?.expectRev === 'string' && req.query.expectRev ? req.query.expectRev : null;
  try {
    if (qid || expectRev) {
      const result = await queue.removeUpcomingChecked({ trackId: req.params.trackId, qid, expectRev });
      if (!result.ok) return refuseQueueEdit(res, result.reason);
      recordOperatorPress({ action: 'remove', track: result.track });
      return res.json({ removed: true, ...queueOrderNow() });
    }
    const track = queue.upcoming.find(i => i.track?.id === req.params.trackId)?.track ?? null;
    const result = await queue.removeUpcoming(req.params.trackId);
    if (result.ok) recordOperatorPress({ action: 'remove', track });
    if (!result.ok) {
      const msg = result.reason === 'already-playing'
        ? 'too late to cancel — the track already left the queue'
        : 'track is not in the queue';
      return res.status(409).json({ error: msg, reason: result.reason });
    }
    res.json({ removed: true });
  } catch (err) {
    queue.log('error', `/dj/queue remove failed: ${err.message}`);
    res.status(502).json({ error: err.message });
  }
});

// Queue-ready admin row: Subsonic song + the library index's tags and analysis
// columns (the index is the only source of either).
function toAdminRow(s: AdminSong) {
  const tag = library.get(s.id);
  // Match the SOURCE song, not the row below: the row drops albumId/artistId,
  // demoting an album/artist block to its normalised-name fallback.
  const blocked = blocklist.matchOf(s);
  return {
    id: s.id,
    title: s.title,
    artist: s.artist,
    album: s.album,
    year: s.year ?? null,
    originalYear: tag?.originalYear ?? null,
    originalYearSource: tag?.originalYearSource ?? null,
    isCompilation: tag?.isCompilation ?? null,
    eraUntrusted: tag?.eraUntrusted ?? null,
    genre: s.genre ?? null,
    duration: s.duration ?? null,
    // Lets getLocalPath() use the on-disk file when MUSIC_LIBRARY_PATH is mounted.
    path: s.path ?? null,
    // What it checks a real path mapped onto the mount against, with the title.
    size: s.size ?? null,
    // Deliberately NOT `?? null`: an absent key drops out of the JSON round trip
    // and stays undefined, telling applyLoudnessGain to re-fetch the song.
    replayGain: s.replayGain,
    moods: tag?.moods ?? [],
    energy: tag?.energy ?? null,
    source: tag?.source ?? null,
    bpm: tag?.bpm ?? null,
    musicalKey: tag?.musicalKey ?? null,
    loudnessLufs: tag?.loudnessLufs ?? null,
    paceMean: tag?.paceMean ?? null,
    // Shared measured-duration classification, as in /library/browse.
    instrumental: isInstrumental(tag),
    // /dj/search returns blocked rows on purpose; this is what marks them.
    blockedBy: blocked ? blocklist.refOf(blocked) : null,
  };
}

// Library search for the manual queue UI; limit/offset page through search3.
router.get('/dj/search', requireAdmin, async (req, res) => {
  const q = (typeof req.query?.q === 'string' ? req.query.q : '').trim();
  if (!q) return res.status(400).json({ error: 'q is required' });
  const limit = Math.min(Math.max(parseInt(String(req.query?.limit || ''), 10) || 30, 1), 100);
  const offset = Math.max(parseInt(String(req.query?.offset || ''), 10) || 0, 0);
  try {
    await library.load();
    // The operator must still find never-play tracks to review them; queueing
    // one is refused at the queue gate with a 409.
    const songs = await subsonic.search(q, { songCount: limit, songOffset: offset, includeBlocked: true });
    const results = songs.map(toAdminRow);
    // search3 returns no total, so a full page is the only "more" signal.
    res.json({ results, hasMore: results.length === limit });
  } catch (err) {
    queue.log('error', `/dj/search failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// The server's and the station's playlists, for the show editor's playlist-anchor multi-select.
router.get('/dj/playlists', requireAdmin, async (_req, res) => {
  try {
    const playlists = await playlistStore.getPlaylists();
    const results = (Array.isArray(playlists) ? playlists : []).map((p) => ({
      id: p.id,
      name: p.name,
      songCount: p.songCount ?? null,
      source: playlistStore.isStationPlaylistId(p.id) ? 'station' : 'server',
    }));
    res.json({ results });
  } catch (err) {
    queue.log('error', `/dj/playlists failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Recently added tracks. Navidrome sorts only albums by recency, so expand the
// newest albums into songs and flatten. With `albums=N&offset=M` it answers a
// page of whole albums with a header per album (music/recent-albums.ts, the
// admin Tracks list); without, the first `limit` songs, as before.
router.get('/dj/recent', requireAdmin, async (req, res) => {
  const paged = recentAlbumsQuery(req.query as Record<string, unknown>);
  if (paged) {
    try {
      await library.load();
      const page = await recentAlbumsPage(paged, {
        listAlbums: (size, offset) => subsonic.getRecentlyAddedAlbums({ size, offset }),
        albumSongs: id => subsonic.getAlbum(id),
        // The same bounded fan-out as below (#786).
        mapAlbums: (albums, fn) => mapPool(albums, 5, fn),
        toRow: toAdminRow,
      });
      res.json({ results: page.rows, albums: page.albums, nextOffset: page.nextOffset });
    } catch (err) {
      queue.log('error', `/dj/recent failed: ${err.message}`);
      res.status(500).json({ error: err.message });
    }
    return;
  }
  const limit = Math.min(Math.max(parseInt(String(req.query?.limit || ''), 10) || 20, 1), 50);
  try {
    await library.load();
    const albums = await subsonic.getRecentlyAddedAlbums({ size: limit });
    // Bounded fan-out: unbounded Promise.all fired ~21 parallel getAlbum calls
    // and tipped a loaded Navidrome into failures (#786).
    const songLists = await mapPool(albums, 5, (a: { id: string }) =>
      subsonic.getAlbum(a.id).catch(() => []),
    );
    const results = songLists.flat().slice(0, limit).map(toAdminRow);
    res.json({ results });
  } catch (err) {
    queue.log('error', `/dj/recent failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Push a /dj/search result to the queue. No DJ intro is generated; an auto-link
// still fires if auto-link is on.
router.post('/dj/queue-track', requireAdmin, operatorOnAir, async (req, res) => {
  const track = req.body || {};
  if (!track.id || !track.title) {
    return res.status(400).json({ error: 'id and title are required' });
  }
  try {
    // A single operator pick of any Flow member queues the complete sequence.
    const flow = subFlows.list().find(flow => flow.enabled && flow.tracks.some(member => member.id === track.id));
    if (flow) {
      let prepared: Awaited<ReturnType<typeof subFlows.preparePlayback>> | null = null;
      try {
        if (queue.current?.flow || queue.upcoming.some(item => item.flow)) throw new Error('A Flow is already queued or playing.');
        await flowPlaybackStatus();
        prepared = await subFlows.preparePlayback(flow.id, flow.revision);
        const queueDepth = await queue.queueFlow(prepared);
        const first = prepared.members[0]!;
        recordOperatorPress({ action: 'queue', track: { title: first.title, artist: first.artist } });
        return res.json({
          ok: true, track: { id: first.id, title: first.title, artist: first.artist },
          flow: { id: flow.id, name: flow.name, size: prepared.members.length },
          reason: `“${track.title}” is part of Flow “${flow.name}”; queued all ${prepared.members.length} tracks starting with “${first.title}”.`,
          queuePosition: queueDepth - prepared.members.length + 1, queueDepth,
        });
      } catch (error) {
        if (prepared) await discardFlow(prepared);
        return res.status(409).json({ error: error instanceof Error ? error.message : String(error) });
      }
    }
    // Explicit operator action — bypass the request/AI dedup guard (#619) so a
    // deliberate manual queue always fires, even for an already-queued track.
    //
    // `requestedBy: 'studio'` earns the four air-path exemptions a request has
    // (length cap, show-boundary cut, bed reason, sub-crossfade warning);
    // `operator: true` says it is not a listener waiting in line, so it does
    // not consume a `requests.maxPending` slot. The two are separate questions
    // — see queue.pendingListenerRequests().
    const queuePosition = await queue.push({
      track, requestedBy: 'studio', operator: true, allowDuplicate: true,
    });
    if (queuePosition === -2) {
      // The blocklist is absolute: even manual queueing is refused.
      return res.status(409).json({ error: 'track is on the never-play blocklist — unblock it first (Library → Tidy up → Blocked)' });
    }
    // Once push() took it: the booth says what the operator queued.
    if (queuePosition >= 0) recordOperatorPress({ action: 'queue', track: { title: track.title, artist: track.artist || null } });
    res.json({
      ok: true,
      track: { title: track.title, artist: track.artist || null },
      queuePosition,
    });
  } catch (err) {
    queue.log('error', `/dj/queue-track failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// POST /dj/queue-block — queue a whole album, or a run of tracks by one
// artist, as ONE explicit operator action (#1622 FR 4, Discord ask in #1568).
//
// This is `POST /dj/queue-track` thirty times with the two things doing it by
// hand cannot get right: the record's own running order, and a report of what
// the never-play list refused.
//
// WHAT IS AND IS NOT BYPASSED
// ---------------------------
// Nothing new. Each track goes through `queue.push()` with exactly the two
// opt-outs the single-track route already carries — `allowDuplicate: true` past
// the #619 dedup guard, and `requestedBy: 'studio'`, which is the discriminator
// the #447 length cap, the show-boundary cut (#1574) and the bed's request
// reason (#1465) all read. `picker.albumHours` and the artist guard are PICK
// paths and an operator push reaches neither; the block's presence in
// `upcoming` feeds `queue.recentAlbumKeys`, which is the cooldown doing the
// right thing (the picker will not add more of this record behind the block).
//
// The never-play blocklist is NOT bypassed — absolute, requests included. The
// plan reads `blocklist.hitOf` so the response can NAME each refusal, but the
// refusal itself still happens in `push()`, and a `-2` from it is recorded as a
// skip whether or not the plan predicted it.
//
// `operator: true` keeps the block out of the listener request line — see
// queue.pendingListenerRequests().
// ---------------------------------------------------------------------------

// A block's tracks, plus what to call it. Throws a `{ status, error }` shape
// the route turns into a response.
async function resolveBlockSource(body: QueueBlockBody): Promise<{ songs: BlockSong[]; name: string | null; artist: string | null }> {
  const fail = (status: number, error: string) => Object.assign(new Error(error), { status });

  // A playlist (S2), by id: its own order, or shuffled. The name is
  // read off the playlist list, since getPlaylist answers with songs only.
  if (body.kind === 'playlist') {
    let songs: BlockSong[] = [];
    try { songs = await playlistStore.getPlaylist(body.id!); } catch { /* reported below */ }
    if (!songs.length) throw fail(404, 'that playlist is empty or does not exist');
    let name: string | null = null;
    try {
      const lists = await playlistStore.getPlaylists();
      name = (Array.isArray(lists) ? lists : []).find((p: { id?: string }) => p.id === body.id)?.name ?? null;
    } catch { /* the label falls back to "Playlist" */ }
    return { songs, name, artist: null };
  }

  // A seed track resolves BOTH kinds, because the admin row UI never sees an
  // albumId or an artistId — the same reason POST /library/blocklist resolves
  // from a trackId.
  let seed: any = null;
  if (body.trackId) {
    try { seed = await subsonic.getSong(body.trackId); } catch { /* reported below */ }
    if (!seed) throw fail(404, 'track not found');
  }

  if (body.kind === 'album') {
    const albumId = body.id || seed?.albumId;
    if (!albumId) throw fail(404, 'album not resolvable for this track');

    const songs: BlockSong[] = await subsonic.getAlbum(albumId);
    if (!songs.length) throw fail(404, 'that album has no tracks in the library');
    // Read the title off the RECORD rather than the seed: an `id` caller sent
    // no seed at all, and a track's own `album` tag can differ from its
    // siblings' on a badly tagged rip.
    return { songs, name: songs[0]?.album ?? seed?.album ?? null, artist: songs[0]?.artist ?? seed?.artist ?? null };
  }

  // getTopSongs is keyed by NAME, so an id has to be resolved to one first.
  let name = body.artist || seed?.artist || null;
  if (!name && body.id) {
    try { name = (await subsonic.getArtist(body.id))?.name ?? null; } catch { /* reported below */ }
  }
  // Named for what the caller actually sent: an `id` caller supplied no track,
  // and "not resolvable for this track" reads as a bug report about a track
  // that was never in the request.
  if (!name) throw fail(404, seed ? 'artist not resolvable for this track' : 'artist not found');

  // Always ask for the full cap rather than the caller's `limit`: blocked
  // tracks are dropped by the plan, and fetching only `limit` would let two
  // never-play entries silently shorten the block instead of the next two
  // tracks taking their place.
  let songs: BlockSong[] = [];
  try { songs = await subsonic.getTopSongs(name, { count: QUEUE_BLOCK_MAX_TRACKS }); } catch { /* fall through */ }
  if (!songs.length) {
    // getTopSongs is Last.fm-ranked and comes back EMPTY for an artist with no
    // coverage — which is most of a niche catalogue, i.e. exactly the libraries
    // #618 was measured on. Without this fallback the feature is dead there.
    try { songs = await subsonic.getRecentSongsByArtist(name, { albums: 5, count: QUEUE_BLOCK_MAX_TRACKS }); } catch { /* reported below */ }
  }
  if (!songs.length) throw fail(404, `nothing by "${name}" in the library`);
  return { songs, name, artist: name };
}

router.post(
  '/dj/queue-block',
  requireAdmin,
  operatorOnAir,
  // verbatim: every message in queueBlockSchema names its own field, so the
  // default dotted-path prefix would double the location — the same narrow
  // exception POST /library/blocklist/rules takes.
  validateBody(queueBlockSchema, { messages: 'verbatim' }),
  async (req, res) => {
    const body = req.body as QueueBlockBody;
    try {
      await library.load();
      const { songs, name, artist } = await resolveBlockSource(body);

      const label = blockLabel({ kind: body.kind, name, artist });
      const plan = planBlock<BlockSong>({
        kind: body.kind,
        songs,
        order: body.order,
        limit: body.kind === 'artist' ? (body.limit ?? QUEUE_BLOCK_ARTIST_LIMIT_DEFAULT) : body.kind === 'playlist' ? (body.limit ?? null) : null,
        // Matched against the SOURCE song, not a projection of it: the row
        // shape drops albumId/artistId, which would demote an album or artist
        // block to its normalised-name fallback (the same note toAdminRow
        // carries).
        hitOf: (song) => blocklist.hitOf(song),
      });

      if (!plan.tracks.length) {
        return res.status(409).json({
          error: plan.skipped.length
            ? `every track on "${label}" is on the never-play blocklist — unblock it first (Library → Tidy up → Blocked)`
            : `nothing playable in "${label}"`,
          skipped: plan.skipped,
        });
      }

      const blockId = randomUUID();
      const skipped = [...plan.skipped];
      let queued = 0;
      let queuePosition: number | null = null;
      for (const track of plan.tracks) {
        // The blocklist verdict is re-read at the push, not carried from the
        // plan: a seasonal rule can turn between the two, and push() is the
        // gate either way.
        const hit = blocklist.hitOf(track);
        const pos = await queue.push({
          track,
          requestedBy: 'studio',
          operator: true,
          allowDuplicate: true,
          block: { id: blockId, label, index: queued + 1, size: plan.tracks.length },
        });
        if (pos === -2) {
          skipped.push({
            title: track.title ?? null,
            artist: track.artist ?? null,
            reason: 'blocked',
            blockedBy: hit,
          });
          continue;
        }
        queued++;
        if (queuePosition == null) queuePosition = pos;
      }

      if (!queued) {
        return res.status(409).json({
          error: `every track on "${label}" was refused by the never-play blocklist`,
          skipped,
        });
      }

      // A late blocklist turn can make the real block shorter than the plan, so
      // the badge's denominator is re-stamped from what actually queued — the
      // indices are already the running count and stay contiguous.
      if (queued !== plan.tracks.length) {
        for (const item of queue.upcoming) {
          if (item.block?.id === blockId) item.block.size = queued;
        }
      }
      recordOperatorPress({ action: 'queue', block: { label, size: queued } });

      // Does the block run past the next show change? WARN ONLY (#1622 FR 4):
      // cutting it would contradict "an explicit operator action always fires",
      // and airing the incoming host's mic-pass between two tracks of one album
      // is the worse outcome — so the operator is told and decides. The handover
      // is what this warning is really about: runPickCycle (which airs the
      // mic-pass) only fires when `upcoming` is EMPTY, so a block spanning a
      // boundary holds a pending handoff until it drains, and a long enough one
      // outlives HANDOFF_MAX_AGE_MS.
      //
      // Measured AFTER the pushes, from the first block item's own air forecast
      // rather than from `now` or from the on-air track alone: the block queues
      // behind whatever was already in `upcoming`, and starting the clock too
      // early is the direction that reads as "this fits" when it does not. The
      // span is the PLAYABLE one (music/silence-trim.ts), never the tagged
      // duration — the same two rules resolveBoundaryCut follows.
      let runsPastShowChange: { at: string; show: string | null; bySec: number } | null = null;
      const head = queue.upcoming.find(i => i.block?.id === blockId);
      const totalSec = blockPlayableSec(plan.tracks, (song) => silenceTrim.playableSpanSec(song));
      const startsInSec = head ? queue.airForecastSec(head) : null;
      if (totalSec != null && startsInSec != null) {
        const startMs = Date.now() + Math.max(0, startsInSec) * 1000;
        const boundaryMs = nextShowBoundaryMs(startMs, totalSec);
        if (boundaryMs != null) {
          runsPastShowChange = {
            at: new Date(boundaryMs).toISOString(),
            show: settings.resolveActiveShow(new Date(boundaryMs))?.name ?? null,
            bySec: Math.round((startMs + totalSec * 1000 - boundaryMs) / 1000),
          };
        }
      }

      // ONE booth-log line for the whole press — push() stays silent for block
      // members precisely so this is what the operator reads back.
      queue.log('queued',
        `${body.kind === 'album' ? 'album' : body.kind === 'playlist' ? 'playlist' : 'artist block'}: ${label} — ${queued} track${queued === 1 ? '' : 's'}`
        + (skipped.length ? `, ${skipped.length} skipped (never-play)` : '')
        + (plan.truncated ? `, ${plan.truncated} over the ${QUEUE_BLOCK_MAX_TRACKS}-track limit` : '')
        + (runsPastShowChange ? `, running ${Math.round(runsPastShowChange.bySec / 60)}min past the next show change` : ''),
        { blockId, kind: body.kind, queued, skipped: skipped.length, truncated: plan.truncated });

      res.json({
        ok: true,
        kind: body.kind,
        blockId,
        label,
        queued,
        queuePosition,
        truncated: plan.truncated,
        skipped,
        runsPastShowChange,
      });
    } catch (err: any) {
      if (err?.status) return res.status(err.status).json({ error: err.message });
      queue.log('error', `/dj/queue-block failed: ${err.message}`);
      res.status(500).json({ error: err.message });
    }
  },
);

// ---------------------------------------------------------------------------
// DELETE /dj/queue/block/:blockId — cancel what remains of a queued block.
//
// The inverse of the one press that queued it: an operator who can put thirty
// tracks on air with one action must be able to take them off with one, and
// pulling twenty-nine rows by hand is the failure this prevents.
//
// PARTIAL SUCCESS IS THE NORMAL ANSWER, not an error — a track Liquidsoap has
// already taken out of dj_queue cannot be cancelled and plays out (that is what
// /dj/skip is for), and on a long block the head very often is exactly that. A
// 200 reporting `removed` and `kept` is honest; a 409 over one committed track
// would leave the operator doing it by hand anyway.
//
// Registration order is not load-bearing here, unlike the blocklist rule
// routes: DELETE /dj/queue/:trackId is ONE path segment and cannot match this
// two-segment path, so a block id can never be read as a track id. Kept beside
// the route that creates a block rather than beside the one it resembles.
// ---------------------------------------------------------------------------
router.delete('/dj/queue/block/:blockId', requireAdmin, operatorOnAir, async (req, res) => {
  try {
    const result = await queue.removeUpcomingBlock(req.params.blockId);
    if (!result.removed && !result.kept) {
      return res.status(404).json({ error: 'no queued tracks from that block' });
    }
    res.json({ removed: result.removed, kept: result.kept, label: result.label });
  } catch (err) {
    queue.log('error', `/dj/queue block cancel failed: ${err.message}`);
    res.status(502).json({ error: err.message });
  }
});
