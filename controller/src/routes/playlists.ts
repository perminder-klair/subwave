// Admin-gated playlist management, on the music server and on the station itself
// (music/playlists.ts decides which by the id). Everything reads live (no memo) so
// the UI reflects mutations at once — the picker's own 30-min playlist memo catches
// up on its own.
import express from 'express';
import { requireAdmin } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import * as subsonic from '../music/subsonic.js';
import * as playlistStore from '../music/playlists.js';
import * as library from '../music/library.js';
import { queue } from '../broadcast/queue.js';
import { generatePlaylist, type GenerateInput } from '../music/playlist-gen.js';
import * as genJobs from '../music/playlist-jobs.js';
import * as recipes from '../music/playlist-recipes.js';
import type { StoredRecipe } from '../music/playlist-recipes.js';
import { syncRecipe } from '../music/playlist-sync.js';
import * as blocklist from '../music/blocklist.js';
import * as settings from '../settings.js';
import { isInstrumental } from '../music/lyric-vocal.js';
import { mixScorer, whyOf } from '../music/mix-fit.js';
import { arcOf, arrangeForFlow, seamsOf, type FlowTrack } from '../music/playlist-flow.js';
// Shared schemas, mirrored to the web builder. The middleware replaces req.body
// with the parsed object, so handlers read already-coerced values.
import {
  PLAYLIST_FLOW_MAX,
  playlistAppendSchema,
  playlistFlowSchema,
  playlistGenerateSchema,
  playlistHasIntent,
  playlistMatchSchema,
  playlistPatchSchema,
  playlistRemoveTracksSchema,
  playlistSaveSchema,
  playlistSimilarSchema,
  type PlaylistStore,
} from '../schemas/playlist.js';

export const router = express.Router();

// "Skip recent plays" looks this far back.
const RECENT_PLAY_HOURS = 24;
// Stand-ins offered for one deck track.
const SIMILAR_LIMIT = 8;

// One deck row: what the music server says about the song, filled from the library
// record with what only the station measured. `blockedBy` flags a never-play
// track instead of hiding it (see subsonic.getPlaylistDetail).
function deckRow(s: any) {
  const tag = library.get(s.id);
  const bpm = tag?.bpm;
  return {
    id: s.id,
    title: s.title ?? tag?.title ?? '',
    artist: s.artist ?? tag?.artist ?? '',
    album: s.album ?? tag?.album ?? '',
    year: s.year ?? tag?.year ?? null,
    durationSec: s.duration ?? s.durationSec ?? tag?.durationSec ?? 0,
    genre: subsonic.songGenres(s).join(', ') || tag?.genres?.join(', ') || null,
    moods: tag?.moods ?? [],
    energy: tag?.energy ?? null,
    bpm: typeof bpm === 'number' && bpm > 0 ? bpm : null,
    key: tag?.musicalKey ?? null,
    instrumental: tag ? isInstrumental(tag) : null,
    blockedBy: blocklist.hitOf(tag ? { ...s, ...tag, id: s.id } : s),
    // A station playlist's track the music source does not serve now.
    ...(s.missing === true ? { missing: true } : {}),
  };
}

// The shows that anchor on a playlist, so the crate can say where a set airs.
function showsUsing(playlistId: string): Array<{ id: string; name: string }> {
  return (settings.get().shows || [])
    .filter((s: any) => Array.isArray(s?.playlistIds) && s.playlistIds.includes(playlistId))
    .map((s: any) => ({ id: String(s.id), name: String(s.name || s.id) }));
}

// The saved recipe as the builder's rail reads it back: the recipe itself and
// its seed tracks by name, since the recipe stores ids only.
function recipeView(rec: NonNullable<ReturnType<typeof recipes.get>>) {
  return {
    recipe: rec.recipe,
    seeds: (rec.recipe.seedTrackIds || []).map((id) => {
      const tag = library.get(id);
      return { id, title: tag?.title ?? '', artist: tag?.artist ?? '' };
    }),
    perSyncCap: rec.perSyncCap,
    lastSyncedAt: rec.lastSyncedAt,
    history: rec.history ?? [],
  };
}

router.get('/playlists', requireAdmin, async (_req, res) => {
  try {
    const playlists = await playlistStore.getPlaylists();
    res.json({
      playlists: (Array.isArray(playlists) ? playlists : []).map((p: any) => {
        const rec = recipes.get(p.id);
        return {
          id: p.id,
          name: p.name,
          source: playlistStore.isStationPlaylistId(p.id) ? 'station' : 'server',
          songCount: p.songCount ?? 0,
          durationSec: p.duration ?? 0,
          owner: p.owner || '',
          public: !!p.public,
          comment: typeof p.comment === 'string' ? p.comment : '',
          changedAt: typeof p.changed === 'string' ? p.changed : null,
          synced: !!rec,
          lastSyncedAt: rec?.lastSyncedAt ?? null,
          lastAdded: rec?.lastResult?.added ?? null,
          usedBy: showsUsing(p.id),
        };
      }),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Where a new playlist can be kept, and where one goes that names no place.
router.get('/playlists/stores', requireAdmin, async (_req, res) => {
  res.json(await playlistStore.playlistStores());
});

// Entries stay in order and complete: Subsonic removes by position, and the
// builder saves back the list it was shown. A synced playlist also answers its
// recipe, so opening one restores the rail it was built from.
router.get('/playlists/:id', requireAdmin, async (req, res) => {
  try {
    const detail = await playlistStore.getPlaylistDetail(req.params.id);
    await library.load();
    const rec = recipes.get(req.params.id);
    res.json({
      name: detail.name,
      comment: detail.comment,
      public: detail.public,
      entries: detail.songs.map(deckRow),
      synced: !!rec,
      sync: rec ? recipeView(rec) : null,
      usedBy: showsUsing(req.params.id),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// A write the music source refused outright is the operator's news, not a
// fault: a 409 that says so. Never a 5xx, which clients read as "it may have
// saved anyway".
function writeFailed(res: express.Response, err: any, write: 'save' | 'append'): void {
  const refused = subsonic.playlistRefusal(err, write);
  res.status(refused ? 409 : 500).json({ error: refused ?? err.message });
}

// What landed of what was sent (subsonic.missingFromPlaylist): `skipped` is the
// songs the playlist's server could not take, 0 when that could not be read.
async function landed(playlistId: string | undefined, songIds: string[]): Promise<{ added: number; skipped: number }> {
  const missing = playlistId && songIds.length ? await playlistStore.missingFromPlaylist(playlistId, songIds) : null;
  const added = missing ? songIds.filter((id) => !missing.has(id)).length : songIds.length;
  return { added, skipped: songIds.length - added };
}

const skippedNote = (skipped: number) => (skipped ? `, ${skipped} left out: not in the playlist's library` : '');

// Create, or OVERWRITE an existing playlist's tracks + name when playlistId is
// present.
router.post('/playlists', requireAdmin, validateBody(playlistSaveSchema), async (req, res) => {
  const { name, songIds, playlistId, store, keepInSync, comment, public: isPublic, perSyncCap } = req.body as {
    name: string; songIds: string[]; playlistId?: string; store?: PlaylistStore; keepInSync: boolean;
    comment?: string; public?: boolean; perSyncCap?: number;
  };
  try {
    const playlist = await playlistStore.createPlaylist(name, songIds, { playlistId, store });
    const id = playlist?.id || playlistId;
    // createPlaylist doesn't touch the name on an overwrite, and makes a new
    // playlist public. A caller that says nothing about visibility keeps both
    // of those; one that does is obeyed.
    if (playlistId) await playlistStore.updatePlaylistMeta(playlistId, { name, comment, public: isPublic ?? true });
    else if (id && (comment !== undefined || isPublic === false)) {
      await playlistStore.updatePlaylistMeta(id, { comment, public: isPublic });
    }
    let synced = false;
    if (id) {
      const recipe = req.body.recipe as StoredRecipe;
      const existing = recipes.get(id);
      if (!keepInSync) recipes.remove(id);
      // A recipe with nothing to match on is not a neutral value: the pool
      // reads an absent knob as no filter, so storing one would have every
      // sync append arbitrary new tracks (schemas/playlist.ts, on a missing
      // recipe). The recipe already stored stands; with none, sync stays off.
      else if (playlistHasIntent(recipe)) { recipes.upsert({ playlistId: id, name, recipe, perSyncCap }); synced = true; }
      else if (existing) { recipes.upsert({ playlistId: id, name, recipe: existing.recipe, perSyncCap }); synced = true; }
    }
    const { added, skipped } = await landed(id, songIds);
    queue.log('info', `playlist "${name}" ${playlistId ? 'overwritten' : 'created'} (${added} tracks${skippedNote(skipped)})${synced ? ' [synced]' : ''}`);
    res.json({ playlist: playlist || null, added, skipped, synced });
  } catch (err: any) {
    queue.log('error', `playlist ${playlistId ? 'overwrite' : 'create'} failed: ${err.message}`);
    writeFailed(res, err, 'save');
  }
});

router.post('/playlists/:id/sync', requireAdmin, async (req, res) => {
  const entry = recipes.get(req.params.id);
  if (!entry) return res.status(404).json({ error: 'this playlist is not sync-enabled' });
  try {
    const r = await syncRecipe(entry);
    if (r.missing) return res.status(404).json({ error: "this playlist isn't on the current music source" });
    queue.log('info', `playlist "${entry.name}" synced (+${r.added})`);
    res.json({ added: r.added });
  } catch (err: any) {
    queue.log('error', `playlist sync failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// "Skip recent plays" is the route's to fill: the generator only knows the ids
// it is handed.
function withRecentPlays(input: GenerateInput): GenerateInput {
  if (!input.knobs?.excludeRecentlyPlayed) return input;
  return { ...input, recentPlayIds: [...queue.recentlyPlayedIds(RECENT_PLAY_HOURS)] };
}

function finishGenerate(result: Awaited<ReturnType<typeof generatePlaylist>>) {
  if (!result.tracks.length) {
    return { ...result, message: 'nothing matched — try loosening the filters, removing seeds, or a broader vibe' };
  }
  queue.log('info', `playlist generated (${result.tracks.length} tracks, pool ${result.poolSize}${result.usedFallback ? ', deterministic fallback' : ''})`);
  return result;
}

// Returns an UNSAVED candidate list; never writes to the music server. Synchronous and
// can take minutes, so anything behind Cloudflare (~100s origin cutoff) must use
// the jobs flow below.
router.post('/playlists/generate', requireAdmin, validateBody(playlistGenerateSchema), async (req, res) => {
  const input = withRecentPlays(req.body as GenerateInput);
  try {
    res.json(finishGenerate(await generatePlaylist(input)));
  } catch (err: any) {
    queue.log('error', `playlist generate failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

router.post('/playlists/generate/jobs', requireAdmin, validateBody(playlistGenerateSchema), (req, res) => {
  const input = withRecentPlays(req.body as GenerateInput);
  const job = genJobs.create();
  if (!job) return res.status(429).json({ error: 'too many generations already running — collect or wait for one first' });
  generatePlaylist(input).then(
    (result) => genJobs.complete(job.id, finishGenerate(result)),
    (err: any) => {
      queue.log('error', `playlist generate failed: ${err.message}`);
      genJobs.fail(job.id, err.message);
    },
  );
  res.status(202).json({ jobId: job.id });
});

// 404 once expired, or after a controller restart — the job store is in-memory.
router.get('/playlists/generate/jobs/:id', requireAdmin, (req, res) => {
  const job = genJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'unknown or expired generation job — start a new one' });
  if (job.status === 'running') return res.json({ status: 'running' });
  if (job.status === 'error') return res.json({ status: 'error', error: job.error || 'generation failed' });
  res.json({ status: 'done', result: job.result });
});

// The seams of a deck, in the order given or in a better-flowing one. The ids
// are the deck's own, duplicates included, so `order` is positions in the list
// sent, and `seams[i]` (the pair at i and i + 1) and `facts[i]` follow it. A
// read: nothing is saved until the operator saves the deck.
router.post('/playlists/flow', requireAdmin, validateBody(playlistFlowSchema), async (req, res) => {
  const { songIds, arrange, arc } = req.body as { songIds: string[]; arrange: boolean; arc?: string };
  try {
    await library.load();
    const tracks: FlowTrack[] = songIds.slice(0, PLAYLIST_FLOW_MAX).map((id) => {
      const tag = library.get(id);
      return { id, artist: tag?.artist ?? null, energy: tag?.energy ?? null, analysis: library.bpmKeyFor({ id }) };
    });
    const order = arrange ? arrangeForFlow(tracks, arcOf(arc)) : tracks.map((_, i) => i);
    const ordered = order.map((i) => tracks[i]!);
    res.json({
      order,
      seams: seamsOf(ordered),
      // Tempo and key per position, so a row added by hand (a search result
      // carries neither) shows them like a generated one.
      facts: ordered.map((t) => ({ bpm: t.analysis.bpm, key: t.analysis.key })),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Stand-ins for one deck track: what sounds like it, then what reads like it.
// With `afterId`, each says how it would mix out of that track.
router.post('/playlists/similar', requireAdmin, validateBody(playlistSimilarSchema), async (req, res) => {
  const { trackId, afterId, excludeTrackIds } = req.body as { trackId: string; afterId?: string; excludeTrackIds: string[] };
  try {
    await library.load();
    const skip = new Set([trackId, ...excludeTrackIds]);
    const found: any[] = [
      ...library.tracksLikeThisAudio(trackId, 24),
      ...library.tracksLikeThis(trackId, 24),
    ];
    if (!found.length) found.push(...await subsonic.getSimilarSongs(trackId, { count: 24 }).catch((): any[] => []));
    const score = afterId ? mixScorer(library.bpmKeyFor({ id: afterId }, 'tail')) : null;
    const tracks: Array<ReturnType<typeof deckRow> & { seam: { fit: number; why: string } | null }> = [];
    for (const s of blocklist.rejectBlocked(found)) {
      if (!s?.id || skip.has(s.id)) continue;
      skip.add(s.id);
      const row = deckRow(s);
      const key = library.bpmKeyFor({ id: s.id }, 'head');
      const fit = score?.(key.bpm, key.keyStart ?? key.key) ?? null;
      tracks.push({ ...row, seam: fit ? { fit: fit.fit, why: whyOf(fit) } : null });
      if (tracks.length >= SIMILAR_LIMIT) break;
    }
    res.json({ tracks });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// How many library tracks the recipe's own filters leave, before a generate.
// It counts what library.db can filter (moods, one energy, the vocal verdict,
// the year window): the same read the generator's "library" source makes. The
// prompt, seeds, genres and tempo band are not in it, so it is a ceiling the
// rail words as an estimate.
router.post('/playlists/match', requireAdmin, validateBody(playlistMatchSchema), async (req, res) => {
  const knobs = (req.body as { knobs: Record<string, any> }).knobs;
  try {
    await library.load();
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    const year = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const energies = strings(knobs.energies);
    const eras = Array.isArray(knobs.eras) ? knobs.eras : [];
    const from = eras.map((e: any) => year(e?.fromYear)).filter((y: number | null): y is number => y != null);
    const to = eras.map((e: any) => year(e?.toYear)).filter((y: number | null): y is number => y != null);
    const { total } = library.filter({
      moods: strings(knobs.moods),
      energy: energies.length === 1 ? energies[0]! : null,
      vocal: knobs.instrumentalOnly === true ? 'instrumental' : null,
      yearFrom: from.length ? Math.min(...from) : null,
      yearTo: to.length ? Math.max(...to) : null,
      limit: 1,
    });
    res.json({ total, library: library.stats().mirrorTotal ?? 0 });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/playlists/:id/tracks', requireAdmin, validateBody(playlistAppendSchema), async (req, res) => {
  const { songIds } = req.body as { songIds: string[] };
  try {
    await playlistStore.addToPlaylist(String(req.params.id), songIds);
    res.json(await landed(String(req.params.id), songIds));
  } catch (err: any) {
    queue.log('error', `playlist append failed: ${err.message}`);
    writeFailed(res, err, 'append');
  }
});

router.patch('/playlists/:id', requireAdmin, validateBody(playlistPatchSchema), async (req, res) => {
  const { name, public: isPublic } = req.body as { name?: string; public?: boolean };
  try {
    await playlistStore.updatePlaylistMeta(String(req.params.id), { name, public: isPublic });
    if (name) recipes.rename(String(req.params.id), name);
    res.json({ ok: true });
  } catch (err: any) {
    queue.log('error', `playlist update failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/playlists/:id/tracks', requireAdmin, validateBody(playlistRemoveTracksSchema), async (req, res) => {
  const { indexes } = req.body as { indexes: number[] };
  try {
    await playlistStore.removeFromPlaylist(String(req.params.id), indexes);
    res.json({ removed: indexes.length });
  } catch (err: any) {
    queue.log('error', `playlist track removal failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/playlists/:id', requireAdmin, async (req, res) => {
  try {
    await playlistStore.deletePlaylist(req.params.id);
    recipes.remove(req.params.id);
    queue.log('info', `playlist ${req.params.id} deleted`);
    res.json({ ok: true });
  } catch (err: any) {
    queue.log('error', `playlist delete failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});
