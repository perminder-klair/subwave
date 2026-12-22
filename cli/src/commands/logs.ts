// `subwave logs [service|all]` — tails compose logs to the terminal; Ctrl-C
// breaks out. With no arg, prompts.

import { existsSync } from 'node:fs';
import { detectCompose, listDeclaredServices, type ComposeFile, type ComposeEnv } from '../compose.ts';
import { composeLogs } from '../docker.ts';
import { reportDockerProblem } from '../docker-problem.ts';
import { exitIfCancelled, err, info, muted, p, pauseForEnter, header } from '../ui.ts';
import { runInherited } from '../util.ts';
import { getWebDevLog } from '../web-dev.ts';

const WEB_DEV_SERVICE = 'web (dev)';

export interface LogsOpts {
  service?: string;
}

export async function runLogsCommand(opts: LogsOpts = {}): Promise<void> {
  const current = detectCompose();
  if (current.env === 'down' || !current.file) {
    header('Stack down');
    if (!reportDockerProblem()) info('nothing to tail. `subwave start` first.');
    process.exitCode = 1;
    await pauseForEnter();
    return;
  }

  const services = await resolveServices(current.file, current.env, opts.service);
  if (!services) return;

  // The dev web server isn't in docker; its log is a plain file.
  if (services.length === 1 && services[0] === WEB_DEV_SERVICE) {
    return tailWebDev();
  }

  header(services.length === 0 ? 'Tailing all services' : `Tailing ${services.join(', ')}`);
  muted('Ctrl-C to stop.');
  console.log();

  await composeLogs(current.file, services);
}

async function resolveServices(file: ComposeFile, env: ComposeEnv, arg?: string): Promise<string[] | null> {
  const declared = listDeclaredServices(file);
  // The picker shows the spaced form, but `subwave logs web-dev` must work too.
  const WEB_DEV_ALIASES = new Set(['web-dev', 'webdev', WEB_DEV_SERVICE]);

  if (arg) {
    if (arg === 'all') return [];
    if (env === 'dev' && WEB_DEV_ALIASES.has(arg)) return [WEB_DEV_SERVICE];
    if (!declared.includes(arg)) {
      err(`unknown service: ${arg}. known: ${declared.join(', ')}${env === 'dev' ? ', web-dev' : ''}`);
      process.exitCode = 1;
      return null;
    }
    return [arg];
  }

  const options = [
    { value: '__all__', label: 'all services', hint: 'tail everything' },
    ...declared.map((s) => ({ value: s, label: s })),
  ];
  if (env === 'dev') {
    options.push({
      value: WEB_DEV_SERVICE,
      label: WEB_DEV_SERVICE,
      hint: 'tail state/logs/web-dev.log',
    });
  }
  const choice = exitIfCancelled(await p.select<string>({
    message: 'Which logs?',
    options,
  }));
  return choice === '__all__' ? [] : [choice];
}

async function tailWebDev(): Promise<void> {
  header('Tailing web (dev)');
  muted(`source: ${getWebDevLog()}`);
  muted('Ctrl-C to stop.');
  console.log();
  if (!existsSync(getWebDevLog())) {
    info('log file does not exist yet — start the web dev server to create it.');
    return;
  }
  await runInherited('tail', ['-n', '200', '-f', getWebDevLog()]);
}
