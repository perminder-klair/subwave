// The LLM tagging worker pool, reused by phases 2 and 4 of tag-library.
//
// Each LLM may have several batches in flight (settings.embedding.llmConcurrency,
// 1 by default), one per lane. A batch's prompt names no other track's tags, so
// the order the answers land in changes nothing. More lanes meet more rate limits,
// and one at a time those end the run: two failed calls in a row pause the leg
// (llm/internal/core/hold.ts), and a paused leg drops. So while a leg has more
// than one lane, a call it could not keep up with closes that lane and puts its
// batch back, and the last lane waits out one short pause, then carries on alone,
// with the one-at-a-time rules below. A closed lane stays closed for the run.

import * as db from '../library-db.js';
import * as settings from '../../settings.js';
import { primaryLeg, fallbackLeg, probeLegReachable, oneCallAtATime, type Leg } from '../../llm/provider.js';
import { TAG_CALL_KIND } from '../../schemas/llm-call-models.js';
import { isUnreachable, isQuotaOrAuthError, isHoldError, isLegBusy, errReason } from '../../llm/sdk.js';
import { tagBatch, tagOne, type TagResult } from '../tagger-core.js';
import { reportProgress } from '../tagger-progress.js';
import { logEvent } from './log.js';
import { tagInputFor, recordTagAnswer, answeredLabel, sharedTagLeg } from './tag-input.js';

// One LLM worker the batch loop pulls through. `pin` selects the leg (undefined
// = normal primary/fallback failover, single-LLM mode); `label` names the leg
// it asks. Each answer is stored under the leg that gave it (recordTagAnswer):
// a pinned worker's own, or the backup's when an unpinned call failed over.
interface TagConsumer {
  pin?: 'primary' | 'fallback';
  label: string;
  // Batches this leg may still have in flight; absent = 1.
  lanes?: number;
}

// One leg's lanes for one llmTagInBatches call.
interface LegRun {
  consumer: TagConsumer;
  open: number;
  // Dropped for the rest of the call: its other lanes take no new batch.
  dropped: boolean;
  // The last lane may wait out one pause: it was these lanes that caused it.
  mayWait: boolean;
}

// The longest pause the last lane waits out. A first `failing` hold is about 30 s;
// a longer one is the provider saying come back later, which the next run does.
const MAX_PAUSE_WAIT_MS = 90_000;

// The leg could not keep up and has other lanes to do this batch: close this one.
class LaneBusyError extends Error {}

interface TagState {
  tagged: number;
  callCount: number;
  processed: number;
  // Tracks that came back null from the LLM, or with moods but no energy
  // (#2488); surfaced in the progress channel.
  errors: number;
  // Answered with no usable mood (#2283): left untagged and marked, never counted
  // as tagged. `offVocab` = every mood it named was outside the vocabulary.
  untaggable: Array<{ id: string; offVocab: boolean }>;
  byLeg: Record<string, number>;
}

// Stamps the progress channel only: 'seed' = phase 2, 'learn' = phase 4 rounds.
interface TagPhaseInfo {
  phase: 'seed' | 'learn';
  round?: number;
}

// Tag one batch on one consumer's leg; returns the count tagged. Throws only
// when a pinned leg cannot recover this run, and the caller then requeues the
// batch. Upserts happen only after the batch resolves, so the requeue is
// lossless. Other failures salvage per track, so one bad line never sinks 25.
// Whether a failed call means this consumer's leg is unusable for the rest of
// the run. A pinned leg that is unreachable or refused drops (#438). A paused
// leg (llm/sdk isHoldError: refused or failing, no request made) drops pinned
// or not: every later call would fail the same way at once, so the salvage
// would turn the whole queue into errors in a second.
function legUnusable(consumer: TagConsumer, err: unknown): boolean {
  if (isHoldError(err)) return true;
  return !!consumer.pin && (isUnreachable(err as any) || isQuotaOrAuthError(err as any));
}

// A leg refused for quota, credit or its key, by the provider or by a pause
// that started from such a refusal.
function refusedLeg(err: any): boolean {
  return isQuotaOrAuthError(err) || (isHoldError(err) && err.kind === 'refused');
}

async function processBatch(
  batch: string[],
  leg: LegRun,
  promptHash: string,
  source: db.TagSource,
  state: TagState,
): Promise<number> {
  const { consumer } = leg;
  // Before legUnusable: a pinned leg's timeout reads as unreachable there.
  const rethrowIfUnfit = (err: any) => {
    const busy = isHoldError(err) ? err.kind === 'failing' : isLegBusy(err);
    if (busy && leg.open > 1) throw new LaneBusyError(errReason(err));
    if (legUnusable(consumer, err)) throw err;
  };
  const songs = batch.map(id => db.getTrack(id)).filter((t): t is db.TrackRecord => !!t);
  if (songs.length === 0) return 0;
  const input = songs.map(tagInputFor);
  const opts = consumer.pin ? { leg: consumer.pin } : {};

  let results: Array<TagResult | null>;
  try {
    results = await tagBatch(input, opts);
    state.callCount += 1;
  } catch (err: any) {
    // Host down, a quota/auth rejection (#438) or a paused leg: rethrow BEFORE
    // the per-track salvage, or this grinds 25 serial failures against a leg
    // that won't answer.
    rethrowIfUnfit(err);
    // A "batch length mismatch" is an expected degrade, not a failure: some
    // models don't return one entry per input track, so tag individually and log
    // at warning. Genuine batch errors keep the error line.
    const perTrackDegrade = /batch length mismatch/i.test(err.message || '');
    if (perTrackDegrade) {
      logEvent(
        'warning',
        `${consumer.label} didn't return one entry per track — tagging ` +
          `${songs.length} tracks individually this batch (expected for some models; just slower)`,
      );
    } else {
      logEvent(
        'error',
        `LLM batch failed (${songs.length} tracks) on ${consumer.label}: ${err.message} — falling back to per-track`,
      );
    }
    results = [];
    for (const song of input) {
      try {
        results.push(await tagOne(song, opts));
        state.callCount += 1;
      } catch (oneErr: any) {
        // Leg unusable mid-salvage: bail the batch, nothing is upserted yet.
        rethrowIfUnfit(oneErr);
        console.error(`[tag] per-track tag failed on ${consumer.label}: ${oneErr.message}`);
        results.push(null);
      }
    }
  }

  let tagged = 0;
  let noEnergy = 0;
  for (let j = 0; j < songs.length; j++) {
    const result = results[j];
    if (!result) {
      state.errors += 1;
      continue;
    }
    const outcome = recordTagAnswer(songs[j].id, input[j], result, { source, promptHash, model: consumer.label });
    if (outcome === 'untaggable') {
      state.untaggable.push({ id: songs[j].id, offVocab: !!result.offVocab });
      continue;
    }
    if (outcome === 'no-energy') {
      // Moods but no energy (#2488): nothing written, asked again next run.
      noEnergy += 1;
      state.errors += 1;
      continue;
    }
    tagged += 1;
    // Credited to the model that answered, the one the row is stamped with.
    const leg = answeredLabel(result, consumer.label);
    state.byLeg[leg] = (state.byLeg[leg] || 0) + 1;
  }
  if (noEnergy > 0) {
    logEvent(
      'warning',
      `${consumer.label} named moods but no energy for ${noEnergy} of ${songs.length} tracks — ` +
        'not saved, asked again next run',
    );
  }
  return tagged;
}

// Wait out the pause that closed this leg's other lanes, unless another leg
// empties the queue first. False = too long a pause, or a second one.
async function waitOutPause(leg: LegRun, err: unknown, batches: string[][]): Promise<boolean> {
  if (!leg.mayWait || !isHoldError(err) || err.kind !== 'failing') return false;
  if (err.retryAt - Date.now() > MAX_PAUSE_WAIT_MS) return false;
  leg.mayWait = false;
  logEvent(
    'info',
    `LLM ${leg.consumer.label} paused — going on one batch at a time in ` +
      `${Math.max(1, Math.ceil((err.retryAt - Date.now()) / 1000))}s`,
  );
  while (batches.length > 0 && Date.now() <= err.retryAt) {
    await new Promise(r => setTimeout(r, Math.min(500, err.retryAt - Date.now() + 1)));
  }
  return true;
}

// Every lane of one leg, side by side. The lanes never outnumber the batches.
async function runConsumer(
  batches: string[][],
  consumer: TagConsumer,
  ...rest: LaneArgs
): Promise<void> {
  const open = Math.max(1, Math.min(consumer.lanes ?? 1, batches.length));
  const leg: LegRun = { consumer, open, dropped: false, mayWait: open > 1 };
  await Promise.all(Array.from({ length: open }, () => runLane(batches, leg, ...rest)));
}

type LaneArgs = [
  promptHash: string,
  source: db.TagSource,
  total: number,
  state: TagState,
  phaseInfo: TagPhaseInfo,
  onDrop: ((err: any) => number) | null,
];

// Drain the shared `batches` queue with one lane of a leg. `shift()` between
// awaits is atomic, so two lanes never pull the same batch. A pinned leg that
// dies requeues its batch and returns; `onDrop` reports the legs left.
async function runLane(
  batches: string[][],
  leg: LegRun,
  promptHash: string,
  source: db.TagSource,
  total: number,
  state: TagState,
  phaseInfo: TagPhaseInfo,
  onDrop: ((err: any) => number) | null,
): Promise<void> {
  const { consumer } = leg;
  for (;;) {
    const batch = leg.dropped ? undefined : batches.shift();
    if (!batch) {
      leg.open -= 1;
      return;
    }
    try {
      const n = await processBatch(batch, leg, promptHash, source, state);
      state.tagged += n;
    } catch (err: any) {
      if (err instanceof LaneBusyError) {
        batches.unshift(batch);
        leg.open -= 1;
        consumer.lanes = Math.max(1, (consumer.lanes ?? 1) - 1);
        logEvent('warning', `LLM ${consumer.label} could not keep up (${err.message}) — ${leg.open} at once from here`);
        return;
      }
      // processBatch rethrows only for an unusable leg (legUnusable). Name
      // why: logging every drop as "unreachable" misdirects an operator whose
      // provider credits ran out.
      batches.unshift(batch);
      leg.open -= 1;
      if (leg.dropped) return;
      if (leg.open === 0 && await waitOutPause(leg, err, batches)) {
        leg.open = 1;
        continue;
      }
      leg.dropped = true;
      const remaining = onDrop ? onDrop(err) : 0;
      const reason = isHoldError(err)
        ? `paused after ${err.kind === 'refused' ? 'a refusal' : 'repeated failures'}`
        : isQuotaOrAuthError(err) ? 'quota/credit/auth rejected' : 'host unreachable';
      logEvent(
        'error',
        `LLM leg ${consumer.label} dropped — ${reason}: ${errReason(err)} (${remaining} leg(s) left)`,
      );
      return;
    }
    state.processed += 1;
    if (state.processed % 4 === 0) {
      console.log(`[tag] LLM-tagged ${state.tagged}/${total}`);
    }
    reportProgress({
      phase: phaseInfo.phase,
      label: 'Tagging with LLM',
      done: state.tagged,
      total,
      round: phaseInfo.round,
      errors: state.errors || undefined,
      llm: { legs: state.byLeg },
    });
  }
}

// Phase 2 + 4 LLM tagging: one failover-capable consumer, or two pinned ones in
// dual-LLM mode, draining a shared batch queue.
export async function llmTagInBatches(
  ids: string[],
  batchSize: number,
  promptHash: string,
  source: db.TagSource,
  consumers: TagConsumer[],
  phaseInfo: TagPhaseInfo,
): Promise<{ tagged: number; untaggable: string[]; callCount: number; byLeg: Record<string, number> }> {
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += batchSize) batches.push(ids.slice(i, i + batchSize));

  const state: TagState = { tagged: 0, callCount: 0, processed: 0, errors: 0, untaggable: [], byLeg: {} };
  reportProgress({
    phase: phaseInfo.phase,
    label: 'Tagging with LLM',
    done: 0,
    total: ids.length,
    round: phaseInfo.round,
  });

  if (consumers.length <= 1) {
    // No requeue/drop: the unpinned call already fails over internally, so an
    // error means the batch is genuinely unworkable this run. A paused leg
    // stops the run instead, leaving the rest for the next one.
    await runConsumer(batches, consumers[0], promptHash, source, ids.length, state, phaseInfo, null);
    if (batches.length > 0) {
      const abandoned = batches.reduce((n, b) => n + b.length, 0);
      logEvent('warning', `LLM paused — ${abandoned} tracks left for next run`);
    }
  } else {
    let alive = consumers.length;
    let quotaOrAuthDrop = false;
    await Promise.all(
      consumers.map(c =>
        runConsumer(batches, c, promptHash, source, ids.length, state, phaseInfo, (err: any) => {
          if (refusedLeg(err)) quotaOrAuthDrop = true;
          return --alive;
        })),
    );
    if (batches.length > 0) {
      const abandoned = batches.reduce((n, b) => n + b.length, 0);
      const hint = quotaOrAuthDrop
        ? ' — a leg was refused for quota/credit/auth; check the provider credit balance, spend cap, or API key'
        : '';
      logEvent('warning', `All LLM legs dropped — ${abandoned} tracks left for next run${hint}`);
    }
  }
  logUntaggable(state.untaggable);
  return {
    tagged: state.tagged,
    untaggable: state.untaggable.map(u => u.id),
    callCount: state.callCount,
    byLeg: state.byLeg,
  };
}

// One line per kind, so "the model couldn't tell" reads apart from "it answered
// outside the vocabulary", which is a vocabulary or model problem.
function logUntaggable(untaggable: TagState['untaggable']): void {
  const list = (ids: string[]) => ids.slice(0, 20).join(', ') + (ids.length > 20 ? `, … ${ids.length - 20} more` : '');
  const cantTell = untaggable.filter(u => !u.offVocab).map(u => u.id);
  const offVocab = untaggable.filter(u => u.offVocab).map(u => u.id);
  if (cantTell.length > 0) {
    logEvent(
      'info',
      `${cantTell.length} untaggable (the model couldn't tell; not re-asked until ` +
        `the vocabulary, the model, their metadata or their measured sound changes): ${list(cantTell)}`,
    );
  }
  if (offVocab.length > 0) {
    logEvent(
      'warning',
      `${offVocab.length} untaggable (every mood was outside the vocabulary; not re-asked until ` +
        `the vocabulary, the model, their metadata or their measured sound changes): ${list(offVocab)}`,
    );
  }
}

// The batches a leg may have in flight: the operator's setting, except a leg that
// takes one call at a time whatever they set.
function lanesFor(leg: Leg): number {
  if (oneCallAtATime(leg.cfg)) return 1;
  const n = Number(settings.get()?.embedding?.llmConcurrency);
  return Number.isInteger(n) ? Math.max(1, Math.min(8, n)) : 1;
}

// Dual-LLM mode activates when a fallback is configured, shares tagging, is
// distinct from the primary, and answers a cheap probe; otherwise one
// failover-capable consumer.
export async function resolveTagConsumers(): Promise<TagConsumer[]> {
  const consumers = await resolveLegs();
  for (const c of consumers) {
    if ((c.lanes ?? 1) > 1) logEvent('info', `LLM ${c.label}: up to ${c.lanes} batches at once`);
  }
  return consumers;
}

async function resolveLegs(): Promise<TagConsumer[]> {
  const primary = primaryLeg(TAG_CALL_KIND);
  const alone: TagConsumer[] = [{ label: primary.label, lanes: lanesFor(primary) }];
  const fb = sharedTagLeg();
  if (!fb) {
    if (fallbackLeg(TAG_CALL_KIND)) {
      logEvent('info', 'Backup LLM is set not to share library tagging — single-LLM mode');
    }
    return alone;
  }

  const sameHost =
    (primary.cfg.ollamaUrl || '') === (fb.cfg.ollamaUrl || '') &&
    (primary.cfg.baseUrl || '') === (fb.cfg.baseUrl || '');
  if (fb.label === primary.label && sameHost) {
    logEvent('info', 'Fallback LLM identical to primary — single-LLM mode');
    return alone;
  }

  if (!(await probeLegReachable(fb))) {
    logEvent('info', `Fallback LLM (${fb.label}) unreachable — single-LLM mode`);
    return alone;
  }

  logEvent('info', `Dual-LLM mode active: primary=${primary.label} + fallback=${fb.label}`);
  return [
    { pin: 'primary', label: primary.label, lanes: lanesFor(primary) },
    { pin: 'fallback', label: fb.label, lanes: lanesFor(fb) },
  ];
}

