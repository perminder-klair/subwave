// Render stem transitions and return cue points shifted by the seam overlap.
// Any miss or failure leaves the normal pair-aware crossfade available.
// docs/stem-transitions-research.md.

import { claimStemCacheGate } from '../music/stem-cache-gate.js';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { config } from '../config.js';
import * as settings from '../settings.js';
import { newStyleTempoMatchEnabled, regularStemBlendsEnabled } from './regular-stem-mode.js';
import * as analyzer from '../music/analyzer.js';
import * as db from '../music/library-db.js';
import * as library from '../music/library.js';
import * as mix from '../music/mix.js';
import * as loudness from '../music/loudness.js';
import * as stemCache from '../music/stem-cache.js';
import { stemPreparationTiming, withVerifiedStemWindows, type StemBeatsPreview, type StemPreparationTiming } from '../music/stem-beats-extraction.js';
import { planRegularStemBlend, tempoGapText, type Refused, type RegularStemBlendStyle } from './regular-stem-plan.js';
import { cachedWholeBeatGridEvidence } from '../music/whole-beat-grid.js';
import { bulkPassRunning } from '../music/tagger-lock.js';
import { separationInFlight } from './pick-stems.js';
import { renderStandsDown } from './pick-stems-policy.js';
import { HARD_DEADLINE_SEC } from './drain-policy.js';
import { CLIP_SEAM_CROSS_SEC, clipSeamCues, type ClipSeamCues } from './stem-seam.js';
import { claimAnalyzerJob, releaseAnalyzerJob } from '../music/analyzer-job-slot.js';
import { gridBeatsPerBar, gridBpm, verifierGrid } from '../music/bar-metre.js';
import { clipQaFromWire, type ClipQa } from '../schemas/transitions.js';

// Cross length at the two clip seams (X→clip, clip→Y); the overlap arithmetic
// lives with it in broadcast/stem-seam.ts.
export { CLIP_SEAM_CROSS_SEC };

// Only identity fields and loudness inputs are read here.
export type BlendTrack = loudness.LoudnessTrack & {
  title?: string | null;
  gainDb?: number;
};

export type RegularStemPlayback = {
  id: string;
  style: RegularStemBlendStyle;
  gainsDb: [number, number];
  outgoingStartSec: number;
  incomingStartSec: number;
  /** The outgoing window's time map, in seconds from its start (source, clip).
   *  Absent: it plays at its own tempo. */
  stretch?: [number, number][];
  /** Clip second the outgoing singer hands over at. Absent: the vocals crossfade. */
  vocalSwapSec?: number;
};

export type LegacyStemPlayback = NonNullable<analyzer.RenderTransitionResult['legacyTiming']>;

interface BlendPlan extends ClipSeamCues {
  clipPath: string;
  clipSec: number;
  regular?: RegularStemPlayback;
  legacyTiming?: LegacyStemPlayback;
  preview?: StemBeatsPreview;
  prepTiming?: StemPreparationTiming;
  /** The clip verifier's reading (#2636 step 1, log only); absent: not measured. */
  qa?: ClipQa;
}

function transitionsDir(): string {
  return path.join(config.stateDir, 'transitions');
}

// bars/outro/lufs are never on the slim track objects, so they resolve from
// library.db here. The outgoing `outro` comes from library.get()'s projection,
// the one place music/tail-levels.ts applies transitions.tailFromCurve, so the
// blend reads the same tail level readings (`startMs`, `lufs`) as the queue's
// ending, exit canvas and audible-end cut. Off, that projection is the stored
// outro, so a blend reads exactly what it did.
export function blendSides(outId: string, inId: string) {
  const out = db.getTrack(outId);
  const inn = db.getTrack(inId);
  if (!out || !inn) return null;
  return { out: { ...out, outro: library.get(outId)?.outro ?? out.outro }, inn };
}

type BlendOptions = {
  outCapped?: boolean;
  outTrimEndSec?: number | null;
  inHeadTrimmed?: boolean;
  pairStillAdjacent?: () => boolean;
  log?: (message: string) => void;
};

async function renderRegularBlend(
  outTrack: BlendTrack,
  inTrack: BlendTrack,
  deadlineMs: number,
  opts: BlendOptions,
): Promise<BlendPlan | null> {
  const outId = outTrack.id!;
  const inId = inTrack.id!;
  const readPlan = (refused?: Refused) => {
    const sides = blendSides(outId, inId);
    const outGrid = cachedWholeBeatGridEvidence(outTrack.id);
    const inGrid = cachedWholeBeatGridEvidence(inTrack.id);
    if (!sides || !outGrid || !inGrid) {
      const missing = !sides ? 'library analysis is missing' : !outGrid && !inGrid ? 'neither track has a usable beat grid'
        : `the ${outGrid ? 'incoming' : 'outgoing'} track has no usable beat grid`;
      refused?.(missing);
      return null;
    }
    // The pair's overall tempos follow every reason, whatever it was: most
    // pairs are simply too far apart, and the log should show that at a glance.
    const plan = planRegularStemBlend(sides.out, sides.inn, outGrid.grid, inGrid.grid, opts.outTrimEndSec,
      newStyleTempoMatchEnabled(), refused && (why => refused(
        `${why} · overall ${tempoGapText(gridBpm(outGrid.grid), gridBpm(inGrid.grid))}`)));
    return plan && {
      ...plan,
      outgoing: { ...plan.outgoing, revision: outGrid?.revision },
      incoming: { ...plan.incoming, revision: inGrid?.revision },
    };
  };
  const plan = readPlan(why => opts.log?.(
    `Regular Stem Blend fallback: "${outTrack.title ?? outId}" → "${inTrack.title ?? inId}": ${why}`));
  if (!plan) return null;
  const { stretch } = plan;
  const evidence = JSON.stringify(plan);
  const stillCurrent = () => opts.pairStillAdjacent?.() !== false
    && regularStemBlendsEnabled() && settings.get().transitions.stemsStyle === 'new-style'
    && JSON.stringify(readPlan()) === evidence;
  if (!claimAnalyzerJob('pick-time-stems')) {
    opts.log?.('Regular Stem Blend fallback: the analyzer slot is busy');
    return null;
  }

  const clipPath = path.join(transitionsDir(), `stemblend-${randomUUID()}.wav`);
  const stagedPath = `${clipPath}.tmp`;
  try {
    const outGainDb = outTrack.gainDb ?? (await loudness.resolveGainDb(outTrack) ?? 0);
    const inGainDb = await loudness.resolveGainDb(inTrack) ?? 0;
    await mkdir(transitionsDir(), { recursive: true, mode: 0o777 });
    const started = performance.now();
    return await withVerifiedStemWindows<BlendPlan>(plan, deadlineMs, stillCurrent, async (windows, evidenceCurrent) => {
      const extractedSec = (performance.now() - started) / 1000;
      const output = path.join(path.dirname(windows.outgoing.directory), 'audition.wav');
      const renderStarted = performance.now();
      const incomingGrid = plan.incomingGrid ?? verifierGrid(cachedWholeBeatGridEvidence(inId)?.grid,
        plan.incoming.startSample / plan.sampleRate * 1000,
        plan.incoming.endSample / plan.sampleRate * 1000);
      const answer = await analyzer.requestStemBeatsAudition({
        ...windows, regular_style: plan.style, output,
        out_gain_db: outGainDb, in_gain_db: inGainDb,
        ...(incomingGrid ? { incoming_grid: incomingGrid } : {}),
        ...(stretch ? { stretch } : {}),
      }, deadlineMs);
      const prepTiming = stemPreparationTiming(windows, performance.now() - renderStarted);
      const clip = answer?.data?.stem_beats_audition as { path?: unknown; clip_sec?: unknown; qa?: unknown; kick_shift_ms?: unknown; vocal_swap_sec?: unknown } | undefined;
      // A stretched clip lasts as long as its incoming bars. An analyzer older
      // than the stretch renders the outgoing length instead, and the length
      // check below turns that into the normal transition.
      const span = stretch ? plan.incoming : plan.outgoing;
      const frames = span.endSample - span.startSample;
      const clipSec = frames / plan.sampleRate;
      if (answer?.status !== 'ok' || clip?.path !== output || clip.clip_sec !== clipSec) {
        throw new Error(answer?.reason ?? 'the analyzer returned an invalid regular blend');
      }
      const cues = clipSeamCues({
        blendStartSec: plan.outgoing.startSample / plan.sampleRate,
        inCueSec: (plan.incoming.startSample + frames) / plan.sampleRate,
      });
      await copyFile(output, stagedPath);
      if ((await stat(stagedPath)).size < 44) throw new Error('the rendered clip is empty');
      if (!evidenceCurrent()) throw new Error('the pair or its evidence changed during preparation');
      await rename(stagedPath, clipPath);
      if (!evidenceCurrent()) throw new Error('the pair or its evidence changed before arming');
      // Absent: nothing to correct, no clear kicks, or an older analyzer.
      const kickShift = clip.kick_shift_ms;
      const aligned = typeof kickShift === 'number' && Number.isFinite(kickShift)
        ? `, kicks moved ${kickShift > 0 ? '+' : '−'}${Math.abs(kickShift).toFixed(1)} ms` : '';
      // Absent: the singers barely meet, or an older analyzer.
      const swap = clip.vocal_swap_sec;
      const vocalSwapSec = typeof swap === 'number' && swap > 0 && swap < clipSec ? swap : undefined;
      const swapped = vocalSwapSec === undefined ? '' : `, singers swap at ${vocalSwapSec.toFixed(1)}s`;
      opts.log?.(`Regular Stem Blend ready (${plan.style}${stretch ? ', tempo matched' : ''}${aligned}${swapped}): ${extractedSec.toFixed(1)}s window prep, ${((performance.now() - started) / 1000 - extractedSec).toFixed(1)}s render`);
      const qa = clipQaFromWire(clip.qa);
      return {
        ...cues, clipSec, clipPath, prepTiming, ...(qa ? { qa } : {}),
        regular: { id: path.basename(clipPath), style: plan.style, gainsDb: [outGainDb, inGainDb],
          outgoingStartSec: plan.outgoing.startSample / plan.sampleRate,
          incomingStartSec: plan.incoming.startSample / plan.sampleRate,
          ...(stretch ? { stretch: stretch.map(([source, at]): [number, number] => [source / plan.sampleRate, at / plan.sampleRate]) } : {}),
          ...(vocalSwapSec === undefined ? {} : { vocalSwapSec }) },
        preview: { ...windows, directory: path.dirname(windows.outgoing.directory),
          outgoingTrackId: outId, incomingTrackId: inId },
      };
    }, { retainOnSuccess: true, cacheFeature: 'stem-blend' });
  } catch (err) {
    await unlink(stagedPath).catch(() => {});
    await unlink(clipPath).catch(() => {});
    opts.log?.(`Regular Stem Blend fallback: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  } finally {
    releaseAnalyzerJob('pick-time-stems');
  }
}

export async function maybeRenderBlend(
  outTrack: BlendTrack,
  inTrack: BlendTrack,
  remainingSec: number | null,
  opts: BlendOptions = {},
): Promise<BlendPlan | null> {
  const miss = (reason: string): null => {
    opts.log?.(`Regular Stem Blend fallback: ${reason}`);
    return null;
  };
  const s = settings.get();
  if (!regularStemBlendsEnabled()) return null;
  if (!settings.getEffectivePersona()?.djMode) return miss('DJ mode is disabled');
  if (!outTrack?.id || !inTrack?.id) return miss('track identity is missing');
  if (opts.outCapped) return miss('the outgoing track is capped or cut at a show boundary');
  // Dead-air trim veto (music/silence-trim.ts). The incoming head is
  // unconditional: the clip is rendered from the successor's head window starting
  // at zero, so a trimmed leading blank would be baked into the seam.
  if (opts.inHeadTrimmed) return miss('the incoming head has a silence trim');
  // A bulk pass holds the single-flight analyzer worker for minutes; a render would
  // only time out behind it. The pidfile is that pass's own lock.
  if (bulkPassRunning()) return miss('a library analysis pass is running');

  const newStyle = s.transitions.stemsStyle === 'new-style';
  if (remainingSec == null) return miss('the handoff clock is unknown');
  const windowMs = Math.floor((remainingSec - HARD_DEADLINE_SEC - 5) * 1000);
  if (windowMs < (newStyle ? 20_000 : 3000)) return miss('the render deadline is too close');
  if (renderStandsDown({
    separating: separationInFlight(),
    backend: analyzer.backendLabel(),
    concurrency: config.analyzer.concurrency,
    sidecarConcurrency: analyzer.sidecarConcurrency(),
  })) return miss('another pick-time separation is using the analyzer');
  if (newStyle) {
    return renderRegularBlend(outTrack, inTrack,
      Date.now() + Math.min(windowMs, 240_000), opts);
  }

  const release = claimStemCacheGate();
  if (!release) return miss('explicit stem cache cleanup is running');
  try {
    return await renderLegacyBlend(outTrack, inTrack, windowMs, opts, miss);
  } finally {
    release();
  }
}

async function renderLegacyBlend(
  outTrack: BlendTrack,
  inTrack: BlendTrack,
  windowMs: number,
  opts: BlendOptions,
  miss: (reason: string) => null,
): Promise<BlendPlan | null> {
  const s = settings.get();
  const outId = outTrack.id!;
  const inId = inTrack.id!;
  const sides = blendSides(outId, inId);
  if (!sides) return miss('library analysis is missing');
  const { out, inn } = sides;
  if (!out.outro?.bars?.length || !out.durationSec || !inn.bars?.length) {
    return miss('a measured head or tail grid is missing');
  }
  if (opts.outTrimEndSec != null && opts.outTrimEndSec <= (out.outro.startMs ?? 0) / 1000) {
    return miss('the outgoing silence trim cuts the blend region');
  }
  if (mix.bpmCompat(library.bpmKeyFor(outTrack, 'tail').bpm, library.bpmKeyFor(inTrack, 'head').bpm) < 0.7) {
    return miss('legacy acoustic tempos are incompatible');
  }
  // Cache-hit-only: both windows must already be separated.
  const [haveTail, haveHead] = await Promise.all([
    stemCache.hasWindow(outId, 'tail'),
    stemCache.hasWindow(inId, 'head'),
  ]);
  if (!haveTail || !haveHead) return miss('source-matched separated tail or head stems are missing');
  const timeoutMs = Math.min(config.analyzer.renderTimeoutMs, windowMs);

  // Level match (#1240). The clip carries no liq_amplify of its own, so the render
  // bakes in the same dB the station would apply to each side — resolved through
  // music/loudness.ts, never re-derived from the analyzer's LUFS (which ignores
  // ReplayGain tags and both caps). Resolving the incoming side here also caches
  // its ReplayGain answer onto the track object for its own drain.
  const outGainDb = typeof outTrack.gainDb === 'number'
    ? outTrack.gainDb
    : await loudness.resolveGainDb(outTrack);
  const inGainDb = await loudness.resolveGainDb(inTrack);

  const result = await analyzer.renderTransition({
    out: {
      stems_dir: stemCache.dirFor(outId),
      // Advisory only: the worker aligns the tail window from the stems' own
      // tail-meta.json, and treats stems without that sidecar as a cache miss.
      duration_s: out.durationSec,
      outro: {
        start_ms: out.outro.startMs,
        bars: out.outro.bars,
        lufs: out.outro.lufs ?? null,
      },
      // gain_db is what the worker uses; lufs stays on the wire so an older
      // analyzer image still renders.
      gain_db: outGainDb,
      lufs: out.loudnessLufs ?? null,
    },
    in: {
      stems_dir: stemCache.dirFor(inId),
      bars: inn.bars,
      // The head grid's own metre, for the clip verifier's kick readings.
      beats_per_bar: gridBeatsPerBar(inn.beats, inn.bars),
      gain_db: inGainDb,
      lufs: inn.loudnessLufs ?? null,
    },
    out_dir: transitionsDir(),
    clip_name: `${path.basename(String(outId))}-${path.basename(String(inId))}.wav`,
    target_lufs: s?.loudness?.targetLufs ?? -14,
  }, { timeoutMs });
  if (!result) return miss('the analyzer could not find a usable window in the cached stems');

  // The worker's points are where the clip starts and ends; the stamped cues
  // sit one seam overlap outside them so each crossfade mixes the same instant
  // of the music on both sides (broadcast/stem-seam.ts).
  const cues = clipSeamCues(result);
  // Cue points must sit inside their tracks and leave real audio either side.
  if (!(result.blendStartSec > 10 && cues.outCueSec < out.durationSec)) return miss('the rendered outgoing cue falls outside the track');
  if (!(result.inCueSec > 1 && result.clipSec > 2)) return miss('the rendered incoming cue or clip is too short');
  // cue_outs arbitrate as earliest-wins, so a trimmed end before the extended
  // cue would cut X before the seam overlap (or the clip's source region) plays.
  if (opts.outTrimEndSec != null && opts.outTrimEndSec < cues.outCueSec) return miss('the rendered outgoing cue falls after the silence trim');
  return {
    clipPath: result.path,
    ...cues,
    clipSec: result.clipSec,
    legacyTiming: result.legacyTiming,
    ...(result.qa ? { qa: result.qa } : {}),
  };
}

// Age sweep for orphaned clips. Age alone is not proof: a clip can out-age the
// window behind a long track, so `keep` (queue.pendingClipPaths()) is skipped
// regardless of age.
export async function cleanupOldClips(
  keep: Set<string> = new Set(),
  maxAgeMs = 60 * 60 * 1000,
): Promise<number> {
  let removed = 0;
  try {
    const dir = transitionsDir();
    const now = Date.now();
    for (const f of await readdir(dir)) {
      if (keep.has(f)) continue; // queued for a seam that hasn't aired yet
      try {
        const p = path.join(dir, f);
        const st = await stat(p);
        if (st.isFile() && now - st.mtimeMs > maxAgeMs) {
          await unlink(p);
          removed += 1;
        }
      } catch { /* file vanished mid-sweep */ }
    }
  } catch { /* no transitions dir yet */ }
  return removed;
}
