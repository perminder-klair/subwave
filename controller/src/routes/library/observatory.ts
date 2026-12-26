import express from 'express';
import { requireAdmin } from '../../middleware/auth.js';
import * as library from '../../music/library.js';
import * as db from '../../music/library-db.js';
import * as subsonic from '../../music/subsonic.js';
import * as settings from '../../settings.js';
import * as mapProjection from '../../music/map-projection.js';
import * as blocklist from '../../music/blocklist.js';
import { usableDescriptors } from '../../music/audio-descriptors.js';
import { crowdTagGroups } from '../../music/crowd-tags-policy.js';
import { mixesAfter } from '../../music/library-mixes.js';
import { playableSpanSec, resolveTrimAndAudibleEnd } from '../../music/silence-trim.js';
import { fingerprintOf, observatoryNodes, packHistory, packNodes } from '../../music/observatory-payload.js';
import { heldMap, observatoryMap } from '../../music/observatory-map.js';
import * as likes from '../../broadcast/likes.js';
import { queue } from '../../broadcast/queue.js';

export const router = express.Router();

// Bulk dataset behind the Library Observatory: every tagged track projected to
// what the map/tooltip/filters need, heavy fields lazy from /track/:id. Above
// `max` a stratified per-genre sample is returned. Archive rows dropped (#273).
// The web client sends no ?max= until the operator picks one, so this default
// also governs the UI (echoed back as `defaultMax`). 500k is stress-verified
// but ~190 MB raw as rows, so the ceiling stays opt-in headroom.
const OBSERVATORY_DEFAULT_MAX = Math.max(500, Number(process.env.OBSERVATORY_MAX) || 25000);
const OBSERVATORY_HARD_MAX = Math.max(OBSERVATORY_DEFAULT_MAX, Number(process.env.OBSERVATORY_HARD_MAX) || 500000);

// Likes live in their own store, outside library.db's change token, so the
// bulk read's tag carries a digest of them too. Order-independent: the index
// is an object whose key order follows the store's records.
function likeDigest(index: Record<string, { count: number; operator: boolean }>): string {
  let sum = 0;
  let n = 0;
  for (const [id, v] of Object.entries(index)) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
    sum = (sum + Math.imul(h ^ (v.count * 2 + (v.operator ? 1 : 0)), 0x9e3779b1)) >>> 0;
    n++;
  }
  return `${n}.${sum.toString(36)}`;
}

function requestedMax(value: unknown): number {
  const requested = Number(value);
  return Math.min(
    OBSERVATORY_HARD_MAX,
    Math.max(500, Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : OBSERVATORY_DEFAULT_MAX),
  );
}

function tagMatches(req: express.Request, etag: string): boolean {
  const inm = req.headers['if-none-match'];
  return !!inm && inm.split(',').some((v) => v.trim() === etag);
}

router.get('/library/observatory', requireAdmin, async (req, res) => {
  try {
    await library.load();
    const max = requestedMax(req.query.max);
    // `?shape=map` is what the web map asks for: the rows alone, tagged by their
    // content, with the history in its own read below (music/observatory-map.ts).
    if (req.query.shape === 'map') {
      const map = observatoryMap(max, { defaultMax: OBSERVATORY_DEFAULT_MAX, hardMax: OBSERVATORY_HARD_MAX });
      const etag = `W/"obsmap-${map.rev}"`;
      res.set('ETag', etag);
      res.set('Cache-Control', 'private, no-cache');
      if (tagMatches(req, etag)) return res.status(304).end();
      return res.type('json').send(map.json);
    }
    // `?shape=columns` is both halves in one packed answer, for a web page older
    // than the split; rows stay the default for any other reader.
    const columns = req.query.shape === 'columns';

    // The payload is library rows + max, plus the sound-map job's status. A token
    // changing on any library write covers the rows (and the play history, which
    // is in library.db); the status rides in separately, because a failed run
    // writes nothing to library.db and its outcome (state/map-projection-last.json)
    // would otherwise come back as a 304 of the pre-run body, erasing the error
    // the poll just showed (#2314). Checked BEFORE stats(), which is itself a long scan.
    await likes.load();
    const likeIndex = likes.index();
    const proj = mapProjection.projectionStatus();
    const last = proj.lastExit ? `${proj.lastExit.at}-${proj.lastExit.ok ? 1 : 0}` : 'none';
    const etag = `W/"obs-${db.changeToken()}-${max}-${columns ? 'c' : 'r'}-${likeDigest(likeIndex)}-${proj.running ? 1 : 0}-${last}"`;
    res.set('ETag', etag);
    res.set('Cache-Control', 'private, no-cache');
    if (tagMatches(req, etag)) return res.status(304).end();

    const stats = library.stats();
    const total = stats.total;
    const sampled = total > max;
    const all = sampled ? db.allTaggedSampled(max, total) : db.allTagged();
    const truncated = sampled;
    const rows = all.filter((t) => !subsonic.isStationArchive(t)).slice(0, max);
    // Play history through the pick path's own memoised index, so a duplicate
    // shares its twin's airings here as it does there.
    const nodes = observatoryNodes(rows, (t) => library.trackPlayStatsFor(t), likeIndex);
    res.json({
      ...(columns ? { packed: packNodes(nodes) } : { tracks: nodes }),
      truncated,
      sampled,
      max,
      defaultMax: OBSERVATORY_DEFAULT_MAX,
      hardMax: OBSERVATORY_HARD_MAX,
      mapProjection: mapProjection.projectionStatus(),
      moodVocab: settings.moodVocab(),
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
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The half of the map that moves on its own: the airings and likes, by place in
// the map `rev` names, and the sound-map job's status. It answers for the map
// last built, never building a newer one: the page asks for both at once, and
// under a tagging run every read would otherwise see a different library.
router.get('/library/observatory/history', requireAdmin, async (req, res) => {
  try {
    await library.load();
    await likes.load();
    const max = requestedMax(req.query.max);
    const map = heldMap(max) ?? observatoryMap(max, { defaultMax: OBSERVATORY_DEFAULT_MAX, hardMax: OBSERVATORY_HARD_MAX });
    res.set('Cache-Control', 'private, no-cache');
    res.json({
      rev: map.rev,
      ...packHistory(map.rows, (t) => library.trackPlayStatsFor(t), likes.index()),
      mapProjection: mapProjection.projectionStatus(),
      moodVocab: settings.moodVocab(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const NEIGHBOURS = 8;

interface KnnHit {
  id: string;
  title?: string | null;
  artist?: string | null;
  bpm?: number | null;
  musicalKey?: string | null;
  energy?: string | null;
  _similarity?: number;
}

// A neighbour as the dossier lists it.
function neighbour(n: KnnHit) {
  return {
    id: n.id,
    title: n.title ?? null,
    artist: n.artist ?? null,
    bpm: n.bpm ?? null,
    musicalKey: n.musicalKey ?? null,
    energy: n.energy ?? null,
    similarity: typeof n._similarity === 'number' ? n._similarity : null,
  };
}

// Dossier for one node: the full record plus the heavy bits the bulk endpoint
// skips. Three neighbour lists, each its own question: `soundsLike` is the
// audio (CLAP) KNN, the space the sound map is drawn from; `mixNext` is the
// text KNN (tags, scene, crowd words); `mixesInto` is the Library's Mixes fit
// (music/library-mixes.ts: tempo and key, in fit bands). All null-safe.
router.get('/library/observatory/track/:id', requireAdmin, async (req, res) => {
  try {
    await library.load();
    const id = req.params.id;
    const t = db.getTrack(id);
    if (!t) return res.status(404).json({ error: 'track not found' });

    const textVec = db.getVector(id);
    const audioVec = db.getAudioVector(id);
    const archive = (n: Parameters<typeof subsonic.isStationArchive>[0]) => subsonic.isStationArchive(n);
    const mixNext = library.tracksLikeThis(id, NEIGHBOURS).filter((n) => !archive(n)).map(neighbour);
    const soundsLike = audioVec
      ? library.tracksLikeThisAudio(id, NEIGHBOURS).filter((n) => !archive(n)).map(neighbour)
      : [];
    let mixesInto: Array<{ id: string; title: string | null; artist: string | null; bpm: number | null; musicalKey: string | null; fit: number; why: string }> = [];
    let mixesMissing: Array<'bpm' | 'key'> = [];
    try {
      const mixes = mixesAfter(id, NEIGHBOURS);
      if (mixes) {
        mixesMissing = mixes.missing;
        mixesInto = mixes.rows.map((r) => ({
          id: r.id,
          title: r.title ?? null,
          artist: r.artist ?? null,
          bpm: r.bpm ?? null,
          musicalKey: r.musicalKey ?? null,
          fit: r.fit,
          why: r.why,
        }));
      }
    } catch (err) {
      console.warn(`[observatory] mixes for ${id} failed: ${(err as Error).message}`);
    }

    // The full record, which is what blocklist.hitOf needs (album/artist ids,
    // crowd tags), and the same pair of history reads the bulk node carries.
    await likes.load();
    const [liked] = likes.annotate([{ id }]);
    const played = library.trackPlayStatsFor(t);

    res.json({
      track: {
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album,
        year: t.year,
        genres: t.genres,
        genre: t.genre,
        durationSec: t.durationSec,
        moods: t.moods,
        energy: t.energy,
        source: t.source,
        confidence: t.confidence,
        taggerVersion: t.taggerVersion,
        model: t.model,
        taggedAt: t.taggedAt,
        lastfmTags: t.lastfmTags,
        // The crowd tags by source, as every reader merges them: Discogs' album
        // styles and genres first (with the record that answered), then the
        // Last.fm tags it did not already say. Only Last.fm without Discogs.
        crowdTagGroups: crowdTagGroups(t),
        discogsRef: t.discogsRef,
        lyricExcerpt: t.lyricExcerpt,
        bpm: t.bpm,
        musicalKey: t.musicalKey,
        introMs: t.introMs,
        analysisConfidence: t.analysisConfidence,
        analysisVersion: t.analysisVersion,
        loudnessLufs: t.loudnessLufs,
        peakDb: t.peakDb,
        structure: t.structure,
        vocalRanges: t.vocalRanges,
        pace: t.pace,
        keyRanges: t.keyRanges,
        audioMoods: t.audioMoods,
        audioMoodScores: db.getAudioMoodScores(id),
        audioDescriptors: usableDescriptors(t),
        audioDescriptorScores: db.getAudioDescriptorScores(id),
        // beats/bars stripped like the main grid.
        outro: t.outro
          ? { startMs: t.outro.startMs, ending: t.outro.ending, lufs: t.outro.lufs, bpm: t.outro.bpm }
          : null,
        explicitStatus: t.explicitStatus ?? null,
        plays: played?.count ?? 0,
        lastPlayedAt: played?.lastPlayedAtMs ?? null,
        likeCount: liked?.likeCount ?? 0,
        likedByOperator: liked?.likedByOperator ?? false,
        blockedBy: blocklist.hitOf(t),
        // The outro's own vocal spans (absolute ms): the instrumental verdict
        // reads both windows, so the dossier draws both.
        tailVocalRanges: t.tailVocalRanges ?? null,
      },
      // How the station plays this file. `cue*` are what the mixer would be
      // handed now (music/silence-trim.ts, through its own switches: both
      // null when trim is off); the measured edges beside them are the
      // evidence. `playableSec` is the span it makes sound.
      playout: (() => {
        const trim = resolveTrimAndAudibleEnd(t);
        return {
          trimOn: settings.get()?.silenceTrim?.enabled === true,
          cueInSec: trim.cueInSec ?? null,
          cueOutSec: trim.cueOutSec ?? null,
          audibleEndSec: trim.audibleEnd?.endSec ?? null,
          playableSec: playableSpanSec(t),
          leadSilenceMs: t.leadSilenceMs ?? null,
          tailSilenceMs: t.tailSilenceMs ?? null,
          tailStartMs: t.tailStartMs ?? null,
          edgeLeadMs: t.edgeLeadMs ?? null,
          edgeTailMs: t.edgeTailMs ?? null,
          decodedDurationMs: t.decodedDurationMs ?? null,
        };
      })(),
      // Downbeats only (the beat grid is four times the size and the dossier
      // draws bars): the opening window's and the outro's, with where they came from.
      grid: {
        bars: t.bars ?? null,
        tailBars: t.outro?.bars ?? null,
        source: t.gridProvenance ? `beat-this ${t.gridProvenance.model}` : t.bars ? 'librosa' : null,
        tailSource: t.outro?.gridProvenance ? `beat-this ${t.outro.gridProvenance.model}` : t.outro?.bars ? 'librosa' : null,
      },
      // The era year and the evidence behind it (#842, #1418).
      era: {
        year: t.year ?? null,
        originalYear: t.originalYear ?? null,
        originalYearSource: t.originalYearSource ?? null,
        originalYearCheckedAt: t.originalYearCheckedAt ?? null,
        isCompilation: t.isCompilation ?? null,
        yearUntrusted: t.yearUntrusted ?? null,
      },
      // Whether the tagger heard the audio, and when each source last answered.
      provenance: {
        taggedMeasured: t.taggedMeasured ?? null,
        enrichedAt: t.enrichedAt ?? null,
        lastfmTrackTagsAt: t.lastfmTrackTagsAt ?? null,
        discogsTagsAt: t.discogsTagsAt ?? null,
      },
      // What each analysis pass made of this track (track_facet_status).
      facets: db.trackFacetRows(id),
      airings: db.playsForTrack(id, 12),
      file: db.trackFile(id),
      // Peak-scaled to whole numbers in [-127, 127]: the dossier draws one cell
      // per dimension, and the raw floats were most of this answer's bytes.
      textFingerprint: fingerprintOf(textVec),
      audioFingerprint: fingerprintOf(audioVec),
      mixNext,
      soundsLike,
      mixesInto,
      mixesMissing,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// What the station is doing, for the map's live layer: the track on air, the
// queue's tracks in order, and the latest airings. Cheap enough for a 5 s poll:
// in-memory queue state and one indexed read of the newest plays rows.
const RECENT_PLAYS = 24;
router.get('/library/observatory/live', requireAdmin, async (_req, res) => {
  try {
    await library.load();
    const np = await queue.getNowPlaying();
    const cur = queue.current;
    const onAirId = typeof np?.subsonic_id === 'string' && np.subsonic_id ? np.subsonic_id : null;
    const recent = db
      .listPlays({ limit: RECENT_PLAYS })
      .rows.filter((p) => p.trackId)
      .map((p) => ({ id: p.trackId as string, playedAt: p.playedAt, requestedBy: p.requestedBy ?? null }));
    res.json({
      onAir: onAirId
        ? {
            id: onAirId,
            title: typeof np?.title === 'string' ? np.title : null,
            artist: typeof np?.artist === 'string' ? np.artist : null,
            startedAt: cur && cur.track?.id === onAirId ? (cur.startedAt ?? null) : null,
          }
        : null,
      upcoming: queue.upcoming.map((i) => ({
        id: i.track.id,
        title: i.track.title ?? null,
        artist: i.track.artist ?? null,
        requestedBy: i.requestedBy ?? null,
      })),
      recent,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Sound-map job status alone, pollable without the multi-MB track body.
router.get('/library/observatory/projection', requireAdmin, async (_req, res) => {
  try {
    await library.load();
    res.json(mapProjection.projectionStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Force a sound-map projection pass now. 409 if one is running; minutes-long,
// so the client polls the projection route for completion.
router.post('/library/observatory/project', requireAdmin, async (_req, res) => {
  try {
    await library.load();
    const started = mapProjection.startProjection();
    res.status(started ? 202 : 409).json({ started, status: mapProjection.projectionStatus() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
