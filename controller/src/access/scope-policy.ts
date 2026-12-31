// Which scope an admin route needs from an operator token (S6). One rule for
// every route behind requireAdmin, so a route added later needs no edit here
// to be safe: anything this does not recognise needs `admin`.
//
//   * A route carrying `operatorOnAir` is an on-air press (the inventory
//     auto-return.test.ts and operator-lines.test.ts keep exact): `air`, unless
//     it is a takeover (`shows`).
//   * Takeovers and the schedule, `/shows…` and `/schedule…`: `shows`.
//   * The mixer and the streams: `stream`.
//   * Any other read: `read`, except the sensitive ones below, which hold
//     credentials, other people's data or code: `admin`.
//   * Any other write: `admin`.
//
// The admin password passes every route; a token with `admin` passes every
// route but nothing the password alone may do (making tokens, installing music
// source plugins, trusting a skill's code: those routes refuse a token). `mic` is reserved for the live mic (S20).
//
// Pure: no request, settings or store imports.

import type { TokenScope } from '../schemas/access.js';

/** What a route needs: a scope, or `token` for "any valid token" (a token
 *  reading or unpairing itself). */
export type RouteNeed = TokenScope | 'token';

const STREAM = new Set(['POST /restart-mixer', 'POST /stream-stop', 'POST /stream-start']);

/** Reads that need `admin`: settings and secrets, backups, debug and logs, the
 *  station list, webhooks, integrations, skill code, persona bundles, the
 *  database maintenance card (state-dir paths, rollback copies, free disk) and
 *  the listeners' own connections (address, user agent, country). */
const SENSITIVE_READ = [
  /^\/settings(\/|$)/,
  /^\/backup(\/|$)/,
  /^\/library\/db-maintenance(\/|$)/,
  /^\/debug(\/|$)/,
  /^\/sessions$/,
  /^\/requests$/,
  /^\/listeners\/connections$/,
  /^\/doctor(\/|$)/,
  /^\/system$/,
  /^\/stations(\/|$)/,
  /^\/webhooks(\/|$)/,
  /^\/connect(\/|$)/,
  /^\/tokens(\/|$)/,
  /^\/dj\/skills\/[^/]+\/(export|file|tool\/pending)$/,
  /^\/personas\/[^/]+\/export$/,
];

/** The scope a token needs for `method` on the route pattern `path` (Express's
 *  `req.route.path`, e.g. `/dj/queue/:trackId`). */
export function routeNeed({ method, path, onAir }: { method: string; path: string; onAir: boolean }): RouteNeed {
  const m = method.toUpperCase();
  if (path === '/tokens/me') return 'token';
  if (/^\/(shows|schedule)(\/|$)/.test(path)) return m === 'GET' || m === 'HEAD' ? 'read' : 'shows';
  if (onAir) return 'air';
  if (STREAM.has(`${m} ${path}`)) return 'stream';
  if (m === 'GET' || m === 'HEAD') return SENSITIVE_READ.some(r => r.test(path)) ? 'admin' : 'read';
  return 'admin';
}

/** Whether `scopes` meet `need`. `admin` meets every scope. */
export function scopesMeet(scopes: readonly TokenScope[], need: RouteNeed): boolean {
  if (need === 'token') return true;
  return scopes.includes('admin') || scopes.includes(need);
}
