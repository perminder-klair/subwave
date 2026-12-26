import express from 'express';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { requireAdmin } from '../../middleware/auth.js';
import * as library from '../../music/library.js';
import * as blocklist from '../../music/blocklist.js';
import * as db from '../../music/library-db.js';
import * as coverage from '../../music/library-coverage.js';
import { exportAttentionCsv } from '../../music/library-overview.js';
import * as subsonic from '../../music/subsonic.js';
import * as lastfm from '../../music/lastfm.js';
import { lastfmKeySkippedLine, listAfterArtistLookup } from '../../music/lastfm-tag-policy.js';
import * as musicbrainz from '../../music/musicbrainz.js';
import { lookupOriginalYearAnySource } from '../../music/original-year.js';
import { discogsTagsEnabled } from '../../music/discogs-tags.js';
import { albumSearchFor, discogsAlbumKey } from '../../music/discogs-tags-policy.js';
import { answerDiscogsAlbum, discogsAlbumJob } from '../../music/tag-library/discogs-tags-pass.js';
import * as settings from '../../settings.js';
import * as embeddings from '../../music/embeddings.js';
import { resolveEraYear } from '../../music/show-filter.js';
import { tagBatch } from '../../music/tagger-core.js';
import { tagInputFor, recordTagAnswer, tagPromptStamp } from '../../music/tag-library/tag-input.js';
import { tagModelLabel } from '../../music/tag-library/tag-model-label.js';
import { queue } from '../../broadcast/queue.js';
import {
  tagger, taggerView, startAnalyzer, startReconcile, taggerLogSince, taggerLogFiles, taggerLogFile,
} from '../../broadcast/tagger.js';
import { validateBody, validateBodyAsync } from '../../middleware/validate.js';
import { parseReplacedAnswer } from '../../schemas/replaced-answer.js';
import {
  beatGridBackfillBodySchema, beatGridBackfillPauseBodySchema, beatGridSettingsBodySchema,
  type BeatGridBackfillBody, type BeatGridSettingsBody,
} from '../../schemas/beat-grid.js';
import { manualTagSchema, originalYearSchema } from '../../schemas/library.js';
import { z } from 'zod';
import { canonicalLanguage } from '../../music/request-normalize.js';
import { LANGUAGE_TAG_CONTRACT_VERSION } from '../../music/language-tagger.js';
import { isInstrumental } from '../../music/lyric-vocal.js';
import { parseIntSafe, encodeCursor, decodeCursor } from './params.js';
import { withStemBeatsWindows } from '../../music/stem-beats-extraction.js';
import { requestStemBeatsAudition } from '../../music/analyzer.js';
import { planStemBeatsPair } from '../../music/stem-beats-pair.js';
import { listStemBeatsCandidates, prepareStemBeatsCues, prepareWholeBeatGrid, wholeBeatGridEnabled } from '../../music/whole-beat-grid.js';
import { beatGridStatus, pauseBeatGridBackfill, startBeatGridBackfill, stopBeatGridBackfill } from '../../music/beat-grid-backfill.js';
import { transitionRefreshDueIds } from '../../music/library-db/tracks.js';
import { anyAnalyzerJobActive } from '../../music/analyzer-job-slot.js';
import { bpmScanHistory, undoBpmScan, bpmReviewBusy, bpmReviewJob, cancelBpmReview, decideBpm, bpmApprovalBatch, listBpmReviews, startBpmReview, undoBpmDecision } from '../../music/bpm-review.js';
import {
  bpmUndoScanSchema, type BpmUndoScan, bpmAvailabilityBodySchema, bpmDecisionBodySchema, bpmScanBodySchema, bpmUndoBodySchema,
  type BpmAvailabilityBody, type BpmDecisionBody, type BpmScanBody, type BpmUndoBody,
} from '../../schemas/bpm-review.js';

type ManualTagBody = z.output<ReturnType<typeof manualTagSchema>>;
type OriginalYearBody = z.output<ReturnType<typeof originalYearSchema>>;
const manualLanguageSchema = z.object({
  id: z.string().min(1, 'id is required'),
  language: z.preprocess(
    value => value === null ? null : typeof value === 'string' ? value.trim() : value,
    z.string().min(1, 'language is required').max(80, 'language is too long').nullable(),
  ),
  applyToAlbum: z.unknown().optional().transform(value => value === true),
});
type ManualLanguageBody = z.output<typeof manualLanguageSchema>;
interface LibrarySong {
  id: string;
  albumId?: string;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  year?: number | string | null;
  originalYear?: number | null;
  originalYearSource?: string | null;
  isCompilation?: boolean | null;
  eraUntrusted?: boolean | null;
  genre?: string | null;
  language?: unknown;
  languages?: string[];
  duration?: number | null;
  moods?: string[];
  energy?: string | null;
  source?: string | null;
  taggedAt?: string | null;
  bpm?: number | null;
  musicalKey?: string | null;
  loudnessLufs?: number | null;
  paceMean?: number | null;
  instrumental?: boolean | null;
}

export const router = express.Router();

// tagger.running is the one single-flight slot for the tagger, the analysis
// pass (startAnalyzer) and reconcile, so it covers every analysis pass.
function libraryMaintenanceBusy() {
  const phase = beatGridStatus().job?.status;
  return tagger.running || phase === 'running' || phase === 'cancelling';
}

// What a BPM run waits for between tracks: library maintenance, and any
// analyzer job (a background whole-track grid, pick-time stems), so its whole
// file decodes never compete with them for the analyzer. Decisions only wait
// on maintenance: a short stem job must not refuse an operator's click.
function bpmReviewMustWait() {
  return libraryMaintenanceBusy() || anyAnalyzerJobActive();
}

router.get('/library/suspect-bpm', requireAdmin, (req, res) => {
  const offset = Math.max(0, parseIntSafe(req.query.offset, 0) ?? 0);
  const limit = Math.min(100, Math.max(1, parseIntSafe(req.query.limit, 50) ?? 50));
  return res.json({ ...listBpmReviews(offset, limit, req.query.reviewed === '1',
    req.query.view === 'no-beat' ? 'no-beat' : req.query.view === 'eligible' ? 'eligible' : req.query.view === 'review' ? 'review' : 'all'), job: bpmReviewJob(), history: bpmScanHistory() });
});

router.post('/library/suspect-bpm/undo-scan', requireAdmin, validateBody(bpmUndoScanSchema), (req, res) => {
  if (libraryMaintenanceBusy() || bpmReviewBusy()) return res.status(409).json({ error: 'Library maintenance is running.' });
  const restored = undoBpmScan((req.body as BpmUndoScan).batch);
  if (restored == null) return res.status(409).json({ error: 'Refresh the scan history before undoing.' });
  return res.json({ restored });
});

router.post('/library/suspect-bpm/availability', requireAdmin, validateBody(bpmAvailabilityBodySchema, { messages: 'verbatim' }), (req, res) => {
  const { limit, ids } = req.body as BpmAvailabilityBody;
  const { token, count } = bpmApprovalBatch(limit, ids ?? null);
  return res.json({ canApply: count > 0, token, count });
});

router.post('/library/suspect-bpm/scan', requireAdmin, validateBody(bpmScanBodySchema, { messages: 'verbatim' }), (req, res) => {
  const { mode, limit, ids, approvalToken } = req.body as BpmScanBody;
  if (mode === 'apply' && (!approvalToken || bpmApprovalBatch(limit, ids ?? null).token !== approvalToken)) {
    return res.status(409).json({ error: 'The eligible previews changed. Refresh and confirm again.' });
  }
  if (!startBpmReview(mode, limit, ids ?? null, libraryMaintenanceBusy, bpmReviewMustWait, approvalToken)) {
    return res.status(409).json({ error: 'Library maintenance is already running or unavailable.' });
  }
  return res.status(202).json({ job: bpmReviewJob() });
});

router.post('/library/suspect-bpm/cancel', requireAdmin, (_req, res) => {
  if (!cancelBpmReview()) return res.status(409).json({ error: 'No BPM scan is running.' });
  return res.json({ job: bpmReviewJob() });
});

router.post('/library/suspect-bpm/decision', requireAdmin, validateBody(bpmDecisionBodySchema, { messages: 'verbatim' }), (req, res) => {
  const { id, accept, bpm, proposed, token, choices } = req.body as BpmDecisionBody;
  if (libraryMaintenanceBusy() || bpmReviewBusy()) return res.status(409).json({ error: 'Library maintenance is running.' });
  if (!decideBpm(id, accept, bpm, proposed, true, token ?? undefined, choices, true)) {
    return res.status(409).json({ error: 'This track changed. Refresh the BPM suggestions.' });
  }
  return res.json({ ok: true });
});

router.post('/library/suspect-bpm/undo', requireAdmin, validateBody(bpmUndoBodySchema, { messages: 'verbatim' }), (req, res) => {
  const { id, bpm, token, releaseOnly } = req.body as BpmUndoBody;
  if (libraryMaintenanceBusy() || bpmReviewBusy()) return res.status(409).json({ error: 'Library maintenance is running.' });
  if (!undoBpmDecision(id, bpm, token ?? undefined, releaseOnly === true)) return res.status(409).json({ error: 'This track changed. Refresh the BPM suggestions.' });
  return res.json({ ok: true });
});

router.get('/library/beat-grids', requireAdmin, (_req, res) => res.json({
  ...beatGridStatus(), latestStemPreparation: queue.latestStemPreparation(),
}));

router.get('/library/stem-beats/candidates', requireAdmin, (_req, res) => {
  try {
    return res.json({ tracks: listStemBeatsCandidates() });
  } catch {
    return res.status(503).json({ error: 'Stem Beats candidates could not be read.' });
  }
});

router.patch('/library/beat-grids', requireAdmin, validateBody(beatGridSettingsBodySchema, { messages: 'verbatim' }), async (req, res) => {
  const { paused, enabled, pickTimeDevice } = req.body as BeatGridSettingsBody;
  await settings.update({ audio: {
    ...(paused !== undefined ? { beatGridBackgroundPaused: paused } : {}),
    ...(enabled !== undefined ? { wholeTrackBeatGrids: enabled } : {}),
    ...(pickTimeDevice !== undefined ? { beatGridPickTimeDevice: pickTimeDevice } : {}),
  } });
  return res.json(beatGridStatus());
});

router.post('/library/beat-grids/backfill', requireAdmin, validateBody(beatGridBackfillBodySchema, { messages: 'verbatim' }), (req, res) => {
  const { limit, refresh, trackIds, refreshCues, cuesOnly, retaggedOnly } = req.body as BeatGridBackfillBody;
  if (!wholeBeatGridEnabled()) return res.status(409).json({ error: 'Beat This is off.' });
  if (((trackIds || cuesOnly) && !retaggedOnly) && !settings.get().transitions.stemMixes) {
    return res.status(409).json({ error: 'Stem mixes are off, so there are no cues to prepare.' });
  }
  const refreshIds = retaggedOnly ? transitionRefreshDueIds(0) : trackIds;
  if (retaggedOnly && !refreshIds?.length) return res.status(409).json({ error: 'No retagged tracks are waiting for transition refresh.' });
  if (!startBeatGridBackfill(limit, refresh, () => tagger.running || bpmReviewBusy(), refreshIds, retaggedOnly || refreshCues,
    (kind, message) => queue.log(kind, message), cuesOnly, retaggedOnly)) {
    return res.status(409).json({ error: 'Library maintenance is already running or the library is unavailable.' });
  }
  return res.status(202).json(beatGridStatus());
});

router.patch('/library/beat-grids/backfill', requireAdmin, validateBody(beatGridBackfillPauseBodySchema, { messages: 'verbatim' }), (req, res) => {
  const { paused } = req.body as { paused: boolean };
  if (!pauseBeatGridBackfill(paused)) return res.status(409).json({ error: 'No beat grid backfill is running.' });
  return res.json(beatGridStatus());
});

router.post('/library/beat-grids/cancel', requireAdmin, (_req, res) => {
  stopBeatGridBackfill();
  return res.json(beatGridStatus());
});

// Explicit whole-recording preparation. Uses the installed analyzer and a
// single in-flight grid request, independent of the normal tagging pass.
router.post('/library/track/:id/beat-grid', requireAdmin, async (req, res) => {
  const device = req.query.device ?? 'auto';
  if (device !== 'auto' && device !== 'cpu' && device !== 'gpu') {
    return res.status(400).json({ error: 'device must be auto, cpu or gpu' });
  }
  try {
    const id = String(req.params.id);
    const track = library.get(id);
    const name = track ? [track.title, track.artist].filter(Boolean).join(' — ') : id;
    queue.log('analyze', `Whole-track beat grid: preparing ${name}`);
    const result = await prepareWholeBeatGrid(id, device);
    queue.log(result.outcome === 'failed' || result.outcome === 'unavailable' ? 'warn' : 'analyze',
      result.outcome === 'measured' || result.outcome === 'reused'
        ? `Whole-track beat grid ${result.grid.status} for ${name}${'device' in result && result.device ? ` (${result.device})` : ''}`
        : `Whole-track beat grid ${result.outcome} for ${name}${'reason' in result ? `: ${result.reason}` : ''}`);
    const status = { measured: 200, reused: 200, missing: 404, unavailable: 503, conflict: 409, failed: 502 };
    return res.status(status[result.outcome]).json(result);
  } catch {
    return res.status(502).json({ outcome: 'failed', reason: 'Could not prepare the beat grid.' });
  }
});

router.post('/library/track/:id/stem-beats-cues', requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id);
    const track = library.get(id);
    const name = track ? [track.title, track.artist].filter(Boolean).join(' — ') : id;
    queue.log('analyze', `Stem Beats cues: preparing ${name}`);
    const result = await prepareStemBeatsCues(id);
    if (result.outcome === 'measured' || result.outcome === 'reused') {
      queue.log('analyze', result.cues.incoming.length || result.cues.outgoing.length
        ? `Stem Beats cues ready for ${name} (${result.cues.incoming.length} incoming, ${result.cues.outgoing.length} outgoing)`
        : `Stem Beats cue scan found no cues for ${name}`);
    } else {
      queue.log(result.outcome === 'failed' || result.outcome === 'unavailable' ? 'warn' : 'analyze',
        `Stem Beats cue prep ${result.outcome} for ${name}${'reason' in result ? `: ${result.reason}` : ''}`);
    }
    const status = { measured: 200, reused: 200, missing: 404, unavailable: 503, conflict: 409, failed: 502 };
    return res.status(status[result.outcome]).json(result);
  } catch {
    return res.status(502).json({ outcome: 'failed', reason: 'Could not prepare Stem Beats cues.' });
  }
});

router.get('/library/track/:id/stem-beats-pair/:incomingId', requireAdmin, async (req, res) => {
  return res.json(planStemBeatsPair(String(req.params.id), String(req.params.incomingId)));
});

// Exercise the exact windows before the live renderer consumes them.
router.post('/library/track/:id/stem-beats-pair/:incomingId/extract', requireAdmin, async (req, res) => {
  const plan = planStemBeatsPair(String(req.params.id), String(req.params.incomingId));
  if (plan.outcome !== 'ready') return res.status(409).json(plan);
  try {
    const result = await withStemBeatsWindows(plan, Date.now() + 240_000,
      async ({ outgoing, incoming }) => ({
        outcome: 'extracted',
        outgoingSamples: outgoing.endSample - outgoing.startSample,
        incomingSamples: incoming.endSample - incoming.startSample,
        model: outgoing.model,
      }));
    return res.json(result);
  } catch (error) {
    return res.status(502).json({ outcome: 'failed', reason: (error as Error).message });
  }
});

router.post('/library/track/:id/stem-beats-pair/:incomingId/audition', requireAdmin, async (req, res) => {
  const plan = planStemBeatsPair(String(req.params.id), String(req.params.incomingId));
  if (plan.outcome !== 'ready') return res.status(409).json(plan);
  try {
    const deadlineMs = Date.now() + 240_000;
    await withStemBeatsWindows(plan, deadlineMs, async ({ outgoing, incoming }) => {
      const destination = path.join(path.dirname(outgoing.directory), 'audition.wav');
      const answer = await requestStemBeatsAudition({
        timing: plan.timing,
        mix_style: plan.style,
        brightness: plan.brightness,
        outgoing, incoming, output: destination,
      }, deadlineMs);
      const clip = answer?.data?.stem_beats_audition as { path?: unknown; clip_sec?: unknown } | undefined;
      if (answer?.status !== 'ok' || clip?.path !== destination || typeof clip.clip_sec !== 'number') {
        throw new Error(answer?.reason ?? 'Stem Beats audition render failed.');
      }
      res.type('audio/wav');
      res.setHeader('Cache-Control', 'no-store');
      await pipeline(createReadStream(destination), res);
    });
  } catch (error) {
    if (!res.headersSent) return res.status(502).json({ outcome: 'failed', reason: (error as Error).message });
    res.destroy(error as Error);
  }
});

// `cursor` is an opaque base64 of `albumOffset:songIndexInAlbum`; nextCursor is
// null only at the end of the walk. A page that spends its scan budget before
// filling `limit` still hands back a cursor (possibly with no rows), so a
// tagged stretch longer than the budget never reads as "nothing untagged".
// `scope=language` uses the same Navidrome walk but includes rows without a
// completed language result, even when their mood tags are already present.
// `scope=needs` is the combined Needs-tags view: a row is included when either
// its mood tags or its language result is missing.
router.get('/library/untagged', requireAdmin, async (req, res) => {
  await library.load();
  const scope = req.query?.scope === 'language' || req.query?.scope === 'needs'
    ? req.query.scope
    : 'mood';
  const limit = Math.min(Math.max(parseIntSafe(req.query?.limit, 50) ?? 50, 1), 100);
  const cursor = decodeCursor(typeof req.query?.cursor === 'string' ? req.query.cursor : '');
  const startAlbumOffset = cursor.albumOffset;
  const startSongIndex = cursor.songIndex;

  const rows: LibrarySong[] = [];
  let nextCursor: string | null = null;
  let visited = 0;
  // Avoid pathological full-library walks per request. Checked per album and
  // per song, so one request stops where the budget runs out.
  const SCAN_BUDGET = 5000;
  const BATCH = 200;
  let albumOffset = startAlbumOffset;
  let songIndex = startSongIndex;

  try {
    outer: for (;;) {
      const albums = await subsonic.getAlbumList(albumOffset, BATCH);
      if (albums.length === 0) break;
      for (let i = 0; i < albums.length; i++) {
        const first = i === 0 ? songIndex : 0;
        if (visited >= SCAN_BUDGET) {
          nextCursor = encodeCursor({ albumOffset: albumOffset + i, songIndex: first });
          break outer;
        }
        const album = albums[i];
        let songs: LibrarySong[] = [];
        try { songs = await subsonic.getAlbum(album.id); } catch { songs = []; }
        // A failed or empty album still cost a request.
        if (songs.length <= first) visited++;
        for (let j = first; j < songs.length; j++) {
          if (visited >= SCAN_BUDGET) {
            nextCursor = encodeCursor({ albumOffset: albumOffset + i, songIndex: j });
            break outer;
          }
          const s = songs[j];
          visited++;
          const stored = scope === 'mood' ? null : library.get(s.id);
          const moodTagged = scope === 'language' ? true : library.has(s.id);
          // An explicit unknown result is still unresolved from an operator's
          // perspective. Keep it in the language and combined Needs-tags
          // queues so the operator can review or set it manually. Instrumental
          // is a valid terminal result and remains complete.
          const languageTagged = !!stored?.language && stored.language.mode !== 'unknown';
          const needsTag = scope === 'mood'
            ? !moodTagged
            : scope === 'language'
              ? !languageTagged
              : !moodTagged || !languageTagged;
          if (!needsTag) continue;
          const era = stored ?? library.get(s.id);
          rows.push({
            id: s.id,
            title: s.title,
            artist: s.artist,
            album: s.album,
            year: s.year ?? null,
            originalYear: era?.originalYear ?? null,
            originalYearSource: era?.originalYearSource ?? null,
            isCompilation: era?.isCompilation ?? null,
            eraUntrusted: era?.eraUntrusted ?? null,
            genre: s.genre ?? null,
            language: era?.language ?? null,
            languages: era?.language?.languages ?? [],
            duration: s.duration ?? null,
            moods: era?.moods ?? [],
            energy: era?.energy ?? null,
            source: era?.source ?? null,
            taggedAt: era?.taggedAt ?? null,
            bpm: era?.bpm ?? null,
            musicalKey: era?.musicalKey ?? null,
            loudnessLufs: era?.loudnessLufs ?? null,
            paceMean: era?.paceMean ?? null,
            instrumental: era ? isInstrumental({
              vocalRanges: era.vocalRanges,
              vocalRangesInvalid: era.vocalRangesInvalid,
              tailVocalRanges: era.tailVocalRanges,
              tailVocalRangesInvalid: era.tailVocalRangesInvalid,
            }) : null,
          });
          if (rows.length >= limit) {
            nextCursor = encodeCursor({
              albumOffset: albumOffset + i,
              songIndex: j + 1,
            });
            break outer;
          }
        }
      }
      if (albums.length < BATCH) break;
      albumOffset += albums.length;
      songIndex = 0;
    }
    res.json({ rows: blocklist.annotate(rows), nextCursor });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DB counts plus the LAST-KNOWN Navidrome total (null until someone has asked
// for a count). Never walks Navidrome; counting is the POST below (#1570).
router.get('/library/coverage', requireAdmin, async (_req, res) => {
  try {
    res.json(await coverage.get());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The operator's "Count library" button. A POST because it walks every album;
// returns at once with the pre-scan snapshot, which the caller polls.
router.post('/library/coverage/refresh', requireAdmin, async (_req, res) => {
  try {
    // Fire-and-forget: doScan() swallows its own failure and outlives any
    // sensible request timeout.
    coverage.refresh();
    res.json({ ok: true, coverage: await coverage.get() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The tracks behind the "Needs you" count, as an RFC4180 attachment
// (library-overview.exportAttentionCsv; the Era albums have their own CSV).
router.get('/library/attention/csv', requireAdmin, (_req, res) => {
  try {
    const csv = exportAttentionCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="needs-you-tracks.csv"');
    res.send(csv);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The stale-vector notice's action (#2313): mark the vectors whose Sound: line
// carries mood words a relabel-all moved, so the next tag run (or an Analyse run
// that re-embeds) rebuilds just those. Marking only: nothing is embedded here.
router.post('/library/vectors/mark-stale-sound', requireAdmin, async (_req, res) => {
  try {
    const marked = db.markForgottenSoundVectorsDirty();
    coverage.countVectors();
    res.json({ ok: true, marked, coverage: await coverage.get() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tracks acoustic analysis threw on, worst and most recent first. `excluded`
// counts the ones that have left every analysis scope (#1300).
router.get('/library/analysis-failures', requireAdmin, (req, res) => {
  try {
    const limit = parseIntSafe(req.query?.limit, 200);
    res.json({
      failures: db.analysisFailures(Math.min(1000, Math.max(1, limit))),
      excluded: db.analysisFailedCount(),
      maxAttempts: db.MAX_ANALYSIS_FAILURES,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Forget the failure history so the next pass retries. `{ id }` clears one
// track; no body clears all.
router.post('/library/analysis-failures/clear', requireAdmin, (req, res) => {
  try {
    const id = typeof req.body?.id === 'string' && req.body.id ? req.body.id : undefined;
    res.json({ ok: true, cleared: db.clearAnalysisFailures(id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// The tagger snapshot alone (same slicing as /settings' `tagger`), polled on the
// admin panel's fast loop so progress doesn't drag the heavy /settings payload.
router.get('/library/tagger', requireAdmin, (_req, res) => {
  res.json({ tagger: taggerView() });
});

// The current run's log after sequence number `after`, so a page polling every
// few seconds misses nothing. `run` is the id the cursor belongs to: a cursor
// from an earlier run reads the new one from its start. `log: null` = no run
// since the controller started (earlier runs are in the files below).
router.get('/library/tagger/log', requireAdmin, (req, res) => {
  // RunLog.since() sanitises the cursor: NaN or a negative reads from the start.
  const run = typeof req.query.run === 'string' ? req.query.run : null;
  res.json({ log: taggerLogSince(Number(req.query.after), run) });
});

// The kept run logs, newest first (state/tagger-logs/, the last ten runs).
router.get('/library/tagger/logs', requireAdmin, (_req, res) => {
  res.json({ logs: taggerLogFiles() });
});

// One run log as a text download. The id is checked against the writer's own
// name pattern, so nothing outside those files can be read through it.
router.get('/library/tagger/logs/:id', requireAdmin, (req, res) => {
  const file = taggerLogFile(req.params.id);
  if (!file) return res.status(404).json({ error: 'no such run log' });
  // A root keeps a hidden parent of the state dir (a clone under ~/.local, say)
  // out of sendFile's dotfile check, as util/audio-response.ts does. The headers
  // ride the file, so a file pruned since the check answers a plain 404.
  res.sendFile(path.basename(file), {
    root: path.dirname(file),
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${req.params.id}.log"`,
    },
  }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'no such run log' });
  });
});

// The admin "Analyze audio" button: bpm/key/intro plus CLAP vector backfill.
// Shares the tagger's single-flight state; stop via /tag-library/stop.
router.post('/library/analyze', requireAdmin, (req, res) => {
  if (tagger.running) return res.status(409).json({ error: 'a tagger/analyzer run is already active', tagger });
  const limit = parseIntSafe(req.body?.limit, null);
  // `vocal:true` (#646) forces the Demucs vocal pass; a vocal run leaves audio at
  // its env default so the two backfills stay independently triggerable.
  const vocal = req.body?.vocal === true;
  startAnalyzer({ limit: limit ?? undefined, audio: vocal ? undefined : true, vocal: vocal || undefined });
  res.json({ ok: true, tagger });
});

// Walk Navidrome and prune rows for tracks that no longer exist there. Usable
// at 100% coverage; shares the tagger's single-flight slot.
router.post('/library/reconcile', requireAdmin, (req, res) => {
  if (tagger.running) return res.status(409).json({ error: 'a tagger/analyzer run is already active', tagger });
  startReconcile({
    confirmReplaced: parseReplacedAnswer(req.body?.confirmReplaced),
    acceptReplaced: parseReplacedAnswer(req.body?.acceptReplaced),
    // Remove the rows a walk held back (a mass removal, music/prune-policy.ts).
    confirmPrune: req.body?.confirmPrune === true,
  });
  res.json({ ok: true, tagger });
});

// Delete library.db entirely and reopen an empty one; coverage's Navidrome
// `total` is untouched. Refused while a run holds the single-flight slot,
// since deleting the file under the child would corrupt it.
router.post('/library/reset', requireAdmin, async (_req, res) => {
  if (tagger.running) return res.status(409).json({ error: 'a tagger/analyzer run is already active', tagger });
  try {
    await library.reset();
    // No coverage.refresh() here: a reset wipes library.db, not the music
    // server, so the only figure refresh() recomputes cannot have changed.
    queue.log('warn', 'library reset: wiped all tagging data (tags, embeddings, acoustics, enrichment)');
    res.json({ ok: true });
  } catch (err) {
    queue.log('error', `/library/reset failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Single-track refresh through the bulk pipeline: resolve metadata (body wins)
// → refresh enrichment → re-embed → tagBatch. Always the LLM, never
// propagation; the enrichment/embedding steps are best-effort. An answer with no
// usable mood comes back `untaggable: true` and leaves the track untagged.
router.post('/library/retag', requireAdmin, async (req, res) => {
  const id = req.body?.id;
  if (!id || typeof id !== 'string') return res.status(400).json({ error: 'id is required' });
  try {
    await library.load();
    let song = req.body || {};
    if (!song.title || !song.artist) {
      const found = await subsonic.search(`${song.title || ''} ${song.artist || ''}`.trim() || id, { songCount: 25 });
      const hit = (found || []).find((s) => s.id === id);
      if (hit) song = { ...hit, ...song };
    }
    if (!song.title) return res.status(404).json({ error: 'track metadata not found' });

    const embedCfg = settings.get().embedding ?? {};
    const enrichCfg = embedCfg.enrichment ?? {};
    // Tri-state gate shared with tag-library.phaseEnrich: true always enriches,
    // false never, unset enriches when a Last.fm key is present (#532).
    const lastfmEnabled = lastfm.lastfmEnrichEnabled(enrichCfg.lastfmTags, lastfm.hasLastfmKey());
    const trackTagsOn = lastfm.lastfmTrackTagsEnabled(enrichCfg, lastfm.hasLastfmKey());
    const lyricsEnabled = enrichCfg.lyrics !== false;

    // 1. Ensure the track row exists so the upserts below have a row to attach to.
    db.upsertTrackMeta(id, {
      title: song.title,
      artist: song.artist,
      album: song.album,
      year: song.year ?? null,
      genres: subsonic.songGenres(song),
    });

    // Seed from the row: a retag that fetches nothing, or is answered with
    // nothing, leaves the stored list alone. Only tags replace it, by the bulk
    // pass's rules: recordLastfmTrackTags with track tags on, listAfterArtistLookup
    // with them off (#2295).
    let lastfmTags: string[] | null = db.getTrack(id)?.lastfmTags ?? null;
    let lyricExcerpt: string | null = null;
    let lyricLanguage: string | null = null;
    if (lastfmEnabled && song.artist) {
      try {
        // Same source as the bulk tagger: direct Last.fm when a key is present,
        // else Navidrome's getArtistInfo2 (#532). With track tags on, the same
        // merge and the same write as its track pass: the upsert below then sees
        // an unchanged list and leaves the stamp alone. A key Last.fm refuses is
        // said once, in the bulk run's words, and the second lookup isn't sent. A
        // key refused earlier in the process sends nothing, and the click still
        // says why.
        const gate = lastfm.createLastfmKeyGate((refusal, remembered) =>
          queue.log('warn', `/library/retag ${id}: ${lastfmKeySkippedLine(refusal, remembered)}`));
        if (trackTagsOn) {
          lastfmTags = db.recordLastfmTrackTags(id, await lastfm.getMergedTags(song.artist, song.title, { count: 10, gate }));
        } else {
          lastfmTags = listAfterArtistLookup(lastfmTags, await lastfm.getArtistTags(song.artist, { count: 10, gate }));
        }
      } catch (err) {
        queue.log('warn', `/library/retag enrich(lastfm) ${id}: ${err.message}`);
      }
    }
    if (lyricsEnabled) {
      try {
        const evidence = await subsonic.getLyricsEvidence(id);
        if (typeof evidence?.text === 'string' && evidence.text.trim()) lyricExcerpt = evidence.text.trim();
        lyricLanguage = evidence?.taggedLanguage || null;
      } catch (err) {
        queue.log('warn', `/library/retag enrich(lyrics) ${id}: ${err.message}`);
      }
    }
    if (lastfmEnabled || lyricsEnabled) {
      db.upsertTrackEnrichment(id, {
        lastfmTags: lastfmTags && lastfmTags.length ? lastfmTags : null,
        lyricExcerpt,
        lyricLanguage,
      });
    }

    // 2a. The album's Discogs genres and styles (opt-in), asked again: the
    // bulk pass's lookup and write, for every track of the album, since the
    // answer is the album's. A failure keeps what the rows hold.
    if (discogsTagsEnabled(enrichCfg)) {
      try {
        const rows = db.discogsAlbumRows();
        const self = rows.find((r) => r.id === id);
        const search = self ? albumSearchFor(self) : null;
        if (self && search) {
          const key = discogsAlbumKey(self);
          const answer = await answerDiscogsAlbum(discogsAlbumJob(key, search, rows.filter((r) => discogsAlbumKey(r) === key)));
          for (const w of answer.writes) db.recordDiscogsTags(w.ids, { tags: w.tags, ref: w.ref, via: w.via });
          if (answer.error) queue.log('warn', `/library/retag enrich(discogs) ${id}: ${answer.error.reason}`);
        }
      } catch (err) {
        queue.log('warn', `/library/retag enrich(discogs) ${id}: ${err.message}`);
      }
    }

    // 2b. Refresh the original-year resolution (best-effort, #842). Retag counts as
    // an explicit refresh, so a prior miss is retried.
    if (enrichCfg.originalYear !== false) {
      try {
        const t = db.getTrack(id);
        if (t && musicbrainz.needsOriginalYearLookup(t, true)) {
          const outcome = await lookupOriginalYearAnySource({
            title: song.title,
            artist: song.artist,
            mbid: song.musicBrainzId || null,
            year: Number(song.year) || null,
          });
          db.recordOriginalYearOutcome(id, outcome);
          if (outcome.kind === 'error') queue.log('warn', `/library/retag enrich(originalYear) ${id}: ${outcome.reason}`);
        }
      } catch (err) {
        queue.log('warn', `/library/retag enrich(originalYear) ${id}: ${err.message}`);
      }
    }

    // The stored row as the steps above left it (enrichment, original year), for
    // the embed and the tagger alike. Retag measures nothing, so its acoustics
    // are what the analyzer last wrote.
    const rec = db.getTrack(id);

    // 3. Re-embed (best-effort).
    if (embedCfg.enabled !== false && embeddings.isAvailable()) {
      try {
        // Same acoustics + era inputs as the bulk path (#1246): this must
        // produce the SAME text phaseEmbed would, or the track drifts in KNN space.
        const eraYear = resolveEraYear(
          rec?.year ?? song.year, rec?.originalYear ?? null, rec?.yearUntrusted ?? null,
        );
        const acoustics = rec ? embeddings.trackAcoustics(rec) : null;
        const text = embeddings.formatTrackText(
          {
            title: song.title,
            artist: song.artist,
            album: song.album,
            year: song.year ?? null,
            genres: subsonic.songGenres(song),
            eraYear,
          },
          { lastfmTags, lyricExcerpt },
          acoustics,
        );
        // Must match the task-prefix mode the rest of the index was built in.
        const textMode = embeddings.resolveIndexTextMode(
          db.getEmbeddingMeta()?.textMode,
          db.vectorCount(),
        );
        const [vec] = await embeddings.embedDocTexts([text], textMode);
        if (vec) db.upsertTrackVector(id, vec, eraYear, embeddings.soundWords(acoustics));
      } catch (err) {
        queue.log('warn', `/library/retag embed ${id}: ${err.message}`);
      }
    }

    // 4. Tag, always through the LLM: an operator press skips the bulk run's
    // untaggable memory. The input and the write are the bulk path's own
    // (tagInputFor, recordTagAnswer), so the model hears the same evidence
    // (#2281), an empty answer is left untagged and marked here too, never saved
    // as a tag (#2283), an answer with no energy is not saved at all (#2488),
    // and the measured stamp is the same one. Step 1 wrote the
    // row this input is built from.
    if (!rec) return res.status(404).json({ error: 'track metadata not found' });
    const input = tagInputFor(rec);
    const [result] = await tagBatch([input]);
    const outcome = recordTagAnswer(id, input, result, {
      source: 'llm',
      promptHash: tagPromptStamp(),
      model: tagModelLabel(),
    });
    if (outcome === 'untaggable') {
      queue.log(
        'info',
        `/library/retag ${id}: untaggable (${result.offVocab ? 'every mood was outside the vocabulary' : "the model couldn't tell"}), left untagged`,
      );
      return res.json({ id, moods: [], energy: null, untaggable: true });
    }
    if (outcome === 'no-energy') {
      // Moods but no energy (#2488): nothing saved, the stored tags stand.
      queue.log('warn', `/library/retag ${id}: the model named moods but no energy, nothing saved`);
      return res.status(502).json({ error: 'the model named moods but no energy · nothing saved, try again' });
    }
    const tagged = library.get(id);
    res.json({ id, moods: result.moods, energy: result.energy, taggedAt: tagged?.taggedAt });
  } catch (err) {
    queue.log('error', `/library/retag failed: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Operator-set tags, no LLM. `moods: []` clears them; `applyToAlbum` resolves
// the album server-side and tags every track (#336). Moods are restricted to
// the live vocabulary so manual rows feed songsByMood() like LLM-tagged ones.
router.post(
  '/library/manual-tag',
  requireAdmin,
  // The mood vocabulary is operator-editable, so the schema cannot exist until
  // the request does.
  validateBodyAsync(() => manualTagSchema({ moodNames: settings.moodVocab() }), {
    messages: 'verbatim',
  }),
  async (req, res) => {
    const { id, moods, energy, applyToAlbum } = req.body as ManualTagBody;
    const clearing = moods.length === 0;

    try {
      await library.load();

      // Subsonic first (carries albumId), library-db row as fallback.
      let song: LibrarySong | null = null;
      try { song = await subsonic.getSong(id); } catch {}
      if (!song) {
        const row = db.getTrack(id);
        if (row) song = { id: row.id, title: row.title, artist: row.artist, album: row.album, year: row.year, genre: row.genre, duration: row.durationSec };
      }
      if (!song) return res.status(404).json({ error: 'track not found' });

      let targets: LibrarySong[] = [song];
      if (applyToAlbum) {
        if (!song.albumId) return res.status(404).json({ error: 'album not resolvable for this track' });
        targets = await subsonic.getAlbum(song.albumId);
        if (!targets.length) return res.status(404).json({ error: 'album has no tracks' });
      }

      for (const t of targets) {
        // An album sibling may be new to library-db; the row has to exist first.
        db.upsertTrackMeta(t.id, {
          title: t.title,
          artist: t.artist,
          album: t.album,
          year: t.year ?? null,
          genres: subsonic.songGenres(t),
          duration: t.duration ?? null,
        });
        if (clearing) {
          db.clearTrackTags(t.id);
        } else {
          db.upsertTrackTags(t.id, {
            moods,
            energy,
            source: 'manual',
            confidence: 1,
          });
        }
      }

      const scope = applyToAlbum ? `album "${song.album}" (${targets.length} tracks)` : `"${song.title}"`;
      queue.log('info', clearing
        ? `manual-tag: cleared tags on ${scope}`
        : `manual-tag: ${scope} → [${moods.join(', ')}] energy=${energy ?? '—'}`);

      res.json({
        ok: true,
        updated: targets.length,
        cleared: clearing,
        album: applyToAlbum ? (song.album ?? null) : null,
        tracks: targets.map(t => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          moods: clearing ? [] : moods,
          energy: clearing ? null : energy,
        })),
      });
    } catch (err) {
      queue.log('error', `/library/manual-tag failed: ${err.message}`);
      res.status(500).json({ error: err.message });
    }
  },
);

// Operator-set language evidence. The input accepts a display name or an ISO
// code, but storage always uses a validated ISO 639-3 code. `null` clears only
// a manual override; automatic results are never destroyed by this endpoint.
router.post(
  '/library/manual-language',
  requireAdmin,
  validateBodyAsync(() => manualLanguageSchema, { messages: 'verbatim' }),
  async (req, res) => {
    const { id, language, applyToAlbum } = req.body as ManualLanguageBody;
    const code = language === null ? null : (canonicalLanguage(language) ?? null);
    if (language !== null && code === null) return res.status(400).json({ error: 'language must be a valid ISO 639 language name or code' });
    try {
      await library.load();
      let song: LibrarySong | null = null;
      try { song = await subsonic.getSong(id); } catch {}
      if (!song) {
        const row = db.getTrack(id);
        if (row) song = { id: row.id, title: row.title, artist: row.artist, album: row.album, year: row.year, genre: row.genre, duration: row.durationSec };
      }
      if (!song) return res.status(404).json({ error: 'track not found' });

      let targets: LibrarySong[] = [song];
      if (applyToAlbum) {
        if (!song.albumId) return res.status(404).json({ error: 'album not resolvable for this track' });
        targets = await subsonic.getAlbum(song.albumId);
        if (!targets.length) return res.status(404).json({ error: 'album has no tracks' });
      }
      for (const t of targets) {
        db.upsertTrackMeta(t.id, {
          title: t.title,
          artist: t.artist,
          album: t.album,
          year: t.year ?? null,
          genres: subsonic.songGenres(t),
          duration: t.duration ?? null,
        });
        if (code === null) {
          db.clearManualTrackLanguage(t.id);
        } else {
          const mode = code === 'zxx' ? 'instrumental' : code === 'und' || code === 'xxx' ? 'unknown' : 'single';
          db.upsertTrackLanguage(t.id, {
            primaryLanguage: mode === 'single' ? code : null,
            languages: mode === 'single' ? [code] : [],
            mode,
            source: 'manual',
            confidence: 'high',
            contractVersion: LANGUAGE_TAG_CONTRACT_VERSION,
            model: null,
          });
        }
      }
      const scope = applyToAlbum ? `album "${song.album}" (${targets.length} tracks)` : `"${song.title}"`;
      queue.log('info', code === null
        ? `manual-language: cleared override on ${scope}`
        : `manual-language: ${scope} → ${code}`);
      res.json({
        ok: true,
        updated: targets.length,
        cleared: code === null,
        language: code,
        tracks: targets.map(t => ({ id: t.id, language: code })),
      });
    } catch (err) {
      queue.log('error', `/library/manual-language failed: ${err.message}`);
      res.status(500).json({ error: err.message });
    }
  },
);

// The operator's manual era override (#1418). Automatic resolution only runs for
// albums Navidrome flags as compilations, which reissue anthologies do not set.
// `originalYear: null` clears the override and returns the track to automatic.
router.post(
  '/library/original-year',
  requireAdmin,
  // The factory form, not a schema built once at module load: the upper bound
  // is "next year", so a long-running controller must not freeze it in December.
  validateBodyAsync(() => originalYearSchema(), { messages: 'verbatim' }),
  async (req, res) => {
    const { id, originalYear, applyToAlbum } = req.body as OriginalYearBody;

    try {
      await library.load();

      // Subsonic first (albumId), then the library-db row.
      let song: LibrarySong | null = null;
      try { song = await subsonic.getSong(id); } catch {}
      if (!song) {
        const row = db.getTrack(id);
        if (row) song = { id: row.id, title: row.title, artist: row.artist, album: row.album, year: row.year, genre: row.genre, duration: row.durationSec };
      }
      if (!song) return res.status(404).json({ error: 'track not found' });

      let targets: LibrarySong[] = [song];
      if (applyToAlbum) {
        if (!song.albumId) return res.status(404).json({ error: 'album not resolvable for this track' });
        targets = await subsonic.getAlbum(song.albumId);
        if (!targets.length) return res.status(404).json({ error: 'album has no tracks' });
      }

      for (const t of targets) {
        db.upsertTrackMeta(t.id, {
          title: t.title,
          artist: t.artist,
          album: t.album,
          year: t.year ?? null,
          genres: subsonic.songGenres(t),
          duration: t.duration ?? null,
        });
        db.setManualOriginalYear(t.id, originalYear);
      }

      const scope = applyToAlbum ? `album "${song.album}" (${targets.length} tracks)` : `"${song.title}"`;
      queue.log('info', originalYear == null
        ? `original-year: cleared the override on ${scope} — back to automatic resolution`
        : `original-year: ${scope} → ${originalYear}`);

      res.json({
        ok: true,
        updated: targets.length,
        originalYear,
        cleared: originalYear == null,
        album: applyToAlbum ? (song.album ?? null) : null,
        tracks: targets.map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          year: t.year ?? null,
          // Echoed back so the editor shows the effect rather than the input.
          eraYear: db.resolvedEraYearForTrack(t.id),
        })),
      });
    } catch (err) {
      queue.log('error', `/library/original-year failed: ${err.message}`);
      res.status(500).json({ error: err.message });
    }
  },
);
