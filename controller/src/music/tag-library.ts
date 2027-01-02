// Library tagger orchestrator. Phases: 0 enrich → 1 embed → 2 seed →
// 3 KNN-propagate → 4 active-learn → 5 acoustic analyze, then a forward run
// re-embeds the vectors phase 5's measurements marked. Between the two it asks
// the LLM again about the new tracks it could not tell before phase 5 measured
// them (tag-library/reask-policy.ts). Each phase short-circuits cleanly so
// partial runs make progress.
//
// Run:  docker exec sub-wave-controller npx tsx src/music/tag-library.ts
// Flags:
//   --limit N             cap NEW tracks considered this run (default: all)
//   --batch N             LLM batch size (default 25)
//   --seeds N             override seed budget
//   --max-rounds N        cap active-learning rounds (default 3)
//   --no-propagate        only embed + seed, skip phases 3-4 (debug)
//   --reseed              drop + rebuild track_vectors; re-embed from scratch
//   --re-enrich           null out enrichment cache and re-fetch from Navidrome
//   --discogs-backfill    with Discogs tags on, look up every track still
//                         without a Discogs answer (a normal run takes only
//                         the tracks it enriches); --re-enrich re-asks the
//                         run's own albums, except with --rescan
//   --skip-enrich         embed using metadata only (debug)
//   --skip-analyze        skip the acoustic bpm/key pass (Phase 5)
//   --skip-tag            skip embed + mood tagging (phases 1-4); walk/enrich/
//                         analyze still run per their flags
//   --no-prune            walk Navidrome but don't drop orphaned rows
//   --vocal / --no-vocal  force the Phase-5 Demucs vocal pass on / off (else
//                         defers to settings.audio.vocalActivity)
//   --upgrade             re-LLM-tag tagged rows with stale promptHash/model
//                         (never source='manual'). promptHash keys off
//                         TAGGER_CONTRACT_VERSION + the mood vocabulary, not
//                         the prompt text (#1548).
//   --upgrade-blind       with --upgrade: re-tag only rows the LLM tagged
//                         without audio measurements that have been measured
//                         since (#2281), whatever their stamp
//   --rescan              fire ONLY the selected re-* passes, each scoped to
//                         already-done tracks; never forward-process the
//                         untagged remainder
//   --verbose             add the tuning numbers and per-track detail to the run
//                         log (RUN_LOG_VERBOSE=1 does the same)
//
// The run log: plannedSteps() lists the steps a run will take, in their order,
// and each phase reports as its step (run-log.ts, docs/internals/music.md).

import * as db from './library-db.js';
import * as settings from '../settings.js';
import * as embeddings from './embeddings.js';
import { selectSeeds } from './seed-selector.js';
import { selectEnrichIds } from './enrich-scope.js';
import { vote, fuseNeighbours } from './tag-propagator.js';
import { summariseEval, formatEvalSummary } from './propagation-eval.js';
import { tagModelLabel } from './tag-library/tag-model-label.js';
import { setRawDebugStderrMirror } from '../llm/log.js';
import { runAnalysisPass, type AnalyzeStats } from './analyze.js';
import { adoptAndPrune } from './id-rotation.js';
import { reportProgress, reportCatalogueReady, sortedPhaseTimings } from './tagger-progress.js';
import { planRun, type PhasePlan } from './rescan-scope.js';
import * as runlog from './run-log.js';
import * as F from './run-log-format.js';
import { analyzerWhere, embeddingsWhere, llmsSharing, modelName, musicServerWhere, taggingLlms } from './run-log-where.js';
import { acquireStandaloneLock, installPidfileCleanup } from './tagger-lock.js';
import { embeddingPreflight, indexTextMode, phaseEmbed } from './tag-library/embed.js';
import { enrichServices, enrichSwitches, phaseEnrich } from './tag-library/enrich.js';
import {
  applyWizardOverlay,
  clamp01,
  parseFlags,
  reconcileOnly,
  walkNavidrome,
} from './tag-library/flags.js';
import { llmTagInBatches, resolveTagConsumers } from './tag-library/tag.js';
import { reaskAfterAnalysis, rememberedUntaggable, tagPromptStamp } from './tag-library/tag-input.js';
import { audioEnergyOptions, runAudioEnergyPass } from './propagated-energy.js';


// Close (TRUNCATE-checkpoints the WAL) on every exit path; this CLI bails via
// process.exit() from several places (#786). db.close() is synchronous, so it
// is safe in an 'exit' hook.
process.on('exit', (code) => {
  try { if (db.isOpen()) db.close(); } catch { /* best-effort */ }
  // Stopped from a shell (tagger-lock.ts installPidfileCleanup exits with these
  // codes). A controller-spawned run dies on the signal itself, and the
  // controller writes its `[exit SIGTERM]` line.
  if (runlog.runLog.open && (code === 143 || code === 130)) {
    runlog.runLog.stopped(`The run was stopped (${code === 143 ? 'SIGTERM' : 'SIGINT'}). What it finished is kept, and the next run takes up the rest.`, 'warning');
  }
});

// The run's steps, in the order main() takes them. The audio analysis is one step
// here: the lines under it are analyze.ts's own.
function plannedSteps(plan: PhasePlan, upgradeBlind: boolean): runlog.StepDef[] {
  const vectors = modelName(embeddings.activeModelLabel());
  const llm = modelName(tagModelLabel());
  const steps: Array<runlog.StepDef | false> = [
    { id: 'walk', title: F.STEP_TITLE.walk },
    plan.enrich && { id: 'enrich', title: F.enrichTitle(enrichSwitches()) },
    plan.forwardTag && { id: 'embed', title: `Build similarity vectors with ${vectors}` },
    plan.forwardTag && { id: 'tag', title: `Tag moods with ${llm}` },
    plan.forwardTag && { id: 'spread', title: F.STEP_TITLE.spread },
    plan.forwardTag && { id: 'energy', title: F.STEP_TITLE.energy },
    plan.reEmbed && { id: 'reembed', title: `Rebuild the similarity vectors with ${vectors}` },
    plan.reDecide && {
      id: 'redecide',
      title: upgradeBlind ? `Tag again, now measured, the tracks tagged before their analysis, with ${llm}` : `Tag again the tracks with outdated moods, with ${llm}`,
    },
    plan.analyze && { id: 'analyze', title: F.STEP_TITLE.analyze },
    plan.forwardTag && plan.analyze && { id: 'reask', title: F.STEP_TITLE.reask },
    plan.forwardTag && plan.analyze && { id: 'refresh', title: F.STEP_TITLE.refresh },
  ];
  return steps.filter((s): s is runlog.StepDef => !!s);
}

async function main() {
  const flags = parseFlags();
  const startedAt = Date.now();

  // Mute the stderr mirror of the raw-LLM debug capture; the file still gets it.
  setRawDebugStderrMirror(false);

  // Single-flight: no-op for a controller-spawned run (already pidfiled). A
  // manual `npm run tag` claims the lock so it can't become a second DB writer.
  let ownsLock = false;
  try {
    ownsLock = acquireStandaloneLock(flags.reconcileOnly ? 'reconcile' : 'tag', process.argv.slice(2));
  } catch (err: any) {
    runlog.problem('error', `The run cannot start: ${err.message}`);
    process.exit(1);
  }
  if (ownsLock) installPidfileCleanup();

  // Per-phase wall-clock: lap(name) attributes the time since the previous lap.
  const timings: Record<string, number> = {};
  let phaseT0 = startedAt;
  const lap = (name: string): void => {
    const now = Date.now();
    timings[name] = (timings[name] || 0) + (now - phaseT0);
    phaseT0 = now;
  };

  await applyWizardOverlay();
  await settings.load();

  // Reconcile is a pure catalogue diff — short-circuit before any embedding /
  // LLM setup so it runs even when embeddings are disabled or unconfigured.
  if (flags.reconcileOnly) {
    await reconcileOnly();
    return;
  }

  // Preflight before opening the DB or walking Navidrome (#174, #319), the same
  // one a standalone Analyse run makes before its re-embed (tag-library/embed.ts).
  const preflight = await embeddingPreflight();
  if (!preflight.ok) {
    runlog.problem('error', F.embeddingPreflightProblem(embeddingsWhere(), embeddings.isAvailable() ? preflight.message : null));
    process.exit(1);
  }
  const embeddingDim = preflight.dim;

  // reseed lets open() recover from a model/dim swap instead of throwing the
  // dim-mismatch before the --reseed logic below runs (#307). Same-dim: no-op.
  await db.open({ embeddingDim, reseed: flags.reseed });

  // Task-prefix mode this run embeds documents in (tag-library/embed.ts, the one
  // rule both CLIs use).
  const textMode = indexTextMode(flags.reseed);
  // Embed-text shape the index carries (#1246), same "describe what's stored"
  // rule as textMode: stays at the older format until a reseed rebuilds it.
  const textFormat = embeddings.resolveIndexTextFormat(
    db.getEmbeddingMeta()?.textFormat, db.vectorCount(), flags.reseed,
  );
  db.setEmbeddingMeta(embeddings.activeModelLabel(), embeddingDim, textMode, textFormat);

  // Tunables from settings.embedding, CLI flags override where present. The ??
  // fallbacks mirror DEFAULTS.embedding in settings.ts.
  const embedCfg: any = (settings.get() as any).embedding ?? {};
  const maxRounds = flags.maxRounds ?? Math.max(0, embedCfg.maxActiveLearningRounds ?? 3);
  const tagBatchSize = flags.batchSize ?? Math.max(1, Math.min(50, embedCfg.batchSize ?? 25));
  const knnK = Math.max(1, embedCfg.knnNeighbours ?? 10);
  const moodVoteThreshold = clamp01(embedCfg.moodVoteThreshold ?? 0.4);
  const confidenceThreshold = clamp01(embedCfg.confidenceThreshold ?? 0.35);
  const seedCountCfg =
    typeof embedCfg.seedCount === 'number' && embedCfg.seedCount > 0
      ? embedCfg.seedCount
      : null;

  // Shared vote plumbing for phase 3, the phase-4 re-propagation rounds and the
  // post-run self-check: KNN → neighbour-tag lookup → similarity-weighted vote.
  // Audio-KNN neighbours fuse in at audioFusionWeight first; knnAudioById
  // returns [] for un-analysed tracks, so fusion degrades to text-only per
  // track, not per run.
  //
  // The three damping weights all exist because a text embedding clusters by
  // artist/album, so an undamped vote lets one mistagged seed sweep a whole
  // album or catalogue, and a propagated voter feeding the next round is an
  // undamped feedback loop.
  const SAME_ALBUM_WEIGHT = 0.5;
  const SAME_ARTIST_WEIGHT = 0.6;
  const PROPAGATED_VOTE_WEIGHT = 0.7;
  const audioFusionWeight = clamp01(embedCfg.audioFusionWeight ?? 0.5);
  const voteForTrack = (id: string) => {
    const target = db.getTrack(id);
    const textNeighbours = db.knnById(id, knnK);
    const neighbours =
      audioFusionWeight > 0
        ? fuseNeighbours(textNeighbours, db.knnAudioById(id, knnK), audioFusionWeight, knnK)
        : textNeighbours;
    return vote(
      neighbours,
      (nId) => {
        const t = db.getTrack(nId);
        if (!t || t.moods.length === 0) return null;
        return { moods: t.moods, energy: t.energy };
      },
      {
        moodVoteThreshold,
        k: knnK,
        weightOf: (nId) => {
          const n = db.getTrack(nId);
          let w = 1;
          if (target?.artist && n?.artist === target.artist) {
            w = target?.album && n?.album === target.album
              ? SAME_ALBUM_WEIGHT
              : SAME_ARTIST_WEIGHT;
          }
          // Multiplied, not min-ed: a same-artist propagated voter is both
          // relations at once.
          if (n?.source === 'propagated') w *= PROPAGATED_VOTE_WEIGHT;
          return w;
        },
      },
    );
  };

  // Which phases run this pass (pure; pinned by rescan-scope.test.ts).
  const plan = planRun(flags);
  const asksLlm = plan.forwardTag || plan.reDecide;
  runlog.runLog.plan(flags.rescan ? 'Re-scan run' : 'Tagging run', plannedSteps(plan, flags.upgradeBlind), [
    musicServerWhere(),
    ...(plan.enrich ? enrichServices() : []),
    ...(asksLlm ? taggingLlms() : []),
    // The preflight above asked it, whichever phases run.
    embeddingsWhere(),
    ...(plan.analyze ? [analyzerWhere()] : []),
  ]);
  if (textMode === 'plain' && embeddings.preferredTextMode() === 'prefixed') {
    runlog.note(`${modelName(embeddings.activeModelLabel())} finds similar tracks better after a one-off rebuild: run ` +
      '“Re-embed all tracks” once (admin Re-scan tab, or --reseed).');
  }
  runlog.debug(
    `batch=${tagBatchSize} maxRounds=${maxRounds} knnK=${knnK} moodVote=${moodVoteThreshold} confidence=${confidenceThreshold} ` +
      `audioFusion=${audioFusionWeight} audioVectors=${db.audioVectorCount()} dim=${embeddingDim}`,
  );

  // An embed step the run cannot go on without: the failure is the run's cause.
  const embedOrStop = (ids: string[], kind: F.EmbedKind) =>
    phaseEmbed(ids, tagBatchSize, textMode, kind).catch((err: any) => {
      throw new runlog.RunStopped(F.embeddingProblem(embeddingsWhere(), String(err?.message || err)), { cause: err });
    });

  // Only a re-scan re-embed needs this snapshot; a normal --reseed rebuilds as
  // part of its forward pass.
  let reembedIds: string[] = [];
  if (flags.reseed) {
    // A same-dim reseed still has the old vectors here, so this captures the
    // already-embedded population. A dim-change reseed already had
    // track_vectors dropped inside open(), so it comes back empty.
    if (flags.rescan) reembedIds = db.embeddedIds();
    runlog.note('Every similarity vector is dropped and built again from scratch.');
    db.dropVectors();
    // Dim change wiped the vectors before the snapshot, so rebuild everything
    // that now needs a vector — otherwise the pass rebuilds 0 on exactly the
    // model swap it advertises.
    if (flags.rescan && reembedIds.length === 0) reembedIds = db.unembeddedIds();
  }

  const promptHash = tagPromptStamp();
  // The tagging row's model (context routing), else the primary's: the label
  // the primary's answers and the propagated rows are stamped with, so the
  // stale check and the stamps agree. A row the backup tagged carries the
  // backup's label (dual-LLM mode, or a failed-over call, #2929), so Re-decide
  // reads it as stale.
  const modelLabel = tagModelLabel();

  // Single- vs dual-LLM tagging: probed once here, not per phase, so its line
  // prints once.
  const tagConsumers = await resolveTagConsumers();
  const byLeg: Record<string, number> = {};
  const mergeByLeg = (m: Record<string, number>) => {
    for (const [k, v] of Object.entries(m)) byLeg[k] = (byLeg[k] || 0) + v;
  };

  // Walk Navidrome and upsert track metadata, so later phases work purely off SQL.
  lap('setup');
  const { walked, liveIds } = await walkNavidrome();
  const walkStep = runlog.step('walk');

  // Reconcile against the live catalogue. The walk above is complete and
  // authoritative, so any track row it didn't see is gone from Navidrome
  // (typically after a full rescan that re-mints IDs). Adoption first
  // (music/id-rotation.ts): rows whose id was rotated by Navidrome's canonical
  // migration carry their tags/analysis/vectors onto the new id instead of
  // being re-derived from zero; the prune then only sees genuinely deleted
  // rows, keeping coverage %, untagged scope and analysis scope honest.
  // Guarded on a non-empty walk so a transient empty Navidrome response can't
  // wipe the DB; --no-prune skips both (adoption is a mutation too).
  if (flags.noPrune) {
    walkStep.note('Tracks no longer on the music server are kept this run (--no-prune).');
  } else if (walked > 0) {
    const { adopted, pruned, held } = await adoptAndPrune(liveIds, { confirmMassPrune: flags.confirmPrune });
    if (held) runlog.problem('warning', held.message, { hold: true });
    for (const line of F.walkChangeLines({ adopted, pruned })) walkStep.note(line);
    reportCatalogueReady(walked);
  } else {
    runlog.problem('warning', F.EMPTY_WALK);
  }
  lap('walk');

  // Forward scope: the untagged tracks this run discovers and tags, capped by
  // --limit. A re-scan's forward scope is empty — each re-* pass below redoes
  // only tracks that already carry that artifact, never the remainder.
  // Tracks the LLM already found untaggable with this same input, prompt stamp
  // and model (#2283) stay in scope for enrich, embed and propagation, but never
  // go to the LLM again. They sort last, so a --limit spends itself on the rest.
  const noLlm = rememberedUntaggable(promptHash, tagConsumers.map(c => c.label));
  const untaggedAll = db.untaggedIds();
  const allUntagged = [
    ...untaggedAll.filter(id => !noLlm.has(id)),
    ...untaggedAll.filter(id => noLlm.has(id)),
  ];
  const targetUntagged = flags.rescan
    ? []
    : flags.limit === Infinity
      ? allUntagged
      : allUntagged.slice(0, flags.limit);
  // The remembered untaggables are in scope but not "to tag": count them apart.
  const heldBack = targetUntagged.filter(id => noLlm.has(id)).length;
  if (flags.rescan) {
    walkStep.note(`Only tracks already done are redone this run; ${F.fmtCount(allUntagged.length)} untagged wait for a normal run.`);
  } else {
    if (targetUntagged.length < allUntagged.length) {
      walkStep.note(`${F.fmtCount(targetUntagged.length)} of ${F.fmtCount(allUntagged.length)} untagged tracks are taken this run (--limit).`);
    }
    if (heldBack > 0) {
      walkStep.note(`${F.fmtCount(heldBack)} more held back from the LLM: it could not tell them before, with the same details, ` +
        'prompt and model (they can still get moods from similar tracks).');
    }
  }
  walkStep.done(F.walkResult({ walked, newTracks: flags.rescan ? undefined : targetUntagged.length - heldBack }));

  // Phase 0: ENRICH. Normal runs enrich only the in-scope untagged tracks;
  // --re-enrich widens scope to the whole walked catalogue, since untagged is
  // empty on a fully-tagged library (#531). phaseEnrich bypasses the per-track
  // enrichedAt cache when reEnrich is set; --limit still caps the count.
  if (plan.enrich) {
    const enrichIds = selectEnrichIds({
      reEnrich: flags.reEnrich,
      rescan: flags.rescan,
      limit: flags.limit,
      liveIds,
      // Re-scan re-enrich redoes only the already-enriched population.
      enrichedIds: flags.rescan ? db.enrichedIds() : undefined,
      targetUntagged,
    });
    await phaseEnrich(enrichIds, flags.reEnrich, flags.limit, {
      discogsBackfill: flags.discogsBackfill, rescan: flags.rescan,
    });
  }
  lap('enrich');

  // Phases 1-4 (embed → seed → propagate → active-learn), the "Tag moods" step.
  // A re-scan suppresses them and runs the scoped re-embed / re-decide passes
  // below instead. llmCalls/llmTagged are hoisted so finish() still reports 0
  // when tagging is skipped.
  let llmCalls = 0;
  let llmTagged = 0;
  // The rows phases 3-4 propagated in this run, for the re-vote after the
  // trailing re-embed below.
  const propagatedThisRun = new Set<string>();
  if (plan.forwardTag) {
    await embedOrStop(targetUntagged, 'new');
    lap('embed');

    // Phase 2: SEED. CLI --seeds wins, then settings.embedding.seedCount, then
    // auto. --limit also clamps to the in-scope size.
    const rawSeedCount = flags.seedCount ?? seedCountCfg ?? autoSeedCount(walked);
    const limited = flags.limit !== Infinity;
    const seedCount = limited
      ? Math.min(rawSeedCount, targetUntagged.length)
      : rawSeedCount;
    runlog.debug(`seed budget: ${seedCount}${seedCount < rawSeedCount ? ` (${rawSeedCount} before --limit)` : ''}`);

    const seedSelection = await selectSeeds({
      seedCount,
      // --limit must reach the seed layer too, or layers 2-4 pull picks from
      // the full untagged pool. Bulk runs pass undefined.
      untaggedPool: limited ? new Set(targetUntagged) : undefined,
      skip: noLlm,
      // k-means diversity layer. Candidates without a vector return null and
      // drop out inside the selector; the shortfall tops up randomly.
      embeddingForId: (id) => db.getVector(id),
    });
    runlog.debug(`seeds: ${seedSelection.seeds.length} new (layer counts: ${JSON.stringify(seedSelection.layerCounts)})`);

    const tagStep = runlog.step('tag');
    if (seedSelection.seeds.length === 0) {
      tagStep.skip(targetUntagged.length === 0 ? 'no new track to tag' : 'no new track to ask the LLM about');
    } else {
      tagStep.start({
        runsOn: llmsSharing(tagConsumers),
        scope: F.tagScope({ asked: seedSelection.seeds.length, newTracks: targetUntagged.length - heldBack }),
      });
      const tagged = await llmTagInBatches(
        seedSelection.seeds, tagBatchSize, promptHash, 'llm', tagConsumers, { phase: 'seed' },
      );
      llmCalls += tagged.callCount;
      llmTagged += tagged.tagged;
      mergeByLeg(tagged.byLeg);
      for (const id of tagged.untaggable) noLlm.add(id);
      tagStep.done(tagResult(seedSelection.seeds.length, tagged));
    }
    lap('seed');

    if (flags.noPropagate) {
      runlog.runLog.skipRest('the run stops after mood tagging (--no-propagate)');
      return finish(llmCalls, llmTagged, byLeg, timings);
    }

    // Phase 3: PROPAGATE, over in-scope tracks that have an embedding. Tracks
    // without vectors have no neighbours and would just burn phase-4 budget.
    let propagated = 0;
    let uncertain: string[] = [];
    let scanned = 0;
    let rounds = 0;
    let taggedInRounds = 0;
    const spreadStep = runlog.step('spread');
    const considered = targetUntagged.filter(id => !db.hasTags(id)).length;
    if (considered === 0) spreadStep.skip('no new track is left without moods');
    else {
      spreadStep.start({
        runsOn: `this controller${maxRounds > 0 ? `, and ${llmsSharing(tagConsumers)} for what similar tracks cannot settle` : ''}`,
        scope: `${F.count(considered, 'new track')} still without moods`,
      });
    }

    reportProgress({ phase: 'propagate', label: 'Propagating tags to neighbours', done: 0, total: targetUntagged.length });
    for (const id of targetUntagged) {
      scanned += 1;
      // Synchronous loop; emit sparsely so a 30k-track scan doesn't spam stdout.
      if (scanned % 500 === 0) {
        reportProgress({ phase: 'propagate', label: 'Propagating tags to neighbours', done: scanned, total: targetUntagged.length });
      }
      if (db.hasTags(id)) continue;        // already seeded
      if (!db.hasVector(id)) continue;     // no embedding → can't propagate
      const result = voteForTrack(id);
      if (
        result.votingNeighbours >= 1 &&
        result.confidence >= confidenceThreshold &&
        result.moods.length > 0
      ) {
        db.upsertTrackTags(id, {
          moods: result.moods,
          energy: result.energy,
          source: 'propagated',
          confidence: result.confidence,
          promptHash,
          model: modelLabel,
        });
        propagatedThisRun.add(id);
        propagated += 1;
      } else if (!noLlm.has(id)) {
        // An untaggable track may still take its neighbours' vote above, but
        // asking the LLM again would get the same empty answer.
        uncertain.push(id);
      }
    }
    runlog.debug(`first vote: ${propagated} spread, ${uncertain.length} unsure`);
    reportProgress({ phase: 'propagate', label: 'Propagating tags to neighbours', done: targetUntagged.length, total: targetUntagged.length });
    lap('propagate');

    // Phase 4: ACTIVE-LEARN.
    for (let round = 1; round <= maxRounds; round++) {
      if (uncertain.length === 0) break;
      rounds = round;
      spreadStep.note(F.spreadRoundLine(round, uncertain.length));
      const tagged = await llmTagInBatches(
        uncertain,
        tagBatchSize,
        promptHash,
        'uncertain-llm',
        tagConsumers,
        { phase: 'learn', round },
      );
      taggedInRounds += tagged.tagged;
      llmCalls += tagged.callCount;
      llmTagged += tagged.tagged;
      mergeByLeg(tagged.byLeg);
      for (const id of tagged.untaggable) noLlm.add(id);

      // Re-propagate over in-scope tracks still untagged after this LLM round.
      let extra = 0;
      const stillUncertain: string[] = [];
      for (const id of targetUntagged) {
        if (db.hasTags(id)) continue;
        if (!db.hasVector(id)) continue;
        const result = voteForTrack(id);
        if (
          result.votingNeighbours >= 1 &&
          result.confidence >= confidenceThreshold &&
          result.moods.length > 0
        ) {
          db.upsertTrackTags(id, {
            moods: result.moods,
            energy: result.energy,
            source: 'propagated',
            confidence: result.confidence,
            promptHash,
            model: modelLabel,
          });
          propagatedThisRun.add(id);
          extra += 1;
        } else if (!noLlm.has(id)) {
          stillUncertain.push(id);
        }
      }
      propagated += extra;
      runlog.debug(`round ${round}: ${extra} more spread, ${stillUncertain.length} still unsure`);

      // Converged if no new propagation happened this round.
      if (stillUncertain.length === uncertain.length) break;
      uncertain = stillUncertain;
    }
    lap('learn');

    // Self-check: re-run the vote on a sample of directly-decided tracks (KNN
    // excludes self) and score against the stored truth. A relative signal for
    // judging knob changes run-over-run, not a benchmark (see
    // propagation-eval.ts). Best-effort: never fails the run.
    try {
      const truth = db.trustedTaggedIds();
      if (truth.length >= 20) {
        const SAMPLE = 150;
        // Partial Fisher-Yates — shuffle just the head we sample.
        const pool = [...truth];
        const n = Math.min(SAMPLE, pool.length);
        for (let i = 0; i < n; i++) {
          const j = i + Math.floor(Math.random() * (pool.length - i));
          [pool[i], pool[j]] = [pool[j], pool[i]];
        }
        const cases = pool.slice(0, n).map((id) => {
          const t = db.getTrack(id)!;
          return { actual: { moods: t.moods, energy: t.energy }, result: voteForTrack(id) };
        });
        spreadStep.note(formatEvalSummary(summariseEval(cases, confidenceThreshold)));
      }
    } catch (err: any) {
      spreadStep.note(`Check on tracks already tagged failed, with no effect on the run: ${err?.message || err}`);
    }
    spreadStep.done({ summary: F.spreadSummary({ considered, spread: propagated, byLlm: taggedInRounds, rounds }) });
    lap('eval');

    // Audio-derived energy over the rows phases 3-4 propagated: decisive stored
    // mood cosines overrule an inherited energy (#1362). Runs here, not inside
    // the propagation loop, so it stays ONE correction path shared with the
    // analysis pass (a library can gain audio scores long after tagging).
    // Best-effort: never fails the run.
    const energyStep = runlog.step('energy');
    const energyAt = Date.now();
    try {
      const stats = runAudioEnergyPass(audioEnergyOptions(settings.get()), noLog);
      if (stats.skipped) {
        energyStep.skip(stats.scope > 0 ? 'too few tracks have audio scores to compare with' : 'no track to check has audio scores yet');
      } else {
        energyStep.start({ runsOn: 'this controller, from the stored audio scores', at: energyAt });
        energyStep.done({ summary: F.energySummary(stats) });
      }
    } catch (err: any) {
      runlog.problem('warning', `Energies could not be checked against the audio (${err?.message || err}). The next run tries again.`);
      energyStep.done({ summary: 'stopped by an error', outcome: 'partial' });
    }
  }

  // Re-scan RE-EMBED: rebuild vectors under the new embedding model, from the
  // scope resolved above, so the KNN graph the existing tags anchor is restored.
  if (plan.reEmbed) {
    await embedOrStop(reembedIds, 'rebuild');
    lap('embed');
  }

  // Re-scan RE-DECIDE: re-LLM-tag tagged rows whose prompt or model went stale
  // (never manual). Scoped to the tagged set, never the untagged remainder.
  // --upgrade-blind swaps the scope for the rows tagged without measurements
  // that have been measured since (#2281); it never adds the stale ones.
  if (plan.reDecide) {
    const reDecideLimit = flags.limit === Infinity ? undefined : flags.limit;
    const redo = flags.upgradeBlind
      ? db.blindTaggedIds(reDecideLimit)
      : db.staleTaggedIds(promptHash, modelLabel, reDecideLimit);
    const redoStep = runlog.step('redecide');
    if (redo.length === 0) {
      redoStep.skip(flags.upgradeBlind
        ? 'no track tagged before its analysis has been measured since'
        : 'no track was tagged with an older prompt or model');
    } else {
      redoStep.start({ runsOn: llmsSharing(tagConsumers), scope: F.redecideScope(redo.length, flags.upgradeBlind) });
      const tagged = await llmTagInBatches(
        redo, tagBatchSize, promptHash, 'llm', tagConsumers, { phase: 'seed' },
      );
      llmCalls += tagged.callCount;
      llmTagged += tagged.tagged;
      mergeByLeg(tagged.byLeg);
      redoStep.done(tagResult(redo.length, tagged));
    }
    lap('seed');
  }

  // Phase 5: ANALYZE (acoustic bpm/key/intro), the same pass as `npm run
  // analyze`. No-ops when no analysis backend is reachable, so it never blocks
  // a tag run.
  if (plan.analyze) {
    const analyzeStep = runlog.step('analyze').start({
      runsOn: analyzerWhere(),
      scope: flags.rescan ? 'tracks already analysed, measured again' : 'tracks whose audio measurements are missing or out of date',
    });
    let stats: AnalyzeStats | null = null;
    try {
      stats = await runAnalysisPass({
        limit: flags.limit === Infinity ? undefined : flags.limit,
        reAnalyze: flags.reAnalyze,
        rescan: flags.rescan,
        // Tri-state; undefined defers to settings.audio.vocalActivity / env.
        vocalBackfill: flags.vocal ? true : flags.noVocal ? false : undefined,
      });
    } catch (err: any) {
      runlog.problem('warning', `The audio analysis stopped early (${err?.message || err}). The run goes on without it, and the next run tries again.`);
    }
    if (!stats) analyzeStep.done({ summary: 'stopped by an error', outcome: 'partial' });
    else if (!stats.available) analyzeStep.skip('no audio analyzer answered (ANALYZE_URL or ANALYZE_PYTHON names it)');
    else analyzeStep.done(F.analysisResult(stats));
  }
  lap('analyze');

  // Mood tagging asked this run's new tracks before the analysis measured them,
  // so a track the model knows nothing about was asked without its Sound: part
  // and often came back "could not tell". Ask those once more now (noLlm: marked
  // by this run or held back at its start, so the seed budget still holds), the
  // ones whose question the analysis changed (tag-library/reask-policy.ts, through
  // the tagger's own staleness rule), on the same LLMs, stored by the same
  // writer: a still-empty answer is marked under the new question, so the next
  // run holds it back. Before the re-vote below, so a track the model tags now
  // is never voted over and its tag is a voter for the tracks voted again.
  if (plan.forwardTag && plan.analyze) {
    const reask = reaskAfterAnalysis(targetUntagged, noLlm, promptHash, tagConsumers.map(c => c.label));
    const reaskStep = runlog.step('reask');
    if (reask.length === 0) {
      reaskStep.skip('none to ask again');
    } else {
      reaskStep.start({ runsOn: llmsSharing(tagConsumers), scope: `${F.count(reask.length, 'new track')}, with the tempo, key and vocals the analysis found` });
      const tagged = await llmTagInBatches(reask, tagBatchSize, promptHash, 'llm', tagConsumers, { phase: 'learn' });
      llmCalls += tagged.callCount;
      llmTagged += tagged.tagged;
      mergeByLeg(tagged.byLeg);
      reaskStep.done(tagResult(reask.length, tagged));
      lap('learn');
    }
  }

  // Phase 5 measures the tracks phase 1 just embedded, so their Sound: words
  // land after their vectors and mark them dirty (#2236). Re-embed only the
  // marked rows now, so a new track gets its Sound: line in the run that
  // analysed it. Best-effort: a failure leaves the marks for the next run.
  if (plan.forwardTag && plan.analyze) {
    let rebuilt: string[] = [];
    try {
      rebuilt = await phaseEmbed([], tagBatchSize, textMode, 'refresh');
    } catch (err) {
      runlog.problem('warning', `${F.embeddingProblem(embeddingsWhere(), String(err?.message || err))} The rest wait for the next run.`);
    }
    lap('embed');

    // Phases 3-4 voted this run's new tracks over their first vectors, which had
    // no Sound: line yet. Vote again for the ones that took a propagated tag in
    // this run and whose vectors were just rebuilt, over the vectors they will
    // keep (#2313). Never an llm or manual row, never one tagged in an earlier
    // run, and a vote that no longer clears the bar keeps the first one.
    const revote = rebuilt.filter(id => propagatedThisRun.has(id) && db.getTrack(id)?.source === 'propagated');
    if (revote.length > 0) {
      try {
        let changed = 0;
        for (const id of revote) {
          const result = voteForTrack(id);
          if (result.votingNeighbours < 1 || result.confidence < confidenceThreshold || result.moods.length === 0) continue;
          db.upsertTrackTags(id, {
            moods: result.moods,
            energy: result.energy,
            source: 'propagated',
            confidence: result.confidence,
            promptHash,
            model: modelLabel,
          });
          changed += 1;
        }
        runlog.note(F.respreadLine(changed, revote.length));
        // The vote rewrote their energy, so the audio correction runs over it again.
        if (changed > 0) {
          const energies = runAudioEnergyPass(undefined, noLog);
          if (energies.corrected > 0) runlog.note(`Their energies, checked against the audio: ${F.fmtCount(energies.corrected)} corrected`);
        }
      } catch (err: any) {
        runlog.problem('warning', `Moods from similar tracks could not be worked out again with the measured sound (${err?.message || err}). The tracks keep the moods they had.`);
      }
      lap('propagate');
    }
  }

  finish(llmCalls, llmTagged, byLeg, timings);
}

function autoSeedCount(librarySize: number): number {
  // ~4% of the library, floored at 200 and capped at 2500; propagation carries
  // the rest. MIRROR: web/components/admin/LibraryTaggingModal.tsx `seedBudget`
  // replicates this for the Run-tab cost preview — keep the constants in sync.
  return Math.max(200, Math.min(2500, Math.round(librarySize * 0.04)));
}

// The energy pass's own line, not wanted where a step says its result.
const noLog = (): void => {};

function tagResult(asked: number, t: Awaited<ReturnType<typeof llmTagInBatches>>): F.StepResult {
  return F.tagResult({ asked, tagged: t.tagged, untaggable: t.untaggable.length, failed: t.failed, calls: t.callCount });
}

function finish(
  llmCalls: number,
  llmTagged: number,
  byLeg: Record<string, number>,
  timings: Record<string, number> = {},
) {
  const timed = sortedPhaseTimings(timings);
  reportProgress({
    phase: 'done',
    label: 'Finished',
    done: llmTagged,
    llm: Object.keys(byLeg).length ? { legs: byLeg } : undefined,
    timings: timed.length ? Object.fromEntries(timed) : undefined,
  });
  const legs = Object.entries(byLeg);
  if (legs.length > 1) {
    runlog.note(`Tracks tagged by each LLM: ${legs.map(([m, n]) => `${modelName(m)} ${F.fmtCount(n)}`).join(' · ')}`);
  }
  // The library in one line; a full per-genre/per-mood breakdown buries the step
  // times in the run log and the admin log drawer.
  const s: any = db.stats();
  runlog.runLog.finish({
    headline: F.runHeadline(llmTagged, llmCalls),
    library: F.librarySummary({
      tagged: s.total ?? 0,
      moods: Object.keys(s.byMood || {}).length,
      genres: Object.keys(s.byGenre || {}).length,
      embedded: s.withEmbedding ?? 0,
      bySource: s.bySource || {},
    }),
  });
}

// Exit explicitly: analyzer.ts's local backend is a persistent stdio child that
// keeps the event loop alive, so a completed run would otherwise hang the CLI.
// A run that crashes says so in its log: a cause already in plain words alone, any
// other error with its stack first.
main().then(() => process.exit(0)).catch(err => {
  const plain = err instanceof runlog.RunStopped;
  if (!plain) console.error(err);
  runlog.runLog.stopped(plain ? err.message : `The run stopped on an error: ${F.shorten(String(err?.message || err), 400)}`);
  process.exit(1);
});
