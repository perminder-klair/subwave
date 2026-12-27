import { claimStemCacheGate } from '../music/stem-cache-gate.js';
import { Router } from 'express';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { config } from '../config.js';
import { requireAdmin } from '../middleware/auth.js';
import { queue } from '../broadcast/queue.js';
import type { QueueItem } from '../broadcast/queue/types.js';
import * as subsonic from '../music/subsonic.js';
import { fetchWithTimeout } from '../util/fetch-timeout.js';
import { SharedWork } from '../util/shared-work.js';
import { detailedTrackPeaks, MAX_BARS } from '../music/track-peaks.js';
import * as settings from '../settings.js';
import * as stemCache from '../music/stem-cache.js';
import { pendingStemCueInSec, seamOverlapSec, stemOutgoingLeadSec } from '../broadcast/queue/pure.js';
import { cachedStemBeatsCues, cachedWholeBeatGrid, cachedWholeBeatGridEvidence, cachedWholeBeatGridRevision } from '../music/whole-beat-grid.js';
import { planStemBeatsPair } from '../music/stem-beats-pair.js';
import { regularStemBlendsEnabled, stemBeatsEnabled, stemMixesOn } from '../broadcast/regular-stem-mode.js';
import * as libraryDb from '../music/library-db.js';
import * as library from '../music/library.js';
import { blendOutro, planRegularStemBlend } from '../broadcast/regular-stem-plan.js';

const RATE = 8_000;
const BIN_SAMPLES = 800;
const FRAME_BYTES = 4;
const MAX_INPUT_BYTES = 256 * 1024 * 1024;
const MAX_PCM_BYTES = 64 * 1024 * 1024;
// The longest track decodePeaks can finish (about 35 min): past it the PCM
// limit stops the decode after the whole of that has been read for nothing.
const MAX_DECODE_SEC = MAX_PCM_BYTES / (RATE * FRAME_BYTES);
const MAX_CACHE = 128;
type Peaks = { durationSec: number; peaks: number[]; beatsMs?: number[]; downbeatsMs?: number[] };

const cache = new Map<string, Peaks>();
const decodes = new SharedWork<Peaks>();

function transitionTimingFor(id: string, listenerDelayMs = 0) {
  const pairs = [
    // Keep showing the transition that is currently airing until its clip ends.
    { outgoing: queue.history[0], incoming: queue.current, phase: 'active' as const },
    { outgoing: queue.current, incoming: queue.upcoming[0], phase: 'upcoming' as const },
  ];
  for (const { outgoing, incoming, phase } of pairs) {
    const blend = outgoing?.stemBlend;
    if (!outgoing?.track?.id || !incoming?.track?.id || !incoming.stemSeam || !blend) continue;
    const incomingId = blend.incomingTrackId ?? blend.preview?.incomingTrackId;
    if (!incomingId || incomingId !== incoming.track.id
        || (outgoing.track.id !== id && incoming.track.id !== id)) continue;
    const clipSec = Number(blend.clipSec);
    const leadSec = Number(outgoing.track.crossSec);
    if (!(Number.isFinite(clipSec) && clipSec > 0 && Number.isFinite(leadSec) && leadSec >= 0)) continue;
    const outgoingLeadSec = stemOutgoingLeadSec(outgoing);
    const observedLead = blend.leadPath ? queue.stemOutputStartedAt(blend.leadPath) : undefined;
    const observedEntry = queue.stemOutputStartedAt(blend.entryPath ?? blend.clipPath);
    const clipStartMs = observedEntry != null ? observedEntry - outgoingLeadSec * 1000
      : observedLead ?? (phase === 'active' ? Date.parse(incoming.startedAt ?? '') - outgoingLeadSec * 1000 : NaN);
    if (Number.isFinite(clipStartMs) && Date.now() - clipStartMs >= clipSec * 1000 + listenerDelayMs) continue;
    const incomingCueSec = incoming.stemCueInSec ?? incoming.cueInSec ?? blend.inCueSec;
    const incomingPlayableSec = queue.playableSecOf(incoming);
    return {
      phase,
      kind: blend.kind ?? 'stem-blend',
      outgoingId: outgoing.track.id,
      incomingId,
      clipSec,
      leadSec,
      forecastOffsetSec: outgoingLeadSec,
      beatsPlayback: blend.beatsPlayback,
      regular: blend.regular,
      preview: blend.preview,
      outgoingCueSec: blend.outCueSec,
      incomingCueSec,
      outgoingPlayableSec: queue.playableSecOf(outgoing),
      incomingNativeDurationSec: incomingPlayableSec == null ? 0
        : Math.max(0, incomingPlayableSec - pendingStemCueInSec(incoming)),
      startedAt: phase === 'active' ? incoming.startedAt ?? null : null,
      clipAiredAt: Number.isFinite(clipStartMs) ? new Date(clipStartMs).toISOString() : undefined,
    };
  }
  return null;
}

function medianGridBpm(beatsMs: readonly number[], endMs: number, edge: 'head' | 'tail'): number | null {
  const beats = beatsMs.filter(at => at >= 0 && at <= endMs);
  const window = edge === 'head' ? beats.slice(0, 33) : beats.slice(-33);
  const intervals = window.slice(1).map((at, i) => at - window[i])
    .filter(ms => ms >= 200 && ms <= 3000).sort((a, b) => a - b);
  if (intervals.length < 4) return null;
  const middle = Math.floor(intervals.length / 2);
  return 60_000 / (intervals.length % 2 ? intervals[middle] : (intervals[middle - 1] + intervals[middle]) / 2);
}

// A track's own edges, as the desk header and the queue rows both judge them:
// whether its head and its tail hold a grid a stem window can use. Stem mixes
// read the whole-track grid; with them off it is the analysis bars. Also hands
// back what it read, for a caller that goes on to judge a pair.
function trackEdgeReadiness(id: string) {
  const grid = cachedWholeBeatGrid(id);
  const track = libraryDb.getTrack(id);
  const outro = track ? blendOutro(track.outro, library.get(id)?.outro) : null;
  const stemMixes = stemMixesOn();
  const headGrid = stemMixes ? (grid?.downbeatsMs.length ?? 0) >= 9 : !!track?.bars?.length;
  const tailGrid = stemMixes
    ? !!grid && !!outro && medianGridBpm(grid.beatsMs, outro.startMs, 'tail') != null
    : !!outro?.bars?.length;
  return { grid, track, outro, headGrid, tailGrid };
}

// Whether a track's prepared Stem Beats cues on one side hold a usable cue:
// unknown until the track has been prepared at all.
function cueReadiness(id: string | undefined, side: 'incoming' | 'outgoing') {
  const cues = id ? cachedStemBeatsCues(id)?.cues : null;
  return cues ? cues[side].some(cue => cue.timingValidated !== false)
    ? 'suitable' as const : 'unavailable' as const : 'unknown' as const;
}

// The kind of rendered clip armed from OUTGOING into INCOMING, or null when
// none is: the clip names INCOMING, and INCOMING carries the stem seam.
function armedClipKind(
  outgoing: Pick<QueueItem, 'stemBlend'> | null | undefined,
  incoming: Pick<QueueItem, 'track' | 'stemSeam'> | null | undefined,
) {
  const blend = outgoing?.stemBlend;
  const armedId = blend?.incomingTrackId ?? blend?.preview?.incomingTrackId;
  if (!incoming?.stemSeam || !incoming.track?.id || armedId !== incoming.track.id) return null;
  return blend?.kind ?? 'stem-blend';
}

function stemReadiness(currentId: string, nextId: string | undefined, transition: { outgoingId: string; incomingId: string; kind: string } | null) {
  const incomingCue = cueReadiness(nextId, 'incoming');
  const outgoingCue = cueReadiness(currentId, 'outgoing');
  const {
    grid: currentGrid, track: currentTrack, outro,
    headGrid: currentHeadGrid, tailGrid: currentTailGrid,
  } = trackEdgeReadiness(currentId);
  if (!nextId || !currentTrack) return {
    currentHeadGrid, currentTailGrid, incomingCue, outgoingCue, regular: 'unknown' as const, stemBeats: 'unknown' as const,
  };

  const incomingGrid = cachedWholeBeatGrid(nextId);
  const incomingTrack = libraryDb.getTrack(nextId);
  const matched = transition?.outgoingId === currentId && transition.incomingId === nextId;
  let regularSuitable = false;
  if (regularStemBlendsEnabled() && incomingTrack
      && settings.getEffectivePersona()?.djMode) {
    regularSuitable = !!(currentGrid && incomingGrid
      && planRegularStemBlend({ ...currentTrack, outro }, incomingTrack, currentGrid, incomingGrid));
  }
  let beatsSuitable = false;
  if (stemBeatsEnabled()
      && !!settings.getEffectivePersona()?.djMode) {
    beatsSuitable = planStemBeatsPair(currentId, nextId).outcome === 'ready';
  }
  return {
    currentHeadGrid, currentTailGrid, incomingCue, outgoingCue,
    regular: matched && transition?.kind === 'stem-blend' ? 'verified' as const
      : regularSuitable ? 'suitable' as const : 'unavailable' as const,
    stemBeats: matched && transition?.kind === 'stem-beats' ? 'verified' as const
      : beatsSuitable ? 'suitable' as const : 'unavailable' as const,
  };
}

function queueTrackReadiness(id: string) {
  const { grid, track, headGrid, tailGrid } = trackEdgeReadiness(id);
  return {
    headGrid: grid || track ? headGrid ? 'suitable' as const : 'unavailable' as const : 'unknown' as const,
    tailGrid: grid || track ? tailGrid ? 'suitable' as const : 'unavailable' as const : 'unknown' as const,
    cueIn: cueReadiness(id, 'incoming'),
    cueOut: cueReadiness(id, 'outgoing'),
  };
}

type QueueTrackReadiness = ReturnType<typeof queueTrackReadiness>;
type QueuePairStatus = {
  id: string;
  outgoingId: string | null;
  headGrid: QueueTrackReadiness['headGrid'];
  tailGrid: QueueTrackReadiness['tailGrid'];
  cueIn: QueueTrackReadiness['cueIn'];
  cueOut: QueueTrackReadiness['cueOut'];
  blend: 'unavailable' | 'suitable' | 'verified' | 'unknown';
  stemBeats: 'unavailable' | 'suitable' | 'verified' | 'unknown';
};
let queueStatusSnapshot: QueuePairStatus[] = [];
let queueStatusRefreshAt = 0;
let queueStatusRefreshing = false;

async function refreshQueueStatusSnapshot() {
  if (queueStatusRefreshing) return;
  queueStatusRefreshing = true;
  try {
    const items = queue.upcoming.slice(0, 8);
    const rows: QueuePairStatus[] = [];
    for (let index = 0; index < items.length; index++) {
      // Let audio events, queue operations and other HTTP requests run between
      // pairs. A queue status refresh is advisory and must never monopolize the
      // controller's event loop.
      await new Promise<void>(resolve => setImmediate(resolve));
      const incoming = items[index]!;
      const incomingId = incoming.track?.id;
      if (!incomingId) continue;
      const outgoing = index === 0 ? queue.current : items[index - 1];
      const outgoingId = outgoing?.track?.id;
      const kind = armedClipKind(outgoing, incoming);
      const pair = outgoingId ? stemReadiness(outgoingId, incomingId,
        kind ? { outgoingId, incomingId, kind } : null) : null;
      const incomingReadiness = queueTrackReadiness(incomingId);
      rows.push({ id: incomingId, outgoingId: outgoingId ?? null, headGrid: incomingReadiness.headGrid,
        tailGrid: incomingReadiness.tailGrid,
        cueIn: incomingReadiness.cueIn, cueOut: incomingReadiness.cueOut,
        blend: pair?.regular ?? 'unknown', stemBeats: pair?.stemBeats ?? 'unknown' });
    }
    queueStatusSnapshot = rows;
  } catch (error) {
    console.warn('[mixing-desk] queue readiness refresh failed:', error);
  } finally {
    queueStatusRefreshing = false;
  }
}

function visibleTrack(id: string): boolean {
  return [queue.current, ...queue.upcoming, ...queue.history].some(item => item?.track?.id === id);
}

function waveformPeaksFromPcm(pcm: Buffer): Peaks {
  const frames = Math.floor(pcm.length / FRAME_BYTES);
  const peaks: number[] = [];
  for (let start = 0; start < frames; start += BIN_SAMPLES) {
    let peak = 0;
    const end = Math.min(frames, start + BIN_SAMPLES);
    for (let frame = start; frame < end; frame++) {
      const offset = frame * FRAME_BYTES;
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(offset)) / 32768,
        Math.abs(pcm.readInt16LE(offset + 2)) / 32768);
    }
    peaks.push(peak);
  }
  return { durationSec: frames / RATE, peaks };
}

async function decodePeaks(id: string, signal: AbortSignal): Promise<Peaks> {
  const source = await fetchWithTimeout(subsonic.getRawStreamUrl(id), {
    timeoutMs: 5 * 60_000, bodyDeadline: true, signal,
  });
  const contentType = source.headers.get('content-type')?.toLowerCase() ?? '';
  if (!source.ok || !source.body || contentType.includes('json') || contentType.includes('xml') || contentType.startsWith('text/')) {
    throw new Error('The track audio could not be loaded.');
  }
  if (Number(source.headers.get('content-length')) > MAX_INPUT_BYTES) throw new Error('The track is too large to visualize.');

  const decoder = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-map', '0:a:0', '-vn',
    '-ac', '2', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], { signal });
  const chunks: Buffer[] = [];
  const stderr: Buffer[] = [];
  let inputBytes = 0;
  let outputBytes = 0;
  let stderrBytes = 0;
  decoder.stderr.on('data', (chunk: Buffer) => {
    if (stderrBytes < 16_384) {
      const kept = chunk.subarray(0, 16_384 - stderrBytes);
      stderr.push(kept);
      stderrBytes += kept.length;
    }
  });
  const output = (async () => {
    for await (const chunk of decoder.stdout) {
      outputBytes += chunk.length;
      if (outputBytes > MAX_PCM_BYTES) throw new Error('The track is too long to visualize.');
      chunks.push(Buffer.from(chunk));
    }
  })();
  const closed = new Promise<void>((resolve, reject) => {
    decoder.once('error', reject);
    decoder.once('close', code => code === 0 ? resolve() : reject(new Error(
      Buffer.concat(stderr).toString('utf8').trim() || `Audio decoder exited with ${code}`,
    )));
  });
  const input = pipeline(Readable.from((async function* () {
    for await (const chunk of source.body as unknown as AsyncIterable<Uint8Array>) {
      inputBytes += chunk.byteLength;
      if (inputBytes > MAX_INPUT_BYTES) throw new Error('The track is too large to visualize.');
      yield chunk;
    }
  })()), decoder.stdin);
  try {
    await Promise.all([output, input, closed]);
    const result = waveformPeaksFromPcm(Buffer.concat(chunks));
    if (!(result.durationSec > 0)) throw new Error('The track has no usable audio.');
    return result;
  } catch (error) {
    decoder.kill('SIGKILL');
    throw error;
  }
}

function loadPeaks(id: string, signal: AbortSignal): Promise<Peaks> {
  const saved = cache.get(id);
  if (saved) {
    cache.delete(id);
    cache.set(id, saved);
    return Promise.resolve(saved);
  }
  return decodes.run(id, signal, async stop => {
    const value = await decodePeaks(id, stop);
    cache.set(id, value);
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
    return value;
  });
}

type PreviewRole = 'outgoing' | 'incoming';
type PreviewStem = 'drums' | 'bass' | 'other' | 'vocals';

async function extractedStemPreviewFile(
  outgoingId: string, incomingId: string, role: PreviewRole, stem: PreviewStem, kind: 'stem-beats' | 'stem-blend',
) {
  const pair = [
    { outgoing: queue.current, incoming: queue.upcoming[0] },
    { outgoing: queue.history[0], incoming: queue.current },
  ].find(({ outgoing, incoming }) => {
    const blend = outgoing?.stemBlend;
    const preview = blend?.kind === kind ? blend.preview : null;
    return outgoing?.track?.id === outgoingId && incoming?.track?.id === incomingId && incoming.stemSeam === true
      && preview?.outgoingTrackId === outgoingId && preview.incomingTrackId === incomingId;
  });
  const preview = pair?.outgoing?.stemBlend?.preview;
  if (!preview) return null;
  const evidence = role === 'outgoing' ? preview.outgoing : preview.incoming;
  const root = path.resolve(stemCache.stemsRoot(), 'stembeats', 'pick-time');
  const directory = path.resolve(preview.directory);
  const windowDirectory = path.resolve(evidence.directory);
  if (!directory.startsWith(`${root}${path.sep}`) || !path.basename(directory).startsWith('.pick-')
      || path.dirname(windowDirectory) !== directory || (role === 'outgoing' ? evidence.side !== 'tail' : evidence.side !== 'head')) return null;
  try {
    const [workspace, window, markerText, evidenceText] = await Promise.all([
      lstat(directory), lstat(windowDirectory), readFile(path.join(directory, '.stem-beats-preview.json'), 'utf8'),
      readFile(path.join(windowDirectory, `${evidence.side}-stem-beats.json`), 'utf8'),
    ]);
    const marker = JSON.parse(markerText) as { expiresAt?: unknown };
    const stored = JSON.parse(evidenceText) as { side?: unknown; startSample?: unknown; endSample?: unknown; source?: { sha256?: unknown; bytes?: unknown } };
    if (workspace.isSymbolicLink() || !workspace.isDirectory() || window.isSymbolicLink() || !window.isDirectory()
        || typeof marker.expiresAt !== 'number' || marker.expiresAt <= Date.now()
        || stored.side !== evidence.side || stored.startSample !== evidence.startSample || stored.endSample !== evidence.endSample
        || stored.source?.sha256 !== evidence.source.sha256 || stored.source?.bytes !== evidence.source.bytes) return null;
    const file = path.join(windowDirectory, `${evidence.side}-${stem}.flac`);
    const audio = await lstat(file);
    return !audio.isSymbolicLink() && audio.isFile() && audio.size > 0 && audio.size <= 64 * 1024 * 1024 ? file : null;
  } catch { return null; }
}

async function stemBlendPreviewFile(outgoingId: string, incomingId: string, role: PreviewRole, stem: PreviewStem) {
  const pair = [
    { outgoing: queue.current, incoming: queue.upcoming[0] },
    { outgoing: queue.history[0], incoming: queue.current },
  ].find(({ outgoing, incoming }) => outgoing?.track?.id === outgoingId && incoming?.track?.id === incomingId
    && incoming?.stemSeam === true && outgoing.stemBlend?.kind !== 'stem-beats'
    && (outgoing.stemBlend?.incomingTrackId ?? outgoing.stemBlend?.preview?.incomingTrackId) === incomingId);
  if (!pair?.outgoing?.stemBlend || !pair.incoming?.stemSeam) return null;
  return extractedStemPreviewFile(outgoingId, incomingId, role, stem, 'stem-blend');
}

async function decodeStemPreviewPeaks(file: string, signal: AbortSignal): Promise<Peaks> {
  const decoder = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:a:0', '-vn',
    '-ac', '2', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], { signal });
  const chunks: Buffer[] = [];
  const stderr: Buffer[] = [];
  let outputBytes = 0;
  let stderrBytes = 0;
  decoder.stderr.on('data', (chunk: Buffer) => {
    if (stderrBytes < 16_384) {
      const kept = chunk.subarray(0, 16_384 - stderrBytes);
      stderr.push(kept);
      stderrBytes += kept.length;
    }
  });
  const output = (async () => {
    for await (const chunk of decoder.stdout) {
      outputBytes += chunk.length;
      if (outputBytes > MAX_PCM_BYTES) throw new Error('The stem window is too long to visualize.');
      chunks.push(Buffer.from(chunk));
    }
  })();
  const closed = new Promise<void>((resolve, reject) => {
    decoder.once('error', reject);
    decoder.once('close', code => code === 0 ? resolve() : reject(new Error(
      Buffer.concat(stderr).toString('utf8').trim() || `Audio decoder exited with ${code}`,
    )));
  });
  try {
    await Promise.all([output, closed]);
    const peaks = waveformPeaksFromPcm(Buffer.concat(chunks));
    if (!(peaks.durationSec > 0)) throw new Error('The stem window has no usable audio.');
    return peaks;
  } catch (error) {
    decoder.kill('SIGKILL');
    throw error;
  }
}

async function loadStemPreviewPeaks(file: string, signal: AbortSignal): Promise<Peaks> {
  const info = await lstat(file);
  const key = `stem-preview:${file}:${info.size}:${info.mtimeMs}`;
  const saved = cache.get(key);
  if (saved) return saved;
  return decodes.run(key, signal, async stop => {
    const value = await decodeStemPreviewPeaks(file, stop);
    cache.set(key, value);
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
    return value;
  });
}

export const router = Router();
router.get('/now-playing/stem-mix-peaks', requireAdmin, async (req, res) => {
  const file = typeof req.query.clip === 'string' ? req.query.clip : '';
  const clipPath = [queue.current, ...queue.history, ...queue.upcoming].flatMap(row => {
    const blend = row?.stemBlend;
    return blend ? [blend.clipPath, blend.leadPath, blend.entryPath] : [];
  }).find(candidate => candidate && path.basename(candidate) === file);
  if (!clipPath) return res.sendStatus(404);
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  try {
    const peaks = await loadStemPreviewPeaks(clipPath, abort.signal);
    res.set('Cache-Control', 'no-store').json(peaks);
  } catch {
    if (!abort.signal.aborted) res.sendStatus(404);
  }
});

router.get('/now-playing/visual-events', requireAdmin, (req, res) => {
  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!id || !visibleTrack(id)) return res.status(404).json({ error: 'Track is not in the current desk history or queue.' });
  const readMarker = (file: string) => {
    try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; }
    catch { return null; }
  };
  const jingleMarker = readMarker(config.liquidsoap.jinglePlayingFile);
  const jingleStartedAt = Number(jingleMarker?.startedAt) * 1000;
  const jingleDuration = Number(jingleMarker?.durationSec) * 1000;
  const jingleDelay = jingleMarker?.placement === 'over' ? 0
    : ((Number(jingleMarker?.queuedSec) || 0) + (Number(settings.get().crossfadeDuration) || 10)) * 1000;
  const bedMarker = readMarker(config.liquidsoap.bedPlayingFile);
  const bedStartedAt = Number(bedMarker?.startedAt) * 1000;
  const bedDuration = Number(bedMarker?.durationSec) * 1000;
  const requestedDelay = Number(req.query.leadMs);
  const listenerDelayMs = Number.isFinite(requestedDelay) ? Math.max(0, Math.min(60_000, requestedDelay)) : 0;
  const pairTiming = transitionTimingFor(id, listenerDelayMs);
  const { beatsPlayback, preview, regular, ...transitionInfo } = pairTiming ?? {};
  const transition = pairTiming ? transitionInfo : null;
  // Drawn as rendered: a render that handed over early says when (stem-beats.ts).
  const planned = beatsPlayback?.timing;
  const timing = planned && beatsPlayback.handoverSec !== undefined
    ? { ...planned, handoverFrame: Math.round(beatsPlayback.handoverSec * planned.sampleRate) } : planned;
  const incomingAtSec = timing ? timing.incomingEntryFrame / timing.sampleRate
    : regular ? regular.handover?.lineEndsSec ?? 0 : pairTiming ? Math.max(0, pairTiming.clipSec - pairTiming.leadSec) : 0;
  const stemTransition = pairTiming ? {
    ...transitionInfo,
    durationSec: pairTiming.clipSec,
    incomingAtSec,
    outgoingUntilSec: timing ? timing.outgoingEndFrame / timing.sampleRate
      : regular?.handover?.arrivesSec ?? pairTiming.clipSec,
    ...(pairTiming.clipAiredAt ? { incomingAiredAt: new Date(Date.parse(pairTiming.clipAiredAt) + incomingAtSec * 1000).toISOString() } : {}),
    ...(beatsPlayback ? { timing, mixStyle: beatsPlayback.style, brightness: beatsPlayback.brightness, gainsDb: beatsPlayback.gainsDb,
      ...(beatsPlayback.vocalSwapSec === undefined ? {} : { vocalSwapSec: beatsPlayback.vocalSwapSec }) } : {}),
    ...(regular ? { regular, gainsDb: regular.gainsDb } : {}),
    ...(preview ? { sources: {
      outgoing: { startSec: preview.outgoing.startSample / preview.outgoing.sampleRate,
        endSec: preview.outgoing.endSample / preview.outgoing.sampleRate, storageGain: 1 },
      incoming: { startSec: preview.incoming.startSample / preview.incoming.sampleRate,
        endSec: preview.incoming.endSample / preview.incoming.sampleRate, storageGain: 1 },
    } } : {}),
  } : null;
  const nextId = pairTiming?.outgoingId === id ? pairTiming.incomingId : queue.upcoming[0]?.track?.id;
  const stemStatus = stemReadiness(id, nextId ?? undefined, pairTiming);
  const stationCrossSec = Number(settings.get()?.crossfadeDuration) || 0;
  const deckAudio = [queue.upcoming[0], queue.current, ...queue.history.slice(0, 4)].flatMap((item, index, rows) => {
    if (!item?.track?.id) return [];
    const preceding = rows[index + 1];
    const following = index === 0 ? queue.upcoming[1] : rows[index - 1];
    const blend = preceding?.stemBlend;
    const clip = item.stemSeam && blend && typeof blend.clipSec === 'number' && blend.clipSec > 0
      && (blend.incomingTrackId ?? blend.preview?.incomingTrackId) === item.track.id
      ? { file: path.basename(blend.entryPath ?? blend.clipPath),
        seconds: Math.max(0, blend.clipSec - stemOutgoingLeadSec(preceding) - (preceding?.track.crossSec ?? 0)) }
      : undefined;
    const lead = item.stemBlend?.leadPath && item.stemBlend.entryPath
      ? { file: path.basename(item.stemBlend.leadPath), seconds: stemOutgoingLeadSec(item) } : undefined;
    return [{ id: item.track.id, lead, startedAt: item.startedAt, sourceIn: item.cueInSec ?? item.stemCueInSec ?? 0,
      sourceOut: item.cueOutSec, crossSec: seamOverlapSec(item, following, stationCrossSec), clip }];
  });
  res.set('Cache-Control', 'no-store').json({
    jingle: Number.isFinite(jingleStartedAt) && jingleStartedAt > 0 && jingleDuration > 0
      ? { airedAt: new Date(jingleStartedAt + jingleDelay).toISOString(), durationMs: jingleDuration }
      : null,
    bed: Number.isFinite(bedStartedAt) && bedStartedAt > 0
      ? { airedAt: new Date(bedStartedAt).toISOString(), ...(bedDuration > 0 ? { durationMs: bedDuration } : {}) }
      : null,
    transition,
    stemTransition,
    stemStatus,
    deckAudio,
    ...queue.deskSpeechStatus(),
  });
});

router.get('/now-playing/queue-status', requireAdmin, (_req, res) => {
  if (Date.now() - queueStatusRefreshAt >= 15_000 && !queueStatusRefreshing) {
    queueStatusRefreshAt = Date.now();
    void refreshQueueStatusSnapshot();
  }
  // A cached result can outlive a queue edit or an armed render. Only
  // publish rows for the current adjacency, and recheck verification.
  const safe = queueStatusSnapshot.flatMap(row => {
    const index = queue.upcoming.findIndex((item, at) => item.track?.id === row.id
      && ((at === 0 ? queue.current : queue.upcoming[at - 1])?.track?.id ?? null) === row.outgoingId);
    if (index < 0) return [];
    const kind = armedClipKind(index === 0 ? queue.current : queue.upcoming[index - 1], queue.upcoming[index]);
    return [{ ...row,
      blend: row.blend === 'verified' && kind !== 'stem-blend' ? 'unknown' : row.blend,
      stemBeats: row.stemBeats === 'verified' && kind !== 'stem-beats' ? 'unknown' : row.stemBeats,
    }];
  });
  res.set('Cache-Control', 'no-store').json(safe);
});

router.get('/now-playing/stem-beats-preview', requireAdmin, async (req, res) => {
  const outgoingId = typeof req.query.outgoingId === 'string' ? req.query.outgoingId : '';
  const incomingId = typeof req.query.incomingId === 'string' ? req.query.incomingId : '';
  const role = req.query.role;
  const stem = typeof req.query.stem === 'string' ? req.query.stem : '';
  if (!outgoingId || !incomingId || (role !== 'outgoing' && role !== 'incoming')
      || !['drums', 'bass', 'other', 'vocals'].includes(stem)) {
    return res.status(400).json({ error: 'Choose a track pair, stem, and transition side.' });
  }
  const file = await extractedStemPreviewFile(outgoingId, incomingId, role, stem as PreviewStem, 'stem-beats');
  if (!file) return res.status(404).json({ error: 'This Stem Beats preview is no longer available.' });
  res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'audio/flac' });
  await pipeline(createReadStream(file), res).catch(() => { if (!res.destroyed) res.destroy(); });
});

router.get('/now-playing/stem-beats-preview-peaks', requireAdmin, async (req, res) => {
  const outgoingId = typeof req.query.outgoingId === 'string' ? req.query.outgoingId : '';
  const incomingId = typeof req.query.incomingId === 'string' ? req.query.incomingId : '';
  const role = req.query.role;
  const stem = typeof req.query.stem === 'string' ? req.query.stem : '';
  if (!outgoingId || !incomingId || (role !== 'outgoing' && role !== 'incoming')
      || !['drums', 'bass', 'other', 'vocals'].includes(stem)) {
    return res.status(400).json({ error: 'Choose a track pair, stem, and transition side.' });
  }
  const file = await extractedStemPreviewFile(outgoingId, incomingId, role, stem as PreviewStem, 'stem-beats');
  if (!file) return res.status(404).json({ error: 'This Stem Beats preview is no longer available.' });
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });
  try {
    const peaks = await loadStemPreviewPeaks(file, controller.signal);
    if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(peaks);
  } catch {
    if (!controller.signal.aborted) res.status(503).json({ error: 'Could not prepare the stem waveform.' });
  }
});

router.get('/now-playing/stem-blend-preview', requireAdmin, async (req, res) => {
  const outgoingId = typeof req.query.outgoingId === 'string' ? req.query.outgoingId : '';
  const incomingId = typeof req.query.incomingId === 'string' ? req.query.incomingId : '';
  const role = req.query.role;
  const stem = typeof req.query.stem === 'string' ? req.query.stem : '';
  if (!outgoingId || !incomingId || (role !== 'outgoing' && role !== 'incoming')
      || !['drums', 'bass', 'other', 'vocals'].includes(stem)) {
    return res.status(400).json({ error: 'Choose a track pair, stem, and transition side.' });
  }
  const release = claimStemCacheGate();
  if (!release) return res.status(503).json({ error: 'Stem cache cleanup is running.' });
  try {
    const file = await stemBlendPreviewFile(outgoingId, incomingId, role, stem as PreviewStem);
    if (!file) return res.status(404).json({ error: 'The source stem is no longer available for this blend.' });
    res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'audio/flac' });
    await pipeline(createReadStream(file), res).catch(() => { if (!res.destroyed) res.destroy(); });
  } finally {
    release();
  }
});

router.get('/now-playing/stem-blend-preview-peaks', requireAdmin, async (req, res) => {
  const outgoingId = typeof req.query.outgoingId === 'string' ? req.query.outgoingId : '';
  const incomingId = typeof req.query.incomingId === 'string' ? req.query.incomingId : '';
  const role = req.query.role;
  const stem = typeof req.query.stem === 'string' ? req.query.stem : '';
  if (!outgoingId || !incomingId || (role !== 'outgoing' && role !== 'incoming')
      || !['drums', 'bass', 'other', 'vocals'].includes(stem)) {
    return res.status(400).json({ error: 'Choose a track pair, stem, and transition side.' });
  }
  const release = claimStemCacheGate();
  if (!release) return res.status(503).json({ error: 'Stem cache cleanup is running.' });
  try {
    const file = await stemBlendPreviewFile(outgoingId, incomingId, role, stem as PreviewStem);
    if (!file) return res.status(404).json({ error: 'The source stem is no longer available for this blend.' });
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const peaks = await loadStemPreviewPeaks(file, controller.signal);
      if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(peaks);
    } catch {
      if (!controller.signal.aborted) res.status(503).json({ error: 'Could not prepare the blend stem waveform.' });
    }
  } finally {
    release();
  }
});

// Grid preparation can finish after the waveform has been loaded. This small
// read lets the desk follow the saved revision without decoding audio again.
router.get('/now-playing/beat-grid', requireAdmin, (req, res) => {
  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!id || !visibleTrack(id)) return res.status(404).json({ error: 'Track is not on the desk.' });
  res.set('Cache-Control', 'no-store');
  const knownRevision = typeof req.query.revision === 'string' ? req.query.revision : '';
  if (knownRevision && cachedWholeBeatGridRevision(id) === knownRevision) {
    return res.json({ revision: knownRevision, unchanged: true });
  }
  const evidence = cachedWholeBeatGridEvidence(id);
  const revision = evidence?.revision ?? null;
  return res.json({
    revision,
    beatsMs: evidence?.grid.beatsMs ?? [],
    downbeatsMs: evidence?.grid.downbeatsMs ?? [],
  });
});

router.get('/now-playing/waveform-peaks', requireAdmin, async (req, res) => {
  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!id || !visibleTrack(id)) return res.status(404).json({ peaks: null, reason: 'not-on-desk' });
  res.set('Cache-Control', 'no-store');
  try {
    // The whole track as a range, at the most bars a read gives, so the stored
    // 25 ms levels answer (scale 'rms') and the deck shows its kicks; a track
    // without them gets the loudness curve over the same span. Both are read
    // by id from what the whole-file pass stored
    // (music/track-peaks.ts detailedTrackPeaks, as GET /library/track/:id/peaks?from=0).
    const src = libraryDb.trackPeaksSource(id);
    const answer = src
      ? detailedTrackPeaks(src, MAX_BARS, { fromMs: 0, toMs: null }, () => libraryDb.getFineLevels(id))
      : { peaks: null, reason: 'not-in-library' };
    const grid = cachedWholeBeatGrid(id);
    const beats = { beatsMs: grid?.beatsMs ?? [], downbeatsMs: grid?.downbeatsMs ?? [] };
    const stored = answer.peaks === null ? null
      : { durationSec: answer.durationMs / 1000, peaks: answer.peaks, scale: answer.scale, ...beats };
    // Only `decode=1` decodes, and only for a track with nothing finer than the
    // curve, whose 3 s points draw flat in a lane a few seconds wide (#2735).
    // One too long to decode keeps its curve, levels stored or not: at MAX_BARS
    // a track past 33 min gets the curve either way.
    if (req.query.decode !== '1') return res.json(stored ?? { ...answer, ...beats });
    if (stored && (stored.scale === 'rms' || stored.durationSec > MAX_DECODE_SEC)) return res.json(stored);
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    const waveform = await loadPeaks(id, abort.signal).catch((error: unknown) => {
      if (!stored) throw error;
      return null;
    });
    if (abort.signal.aborted) return;
    if (!waveform) return res.json(stored);
    return res.json({ ...waveform, scale: 'sample-peak', ...beats });
  } catch {
    if (!res.destroyed) return res.status(503).json({ peaks: null, reason: 'waveform-unavailable' });
  }
});
