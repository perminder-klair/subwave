// CLI entry point: dispatches a command, or opens the interactive menu. Boot
// order is load-bearing: `--home` must reach SUBWAVE_HOME before anything
// triggers util.ts's lazy resolver, and commands that work without an install
// must short-circuit above the resolved-home gate.

import { existsSync } from 'node:fs';
import { consumeHomeFlag, resolveSubwaveHome } from './home.ts';
import { getRootEnv, getLegacyControllerEnv } from './util.ts';
import { runSetupCommand } from './commands/setup.ts';

const HELP = `
SUB/WAVE — operator CLI

Usage:
  subwave                  open the interactive menu (default)
  subwave init             scaffold a fresh install at ~/subwave (no-clone path)
  subwave init --yes       non-interactive scaffold + start with defaults
  subwave setup            (re-)run the install wizard
  subwave status           quick stack + now-playing snapshot (--json for scripts)
  subwave doctor           full diagnostic sweep
  subwave start [dev|prod] docker compose up -d (dev also starts web \`npm run dev\`)
  subwave stop             docker compose down (also kills web dev in dev mode)
  subwave restart [svc]    rebuild / restart a service (dev adds \`web-dev\`)
  subwave logs [svc|all]   tail docker compose logs (dev adds \`web-dev\`)
  subwave update           pull new images + recreate changed services
  subwave sync             refresh compose files that are behind this CLI (--check to dry-run)
  subwave source list      music-source plugins: installed, built-in, load errors
  subwave source add <src> install a plugin from a folder, git URL or archive URL
  subwave source remove <name>  remove an installed plugin
  subwave listen [dev|prod] open the web player in a browser
  subwave admin [dev|prod] open the admin console in a browser
  subwave tunnel           go public through a Cloudflare Tunnel (status | start | stop)
  subwave self-update      replace the installed binary with the latest release
  subwave uninstall        tear down the stack + remove the install (keeps state/)

Flags:
  --home <path>            override SUBWAVE_HOME for this invocation

init flags:
  --yes, -y                skip all prompts; use defaults (immune to the macOS
                           piped-stdin hang — used by the curl|sh installer)
  --no-start               scaffold only; don't bring the stack up
  --mode <prod|prod-byo>   deployment shape (default: prod)
  --admin-user <user>      admin username (default: admin)
  --admin-pass <pass>      admin password (default: randomly generated)
  --site-url <url>         public site URL (default: none)

uninstall flags:
  --purge                  also remove the whole install dir (incl. state/) + volumes
  --images                 also remove the pulled ghcr images
  --binary                 also remove the subwave binary
  --yes, -y                skip the confirmation prompt

tunnel flags:
  --quick                  start: a temporary trycloudflare.com address, no account
  --token <token>          start: your own tunnel's token (or set SUBWAVE_TUNNEL_TOKEN)
  --url <https://host>     start: the public address that tunnel serves
  --forget                 stop: also remove the saved token from .env
  --json                   status: print one JSON object

source flags:
  --ref <tag>              add: the git tag or branch to fetch
  --path <dir>             add: the plugin's folder inside the repo or archive
  --yes, -y                add/remove: skip the confirmation
  --force                  remove: go ahead when the controller can't be asked
  --purge-data             remove: also delete state/router/data/<name>

  subwave help             show this message
  subwave --version        print version

Esc inside the menu navigates back. Ctrl-C exits.
`.trimStart();

async function main(): Promise<void> {
  const homeFlag = consumeHomeFlag(process.argv);
  if (homeFlag) process.env.SUBWAVE_HOME = homeFlag;

  const [, , cmd, ...rest] = process.argv;

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(HELP);
    return;
  }
  if (cmd === '--version' || cmd === '-v') {
    // Imported lazily so printing a version never resolves SUBWAVE_HOME.
    const { CLI_VERSION } = await import('./assets.ts');
    process.stdout.write(`${CLI_VERSION}\n`);
    return;
  }
  if (cmd === 'init') {
    const { runInitCommand } = await import('./commands/init.ts');
    const flag = (name: string): string | undefined => {
      const i = rest.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
      if (i < 0) return undefined;
      const a = rest[i] as string;
      return a.includes('=') ? a.slice(a.indexOf('=') + 1) : rest[i + 1];
    };
    const mode = flag('mode');
    if (mode && mode !== 'prod' && mode !== 'prod-byo') {
      process.stderr.write(`Unknown --mode: ${mode}. Expected 'prod' or 'prod-byo'.\n`);
      process.exit(2);
    }
    await runInitCommand({
      yes: rest.includes('--yes') || rest.includes('-y'),
      start: rest.includes('--no-start') ? false : undefined,
      mode: mode as 'prod' | 'prod-byo' | undefined,
      adminUser: flag('admin-user'),
      adminPass: flag('admin-pass'),
      siteUrl: flag('site-url'),
    });
    return;
  }
  if (cmd === 'self-update') {
    const { runSelfUpdateCommand } = await import('./commands/self-update.ts');
    const versionFlagIdx = rest.findIndex((a) => a === '--version' || a.startsWith('--version='));
    let version: string | undefined;
    if (versionFlagIdx >= 0) {
      const a = rest[versionFlagIdx] as string;
      version = a.startsWith('--version=') ? a.slice('--version='.length) : rest[versionFlagIdx + 1];
    }
    await runSelfUpdateCommand({ version });
    return;
  }
  if (cmd === 'uninstall') {
    // Above the resolved-home gate on purpose: uninstall must work on a
    // half-broken install, or with no home at all.
    const { runUninstallCommand } = await import('./commands/uninstall.ts');
    await runUninstallCommand({
      yes: rest.includes('--yes') || rest.includes('-y'),
      purge: rest.includes('--purge'),
      images: rest.includes('--images'),
      binary: rest.includes('--binary'),
    });
    return;
  }

  if (cmd === 'status' && rest.includes('--json')) {
    // Above the resolved-home gate: "nothing installed" is an answer here, not
    // an error, so a desktop integration can offer the install.
    const { runStatusJson } = await import('./commands/status.ts');
    await runStatusJson();
    return;
  }

  // Everything below needs a home. Pre-checking here (util.ts would resolve
  // lazily anyway) separates "no install" from "install with no .env".
  const resolved = resolveSubwaveHome();
  if (!resolved) {
    process.stderr.write(
      'No SUB/WAVE install found.\n\n' +
      'Run `subwave init` to scaffold a fresh install at ~/subwave,\n' +
      'or pass --home <path> to point at an existing one.\n',
    );
    process.exit(2);
  }

  // The legacy controller/.env counts too. `init` is exempt: it writes .env.
  const haveEnv = existsSync(getRootEnv()) || existsSync(getLegacyControllerEnv());
  if (!haveEnv && cmd !== 'init') {
    process.stderr.write(
      `No .env found at ${resolved.home}.\n\n` +
      'Run `subwave init` to scaffold the install (compose files + admin creds + .env),\n' +
      'then re-run this command.\n',
    );
    process.exit(2);
  }

  switch (cmd) {
    case undefined: {
      const { runMenu } = await import('./menu.ts');
      await runMenu();
      return;
    }
    case 'setup': {
      await runSetupCommand();
      return;
    }
    case 'status': {
      const { runStatusCommand } = await import('./commands/status.ts');
      await runStatusCommand();
      return;
    }
    case 'doctor': {
      const { runDoctorCommand } = await import('./commands/doctor.ts');
      await runDoctorCommand();
      return;
    }
    case 'start': {
      const { runStartCommand } = await import('./commands/start.ts');
      const envArg = rest[0];
      if (envArg && envArg !== 'dev' && envArg !== 'prod' && envArg !== 'prod-byo') {
        process.stderr.write(`Unknown env: ${envArg}. Expected 'dev', 'prod', or 'prod-byo'.\n`);
        process.exit(2);
      }
      await runStartCommand({ envArg: envArg as 'dev' | 'prod' | 'prod-byo' | undefined });
      return;
    }
    case 'stop': {
      const { runStopCommand } = await import('./commands/stop.ts');
      await runStopCommand();
      return;
    }
    case 'restart': {
      const { runRestartCommand } = await import('./commands/restart.ts');
      const service = rest[0];
      const forceBuild = rest.includes('--build');
      await runRestartCommand({ service, forceBuild });
      return;
    }
    case 'logs': {
      const { runLogsCommand } = await import('./commands/logs.ts');
      const service = rest[0];
      await runLogsCommand({ service });
      return;
    }
    case 'update': {
      const { runUpdateCommand } = await import('./commands/update.ts');
      await runUpdateCommand();
      return;
    }
    case 'sync': {
      const { runSyncCommand } = await import('./commands/sync.ts');
      await runSyncCommand({ check: rest.includes('--check') });
      return;
    }
    case 'source': {
      const { runSourceList, runSourceAdd, runSourceRemove } = await import('./commands/source.ts');
      const [sub, ...args] = rest;
      const flag = (name: string): string | undefined => {
        const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
        if (i < 0) return undefined;
        const a = args[i] as string;
        if (a.includes('=')) return a.slice(a.indexOf('=') + 1);
        const v = args[i + 1];
        args.splice(i + 1, 1);
        return v;
      };
      const ref = flag('ref');
      const path = flag('path');
      const yes = args.includes('--yes') || args.includes('-y');
      const positional = args.filter((a) => !a.startsWith('-'));
      if (sub === 'list' || sub === undefined) {
        await runSourceList();
      } else if (sub === 'add' && positional[0]) {
        await runSourceAdd({ source: positional[0], ref, path, yes });
      } else if (sub === 'remove' && positional[0]) {
        await runSourceRemove({
          name: positional[0],
          yes,
          force: args.includes('--force'),
          purgeData: args.includes('--purge-data'),
        });
      } else {
        process.stderr.write('Usage: subwave source list | add <folder|git URL|archive URL> | remove <name>\n');
        process.exit(2);
      }
      return;
    }
    case 'tunnel': {
      const t = await import('./commands/tunnel.ts');
      const [sub, ...args] = rest;
      const flag = (name: string): string | undefined => {
        const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
        if (i < 0) return undefined;
        const a = args[i] as string;
        return a.includes('=') ? a.slice(a.indexOf('=') + 1) : args[i + 1];
      };
      if (sub === undefined) {
        await t.runTunnelCommand();
      } else if (sub === 'status') {
        await t.runTunnelStatus({ json: args.includes('--json') });
      } else if (sub === 'start') {
        const started = await t.runTunnelStart({
          quick: args.includes('--quick'),
          token: flag('token'),
          url: flag('url'),
        });
        if (!started) process.exit(1);
      } else if (sub === 'stop') {
        await t.runTunnelStop({ forget: args.includes('--forget') });
      } else {
        process.stderr.write(t.TUNNEL_USAGE);
        process.exit(2);
      }
      return;
    }
    case 'listen':
    case 'admin': {
      const { runOpenWebCommand } = await import('./commands/open-web.ts');
      const envArg = rest[0];
      if (envArg && envArg !== 'dev' && envArg !== 'prod' && envArg !== 'prod-byo') {
        process.stderr.write(`Unknown env: ${envArg}. Expected 'dev', 'prod', or 'prod-byo'.\n`);
        process.exit(2);
      }
      await runOpenWebCommand(cmd, { envArg: envArg as 'dev' | 'prod' | 'prod-byo' | undefined });
      return;
    }
    default:
      process.stderr.write(`Unknown command: ${cmd}\n\n${HELP}`);
      process.exit(2);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
