// Cloudflare Tunnel plumbing for `subwave tunnel` and `subwave status --json`.
// The tunnel is one `cloudflared` container outside the compose project, so
// `docker compose down` never trips over it and it needs no compose overlay.
// Only the `prod` shape can be tunnelled: `prod-byo` and `dev` have no edge.
//
// The container runs inside Caddy's network namespace and reaches the edge's
// loopback-only tunnel listener (docker/Caddyfile, 127.0.0.1:8080). Nothing
// outside that namespace can reach the listener, so it can trust the
// CF-Connecting-IP cloudflared hands it, and each public listener keeps their
// own address for every per-IP limit (#2462). The cost: the namespace is
// Caddy's current one. When Caddy is recreated or restarted, the tunnel is left
// in a dead one (still "running", answering nothing) until it is recreated, so
// every command that can do that to Caddy ends with repairTunnel(), and status
// reports a tunnel that needs it (tunnelLink()). The same join makes a reboot
// a race: docker starts restart-policy containers in parallel and never
// retries one that failed, so a tunnel started before Caddy stays down until
// the next `subwave` command repairs it; status and doctor fail it meanwhile.
//
// A tunnel from before #2462 sits on the default bridge and comes in through
// the host port. It still works, as it did, but every listener shares one
// address, and its named hostname in the Cloudflare dashboard points at
// host.docker.internal, which the new shape can't reach. So it is never moved
// to the new shape behind the operator's back: status says how, and a
// `subwave tunnel start` does it.
//
// Nothing here prints. The pure helpers at the top take no docker at all.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { configPath } from './config.ts';
import { getRootEnv, readEnvValue, removeEnvKeys, writeEnvFile } from './util.ts';

export const TUNNEL_CONTAINER = 'sub-wave-tunnel';
export const TUNNEL_IMAGE = 'cloudflare/cloudflared:latest';
// The bundled edge (docker-compose.yml `container_name`), and its tunnel
// listener (docker/Caddyfile). Both sides of the namespace share.
export const CADDY_CONTAINER = 'sub-wave-caddy';
export const TUNNEL_EDGE_PORT = 8080;
export const TUNNEL_METRICS = '127.0.0.1:20241';
export const ENV_TUNNEL_TOKEN = 'SUBWAVE_TUNNEL_TOKEN';
export const ENV_TUNNEL_URL = 'SUBWAVE_TUNNEL_URL';

const LABEL_MODE = 'com.getsubwave.tunnel.mode';
const LABEL_URL = 'com.getsubwave.tunnel.url';

export type TunnelMode = 'quick' | 'named';

// How the tunnel container reaches the edge.
//   attached  in Caddy's current network namespace: the tunnel works.
//   detached  in a namespace Caddy no longer has (Caddy was recreated or
//             restarted after it), or Caddy is not running: it serves nothing.
//   legacy    on the default bridge, through the host port (before #2462).
export type TunnelLink = 'attached' | 'detached' | 'legacy';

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

// The one rule for whether a tunnel container still reaches the edge. A
// container joined to another's namespace keeps the namespace it joined, and a
// restart, not only a recreate, gives Caddy a new one (measured: the tunnel
// stays Running and gets connection refused). So the tunnel is attached only
// when it joined this Caddy, by id, and (while running) started no earlier
// than Caddy did. A stopped tunnel joins the current namespace when it starts,
// so only the id matters for it.
export function tunnelLink(
  networkMode: string,
  tunnel: Pick<ContainerFacts, 'running' | 'startedAt'>,
  caddy: ContainerFacts | null,
): TunnelLink {
  if (!networkMode.startsWith('container:')) return 'legacy';
  if (!caddy || !caddy.running) return 'detached';
  if (networkMode !== `container:${caddy.id}`) return 'detached';
  if (!tunnel.running) return 'attached';
  const t = Date.parse(tunnel.startedAt ?? '');
  const c = Date.parse(caddy.startedAt ?? '');
  if (Number.isNaN(t) || Number.isNaN(c)) return 'detached';
  return t >= c ? 'attached' : 'detached';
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

// Whether a dashboard service address reaches the tunnel listener from inside
// Caddy's namespace. `localhost` counts: Caddy's /etc/hosts also maps it to
// ::1, which the listener doesn't bind, but cloudflared falls back to
// 127.0.0.1.
export function reachesTunnelEdge(service: string): boolean {
  let u: URL;
  try { u = new URL(service); } catch { return false; }
  return u.protocol === 'http:'
    && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
    && u.port === String(TUNNEL_EDGE_PORT);
}

// What is wrong with a tunnel, and the fix, or null when it is up and
// attached. The one wording for `tunnel status`, `status` and `doctor`.
// `failing` means the public address answers nothing and nobody chose that:
// doctor fails it. A tunnel stopped by hand, or a pre-#2462 one still
// running, only warns.
export function tunnelLinkAdvice(s: TunnelStatus): { problem: string; fix: string; failing: boolean } | null {
  if (!s.mode) return null;
  const restart = s.mode === 'named'
    ? 'Run `subwave tunnel start` to bring it back (same address).'
    : 'Run `subwave tunnel start --quick` for a new address: a quick tunnel\'s address can\'t be kept.';
  const legacyFix = s.mode === 'named'
    ? `In the Cloudflare dashboard, point the tunnel's public hostname at ${tunnelUpstream()}, then run \`subwave tunnel start\`.`
    : 'Run `subwave tunnel start --quick` to replace it (the address changes).';
  if (!s.running) {
    // Whatever the link: Caddy keeps its id across a reboot, so a tunnel that
    // docker started before Caddy at boot ("cannot join network of a non
    // running container") still reads attached, and docker never retries it.
    if (s.startFailed) {
      return {
        problem: `${s.mode} tunnel is down — docker could not start it (at boot it can start before Caddy, and docker doesn't retry), so the public address answers nothing.`,
        fix: s.link === 'legacy' ? legacyFix : restart,
        failing: true,
      };
    }
    return {
      problem: `${s.mode} tunnel is stopped.`,
      fix: s.link === 'legacy' ? legacyFix : restart,
      failing: false,
    };
  }
  if (s.link === 'detached') {
    return {
      problem: `${s.mode} tunnel lost the Caddy edge — Caddy was recreated or restarted under it, so it serves nothing.`,
      fix: restart,
      failing: true,
    };
  }
  if (s.link === 'legacy') {
    return {
      problem: `${s.mode} tunnel comes in through the host port, so every public listener shares one address for request limits and the password throttle.`,
      fix: legacyFix,
      failing: false,
    };
  }
  return null;
}

// `docker run` argv. The named token travels as an environment variable the
// caller sets on the docker client, never as an argument a process list shows.
export function tunnelRunArgs(mode: TunnelMode, upstream: string, publicUrl: string | null): string[] {
  const base = [
    'run', '-d',
    '--name', TUNNEL_CONTAINER,
    '--network', `container:${CADDY_CONTAINER}`,
    '--label', `${LABEL_MODE}=${mode}`,
  ];
  // cloudflared binds its metrics server to 0.0.0.0 in a container. In
  // Caddy's namespace that is caddy:20241 to every container on the compose
  // network, so it stays on loopback.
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

// The Caddy edge as the tunnel container sees it: the loopback-only tunnel
// listener in the namespace they share. Fixed, whatever CADDY_PORT is.
export function tunnelUpstream(): string {
  return `http://127.0.0.1:${TUNNEL_EDGE_PORT}`;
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

function inspectCaddy(): ContainerFacts | null {
  const r = spawnSync('docker', ['inspect', '--format', '{{json .}}', CADDY_CONTAINER], {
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

function linkOf(c: Inspected): TunnelLink {
  return tunnelLink(c.networkMode, c, c.networkMode.startsWith('container:') ? inspectCaddy() : null);
}

// Whether Caddy serves the tunnel listener. A caddy image from before #2462,
// or a Caddyfile mounted over the bundled one, doesn't, and a tunnel pointed
// at it would answer nothing.
export function caddyServesTunnelEdge(): boolean {
  const r = spawnSync(
    'docker',
    ['exec', CADDY_CONTAINER, 'nc', '-z', '127.0.0.1', String(TUNNEL_EDGE_PORT)],
    { stdio: 'ignore', timeout: 5000 },
  );
  return r.status === 0;
}

function inspectTunnel(): Inspected | null {
  const r = spawnSync('docker', ['inspect', '--format', '{{json .}}', TUNNEL_CONTAINER], {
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

export function tunnelLogs(): string {
  const r = spawnSync('docker', ['logs', TUNNEL_CONTAINER], { encoding: 'utf8', timeout: 5000 });
  return `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
}

export function readTunnelStatus(): TunnelStatus {
  const saved = readSavedTunnel();
  const base = { saved: saved !== null, savedUrl: saved?.url ?? null };
  const c = inspectTunnel();
  if (!c || !c.mode) return { mode: null, running: false, url: null, link: null, startFailed: false, ...base };
  const link = linkOf(c);
  const startFailed = c.startFailed;
  if (c.mode === 'named') return { mode: 'named', running: c.running, url: c.labelUrl, link, startFailed, ...base };

  let url = readCachedUrl(c.id);
  if (!url && c.running) {
    url = findQuickTunnelUrl(tunnelLogs());
    if (url) writeCachedUrl(c.id, url);
  }
  // A stopped quick tunnel's address is gone for good.
  return { mode: 'quick', running: c.running, url: c.running ? url : null, link, startFailed, ...base };
}

export function removeTunnelContainer(): boolean {
  if (!inspectTunnel()) return false;
  spawnSync('docker', ['rm', '-f', TUNNEL_CONTAINER], { stdio: 'ignore', timeout: 30000 });
  return true;
}

// `subwave stop` / `start`: a tunnel left up in front of a stopped stack only
// serves 502s. A quick tunnel's address dies with it, so it is removed; a named
// one is stopped and comes back with the stack. Returns what happened.
export function pauseTunnel(): 'removed' | 'stopped' | null {
  const c = inspectTunnel();
  if (!c) return null;
  if (c.mode !== 'named') {
    removeTunnelContainer();
    return 'removed';
  }
  if (!c.running) return null;
  spawnSync('docker', ['stop', TUNNEL_CONTAINER], { stdio: 'ignore', timeout: 30000 });
  return 'stopped';
}

// What repairTunnel() did.
//   reattached  a named tunnel was recreated in Caddy's current namespace
//   resumed     a stopped one was started again (a pre-#2462 one, in its old shape)
//   closed      a quick tunnel that had lost the edge was removed: its address
//               can't be kept, so `subwave tunnel start --quick` gets a new one
//   failed      it needed recreating and docker refused (`error`), or the token
//               it needs is no longer saved in .env
export type TunnelRepair =
  | { kind: 'reattached' | 'resumed'; url: string | null }
  | { kind: 'closed' }
  | { kind: 'failed'; error: string };

// Brings the tunnel back to Caddy after anything that may have recreated or
// restarted Caddy: `subwave start`, `restart`, `update`. Null when there was
// nothing to do: no tunnel, or one still attached and running, or a legacy one
// still running.
//
// `resume` is `subwave start`'s: it also starts a named tunnel `subwave stop`
// paused. Otherwise a stopped tunnel was stopped by someone, and stays so,
// unless docker stopped it by failing to start it (`startFailed`): a restart
// policy that met a Caddy recreated since leaves the tunnel exited, not by
// anyone's hand.
export function repairTunnel(opts: { resume?: boolean } = {}): TunnelRepair | null {
  const c = inspectTunnel();
  if (!c || !c.mode) return null;
  if (!c.running && !((opts.resume || c.startFailed) && c.mode === 'named')) return null;
  const link = linkOf(c);
  if (link === 'attached' && c.running) return null;

  if (link === 'legacy') {
    if (c.running) return null;
    const r = spawnSync('docker', ['start', TUNNEL_CONTAINER], { stdio: 'ignore', timeout: 30000 });
    return r.status === 0 ? { kind: 'resumed', url: c.labelUrl } : { kind: 'failed', error: 'docker start failed' };
  }

  if (c.mode === 'quick') {
    removeTunnelContainer();
    return { kind: 'closed' };
  }

  // Recreated, not restarted: a restart keeps the container's join to Caddy by
  // id, and a recreated Caddy has a new one.
  const saved = readSavedTunnel();
  if (!saved) {
    removeTunnelContainer();
    return { kind: 'failed', error: `no tunnel token saved in .env (${ENV_TUNNEL_TOKEN})` };
  }
  const url = c.labelUrl ?? saved.url;
  const started = startTunnelContainer('named', { token: saved.token, publicUrl: url });
  return started.ok ? { kind: 'reattached', url } : { kind: 'failed', error: started.error ?? 'docker run failed' };
}

// Starts the container and returns once docker has accepted it. `error` is
// docker's own message when it refused.
export function startTunnelContainer(
  mode: TunnelMode,
  opts: { token?: string; publicUrl?: string | null } = {},
): { ok: boolean; error?: string } {
  removeTunnelContainer();
  const r = spawnSync('docker', tunnelRunArgs(mode, tunnelUpstream(), opts.publicUrl ?? null), {
    encoding: 'utf8',
    env: mode === 'named' ? { ...process.env, TUNNEL_TOKEN: opts.token ?? '' } : process.env,
  });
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
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const c = inspectTunnel();
    if (!c || !c.running || c.crashing) return { value: null, died: true };
    const value = done(tunnelLogs());
    if (value !== null) return { value, died: false };
    await new Promise((res) => setTimeout(res, 1000));
  }
  return { value: null, died: false };
}

// The last few log lines, for an error message before the container goes.
export function tunnelLogTail(lines = 5): string[] {
  return tunnelLogs().split('\n').map((l) => l.trim()).filter(Boolean).slice(-lines);
}
