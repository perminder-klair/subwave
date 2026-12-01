// Cloudflare Tunnel plumbing for `subwave tunnel` and `subwave status --json`.
// The tunnel is one `cloudflared` container outside the compose project, so
// `docker compose down` never trips over it and it needs no compose overlay.
// It reaches the bundled Caddy edge through the host port, which is why only
// the `prod` shape can be tunnelled: `prod-byo` and `dev` have no single edge.
//
// Nothing here prints. The pure helpers at the top take no docker at all.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { configPath } from './config.ts';
import { webBaseFor } from './compose.ts';
import { getRootEnv, readEnvValue, removeEnvKeys, writeEnvFile } from './util.ts';

export const TUNNEL_CONTAINER = 'sub-wave-tunnel';
export const TUNNEL_IMAGE = 'cloudflare/cloudflared:latest';
export const ENV_TUNNEL_TOKEN = 'SUBWAVE_TUNNEL_TOKEN';
export const ENV_TUNNEL_URL = 'SUBWAVE_TUNNEL_URL';

const LABEL_MODE = 'com.getsubwave.tunnel.mode';
const LABEL_URL = 'com.getsubwave.tunnel.url';

export type TunnelMode = 'quick' | 'named';

export interface TunnelStatus {
  mode: TunnelMode | null; // null when no tunnel container exists
  running: boolean;
  url: string | null;      // public https origin, once known
  saved: boolean;          // a named tunnel is remembered in .env
  savedUrl: string | null;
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

// `docker run` argv. The named token travels as an environment variable the
// caller sets on the docker client, never as an argument a process list shows.
export function tunnelRunArgs(mode: TunnelMode, upstream: string, publicUrl: string | null): string[] {
  const base = [
    'run', '-d',
    '--name', TUNNEL_CONTAINER,
    '--add-host', 'host.docker.internal:host-gateway',
    '--label', `${LABEL_MODE}=${mode}`,
  ];
  if (mode === 'quick') {
    // No restart policy: a quick tunnel gets a new address on every start, so
    // one that came back by itself would be public at a URL nobody was shown.
    return [...base, TUNNEL_IMAGE, 'tunnel', '--no-autoupdate', '--url', upstream];
  }
  return [
    ...base,
    '--restart', 'unless-stopped',
    '--label', `${LABEL_URL}=${publicUrl ?? ''}`,
    '-e', 'TUNNEL_TOKEN',
    TUNNEL_IMAGE, 'tunnel', '--no-autoupdate', 'run',
  ];
}

// The Caddy edge as the tunnel container sees it.
export function tunnelUpstream(): string {
  const port = new URL(webBaseFor('prod')).port || '80';
  return `http://host.docker.internal:${port}`;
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
  // A container docker keeps restarting still reports Running, so a
  // crash loop shows up only here.
  crashing: boolean;
  mode: TunnelMode | null;
  labelUrl: string | null;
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
      State?: { Running?: boolean; Restarting?: boolean };
      RestartCount?: number;
      Config?: { Labels?: Record<string, string> };
    };
    const labels = c.Config?.Labels ?? {};
    const mode = labels[LABEL_MODE];
    return {
      id: c.Id ?? '',
      running: c.State?.Running === true,
      crashing: c.State?.Restarting === true || (c.RestartCount ?? 0) > 0,
      mode: mode === 'quick' || mode === 'named' ? mode : null,
      labelUrl: normalizePublicUrl(labels[LABEL_URL] ?? ''),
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
  if (!c || !c.mode) return { mode: null, running: false, url: null, ...base };
  if (c.mode === 'named') return { mode: 'named', running: c.running, url: c.labelUrl, ...base };

  let url = readCachedUrl(c.id);
  if (!url && c.running) {
    url = findQuickTunnelUrl(tunnelLogs());
    if (url) writeCachedUrl(c.id, url);
  }
  // A stopped quick tunnel's address is gone for good.
  return { mode: 'quick', running: c.running, url: c.running ? url : null, ...base };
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

export function resumeTunnel(): string | null {
  const c = inspectTunnel();
  if (!c || c.mode !== 'named' || c.running) return null;
  const r = spawnSync('docker', ['start', TUNNEL_CONTAINER], { stdio: 'ignore', timeout: 30000 });
  return r.status === 0 ? (c.labelUrl ?? '') : null;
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
