// `subwave restart [service|all]` — the rebuild-vs-restart split from CLAUDE.md;
// restart-policy.ts holds the table. Exits 1 when nothing was restarted.

import { detectCompose, listDeclaredServices, type ComposeFile, type ComposeEnv } from '../compose.ts';
import { composeRecreate, composeRestart, recreateArgs } from '../docker.ts';
import { reportDockerProblem } from '../docker-problem.ts';
import { isCloneMode } from '../home.ts';
import { restartAction, RESTART_HINT } from '../restart-policy.ts';
import { getSubwaveHome } from '../util.ts';
import { exitIfCancelled, ok, err, info, muted, p, pc, pauseForEnter, header } from '../ui.ts';
import { maybeStartWebDev, stopWebDev } from '../web-dev.ts';
import { reportTunnelRepair } from './tunnel.ts';

// Sentinels, not compose services. WEB_DEV_SERVICE doubles as its picker label.
const WEB_DEV_SERVICE = 'web (dev)';
const ALL_SERVICES = '__all__';

export interface RestartOpts {
  service?: string;
  forceBuild?: boolean;
}

export async function runRestartCommand(opts: RestartOpts = {}): Promise<void> {
  const current = detectCompose();
  if (current.env === 'down' || !current.file) {
    header('Nothing to restart');
    if (!reportDockerProblem()) info('stack is down — run `subwave start` first.');
    process.exitCode = 1;
    await pauseForEnter();
    return;
  }

  const cloneMode = isCloneMode(getSubwaveHome());
  const service = opts.service ?? (await pickService(current.file, current.env, cloneMode));
  if (!service) {
    process.exitCode = 1;
    return;
  }

  if (service === ALL_SERVICES || service === 'all') {
    const build = Boolean(opts.forceBuild && cloneMode);
    header('Restarting full stack');
    muted(`docker compose -f ${current.file.file} ${recreateArgs({ build }).join(' ')}`);
    console.log();
    const code = await composeRecreate(current.file, { build });
    if (code !== 0) {
      err(`docker compose exited ${code}`);
      process.exitCode = 1;
    } else ok('full stack recreated.');
    if (current.env === 'prod') reportTunnelRepair();
    await pauseForEnter();
    return;
  }

  // No docker involved at all here.
  if (service === WEB_DEV_SERVICE || service === 'web-dev') {
    if (current.env !== 'dev') {
      err('`web (dev)` only applies to the dev stack — in prod, restart `web` (the compose service).');
      process.exitCode = 1;
      await pauseForEnter();
      return;
    }
    header('Restarting web dev server');
    const stopResult = stopWebDev();
    if (stopResult.stopped) {
      muted('killed prior next dev');
    } else if (stopResult.reason && stopResult.reason !== 'not running') {
      muted(`stop: ${stopResult.reason}`);
    }
    const state = await maybeStartWebDev({ askFirst: false });
    if (state === 'running') ok('web dev restarted.');
    else {
      err('web dev not running after restart.');
      process.exitCode = 1;
    }
    await pauseForEnter();
    return;
  }

  const action = restartAction({ env: current.env, clone: cloneMode, service, forceBuild: opts.forceBuild });
  const verb = action === 'build' ? 'Rebuilding' : action === 'recreate' ? 'Recreating' : 'Restarting';
  const composeArgs = action === 'restart' ? ['restart', service] : recreateArgs({ service, build: action === 'build' });
  header(`${verb} ${service}`);
  muted(`docker compose -f ${current.file.file} ${composeArgs.join(' ')}`);
  if (opts.forceBuild && !cloneMode) {
    muted('(standalone install — no source to rebuild from; recreating to re-read .env instead)');
  }
  console.log();

  const code = action === 'restart'
    ? await composeRestart(current.file, service)
    : await composeRecreate(current.file, { service, build: action === 'build' });

  if (code !== 0) {
    err(`docker compose exited ${code}`);
    process.exitCode = 1;
  } else {
    const past = action === 'build' ? 'rebuilt + recreated' : action === 'recreate' ? 'recreated' : 'restarted';
    ok(`${service} ${past}.`);
  }
  // Restarting Caddy takes a #2462 tunnel's namespace with it. A no-op for a
  // tunnel on the tunnel network.
  if (current.env === 'prod') reportTunnelRepair();
  await pauseForEnter();
}

async function pickService(file: ComposeFile, env: ComposeEnv, clone: boolean): Promise<string | null> {
  const declared = listDeclaredServices(file);
  if (declared.length === 0) {
    err('could not list services from compose.');
    return null;
  }
  const options = declared.map((svc) => {
    const action = restartAction({ env, clone, service: svc });
    return {
      value: svc,
      label: svc + (action === 'build' ? pc.dim('  [rebuild]') : ''),
      hint: RESTART_HINT[action],
    };
  });
  // The dev web server isn't a compose service, so add it by hand.
  if (env === 'dev') {
    options.push({
      value: WEB_DEV_SERVICE,
      label: WEB_DEV_SERVICE,
      hint: 'kill + respawn `npm run dev` on :7700',
    });
  }
  // Last, so the per-service rows stay the visual default.
  options.push({
    value: ALL_SERVICES,
    label: pc.bold('all services'),
    hint: 'force-recreate every container — picks up .env changes',
  });
  const chosen = exitIfCancelled(await p.select<string>({
    message: 'Which service?',
    options,
  }));
  return chosen;
}
