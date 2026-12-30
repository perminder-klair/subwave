// Render stem transitions and return cue points shifted by the seam overlap.
// Any miss or failure leaves the normal pair-aware crossfade available.
// docs/stem-transitions-research.md.

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { config } from '../config.js';
import * as settings from '../settings.js';
import { regularStemBlendsEnabled } from './regular-stem-mode.js';
import * as analyzer from '../music/analyzer.js';
import * as db from '../music/library-db.js';
import * as library from '../music/library.js';
import * as loudness from '../music/loudness.js';
import { stemPreparationTiming, withVerifiedStemWindows, type StemBeatsPreview, type StemPreparationTiming } from '../music/stem-beats-extraction.js';
import { blendOutro, enabledNewShapes, planRegularStemBlend, tempoGapText, type Refused, type RegularStemBlendStyle } from './regular-stem-plan.js';
import { handoverAffordable, spanning } from './stem-handover-plan.js';
import { cachedWholeBeatGridEvidence } from '../music/whole-beat-grid.js';
import { bulkPassRunning } from '../music/tagger-lock.js';
import { HARD_DEADLINE_SEC } from './drain-policy.js';
import { CLIP_SEAM_CROSS_SEC, clipSeamCues, type ClipSeamCues } from './stem-seam.js';
import { analyzerJobActive, claimAnalyzerJobBy, releaseAnalyzerJob } from '../music/analyzer-job-slot.js';
import { gridBpm } from '../music/bar-metre.js';
import { z } from 'zod';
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
  /** The blend hands over between two lines instead of crossfading; `stretch`
   *  and the two start seconds are then only where each side's audio begins. */
  handover?: StemHandover;
};

/** A handover as the renderer chose it, in clip seconds. */
export type StemHandover = {
  beats: number;
  lineEndsSec: number;
  voiceInSec: number;
  arrivesSec: number;
  /** Outgoing source seconds that pass in one clip second. */
  outgoingRate: number;
  /** Where each side's music is read from: (clip second, source second). */
  outgoingFrom: [number, number][];
  incomingFrom: [number, number][];
};

const seconds = z.number().finite().nonnegative();
const HandoverAnswer = z.object({
  outgoing_start_sample: z.number().int().nonnegative(),
  incoming_end_sample: z.number().int().positive(),
  beats: z.number().int().positive(),
  line_ends_sec: seconds,
  voice_in_sec: seconds,
  arrives_sec: seconds,
  outgoing_rate: z.number().finite().positive(),
  outgoing_from: z.array(z.tuple([seconds, seconds])).min(1).max(32),
  incoming_from: z.array(z.tuple([seconds, seconds])).min(1).max(32),
});

// What a second of music last cost this process to separate, in seconds; null
// until a run has been measured. One restored from the cache says nothing.
let separationCost: number | null = null;

interface BlendPlan extends ClipSeamCues {
  clipPath: string;
  /** A handover's clip again in two parts, split where the incoming song enters. */
  leadPath?: string;
  entryPath?: string;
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
  return { out: { ...out, outro: blendOutro(out.outro, library.get(outId)?.outro) }, inn };
}

type BlendOptions = {
  outCapped?: boolean;
  outTrimEndSec?: number | null;
  inHeadTrimmed?: boolean;
  pairStillAdjacent?: () => boolean;
  log?: (message: string) => void;
};

// The shapes chosen on the last few blends, oldest first (variety, #2638).
// In memory only, like the transition anti-streak ledger: a restart forgets it.
let recentShapes: string[] = [];

/** The new shapes the operator has switched on. Each is off by default, so a
 *  station that never touched them airs exactly today's three shapes. */
function enabledShapes() {
  const t = settings.get()?.transitions as { stemBlendShapes?: Record<string, boolean> } | undefined;
  const flags = t?.stemBlendShapes;
  return enabledNewShapes({
    'loop-tighten': flags?.loopTighten === true,
    'drum-band-split': flags?.drumBandSplit === true,
    'filtered-exit': flags?.filteredExit === true,
    'held-vocal': flags?.heldVocal === true,
    'harmonic-sustain': flags?.harmonicSustain === true,
  });
}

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
    refused && (why => refused(
      `${why} · overall ${tempoGapText(gridBpm(outGrid.grid), gridBpm(inGrid.grid))}`)),
    { enabledShapes: enabledShapes(), recentShapes });
  return plan && {
    ...plan,
    outgoing: { ...plan.outgoing, revision: outGrid?.revision },
    incoming: { ...plan.incoming, revision: inGrid?.revision },
  };
}

/** Whether Stem Blend can mix this pair, asked without rendering it. Which mix
 *  such a pair gets is stem-beats-prep-policy.ts `stemBeatsGoFirst`. True says
 *  nothing about whether a render would finish in time. */
export function stemBlendSuits(
  outTrack: BlendTrack, inTrack: BlendTrack, opts: Pick<BlendOptions, 'outTrimEndSec'> = {},
): boolean {
  return regularStemBlendsEnabled() && !!outTrack.id && !!inTrack.id
    && regularBlendPlan(outTrack, inTrack, opts.outTrimEndSec) != null;
}

// A grid or cue job holds the analyzer for seconds, and the blend is usually
// asked for minutes before it airs, so a busy slot is waited for. Never into the
// last minute of the render's own time: a separation and a render take half of it.
const SLOT_WAIT_MS = 30_000;
const SLOT_WAIT_LEAVES_MS = 60_000;

async function renderRegularBlend(
  outTrack: BlendTrack,
  inTrack: BlendTrack,
  deadlineMs: number,
  opts: BlendOptions,
): Promise<BlendPlan | null> {
  const readPlan = (refused?: Refused) => regularBlendPlan(outTrack, inTrack, opts.outTrimEndSec, refused);
  const refused: Refused = why => opts.log?.(
    `Regular Stem Blend fallback: "${outTrack.title ?? outTrack.id}" → "${inTrack.title ?? inTrack.id}": ${why}`);
  if (!readPlan(refused)) return null;
  const asked = Date.now();
  const adjacent = () => opts.pairStillAdjacent?.() !== false;
  if (!await claimAnalyzerJobBy('pick-time-stems', Math.min(asked + SLOT_WAIT_MS, deadlineMs - SLOT_WAIT_LEAVES_MS), adjacent)) {
    opts.log?.(`Regular Stem Blend fallback: ${adjacent() ? 'the analyzer slot is busy' : 'the pair changed while waiting for the analyzer'}`);
    return null;
  }
  try {
    const waitedMs = Date.now() - asked;
    if (waitedMs >= 100) opts.log?.(`Regular Stem Blend: waited ${(waitedMs / 1000).toFixed(1)}s for the analyzer`);
    // Read again: the job waited for may have measured one of these two.
    const plan = readPlan(refused);
    return plan && await renderClaimedBlend(plan, readPlan, outTrack, inTrack, deadlineMs, opts);
  } finally {
    releaseAnalyzerJob('pick-time-stems');
  }
}

// The render itself, with the analyzer slot held by the caller.
async function renderClaimedBlend(
  plan: NonNullable<ReturnType<typeof regularBlendPlan>>,
  readPlan: () => ReturnType<typeof regularBlendPlan>,
  outTrack: BlendTrack,
  inTrack: BlendTrack,
  deadlineMs: number,
  opts: BlendOptions,
): Promise<BlendPlan | null> {
  const outId = outTrack.id!;
  const inId = inTrack.id!;
  const { stretch } = plan;
  // Room to hear more of both songs, so the renderer can hand over between two
  // lines? Without it the plain blend is still made, from its own windows.
  const lengthSec = (window: { startSample: number; endSample: number }) => (window.endSample - window.startSample) / plan.sampleRate;
  const wide = plan.handover && {
    outgoing: spanning(plan.outgoing, plan.handover.outgoing), incoming: spanning(plan.incoming, plan.handover.incoming),
  };
  const heard = wide && Math.max(lengthSec(wide.outgoing), lengthSec(wide.incoming)) <= 120
    && handoverAffordable(deadlineMs - Date.now(), lengthSec(wide.outgoing) + lengthSec(wide.incoming), separationCost) ? wide : null;
  const evidence = JSON.stringify(plan);
  const stillCurrent = () => opts.pairStillAdjacent?.() !== false
    && regularStemBlendsEnabled()
    && JSON.stringify(readPlan()) === evidence;

  const clipPath = path.join(transitionsDir(), `stemblend-${randomUUID()}.wav`);
  const stagedPath = `${clipPath}.tmp`;
  const leadPath = clipPath.replace(/\.wav$/, '-lead.wav');
  const entryPath = clipPath.replace(/\.wav$/, '-entry.wav');
  try {
    const outGainDb = outTrack.gainDb ?? (await loudness.resolveGainDb(outTrack) ?? 0);
    const inGainDb = await loudness.resolveGainDb(inTrack) ?? 0;
    await mkdir(transitionsDir(), { recursive: true, mode: 0o777 });
    const started = performance.now();
    const rendered = await withVerifiedStemWindows<BlendPlan>(heard ?? plan, deadlineMs, stillCurrent, async (windows, evidenceCurrent) => {
      const extractedSec = (performance.now() - started) / 1000;
      const output = path.join(path.dirname(windows.outgoing.directory), 'audition.wav');
      const extractionMs = (windows.outgoing.extractionMs ?? 0) + (windows.incoming.extractionMs ?? 0);
      if (windows.outgoing.extractionMs && windows.incoming.extractionMs) {
        const { outgoing, incoming } = heard ?? plan;
        separationCost = extractionMs / 1000 / (lengthSec(outgoing) + lengthSec(incoming));
      }
      const renderStarted = performance.now();
      const answer = await analyzer.requestStemBeatsAudition({
        ...windows, regular_style: plan.style, regular_spec: plan.spec, output,
        out_gain_db: outGainDb, in_gain_db: inGainDb,
        incoming_grid: plan.incomingGrid, stretch,
        ...(heard && plan.handover ? {
          blend: {
            outgoing: { startSample: plan.outgoing.startSample, endSample: plan.outgoing.endSample },
            incoming: { startSample: plan.incoming.startSample, endSample: plan.incoming.endSample },
          },
          handover: { outgoingLines: plan.handover.outgoingLines, incomingLines: plan.handover.incomingLines,
            outgoingGoesOn: plan.handover.outgoingGoesOn, ...(plan.handover.doubled ? { doubled: true } : {}) },
        } : {}),
      }, deadlineMs);
      const prepTiming = stemPreparationTiming(windows, performance.now() - renderStarted);
      const clip = answer?.data?.stem_beats_audition as { path?: unknown; clip_sec?: unknown; qa?: unknown; kick_shift_ms?: unknown; vocal_swap_sec?: unknown; bass_swap_sec?: unknown; handover?: unknown; no_handover?: unknown } | undefined;
      // The plain clip lasts as long as its incoming bars. An analyzer older
      // than the stretch renders the outgoing length instead, one older than
      // the handover the whole of what it was given, and the length check
      // below turns either into the normal transition.
      const parsed = heard && clip?.handover != null ? HandoverAnswer.safeParse(clip.handover) : null;
      const handover = parsed?.success ? parsed.data : null;
      const outStart = handover?.outgoing_start_sample ?? plan.outgoing.startSample;
      const inEnd = handover?.incoming_end_sample ?? plan.incoming.endSample;
      const clipSec = handover ? clip?.clip_sec : (inEnd - plan.incoming.startSample) / plan.sampleRate;
      if (answer?.status !== 'ok' || clip?.path !== output || typeof clipSec !== 'number' || clip.clip_sec !== clipSec
        || (parsed && !parsed.success)
        // A handover plays only what was separated for it, and in its own order.
        || (handover && heard && (outStart < heard.outgoing.startSample || inEnd > heard.incoming.endSample
          || !(handover.line_ends_sec < handover.arrives_sec && handover.voice_in_sec <= handover.arrives_sec
            && handover.arrives_sec < clipSec && clipSec <= 120)))) {
        throw new Error(answer?.reason ?? 'the analyzer returned an invalid regular blend');
      }
      const cues = clipSeamCues({ blendStartSec: outStart / plan.sampleRate, inCueSec: inEnd / plan.sampleRate });
      await copyFile(output, stagedPath);
      if ((await stat(stagedPath)).size < 44) throw new Error('the rendered clip is empty');
      if (handover) {
        await copyFile(path.join(path.dirname(output), 'lead.wav'), leadPath);
        await copyFile(path.join(path.dirname(output), 'entry.wav'), entryPath);
      }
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
      // The renderer's own words where it listened; an older one gives none.
      const why = !wide ? 'its bars cannot be counted for a handover'
        : !heard ? 'too little time to listen for the singers'
          : typeof clip.no_handover === 'string' ? clip.no_handover.slice(0, 160) : 'the renderer gave no reason';
      const swapped = (handover ? `, next singer ${handover.beats} beats after the last line at ${handover.arrives_sec.toFixed(1)}s` : '')
        + (vocalSwapSec === undefined ? '' : `, singers swap at ${vocalSwapSec.toFixed(1)}s`)
        + (bassSwapSec === undefined ? '' : `, bass swaps at ${bassSwapSec.toFixed(1)}s`)
        + (handover ? '' : `, plain blend: ${why}`);
      opts.log?.(`Regular Stem Blend ready (${plan.style}, tempo matched${aligned}${swapped}): ${extractedSec.toFixed(1)}s window prep, ${((performance.now() - started) / 1000 - extractedSec).toFixed(1)}s render`);
      const qa = clipQaFromWire(clip.qa);
      return {
        ...cues, clipSec, clipPath, prepTiming, ...(qa ? { qa } : {}),
        // The outgoing song plays its last line alone, under its own name.
        ...(handover ? { leadPath, entryPath } : {}),
        regular: { id: path.basename(clipPath), style: plan.style, gainsDb: [outGainDb, inGainDb],
          outgoingStartSec: outStart / plan.sampleRate,
          ...(handover ? {
            incomingStartSec: inEnd / plan.sampleRate - clipSec,
            handover: { beats: handover.beats, lineEndsSec: handover.line_ends_sec, voiceInSec: handover.voice_in_sec,
              arrivesSec: handover.arrives_sec, outgoingRate: handover.outgoing_rate,
              outgoingFrom: handover.outgoing_from, incomingFrom: handover.incoming_from },
          } : {
            incomingStartSec: plan.incoming.startSample / plan.sampleRate,
            stretch: stretch.map(([source, at]): [number, number] => [source / plan.sampleRate, at / plan.sampleRate]),
          }),
          ...(vocalSwapSec === undefined ? {} : { vocalSwapSec }),
          ...(bassSwapSec === undefined ? {} : { bassSwapSec }) },
        preview: { ...windows, directory: path.dirname(windows.outgoing.directory),
          outgoingTrackId: outId, incomingTrackId: inId },
      };
    }, { retainOnSuccess: true, cacheFeature: 'stem-blend' });
    // Remember the shape for the variety rule (#2638), after the evidence
    // checks are done: the chosen plan must stay stable while it renders.
    recentShapes = [...recentShapes, plan.style].slice(-4);
    return rendered;
  } catch (err) {
    await unlink(stagedPath).catch(() => {});
    await Promise.all([clipPath, leadPath, entryPath].map(file => unlink(file).catch(() => {})));
    opts.log?.(`Regular Stem Blend fallback: ${err instanceof Error ? err.message : String(err)}`);
    return null;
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
