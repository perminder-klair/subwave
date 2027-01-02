// Cloudflare Tunnel plumbing for `subwave tunnel` and `subwave status --json`.
// The tunnel is one `cloudflared` container outside the compose project, so
// it needs no compose overlay and `docker compose down` never removes it.
// Only the `prod` shape can be tunnelled: `prod-byo` and `dev` have no edge.
//
// The container joins docker-compose.yml's tunnel network (TUNNEL_NETWORK,
// prefixed by SUBWAVE_NAME_PREFIX), which holds only it and Caddy, and dials
// Caddy's tunnel listener by name (docker/Caddyfile :8080, http://caddy:8080).
// The listener trusts only that
// network's container range, so it can believe the CF-Connecting-IP cloudflared
// hands it, and each public listener keeps their own address for every per-IP
// limit (#2462). The tunnel depends on no other container (#2513): docker
// starts it at boot whenever it gets to it, it finds Caddy by name once Caddy
// is up, and a Caddy restart or recreate leaves it connected. A `docker
// compose down` while it runs leaves the network in place; one while it is
// stopped removes it, and docker then can't start it again (the network it
// was attached to is gone by id), so repairTunnel() makes it again.
//
// Two older shapes are never moved behind the operator's back, because a named
// tunnel's public hostname in the Cloudflare dashboard names the address it
// dials, and the new shape can't reach either old one:
//   joined  #2462 to #2513: inside Caddy's network namespace, dialling
//           http://127.0.0.1:8080. It works, but it is cut off whenever Caddy
//           restarts and loses the race with Caddy at boot, so repairTunnel()
//           still re-attaches it after `subwave start`, `restart` and
//           `update`, and moves it once the dashboard already names the new
//           address and Caddy is on the network (repairPlan()).
//   legacy  before #2462: on the default bridge, through the host port, so
//           every listener shares one address.
// Status says how to move either, and a `subwave tunnel start` does it.
//
// Nothing here prints. The pure helpers at the top take no docker at all.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { configPath } from './config.ts';
import { resolveSubwaveHome } from './home.ts';
import { getRootEnv, readEnvValue, removeEnvKeys, writeEnvFile } from './util.ts';

// Default names, before SUBWAVE_NAME_PREFIX is applied. The compose files use
// the same prefix on every container and on the tunnel network, so a second
// install on one Docker host gets its own names without an override file.
export const DEFAULT_NAME_PREFIX = 'sub-wave';
export const TUNNEL_CONTAINER = `${DEFAULT_NAME_PREFIX}-tunnel`;
const TUNNEL_IMAGE = 'cloudflare/cloudflared:latest';
// The bundled edge (docker-compose.yml `container_name`), the network the
// tunnel shares with it (docker-compose.yml `networks.tunnel.name`), the name
// it answers to there (its compose service), and its tunnel listener
// (docker/Caddyfile). These default constants are for a default-prefix install;
// the docker calls use tunnelNames(), which reads SUBWAVE_NAME_PREFIX.
export const CADDY_CONTAINER = `${DEFAULT_NAME_PREFIX}-caddy`;
export const TUNNEL_NETWORK = `${DEFAULT_NAME_PREFIX}-tunnel-net`;
export const TUNNEL_EDGE_HOST = 'caddy';
export const TUNNEL_EDGE_PORT = 8080;
const TUNNEL_METRICS = '127.0.0.1:20241';
export const ENV_TUNNEL_TOKEN = 'SUBWAVE_TUNNEL_TOKEN';
const ENV_TUNNEL_URL = 'SUBWAVE_TUNNEL_URL';
export const ENV_NAME_PREFIX = 'SUBWAVE_NAME_PREFIX';

export interface TunnelNames {
  container: string;
  caddy: string;
  network: string;
}

// The prefix from the shell or the install's .env, as compose reads it.
export function namePrefix(): string {
  const fromShell = process.env[ENV_NAME_PREFIX]?.trim();
  if (fromShell) return fromShell;
  const resolved = resolveSubwaveHome();
  const fromEnv = resolved ? readEnvValue(resolve(resolved.home, '.env'), ENV_NAME_PREFIX)?.trim() : undefined;
  return fromEnv || DEFAULT_NAME_PREFIX;
}

export function tunnelNames(prefix: string = namePrefix()): TunnelNames {
  const base = prefix || DEFAULT_NAME_PREFIX;
  return {
    container: `${base}-tunnel`,
    caddy: `${base}-caddy`,
    network: `${base}-tunnel-net`,
  };
}

const LABEL_MODE = 'com.getsubwave.tunnel.mode';
const LABEL_URL = 'com.getsubwave.tunnel.url';

type TunnelMode = 'quick' | 'named';

// How the tunnel container reaches the edge.
//   attached  on the tunnel network: the tunnel works, whatever Caddy does.
//   joined    in Caddy's current network namespace (#2462 to #2513): it works
//             until Caddy restarts.
//   detached  in a namespace Caddy no longer has (Caddy was recreated or
//             restarted after it), or Caddy is not running: it serves nothing.
//   legacy    on the default bridge, through the host port (before #2462).
type TunnelLink = 'attached' | 'joined' | 'detached' | 'legacy';

export interface TunnelStatus {
  mode: TunnelMode | null; // null when no tunnel container exists
  running: boolean;
  url: string | null;      // public https origin, once known
  saved: boolean;          // a named tunnel is remembered in .env
  savedUrl: string | null;
  link: TunnelLink | null; // null when no tunnel container exists
  // Stopped because docker could not start it, not by anyone's hand: its
  // restart policy (or a restart) tried to join a Caddy that is gone.
  startFailed: boolean;
}

export interface ContainerFacts {
  id: string;
  running: boolean;
  startedAt: string | null; // docker's State.StartedAt
}

// ---- pure helpers ---------------------------------------------------------

// A public station URL is a bare https origin: no path, query, fragment or
// credentials. Returns the normalized origin, or null.
export function normalizePublicUrl(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); }
  catch { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname !== '/' && u.pathname !== '') return null;
  if (!u.hostname.includes('.')) return null;
  return u.origin;
}

// Operators paste what the dashboard shows, which is usually the whole
// `cloudflared service install eyJ…` line. Takes the last word and checks it is
// a connector token: base64 JSON naming the account (`a`), tunnel (`t`) and
// secret (`s`). Returns the token, or null.
export function extractTunnelToken(value: string): string | null {
  const last = value.trim().split(/\s+/).pop() ?? '';
  if (!/^[A-Za-z0-9+/_=-]{40,}$/.test(last)) return null;
  try {
    const json = JSON.parse(Buffer.from(last.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as
      Record<string, unknown>;
    const field = (k: string) => typeof json[k] === 'string' && (json[k] as string).length > 0;
    return field('a') && field('t') && field('s') ? last : null;
  } catch {
    return null;
  }
}

// The address cloudflared prints in its "Your quick Tunnel has been created!"
// box. Only text after that banner counts: an unreachable Cloudflare puts
// https://api.trycloudflare.com in the error, which is not a station.
export function findQuickTunnelUrl(logs: string): string | null {
  const at = logs.search(/quick Tunnel has been created/i);
  if (at < 0) return null;
  for (const m of logs.slice(at).matchAll(/https:\/\/([a-z0-9-]+)\.trycloudflare\.com/g)) {
    if (m[1] !== 'api') return m[0];
  }
  return null;
}

export function tunnelConnected(logs: string): boolean {
  return /Registered tunnel connection/i.test(logs);
}

// Cloudflare refusing the token. cloudflared does not exit on this: it backs
// off and retries forever, so the container looks healthy and only the log
// says the tunnel will never come up. Three refusals (about 7 s of backoff),
// not one, so a tunnel created a moment ago gets time to propagate.
export function tunnelRejected(logs: string): boolean {
  return (logs.match(/Register tunnel error from server side|Unauthorized: Invalid tunnel secret/gi) ?? []).length >= 3;
}

// The one rule for whether a tunnel container still reaches the edge. On the
// tunnel network it always does: it finds Caddy by name. In the #2462 shape it
// keeps the namespace it joined, and a restart, not only a recreate, gives
// Caddy a new one (measured: the tunnel stays Running and gets connection
// refused). So a joined tunnel reaches it only when it joined this Caddy, by
// id, and (while running) started no earlier than Caddy did. A stopped one
// joins the current namespace when it starts, so only the id matters for it.
export function tunnelLink(
  networkMode: string,
  tunnel: Pick<ContainerFacts, 'running' | 'startedAt'>,
  caddy: ContainerFacts | null,
  network: string = TUNNEL_NETWORK,
): TunnelLink {
  if (networkMode === network) return 'attached';
  if (!networkMode.startsWith('container:')) return 'legacy';
  if (!caddy || !caddy.running) return 'detached';
  if (networkMode !== `container:${caddy.id}`) return 'detached';
  if (!tunnel.running) return 'joined';
  const t = Date.parse(tunnel.startedAt ?? '');
  const c = Date.parse(caddy.startedAt ?? '');
  if (Number.isNaN(t) || Number.isNaN(c)) return 'detached';
  return t >= c ? 'joined' : 'detached';
}

// The services a remotely managed (named) tunnel's public hostnames point at,
// from the last configuration cloudflared logged, or null before it has
// logged one. cloudflared prints it as escaped JSON:
//   INF Updated to new configuration config="{\"ingress\":[{\"hostname\":…,\"service\":\"http://…\"},…]}" version=3
// The catch-all `http_status:404` rule is not a service.
export function tunnelIngressServices(logs: string): string[] | null {
  const lines = logs.split('\n').filter((l) => /Updated to new configuration/.test(l));
  const last = lines.at(-1);
  if (!last) return null;
  const out: string[] = [];
  for (const m of last.matchAll(/\\?"service\\?"\s*:\s*\\?"([^"\\]+)/g)) {
    if (!m[1].startsWith('http_status:')) out.push(m[1]);
  }
  return out;
}

// Whether a dashboard service address reaches the tunnel listener from the
// tunnel network: Caddy by its service name or its container name, on the
// listener's port. 127.0.0.1:8080, the #2462 shape's address, is cloudflared's
// own loopback there.
export function reachesTunnelEdge(service: string, caddyContainer: string = CADDY_CONTAINER): boolean {
  let u: URL;
  try { u = new URL(service); } catch { return false; }
  return u.protocol === 'http:'
    && (u.hostname === TUNNEL_EDGE_HOST || u.hostname === caddyContainer)
    && u.port === String(TUNNEL_EDGE_PORT);
}

// What is wrong with a tunnel, and the fix, or null when it is up and
// attached. The one wording for `tunnel status`, `status` and `doctor`.
// `failing` means the public address answers nothing and nobody chose that:
// doctor fails it. A tunnel stopped by hand, or an older shape still running,
// only warns.
export function tunnelLinkAdvice(s: TunnelStatus): { problem: string; fix: string; failing: boolean } | null {
  if (!s.mode) return null;
  const restart = s.mode === 'named'
    ? 'Run `subwave tunnel start` to bring it back (same address).'
    : 'Run `subwave tunnel start --quick` for a new address: a quick tunnel\'s address can\'t be kept.';
  // `tunnel start` makes the new shape, so a named tunnel's hostname has to
  // name its address first.
  const move = s.mode === 'named'
    ? `In the Cloudflare dashboard, point the tunnel's public hostname at ${tunnelUpstream()}, then run \`subwave tunnel start\`.`
    : 'Run `subwave tunnel start --quick` to replace it (the address changes).';
  const fix = s.link === 'attached' ? restart : move;
  // A joined named tunnel cut off from Caddy is put back as it is by the next
  // `subwave start`, `restart` or `update` (repairTunnel), until it moves.
  const cutOffFix = s.link !== 'attached' && s.link !== 'legacy' && s.mode === 'named'
    ? `${move} Until then, \`subwave restart\` puts it back as it is.`
    : fix;
  if (!s.running) {
    if (s.startFailed) {
      return {
        problem: s.link === 'attached'
          ? `${s.mode} tunnel is down — docker could not start it (its network was removed while it was stopped), so the public address answers nothing.`
          : `${s.mode} tunnel is down — docker could not start it (in Caddy's namespace it can start before Caddy at boot, and docker doesn't retry), so the public address answers nothing.`,
        fix: cutOffFix,
        failing: true,
      };
    }
    return { problem: `${s.mode} tunnel is stopped.`, fix, failing: false };
  }
  if (s.link === 'detached') {
    return {
      problem: `${s.mode} tunnel lost the Caddy edge — Caddy was recreated or restarted under it, so it serves nothing.`,
      fix: cutOffFix,
      failing: true,
    };
  }
  if (s.link === 'joined') {
    return {
      problem: `${s.mode} tunnel runs in Caddy's network namespace, so it is cut off whenever Caddy restarts, and after a reboot until a \`subwave\` command brings it back.`,
      fix: move,
      failing: false,
    };
  }
  if (s.link === 'legacy') {
    return {
      problem: `${s.mode} tunnel comes in through the host port, so every public listener shares one address for request limits and the password throttle.`,
      fix: move,
      failing: false,
    };
  }
  return null;
}

// `docker run` argv. The named token travels as an environment variable the
// caller sets on the docker client, never as an argument a process list shows.
// `network` is the tunnel network, except where repairTunnel() puts a #2462
// tunnel back into Caddy's namespace as it was (`container:<caddy>`).
export function tunnelRunArgs(
  mode: TunnelMode,
  upstream: string,
  publicUrl: string | null,
  network: string = TUNNEL_NETWORK,
  container: string = TUNNEL_CONTAINER,
): string[] {
  const base = [
    'run', '-d',
    '--name', container,
    '--network', network,
    '--label', `${LABEL_MODE}=${mode}`,
  ];
  // cloudflared binds its metrics server to 0.0.0.0 in a container: on the
  // tunnel network that is open to Caddy, and in Caddy's namespace to the
  // whole compose network, so it stays on loopback.
  const tunnel = ['tunnel', '--no-autoupdate', '--metrics', TUNNEL_METRICS];
  if (mode === 'quick') {
    // No restart policy: a quick tunnel gets a new address on every start, so
    // one that came back by itself would be public at a URL nobody was shown.
    return [...base, TUNNEL_IMAGE, ...tunnel, '--url', upstream];
  }
  return [
    ...base,
    '--restart', 'unless-stopped',
    '--label', `${LABEL_URL}=${publicUrl ?? ''}`,
    '-e', 'TUNNEL_TOKEN',
    TUNNEL_IMAGE, ...tunnel, 'run',
  ];
}

// The Caddy edge as the tunnel container sees it: the tunnel listener, by
// Caddy's name on the network they share. Fixed, whatever CADDY_PORT is.
export function tunnelUpstream(): string {
  return `http://${TUNNEL_EDGE_HOST}:${TUNNEL_EDGE_PORT}`;
}

// Caddy's address on the tunnel network, from `docker inspect`'s
// NetworkSettings.Networks, or null when it is not on it (a compose file from
// before #2513).
export function tunnelNetworkAddress(networks: unknown, network: string = TUNNEL_NETWORK): string | null {
  if (!networks || typeof networks !== 'object') return null;
  const ip = (networks as Record<string, { IPAddress?: unknown } | undefined>)[network]?.IPAddress;
  return typeof ip === 'string' && ip ? ip : null;
}

// ---- saved named tunnel (.env) --------------------------------------------

export function readSavedTunnel(): { token: string; url: string | null } | null {
  let env: string;
  try { env = getRootEnv(); } catch { return null; }
  const token = readEnvValue(env, ENV_TUNNEL_TOKEN)?.trim();
  if (!token) return null;
  const url = normalizePublicUrl(readEnvValue(env, ENV_TUNNEL_URL) ?? '');
  return { token, url };
}

export function saveTunnel(token: string, url: string): void {
  writeEnvFile(getRootEnv(), { [ENV_TUNNEL_TOKEN]: token, [ENV_TUNNEL_URL]: url });
}

// Returns whether a saved tunnel was there to forget.
export function forgetTunnel(): boolean {
  const had = readSavedTunnel() !== null;
  try { removeEnvKeys(getRootEnv(), [ENV_TUNNEL_TOKEN, ENV_TUNNEL_URL]); } catch { /* no home */ }
  return had;
}

// ---- quick-tunnel URL cache -----------------------------------------------
// cloudflared prints the address once, at the top of a log that only grows, so
// it is remembered per container rather than re-read on every status call.

function cachePath(): string {
  return resolve(dirname(configPath()), 'tunnel.json');
}

function readCachedUrl(containerId: string): string | null {
  try {
    const c = JSON.parse(readFileSync(cachePath(), 'utf8')) as { id?: string; url?: string };
    return c.id === containerId && typeof c.url === 'string' ? c.url : null;
  } catch {
    return null;
  }
}

function writeCachedUrl(containerId: string, url: string): void {
  try {
    mkdirSync(dirname(cachePath()), { recursive: true });
    writeFileSync(cachePath(), JSON.stringify({ id: containerId, url }));
  } catch { /* a cache miss only costs a log read */ }
}

// ---- docker ---------------------------------------------------------------

interface Inspected {
  id: string;
  running: boolean;
  startedAt: string | null;
  // A container docker keeps restarting still reports Running, so a
  // crash loop shows up only here.
  crashing: boolean;
  mode: TunnelMode | null;
  labelUrl: string | null;
  networkMode: string;
  // docker's State.Error: set when a start failed (for a joined container,
  // "No such container: <caddy id>"), empty after a stop by hand.
  startFailed: boolean;
}

function inspectCaddy(names: TunnelNames): ContainerFacts | null {
  const r = spawnSync('docker', ['inspect', '--format', '{{json .}}', names.caddy], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (r.status !== 0 || !r.stdout.trim()) return null;
  try {
    const c = JSON.parse(r.stdout) as { Id?: string; State?: { Running?: boolean; StartedAt?: string } };
    return { id: c.Id ?? '', running: c.State?.Running === true, startedAt: c.State?.StartedAt ?? null };
  } catch {
    return null;
  }
}

function linkOf(c: Inspected, names: TunnelNames): TunnelLink {
  return tunnelLink(
    c.networkMode,
    c,
    c.networkMode.startsWith('container:') ? inspectCaddy(names) : null,
    names.network,
  );
}

// Whether Caddy serves the tunnel listener where the tunnel dials it: on the
// tunnel network, at its own address there. A compose file from before #2513
// leaves Caddy off that network; a caddy image from before it binds the
// listener to loopback; a Caddyfile mounted over the bundled one may have none.
// Any of those and a tunnel would answer nothing.
export function caddyServesTunnelEdge(names: TunnelNames = tunnelNames()): boolean {
  const r = spawnSync('docker', ['inspect', '--format', '{{json .NetworkSettings.Networks}}', names.caddy], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (r.status !== 0) return false;
  let ip: string | null;
  try { ip = tunnelNetworkAddress(JSON.parse(r.stdout), names.network); } catch { return false; }
  if (!ip) return false;
  const probe = spawnSync(
    'docker',
    ['exec', names.caddy, 'nc', '-z', ip, String(TUNNEL_EDGE_PORT)],
    { stdio: 'ignore', timeout: 5000 },
  );
  return probe.status === 0;
}

function inspectTunnel(names: TunnelNames = tunnelNames()): Inspected | null {
  const r = spawnSync('docker', ['inspect', '--format', '{{json .}}', names.container], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (r.status !== 0 || !r.stdout.trim()) return null;
  try {
    const c = JSON.parse(r.stdout) as {
      Id?: string;
      State?: { Running?: boolean; Restarting?: boolean; StartedAt?: string; Error?: string };
      RestartCount?: number;
      Config?: { Labels?: Record<string, string> };
      HostConfig?: { NetworkMode?: string };
    };
    const labels = c.Config?.Labels ?? {};
    const mode = labels[LABEL_MODE];
    return {
      id: c.Id ?? '',
      running: c.State?.Running === true,
      startedAt: c.State?.StartedAt ?? null,
      crashing: c.State?.Restarting === true || (c.RestartCount ?? 0) > 0,
      mode: mode === 'quick' || mode === 'named' ? mode : null,
      labelUrl: normalizePublicUrl(labels[LABEL_URL] ?? ''),
      networkMode: c.HostConfig?.NetworkMode ?? '',
      startFailed: c.State?.Running !== true && Boolean(c.State?.Error),
    };
  } catch {
    return null;
  }
}

function tunnelLogs(names: TunnelNames = tunnelNames()): string {
  const r = spawnSync('docker', ['logs', names.container], { encoding: 'utf8', timeout: 5000 });
  return `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
}

export function readTunnelStatus(): TunnelStatus {
  const names = tunnelNames();
  const saved = readSavedTunnel();
  const base = { saved: saved !== null, savedUrl: saved?.url ?? null };
  const c = inspectTunnel(names);
  if (!c || !c.mode) return { mode: null, running: false, url: null, link: null, startFailed: false, ...base };
  const link = linkOf(c, names);
  const startFailed = c.startFailed;
  if (c.mode === 'named') return { mode: 'named', running: c.running, url: c.labelUrl, link, startFailed, ...base };

  let url = readCachedUrl(c.id);
  if (!url && c.running) {
    url = findQuickTunnelUrl(tunnelLogs(names));
    if (url) writeCachedUrl(c.id, url);
  }
  // A stopped quick tunnel's address is gone for good.
  return { mode: 'quick', running: c.running, url: c.running ? url : null, link, startFailed, ...base };
}

export function removeTunnelContainer(): boolean {
  const names = tunnelNames();
  if (!inspectTunnel(names)) return false;
  spawnSync('docker', ['rm', '-f', names.container], { stdio: 'ignore', timeout: 30000 });
  return true;
}

// `subwave stop` / `start`: a tunnel left up in front of a stopped stack only
// serves 502s. A quick tunnel's address dies with it, so it is removed; a named
// one is stopped and comes back with the stack. Returns what happened.
export function pauseTunnel(): 'removed' | 'stopped' | null {
  const names = tunnelNames();
  const c = inspectTunnel(names);
  if (!c) return null;
  if (c.mode !== 'named') {
    removeTunnelContainer();
    return 'removed';
  }
  if (!c.running) return null;
  spawnSync('docker', ['stop', names.container], { stdio: 'ignore', timeout: 30000 });
  return 'stopped';
}

// What repairTunnel() did.
//   resumed     a stopped one was started again, or, on the tunnel network
//               whose first copy docker removed, made again on the new one
//   reattached  a #2462 named tunnel was recreated in Caddy's current
//               namespace, as it was: its dashboard hostname still names
//               http://127.0.0.1:8080
//   moved       a #2462 named tunnel cut off from Caddy was recreated on the
//               tunnel network, because its dashboard hostname already names
//               the address it dials there
//   closed      a #2462 quick tunnel that had lost the edge was removed: its
//               address can't be kept, so `subwave tunnel start --quick` gets
//               a new one
//   failed      it needed recreating and docker refused (`error`), or the token
//               it needs is no longer saved in .env, or `docker start` refused
//               one it can't make again (the container is left as it is)
type TunnelRepair =
  | { kind: 'resumed' | 'reattached' | 'moved'; url: string | null }
  | { kind: 'closed' }
  | { kind: 'failed'; error: string };

// What repairTunnel() should do, from what docker says about the tunnel and,
// for a cut-off #2462 one, the dashboard services it last logged and whether
// Caddy serves the tunnel listener on the tunnel network (`edgeServes`,
// caddyServesTunnelEdge()). Pure, so the rule is pinned without docker.
//   start   start it (a stopped tunnel on the network, or a legacy one)
//   rejoin  recreate a #2462 named one in Caddy's namespace, as it was
//   move    recreate a #2462 named one on the tunnel network
//   close   remove a #2462 quick one
// Null when there is nothing to do. A tunnel on the network has nothing to
// repair while it runs: Caddy restarting or being recreated never touches it.
//
// A move needs both halves: the dashboard naming http://caddy:8080, and a
// Caddy on the network to answer it. A binary newer than the install's compose
// file (`self-update` replaces only the binary, and `start` and `restart` sync
// nothing) leaves Caddy off the network, where `docker run` would refuse the
// network after the old container was already removed. Unknown is no: the
// tunnel is put back as it was.
type RepairPlan = 'start' | 'rejoin' | 'move' | 'close';

export function repairPlan(
  t: { mode: TunnelMode | null; running: boolean; startFailed: boolean; link: TunnelLink },
  opts: { resume?: boolean } = {},
  ingress: string[] | null = null,
  edgeServes = false,
  caddyContainer: string = CADDY_CONTAINER,
): RepairPlan | null {
  if (!t.mode) return null;
  // A stopped tunnel was stopped by someone, and stays so, unless this is
  // `subwave start` resuming what `subwave stop` paused, or docker stopped it
  // by failing to start it.
  if (!t.running && !((opts.resume || t.startFailed) && t.mode === 'named')) return null;
  if (t.link === 'attached' || t.link === 'legacy') return t.running ? null : 'start';
  if (t.link === 'joined' && t.running) return null;
  if (t.mode === 'quick') return 'close';
  return dashboardNamesTunnelEdge(ingress, caddyContainer) && edgeServes ? 'move' : 'rejoin';
}

// Whether every public hostname a named tunnel last logged dials the tunnel
// listener on the tunnel network. None logged is no.
function dashboardNamesTunnelEdge(ingress: string[] | null, caddyContainer = CADDY_CONTAINER): boolean {
  return Boolean(ingress && ingress.length > 0 && ingress.every((s) => reachesTunnelEdge(s, caddyContainer)));
}

// When `docker start` refused a stopped tunnel repairPlan() said to start:
// whether to make it again on the tunnel network. Only one already on it, and
// only when Caddy serves the listener there; anything else is left as it is
// and reported, never removed for a `docker run` that can't answer.
export function remakeAfterFailedStart(link: TunnelLink, edgeServes: boolean): boolean {
  return link === 'attached' && edgeServes;
}

// Brings the tunnel back after `subwave start`, `restart` and `update`. Null
// when there was nothing to do. On the tunnel network this only resumes a
// tunnel `subwave stop` paused (or one docker failed to start); the #2462
// shape still needs re-attaching whenever Caddy was recreated or restarted.
export function repairTunnel(opts: { resume?: boolean } = {}): TunnelRepair | null {
  const names = tunnelNames();
  const c = inspectTunnel(names);
  if (!c || !c.mode) return null;
  const link = linkOf(c, names);
  const cutOff = link === 'joined' || link === 'detached';
  const ingress = cutOff && c.mode === 'named' ? tunnelIngressServices(tunnelLogs(names)) : null;
  const edgeServes = dashboardNamesTunnelEdge(ingress, names.caddy) && caddyServesTunnelEdge(names);
  // Asked only when a move hangs on it: it costs two docker calls.
  const plan = repairPlan({ ...c, link }, opts, ingress, edgeServes, names.caddy);
  if (!plan) return null;

  if (plan === 'close') {
    removeTunnelContainer();
    return { kind: 'closed' };
  }
  if (plan === 'start') {
    const r = spawnSync('docker', ['start', names.container], { stdio: 'ignore', timeout: 30000 });
    if (r.status === 0) return { kind: 'resumed', url: c.labelUrl };
    // A tunnel on the network can't start once the network it was attached to
    // was removed and made again (by id): it is made again on the new one,
    // when Caddy is on it to answer.
    if (!remakeAfterFailedStart(link, link === 'attached' && caddyServesTunnelEdge(names))) {
      return { kind: 'failed', error: 'docker start failed' };
    }
  }

  const saved = readSavedTunnel();
  if (!saved) {
    removeTunnelContainer();
    return { kind: 'failed', error: `no tunnel token saved in .env (${ENV_TUNNEL_TOKEN})` };
  }
  const url = c.labelUrl ?? saved.url;
  // Recreated, not restarted: a restart keeps a joined container's join to
  // Caddy by id, and a recreated Caddy has a new one.
  const network = plan === 'rejoin' ? `container:${names.caddy}` : names.network;
  const started = startTunnelContainer('named', { token: saved.token, publicUrl: url, network, names });
  if (!started.ok) return { kind: 'failed', error: started.error ?? 'docker run failed' };
  return { kind: plan === 'rejoin' ? 'reattached' : plan === 'move' ? 'moved' : 'resumed', url };
}

// Starts the container and returns once docker has accepted it. `error` is
// docker's own message when it refused.
export function startTunnelContainer(
  mode: TunnelMode,
  opts: { token?: string; publicUrl?: string | null; network?: string; names?: TunnelNames } = {},
): { ok: boolean; error?: string } {
  const names = opts.names ?? tunnelNames();
  removeTunnelContainer();
  const r = spawnSync(
    'docker',
    tunnelRunArgs(mode, tunnelUpstream(), opts.publicUrl ?? null, opts.network ?? names.network, names.container),
    {
      encoding: 'utf8',
      env: mode === 'named' ? { ...process.env, TUNNEL_TOKEN: opts.token ?? '' } : process.env,
    },
  );
  if (r.status === 0) return { ok: true };
  return { ok: false, error: (r.stderr || r.stdout || 'docker run failed').trim() };
}

// Polls the container's log until `done` finds what it wants, the container
// dies or starts crash-looping, or the deadline passes. The container is
// checked before the log, so a dead tunnel's last words never count as success.
export async function waitForTunnel<T>(
  done: (logs: string) => T | null,
  timeoutMs: number,
): Promise<{ value: T | null; died: boolean }> {
  const names = tunnelNames();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const c = inspectTunnel(names);
    if (!c || !c.running || c.crashing) return { value: null, died: true };
    const value = done(tunnelLogs(names));
    if (value !== null) return { value, died: false };
    await new Promise((res) => setTimeout(res, 1000));
  }
  return { value: null, died: false };
}

// The last few log lines, for an error message before the container goes.
export function tunnelLogTail(lines = 5): string[] {
  return tunnelLogs().split('\n').map((l) => l.trim()).filter(Boolean).slice(-lines);
}
