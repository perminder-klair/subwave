// The LLM tagging worker pool, reused by phases 2 and 4 of tag-library.

import * as db from '../library-db.js';
import * as runlog from '../run-log.js';
import { count } from '../run-log-format.js';
import { llmWhere, modelName } from '../run-log-where.js';
import { primaryLeg, fallbackLeg, probeLegReachable } from '../../llm/provider.js';
import { TAG_CALL_KIND } from '../../schemas/llm-call-models.js';
import { isUnreachable, isQuotaOrAuthError, isHoldError, errReason } from '../../llm/sdk.js';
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
}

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

// Models already known to answer some batches short, so it is said once a run.
const degradeSaid = new Set<string>();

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
  consumer: TagConsumer,
  promptHash: string,
  source: db.TagSource,
  state: TagState,
): Promise<number> {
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
    if (legUnusable(consumer, err)) throw err;
    // A "batch length mismatch" is an expected degrade, not a failure: some
    // models don't return one entry per input track, so tag individually and log
    // at warning. Genuine batch errors keep the error line.
    const perTrackDegrade = /batch length mismatch/i.test(err.message || '');
    if (perTrackDegrade) {
      if (!degradeSaid.has(consumer.label)) {
        degradeSaid.add(consumer.label);
        logEvent(
          'warning',
          `${modelName(consumer.label)} did not answer once per track, so its tracks are asked one by one when that happens ` +
            '(expected with some models, only slower). A smaller batch size can help.',
        );
      }
      runlog.debug(`${consumer.label}: ${songs.length} tracks asked one by one (${err.message})`);
    } else {
      logEvent(
        'error',
        `${modelName(consumer.label)} failed on a batch (${errReason(err)}), so its tracks are asked one by one. ` +
          'If it keeps failing, check the LLM server and the model.',
      );
      runlog.debug(`${consumer.label}: batch of ${songs.length} failed: ${err.message}`);
    }
    results = [];
    for (const song of input) {
      try {
        results.push(await tagOne(song, opts));
        state.callCount += 1;
      } catch (oneErr: any) {
        // Leg unusable mid-salvage: bail the batch, nothing is upserted yet.
        if (legUnusable(consumer, oneErr)) throw oneErr;
        logEvent('warning', `${modelName(consumer.label)} gave no answer for some tracks (${errReason(oneErr)}); they are asked again next run.`);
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
      `${modelName(consumer.label)} named moods but no energy for some tracks: those answers are not saved, and the tracks are asked again next run.`,
    );
    runlog.debug(`${consumer.label}: no energy for ${noEnergy} of ${songs.length} tracks`);
  }
  return tagged;
}

// Drain the shared `batches` queue with one consumer. `shift()` between awaits
// is atomic, so two consumers never pull the same batch. A pinned consumer whose
// leg dies requeues its batch and returns; `onDrop` reports the legs left.
async function runConsumer(
  batches: string[][],
  consumer: TagConsumer,
  promptHash: string,
  source: db.TagSource,
  total: number,
  state: TagState,
  phaseInfo: TagPhaseInfo,
  onDrop: ((err: any) => number) | null,
): Promise<void> {
  for (;;) {
    const batch = batches.shift();
    if (!batch) return;
    try {
      const n = await processBatch(batch, consumer, promptHash, source, state);
      state.tagged += n;
    } catch (err: any) {
      // processBatch rethrows only for an unusable leg (legUnusable). Name
      // why: logging every drop as "unreachable" misdirects an operator whose
      // provider credits ran out.
      batches.unshift(batch);
      const remaining = onDrop ? onDrop(err) : 0;
      const reason = isHoldError(err)
        ? `paused after ${err.kind === 'refused' ? 'a refusal' : 'repeated failures'}${err.reason ? `: ${err.reason}` : ''}`
        : isQuotaOrAuthError(err) ? `refused for quota, credit or its key: ${errReason(err)}` : `its server did not answer: ${errReason(err)}`;
      logEvent(
        'error',
        `${modelName(consumer.label)} stopped tagging (${reason}). ` +
          (remaining > 0 ? 'The other LLM takes over its tracks.' : 'Check the LLM server, its key and its credit.'),
      );
      return;
    }
    state.processed += 1;
    runlog.progress(state.tagged + state.untaggable.length + state.errors, total);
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
): Promise<{ tagged: number; untaggable: string[]; failed: number; callCount: number; byLeg: Record<string, number> }> {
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
      logEvent('warning', `${count(abandoned, 'track')} not asked, because the LLM is paused: left for the next run.`);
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
        ? ' One was refused for quota, credit or its key: check the provider credit balance, spend cap or API key.'
        : '';
      logEvent('warning', `${count(abandoned, 'track')} not asked, because no LLM is left: left for the next run.${hint}`);
    }
  }
  logUntaggable(state.untaggable);
  return {
    tagged: state.tagged,
    untaggable: state.untaggable.map(u => u.id),
    failed: state.errors,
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
      `The model could not tell ${count(cantTell.length, 'track')}: not asked again until ` +
        'the vocabulary, the model, their details or their measured sound change',
    );
    runlog.debug(`could not tell: ${list(cantTell)}`);
  }
  if (offVocab.length > 0) {
    logEvent(
      'warning',
      `The model answered ${count(offVocab.length, 'track')} only with moods the station does not know: left untagged, and not asked ` +
        'again until the vocabulary, the model, their details or their measured sound change. If there are many, try another model.',
    );
    runlog.debug(`moods outside the vocabulary: ${list(offVocab)}`);
  }
}

// Dual-LLM mode activates when a fallback is configured, shares tagging, is
// distinct from the primary, and answers a cheap probe; otherwise one
// failover-capable consumer.
export async function resolveTagConsumers(): Promise<TagConsumer[]> {
  const primary = primaryLeg(TAG_CALL_KIND);
  const fb = sharedTagLeg();
  if (!fb) {
    if (fallbackLeg(TAG_CALL_KIND)) {
      logEvent('info', 'The fallback LLM is set not to share library tagging, so the primary does the tagging');
    }
    return [{ label: primary.label }];
  }

  const sameHost =
    (primary.cfg.ollamaUrl || '') === (fb.cfg.ollamaUrl || '') &&
    (primary.cfg.baseUrl || '') === (fb.cfg.baseUrl || '');
  if (fb.label === primary.label && sameHost) {
    logEvent('info', 'The fallback LLM is the same as the primary, so one LLM does the tagging');
    return [{ label: primary.label }];
  }

  if (!(await probeLegReachable(fb))) {
    logEvent('info', `The fallback ${llmWhere(fb)} did not answer, so the primary does the tagging alone`);
    return [{ label: primary.label }];
  }

  logEvent('info', 'Both LLMs answer, so they share the tagging');
  return [
    { pin: 'primary', label: primary.label },
    { pin: 'fallback', label: fb.label },
  ];
}

