// Single-flight tracking for the tagger/analyzer/reconcile child processes.
import { spawn, ChildProcess } from 'node:child_process';
import { queue } from './queue.js';
import * as coverage from '../music/library-coverage.js';
import { requestBeatGridCoverageRefresh } from '../music/beat-grid-coverage.js';
import * as subsonic from '../music/subsonic.js';
import * as library from '../music/library.js';
import * as libraryDb from '../music/library-db.js';
import * as blocklist from '../music/blocklist.js';
import { clearPoolCache } from '../music/picker.js';
import { clearPlaylistCache } from '../music/show-playlist.js';
import { syncAllAfterTag } from '../music/playlist-sync.js';
import { settleStationPlaylists } from '../music/playlists.js';
import { applyPendingRotation } from '../music/id-rotation.js';
import { afterMaintenanceRun, pendingSourceSwitch } from '../music/source-switch.js';
import { followMovedHearts } from '../music/heart-follow.js';
import { recordWalk } from '../music/library-walk.js';
import { createIdRotationRecovery, type RotationRecoveryResult, type RotatedIdEvidence } from '../music/id-rotation-recovery.js';
import { refreshTaggerFallback, runTaggerFollowups, type MaintenanceMode } from './tagger-followups.js';
import type { ReplacedAnswerValue } from '../schemas/replaced-answer.js';
import { PROGRESS_PREFIX, EVENT_PREFIX, ROTATION_PREFIX, CATALOGUE_PREFIX, SWITCH_BLOCKS_PREFIX, type TaggerProgress, type TaggerEvent, type TaggerRotation, type SwitchBlocksReport } from '../music/tagger-progress.js';
import { writePidfile, clearPidfile, readPidfile, isPidAlive, MANAGED_ENV } from '../music/tagger-lock.js';
import path from 'node:path';
import { STATE_DIR } from '../config.js';
import { heldIds } from '../music/held-rows.js';
import {
  openRunLog, listRunLogs, runLogPath, RUN_LOG_DIR_NAME,
  type RunLog, type RunLogPage, type RunLogFileInfo,
} from './tagger-run-log.js';

type TaggerMode = MaintenanceMode;

// Raw console line, or a structured event relayed on the child's EVENT_PREFIX channel.
type LogEntry = string | TaggerEvent;

// In-memory only. outcome: exit 0 → 'ok'; killed by a signal → 'stopped'; else 'failed'.
type TaggerLastRun = {
  mode: TaggerMode;
  outcome: 'ok' | 'failed' | 'stopped';
  exitCode: number | null;
  signal: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string;
};

type TaggerState = {
  running: boolean;
  startedAt: string | null;
  pid: number | null;
  lastLog: LogEntry[];
  // Single-flight across every mode — they contend on the same library DB.
  mode: TaggerMode | null;
  // Latest [progress] sentinel; left in place after exit, UI gates display on `running`.
  progress: TaggerProgress | null;
  lastRun: TaggerLastRun | null;
  // Id of the current (or last) run's full log: the cursor feed below and its
  // file under state/tagger-logs/. null before the first run of this process.
  runLogId: string | null;
  // What the current (or last) run held back for the operator, in its words. A
  // held run exits 0, so this outlives it, until the next run starts.
  holds: string[];
  // A replaced-file hold in the current (or last) run, by signal (#2549): what
  // a client reads to recommend --confirm-replaced=size or an answer for all,
  // without parsing `holds`. null without one; reset when the next run starts.
  replacedHold: { bySize: number; byChangeTime: number } | null;
};

export const tagger: TaggerState = {
  running: false, startedAt: null, pid: null, lastLog: [], mode: null, progress: null, lastRun: null,
  runLogId: null, holds: [], replacedHold: null,
};

// The full run log. `lastLog` above stays the short tail every snapshot carries;
// this one is read by sequence number, so a page polling every few seconds gets
// every line however fast the child prints, and each run is also kept on disk.
const RUN_LOG_DIR = path.join(STATE_DIR, RUN_LOG_DIR_NAME);
let runLog: RunLog | null = null;

// Lines after `after` for the run `runId`. A cursor from another run (the page
// was open across a new start) reads from the beginning. null = no run yet.
export function taggerLogSince(after: number, runId?: string | null): RunLogPage | null {
  if (!runLog) return null;
  return runLog.since(runId && runId !== runLog.runId ? 0 : after);
}

export function taggerLogFiles(): RunLogFileInfo[] {
  return listRunLogs(RUN_LOG_DIR);
}

// Absolute, so the route can split it into sendFile's root and name.
export function taggerLogFile(id: unknown): string | null {
  const p = runLogPath(RUN_LOG_DIR, id);
  return p ? path.resolve(p) : null;
}

const idRotationRecovery = createIdRotationRecovery({
  maintenanceRunning: () => tagger.running,
  getSong: subsonic.getSong,
  startReconcile: (evidence) => {
    // Re-check at the mutation boundary: detection performed network I/O and a
    // manual maintenance run may have started while it was awaiting Navidrome.
    if (tagger.running) return false;
    startReconcile({ automaticIdRotation: evidence });
    return true;
  },
  log: (message) => queue.log('scheduler', message),
});

// Called fire-and-forget from the push-resolution failure path. The recovery
// owns its single-flight guard and only starts a walk after both halves of the
// old-id -> canonical-id proof have landed.
export function considerIdRotationRecovery(track: {
  id?: string | null;
  title?: string | null;
  artist?: string | null;
}): Promise<RotationRecoveryResult> {
  return idRotationRecovery.inspect(track);
}

// Buffer is capped at 100 in-process; admin surfaces only get this tail.
const TAGGER_LOG_TAIL = 30;

// Single snapshot source so GET /settings and GET /library/tagger can't drift.
export function taggerView(): TaggerState & { heldRows: number; switchPending: boolean; switchAwaitingScan: boolean } {
  // heldRows: library rows the last complete walk kept but did not see, out of
  // the pick paths until a walk sees them or the operator confirms the removal
  // (music/held-rows.ts). Read from the file, so it outlives a restart.
  // switchPending: a music-source switch whose carry-across walk has not
  // finished yet (the marker file), so the Music source page can show the
  // re-link in progress rather than only a toast.
  return {
    ...tagger,
    lastLog: tagger.lastLog.slice(-TAGGER_LOG_TAIL),
    heldRows: heldIds().size,
    switchPending: pendingSourceSwitch() !== null,
    // The re-link is waiting for the new source to finish scanning (awaitScanThenReconcile).
    switchAwaitingScan: scanWait !== null,
  };
}

function stripLogPrefix(s: string): string {
  return s.replace(/^\[(tag|analyze|stats|scheduler|error)\]\s*/, '');
}

// Prefer the last structured 'error' event; else the last raw line that reads like
// one. The keyword fallback never scans event text (song titles false-positive).
function lastErrorText(): string | null {
  for (let i = tagger.lastLog.length - 1; i >= 0; i--) {
    const e = tagger.lastLog[i];
    if (typeof e === 'object' && e.kind === 'error') return e.text;
  }
  for (let i = tagger.lastLog.length - 1; i >= 0; i--) {
    const e = tagger.lastLog[i];
    if (
      typeof e === 'string' &&
      /(fail(ed)?|error|unreachable|preflight)/i.test(e) &&
      !/fail=0|0 failed/i.test(e)
    ) {
      return stripLogPrefix(e);
    }
  }
  return null;
}

// Live handle for stopTagger() — cleared on the exit handler.
let activeChild: ChildProcess | null = null;

// applyPendingRotation serializes boot, sentinel and exit attempts itself.
// Failed/deferred state writes must hold the post-tag playlist sync.
async function applyRotationNow(): Promise<boolean> {
  try {
    return (await applyPendingRotation()).complete;
  } catch (err: any) {
    queue.log('error', `id-rotation state migration failed (will retry): ${err?.message || err}`);
    return false;
  }
}

// How a run ended, for a caller that started it and wants to know (the
// scheduled run, broadcast/tag-schedule.ts). Called once, after the slot is
// free; `holds` is what the run held back for the operator, in its words.
export type TaggerRunEnd = TaggerLastRun & { holds: string[]; runLogId: string | null };
type OnExit = (end: TaggerRunEnd) => void;

// How long a run's end waits for 'close' after 'exit' before it is reported
// with the output it has. 'close' comes once every pipe has drained, which is
// normally milliseconds; a grandchild still holding a pipe open must not keep
// the caller waiting for ever.
const RUN_END_CLOSE_GRACE_MS = 60_000;

/**
 * One run's end, reported once to `onExit`. A hold is read from the child's
 * stdout, and 'exit' can fire while its last lines are still in the pipe, so
 * an exit is reported on 'close', when every line is in; a spawn that failed
 * has no output coming and is reported at once. The holds are this run's own,
 * not `tagger.holds`, which the next run resets as soon as 'exit' frees the
 * slot.
 */
export function createRunEndReporter(
  onExit: OnExit | undefined,
  runLogId: string | null,
  logError: (message: string) => void,
  closeGraceMs = RUN_END_CLOSE_GRACE_MS,
) {
  const holds: string[] = [];
  let exited: TaggerLastRun | null = null;
  let reported = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const report = (last: TaggerLastRun) => {
    if (reported) return;
    reported = true;
    if (timer) clearTimeout(timer);
    if (!onExit) return;
    try {
      onExit({ ...last, holds: [...holds], runLogId });
    } catch (err: any) {
      logError(`exit callback failed: ${err?.message || err}`);
    }
  };
  return {
    hold(text: string) { holds.push(text); },
    /** The spawn failed ('error' with no process): nothing more is coming. */
    failed(last: TaggerLastRun) { report(last); },
    /** 'exit': the slot is free, but output may still be in the pipes. */
    exited(last: TaggerLastRun) {
      if (reported || exited) return;
      exited = last;
      if (onExit) {
        timer = setTimeout(() => report(last), closeGraceMs);
        timer.unref?.();
      }
    },
    /** 'close': every line of output is in. */
    closed() { if (exited) report(exited); },
  };
}

// The operator's answer to a replaced-file hold (music/replaced-file-policy.ts),
// for the two runs that walk. The admin UI sends neither: both are API-only.
// `true` answers every candidate, 'size' or 'time' names a signal (#2549,
// schemas/replaced-answer.ts), forwarded as `--confirm-replaced=size` and so on.
type ReplacedAnswer = { confirmReplaced?: ReplacedAnswerValue; acceptReplaced?: ReplacedAnswerValue; confirmPrune?: boolean };

function replacedFlag(flag: string, value: ReplacedAnswerValue | undefined): string[] {
  if (value === true) return [flag];
  return value === 'size' || value === 'time' ? [`${flag}=${value}`] : [];
}

function replacedFlags({ confirmReplaced, acceptReplaced, confirmPrune }: ReplacedAnswer): string[] {
  return [
    ...replacedFlag('--confirm-replaced', confirmReplaced),
    ...replacedFlag('--accept-replaced', acceptReplaced),
    // The operator's answer to a held mass removal (music/prune-policy.ts).
    ...(confirmPrune ? ['--confirm-prune'] : []),
  ];
}

// Spawn the tagger as a detached-from-our-event-loop child process. Caller is
// responsible for rejecting the request if `tagger.running` is already true.
// The re-* flags map straight to music/tag-library.ts: `reseed` drops + rebuilds
// track_vectors and re-embeds from scratch (embedding-model-swap recovery),
// `reEnrich` re-fetches Last.fm tags + lyrics, `reAnalyze` redoes acoustic
// bpm/key, `upgrade` re-LLM-tags rows whose prompt/model is stale (with
// `upgradeBlind`, only the rows tagged blind and measured since, #2281). A "full
// re-scan" from the admin UI is reseed + reEnrich + reAnalyze together.
export function startTagger(
  opts: {
    limit?: number;
    reseed?: boolean;
    reEnrich?: boolean;
    reAnalyze?: boolean;
    reLanguage?: boolean;
    upgrade?: boolean;
    // Narrows `upgrade` to blind rows (--upgrade-blind); ignored without it.
    upgradeBlind?: boolean;
    // "Re-embed, then continue tagging". Only honoured when reseed is the sole re-* pass.
    thenTag?: boolean;
    // Step toggles: undefined = run the step; false emits the skip flag.
    reconcile?: boolean;
    enrich?: boolean;
    tagMoods?: boolean;
    tagLanguages?: boolean;
    analyze?: boolean;
    // Per-run Demucs override; undefined defers to the setting.
    vocal?: boolean;
    // With Discogs tags on, the enrich step looks up every track still
    // without a Discogs answer (--discogs-backfill), not only the new ones.
    // Meaningless without the enrich step, so it is dropped with it.
    discogsBackfill?: boolean;
    onExit?: OnExit;
  } & ReplacedAnswer = {},
) {
  const {
    limit, reseed, reEnrich, reAnalyze, upgrade, upgradeBlind, thenTag, reconcile, enrich, tagMoods, analyze, vocal,
    discogsBackfill, reLanguage, tagLanguages,
  } = opts;
  const args = ['src/music/tag-library.ts'];
  if (Number.isFinite(limit) && (limit as number) > 0) args.push('--limit', String(limit));
  if (reseed) args.push('--reseed');
  if (reEnrich) args.push('--re-enrich');
  if (reAnalyze) args.push('--re-analyze');
  if (reLanguage) args.push('--re-language');
  if (upgrade) args.push('--upgrade');
  if (upgrade && upgradeBlind === true) args.push('--upgrade-blind');
  // Any re-* pass adds --rescan, which scopes every pass to already-done tracks and
  // suppresses forward discovery. Exception: a reseed-only "then tag" chain drops
  // --rescan so the forward pass also tags the untagged remainder. Any other re-*
  // flag keeps --rescan scoping and ignores thenTag.
  const reseedOnly = !!reseed && !reEnrich && !reAnalyze && !reLanguage && !upgrade;
  const chainTag = reseedOnly && thenTag === true;
  const rescan = !!(reseed || reEnrich || reAnalyze || reLanguage || upgrade) && !chainTag;
  if (rescan) args.push('--rescan');
  // Only an explicit `false` skips; undefined keeps the phase on.
  if (enrich === false) args.push('--skip-enrich');
  if (tagMoods === false) args.push('--skip-tag');
  if (tagLanguages === false) args.push('--skip-language');
  if (analyze === false) args.push('--skip-analyze');
  if (reconcile === false) args.push('--no-prune');
  if (analyze !== false && vocal === true) args.push('--vocal');
  if (analyze !== false && vocal === false) args.push('--no-vocal');
  const backfill = discogsBackfill === true && enrich !== false;
  if (backfill) args.push('--discogs-backfill');
  const replaced = replacedFlags(opts);
  args.push(...replaced);

  const detail = [
    Number.isFinite(limit) && (limit as number) > 0 ? `limit=${limit}` : null,
    rescan ? 'rescan' : null,
    chainTag ? 'then-tag' : null,
    reseed ? 'reseed' : null,
    reEnrich ? 're-enrich' : null,
    reAnalyze ? 're-analyze' : null,
    reLanguage ? 're-language' : null,
    upgrade ? 'upgrade' : null,
    upgrade && upgradeBlind === true ? 'upgrade-blind' : null,
    enrich === false ? 'skip-enrich' : null,
    tagMoods === false ? 'skip-tag' : null,
    tagLanguages === false ? 'skip-language' : null,
    analyze === false ? 'skip-analyze' : null,
    reconcile === false ? 'no-prune' : null,
    analyze !== false && vocal === true ? 'vocal' : null,
    analyze !== false && vocal === false ? 'no-vocal' : null,
    backfill ? 'discogs-backfill' : null,
    ...replaced,
  ]
    .filter(Boolean)
    .join(', ');
  spawnChild('tag', args, detail, { onExit: opts.onExit });
}

// Standalone analysis pass (bpm/key/intro + CLAP audio embeddings). `audio` and
// `vocal` force backfill scopes that re-target rows missing an audio vector /
// vocal_ranges_json. Same single-flight slot; caller rejects when tagger.running.
export function startAnalyzer(opts: { limit?: number; audio?: boolean; vocal?: boolean; wholeFile?: boolean } = {}) {
  const { limit, audio, vocal, wholeFile } = opts;
  const args = ['src/music/analyze-library.ts'];
  if (Number.isFinite(limit) && (limit as number) > 0) args.push('--limit', String(limit));
  if (audio) args.push('--audio');
  if (vocal) args.push('--vocal');
  // The whole-file backfill for this run even when the lane is off
  // (music/whole-file-switch.ts): the first analysis after setup (setup/first-analysis.ts).
  if (wholeFile) args.push('--whole-file');
  const detail = [
    Number.isFinite(limit) && (limit as number) > 0 ? `limit=${limit}` : null,
    audio ? 'audio' : null,
    vocal ? 'vocal' : null,
    wholeFile ? 'whole-file' : null,
  ]
    .filter(Boolean)
    .join(', ');
  spawnChild('analyze', args, detail);
}

// Walk Navidrome and prune library rows it no longer contains. No embeddings, no
// LLM. The walk stamps era verdicts (#1418) and chains the incremental MusicBrainz
// original-year backfill. Same single-flight slot; caller rejects when running.
export function startReconcile(opts: { automaticIdRotation?: RotatedIdEvidence; onExit?: OnExit } & ReplacedAnswer = {}) {
  const replaced = replacedFlags(opts);
  spawnChild(
    'reconcile',
    ['src/music/tag-library.ts', '--reconcile-only', ...replaced],
    opts.automaticIdRotation ? 'automatic Navidrome ID-rotation recovery' : replaced.join(', '),
    opts,
  );
}

// The daily original-year lookups (broadcast/year-job.ts): a few minutes, no
// walk and no analyzer. Same single-flight slot; caller rejects when running.
export function startYearLookups(opts: { onExit?: OnExit } = {}) {
  spawnChild('years', ['src/music/year-lookups.ts'], '', opts);
}

// The booth line for track blocks a source switch could not place.
export function switchBlocksMessage(r: SwitchBlocksReport): string {
  const named = r.tracks.map((t) => [t.name, t.artist].filter(Boolean).join(' — ')).filter(Boolean);
  const more = r.count > named.length ? ` and ${r.count - named.length} more` : '';
  return `Music source switch: ${r.count} blocked track${r.count === 1 ? ' was' : 's were'} not found on the new source` +
    (named.length ? ` (${named.join('; ')}${more})` : '') +
    ' — if they are there under different names, block them again';
}

// A music-source switch saved while a run was going (#692) answered "pending":
// that run walked the library it loaded at start, so its own adoption leaves
// the marker alone. Carry the library across now that the slot is free.
function resumeSourceSwitch(startedAt: string, outcome: TaggerLastRun['outcome']): void {
  const next = afterMaintenanceRun(pendingSourceSwitch(), { startedAt, outcome });
  if (next === 'await-scan') {
    awaitScanThenReconcile();
  } else if (next === 'stopped') {
    queue.log('scheduler', 'The music source changed during the stopped run — run Reconcile to re-link the library');
  } else if (next === 'reconcile' && !tagger.running) {
    // A run started meanwhile began after the switch, so its walk carries it.
    queue.log('scheduler', 'The music source changed during the last run — re-linking the library now');
    startReconcile();
  }
}

function spawnChild(
  mode: TaggerMode,
  args: string[],
  detail: string,
  opts: { automaticIdRotation?: RotatedIdEvidence; onExit?: OnExit } = {},
) {
  const label = modeLabel(mode);
  // detached:true makes the child a process-GROUP leader so stopTagger can signal the
  // whole tree (npx → npm → sh → node tsx); child.pid alone is just the npx wrapper and
  // killing it orphans the real worker. Keep the stdio pipes and never unref().
  // MANAGED_ENV tells the CLI we own the pidfile written below.
  const child = spawn('npx', ['tsx', ...args], {
    cwd: '/app',
    detached: true,
    env: { ...process.env, [MANAGED_ENV]: '1' },
  });
  activeChild = child;
  const startedAt = new Date().toISOString();
  // Tag and reconcile runs walk the whole catalogue: until one ends cleanly the
  // table may be part-walked (music/library-walk.ts).
  const walks = mode === 'tag' || mode === 'reconcile';
  if (walks) recordWalk(mode, 'running');
  tagger.running = true;
  tagger.startedAt = startedAt;
  tagger.pid = child.pid ?? null;
  tagger.lastLog = [];
  tagger.mode = mode;
  tagger.progress = null;
  tagger.holds = [];
  tagger.replacedHold = null;
  // One log and one file per run; openRunLog owns the id, retention and the
  // refused-file fallback. The previous id is passed so a run started in the
  // same second never shares it. The previous log is left open: 'exit' (which
  // frees the slot) can come before its child's last output has drained, and
  // its own 'close' handler below closes it once that output is in the file.
  runLog = openRunLog(RUN_LOG_DIR, new Date(startedAt), mode, runLog?.runId ?? null);
  tagger.runLogId = runLog.runId;
  const thisRunLog = runLog;

  // One report per run, on 'close' (createRunEndReporter says why).
  const runEnd = createRunEndReporter(
    opts.onExit,
    thisRunLog.runId,
    (message) => queue.log('error', `${label} ${message}`),
  );

  let catalogueReady = false;
  let earlyRefresh: Promise<boolean> | null = null;
  const invalidatePools = async () => {
    clearPoolCache();
    clearPlaylistCache();
    // Playlist rules have their own pre-resolved member sets, also containing
    // song IDs. Refresh them before the fallback's absolute blocklist checks.
    await blocklist.refreshPlaylistMembers();
  };
  const refreshAutoPlaylist = async () => {
    const scheduler = await import('./scheduler.js');
    await scheduler.refreshAutoPlaylist();
  };
  const logError = (message: string) => queue.log('error', message);
  const refreshAfterCatalogue = async (): Promise<boolean> => refreshTaggerFallback({
    rotationSettled: await applyRotationNow(), invalidatePools, refreshAutoPlaylist, logError,
  });

  // A never-counted library nulls every panel percentage for the whole run. Guarded
  // on hasCount() so it fires at most once per install, not on every run.
  if (mode !== 'years' && !coverage.hasCount()) coverage.refresh().catch(() => {});

  // Cross-restart lock: pid is the detached leader, so recoverFromRestart can
  // SIGTERM the whole group.
  if (child.pid) writePidfile({ pid: child.pid, mode, startedAt, args });

  // Per-stream line buffering: a `data` chunk can end mid-line, so each stream keeps
  // its own remainder. [progress] and [event] sentinels are kept out of the raw log.
  const makeCapture = () => {
    let remainder = '';
    return (chunk: Buffer) => {
      remainder += chunk.toString();
      const lines = remainder.split('\n');
      remainder = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith(PROGRESS_PREFIX)) {
          try {
            tagger.progress = JSON.parse(line.slice(PROGRESS_PREFIX.length)) as TaggerProgress;
          } catch { /* malformed sentinel — drop */ }
          continue;
        }
        if (line.startsWith(ROTATION_PREFIX)) {
          try {
            const rot = JSON.parse(line.slice(ROTATION_PREFIX.length)) as TaggerRotation;
            queue.log('scheduler', `id-rotation: re-linked ${rot.adopted} track id(s) — migrating state files`);
            void applyRotationNow();
          } catch { /* malformed sentinel — drop; the exit handler retries */ }
          continue;
        }
        if (line.startsWith(SWITCH_BLOCKS_PREFIX)) {
          try {
            const text = switchBlocksMessage(JSON.parse(line.slice(SWITCH_BLOCKS_PREFIX.length)) as SwitchBlocksReport);
            queue.log('scheduler', text);
            tagger.lastLog.push({ kind: 'warning', text, at: new Date().toISOString() });
          } catch { /* malformed sentinel — drop */ }
          continue;
        }
        if (line.startsWith(CATALOGUE_PREFIX)) {
          try {
            const { walked } = JSON.parse(line.slice(CATALOGUE_PREFIX.length));
            if (Number.isSafeInteger(walked) && walked > 0 && !catalogueReady) {
              catalogueReady = true;
              // The child may now spend hours enriching. Repair the air path
              // as soon as its complete walk and durable migration allow it.
              earlyRefresh = refreshAfterCatalogue().catch((err: unknown) => {
                logError(`catalogue fallback recovery failed: ${err instanceof Error ? err.message : String(err)}`);
                return false;
              });
            }
          } catch { /* malformed sentinel — exit retries */ }
          continue;
        }
        if (line.startsWith(EVENT_PREFIX)) {
          try {
            const ev = JSON.parse(line.slice(EVENT_PREFIX.length)) as TaggerEvent;
            // makeEventLogger prints a terse echo just before this sentinel on the
            // same stream; drop it so the drawer has no duplicate line.
            const last = tagger.lastLog[tagger.lastLog.length - 1];
            if (typeof last === 'string' && stripLogPrefix(last) === ev.text) tagger.lastLog.pop();
            tagger.lastLog.push({ kind: ev.kind, text: ev.text, at: ev.at });
            if (ev.hold) {
              tagger.holds.push(ev.text);
              if (ev.replaced) tagger.replacedHold = { bySize: ev.replaced.bySize, byChangeTime: ev.replaced.byChangeTime };
              runEnd.hold(ev.text);
            }
            thisRunLog.event(ev, (raw) => stripLogPrefix(raw) === ev.text);
          } catch { /* malformed sentinel — drop */ }
          continue;
        }
        tagger.lastLog.push(line);
        thisRunLog.raw(line);
      }
      if (tagger.lastLog.length > 100) tagger.lastLog = tagger.lastLog.slice(-100);
    };
  };
  child.stdout.on('data', makeCapture());
  child.stderr.on('data', makeCapture());
  // An unhandled ChildProcess 'error' is thrown and would take the controller down,
  // so a failed spawn is reported like a non-zero exit instead. 'error' can also fire
  // after a successful spawn, where 'exit' owns the bookkeeping — hence the guard.
  child.on('error', (err) => {
    if (activeChild !== child) return;
    if (opts.automaticIdRotation) idRotationRecovery.automaticReconcileFailed();
    tagger.running = false;
    activeChild = null;
    clearPidfile();
    tagger.lastLog.push(`[error] ${err.message}`);
    thisRunLog.raw(`[error] ${err.message}`);
    thisRunLog.close();
    if (walks) recordWalk(mode, 'failed');
    tagger.lastRun = {
      mode,
      outcome: 'failed',
      exitCode: null,
      signal: null,
      error: err.message,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
    queue.log('error', `${label} could not start: ${err.message}`);
    runEnd.failed(tagger.lastRun);
  });
  // The run log closes on 'close', not 'exit': 'exit' can fire while the
  // child's last output is still in the pipes, and the file must hold it.
  child.on('close', (code, signal) => {
    thisRunLog.raw(`[exit ${signal || code}]`);
    thisRunLog.close();
    runEnd.closed();
  });
  child.on('exit', (code, signal) => {
    tagger.running = false;
    if (activeChild === child) activeChild = null;
    clearPidfile();
    tagger.lastLog.push(`[exit ${signal || code}]`);
    // Signal (incl. Stop / restart-kill) → 'stopped'; exit 0 → 'ok'; else 'failed'.
    const outcome: TaggerLastRun['outcome'] = signal ? 'stopped' : code === 0 ? 'ok' : 'failed';
    if (opts.automaticIdRotation && outcome !== 'ok') idRotationRecovery.automaticReconcileFailed();
    if (walks) recordWalk(mode, outcome);
    tagger.lastRun = {
      mode,
      outcome,
      exitCode: code,
      signal: signal ?? null,
      error: outcome === 'failed' ? lastErrorText() : null,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
    // Original years move no count, id or mood, so none of the walks below
    // follow them. The pools that filter by era are rebuilt; a playlist with an
    // era rule follows at the next tag run's sync.
    if (mode === 'years') {
      clearPoolCache();
      queue.log('scheduler', `${label} finished (${signal ? `signal ${signal}` : `exit ${code}`})`);
      resumeSourceSwitch(startedAt, outcome);
      runEnd.exited(tagger.lastRun);
      return;
    }
    // The run just walked the catalogue, and nothing else recounts unattended
    // (#1570), so this is the one moment the total can refresh unasked.
    coverage.refresh().catch(() => {});
    // The run walked, pruned and analysed: the Beat Grids figure moved too.
    requestBeatGridCoverageRefresh({ now: true });
    // Apply even after Stop/failure: adoption may already have committed.
    // Recipes must be migrated before sync can classify a playlist as missing.
    // Await an early build before the exit fallback; otherwise an older build
    // could finish after the newer one and overwrite it with a stale snapshot.
    Promise.resolve(earlyRefresh)
      .then(async (fallbackRefreshed) => {
        const settled = await applyRotationNow();
        if (!settled) {
          queue.log('error', 'playlist sync skipped — id-rotation state migration is still pending');
          if (opts.automaticIdRotation && outcome === 'ok') idRotationRecovery.automaticReconcileFailed();
          return;
        }
        // The walk may have pruned a hearted song's old id: move the heart to
        // the same song under its new one (music/heart-follow.ts), which stands
        // down unless the last walk finished cleanly. Not awaited, as at boot:
        // its Navidrome lookups must not hold the fallback refresh and the
        // playlist sync below behind a timeout. It runs one pass at a time.
        void followMovedHearts().catch((err: unknown) =>
          queue.log('error', `following moved hearts failed (will retry): ${err instanceof Error ? err.message : String(err)}`));
        const fallbackRestored = await runTaggerFollowups({
          mode,
          outcome,
          rotationSettled: settled,
          // A full tag run changes moods after its early rebuild, so it still
          // needs the normal final rebuild. Reconcile adds no later pool data.
          fallbackRefreshed: mode === 'reconcile' && fallbackRefreshed === true,
          settlePlaylists: async () => {
            const { relinked, missing } = await settleStationPlaylists(startedAt);
            if (relinked || missing) queue.log('info', `station playlists: ${relinked} track(s) re-linked, ${missing} not in the library`);
          },
          syncPlaylists: syncAllAfterTag,
          invalidatePools,
          refreshAutoPlaylist,
          logError,
        });
        if (opts.automaticIdRotation && outcome === 'ok') {
          await library.load();
          const { storedId, canonicalId } = opts.automaticIdRotation;
          // Exit zero can mean a transient empty/no-op walk. Suppress future
          // probes only when this run actually repaired the confirmed track.
          if (!catalogueReady || !fallbackRestored || libraryDb.getTrack(storedId) || !libraryDb.getTrack(canonicalId)) {
            idRotationRecovery.automaticReconcileFailed();
          }
        }
      })
      .catch(() => {
        if (opts.automaticIdRotation && outcome === 'ok') idRotationRecovery.automaticReconcileFailed();
      })
      .finally(() => resumeSourceSwitch(startedAt, outcome));
    queue.log('scheduler', `${label} finished (${signal ? `signal ${signal}` : `exit ${code}`})`);
    runEnd.exited(tagger.lastRun);
  });
  queue.log('scheduler', `${label} started${detail ? ` (${detail})` : ''}`);
}

// The walk after a switch found the new source still scanning (a server set
// up minutes ago lists every file at once and reads their tags over the next
// while), carried what already matched and kept the switch open. Re-walk once
// the scan is over, so the rest of the library is matched on real tags.
// Polled, because nothing tells the controller when a backend's scan ends.
const SWITCH_SCAN_POLL_MS = 60_000;
const SWITCH_SCAN_GIVE_UP_MS = 6 * 60 * 60_000;
let scanWait: { timer: NodeJS.Timeout; since: number } | null = null;

function awaitScanThenReconcile(pollMs = SWITCH_SCAN_POLL_MS, since = Date.now()): void {
  if (scanWait) return;
  const tick = async () => {
    scanWait = null;
    if (!pendingSourceSwitch() || tagger.running) return; // done meanwhile, or a run whose exit decides
    const scanning = await subsonic.getScanStatus().catch(() => null);
    if (scanning === true) {
      if (Date.now() - since > SWITCH_SCAN_GIVE_UP_MS) {
        queue.log('scheduler', 'The music source is still scanning after six hours — run Reconcile once it finishes to re-link the library');
        return;
      }
      scanWait = { timer: setTimeout(() => void tick(), pollMs), since };
      scanWait.timer.unref();
      return;
    }
    queue.log('scheduler', 'The music source finished scanning — re-linking the library now');
    startReconcile();
  };
  queue.log('scheduler', 'The music source is still scanning — the library is re-linked once the scan finishes');
  scanWait = { timer: setTimeout(() => void tick(), pollMs), since };
  scanWait.timer.unref();
}

// A switch marker still pending at boot is a carry-across walk that never ran
// to the end: saved while a run held the slot and the controller restarted
// before that run's exit could resume it, or the walk itself was cut off by
// the restart (recoverFromRestart reports it as stopped, which the exit path
// rightly does not follow). Either way the library is still on the old ids,
// and picks and analysis are working from rows the source does not serve.
// So boot owes it one reconcile, once the restart's own cleanup has settled.
const BOOT_SWITCH_RESUME_DELAY_MS = 20_000;

export function resumeSourceSwitchAtBoot(delayMs = BOOT_SWITCH_RESUME_DELAY_MS): void {
  if (!pendingSourceSwitch()) return;
  setTimeout(() => {
    if (!pendingSourceSwitch() || tagger.running) return; // done meanwhile, or a run that will resume it
    queue.log('scheduler', 'The music source changed before the last restart — re-linking the library now');
    startReconcile();
  }, delayMs).unref();
}

// Called once from server.ts startup. A pidfile naming a live process group is a
// detached run that outlived a controller restart; terminate it so the next Start
// can't create a second writer on the library DB. A stale pidfile is cleared.
export function recoverFromRestart(): void {
  const info = readPidfile();
  if (!info) return;
  if (!isPidAlive(info.pid)) {
    clearPidfile();
    return;
  }
  const { pid } = info;
  // Negative pid → the whole group. Timer is unref'd so it never holds the loop open.
  try { process.kill(-pid, 'SIGTERM'); }
  catch { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
  setTimeout(() => {
    if (isPidAlive(pid)) {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  }, 5000).unref();
  const mode = (info.mode === 'analyze' || info.mode === 'reconcile' || info.mode === 'years' ? info.mode : 'tag') as TaggerMode;
  tagger.lastRun = {
    mode,
    outcome: 'stopped',
    exitCode: null,
    signal: 'SIGTERM',
    error: 'Interrupted by a controller restart — the previous run was terminated.',
    startedAt: info.startedAt,
    finishedAt: new Date().toISOString(),
  };
  clearPidfile();
  queue.log('scheduler', `previous ${modeLabel(mode)} run (pid ${pid}) terminated after a controller restart`);
}

const MODE_LABEL: Record<TaggerMode, string> = {
  tag: 'tagger', analyze: 'analyzer', reconcile: 'reconcile', years: 'original-year lookups',
};
function modeLabel(mode: TaggerMode): string {
  return MODE_LABEL[mode];
}

// Signals the child; the exit handler above clears `tagger.running`.
export function stopTagger(): { stopped: boolean } {
  if (!activeChild || !tagger.running) return { stopped: false };
  const pid = activeChild.pid;
  try {
    if (pid) {
      // Negative PID → the whole group, so the node/tsx worker dies and not just the
      // npx wrapper. Fall back to the lone process if the group send fails.
      try { process.kill(-pid, 'SIGTERM'); }
      catch { activeChild.kill('SIGTERM'); }
      // The npm/sh wrappers and tsx loader don't always forward SIGTERM.
      setTimeout(() => {
        if (tagger.running) {
          try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
        }
      }, 5000);
    } else {
      activeChild.kill('SIGTERM');
    }
    queue.log('scheduler', 'tagger stop requested (SIGTERM → process group)');
    return { stopped: true };
  } catch (err: any) {
    queue.log('error', `tagger stop failed: ${err.message}`);
    return { stopped: false };
  }
}
