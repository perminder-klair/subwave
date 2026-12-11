// `subwave tunnel` — put a home-hosted station on the public internet through a
// Cloudflare Tunnel, with no router or firewall change. Two shapes:
//
//   quick  a throwaway https://….trycloudflare.com address, no account. It
//          changes on every start, so it is for trying things, not for listing.
//   named  the operator's own hostname, from a tunnel they created in the
//          Cloudflare dashboard. Saved, and put back by the CLI; this is the
//          one to list.
//
// The docker work is in ../tunnel.ts. This file is prompts and output only.

import { detectCompose } from '../compose.ts';
import { dockerDaemonOk } from '../docker.ts';
import { exitIfCancelled, ok, warn, err, info, muted, header, p, pc, pauseForEnter } from '../ui.ts';
import {
  caddyServesTunnelEdge,
  extractTunnelToken,
  findQuickTunnelUrl,
  forgetTunnel,
  normalizePublicUrl,
  readSavedTunnel,
  readTunnelStatus,
  removeTunnelContainer,
  saveTunnel,
  startTunnelContainer,
  tunnelConnected,
  tunnelIngressServices,
  tunnelLogTail,
  tunnelRejected,
  tunnelUpstream,
  reachesTunnelEdge,
  waitForTunnel,
  repairTunnel,
  tunnelLinkAdvice,
  ENV_TUNNEL_TOKEN,
  TUNNEL_CONTAINER,
  type TunnelStatus,
} from '../tunnel.ts';

export const TUNNEL_USAGE =
  'Usage: subwave tunnel [status [--json] | start [--quick | --token <token> --url <https://host>] | stop [--forget]]\n';

const DIRECTORY_URL = 'https://www.getsubwave.com/stations';
const DASHBOARD_HINT =
  'Cloudflare dashboard → Zero Trust → Networks → Tunnels → Create a tunnel (Cloudflared)';

export interface TunnelStartOpts {
  quick?: boolean;
  token?: string;
  url?: string;
}

export async function runTunnelStatus(opts: { json?: boolean } = {}): Promise<void> {
  const status = readTunnelStatus();
  if (opts.json) {
    process.stdout.write(JSON.stringify(status) + '\n');
    return;
  }
  header('Tunnel');
  printTunnelStatus(status);
  await pauseForEnter();
}

export function printTunnelStatus(s: TunnelStatus): void {
  if (!s.mode) {
    info('no tunnel — the station is only reachable on this machine and network.');
    if (s.saved) muted(`a named tunnel${s.savedUrl ? ` for ${s.savedUrl}` : ''} is saved; \`subwave tunnel start\` brings it back.`);
    return;
  }
  const advice = tunnelLinkAdvice(s);
  if (advice) {
    (advice.failing ? err : warn)(advice.problem);
    muted(advice.fix);
    return;
  }
  if (s.url) ok(`${s.mode} tunnel up — ${pc.bold(s.url)}`);
  else warn(`${s.mode} tunnel is starting — no public address yet.`);
}

export async function runTunnelStop(opts: { forget?: boolean } = {}): Promise<void> {
  header('Stopping tunnel');
  if (removeTunnelContainer()) ok('tunnel stopped — the station is private again.');
  else info('no tunnel was running.');
  if (opts.forget) {
    if (forgetTunnel()) muted(`saved tunnel removed from .env (${ENV_TUNNEL_TOKEN}).`);
    else muted('no saved tunnel to forget.');
  }
  await pauseForEnter();
}

// Returns false when nothing was started, so the one-shot caller can exit 1.
export async function runTunnelStart(opts: TunnelStartOpts = {}): Promise<boolean> {
  if (!dockerDaemonOk()) {
    err('docker is not reachable — start the docker daemon first.');
    return false;
  }
  const compose = detectCompose();
  if (compose.env === 'down') {
    err('the station is not running — `subwave start` first.');
    return false;
  }
  if (compose.env !== 'prod') {
    err(`\`subwave tunnel\` needs the bundled Caddy edge, and this is a ${compose.env} stack.`);
    muted('For your own proxy, see docs/reverse-proxy.md → Cloudflare Tunnel.');
    return false;
  }
  if (!caddyServesTunnelEdge()) {
    err(`the Caddy edge has no tunnel listener on ${tunnelUpstream()}.`);
    muted('Its compose file or image predates the tunnel network, or a Caddyfile of your own is mounted over the bundled one.');
    muted('Run `subwave update` (or add the tunnel listener from docker/Caddyfile to yours), then try again.');
    return false;
  }

  if (opts.quick) return startQuick();

  // Flags first, then the environment (so a token never has to sit in argv),
  // then what an earlier run saved.
  const rawToken = opts.token ?? process.env[ENV_TUNNEL_TOKEN];
  if (rawToken !== undefined || opts.url !== undefined) {
    const saved = readSavedTunnel();
    const token = rawToken !== undefined ? extractTunnelToken(rawToken) : saved?.token ?? null;
    const url = opts.url !== undefined ? normalizePublicUrl(opts.url) : saved?.url ?? null;
    if (!token) {
      err('that does not look like a Cloudflare tunnel token.');
      return false;
    }
    if (!url) {
      err('--url must be the bare public address, for example https://radio.example.com');
      return false;
    }
    return startNamed(token, url);
  }

  const saved = readSavedTunnel();
  if (saved?.url) return startNamed(saved.token, saved.url);

  if (!process.stdin.isTTY) {
    err('nothing to start: no saved tunnel, and no --quick or --token.');
    process.stderr.write(TUNNEL_USAGE);
    return false;
  }
  return startInteractive();
}

async function startInteractive(): Promise<boolean> {
  const mode = exitIfCancelled(await p.select<'quick' | 'named'>({
    message: 'How should the station go public?',
    options: [
      { value: 'quick', label: 'Quick tunnel', hint: 'temporary trycloudflare.com address, no account' },
      { value: 'named', label: 'My own domain', hint: 'permanent address; needs a domain on Cloudflare' },
    ],
  }));
  if (mode === 'quick') return startQuick();

  console.log();
  info('Create the tunnel in Cloudflare first:');
  muted(`1. ${DASHBOARD_HINT}`);
  muted(`2. Add a public hostname for it, with the service set to ${pc.bold(tunnelUpstream())}`);
  muted('3. Copy the install command it shows — the token is the long word at the end.');
  console.log();

  const token = exitIfCancelled(await p.password({
    message: 'Tunnel token (or the whole install command)',
    validate: (v) => (extractTunnelToken(v ?? '') ? undefined : 'That does not look like a tunnel token.'),
  }));
  const url = exitIfCancelled(await p.text({
    message: 'Public address you gave the tunnel',
    placeholder: 'https://radio.example.com',
    validate: (v) => (normalizePublicUrl(v ?? '') ? undefined : 'Enter a bare https address, e.g. https://radio.example.com'),
  }));
  return startNamed(extractTunnelToken(token) as string, normalizePublicUrl(url) as string);
}

async function startQuick(): Promise<boolean> {
  header('Starting quick tunnel');
  const started = startTunnelContainer('quick');
  if (!started.ok) {
    err(`docker refused: ${started.error}`);
    return false;
  }
  muted('waiting for Cloudflare to hand out an address…');
  const { value: url, died } = await waitForTunnel(findQuickTunnelUrl, 45_000);
  if (!url) {
    err(died ? 'cloudflared exited before it got an address.' : 'no address after 45 s.');
    muted(`\`docker logs ${TUNNEL_CONTAINER}\` has the reason; \`subwave tunnel stop\` clears it.`);
    return false;
  }
  readTunnelStatus(); // remembers the address for later status calls
  ok(`on the internet at ${pc.bold(url)}`);
  muted('This address is temporary: it changes every time the tunnel starts, and stops with it.');
  muted('For a permanent address you can list, run `subwave tunnel start` again with your own domain.');
  printExposure();
  return true;
}

async function startNamed(token: string, url: string): Promise<boolean> {
  header('Starting tunnel');
  const started = startTunnelContainer('named', { token, publicUrl: url });
  if (!started.ok) {
    err(`docker refused: ${started.error}`);
    return false;
  }
  muted('waiting for the tunnel to connect…');
  const { value: outcome, died } = await waitForTunnel<'connected' | 'rejected'>(
    (l) => (tunnelConnected(l) ? 'connected' : tunnelRejected(l) ? 'rejected' : null),
    45_000,
  );
  if (outcome !== 'connected') {
    // A tunnel that never connected would retry forever under `unless-stopped`
    // (a bad token never exits cloudflared), so it goes, and the token is only
    // saved once Cloudflare has taken it.
    const tail = tunnelLogTail();
    removeTunnelContainer();
    err(
      outcome === 'rejected' ? 'Cloudflare rejected the tunnel token. Nothing was saved.'
      : died ? 'cloudflared exited before it connected. Nothing was saved.'
      : 'no connection after 45 s. Nothing was saved; check the network and try again.',
    );
    for (const line of tail) muted(`  ${line}`);
    return false;
  }
  saveTunnel(token, url);
  ok(`on the internet at ${pc.bold(url)}`);
  await checkIngress();
  printExposure();
  muted(`Set ${pc.bold(`SITE_URL=${url}`)} in .env and \`subwave restart\`, so share and tune-in links use this address.`);
  info(`To appear in the station directory, submit ${url} at ${DIRECTORY_URL}`);
  return true;
}

// A named tunnel's hostnames are set in the Cloudflare dashboard, which the CLI
// can't see except through what cloudflared logs once it connects. One made
// before #2513 points at http://127.0.0.1:8080, and one before #2462 at
// host.docker.internal; from the tunnel network the first is cloudflared's own
// loopback and the second the host, so the station would answer 502 at its
// public address. cloudflared applies a dashboard edit live, so this warns and
// leaves the tunnel running. Silent when the configuration never shows up in
// time.
async function checkIngress(): Promise<void> {
  const { value: services } = await waitForTunnel(tunnelIngressServices, 10_000);
  const upstream = tunnelUpstream();
  if (!services) {
    muted(`The tunnel's public hostname must point at ${upstream} in the Cloudflare dashboard.`);
    return;
  }
  const wrong = services.filter((sv) => !reachesTunnelEdge(sv));
  if (services.length > 0 && wrong.length === 0) return;
  warn(services.length === 0
    ? 'the tunnel has no public hostname yet, so the address answers nothing.'
    : `the tunnel's public hostname points at ${wrong.join(', ')}, which it can't reach.`);
  muted(`In the Cloudflare dashboard, set its service to ${pc.bold(upstream)}. It applies within seconds, no restart needed.`);
}

function printExposure(): void {
  warn('Everything on the station is now public, including /admin behind your admin password.');
  muted('`subwave tunnel stop` makes it private again.');
}

// After `subwave start`, `restart` or `update`: resume a tunnel `subwave stop`
// paused, and put back a #2462 one that a recreated or restarted Caddy cut off,
// and say so. Silent when there was nothing to do.
export function reportTunnelRepair(opts: { resume?: boolean } = {}): void {
  const r = repairTunnel(opts);
  if (!r) return;
  if (r.kind === 'reattached' || r.kind === 'resumed') {
    ok(`tunnel back up${r.url ? ` — ${pc.bold(r.url)}` : ''}`);
  } else if (r.kind === 'moved') {
    ok(`tunnel back up on the tunnel network${r.url ? ` — ${pc.bold(r.url)}` : ''}`);
    muted('It now stays connected when Caddy restarts, and comes back by itself after a reboot.');
  } else if (r.kind === 'closed') {
    warn('quick tunnel closed — it lost the Caddy edge, and its address can\'t be kept.');
    muted('`subwave tunnel start --quick` opens a new one.');
  } else if (r.kind === 'failed') {
    warn(`tunnel could not be brought back: ${r.error}`);
    muted('`subwave tunnel start` sets it up again.');
  }
}

// Bare `subwave tunnel`, and the menu entry: show what is up, then offer the
// one thing that makes sense next.
export async function runTunnelCommand(): Promise<void> {
  header('Tunnel');
  const status = readTunnelStatus();
  printTunnelStatus(status);
  if (!process.stdin.isTTY) return;
  console.log();

  if (status.mode) {
    const stop = exitIfCancelled(await p.confirm({
      message: 'Stop the tunnel and make the station private?',
      initialValue: false,
    }));
    if (stop) await runTunnelStop();
    return;
  }
  const go = exitIfCancelled(await p.confirm({
    message: 'Put the station on the public internet?',
    initialValue: true,
  }));
  if (go) await runTunnelStart();
  await pauseForEnter();
}
