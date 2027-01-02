// How the chat reads and changes the station: through its own admin routes, over
// loopback, with the credentials of the operator who is typing (as routes/mcp.ts
// does). So an action here passes the same validation, refusals and booth lines
// as the button it stands for, and can never do more than the operator could.

import { config } from '../../config.js';
import { fetchWithTimeout } from '../../util/fetch-timeout.js';

export interface StationApi {
  get(path: string): Promise<any>;
  send(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<any>;
}

/** The station said no, in its own words. */
export class StationRefused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'StationRefused';
    this.status = status;
  }
}

const READ_TIMEOUT_MS = 20_000;
// Generating jingles renders every clip before it answers.
const WRITE_TIMEOUT_MS = 180_000;

export function loopbackStation({ authorization, ip }: { authorization?: string; ip: string }): StationApi {
  const base = `http://127.0.0.1:${config.server.port}`;
  async function call(method: string, path: string, body?: unknown): Promise<any> {
    const res = await fetchWithTimeout(`${base}${path}`, {
      method,
      headers: {
        ...(authorization ? { authorization } : {}),
        // Without it every chat shares one loopback rate-limit bucket.
        'x-forwarded-for': ip,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      timeoutMs: method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS,
      bodyDeadline: true,
    });
    const answer: any = await res.json().catch(() => null);
    if (!res.ok) throw new StationRefused(res.status, String(answer?.error || answer?.message || `the station answered ${res.status}`));
    return answer;
  }
  return {
    get: (path) => call('GET', path),
    send: (method, path, body) => call(method, path, body ?? {}),
  };
}
