// Diagnostic engine. Returns data only — no rendering, no prompts. Scope is the
// "first hour": Docker alive, stack up, controller answering, Icecast serving,
// state dirs writable.

import { accessSync, closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { detectCompose, isProdEnv, streamUrlFor, webBaseFor, type ComposeStatus } from './compose.ts';
import { composeExec } from './docker.ts';
import { dockerProblem } from './docker-problem.ts';
import { makeClient, checkNeedsSetup } from './api.ts';
import { getLegacyControllerEnv, getRootEnv, parseEnvFile, getStateDir, getSubwaveHome, fetchErrorReason } from './util.ts';
import { whoHolds7700, readWebDevPid, getWebDevLog, isWebDevCommand } from './web-dev.ts';
import { isCloneMode } from './home.ts';
import { resolveInstallMode, detectDrift, hasDrift } from './compose-sync.ts';
import { readTunnelStatus, tunnelLinkAdvice } from './tunnel.ts';
import { planCleanup, stationProject } from './image-cleanup.ts';
import { formatBytes, reclaimSummary, requestFor } from './image-prune.ts';

export type Status = 'ok' | 'warn' | 'fail' | 'skip';

export interface Finding {
  label: string;
  status: Status;
  detail?: string; // one-liner; longer detail goes in `hint`
  hint?: string;   // suggested next step the renderer prints in dim text
}

export interface DoctorSection {
  name: string;
  findings: Finding[];
}

export interface DoctorReport {
  sections: DoctorSection[];
  compose: ComposeStatus;
  counts: { ok: number; warn: number; fail: number; skip: number };
}

export async function runDoctor(): Promise<DoctorReport> {
  const sections: DoctorSection[] = [];
  const compose = detectCompose();

  sections.push({ name: 'Host', findings: checkHost(compose) });
  sections.push({ name: 'Compose', findings: checkCompose(compose) });
  // Together, since each only waits on HTTP. No docker call may run beside them:
  // those are synchronous, and one that blocked past a request's timeout would
  // fail it. checkWebDev() goes first because it asks who holds the port, which
  // blocks too, before its own request. In prod the web server is a compose
  // service, already covered above.
  const [web, controller, icecast] = await Promise.all([
    compose.env === 'dev' ? checkWebDev() : null,
    checkController(compose),
    checkIcecast(compose),
  ]);
  sections.push({ name: 'Controller', findings: controller });
  sections.push({ name: 'Icecast', findings: icecast });
  if (web) sections.push({ name: 'Web (dev)', findings: web });
  if (compose.env === 'prod') {
    const tunnel = checkTunnel();
    if (tunnel.length > 0) sections.push({ name: 'Tunnel', findings: tunnel });
  }
  sections.push({ name: 'State', findings: checkState() });
  sections.push({ name: 'Content', findings: checkContent() });
  sections.push({ name: 'Logs', findings: checkLogs(compose) });

  const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const s of sections) {
    for (const f of s.findings) counts[f.status]++;
  }

  return { sections, compose, counts };
}

function checkHost(compose: ComposeStatus): Finding[] {
  const out: Finding[] = [];

  const major = Number(process.versions.node.split('.')[0] ?? '0');
  out.push({
    label: 'node',
    status: major >= 20 ? 'ok' : 'fail',
    detail: `v${process.versions.node}`,
    hint: major < 20 ? 'controller requires Node 20+' : undefined,
  });

  const problem = dockerProblem();
  out.push({
    label: 'docker daemon',
    status: problem ? 'fail' : 'ok',
    detail: problem?.problem ?? 'reachable',
    hint: problem?.fix.join(' '),
  });
  if (!problem) out.push(oldImagesFinding(compose));

  return out;
}

// What `subwave update --prune` would remove (#2608), plus, on a clone, the
// dangling builds a plain `subwave update` already removes. Pulled releases pile
// up quietly and are easy to mistake for state/ growing.
function oldImagesFinding(compose: ComposeStatus): Finding {
  const project = compose.file ? stationProject(compose.file) : null;
  const clone = isCloneMode(getSubwaveHome());
  const cands = planCleanup({ project, ...requestFor({ clone, prune: true }) });
  if (!cands) return { label: 'old images', status: 'skip', detail: 'could not read images and containers' };
  const { count, bytes, warn } = reclaimSummary(cands);
  if (count === 0) return { label: 'old images', status: 'ok', detail: 'none to reclaim' };
  return {
    label: 'old images',
    status: warn ? 'warn' : 'ok',
    detail: `${count} old SubWave image${count === 1 ? '' : 's'}, up to ${formatBytes(bytes)} reclaimable`,
    hint: '`subwave update --prune` removes them, keeping the running release and the one before it.',
  };
}

// Only when a tunnel container exists. tunnelLinkAdvice() says what is wrong
// and whether it fails: a detached tunnel, or one docker failed to start, answers
// nothing at its public address.
function checkTunnel(): Finding[] {
  const s = readTunnelStatus();
  if (!s.mode) return [];
  const advice = tunnelLinkAdvice(s);
  if (advice) return [{ label: `${s.mode} tunnel`, status: advice.failing ? 'fail' : 'warn', detail: advice.problem, hint: advice.fix }];
  return [{ label: `${s.mode} tunnel`, status: 'ok', detail: s.url ?? 'up, no public address yet' }];
}

function checkCompose(compose: ComposeStatus): Finding[] {
  const out: Finding[] = [];

  // Runs whether or not the stack is up: a standalone install can drift behind
  // the binary's embedded copies (#1043).
  const freshness = composeFreshnessFinding();
  if (freshness) out.push(freshness);

  if (compose.env === 'down') {
    out.push({
      label: 'stack',
      status: 'fail',
      detail: 'no containers running',
      hint: 'Run `subwave start dev` (or `subwave start prod`) to bring it up.',
    });
    return out;
  }

  out.push({
    label: 'env',
    status: 'ok',
    detail: `${compose.env} — ${compose.file?.file}`,
  });

  // "restarting" only warns — it's a healthy boot-up as often as a crash loop.
  const entries = Object.entries(compose.services);
  if (entries.length === 0) {
    out.push({
      label: 'services',
      status: 'warn',
      detail: 'compose detected but `ps` returned no rows',
      hint: 'docker compose may be in an odd state; try `subwave restart all`.',
    });
    return out;
  }
  for (const [svc, state] of entries) {
    const status: Status =
      state === 'running' ? 'ok' :
      state === 'restarting' ? 'warn' :
      'fail';
    out.push({ label: `service · ${svc}`, status, detail: state });
  }
  return out;
}

// Only `subwave sync` re-materialises these (#1043). Skipped for clone/dev
// installs, where git owns the compose files.
function composeFreshnessFinding(): Finding | null {
  const home = getSubwaveHome();
  if (isCloneMode(home)) return null;
  const mode = resolveInstallMode(home);
  if (!mode) return null;

  const drift = detectDrift(home, mode);
  if (!hasDrift(drift)) {
    return { label: 'freshness', status: 'ok', detail: 'compose files match this CLI' };
  }
  const n = drift.filter((e) => e.status !== 'fresh').length;
  return {
    label: 'freshness',
    status: 'warn',
    detail: `${n} compose file${n === 1 ? '' : 's'} behind this CLI`,
    hint: 'Run `subwave sync` to refresh them (backs up current files first).',
  };
}

async function checkController(compose: ComposeStatus): Promise<Finding[]> {
  const out: Finding[] = [];

  if (compose.env === 'down') {
    out.push({ label: '/health', status: 'skip', detail: 'stack down' });
    out.push({ label: '/now-playing', status: 'skip', detail: 'stack down' });
  } else {
    const client = makeClient(compose.env);

    // An unconfigured stack starves the picker and cascades into unrelated-
    // looking warnings, so needsSetup names the root cause explicitly.
    const [health, np, needsSetup] = await Promise.all([
      client.get<{ status?: string }>('/health', { timeoutMs: 2000 }),
      client.get<{ streamOnline?: boolean; listeners?: { current?: number } }>('/now-playing', { timeoutMs: 2000 }),
      checkNeedsSetup(compose.env),
    ]);
    if (health.ok && health.body?.status === 'on-air') {
      out.push({ label: '/health', status: 'ok', detail: 'on-air' });
    } else if (health.ok) {
      out.push({
        label: '/health',
        status: 'warn',
        detail: `responded but status=${health.body?.status ?? '?'}`,
      });
    } else {
      out.push({
        label: '/health',
        status: 'fail',
        detail: health.error ?? 'no response',
        hint: 'Controller is unreachable. Check `subwave logs controller`.',
      });
    }

    if (np.ok && np.body) {
      const online = np.body.streamOnline === true;
      const listeners = np.body.listeners?.current ?? 0;
      out.push({
        label: '/now-playing',
        status: online ? 'ok' : 'warn',
        detail: online
          ? `stream online · ${listeners} listener(s)`
          : 'controller responding but stream offline',
        hint: online
          ? undefined
          : 'Liquidsoap may not be connected to Icecast yet — give it 10s.',
      });
    } else {
      out.push({
        label: '/now-playing',
        status: 'fail',
        detail: np.error ?? 'no response',
      });
    }

    if (needsSetup === true) {
      out.push({
        label: 'setup',
        status: 'fail',
        detail: 'incomplete — Navidrome + LLM not configured',
        hint: `Run \`subwave setup\` or open ${webBaseFor(compose.env)}/onboarding to finish configuration.`,
      });
    } else if (needsSetup === false) {
      out.push({ label: 'setup', status: 'ok', detail: 'complete' });
    } else {
      out.push({ label: 'setup', status: 'skip', detail: 'status endpoint unreachable' });
    }
  }

  // Required in prod (the controller exits without them), optional in dev. The
  // legacy controller/.env counts too, so an upgrader isn't told they're missing.
  const rootEnv = parseEnvFile(getRootEnv());
  const legacyEnv = parseEnvFile(getLegacyControllerEnv());
  const credSource =
    rootEnv.ADMIN_USER && rootEnv.ADMIN_PASS ? '.env' :
    legacyEnv.ADMIN_USER && legacyEnv.ADMIN_PASS ? 'controller/.env (legacy)' : null;
  const hasCreds = Boolean(credSource);
  if (isProdEnv(compose.env)) {
    out.push({
      label: 'admin creds',
      status: hasCreds ? 'ok' : 'fail',
      detail: hasCreds ? `present in ${credSource}` : 'missing — prod requires ADMIN_USER + ADMIN_PASS',
      hint: hasCreds ? undefined : 'Set ADMIN_USER/ADMIN_PASS in the root .env, then restart controller.',
    });
  } else {
    out.push({
      label: 'admin creds',
      status: hasCreds ? 'ok' : 'warn',
      detail: hasCreds ? `present in ${credSource}` : 'absent (optional in dev)',
    });
  }

  return out;
}

async function checkIcecast(compose: ComposeStatus): Promise<Finding[]> {
  if (compose.env === 'down') {
    return [{ label: '/stream.mp3', status: 'skip', detail: 'stack down' }];
  }
  const url = streamUrlFor(compose.env);
  try {
    // Icecast streams forever and HEAD tells little: GET, read headers, hang up.
    const res = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(3000),
    });
    try { await res.body?.cancel(); } catch { /* ignore */ }
    const ct = res.headers.get('content-type') ?? '';
    if (res.ok && ct.includes('audio/mpeg')) {
      return [{ label: '/stream.mp3', status: 'ok', detail: `200 · ${ct}` }];
    }
    return [{
      label: '/stream.mp3',
      status: res.ok ? 'warn' : 'fail',
      detail: `${res.status} · ${ct || 'no content-type'}`,
    }];
  } catch (e) {
    // A refused connection fails at once, so a timeout means something is there
    // but slow: warn rather than fail. The error's name says so, never its text.
    const reason = fetchErrorReason(e);
    const name = e instanceof Error ? e.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return [{
        label: '/stream.mp3',
        status: 'warn',
        detail: 'no answer within 3 s',
        hint: 'Icecast may still be starting. Check `subwave logs broadcast`.',
      }];
    }
    return [{
      label: '/stream.mp3',
      status: 'fail',
      detail: reason,
      hint: 'Icecast may be down. Check `subwave logs broadcast`.',
    }];
  }
}

async function checkWebDev(): Promise<Finding[]> {
  const out: Finding[] = [];

  // ControlCenter on :7700 is the macOS AirPlay Receiver, the most common false
  // collision, so name it.
  const holder = whoHolds7700();
  if (!holder) {
    out.push({
      label: ':7700',
      status: 'warn',
      detail: 'nothing listening',
      hint: 'Start it with `subwave start dev` or `subwave restart web-dev`.',
    });
    return out;
  }
  if (holder.command === 'ControlCenter') {
    out.push({
      label: ':7700',
      status: 'fail',
      detail: `held by ControlCenter (pid ${holder.pid}) — macOS AirPlay Receiver`,
      hint: 'Disable AirPlay Receiver in System Settings → General → AirDrop & Handoff, then restart web-dev.',
    });
    return out;
  }
  if (!isWebDevCommand(holder.command)) {
    out.push({
      label: ':7700',
      status: 'fail',
      detail: `held by ${holder.command} (pid ${holder.pid}) — not a node dev server`,
      hint: `Free :7700 (kill pid ${holder.pid}), then \`subwave restart web-dev\`.`,
    });
    return out;
  }

  // A mismatch means an outside-spawned `next dev`, so `subwave stop` has no
  // pid to consult.
  const trackedPid = readWebDevPid();
  out.push({
    label: ':7700',
    status: 'ok',
    detail: trackedPid === holder.pid
      ? `node pid ${holder.pid} · tracked`
      : `node pid ${holder.pid} · not started by this CLI`,
  });

  // Proves Next actually compiled and is serving, not just holding the socket.
  try {
    const res = await fetch('http://localhost:7700', {
      signal: AbortSignal.timeout(3000),
    });
    if (res.status > 0) {
      out.push({
        label: 'http://localhost:7700',
        status: 'ok',
        detail: `${res.status} ${res.statusText || ''}`.trim(),
      });
    } else {
      out.push({ label: 'http://localhost:7700', status: 'warn', detail: 'empty response' });
    }
  } catch (e) {
    const reason = fetchErrorReason(e);
    out.push({
      label: 'http://localhost:7700',
      status: 'fail',
      detail: reason,
      hint: `Next.js may still be compiling on first load — check \`${getWebDevLog()}\`.`,
    });
  }

  return out;
}

function checkState(): Finding[] {
  const out: Finding[] = [];
  const required = ['voice', 'jingles', 'sessions', 'logs', 'archive'];

  if (!existsSync(getStateDir())) {
    out.push({
      label: 'state/',
      status: 'fail',
      detail: 'missing',
      hint: 'Run `subwave setup` to create state dirs and write the root .env.',
    });
    return out;
  }

  if (!isWritable(getStateDir())) {
    out.push({
      label: 'state/',
      status: 'fail',
      detail: 'exists but not writable by this user',
      hint: 'Re-run setup with appropriate permissions (chown -R or `sudo … setup.sh`).',
    });
    return out;
  }
  out.push({ label: 'state/', status: 'ok', detail: 'writable' });

  for (const sub of required) {
    const path = resolve(getStateDir(), sub);
    if (!existsSync(path)) {
      out.push({ label: `state/${sub}`, status: 'warn', detail: 'missing — will be created on first write' });
    } else if (!isWritable(path)) {
      out.push({ label: `state/${sub}`, status: 'fail', detail: 'not writable' });
    } else {
      out.push({ label: `state/${sub}`, status: 'ok', detail: 'writable' });
    }
  }
  return out;
}

function checkContent(): Finding[] {
  const out: Finding[] = [];

  const autoPath = resolve(getStateDir(), 'auto.m3u');
  if (!existsSync(autoPath)) {
    out.push({
      label: 'auto.m3u',
      status: 'warn',
      detail: 'missing — controller writes this on first auto-refresh',
    });
  } else {
    const lines = readFileSync(autoPath, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    if (lines.length === 0) {
      out.push({
        label: 'auto.m3u',
        status: 'warn',
        detail: 'empty — autonomous fallback has nothing to play',
        hint: 'Trigger a refresh from /admin/settings or `POST /dj/refresh-playlist`.',
      });
    } else {
      out.push({ label: 'auto.m3u', status: 'ok', detail: `${lines.length} entries` });
    }
  }

  const jinglesM3u = resolve(getStateDir(), 'jingles.m3u');
  const jinglesDir = resolve(getStateDir(), 'jingles');
  if (!existsSync(jinglesM3u)) {
    out.push({
      label: 'jingles.m3u',
      status: 'warn',
      detail: 'missing — run `scripts/generate-jingles.sh` once the stack is up',
    });
  } else {
    const lines = readFileSync(jinglesM3u, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    if (lines.length === 0) {
      out.push({ label: 'jingles.m3u', status: 'warn', detail: 'empty — no station idents' });
    } else {
      // The M3U holds container paths (/var/sub-wave/jingles/…); map back to the
      // host's state/jingles to check the files exist.
      const missing: string[] = [];
      for (const line of lines) {
        const file = line.replace(/^\/var\/sub-wave\/jingles\//, '');
        const abs = resolve(jinglesDir, file);
        if (!existsSync(abs)) missing.push(file);
      }
      if (missing.length === 0) {
        out.push({ label: 'jingles.m3u', status: 'ok', detail: `${lines.length} jingles, all present` });
      } else {
        out.push({
          label: 'jingles.m3u',
          status: 'warn',
          detail: `${lines.length} listed, ${missing.length} missing on disk`,
          hint: `Missing: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ' …' : ''}`,
        });
      }
    }
  }

  return out;
}

function checkLogs(compose: ComposeStatus): Finding[] {
  const radioLog = resolve(getStateDir(), 'logs', 'radio.log');
  const TAIL_BYTES = 64 * 1024; // Liquidsoap is chatty; this covers minutes
  let tail: string | null = null;

  try {
    if (existsSync(radioLog)) tail = readTail(radioLog, TAIL_BYTES);
  } catch {
    // radio.log is mode 0600 owned by Liquidsoap's in-container uid, so the
    // host read can EACCES. `exec` runs as that uid and can read its own file.
  }

  if (tail === null && compose.env !== 'down' && compose.file) {
    const r = composeExec(compose.file, 'broadcast', [
      'tail', '-c', String(TAIL_BYTES), '/var/log/liquidsoap/radio.log',
    ]);
    if (r.ok) tail = r.stdout;
  }

  if (tail === null) {
    if (compose.env === 'down') {
      return [{ label: 'radio.log', status: 'skip', detail: 'stack down — no log to read' }];
    }
    if (!existsSync(radioLog)) {
      return [{ label: 'radio.log', status: 'skip', detail: 'no log yet — Liquidsoap writes it on boot' }];
    }
    return [{
      label: 'radio.log tail',
      status: 'warn',
      detail: 'unreadable on host and in container',
    }];
  }

  const lines = tail.split('\n').slice(-200);
  const errLine = /\[error\]|connection refused|Permission denied|Failed to connect/i;
  const errors = lines.filter((l) => errLine.test(l));
  if (errors.length === 0) {
    return [{ label: 'radio.log tail', status: 'ok', detail: 'no recent errors' }];
  }
  return [{
    label: 'radio.log tail',
    status: 'warn',
    detail: `${errors.length} error-shaped line(s) in last 200`,
    hint: errors.slice(0, 2).join(' | '),
  }];
}

// The last `bytes` of a file. radio.log is only rotated at boot, so on a
// long-running station it can be far too big to read whole.
export function readTail(path: string, bytes: number): string {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, bytes));
    const n = readSync(fd, buf, 0, buf.length, size - buf.length);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function isWritable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
