// Render stem transitions and return cue points shifted by the seam overlap.
// Any miss or failure leaves the normal pair-aware crossfade available.
// docs/stem-transitions-research.md.

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { config } from '../config.js';
import * as settings from '../settings.js';
import { newStyleTempoMatchEnabled, regularStemBlendsEnabled } from './regular-stem-mode.js';
import * as analyzer from '../music/analyzer.js';
import * as db from '../music/library-db.js';
import * as library from '../music/library.js';
import * as loudness from '../music/loudness.js';
import { stemPreparationTiming, withVerifiedStemWindows, type StemBeatsPreview, type StemPreparationTiming } from '../music/stem-beats-extraction.js';
import { planRegularStemBlend, tempoGapText, type Refused, type RegularStemBlendStyle } from './regular-stem-plan.js';
import { cachedWholeBeatGridEvidence } from '../music/whole-beat-grid.js';
import { bulkPassRunning } from '../music/tagger-lock.js';
import { HARD_DEADLINE_SEC } from './drain-policy.js';
import { CLIP_SEAM_CROSS_SEC, clipSeamCues, type ClipSeamCues } from './stem-seam.js';
import { analyzerJobActive, claimAnalyzerJob, releaseAnalyzerJob } from '../music/analyzer-job-slot.js';
import { gridBpm, verifierGrid } from '../music/bar-metre.js';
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
  /** Clip second the outgoing bassline hands over at. Absent: the basses crossfade. */
  bassSwapSec?: number;
};

interface BlendPlan extends ClipSeamCues {
  clipPath: string;
  clipSec: number;
  regular?: RegularStemPlayback;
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

// The Stem Blend this pair would get from what is measured now, or null.
function regularBlendPlan(outTrack: BlendTrack, inTrack: BlendTrack, outTrimEndSec: number | null | undefined, refused?: Refused) {
  const sides = blendSides(outTrack.id!, inTrack.id!);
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
  const plan = planRegularStemBlend(sides.out, sides.inn, outGrid.grid, inGrid.grid, outTrimEndSec,
    newStyleTempoMatchEnabled(), refused && (why => refused(
      `${why} · overall ${tempoGapText(gridBpm(outGrid.grid), gridBpm(inGrid.grid))}`)));
  return plan && {
    ...plan,
    outgoing: { ...plan.outgoing, revision: outGrid?.revision },
    incoming: { ...plan.incoming, revision: inGrid?.revision },
  };
}

/** Whether Stem Blend can mix this pair, asked without rendering it. Stem Beats
 *  is prepared only for a pair this turns down, so it is the backup, never the
 *  rival. False says nothing about whether a render would finish in time. */
export function stemBlendSuits(
  outTrack: BlendTrack, inTrack: BlendTrack, opts: Pick<BlendOptions, 'outTrimEndSec'> = {},
): boolean {
  return regularStemBlendsEnabled() && !!outTrack.id && !!inTrack.id
    && regularBlendPlan(outTrack, inTrack, opts.outTrimEndSec) != null;
}

async function renderRegularBlend(
  outTrack: BlendTrack,
  inTrack: BlendTrack,
  deadlineMs: number,
  opts: BlendOptions,
): Promise<BlendPlan | null> {
  const outId = outTrack.id!;
  const inId = inTrack.id!;
  const readPlan = (refused?: Refused) => regularBlendPlan(outTrack, inTrack, opts.outTrimEndSec, refused);
  const plan = readPlan(why => opts.log?.(
    `Regular Stem Blend fallback: "${outTrack.title ?? outId}" → "${inTrack.title ?? inId}": ${why}`));
  if (!plan) return null;
  const { stretch } = plan;
  const evidence = JSON.stringify(plan);
  const stillCurrent = () => opts.pairStillAdjacent?.() !== false
    && regularStemBlendsEnabled()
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
      const clip = answer?.data?.stem_beats_audition as { path?: unknown; clip_sec?: unknown; qa?: unknown; kick_shift_ms?: unknown; vocal_swap_sec?: unknown; bass_swap_sec?: unknown } | undefined;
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
      // Absent: the two sides barely meet, or an older analyzer.
      const swapAt = (at: unknown) => typeof at === 'number' && at > 0 && at < clipSec ? at : undefined;
      const vocalSwapSec = swapAt(clip.vocal_swap_sec);
      const bassSwapSec = swapAt(clip.bass_swap_sec);
      const swapped = (vocalSwapSec === undefined ? '' : `, singers swap at ${vocalSwapSec.toFixed(1)}s`)
        + (bassSwapSec === undefined ? '' : `, bass swaps at ${bassSwapSec.toFixed(1)}s`);
      opts.log?.(`Regular Stem Blend ready (${plan.style}${stretch ? ', tempo matched' : ''}${aligned}${swapped}): ${extractedSec.toFixed(1)}s window prep, ${((performance.now() - started) / 1000 - extractedSec).toFixed(1)}s render`);
      const qa = clipQaFromWire(clip.qa);
      return {
        ...cues, clipSec, clipPath, prepTiming, ...(qa ? { qa } : {}),
        regular: { id: path.basename(clipPath), style: plan.style, gainsDb: [outGainDb, inGainDb],
          outgoingStartSec: plan.outgoing.startSample / plan.sampleRate,
          incomingStartSec: plan.incoming.startSample / plan.sampleRate,
          ...(stretch ? { stretch: stretch.map(([source, at]): [number, number] => [source / plan.sampleRate, at / plan.sampleRate]) } : {}),
          ...(vocalSwapSec === undefined ? {} : { vocalSwapSec }),
          ...(bassSwapSec === undefined ? {} : { bassSwapSec }) },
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

  if (remainingSec == null) return miss('the handoff clock is unknown');
  const windowMs = Math.floor((remainingSec - HARD_DEADLINE_SEC - 5) * 1000);
  if (windowMs < 20_000) return miss('the render deadline is too close');
  if (analyzerJobActive('pick-time-stems')) return miss('another stem render is using the analyzer');
  return renderRegularBlend(outTrack, inTrack,
    Date.now() + Math.min(windowMs, 240_000), opts);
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
