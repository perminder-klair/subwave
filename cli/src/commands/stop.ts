// `subwave stop` — `docker compose down` for the live env, never with `-v`
// (that wipes state). The confirm defaults to no on prod, where listeners are
// on the line, and to yes on dev. `--yes` skips it, for scripts and the
// desktop app, which run the CLI with no terminal to answer on.

import { detectCompose, isProdEnv } from '../compose.ts';
import { composeDown } from '../docker.ts';
import { reportDockerProblem } from '../docker-problem.ts';
import { exitIfCancelled, ok, err, info, muted, p, pc, pauseForEnter, header } from '../ui.ts';
import { stopWebDev } from '../web-dev.ts';
import { pauseTunnel } from '../tunnel.ts';

export interface StopOpts {
  yes?: boolean;
}

export async function runStopCommand(opts: StopOpts = {}): Promise<void> {
  const current = detectCompose();
  if (current.env === 'down' || !current.file) {
    header('Nothing to stop');
    if (reportDockerProblem()) process.exitCode = 1;
    else info('stack is already down.');
    await pauseForEnter();
    return;
  }

  const yes = opts.yes || exitIfCancelled(await p.confirm({
    message: isProdEnv(current.env)
      ? `Stop the ${pc.red(pc.bold(current.env))} stack? Listeners will hear silence.`
      : `Stop the ${pc.bold('dev')} stack?`,
    initialValue: current.env === 'dev',
  }));
  if (!yes) {
    muted('cancelled.');
    return;
  }

  header(`Stopping ${current.env} stack`);
  muted(`docker compose -f ${current.file.file} down`);
  console.log();

  const code = await composeDown(current.file);
  if (code !== 0) {
    err(`docker compose exited ${code}`);
    process.exitCode = 1;
  } else {
    ok('stack stopped.');
    // A public address in front of a stopped stack only serves 502s.
    const tunnel = pauseTunnel();
    if (tunnel === 'removed') ok('quick tunnel closed.');
    else if (tunnel === 'stopped') ok('tunnel paused — `subwave start` brings it back.');
  }

  // The dev web server lives outside docker, so composeDown missed it. In prod
  // web is a compose service and is already down.
  if (current.env === 'dev') {
    const r = stopWebDev();
    if (r.stopped) {
      ok('web dev server stopped.');
    } else if (r.reason && r.reason !== 'not running') {
      muted(`web dev: ${r.reason}`);
    }
  }

  await pauseForEnter();
}
