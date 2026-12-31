import { recoverSkillNotebooks } from './skills/notebook.js';
import { showPreparation } from './broadcast/show-preparation.js';
import { flushPendingState } from './state-flush.js';
// Controller HTTP API — thin entry point: wires middleware, mounts routes/ and
// starts the background services.
import express from 'express';
import { config, STATE_DIR } from './config.js';
import { envIssues } from './util/env.js';
import * as settings from './settings.js';
import { logCompatDetection } from './routes/settings/core.js';
import * as blocklist from './music/blocklist.js';
import * as jingles from './broadcast/jingles.js';
import * as sfx from './broadcast/sfx.js';
import * as beds from './broadcast/beds.js';
import { queue } from './broadcast/queue.js';
import * as session from './broadcast/session.js';
import * as remoteTts from './audio/remoteTts.js';
import * as kokoro from './audio/kokoro.js';
import { hostedMaxBitrate, isHosted } from './setup/hosted.js';
import * as chatterbox from './audio/chatterbox.js';
import * as pocketTts from './audio/pocketTts.js';
import { getFullContext } from './context.js';
import { loadCuriosityLedger } from './skills/curiosity.js';
import { startScheduler, flushPendingAutoPlaylist, refreshAutoPlaylist } from './broadcast/scheduler.js';
import { initJingleShowList, startJingleShowSync } from './broadcast/jingle-show-sync.js';
import { showKeyAt } from './broadcast/show-boundary.js';
import { resumeIntoAnotherShow } from './broadcast/resume-show.js';
import { autoPlaylistReady, skipTrack, streamState } from './broadcast/liquidsoap-control.js';
import * as geminiTts from './audio/gemini.js';
import * as geminiLibrary from './audio/gemini-library.js';
import { startListenerMonitor } from './broadcast/listeners.js';
import { startStreamIdleMonitor } from './broadcast/stream-idle.js';
import { startAudienceMonitor } from './broadcast/audience.js';
import * as likes from './broadcast/likes.js';
import { configureHttp, httpErrorHandler } from './middleware/http.js';
import { createStartupGate } from './middleware/startup.js';
import { assertAdminConfigured } from './middleware/auth.js';
import { router as publicRoutes } from './routes/public.js';
import { router as authRoutes } from './routes/auth.js';
import { router as alexaRoutes } from './routes/alexa.js';
import { reconcileRequestLedgerAtBoot, router as requestRoutes } from './routes/request.js';
import { router as settingsRoutes } from './routes/settings.js';
import { router as jingleRoutes } from './routes/jingles.js';
import { router as sfxRoutes } from './routes/sfx.js';
import { router as voiceRoutes } from './routes/voices.js';
import { router as bedsRoutes } from './routes/beds.js';
import { router as debugRoutes } from './routes/debug.js';
import { router as statsRoutes } from './routes/stats.js';
import { router as djRoutes } from './routes/dj.js';
import { router as libraryRoutes } from './routes/library.js';
import { router as playlistsRoutes } from './routes/playlists.js';
import { router as onboardingRoutes } from './routes/onboarding.js';
import { router as archivesRoutes } from './routes/archives.js';
import { router as listenersRoutes } from './routes/listeners.js';
import { router as webhooksRoutes } from './routes/webhooks.js';
import { router as scrobbleRoutes } from './routes/scrobble.js';
import { router as likesRoutes } from './routes/likes.js';
import { router as lyricsRoutes } from './routes/lyrics.js';
import { router as nowPlayingPeaksRoutes } from './routes/now-playing-peaks.js';
import { router as personasRoutes } from './routes/personas.js';
import { router as showsRoutes } from './routes/shows.js';
import { router as steerRoutes } from './routes/steer.js';
import { router as nextTracksRoutes } from './routes/next-tracks.js';
import { router as dashLayoutRoutes } from './routes/dash-layout.js';
import { router as communityRoutes } from './routes/community.js';
import { router as backupRoutes } from './routes/backup.js';
import { router as stemsRoutes } from './routes/stems.js';
import { router as stemCacheRoutes } from './routes/stem-cache.js';
import { router as stationsRoutes } from './routes/stations.js';
import { router as audienceRoutes } from './routes/audience.js';
import { router as systemRoutes } from './routes/system.js';
import { router as generateRoutes } from './routes/generate.js';
import { router as doctorRoutes } from './routes/doctor.js';
import { router as connectRoutes } from './routes/connect.js';
import { router as mcpRoutes } from './routes/mcp.js';
import { router as nowPlayingFileRoutes } from './routes/now-playing-file.js';
import { router as accessRoutes } from './routes/access.js';
import { attachMicSocket, router as micRoutes } from './routes/mic.js';
import { router as mixingDeskRoutes } from './routes/mixing-desk.js';
import { loadSecretsIntoEnv } from './setup/secrets.js';
import { loadNavidromeConfig, loadSetupConfig } from './setup/config.js';
import { readSelection, writeRouterConfig } from './setup/music-source.js';
import { getSetupStatus } from './setup/firstRun.js';
import * as library from './music/library.js';
import { runPendingDbMaintenance } from './music/db-maintenance-state.js';
import { claimLibraryCreation } from './music/library-db/creator.js';

// The controller is the one process that creates library.db: on a new station, a
// station it boots into and after a reset. Every child, CLI and worker only opens
// the file it made (music/library-create-policy.ts).
claimLibraryCreation('controller');

// Fail fast in production if the admin gate isn't configured.
assertAdminConfigured();

// Log-don't-die: Node crashes the process on an unhandled rejection since v15,
// which under compose's restart policy is random 502s (#786). A stray rejection
// from a background poll must never take the API down.
process.on('unhandledRejection', (reason: any) => {
  console.error('[fatal-ish] unhandled promise rejection (continuing):', reason?.stack || reason);
});

// Graceful shutdown: fold the library DB's WAL back into library.db before the
// process dies, else the -wal sidecar survives every restart and only grows
// (#786). Synchronous work only.
let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal} — reaping TTS workers + closing library DB`);
  // Reap resident Python TTS workers so they don't outlive a bare-process
  // shutdown. Each guarded so a dead worker never blocks the rest of shutdown.
  for (const stopWorker of [kokoro.stop, chatterbox.stop, pocketTts.stop]) {
    try {
      stopWorker();
    } catch (err) {
      console.error('[shutdown] TTS worker stop failed:', err instanceof Error ? err.message : err);
    }
  }
  try {
    library.shutdown();
  } catch (err: any) {
    console.error('[shutdown] library close failed:', err.message);
  }
  flushPendingState();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// "Vacuum on next restart" (Settings → Backup → Database maintenance).
// Runs before anything opens the library for service, synchronously, and is
// never fatal: a refusal or a failure is recorded and logged, and the boot
// goes on with the database as it is (music/db-maintenance-state.ts).
const dbMaintenanceRun = runPendingDbMaintenance({ stateDir: STATE_DIR });

const app = express();

configureHttp(app);

// Keep health checks and every state consumer behind the same startup barrier.
// CORS preflight stays available while the controller initializes.
const startup = createStartupGate();
app.use(startup.middleware);

// configureHttp leaves the webhook body for the ASK adapter to parse and verify.
app.use(alexaRoutes);

// Routes. `requireAdmin` is applied per-route inside the admin modules.
app.use(publicRoutes);
app.use(authRoutes);
app.use(accessRoutes);
app.use(micRoutes);
app.use(requestRoutes);
app.use(settingsRoutes);
app.use(jingleRoutes);
app.use(sfxRoutes);
app.use(voiceRoutes);
app.use(bedsRoutes);
app.use(debugRoutes);
app.use(statsRoutes);
app.use(djRoutes);
app.use(libraryRoutes);
app.use(playlistsRoutes);
app.use(onboardingRoutes);
app.use(archivesRoutes);
app.use(listenersRoutes);
app.use(webhooksRoutes);
app.use(scrobbleRoutes);
app.use(likesRoutes);
app.use(lyricsRoutes);
app.use(nowPlayingPeaksRoutes);
app.use(personasRoutes);
app.use(showsRoutes);
app.use(steerRoutes);
app.use(nextTracksRoutes);
app.use(dashLayoutRoutes);
app.use(communityRoutes);
app.use(backupRoutes);
app.use(stemsRoutes);
app.use(stemCacheRoutes);
app.use(stationsRoutes);
app.use(audienceRoutes);
app.use(systemRoutes);
app.use(generateRoutes);
app.use(doctorRoutes);
app.use(connectRoutes);
app.use(mcpRoutes);
app.use(nowPlayingFileRoutes);
app.use(mixingDeskRoutes);
app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
app.use(httpErrorHandler);

// There is no manual skip — Liquidsoap controls pacing.

const httpServer = app.listen(config.server.port, async (err?: Error) => {
  if (err) {
    console.error('[startup] HTTP listen failed:', err.message);
    process.exit(1);
  }
  console.log(`SUB/WAVE controller on :${config.server.port}`);

  // Hosted mode reads its env on use (setup/hosted.ts), so read it once here:
  // a malformed SUBWAVE_HOSTED or SUBWAVE_MAX_BITRATE is then in envIssues for
  // the booth-log repeat below, and the plan is on record at boot.
  if (isHosted()) {
    const ceiling = hostedMaxBitrate();
    console.log(`[hosted] SUB/WAVE Cloud station${ceiling ? `; streams capped at ${ceiling} kbps` : ''}`);
  }

  // The boot's database maintenance run, if one was flagged, in the booth log.
  if (dbMaintenanceRun) {
    const r = dbMaintenanceRun;
    queue.log(r.ok ? 'scheduler' : 'warn', r.ok
      ? `[db-maintenance] boot run done: ${((r.beforeBytes ?? 0) / 1048576).toFixed(1)} MB → ${((r.afterBytes ?? 0) / 1048576).toFixed(1)} MB${r.rollbackCopy ? `; rollback copy ${r.rollbackCopy}` : ''}`
      : `[db-maintenance] boot run ${r.refused ? 'refused' : 'failed'}: ${r.error}; started on the database as it is`);
  }
  // Malformed env vars already fell back and warned on stdout; repeat them into
  // the booth log, which is the surface an operator actually reads.
  for (const issue of envIssues()) {
    queue.log('warn', `[env] ${issue.name}="${issue.value}" ${issue.problem} — using ${issue.usedInstead} instead`);
  }

  // Source state/secrets.env into process.env before anything touches the AI SDK.
  // Real env vars always win; this is the wizard's persistence layer.
  try {
    const { loaded, skipped, warnings } = await loadSecretsIntoEnv();
    if (loaded.length || skipped.length) {
      console.log(
        `[secrets] state/secrets.env: loaded=${loaded.length} skipped(env-already-set)=${skipped.length}`,
      );
    }
    // Both surfaces: a misread hand edit otherwise presents only as a provider
    // 401, which points nowhere near this file.
    for (const w of warnings) {
      console.warn(`[secrets] ${w}`);
      queue.log('warn', `[secrets] ${w}`);
    }
  } catch (err: any) {
    console.error('[secrets] load failed:', err.message);
  }

  // The music router's config.json — its credentials and this station's
  // source selection (#692). Written before the connection load below, which
  // reads the credentials back in router mode. The router idles in navidrome
  // mode, so on a default install this only provisions its credentials.
  try {
    await writeRouterConfig(readSelection(await loadSetupConfig()));
  } catch (err: any) {
    console.error('[music-source] router config write failed:', err.message);
  }

  // Load the active station connection using the shared precedence policy.
  try {
    await loadNavidromeConfig();
  } catch (err: any) {
    console.error('[setup-config] load failed:', err.message);
  }

  // Layer persisted settings over the static config defaults
  try {
    await settings.load();
    // Recommended defaults this upgrade turns on (settings/defaults-upgrade.ts),
    // saved once before the mixer files are checked. A failed save leaves them
    // on in memory and is tried again next boot; it never stops the boot.
    try {
      const upgraded = await settings.applyPendingDefaultsUpgrade();
      if (upgraded) {
        console.log(`[settings] ${upgraded}`);
        queue.log('scheduler', upgraded);
      }
    } catch (err) {
      console.warn(`[settings] could not save the recommended defaults: ${err instanceof Error ? err.message : String(err)}`);
    }
    const s = settings.get();
    const { rewroteMountFiles } = await settings.ensureLiquidsoapSettingsFile();
    // A ceiling change (or a hand edit) reached the mount files at boot; the
    // running mixer still has the old ones until it restarts.
    if (rewroteMountFiles.length) {
      const line = `[settings] stream mounts updated to match the saved settings${hostedMaxBitrate() ? ` and this station's ${hostedMaxBitrate()} kbps ceiling` : ''} (${rewroteMountFiles.join(', ')}); they take effect when the mixer next restarts`;
      console.log(line);
      queue.log('scheduler', line);
    }
    console.log(
      `[settings] loaded. jingleRatio=${s.jingleRatio} crossfadeDuration=${s.crossfadeDuration} location=${s.weather.locationName} onAir=${settings.resolveOnAirLocation(s)}`,
    );
    // The one upgrade that changes behaviour without being asked (#1687), so it
    // is said where the operator reads, every boot until a save records it.
    // Detect what an `auto` openai-compatible connection is talking to before
    // the first pick, and say what was found where the operator reads.
    void logCompatDetection();
    if (settings.migratedFromCandidatePool()) {
      queue.log('picker', 'Candidate Pool is retired: this station now selects tracks with Track Shortlist, its replacement. Review Settings → Music selection; saving any setting records the choice and retires this note.');
    }
  } catch (err) {
    console.error('[settings] load failed:', err.message);
  }

  // Must be in memory before the first auto-playlist build and queue push.
  // load() never throws (a corrupt file starts empty).
  await blocklist.load();

  // Warm the Gemini Extended Voice Library membership index OFF the boot path.
  // usableVoice() trusts the index rather than a structural guess, so a
  // controller that has never browsed the library would reject a persona's
  // library voice and fall back to the station voice — the station would sound
  // right until the first restart and wrong after it, which is the worst way to
  // fail. Deliberately not awaited: boot must not block on Google, and a
  // failure here just leaves the pre-existing graceful fallback in place.
  if (geminiTts.isAvailable()) {
    void geminiLibrary.prewarm().then(
      (n) => { if (n) console.log(`[tts] gemini voice library: ${n} names indexed`); },
      () => { /* never fatal — see above */ },
    );
  }

  // Recover journaled Navidrome ID adoption before the first queue build or
  // playlist sync. Works before library.load(); a failed/deferred apply leaves
  // its recovery map for the next tagger run or boot.
  try {
    const { applyPendingRotation } = await import('./music/id-rotation.js');
    await applyPendingRotation();
  } catch (err: any) {
    console.error('[id-rotation] boot apply failed (will retry next boot):', err.message);
  }

  // Hearts whose file came back under a new id (a re-import) follow it. Never
  // fatal: a miss leaves the heart where it was, for the next boot or tag run.
  // Not awaited: a planned move asks Navidrome first (music/heart-follow.ts), and
  // a server still starting must not hold the boot behind its timeout. Nothing
  // else in the boot depends on where a heart sits.
  void import('./music/heart-follow.js')
    .then(({ followMovedHearts }) => followMovedHearts())
    .catch((err: unknown) => {
      console.error('[likes] following moved hearts failed (will retry):', err instanceof Error ? err.message : err);
    });

  // Start the remote-TTS /health probe loop now that settings are loaded — its
  // URL lives in settings (not env), so it can't self-start at import time the
  // way the env-configured tts-heavy probe does. Best-effort; never fatal.
  try {
    remoteTts.start();
  } catch (err: any) {
    console.error('[remote] tts probe start failed:', err.message);
  }
  // The shared Kokoro server's probe (KOKORO_URL; no-op without it), so the
  // first DJ link already knows whether it can render there.
  try {
    kokoro.start();
  } catch (err: any) {
    console.error('[kokoro] shared server probe start failed:', err.message);
  }

  void import('./llm-pricing.js')
    .then(({ loadLlmPricing }) => loadLlmPricing(config.llmPricing))
    .catch((err: unknown) => {
      console.error('[llm-pricing] loading cached prices failed:', err instanceof Error ? err.message : err);
    });

  // Resume today's LLM token tally from the durable event log. Must run ONCE and
  // before any new model call records, or it double-counts.
  try {
    const { seedDailyUsageFromLog } = await import('./llm/log.js');
    const seeded = await seedDailyUsageFromLog();
    if (seeded > 0) console.log(`[budget] resumed today's LLM usage: ${seeded} tokens`);
  } catch (err: any) {
    console.error('[budget] seed failed:', err.message);
  }

  // Seed the shipped built-ins into state/skills/<kind>/ (idempotent, never
  // clobbers operator edits), then scan state/skills as the single load root.
  // Order matters only so the files exist when the scan happens. Never fatal.
  try {
    const { loadSkills } = await import('./skills/loader.js');
    const { seedBuiltinSkills } = await import('./skills/scaffold.js');
    await seedBuiltinSkills();
    const caps = await loadSkills();
    const seeded = caps.filter((c: any) => c.seeded);
    if (seeded.length) console.log(`[skills] ${seeded.length} built-in(s): ${seeded.map((c: any) => c.kind).join(', ')}`);
    const custom = caps.filter((c: any) => !c.seeded);
    if (custom.length) console.log(`[skills] ${custom.length} custom skill(s): ${custom.map((c: any) => c.kind).join(', ')}`);
  } catch (err: any) {
    console.error('[skills] load failed:', err.message);
  }

  // First-run banner for operators glancing at `docker compose logs`.
  try {
    const status = await getSetupStatus();
    if (status.needsSetup) {
      const site = process.env.SITE_URL || `http://localhost:${config.server.port}`;
      console.log('');
      console.log('==============================================================');
      console.log(`  SUB/WAVE needs setup — visit ${site}/onboarding to finish.`);
      console.log('==============================================================');
      console.log('');
    }
  } catch {}

  // Open or resume the DJ session before the watcher dispatches track changes —
  // the queue and scheduler append turns into it.
  try {
    await showPreparation.recover();
    const ctx = await getFullContext();
    const s = await session.recover(ctx);
    console.log(`[session] ${s.id} (${s.kind}/${s.key})`);
  } catch (err) {
    console.error('[session] init failed:', err.message);
  }

  // Before the watcher starts, so tracks already handed to Liquidsoap stay
  // tracked across a restart.
  let notebookSpeech: Awaited<ReturnType<typeof recoverSkillNotebooks>> = [];
  try { notebookSpeech = await recoverSkillNotebooks(); }
  catch (error) { console.error('[skills] notebook recovery failed:', (error as Error).message); }
  queue.recover();
  queue.restoreNotebookSpeech(notebookSpeech);

  // Resolve any interrupted Alexa replacement transaction against the restored
  // queue before opening the startup gate. A failure warns and closes only
  // Alexa admission; the journal is kept for the next boot.
  await reconcileRequestLedgerAtBoot();

  // Terminate a tagger/analyzer child orphaned by a restart: it is detached and
  // keeps running, so a second Start would double-write the library DB.
  try {
    const { recoverFromRestart, resumeSourceSwitchAtBoot } = await import('./broadcast/tagger.js');
    recoverFromRestart();
    // A music-source switch whose carry-across walk never finished (#692).
    resumeSourceSwitchAtBoot();
  } catch (err: any) {
    console.error('[tagger] restart recovery failed:', err.message);
  }

  // The first analysis after setup, still owed when the controller stopped
  // (setup/first-analysis.ts). After the orphan recovery above, so the slot it
  // reads is this process's own; not awaited, since a try can probe the analyzer.
  void import('./setup/first-analysis.js')
    .then(({ resumeFirstAnalysisAtBoot }) => resumeFirstAnalysisAtBoot())
    .catch((err: unknown) => {
      console.error('[first-analysis] boot resume failed:', err instanceof Error ? err.message : err);
    });

  // So a restart doesn't re-air the same "on this day" fact (#577).
  try {
    const n = loadCuriosityLedger();
    console.log(`[curiosity] ledger loaded: ${n} entries`);
  } catch (err: any) {
    console.error('[curiosity] ledger load failed:', err.message);
  }

  // One listener reading BEFORE the watcher can dispatch a pick: an unknown count
  // fails open, so a watcher beating the first poll buys a free agent pick on
  // every restart (#1256). Bounded internally, so never a boot hang.
  await startListenerMonitor();
  queue.startWatcher();
  // Open the library off the boot path, then stamp the seam read's BPM/key on
  // rows that lack it: recovered ones, and a play the watcher saw before the
  // library was open (#2584). Never fatal, never awaited.
  void library.load()
    .then(() => { queue.backfillLibraryMix(); })
    .catch((err: any) => console.warn('[queue] library-mix backfill skipped:', err?.message));
  // A controller-only restart while the station is off air: the mixer still is.
  // Before the idle monitor, whose live boot drops a stale pause stamp. Only a
  // mixer that says so is off air: an unreachable or booting one comes up on air.
  if (await streamState().catch(() => null) === 'off') queue.noteStreamStopped();
  await startStreamIdleMonitor(async ({ showChanged }) => {
    if (!showChanged) return flushPendingAutoPlaylist();
    await resumeIntoAnotherShow({
      snapshot: () => queue.snapshotProgramme(showKeyAt(Date.now())),
      rebuild: () => refreshAutoPlaylist({ automatic: true }),
      ready: autoPlaylistReady,
      drop: (stale, { skip }) => queue.dropProgrammeFromEarlierShow(stale, skip ? skipTrack : null),
      log: line => queue.log('scheduler', line),
    });
  }, {
    onPause: () => queue.noteIdlePauseStart(),
    onPauseEnd: (pausedMs) => queue.noteIdlePauseEnd(pausedMs),
    onLiveBoot: () => queue.clearStaleIdlePause(),
  });
  startAudienceMonitor().catch(err => console.error('[audience] init failed:', err.message));
  // Up front so the sync readers see data from the first pick.
  await likes.load().catch(err => console.error('[likes] init failed:', err.message));
  startScheduler();
  // The mixer's rotate draws from the on-air show's jingle list (#2367): set it
  // before the boot rewrite below, then follow every roll and settings change.
  initJingleShowList();
  startJingleShowSync({ log: line => queue.log('scheduler', line) });
  jingles
    .ensureDefaultIdent()
    .catch(err => console.error('[jingles] ident generation failed:', err.message));
  sfx.ensureDefaults().catch(err => console.error('[sfx] default generation failed:', err.message));
  beds.ensureDefaults().catch(err => console.error('[beds] default install failed:', err.message));

  // Re-project the Observatory sound map when stale. Spawns a child; never
  // blocks this loop.
  try {
    const { maybeProjectOnBoot } = await import('./music/map-projection.js');
    maybeProjectOnBoot();
  } catch (err: any) {
    console.error('[map-projection] boot hook failed:', err.message);
  }
  startup.markReady();
  console.log('[startup] Controller ready');
});

// The live mic's WebSocket (S20, routes/mic.ts) upgrades on the same port.
attachMicSocket(httpServer);
