/** Prepare a source-verified Stem Beats clip for a held queue pair. */
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { config } from '../config.js';
import * as settings from '../settings.js';
import { stemBeatsEnabled } from './regular-stem-mode.js';
import * as analyzer from '../music/analyzer.js';
import * as loudness from '../music/loudness.js';
import { planStemBeatsPair } from '../music/stem-beats-pair.js';
import { stemPreparationTiming, withStemBeatsWindows, type StemBeatsPreview, type StemPreparationTiming } from '../music/stem-beats-extraction.js';
import { bulkPassRunning } from '../music/tagger-lock.js';
import { STEM_BEATS_MIN_BUDGET_SEC, stemBeatsRenderBudgetMs, stemBeatsSpliceConflicts } from './stem-beats-prep-policy.js';
import { clipSeamCues } from './stem-seam.js';
import { analyzerJobActive, claimAnalyzerJob, releaseAnalyzerJob } from '../music/analyzer-job-slot.js';
import { cachedStemBeatsCues } from '../music/whole-beat-grid.js';
import { clipQaFromWire, type ClipQa } from '../schemas/transitions.js';
import { verifierGrid } from '../music/bar-metre.js';

type ReadyPair = Extract<ReturnType<typeof planStemBeatsPair>, { outcome: 'ready' }>;
export type StemBeatsPlayback = Pick<ReadyPair, 'timing' | 'tempo' | 'style' | 'brightness'> & {
  gainsDb: [number, number];
  /** Clip second the outgoing singer hands over at. Absent: the singers barely meet, or an older analyzer. */
  vocalSwapSec?: number;
  /** Clip second the incoming rhythm and bass really take over, when the render moved
   *  it earlier than `timing.handoverFrame`. The plan keeps its own: a prepared render
   *  is checked against it. */
  handoverSec?: number;
};

export type StemBeatsTrack = loudness.LoudnessTrack & { title?: string | null; gainDb?: number };

export async function maybeRenderStemBeats(
  outgoing: StemBeatsTrack,
  incoming: StemBeatsTrack,
  remainingSec: number | null,
  log?: (kind: 'mix' | 'warn', message: string) => void,
  opts: {
    occurrence?: string;
    pairStillAdjacent?: () => boolean;
    outTrimEndSec?: number | null;
    outCueInSec?: number | null;
  } = {},
): Promise<{ clipPath: string; leadPath: string; entryPath: string; clipSec: number; outCueSec: number; inCueSec: number; preview: StemBeatsPreview; beatsPlayback: StemBeatsPlayback; prepTiming: StemPreparationTiming; qa?: ClipQa } | null> {
  if (!stemBeatsEnabled()
      || !settings.getEffectivePersona()?.djMode
      || !outgoing.id || !incoming.id || remainingSec == null || bulkPassRunning()) return null;
  const pairLabel = `${outgoing.title || outgoing.id} → ${incoming.title || incoming.id}`;
  if (analyzerJobActive('pick-time-stems')) {
    log?.('warn', `Stem Beats fallback: analyzer is busy for ${pairLabel}`);
    return null;
  }
  const budgetMs = stemBeatsRenderBudgetMs(remainingSec);
  if (budgetMs < STEM_BEATS_MIN_BUDGET_SEC * 1000) {
    log?.('warn', `Stem Beats fallback: not enough time to render ${pairLabel}`);
    return null;
  }
  const deadlineMs = Date.now() + budgetMs;
  const plan = planStemBeatsPair(outgoing.id, incoming.id, opts.occurrence);
  if (plan.outcome !== 'ready') {
    const reason = {
      'missing-cues': 'one or both tracks have no prepared cues',
      'no-cues': 'the prepared cues do not cover this direction',
      'tempo-rejected': 'the cue tempos are incompatible',
      'window-unavailable': 'no usable phrase windows fit this pair',
      unavailable: 'the pair is unavailable',
    }[plan.outcome];
    log?.('mix', `Stem Beats fallback: ${reason} for ${pairLabel}`);
    return null;
  }

  const cues = clipSeamCues({
    blendStartSec: plan.timing.outgoingStartSample / plan.timing.sampleRate,
    inCueSec: plan.timing.incomingResumeSample / plan.timing.sampleRate,
  });
  if (stemBeatsSpliceConflicts(cues, { outCueInSec: opts.outCueInSec ?? 0, outTrimEndSec: opts.outTrimEndSec ?? null })) {
    log?.('mix', `Stem Beats fallback: the splice conflicts with an existing cue or trim for ${pairLabel}`);
    return null;
  }

  const outGainDb = typeof outgoing.gainDb === 'number' ? outgoing.gainDb : (await loudness.resolveGainDb(outgoing) ?? 0);
  const inGainDb = await loudness.resolveGainDb(incoming) ?? 0;
  const transitions = path.join(config.stateDir, 'transitions');
  await mkdir(transitions, { recursive: true, mode: 0o777 });
  const name = `stembeats-${randomBytes(16).toString('hex')}.wav`;
  const finalPath = path.join(transitions, name);
  const stagedPath = `${finalPath}.tmp`;
  const leadPath = finalPath.replace(/\.wav$/, '-lead.wav');
  const entryPath = finalPath.replace(/\.wav$/, '-entry.wav');
  if (!claimAnalyzerJob('pick-time-stems')) {
    log?.('warn', `Stem Beats fallback: analyzer slot unavailable for ${pairLabel}`);
    return null;
  }
  const started = performance.now();
  let stage = 'source extraction';
  try {
    log?.('mix', `Stem Beats: extracting and rendering ${pairLabel}`);
    const result = await withStemBeatsWindows(plan, deadlineMs, async ({ outgoing: outWindow, incoming: inWindow }, evidenceCurrent) => {
      const output = path.join(path.dirname(outWindow.directory), 'audition.wav');
      stage = 'audition rendering';
      const renderStarted = performance.now();
      // The incoming window is the recording from 0 to where it resumes.
      const incomingGrid = verifierGrid(cachedStemBeatsCues(incoming.id!)?.grid, 0,
        plan.timing.incomingResumeSample / plan.timing.sampleRate * 1000);
      const answer = await analyzer.requestStemBeatsAudition({
        ...(incomingGrid ? { incoming_grid: incomingGrid } : {}),
        timing: plan.timing,
        mix_style: plan.style,
        brightness: plan.brightness,
        outgoing: outWindow,
        incoming: inWindow,
        out_gain_db: outGainDb,
        in_gain_db: inGainDb,
        output,
      }, deadlineMs);
      const prepTiming = stemPreparationTiming({ outgoing: outWindow, incoming: inWindow }, performance.now() - renderStarted);
      const clip = answer?.data?.stem_beats_audition as { path?: unknown; clip_sec?: unknown; qa?: unknown; vocal_swap_sec?: unknown; handover_sec?: unknown } | undefined;
      if (answer?.status !== 'ok' || clip?.path !== output || typeof clip.clip_sec !== 'number'
          || clip.clip_sec !== plan.timing.clipFrames / plan.timing.sampleRate || clip.clip_sec <= 2) {
        throw new Error(answer?.reason ?? 'Stem Beats audition render failed.');
      }
      stage = 'publishing render files';
      await copyFile(output, stagedPath);
      await copyFile(path.join(path.dirname(output), 'lead.wav'), leadPath);
      await copyFile(path.join(path.dirname(output), 'entry.wav'), entryPath);
      if ((await stat(stagedPath)).size < 44) throw new Error('Stem Beats audition clip is empty.');
      if (!evidenceCurrent()) throw new Error('The Stem Beats plan changed or expired during rendering.');
      await rename(stagedPath, finalPath);
      const qa = clipQaFromWire(clip.qa);
      const swap = clip.vocal_swap_sec;
      const vocalSwapSec = typeof swap === 'number' && swap > 0 && swap < clip.clip_sec ? swap : undefined;
      const handover = clip.handover_sec;
      const handoverSec = typeof handover === 'number' && handover > plan.timing.incomingEntryFrame / plan.timing.sampleRate
        && handover < plan.timing.handoverFrame / plan.timing.sampleRate ? handover : undefined;
      return {
        clipPath: finalPath, leadPath, entryPath, clipSec: clip.clip_sec, ...cues, prepTiming, ...(qa ? { qa } : {}),
        beatsPlayback: { timing: plan.timing, tempo: plan.tempo, style: plan.style, brightness: plan.brightness, gainsDb: [outGainDb, inGainDb] as [number, number],
          ...(vocalSwapSec === undefined ? {} : { vocalSwapSec }), ...(handoverSec === undefined ? {} : { handoverSec }) },
        preview: {
          directory: path.dirname(outWindow.directory),
          outgoingTrackId: outgoing.id!, incomingTrackId: incoming.id!,
          outgoing: outWindow, incoming: inWindow,
        },
      };
    }, {
      retainOnSuccess: true,
      stillCurrent: () => stemBeatsEnabled() && opts.pairStillAdjacent?.() !== false,
    });
    const { vocalSwapSec: swapSec, handoverSec: earlySec, timing } = result.beatsPlayback;
    const moments = (swapSec === undefined ? '' : `, singers swap at ${swapSec.toFixed(1)}s`)
      + (earlySec === undefined ? '' : `, hands over early at ${earlySec.toFixed(1)}s, planned ${(timing.handoverFrame / timing.sampleRate).toFixed(1)}s`);
    log?.('mix', `Stem Beats render ready: ${pairLabel} (${result.clipSec.toFixed(1)}s${moments}; ${((performance.now() - started) / 1000).toFixed(1)}s prep)`);
    return result;
  } catch (error) {
    await rm(stagedPath, { force: true }).catch(() => {});
    await Promise.all([finalPath, leadPath, entryPath].map(file => rm(file, { force: true }).catch(() => {})));
    log?.('warn', `Stem Beats fallback: render failed for ${pairLabel} during ${stage} after ${((performance.now() - started) / 1000).toFixed(1)}s of ${(budgetMs / 1000).toFixed(1)}s: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  } finally {
    releaseAnalyzerJob('pick-time-stems');
  }
}
