// `subwave status` — glance-able by design, and much lighter than `doctor`.

import { detectCompose } from '../compose.ts';
import { makeClient, type NowPlayingPayload, type StatePayload } from '../api.ts';
import { formatRelative, haveEnvFile, truncate } from '../util.ts';
import { ok, warn, err, info, muted, header, pc, accent, pauseForEnter } from '../ui.ts';
import { whoHolds7700, readWebDevPid, isWebDevCommand } from '../web-dev.ts';
import { apiBaseFor, inferEnvFromFilesystem, streamUrlFor, webBaseFor, type ComposeEnv } from '../compose.ts';
import { checkNeedsSetup } from '../api.ts';
import { dockerState } from '../docker.ts';
import { reportDockerProblem } from '../docker-problem.ts';
import { loadConfig } from '../config.ts';
import { resolveSubwaveHome } from '../home.ts';
import { CLI_VERSION } from '../assets.ts';
import { readTunnelStatus, type TunnelStatus } from '../tunnel.ts';
import { printTunnelStatus } from './tunnel.ts';

export async function runStatusCommand(): Promise<void> {
  const compose = detectCompose();

  header('Stack');
  if (compose.env === 'down') {
    if (!reportDockerProblem()) {
      err('stack down');
      muted('→ run `subwave start dev` or `subwave start prod`');
    }
    await pauseForEnter();
    return;
  }
  ok(`env: ${pc.bold(compose.env)} — ${pc.dim(compose.file?.file ?? '')}`);
  for (const [svc, state] of Object.entries(compose.services)) {
    if (state === 'running') ok(`${svc} — ${pc.dim(state)}`);
    else if (state === 'restarting') warn(`${svc} — ${pc.dim(state)}`);
    else err(`${svc} — ${pc.dim(state)}`);
  }

  // The dev web server isn't a compose service, so add it by hand.
  if (compose.env === 'dev') {
    const holder = whoHolds7700();
    const trackedPid = readWebDevPid();
    if (!holder) {
      warn(`web (dev) — ${pc.dim('not running on :7700')}`);
    } else if (isWebDevCommand(holder.command)) {
      const detail = trackedPid === holder.pid
        ? `running · pid ${holder.pid}`
        : `running · pid ${holder.pid} ${pc.dim('(not started by this CLI)')}`;
      ok(`web (dev) — ${pc.dim(detail)}`);
    } else {
      err(`web (dev) — ${pc.dim(`:7700 held by ${holder.command} (pid ${holder.pid})`)}`);
    }
  }

  // Only a tunnel that exists: a stopped or cut-off one is worth a line here.
  if (compose.env === 'prod') {
    const tunnel = readTunnelStatus();
    if (tunnel.mode) {
      header('Tunnel');
      printTunnelStatus(tunnel);
    }
  }

  const client = makeClient(compose.env);
  const [np, state] = await Promise.all([
    client.get<NowPlayingPayload>('/now-playing', { timeoutMs: 3000 }),
    client.get<StatePayload>('/state', { timeoutMs: 3000 }),
  ]);

  header('On air');
  if (!np.ok || !np.body) {
    err(`controller unreachable — ${np.error ?? 'no response'}`);
  } else {
    const b = np.body;
    const track = b.nowPlaying;
    if (track?.title) {
      ok(`track: ${pc.bold(track.title)} — ${pc.dim(track.artist ?? 'unknown')}`);
      if (track.album) muted(`album: ${track.album}`);
      // The controller emits `timestamp` in unix SECONDS.
      if (track.timestamp) muted(`started ${formatRelative(track.timestamp * 1000)}`);
    } else {
      warn('no track metadata yet');
    }
    if (b.dj?.name) info(`dj: ${b.dj.name}${b.dj.tagline ? pc.dim(' — ' + b.dj.tagline) : ''}`);
    if (b.context?.dominantMood) info(`mood: ${b.context.dominantMood}`);
    if (b.context?.weather) {
      const w = b.context.weather;
      info(`weather: ${w.condition ?? '?'} ${w.temp ?? '?'}°C @ ${w.location ?? '?'}`);
    }
    const listeners = b.listeners?.current ?? 0;
    if (b.streamOnline) {
      ok(`stream: online · ${listeners} listener${listeners === 1 ? '' : 's'}`);
    } else if (b.streamOnline === false) {
      warn('stream: offline');
    }
    if (b.session?.id) {
      info(`session: ${b.session.id}${b.session.kind ? pc.dim(' (' + b.session.kind + ')') : ''}`);
    }
  }

  header('Recent DJ events');
  if (!state.ok || !state.body) {
    muted(`(state unavailable — ${state.error ?? 'no response'})`);
  } else {
    const events = (state.body.djLog ?? []).slice(-5).reverse();
    if (events.length === 0) {
      muted('(none yet)');
    } else {
      for (const e of events) {
        const when = e.t ? formatRelative(e.t) : '?';
        const text = truncate(e.message ?? '', 80);
        muted(`${when.padStart(8)} · ${accent(e.kind ?? '?')} · ${text}`);
      }
    }
  }

  await pauseForEnter();
}

// ---- `subwave status --json` ------------------------------------------------
// One JSON object on stdout and exit 0, whatever state the machine is in: no
// install, docker down, stack down or on air. Desktop integrations poll this,
// so it never prompts, and a field is added, never renamed, within a
// schemaVersion.

export interface StatusJson {
  schemaVersion: 1;
  cliVersion: string;
  installed: boolean;
  home: string | null;
  docker: 'ok' | 'unavailable' | 'permission-denied';
  env: ComposeEnv;
  running: boolean;
  services: Record<string, string>;
  urls: { web: string; listen: string; admin: string; api: string; stream: string } | null;
  onAir: {
    reachable: boolean;
    needsSetup: boolean | null;
    streamOnline: boolean | null;
    listeners: number | null;
    title: string | null;
    artist: string | null;
    album: string | null;
    dj: string | null;
    show: string | null;
  } | null;
  tunnel: TunnelStatus | null;
}

export async function runStatusJson(): Promise<void> {
  process.stdout.write(JSON.stringify(await collectStatus()) + '\n');
}

async function collectStatus(): Promise<StatusJson> {
  const out: StatusJson = {
    schemaVersion: 1,
    cliVersion: CLI_VERSION,
    installed: false,
    home: null,
    docker: 'ok',
    env: 'down',
    running: false,
    services: {},
    urls: null,
    onAir: null,
    tunnel: null,
  };

  // Installed means a home with a .env, the same test every other command
  // gates on. `uninstall` keeps state/, so a home alone is not enough.
  const resolved = resolveSubwaveHome();
  out.home = resolved?.home ?? null;
  if (!resolved || !haveEnvFile()) {
    out.docker = dockerForJson();
    return out;
  }
  out.installed = true;

  const compose = detectCompose();
  out.env = compose.env;
  out.running = compose.env !== 'down';
  out.services = compose.services;
  // `docker info` is the slow call here, so it only runs to explain a stack
  // that looks down.
  if (!out.running) out.docker = dockerForJson();

  // A stopped stack still has an address the operator will get once it starts.
  const urlEnv = out.running
    ? compose.env
    : loadConfig().preferredEnv ?? inferEnvFromFilesystem() ?? 'prod';
  const web = webBaseFor(urlEnv);
  out.urls = {
    web,
    listen: `${web}/listen`,
    admin: `${web}/admin`,
    api: apiBaseFor(urlEnv),
    stream: streamUrlFor(urlEnv),
  };

  if (out.docker === 'ok') out.tunnel = readTunnelStatus();
  if (!out.running) return out;

  const client = makeClient(compose.env);
  const [np, needsSetup] = await Promise.all([
    client.get<NowPlayingPayload>('/now-playing', { timeoutMs: 3000 }),
    checkNeedsSetup(compose.env),
  ]);
  const b = np.ok ? np.body : null;
  out.onAir = {
    reachable: b !== null,
    needsSetup,
    streamOnline: typeof b?.streamOnline === 'boolean' ? b.streamOnline : null,
    listeners: typeof b?.listeners?.current === 'number' ? b.listeners.current : null,
    title: b?.nowPlaying?.title || null,
    artist: b?.nowPlaying?.artist || null,
    album: b?.nowPlaying?.album || null,
    dj: b?.dj?.name || null,
    show: b?.activeShow?.name || null,
  };
  return out;
}

// `missing` reads as unavailable: a new value would break a reader of schema 1.
function dockerForJson(): StatusJson['docker'] {
  const state = dockerState();
  return state === 'missing' ? 'unavailable' : state;
}
