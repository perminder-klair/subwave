// `subwave update` — refresh the running stack. A standalone install pulls fresh
// GHCR images and never builds; a clone git-pulls and rebuilds locally, mirroring
// scripts/update.sh. Replacing the binary is `subwave self-update`.
// Any failed step, a failed image pull included, exits 1 so scripts and cron
// can tell the update didn't land (#2205).
// Only after a pull and an `up` that both landed does it clean up images
// (#2608): a clone's rebuild leaves its last build dangling, which goes every
// time, as scripts/update.sh does; older releases go only when asked
// (`--prune`, or SUBWAVE_PRUNE_ON_UPDATE=1), keeping the running release and
// the one before it for a rollback. A cleanup that fails never fails the update.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { detectCompose, type ComposeFile } from '../compose.ts';
import { composeFileArgs } from '../docker.ts';
import { reportDockerProblem } from '../docker-problem.ts';
import { resolveInstallMode, detectDrift, hasDrift } from '../compose-sync.ts';
import { getSubwaveHome, readEnvValue, runInherited } from '../util.ts';
import { readInventory, removeCandidates, stationProject } from '../image-cleanup.ts';
import {
  formatBytes,
  pruneOnUpdateEnabled,
  removesAnything,
  requestFor,
  selectImages,
  upperBoundBytes,
  type PruneCandidate,
  type UpdateCleanup,
} from '../image-prune.ts';
import { isCloneMode } from '../home.ts';
import { cliImageTag, movePinInEnv, pinAhead } from '../version.ts';
import { banner, header, ok, warn, err, info, muted, pauseForEnter } from '../ui.ts';
import { reportTunnelRepair } from './tunnel.ts';

export interface UpdateOptions {
  prune?: boolean;
}

export async function runUpdateCommand(opts: UpdateOptions = {}): Promise<void> {
  banner('update');

  const compose = detectCompose();
  if (compose.env === 'down' || !compose.file) {
    if (!reportDockerProblem()) {
      warn('stack is not running.');
      muted('Bring it up first with `subwave start`, then re-run `subwave update`.');
    }
    process.exitCode = 1;
    await pauseForEnter();
    return;
  }

  const home = getSubwaveHome();
  const cloneMode = isCloneMode(home);
  const prune = opts.prune === true || pruneOnUpdateEnabled(pruneSetting(home));
  const cleanup = requestFor({ clone: cloneMode, prune });
  // Whether this run removes anything at all once it lands.
  const cleansUp = removesAnything(cleanup);
  info(`env: ${compose.env}   compose: ${compose.file.file}   home: ${home}`);
  console.log();

  if (cloneMode) {
    header('git pull');
    const pullCode = await run('git', ['pull', '--ff-only'], home);
    if (pullCode !== 0) {
      err(`git pull exited ${pullCode}`);
      muted('Resolve conflicts or detached state, then re-run `subwave update`.');
      process.exitCode = 1;
      await pauseForEnter();
      return;
    }
  }

  // Before the pull: a just-self-updated binary must fetch images matching its
  // frozen compose files. Clone installs track git, so leave their .env be.
  if (!cloneMode) moveVersionPin(home);

  // --ignore-buildable skips services that carry only a `build:` block.
  header('docker compose pull');
  const pullArgs = ['compose', ...composeFileArgs(compose.file), 'pull'];
  if (cloneMode) pullArgs.push('--ignore-buildable');
  const pullCode = await run('docker', pullArgs, home);
  const pullFailed = pullCode !== 0;
  if (pullFailed) {
    warn(`docker compose pull exited ${pullCode} — continuing anyway.`);
  }

  if (cloneMode) {
    header('docker compose build');
    const buildCode = await run(
      'docker',
      ['compose', ...composeFileArgs(compose.file), 'build', '--pull'],
      home,
    );
    if (buildCode !== 0) {
      err(`docker compose build exited ${buildCode}`);
      process.exitCode = 1;
      await pauseForEnter();
      return;
    }
  }

  // Recreates only what changed, so listeners hiccup only when broadcast itself
  // restarts.
  header('docker compose up -d');
  const upCode = await run(
    'docker',
    ['compose', ...composeFileArgs(compose.file), 'up', '-d', '--remove-orphans'],
    home,
  );
  // A recreated Caddy leaves a #2462 tunnel in its old namespace, and an `up`
  // that failed partway may already have recreated it, so this runs either way.
  if (upCode !== 0) {
    err(`docker compose up exited ${upCode}`);
    if (compose.env === 'prod') reportTunnelRepair();
    if (cleansUp) muted('  image cleanup skipped: the update did not land.');
    process.exitCode = 1;
    await pauseForEnter();
    return;
  }

  console.log();
  if (compose.env === 'prod') reportTunnelRepair();
  let leftover: PruneCandidate[] = [];
  // Services were recreated, but on whatever images were already local.
  if (pullFailed) {
    warn('update finished, but `docker compose pull` failed — images may be stale.');
    muted('  Re-run `subwave update` once the registry is reachable.');
    if (cleansUp) muted('  image cleanup skipped: the pull failed.');
    process.exitCode = 1;
  } else {
    leftover = cleanUpImages(compose.file, cleanup);
    ok('update complete');
  }
  muted('  `subwave status` to confirm services are healthy.');
  muted('  `subwave logs <service>` if anything looks off.');
  if (!cloneMode) {
    muted('  Next release: `subwave self-update`, `subwave sync`, then `subwave update`.');
  }
  if (leftover.length > 0) {
    const n = leftover.length;
    console.log();
    info(`${n} older SubWave release image${n === 1 ? '' : 's'} still on disk (up to ${formatBytes(upperBoundBytes(leftover))}).`);
    muted('  `subwave update --prune` removes them, keeping this release and the one before it.');
  }

  // New services and changed env wiring don't ride an image bump; only
  // `subwave sync` re-materialises the compose files (#1043).
  if (!cloneMode) {
    const mode = resolveInstallMode(home);
    if (mode && hasDrift(detectDrift(home, mode))) {
      console.log();
      warn('your compose files are behind this CLI — new services / settings are missing.');
      muted('  → run `subwave sync` (backs up your current files first), then `subwave update` again.');
    }
  }

  await pauseForEnter();
}

// The shell first, then the install's .env, as compose reads its own settings.
function pruneSetting(home: string): string | undefined {
  const fromShell = process.env.SUBWAVE_PRUNE_ON_UPDATE?.trim();
  if (fromShell) return fromShell;
  return readEnvValue(resolve(home, '.env'), 'SUBWAVE_PRUNE_ON_UPDATE');
}

// Removes what this run cleans up, and returns the older releases it was not
// asked to remove, for the closing hint. Reads docker once for both; the
// removal took builds at most, so the releases read before it still stand.
function cleanUpImages(file: ComposeFile, cleanup: UpdateCleanup): PruneCandidate[] {
  const project = stationProject(file);
  const inv = readInventory(project);
  const prune = cleanup.releases !== 'none';

  if (removesAnything(cleanup)) {
    header('image cleanup');
    if (!inv) {
      warn('could not read docker\'s images and containers — removed nothing.');
    } else {
      const cands = selectImages({ ...inv, project, ...cleanup });
      if (cands.length === 0) {
        muted(prune ? 'no old SubWave images to remove.' : 'no old builds to remove.');
      } else {
        removeCandidates(cands);
      }
    }
  }

  if (!inv || prune) return [];
  return selectImages({ ...inv, project, ...requestFor({ clone: false, prune: true }) });
}

// No-op on a dev build (no published tag), with no .env, or with no concrete
// pin to move: a pre-pin install stays on :latest. Never moves one backward.
function moveVersionPin(home: string): void {
  const target = cliImageTag();
  if (!target) return;
  const envPath = resolve(home, '.env');
  if (!existsSync(envPath)) return;
  const text = readFileSync(envPath, 'utf8');
  const ahead = pinAhead(text, target);
  if (ahead) {
    header('version pin');
    warn(`.env pins SUBWAVE_VERSION ${ahead}, newer than this CLI (${target}) — left as it is.`);
    muted('  Run `subwave self-update` so the CLI and its compose files match the station.');
    console.log();
    return;
  }
  const moved = movePinInEnv(text, target);
  if (!moved) return;
  writeFileSync(envPath, moved.text);
  header('version pin');
  ok(`moved SUBWAVE_VERSION ${moved.from} → ${target} (matches this CLI)`);
  console.log();
}

function run(cmd: string, args: string[], cwd: string): Promise<number> {
  return runInherited(cmd, args, { cwd });
}
