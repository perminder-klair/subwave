// Acoustic-analysis pass — fills bpm / musical_key / intro_ms for tracks that
// lack them, resumably. Shared by the `npm run tag` phase and `npm run analyze`.
// The DSP lives in music/analyzer.ts; with no backend this is a clean no-op.

import { claimStemCacheGate } from './stem-cache-gate.js';
import { readFile, rm } from 'node:fs/promises';
import * as db from './library-db.js';
import * as analyzer from './analyzer.js';
import * as stemCacheStore from './stem-cache.js';
import * as subsonic from './subsonic.js';
import * as settings from '../settings.js';
import { config } from '../config.js';
import { wholeFileWanted } from './whole-file-switch.js';
import { deriveVocalFromLyrics, clipRangesToTail, type LyricVocalResult } from './lyric-vocal.js';
import { stemStampDecision } from './stem-stamp-policy.js';
import { runAudioMoodPass } from './audio-moods.js';
import { runAudioDescriptorPass } from './audio-descriptor-pass.js';
import { audioEnergyOptions, runAudioEnergyPass } from './propagated-energy.js';
import { reportProgress, makeEventLogger } from './tagger-progress.js';
import { quietAfterMinutes, quietGateDecision, quietOnlyEnabled, type QuietState } from './analyze-quiet-pure.js';
import { dispatchAnalysis, type DispatchOutcome } from './analyze-dispatch.js';
import {
  analysisModeForTrack,
  backfillDecision,
  failureCountsAgainstTrack,
  SYSTEMIC_FAILURE_RUN,
  tailVocalBackfillAvailable,
} from './analyze-capability.js';
import { probeListenerCount } from '../broadcast/listeners.js';
import { sweepKeepLastFromDisk } from '../broadcast/pick-stems.js';
import {
  planAcoustics, placeableTailIds, TAIL_RETAKE_FACETS, type AcousticsPlan, type PlanInput, type WorkRequest,
} from './acoustics-plan.js';
import { regularStemWorkingMode, stemsEnabled } from '../broadcast/regular-stem-mode.js';
import { servedFilter } from './held-rows.js';

// Status events for the panel, mirrored to the `[analyze] …` console line.
const logEvent = makeEventLogger('analyze');

export interface AnalyzeOptions {
  limit?: number;        // cap tracks this run (default: all that need it)
  reAnalyze?: boolean;   // drop existing analysis first, redo everything
  // Re-scan: --re-analyze redoes ONLY the already-analysed population (captured
  // before the clear), never the remainder. Off for the standalone entry point.
  rescan?: boolean;
  // Widen to tracks with bpm/key but no CLAP vector; defaults from
  // ANALYZE_AUDIO_EMBEDDING.
  audioBackfill?: boolean;
  // Widen to tracks with vocal_ranges_json NULL. Demucs is expensive and opt-in;
  // defaults from ANALYZE_VOCAL_ACTIVITY / settings.audio.vocalActivity.
  vocalBackfill?: boolean;
  // Widen with the whole-file facets (loudness v2 + edges) over every track
  // that needs them; defaults from music/whole-file-switch.ts (the env when set,
  // else the Library toggle, on by default). The
  // first analysis after setup asks for it even when the env turns it off
  // (setup/first-analysis.ts).
  wholeFileBackfill?: boolean;
  // A facet plan (music/acoustics-plan.ts) REPLACES the scope: exactly its
  // tracks, each with its own worker flags. reAnalyze and the four widenings
  // are ignored. Absent = today's pass, unchanged.
  plan?: AcousticsPlan;
}

// Env wins ON, never off; else the admin toggle (settings.audio.embeddings).
// A scope query, less the rows the music source does not serve now: held by a
// walk, or not yet carried across a pending switch (held-rows.ts). Analysing
// one is a guaranteed 404, and a run of them trips the pass's "backend
// unreachable" guard. The cap applies after the filter, so those rows never
// use up a limited pass.
function servedScope(cap: number | undefined, query: (cap: number | undefined) => string[]): string[] {
  const isServed = servedFilter();
  if (!isServed) return query(cap);
  const served = query(undefined).filter(isServed);
  return cap ? served.slice(0, cap) : served;
}

function audioBackfillDefault(): boolean {
  const v = (process.env.ANALYZE_AUDIO_EMBEDDING || '').toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes') return true;
  try {
    return settings.get()?.audio?.embeddings === true;
  } catch {
    return false;
  }
}

// Same precedence as audio: env wins on, else settings.audio.vocalActivity.
function vocalBackfillDefault(): boolean {
  const v = (process.env.ANALYZE_VOCAL_ACTIVITY || '').toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes') return true;
  try {
    return settings.get()?.audio?.vocalActivity === true;
  } catch {
    return false;
  }
}

// Read by /library/coverage to decide whether to show the vocal row (#646).
export function vocalActivityWanted(): boolean {
  return vocalBackfillDefault();
}

// The audio twin of vocalActivityWanted(), so the panel doesn't re-derive it.
export function audioEmbeddingWanted(): boolean {
  return audioBackfillDefault();
}

// Quiet-times gate (#1099) — same env-wins-on precedence as the toggles above,
// but re-read from DISK on every check so a mid-scan flip takes effect in both
// directions (#1102). Any parse failure falls back to the cached settings.
interface QuietConfig {
  enabled: boolean;
  minutes: number;
}

async function readQuietConfig(): Promise<QuietConfig> {
  let audio: any = null;
  try {
    audio = JSON.parse(await readFile(`${config.stateDir}/settings.json`, 'utf8'))?.audio;
  } catch {
    try {
      audio = settings.get()?.audio;
    } catch {
      audio = null;
    }
  }
  const enabled = quietOnlyEnabled(process.env.ANALYZE_QUIET_ONLY, audio);
  return { enabled, minutes: quietAfterMinutes(audio) };
}

// How often the paused pass re-checks Icecast (one status fetch, no history).
const QUIET_POLL_MS = 30_000;

interface QuietGate {
  state: QuietState;
  paused: boolean; // for one-per-transition logging, not decision logic
}

// Block until the gate allows the next track. Sits BETWEEN tracks, so only the
// next compute waits. Unbounded by design (Stop button / admin toggle).
async function waitForQuiet(gate: QuietGate, progress: { done: number; total: number }): Promise<void> {
  for (;;) {
    const quiet = await readQuietConfig();
    // Skip the probe while off; the pure helper still resets the quiet clock.
    const count = quiet.enabled ? await probeListenerCount() : null;
    const d = quietGateDecision(gate.state, {
      enabled: quiet.enabled,
      count,
      now: Date.now(),
      quietAfterMs: quiet.minutes * 60_000,
    });
    gate.state = d.state;
    if (d.proceed) {
      if (gate.paused) {
        gate.paused = false;
        logEvent('info', 'Stream is quiet — resuming analysis');
        // The per-track reporter only fires every 25 tracks, so restore now.
        reportProgress({ phase: 'analyze', label: 'Analysing audio', done: progress.done, total: progress.total });
      }
      return;
    }
    // An unknown count never reaches here: the gate fails open.
    const why = count && count > 0 ? `${count} listening` : 'waiting out the quiet window';
    if (!gate.paused) {
      gate.paused = true;
      logEvent(
        'info',
        `Analysis paused — ${why}; resumes after ${quiet.minutes} min with no listeners`,
      );
    }
    reportProgress({
      phase: 'analyze',
      label: `Waiting for quiet (${why})`,
      done: progress.done,
      total: progress.total,
    });
    await new Promise((r) => setTimeout(r, QUIET_POLL_MS));
  }
}

export interface AnalyzeStats {
  available: boolean;
  backend: string;
  analyzed: number;
  failed: number;
  scope: number;
  // 0 when the backend has no CLAP model loaded.
  audioEmbedded: number;
  // Includes instrumentals (stored as []). 0 when off or demucs is absent.
  vocalAnalyzed: number;
  // The whole-file backfill that followed the pass (absent when it
  // did not run).
  wholeFile?: { analyzed: number; failed: number; scope: number };
  // The automatic tail retake that followed (absent when it planned nothing).
  tailRetake?: { analyzed: number; failed: number; scope: number };
}

// Provenance label stamped into audio_embedding_meta; the worker owns the model.
const AUDIO_MODEL_LABEL = process.env.CLAP_MODEL || 'laion-clap';

// Best-effort: a mood or descriptor failure must never fail the pass; the next
// one retries.
async function scoreAudioMoods(): Promise<void> {
  try {
    await runAudioMoodPass();
  } catch (err: any) {
    console.error(`[audio-moods] pass failed (non-fatal): ${err?.message || err}`);
  }
  try {
    await runAudioDescriptorPass();
  } catch (err: any) {
    console.error(`[audio-descriptors] pass failed (non-fatal): ${err?.message || err}`);
  }
  // Must run AFTER the mood pass, which writes the cosines it calibrates
  // against. Separately wrapped so a failure here doesn't cost the mood labels.
  try {
    runAudioEnergyPass(audioEnergyOptions(settings.get()));
  } catch (err: any) {
    console.error(`[audio-energy] pass failed (non-fatal): ${err?.message || err}`);
  }
}

async function lyricVocalFor(id: string, wanted: boolean): Promise<LyricVocalResult | null> {
  if (!wanted) return null;
  try {
    return deriveVocalFromLyrics(await subsonic.getStructuredLyrics(id));
  } catch {
    return null;
  }
}

function lyricTailRanges(id: string, outro: Pick<analyzer.OutroInfo, 'startMs'>, lyricVocal: LyricVocalResult) {
  const durMs = (Number(db.getTrack(id)?.durationSec) || 0) * 1000;
  const windowStartMs = durMs > 0 ? Math.min(outro.startMs, durMs - 20_000) : outro.startMs;
  return clipRangesToTail(lyricVocal.vocalRanges, windowStartMs, durMs > 0 ? durMs : null);
}

// A facet plan a regular run makes by itself (the whole-file slices, the tail
// retake): 'needs' over the rows the music source serves now. A row held by a
// walk or not yet carried across a pending switch is left out, as from every
// other automatic scope (servedScope): each would be a guaranteed 404, and a
// run of them trips the pass's "backend unreachable" guard. An explicit
// `--facets` run plans what it is told.
function automaticPlan(input: Omit<PlanInput, 'where'>): AcousticsPlan {
  const isServed = servedFilter();
  return planAcoustics({ ...input, ids: isServed ? input.ids.filter(isServed) : input.ids, where: { kind: 'needs' } });
}

// The whole-file backfill (whole-file-switch.ts, on by default, or `on` for one run): a
// facet plan for loudness v2 + edges over every track that needs either (or
// over `ids`), exactly what `--facets loudness,edges` would plan. null when the
// switch is off; an analyzer known to lack the facets gets nothing planned
// (skipped, counted).
export async function wholeFileBackfillPlan(
  limit?: number,
  ids?: readonly string[],
  on: boolean = wholeFileWanted(),
): Promise<AcousticsPlan | null> {
  if (!on) return null;
  const facets = [...db.WHOLE_FILE_FACETS];
  const available = await analyzer.isAvailable().catch(() => false);
  // An unknown answer can be a probe that reached the sidecar while its pool
  // was still starting (remembered until restart): ask once more first.
  if (available && analyzer.wholeFileAvailable() == null) await analyzer.refreshCapabilities().catch(() => {});
  // An automatic widening needs POSITIVE support, like the tail-vocal one: an
  // analyzer that predates the facets never says so, and sending them anyway
  // fails every request. An explicit `--facets` run still plans on unknown.
  const capable = available && analyzer.wholeFileAvailable() === true;
  return automaticPlan({
    ids: ids ? [...ids] : db.allTrackIdsOrdered(),
    facets,
    state: db.loadFacetState(facets),
    capabilities: { clap: null, demucs: null, tailVocal: null, wholeFile: capable, loudnessCurve: analyzer.loudnessCurveAvailable(), fineLevels: analyzer.fineLevelsAvailable() },
    limit,
  });
}

// Why the backfill planned nothing for tracks that need it. Only an
// analyzer that SAYS it cannot run the facets is known to lack them; one that
// has not said is either an image that predates them or one whose workers had
// not started when it was asked, and is asked again next run. The lane is on by
// default (#2585), so an operator who never chose it is told how to turn it off.
export function wholeFileSkipNotice(capability: boolean | null): string {
  return capability === false
    ? 'Whole-file analysis is on (the default), but the analyzer reports it cannot run it (no ffmpeg in its image) — ' +
      'rebuild the analyzer, or turn it off (the Library page’s tagging panel, or ANALYZE_WHOLE_FILE=0)'
    : 'Whole-file analysis is on (the default), but the analyzer has not said whether it can run it — an image that ' +
      'predates it (rebuild the analyzer, or turn it off: the Library page’s tagging panel, or ANALYZE_WHOLE_FILE=0), or one whose workers were ' +
      'still starting; skipped this run, asked again next run';
}

// The automatic tail retake (#2482): `tail` ('needs') over every stored tail
// whose edges can place the window (acoustics-plan placeableTailIds), the same
// planning `--facets tail` does, over the rows the source serves now. A tail
// read before its edges existed, or from a capped download, is stored one
// version below and was left for the command line; the Library promised the
// next run would take it. At most `ANALYZE_TAIL_RETAKE_PER_RUN` a run (or the
// run's own limit, when lower), so the backlog an upgrade finds is spread over
// runs. null when there is nothing to take or no analyzer that can
// (analyzer.tailRetakeSupport). A placed tail held only for its curve is
// planned on a positive curve answer alone (`no-curve`), as on the command
// line.
export async function tailRetakePlan(limit?: number): Promise<AcousticsPlan | null> {
  const state = db.loadFacetState(TAIL_RETAKE_FACETS);
  const ids = placeableTailIds(db.allTrackIdsOrdered(), state);
  if (ids.length === 0) return null;
  const cap = Math.min(limit && limit > 0 ? limit : Infinity, config.analyzer.tailRetakePerRun);
  const plan = (tailLoudnessCurve: boolean | null) => automaticPlan({
    ids,
    facets: ['tail'],
    state,
    capabilities: { clap: null, demucs: null, tailVocal: null, tailLoudnessCurve },
    limit: cap,
  });
  // Asked first with the curve answer already known, else as if the analyzer
  // could add it, so a library with nothing due never wakes the local worker
  // to find out.
  if (plan(analyzer.tailLoudnessCurveAvailable() ?? true).items.length === 0) return null;
  if (!(await analyzer.isAvailable().catch(() => false))) return null;
  await analyzer.facetsAvailable().catch(() => null);
  if (analyzer.tailRetakeSupport() !== true) return null;
  const real = plan(analyzer.tailLoudnessCurveAvailable());
  return real.items.length ? real : null;
}

async function runTailRetake(limit: number | undefined): Promise<AnalyzeStats['tailRetake'] | null> {
  try {
    const plan = await tailRetakePlan(limit);
    if (!plan) return null;
    const later = plan.byFacet.reduce((n, c) => n + (c.skipped.limit ?? 0), 0);
    logEvent('info', `Tail re-measure now the edges can place it: ${plan.items.length.toLocaleString('en-GB')} tracks` +
      (later ? ` (${later.toLocaleString('en-GB')} more on later runs)` : ''));
    const res = await runAnalysisPassOnce({ plan });
    return { analyzed: res.analyzed, failed: res.failed, scope: res.scope };
  } catch (err) {
    logEvent('warning', `Tail re-measure failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

// A tail measurement is stored (outro or trailing silence), whichever window
// it came from.
function hasMeasuredTail(t: { outro?: unknown; tailSilenceMs?: number | null } | null): boolean {
  return !!t && (t.outro != null || t.tailSilenceMs != null);
}

export async function runAnalysisPass(opts: AnalyzeOptions = {}): Promise<AnalyzeStats> {
  const release = claimStemCacheGate();
  if (!release) throw new Error('Stem cache cleanup is running. Retry analysis after it finishes.');
  try {
    return await runAnalysisPassWithGate(opts);
  } finally {
    release();
  }
}

async function runAnalysisPassWithGate(opts: AnalyzeOptions): Promise<AnalyzeStats> {
  if (opts.plan) return runAnalysisPassOnce(opts);
  // The whole-file facets ride a regular run while the lane is on (the default),
  // as facet plans (same quiet gate, same failure rules). The regular pass
  // places each track's tail window from its stored edges
  // (analyzer.tailWindowFor), so the tracks it is about to analyse get theirs
  // FIRST: measured after it, a new track's edges arrive too late, its tail is
  // read off the end of the file and stored one version below, for the tail
  // retake at the end of the run to read a second time. Only those tracks go
  // first: the rest of the backfill (library-wide when the lane is first
  // switched on, or after a loudness version bump) still runs after the
  // regular pass, so it never holds a new track's bpm/key back for hours. A failing slice costs its own figures,
  // never the regular pass.
  const wholeFile = opts.wholeFileBackfill ?? wholeFileWanted();
  const lead = await runWholeFileBackfill({
    on: wholeFile, limit: opts.limit, ids: servedScope(opts.limit, (n) => db.needsAnalysisIds(n)), label: 'for the tracks about to be analysed', noticeSkip: false,
  });
  const stats = await runAnalysisPassOnce(opts);
  // The rest of the library (ids: every track that needs the facets); the one
  // slice that says when the analyzer cannot measure them.
  const rest = stats.available
    ? await runWholeFileBackfill({ on: wholeFile, limit: opts.limit, ids: undefined, label: '', noticeSkip: true })
    : null;
  // Last, so it sees the edges both slices just measured. Not gated on the
  // whole-file switch: it reads only edges already stored, whichever run
  // measured them (#2482).
  const tailRetake = stats.available ? await runTailRetake(opts.limit) : null;
  const out: AnalyzeStats = { ...stats };
  if (lead || rest) {
    out.wholeFile = {
      analyzed: (lead?.analyzed ?? 0) + (rest?.analyzed ?? 0),
      failed: (lead?.failed ?? 0) + (rest?.failed ?? 0),
      scope: (lead?.scope ?? 0) + (rest?.scope ?? 0),
    };
  }
  if (tailRetake) out.tailRetake = tailRetake;
  return out;
}

// One slice of the whole-file backfill. `ids` limits it to those tracks
// (undefined: every track that needs the facets); `label` names the slice in
// the log line; `noticeSkip` says the analyzer-cannot-measure notice, once per
// run.
async function runWholeFileBackfill({ on, limit, ids, label: what, noticeSkip }: {
  on: boolean;
  limit: number | undefined;
  ids: readonly string[] | undefined;
  label: string;
  noticeSkip: boolean;
}): Promise<AnalyzeStats['wholeFile'] | null> {
  if (!on) return null;
  if (ids && ids.length === 0) return null;
  try {
    if (!(await analyzer.isAvailable().catch(() => false))) return null;
    const plan = await wholeFileBackfillPlan(limit, ids, on);
    if (!plan) return null;
    const skipped = plan.byFacet.reduce((n, c) => n + (c.skipped['no-whole-file'] ?? 0), 0);
    if (skipped > 0 && plan.items.length === 0) {
      // Said once per run, by the slice after the regular pass.
      if (noticeSkip) logEvent('warning', wholeFileSkipNotice(analyzer.wholeFileAvailable()));
      return null;
    }
    if (plan.items.length === 0) return null;
    logEvent('info', `Whole-file loudness + edges${what ? ` ${what}` : ''}: ${plan.items.length.toLocaleString('en-GB')} tracks to measure`);
    const whole = await runAnalysisPassOnce({ plan });
    return { analyzed: whole.analyzed, failed: whole.failed, scope: whole.scope };
  } catch (err) {
    logEvent('warning', `Whole-file loudness + edges failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function runAnalysisPassOnce(opts: AnalyzeOptions = {}): Promise<AnalyzeStats> {
  if (!(await analyzer.isAvailable())) {
    // The only two things resolveBackend() consults, named by their env vars.
    console.log('[analyze] no analysis backend (ANALYZE_URL sidecar / ANALYZE_PYTHON venv) — skipping');
    return { available: false, backend: 'none', analyzed: 0, failed: 0, scope: 0, audioEmbedded: 0, vocalAnalyzed: 0 };
  }
  const backend = analyzer.backendLabel();
  logEvent('info', `Audio engine: ${backend}`);

  // Resolved up front so a --re-analyze not redoing vocal preserves existing
  // vocal_ranges rather than wiping what it won't rebuild.
  const vocalWanted = opts.vocalBackfill ?? vocalBackfillDefault();
  const vocalDecision = backfillDecision({
    dimension: 'vocal',
    wanted: vocalWanted,
    capable: analyzer.vocalActivityAvailable(),
    error: analyzer.vocalActivityError(),
    backend,
  });
  const vocalBackfill = vocalDecision.widen;
  // Stem cache: shares Demucs' separation with vocal detection, so the spend is
  // disk, LRU-swept below. Same three-way capability question as audio/vocal.
  const stemDecision = backfillDecision({
    dimension: 'stem',
    wanted: stemsEnabled() && !regularStemWorkingMode() && settings.get()?.audio?.stemCache === true,
    capable: analyzer.vocalActivityAvailable(),
    error: analyzer.vocalActivityError(),
    backend,
  });
  let stemCache = stemDecision.widen;
  // No stem write, backfill or sweep without the cache root's marker: an
  // unmounted stems share must not read as an empty cache (stem-cache.ts).
  // Checked before --re-analyze clears the stems stamps, so an offline cache
  // keeps them.
  if (stemCache) {
    const root = await stemCacheStore.stemsRootStatus({ prepare: true });
    if (!root.online) {
      stemCache = false;
      logEvent('warning', root.message ?? 'Stem cache offline: stems skipped this pass');
    } else if (root.message) {
      logEvent('warning', root.message);
    } else if (root.action === 'create' || root.action === 'adopt') {
      console.log(`[analyze] stem cache: ${root.action === 'create' ? 'created' : 'marked existing cache at'} ${stemCacheStore.stemsRoot()} (${stemCacheStore.STEMS_MARKER})`);
    }
  }

  // Snapshot the already-analysed ids BEFORE the clear wipes the bpm marker.
  // A raw --re-analyze leaves the scope null and redoes the whole library.
  let reAnalyzeScope: string[] | null = null;
  const plan = opts.plan;
  if (plan && opts.reAnalyze) console.log('[analyze] facet plan given — ignoring --re-analyze');
  if (opts.reAnalyze && !plan) {
    if (opts.rescan) reAnalyzeScope = db.analysedIds();
    db.clearAnalysis({ keepVocal: !vocalBackfill, clearStems: stemCache, preserveBpm: opts.rescan === true });
    console.log(
      `[analyze] --re-analyze: cleared existing analysis${vocalBackfill ? '' : ' (kept vocal ranges)'}` +
        (reAnalyzeScope ? ` — re-scan scope: ${reAnalyzeScope.length} already-analysed tracks` : ''),
    );
  }

  const cap = opts.limit && opts.limit > 0 ? opts.limit : undefined;
  // A facet plan brings its own scope: skip the legacy scope queries entirely.
  const bpmIds = plan
    ? []
    : reAnalyzeScope
      ? (cap ? reAnalyzeScope.slice(0, cap) : reAnalyzeScope)
      : servedScope(cap, (n) => db.needsAnalysisIds(n));
  let ids = bpmIds;

  // Audio backfill: also target analysed tracks lacking a CLAP vector, so
  // embeddings fill in without a full --re-analyze. Two gates: never under a
  // fixed re-scan scope, and only when the backend can emit CLAP vectors
  // (`null`, meaning unknown, still widens).
  const audioWanted = opts.audioBackfill ?? audioBackfillDefault();
  const audioDecision = backfillDecision({
    dimension: 'audio',
    wanted: audioWanted,
    capable: analyzer.audioEmbeddingAvailable(),
    error: analyzer.audioEmbeddingError(),
    backend,
  });
  const audioBackfill = audioDecision.widen;
  if (audioBackfill && !reAnalyzeScope && !plan) {
    const seen = new Set(bpmIds);
    const audioIds = servedScope(cap, (n) => db.unanalysedAudioIds(n)).filter(id => !seen.has(id));
    ids = cap ? [...bpmIds, ...audioIds].slice(0, cap) : [...bpmIds, ...audioIds];
    if (audioIds.length > 0) {
      console.log(`[analyze] audio backfill: +${ids.length - bpmIds.length} already-analysed tracks missing an audio vector`);
    }
  } else if (audioDecision.notice && !reAnalyzeScope && !plan) {
    // Warn on a broken model (operator-clearable), info when it was never built.
    logEvent(analyzer.audioEmbeddingError() ? 'warning' : 'info', audioDecision.notice);
  }

  // Vocal backfill: same idea, same two gates, for tracks missing vocal-activity
  // ranges. Tail widening also re-targets tracks whose outro predates tail vocal
  // detection, only on an explicit `=== true` — old sidecars never report the
  // flag and a stale image must keep the head-only scope.
  const includeTailMissing = tailVocalBackfillAvailable(analyzer.tailVocalAvailable());
  if (vocalBackfill && !reAnalyzeScope && !plan) {
    const seen = new Set(ids);
    const vocalIds = servedScope(cap, (n) => db.needsVocalIds(n, includeTailMissing)).filter(id => !seen.has(id));
    const before = ids.length;
    ids = cap ? [...ids, ...vocalIds].slice(0, cap) : [...ids, ...vocalIds];
    if (ids.length > before) {
      console.log(`[analyze] vocal backfill: +${ids.length - before} tracks missing vocal-activity ranges`);
    }
  } else if (vocalDecision.notice && !reAnalyzeScope && !plan) {
    // Only when widening was actually attempted.
    logEvent(analyzer.vocalActivityError() ? 'warning' : 'info', vocalDecision.notice);
  }

  // Stem backfill: the fourth widening. `stemCache` already carries the Demucs
  // gate; suppressed under a fixed re-scan scope like the others. Capped at what
  // the budget holds, and the cap is ANNOUNCED. That same headroom figure gates
  // EVERY stem write in the loop below (#1257), decremented per NET-NEW dir.
  let stemSlotsLeft = 0;
  let existingStemDirs: Set<string> = new Set();
  // Sizing the budget walks every file in the stem cache. A facet plan decides
  // stems per track and sizes the budget itself below, only when it asks for
  // stems: walked here, a tail-only plan waited 12 min on a 45k-dir NFS cache
  // before its first request (5 Oct 2026) for figures it never reads.
  if (stemCache && !plan) {
    stemSlotsLeft = await stemCacheStore.headroomTracks();
    existingStemDirs = await stemCacheStore.cachedTrackIdSet();
  }
  // Net-new stem dirs this pass allocated (settled at the end of the pass).
  const newStemIds: string[] = [];
  let rewroteExistingStems = false;
  if (stemCache && !reAnalyzeScope && !plan) {
    // The loop spends stemSlotsLeft in ids order and the earlier widenings'
    // tracks run FIRST, draining slots before this slice is reached. Reserve
    // them up front, or the announcement over-promises.
    const reserved = ids.filter(id => !existingStemDirs.has(id)).length;
    const backfillSlots = Math.max(0, stemSlotsLeft - reserved);
    if (backfillSlots <= 0) {
      console.log(
        stemSlotsLeft <= 0
          ? `[analyze] stem backfill skipped — cache is at its ${settings.get()?.audio?.stemCacheGb ?? 15} GB budget ` +
              '(raise it in Settings → Stems to cache more tracks)'
          : `[analyze] stem backfill skipped — the ${reserved} ride-along stem writes already queued this pass ` +
              `claim the budget's remaining ~${stemSlotsLeft} track slots`,
      );
    } else {
      const seen = new Set(ids);
      // Priority-ordered (#1622 FR 14): the budget always binds on a real
      // library, so this slice IS which tracks ever get stems. The ranking and
      // the never-starve reasoning live in music/stem-priority.ts; the like
      // signals it reads are resolved here because library-db must not import
      // the likes store.
      const needing = db.needsStemsIds(undefined, stemCacheStore.likeSignals())
        .filter(id => !seen.has(id));
      // Under --limit, only the slots the bpm/CLAP/vocal scopes haven't already
      // spent are available — sizing off the raw cap would log stem tracks a
      // final slice then silently drops, the exact "reads as finished"
      // truncation the announcement exists to avoid.
      const room = cap ? Math.min(Math.max(0, cap - ids.length), backfillSlots) : backfillSlots;
      const stemIds = needing.slice(0, room);
      if (stemIds.length > 0) {
        ids = [...ids, ...stemIds];
        const left = needing.length - stemIds.length;
        console.log(
          `[analyze] stem backfill: +${stemIds.length} tracks with no cached stems` +
            (left > 0 ? ` (${left} left for later passes — budget holds ~${backfillSlots} more)` : ''),
        );
      }
    }
  } else if (stemDecision.notice && !reAnalyzeScope && !plan) {
    // Same warn/info split as audio and vocal above.
    logEvent(analyzer.vocalActivityError() ? 'warning' : 'info', stemDecision.notice);
  }

  // Only ids pulled in solely by the CLAP widening may take the fast path;
  // vocal and stem work applies to every id, so those runs stay full.
  const headIds = new Set(bpmIds);
  const fullAnalysisIds = new Set(headIds);
  if (vocalBackfill || stemCache) {
    for (const id of ids) fullAnalysisIds.add(id);
  }

  // A facet plan replaces everything the widenings above decided: the plan's
  // tracks, in the plan's order, each with its own request flags.
  const planned = new Map<string, WorkRequest>();
  let planStemsOffline = false;
  const plannedFacets = new Map<string, db.AnalysisFacet[]>();
  if (plan) {
    for (const item of plan.items) {
      planned.set(item.id, item.request);
      // The year facet is not the analyzer's (analyze-library runs it apart).
      plannedFacets.set(item.id, item.facets.filter(db.isAnalysisFacet));
    }
    ids = plan.items.map(i => i.id);
    logEvent(
      'info',
      `Facet plan: ${plan.facets.join(', ')} where ${plan.where.kind}` +
        `${plan.where.reason ? ':' + plan.where.reason : ''} — ${ids.length} tracks`,
    );
    const wantsStems = plan.items.some(i => i.request.stems);
    if (wantsStems) {
      // The plan's own root check: the one above only runs with the settings
      // toggle on, and an unmounted share must not read as an empty cache.
      const root = await stemCacheStore.stemsRootStatus({ prepare: true });
      if (!root.online) {
        planStemsOffline = true;
        logEvent('warning', root.message ?? 'Stem cache offline: stems skipped this plan');
      } else {
        if (root.message) logEvent('warning', root.message);
        // The only place a plan sizes the budget (the widening above skips plans),
        // whether or not the settings toggle is on: an explicit stems plan needs it.
        stemSlotsLeft = await stemCacheStore.headroomTracks();
        existingStemDirs = await stemCacheStore.cachedTrackIdSet();
      }
    }
  }
  // A facet plan on a backend that speaks the facet protocol asks for exactly
  // the planned facets; an older backend gets the flat request (flags above).
  const useFacets = !!plan && (await analyzer.facetsAvailable()) === true;
  if (plan) {
    logEvent(
      'info',
      useFacets
        ? 'Analyzer speaks the facet protocol'
        : 'Analyzer predates the facet protocol — planned tracks get a flat analysis',
    );
  }

  // Pass-wide flags the tail of the pass reports on (sweep, Demucs warning).
  const passStems = plan ? !planStemsOffline && plan.items.some(i => i.request.stems) : stemCache;
  const passVocal = plan ? plan.items.some(i => i.request.vocal) : vocalBackfill;

  // Say what the scope leaves out: "all tracks current" is also true of a
  // library whose files can never be analysed.
  const excludedFailures = db.analysisFailedCount();
  if (excludedFailures > 0) {
    logEvent(
      'warning',
      `${excludedFailures} track${excludedFailures === 1 ? '' : 's'} excluded after ` +
        `${db.MAX_ANALYSIS_FAILURES} failed attempts — see Library → analysis failures for the reasons`,
    );
  }

  if (ids.length === 0) {
    console.log('[analyze] nothing to analyse — all tracks current');
    // Zero-shot scoring can still have work (older vectors, changed vocabulary).
    await scoreAudioMoods();
    return { available: true, backend, analyzed: 0, failed: 0, scope: 0, audioEmbedded: 0, vocalAnalyzed: 0 };
  }
  if (passStems) await stemCacheStore.markPassPending();
  logEvent('info', `Analysing audio for ${ids.length.toLocaleString('en-GB')} tracks…`);
  reportProgress({ phase: 'analyze', label: 'Analysing audio', done: 0, total: ids.length });

  let analyzed = 0;
  let failed = 0;
  let orderedDone = 0;
  let lastProgressAt = 0;
  // Failures since the last success in THIS pass: bad file vs bad pass.
  let consecutiveFailures = 0;
  // Failure stamps held back until the pass proves it may hand them out: a
  // success flushes the buffer, the systemic guard tripping discards it.
  let pendingFailureStamps: Array<{ id: string; reason: string }> = [];
  const flushFailureStamps = () => {
    for (const f of pendingFailureStamps) {
      try {
        db.recordAnalysisFailure(f.id, f.reason);
      } catch (stampErr: any) {
        // Never let bookkeeping end the pass.
        console.error(`[analyze] ${f.id} failure stamp failed: ${stampErr?.message || stampErr}`);
      }
    }
    pendingFailureStamps = [];
  };
  let audioEmbedded = 0;
  let vocalAnalyzed = 0;
  // Only the quiet-clock state lives here, so it carries across tracks.
  const quietGate: QuietGate = { state: { quietSince: null }, paused: false };
  {
    const quiet = await readQuietConfig();
    if (quiet.enabled) {
      logEvent(
        'info',
        `Quiet-times gate on — analysis only runs once the stream has had no listeners for ${quiet.minutes} min`,
      );
    }
  }
  // Stamp the provenance row once, on the first vector written this run.
  let audioMetaStamped = false;
  const audioModelLabel = AUDIO_MODEL_LABEL;
  // One announcement when the stem budget gate first closes mid-pass.
  let stemGateAnnounced = false;

  // Concurrent sidecar jobs stage only AFTER admission, so a quiet-time pause
  // never keeps downloading work that has not started.
  type Prefetch = Promise<{ path: string; complete: boolean } | { err: any } | { unstaged: true }>;
  // A track planned for the whole-file facets alone is never staged: the
  // analyzer streams the whole file itself, and the capped copy (up to
  // ANALYZE_MAX_BYTES) would be read for nothing.
  const wholeFileOnly = (songId: string) => {
    const f = useFacets ? plannedFacets.get(songId) : undefined;
    return !!f && f.length > 0 && f.every((x) => db.WHOLE_FILE_FACETS.includes(x));
  };
  const prefetch = (songId: string): Prefetch =>
    wholeFileOnly(songId)
      ? Promise.resolve({ unstaged: true as const })
      : analyzer.downloadCapped(songId).then((r) => r, (err) => ({ err }));

  type TrackWorkResult = { kind: 'skipped' } | {
    kind: 'analyzed';
    audioEmbedded: boolean;
    vocalAnalyzed: boolean;
  };

  const allocateStems = (id: string): string | undefined => {
    const want = planned.get(id);
    // A planned track gets stems only when its plan asks for them.
    if (plan && (!want?.stems || planStemsOffline)) return undefined;
    const trackStemDecision = stemCacheStore.stemWriteDecision({
      cacheOn: plan ? true : stemCache,
      slotsLeft: stemSlotsLeft,
      hasExistingDir: existingStemDirs.has(id),
    });
    if (trackStemDecision.consumesSlot) {
      stemSlotsLeft -= 1;
      newStemIds.push(id);
    }
    if (trackStemDecision.want && existingStemDirs.has(id)) rewroteExistingStems = true;
    if ((plan ? true : stemCache) && !trackStemDecision.want && !stemGateAnnounced) {
      stemGateAnnounced = true;
      console.log(
        `[analyze] stem cache budget reached mid-pass — stems skipped for the remaining net-new tracks ` +
          '(raise audio.stemCacheGb in Settings → Stems to cache more)',
      );
    }
    return trackStemDecision.want ? stemCacheStore.dirFor(id) : undefined;
  };

  // One planned track over the facet protocol: ask for exactly its facets,
  // write each answer to its own columns + facet row (writeFacetResults).
  // Only refresh BPM when measuring Head, never on an embedding,
  // loudness, vocal, stem or Tail-only maintenance pass.
  let bpmPass: Promise<ReturnType<typeof import('./bpm-review.js').libraryBpmPass>> | undefined;
  const writeWithTempo = async (id: string, write: () => void, path?: string, window?: analyzer.TailWindow | null) => {
    bpmPass ??= import('./bpm-review.js').then(m => m.libraryBpmPass());
    await (await bpmPass)(id, write, path, window);
  };

  const runFacetTrack = async (
    id: string,
    localPath: string | null,
    localComplete: boolean | undefined,
    admittedStems?: { dir: string | undefined },
  ): Promise<TrackWorkResult> => {
    const facets = plannedFacets.get(id)!;
    const stems_dir = facets.includes('stems')
      ? (admittedStems ? admittedStems.dir : allocateStems(id))
      : undefined;
    // A tail measured on its own also brings the outro's vocal ranges when the
    // station uses vocal activity — otherwise the vocal facet turns head-only
    // and the regular vocal backfill would chase these tracks forever.
    const wantsVocal = facets.includes('vocal');
    const tailVocals = facets.includes('tail') && !wantsVocal && vocalBackfill;
    const lyricVocal = await lyricVocalFor(id, wantsVocal || tailVocals);
    // The tail window ends where the music stops, when the edges are known
    // (also for the Demucs tail pass behind vocal and stems: TAIL_WINDOW_FACETS).
    const tailWindow = analyzer.usesTailWindow(facets) ? analyzer.tailWindowFor(db.getTrack(id)) : null;
    const requestedFacets = facets.filter(f =>
      !(f === 'vocal' && lyricVocal) && !(f === 'stems' && !stems_dir));
    const res = requestedFacets.length ? await analyzer.analyzeFacets(
      id,
      {
        facets: requestedFacets, skipTrackBpm: requestedFacets.includes('head'), tailVocals: tailVocals && !lyricVocal, stems_dir, complete: localComplete,
        tailWindow,
      },
      localPath ?? undefined,
    ) : null;
    const source: db.FacetSource =
      res?.source.kind === 'capped-download' ? (res.source.complete === false ? 'capped' : 'url')
        // Whole-file facets alone: the analyzer streamed the URL itself.
        : res?.source.kind === 'whole-file' ? 'url'
        : localComplete === true ? 'full' : localComplete === false ? 'capped' : 'unknown';

    const w: db.FacetWrite = { source, tailUnplaced: facets.includes('tail') && !tailWindow };
    const failures: string[] = [];
    // Facets whose answer counts as a failure although the backend said
    // 'unmeasurable' (see below): not "answered".
    const missed = new Set<db.Facet>();
    let wroteClap = false;
    for (const f of requestedFacets) {
      const a = res?.facets[f];
      if (!a) continue;
      if (a.status === 'failed') { failures.push(db.facetFailure(f, a.reason)); continue; }
      if (a.status === 'unavailable') continue;
      // A placed window the backend could not read, over a tail already
      // measured: the stored tail outranks 'unmeasurable', so recording it
      // would change nothing and the track would stay due, counted ok, on
      // every pass. It is a failure of this track instead: named in
      // analyze_error, and bounded by MAX_ANALYSIS_FAILURES.
      if (a.status === 'unmeasurable' && f === 'tail' && tailWindow && hasMeasuredTail(db.getTrack(id))) {
        failures.push(db.facetFailure(f, `placed window ${a.reason ?? 'not measured'}`));
        missed.add(f);
        continue;
      }
      if (a.status === 'unmeasurable') {
        (w.unmeasurable ??= {})[f] = a.reason ?? 'not-measured';
        continue;
      }
      const r = a.result;
      if (f === 'head') {
        w.head = {
          bpm: r.bpm, trackBpm: r.trackBpm, musicalKey: r.musicalKey, introMs: r.introMs, confidence: r.confidence,
          sections: r.sections, pace: r.paceCurve, beats: r.beats, bars: r.bars, gridProvenance: r.gridProvenance, keyRanges: r.keyRanges,
          leadSilenceMs: r.leadSilenceMs,
        };
      } else if (f === 'loudness') {
        // A whole-file answer is one measurement: integrated loudness, true
        // peak, sample peak and LRA are stored together or not at all.
        if (db.isWholeFileLoudnessVersion(r.loudnessVersion) &&
          [r.loudnessLufs, r.peakDb, r.samplePeakDb, r.loudnessRangeLu].some((v) => v == null)) {
          failures.push(db.facetFailure(f, 'incomplete whole-file loudness answer'));
          continue;
        }
        w.loudness = {
          loudnessLufs: r.loudnessLufs, peakDb: r.peakDb,
          samplePeakDb: r.samplePeakDb ?? null, loudnessRangeLu: r.loudnessRangeLu ?? null,
          version: r.loudnessVersion ?? null, curve: r.wholeLoudnessCurve ?? null,
          curveUnavailable: r.loudnessCurveUnavailable ?? null,
          fineLevels: r.fineLevels ?? null, fineLevelsUnavailable: r.fineLevelsUnavailable ?? null,
        };
      } else if (f === 'edges') {
        if (r.edgeLeadMs == null || r.edgeTailMs == null || r.decodedDurationMs == null) {
          failures.push(db.facetFailure(f, 'incomplete edges answer'));
          continue;
        }
        w.edges = { leadMs: r.edgeLeadMs, tailMs: r.edgeTailMs, durationMs: r.decodedDurationMs };
      } else if (f === 'tail') {
        w.tail = { outro: r.outro, tailSilenceMs: r.tailSilenceMs, tailStartMs: r.tailStartMs,
          version: r.tailPlaced ? db.placedTailVersion(r.outro, r.tailCurveUnavailable) : null };
      } else if (f === 'clap' && r.audioEmbedding?.length === db.AUDIO_EMBEDDING_DIM) {
        w.clap = r.audioEmbedding;
        wroteClap = true;
      } else if (f === 'vocal') {
        // Where the tail vocals were measured: the analyzer says "edges" when it
        // separated the placed window (tail_window), else the file's end.
        w.vocal = { vocalRanges: r.vocalRanges ?? [], tailVocalRanges: a.tailVocalRanges,
          tailWindow: r.tailPlaced ? 'placed' : 'end' };
      } else if (f === 'stems') {
        const stemStamp = stemStampDecision({
          stemsCached: r.stemsCached,
          tailStems: r.tailStemsLanded ?? null,
          priorTailMisses: db.trackStemTailMisses(id),
          okAnswer: true,
        });
        if (stemStamp.stamp) w.stems = { attempted: true };
        if (stemStamp.tailMisses !== undefined) w.stemsTailMisses = stemStamp.tailMisses;
      }
    }
    if (lyricVocal) {
      if (w.head && lyricVocal.introMs != null) w.head.introMs = lyricVocal.introMs;
      const tail = w.tail && !('unmeasurable' in w.tail) ? w.tail : null;
      const outro = tail?.outro ?? db.getTrack(id)?.outro;
      if (wantsVocal) {
        // Read off the very outro they are merged into.
        w.vocal = { vocalRanges: lyricVocal.vocalRanges,
          tailVocalRanges: outro ? lyricTailRanges(id, outro, lyricVocal) : null, tailWindow: 'stored' };
      } else if (tail?.outro) {
        tail.outro = { ...tail.outro, vocalRanges: lyricTailRanges(id, tail.outro, lyricVocal) };
      }
    }
    const answered = facets.filter((f) => {
      if (f === 'vocal' && lyricVocal) return true;
      if (missed.has(f)) return false;
      const a = res?.facets[f];
      return a && a.status !== 'failed' && a.status !== 'unavailable';
    });
    // Nothing usable came back: fail the track like a flat analysis would, so
    // the pass's systemic-failure guard sees it.
    if (failures.length > 0 && answered.length === 0) throw new Error(failures.join('; '));
    if (answered.length === 0) return { kind: 'skipped' };
    if (failures.length > 0) w.failed = failures.join('; ');
    if (wroteClap && !audioMetaStamped) {
      db.setAudioEmbeddingMeta(audioModelLabel, db.AUDIO_EMBEDDING_DIM);
      audioMetaStamped = true;
    }
    if (w.head) await writeWithTempo(id, () => db.writeFacetResults(id, w), localComplete ? localPath ?? undefined : undefined,
      w.edges ? analyzer.tailWindowFor({ edgeTailMs: Math.max(0, Math.round(w.edges.tailMs)),
        decodedDurationMs: Math.max(0, Math.round(w.edges.durationMs)) }) : undefined);
    else db.writeFacetResults(id, w);
    return { kind: 'analyzed', audioEmbedded: wroteClap, vocalAnalyzed: !!w.vocal };
  };

  const runTrack = async (
    id: string,
    downloadPromise?: Prefetch,
    admittedStems?: { dir: string | undefined },
  ): Promise<TrackWorkResult> => {
    const want = planned.get(id);
    const embeddingOnly = want
      ? want.embeddingOnly
      : analysisModeForTrack(id, fullAnalysisIds, audioBackfill) === 'embedding-only';
    let localPath: string | null = null;
    let localComplete: boolean | undefined;

    try {
      const settled = await (downloadPromise ?? prefetch(id));
      if ('err' in settled) {
        const err: any = settled.err;
        // A non-audio response (stale library entry) is not retryable by url.
        if (err instanceof analyzer.NonAudioResponseError) throw err;
        // Otherwise a transient fetch failure — fall back to the url path.
        console.error(`[analyze] ${id} prefetch failed (${err?.message || err}); using url path`);
      } else if ('path' in settled) {
        localPath = settled.path;
        localComplete = settled.complete;
      }
      if (useFacets && plannedFacets.has(id)) {
        return await runFacetTrack(id, localPath, localComplete, admittedStems);
      }
      // embed:true lazy-loads CLAP on the backend; omitted when audio is off so
      // it keeps its env-driven default.
      // A planned track says CLAP on or off explicitly (false = no CLAP for it).
      const embed = want ? want.clap : audioBackfill ? true : undefined;
      const vocalWantedHere = want ? want.vocal : vocalBackfill;
      // Lyric-first vocal ranges (#1125), before spending a Demucs separation.
      const lyricVocal = await lyricVocalFor(id, vocalWantedHere);
      // The concurrent path reserved headroom at admission; serial spends here.
      const stems_dir = admittedStems ? admittedStems.dir : allocateStems(id);
      // A lyric-decided track skips Demucs unless stem caching needs it anyway.
      // Planned: vocal off unless asked — except that a stems request needs the
      // separation, which an explicit vocal=false would veto in the worker.
      const vocal = want
        ? (want.vocal ? (lyricVocal && !stems_dir ? false : true) : (stems_dir ? undefined : false))
        : vocalBackfill ? (lyricVocal && !stems_dir ? false : true) : undefined;
      let viaUrl = !localPath;
      // The tail window ends where the music stops, when the edges are known.
      const placement = embeddingOnly ? {} : analyzer.flatTailOpts(id, analyzer.tailWindowFor(db.getTrack(id)));
      const a = localPath
        ? await analyzer.analyzePathWithUrlFallback(id, localPath, {
            embed,
            vocal,
            complete: localComplete,
            stems_dir,
            stems_require_marker: stems_dir ? true : undefined,
            embedding_only: embeddingOnly || undefined,
            skip_track_bpm: !embeddingOnly || undefined,
            ...placement,
          }, () => { viaUrl = true; })
        : await analyzer.analyze(id, {
            embed,
            vocal,
            stems_dir,
            stems_require_marker: stems_dir ? true : undefined,
            embedding_only: embeddingOnly || undefined,
            skip_track_bpm: !embeddingOnly || undefined,
            ...(placement.tail_window ? { tail_window: placement.tail_window } : {}),
          });
      let storedVocal = false;
      if (!embeddingOnly) {
        // Lyrics win over the worker's vocal output: a synced onset beats the
        // energy heuristic the worker returns once Demucs is skipped.
        const vocalRanges = lyricVocal ? lyricVocal.vocalRanges : a.vocalRanges;
        let outro = a.outro;
        if (lyricVocal && outro) {
          outro = { ...outro, vocalRanges: lyricTailRanges(id, outro, lyricVocal) };
        }
        const stemStamp = stemStampDecision({
          stemsCached: a.stemsCached,
          tailStems: a.tailStemsLanded ?? null,
          priorTailMisses: db.trackStemTailMisses(id),
        });
        // Flat analyzers return a Head even for Tail or stems maintenance.
        // Only the requested work can refresh the catalogue tempo.
        const measureHead = plan ? plannedFacets.get(id)?.includes('head') : headIds.has(id);
        const writeAnalysis = () => db.upsertTrackAnalysis(id, {
          preserveTempo: !measureHead,
          bpm: a.bpm, trackBpm: a.trackBpm,
          musicalKey: a.musicalKey,
          introMs: lyricVocal?.introMs != null ? lyricVocal.introMs : a.introMs,
          confidence: a.confidence,
          loudnessLufs: a.loudnessLufs,
          peakDb: a.peakDb,
          sections: a.sections,
          pace: a.paceCurve,
          beats: a.beats,
          bars: a.bars,
          gridProvenance: a.gridProvenance,
          keyRanges: a.keyRanges,
          vocalRanges,
          outro,
          // Every pass carries the stored tail ranges forward when its outro
          // came back without them: a vocal-off pass (planned or a plain
          // --re-analyze, #2255) never measured them, and a vocal-on pass
          // whose tail separation failed lost them (#2318). Either way the
          // tail half of the instrumental verdict holds. A tail measured with
          // its vocals (Demucs or lyrics) still replaces them.
          preserveTailVocal: true,
          leadSilenceMs: a.leadSilenceMs,
          tailSilenceMs: a.tailSilenceMs,
          tailStartMs: a.tailStartMs,
          tailVersion: a.tailPlaced ? db.placedTailVersion(outro, a.tailCurveUnavailable) : null,
          stemsAttempted: stemStamp.stamp,
          stemsTailMisses: stemStamp.tailMisses,
          // Recorded on the facet rows; 'capped' explains a missing tail.
          source: viaUrl
            ? 'url'
            : (localComplete === true ? 'full' : localComplete === false ? 'capped' : 'unknown'),
        });
        if (measureHead) {
          await writeWithTempo(id, writeAnalysis, localComplete && !viaUrl ? localPath ?? undefined : undefined);
        } else {
          writeAnalysis();
        }
        storedVocal = vocalRanges != null;
        // Surface the tail-vocal stuck case rather than retargeting it forever.
        if (a.outro == null && (lyricVocal != null || (vocal && a.vocalRanges != null))) {
          const prior = db.getTrack(id);
          if (prior?.outro && prior.outro.vocalRanges == null) {
            console.log(`[analyze] ${id}: tail vocals not computable (incomplete download; stored outro predates tail detection) — stays in the vocal backfill scope`);
          }
        }
      }
      let storedAudio = false;
      if (a.audioEmbedding && a.audioEmbedding.length === db.AUDIO_EMBEDDING_DIM) {
        try {
          db.upsertTrackAudioVector(id, a.audioEmbedding);
          if (!audioMetaStamped) {
            db.setAudioEmbeddingMeta(audioModelLabel, db.AUDIO_EMBEDDING_DIM);
            audioMetaStamped = true;
          }
          storedAudio = true;
        } catch (err: any) {
          console.error(`[analyze] ${id} audio-vector write failed: ${err?.message || err}`);
        }
      }
      return { kind: 'analyzed', audioEmbedded: storedAudio, vocalAnalyzed: storedVocal };
    } finally {
      // Best-effort, regardless of outcome.
      if (localPath) await rm(localPath, { force: true }).catch(() => {});
    }
  };

  const commitOutcome = async (
    outcome: DispatchOutcome<TrackWorkResult>,
    id: string,
    index: number,
  ): Promise<void> => {
    if (outcome.status === 'fulfilled') {
      if (outcome.value.kind === 'analyzed') {
        analyzed += 1;
        if (outcome.value.audioEmbedded) audioEmbedded += 1;
        if (outcome.value.vocalAnalyzed) vocalAnalyzed += 1;
        // A success proves the buffered failures were about their files.
        flushFailureStamps();
        consecutiveFailures = 0;
      }
    } else {
      failed += 1;
      consecutiveFailures += 1;
      const err: any = outcome.reason;
      const reason = String(err?.message || err);
      console.error(`[analyze] ${id} failed: ${reason}`);
      if (failureCountsAgainstTrack(consecutiveFailures)) {
        pendingFailureStamps.push({ id, reason });
      } else if (consecutiveFailures === SYSTEMIC_FAILURE_RUN + 1) {
        logEvent(
          'warning',
          `${SYSTEMIC_FAILURE_RUN + 1} tracks in a row failed to analyse — treating this as a fault ` +
            'in the pass rather than the files (is the music backend reachable?), so these failures ' +
            'are not counted against any track until one analyses successfully again',
        );
        pendingFailureStamps = [];
      }
    }
    const done = index + 1;
    orderedDone = done;
    // Slow batches can take minutes to reach 25 tracks. Report on completion only.
    const now = Date.now();
    if (done === 1 || done % 25 === 0 || done === ids.length || now - lastProgressAt >= 10_000) {
      lastProgressAt = now;
      console.log(`[analyze] ${done}/${ids.length} (ok=${analyzed} fail=${failed})`);
      reportProgress({
        phase: 'analyze',
        label: 'Analysing audio',
        done,
        total: ids.length,
        errors: failed || undefined,
      });
    }
  };

  // A plan of whole-file facets alone runs in the sidecar's own lane (no
  // model, one CPU thread per file), so it may go wider than the analyze pool.
  const wholeFileLane = !!plan && useFacets && plan.items.length > 0 && plan.items.every(i => wholeFileOnly(i.id));
  const requestedConcurrency = wholeFileLane
    ? Math.min(config.analyzer.wholeFileConcurrency, analyzer.wholeFileConcurrency() ?? config.analyzer.wholeFileConcurrency)
    : config.analyzer.concurrency;
  const effectiveConcurrency = backend === 'sidecar' ? requestedConcurrency : 1;
  if (backend === 'local' && requestedConcurrency > 1) {
    logEvent(
      'info',
      `ANALYZE_CONCURRENCY=${requestedConcurrency} applies to HTTP sidecars; local ANALYZE_PYTHON remains single-flight`,
    );
  }

  if (effectiveConcurrency === 1) {
    // One-ahead prefetch, rejections settled immediately so none floats as an
    // unhandled rejection during the compute window.
    let inflight: Prefetch | null = prefetch(ids[0]);
    for (let i = 0; i < ids.length; i++) {
      await waitForQuiet(quietGate, { done: i, total: ids.length });
      const current = inflight;
      inflight = i + 1 < ids.length ? prefetch(ids[i + 1]) : null;
      let outcome: DispatchOutcome<TrackWorkResult>;
      try {
        outcome = { status: 'fulfilled', value: await runTrack(ids[i], current ?? undefined) };
      } catch (reason) {
        outcome = { status: 'rejected', reason };
      }
      await commitOutcome(outcome, ids[i], i);
    }
  } else {
    logEvent('info', `Analyzer concurrency: ${effectiveConcurrency} in-flight sidecar jobs`);
    const admittedStems = new Map<number, { dir: string | undefined }>();
    await dispatchAnalysis(ids, {
      concurrency: effectiveConcurrency,
      beforeStart: async (index) => {
        await waitForQuiet(quietGate, { done: orderedDone, total: ids.length });
        // Reserve the pass-wide stem budget in source order, before the race.
        admittedStems.set(index, { dir: allocateStems(ids[index]) });
      },
      run: (id, index) => runTrack(id, undefined, admittedStems.get(index)),
      onOutcome: (outcome, id, index) => {
        admittedStems.delete(index);
        return commitOutcome(outcome, id, index);
      },
    });
  }

  // A trailing failure run shorter than the systemic threshold never met a
  // success, but nothing proved the pass unhealthy either, so those stamps land.
  flushFailureStamps();

  // Best-effort sweep of the staging dir in case a prefetch left an orphan.
  await rm(`${config.stateRoot}/analyze-tmp`, { recursive: true, force: true }).catch(() => {});

  // Keep the stem cache inside the operator's byte budget after a pass that
  // may have written hundreds of new stem dirs (lowest stem-priority first —
  // NOT oldest first, or this pass's best writes would be the first evicted;
  // the hourly cleanup cron sweeps too, this just settles the bill promptly).
  if (passStems) {
    // New dirs can be added to the baseline. Rewrites and failed settlement
    // require a fresh walk, even if an old under-budget snapshot remains.
    const settled = await stemCacheStore.settlePassWrites(newStemIds, undefined, {
      rewroteExisting: rewroteExistingStems,
    }).catch(() => null);
    // With pick-time stems on, the dirs of tracks still in the queue go last,
    // as in the hourly sweep. This process has no live queue, so the set comes
    // from the queue's snapshot (pick-stems.ts sweepKeepLastFromDisk); off, it
    // is undefined and the order is the ranking alone.
    const swept = settled?.withinBudget
      ? null
      : await stemCacheStore.sweep(undefined, {
        force: true,
        keepLast: await sweepKeepLastFromDisk().catch(() => undefined),
      }).catch(() => null);
    if (swept && swept.removed > 0) {
      console.log(`[analyze] stem cache sweep: evicted ${swept.removed} track dirs (${Math.round(swept.freedBytes / 1024 ** 2)} MB)`);
    }
    // The only place a stuck-over-budget cache reaches the event log (#1257).
    if (swept && swept.overBudgetBytes > 0) {
      logEvent(
        'warning',
        `Stem cache is ${(swept.overBudgetBytes / 1024 ** 3).toFixed(1)} GB over its ${settings.get()?.audio?.stemCacheGb ?? 15} GB budget and the sweep could not evict down to it` +
          (swept.failedDirs ? ` (${swept.failedDirs} dir delete(s) failed — check ownership/permissions on state/stems)` : ''),
      );
    }
  }

  // Zero-shot audio moods and sound descriptors over the vectors this and past
  // passes wrote; no-op when there is nothing new or the backend has no text
  // tower.
  await scoreAudioMoods();

  // The worker degrades silently when Demucs fails to load: every track reads
  // "ok" with vocal_ranges omitted, re-targeting the same tracks forever (#996).
  if (passVocal && analyzed > 0 && vocalAnalyzed === 0) {
    logEvent(
      'warning',
      'Vocal backfill stored no vocal-activity ranges — Demucs likely failed to load at runtime; check the analyzer container logs for "Demucs load failed"',
    );
  }

  logEvent(
    'success',
    `Audio analysed — ${analyzed.toLocaleString('en-GB')} tracks` +
      (audioEmbedded > 0 ? `, ${audioEmbedded.toLocaleString('en-GB')} sounds-like` : '') +
      (vocalAnalyzed > 0 ? `, ${vocalAnalyzed.toLocaleString('en-GB')} vocal` : '') +
      (failed > 0 ? ` · ${failed.toLocaleString('en-GB')} failed` : ''),
  );
  return { available: true, backend, analyzed, failed, scope: ids.length, audioEmbedded, vocalAnalyzed };
}
