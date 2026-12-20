// The station's side of a SUB/WAVE account, for the wizard's Brain step: sign
// in by emailed code, read the DJ Brain key the account's subscription carries,
// or start a subscription. It is a relay and nothing else. The control plane
// (my.getsubwave.com, subwave-brain's /auth and /me) refuses a browser on
// another origin, so the wizard cannot ask it directly; the controller asks
// for it, server to server, with no Origin header.
//
// Nothing here is stored. The session token the control plane answers with
// goes back to the wizard, which keeps it in memory for the step and sends it
// with each later ask; the Brain key it reads is saved only by the ordinary
// POST /onboarding/save, like a key that was pasted.
//
// Every function answers `{ ok: false, error }` in words rather than throwing:
// an account service that is down must never wedge setup, which still has the
// pasted-key path and every other provider.

import { envUrl } from '../util/env.js';
import { fetchWithTimeout } from '../util/fetch-timeout.js';

/** The control plane. `SUBWAVE_CLOUD_URL` points development at another. */
export function cloudUrl(): string {
  return envUrl('SUBWAVE_CLOUD_URL', 'https://my.getsubwave.com').replace(/\/+$/, '');
}

export type CloudFail = { ok: false; error: string; status: number };

export interface CloudBrainPlan {
  tier: 'brain' | 'brain-voice';
  name: string;
  usd: { month: number; year: number };
  voiceHours: number;
}

export interface CloudBrainSub {
  tier: string;
  /** The plan includes the studio voice. */
  voice: boolean;
  key: string;
  baseUrl: string;
}

export interface CloudBrainAnswer {
  ok: true;
  email: string;
  /** The account's live DJ Brain subscription, or null when it has none. */
  sub: CloudBrainSub | null;
  /** The plans a subscription can be started on; empty when none can be. */
  plans: CloudBrainPlan[];
  /** Why a subscription cannot be started now; '' when it can. */
  closed: string;
}

type Fetch = typeof fetchWithTimeout;

async function ask(
  path: string,
  init: { method?: string; body?: unknown; session?: string },
  fetchImpl: Fetch,
): Promise<{ ok: true; body: any } | CloudFail> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.session) headers.authorization = `Bearer ${init.session}`;
  let res: Response;
  try {
    res = await fetchImpl(`${cloudUrl()}${path}`, {
      timeoutMs: 10_000,
      bodyDeadline: true,
      method: init.method ?? 'GET',
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    return { ok: false, status: 0, error: "Couldn't reach SUB/WAVE. Check the station's connection, then try again." };
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok) {
    const said = typeof body?.error === 'string' ? body.error : '';
    return { ok: false, status: res.status, error: said || `SUB/WAVE answered HTTP ${res.status}.` };
  }
  return { ok: true, body };
}

/** Asks for a sign-in code at `email`. */
export async function requestCode(email: string, fetchImpl: Fetch = fetchWithTimeout): Promise<{ ok: true } | CloudFail> {
  const r = await ask('/auth/request', { method: 'POST', body: { email } }, fetchImpl);
  if (!r.ok) return r.status === 400 ? { ...r, error: "That doesn't look like an email address." } : r;
  return { ok: true };
}

/** Trades the mailed code for a session. */
export async function verifyCode(
  email: string,
  code: string,
  fetchImpl: Fetch = fetchWithTimeout,
): Promise<{ ok: true; session: string } | CloudFail> {
  const r = await ask('/auth/verify', { method: 'POST', body: { email, code } }, fetchImpl);
  if (!r.ok) return r.status === 401 ? { ...r, error: "That code isn't right, or it has expired. Codes last 10 minutes." } : r;
  const session = typeof r.body?.token === 'string' ? r.body.token : '';
  if (!session) return { ok: false, status: 502, error: 'SUB/WAVE signed in but sent no session.' };
  return { ok: true, session };
}

/** The plans a /public/plans body offers for a DJ Brain. Pure. */
export function brainPlansFrom(body: unknown): CloudBrainPlan[] {
  const list = (body as { brain?: unknown } | null)?.brain;
  if (!Array.isArray(list)) return [];
  const out: CloudBrainPlan[] = [];
  for (const p of list as any[]) {
    const tier = p?.tier;
    const month = Number(p?.usd?.month);
    if ((tier !== 'brain' && tier !== 'brain-voice') || !Number.isFinite(month)) continue;
    out.push({
      tier,
      name: typeof p.name === 'string' && p.name ? p.name : tier === 'brain-voice' ? 'Brain Studio' : 'Brain',
      usd: { month, year: Number.isFinite(Number(p?.usd?.year)) ? Number(p.usd.year) : month * 12 },
      voiceHours: Number.isFinite(Number(p?.voiceHours)) ? Number(p.voiceHours) : 0,
    });
  }
  return out;
}

/** The account's DJ Brain: its key when it has a live subscription, and
 * otherwise the plans one can be started on. A session the control plane no
 * longer takes answers status 401. */
export async function brainOf(session: string, fetchImpl: Fetch = fetchWithTimeout): Promise<CloudBrainAnswer | CloudFail> {
  const [me, brain, plans] = await Promise.all([
    ask('/me', { session }, fetchImpl),
    ask('/me/brain', { session }, fetchImpl),
    ask('/public/plans', {}, fetchImpl),
  ]);
  if (!me.ok) return me;
  if (!brain.ok) return brain;
  const s = brain.body?.sub;
  const key = typeof s?.token === 'string' ? s.token : '';
  const sub: CloudBrainSub | null = key
    ? {
      tier: String(s.tier ?? ''),
      voice: s.tier === 'brain-voice',
      key,
      baseUrl: typeof s.baseUrl === 'string' && s.baseUrl ? s.baseUrl : `${cloudUrl()}/v1`,
    }
    : null;
  const closed = brain.body?.available === false
    ? 'The DJ Brain plan is not available right now.'
    : brain.body?.signupsPaused === true
      ? 'New DJ Brain signups are paused for now. The waitlist is at getsubwave.com.'
      : '';
  return {
    ok: true,
    email: typeof me.body?.email === 'string' ? me.body.email : '',
    sub,
    plans: plans.ok && !closed ? brainPlansFrom(plans.body) : [],
    closed,
  };
}

/** Starts a DJ Brain subscription: the Stripe Checkout address to open. */
export async function brainCheckout(
  session: string,
  tier: 'brain' | 'brain-voice',
  interval: 'month' | 'year',
  fetchImpl: Fetch = fetchWithTimeout,
): Promise<{ ok: true; checkoutUrl: string } | CloudFail> {
  const r = await ask('/me/brain/checkout', { method: 'POST', session, body: { tier, interval } }, fetchImpl);
  if (!r.ok) return r;
  const url = typeof r.body?.checkoutUrl === 'string' ? r.body.checkoutUrl : '';
  // Only ever a web page to open: the wizard puts this in a link.
  if (!/^https:\/\//.test(url)) return { ok: false, status: 502, error: 'SUB/WAVE sent no payment page.' };
  return { ok: true, checkoutUrl: url };
}
