'use client';

// SUB/WAVE Cloud in the Brain step, without a key to fetch and paste: sign in
// with a code by email, and the account's DJ Brain key comes back into the
// step. An account with no DJ Brain picks a plan, pays at Stripe in another
// tab, and the step waits for the subscription to land.
//
// Every ask goes through the station (POST /onboarding/cloud/*, the relay in
// controller/src/setup/cloud-account.ts): the account service refuses a
// browser on another origin. The session it answers with lives in this
// component's state and nowhere else, so leaving the step signs out here.
// The key field under this panel stays, for a key already in hand.

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { AdminAuth } from '@/lib/adminAuth';
import { ChoiceCards } from './ChoiceCards';

interface Plan {
  tier: 'brain' | 'brain-voice';
  name: string;
  usd: { month: number; year: number };
  voiceHours: number;
}

interface BrainAnswer {
  ok: boolean;
  error?: string;
  status?: number;
  email?: string;
  sub?: { tier: string; voice: boolean; key: string } | null;
  plans?: Plan[];
  closed?: string;
}

type Phase =
  | { at: 'email' }
  | { at: 'code' }
  | { at: 'plans'; plans: Plan[]; closed: string }
  | { at: 'paying'; url: string }
  | { at: 'done'; plan: string; voice: boolean };

const LABEL = 'font-mono text-[11px] font-bold tracking-[0.18em] text-ink uppercase';

/** What a plan costs, in a line. */
export function planPrice(plan: Plan, interval: 'month' | 'year'): string {
  return interval === 'year' ? `$${plan.usd.year} a year` : `$${plan.usd.month} a month`;
}

/** What a plan is, under its name. */
export function planBody(plan: Plan, interval: 'month' | 'year'): string {
  const voice = plan.tier === 'brain-voice'
    ? `The model and the studio voice${plan.voiceHours ? `, ${plan.voiceHours} voice hours a month` : ''}.`
    : "The model. The DJ speaks with this station's own voice.";
  return `${planPrice(plan, interval)}. ${voice}`;
}

export function CloudSignIn({
  adminFetch,
  onKey,
}: {
  adminFetch: AdminAuth['adminFetch'];
  /** The account's DJ Brain key, once there is one. */
  onKey: (key: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>({ at: 'email' });
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [session, setSession] = useState('');
  const [tier, setTier] = useState<Plan['tier']>('brain-voice');
  const [interval, setIntervalChoice] = useState<'month' | 'year'>('month');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const post = async (path: string, body: unknown): Promise<BrainAnswer & { session?: string; checkoutUrl?: string }> => {
    try {
      const r = await adminFetch(`/onboarding/cloud/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
      const j = (await r.json().catch(() => ({}))) as BrainAnswer & { session?: string; checkoutUrl?: string };
      return r.ok ? j : { ok: false, error: j.error || `the station answered HTTP ${r.status}` };
    } catch {
      return { ok: false, error: 'Could not reach the station.' };
    }
  };

  /** Runs one ask with the busy state around it. */
  const during = async (work: () => Promise<void>) => {
    setBusy(true);
    setNotice('');
    try {
      await work();
    } finally {
      if (live.current) setBusy(false);
    }
  };

  /** Reads the account's DJ Brain and moves to what follows from it. True
   * once the key is in place. */
  const readBrain = async (withSession: string, quiet = false): Promise<boolean> => {
    const b = await post('brain', { session: withSession });
    if (!live.current) return false;
    if (!b.ok) {
      if (b.status === 401) {
        setSession('');
        setPhase({ at: 'email' });
        setNotice('That sign-in has ended. Sign in again.');
      } else if (!quiet) setNotice(b.error || 'SUB/WAVE did not answer.');
      return false;
    }
    if (b.sub?.key) {
      onKey(b.sub.key);
      setPhase({ at: 'done', plan: b.sub.voice ? 'Brain Studio' : 'Brain', voice: b.sub.voice });
      return true;
    }
    if (!quiet) setPhase({ at: 'plans', plans: b.plans ?? [], closed: b.closed ?? '' });
    return false;
  };

  // While the payment page is open in another tab, the account is asked
  // every 4 s until its subscription is there.
  const paying = phase.at === 'paying';
  useEffect(() => {
    if (!paying || !session) return;
    const timer = setInterval(() => void readBrain(session, true), 4000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one poll per payment, on the session it began with
  }, [paying, session]);

  const sendCode = () => during(async () => {
    const r = await post('request', { email });
    if (!live.current) return;
    if (!r.ok) return setNotice(r.error || 'The code could not be sent.');
    setCode('');
    setPhase({ at: 'code' });
  });

  const signIn = () => during(async () => {
    const r = await post('verify', { email, code });
    if (!live.current) return;
    if (!r.ok || !r.session) return setNotice(r.error || 'That did not sign in.');
    setSession(r.session);
    await readBrain(r.session);
  });

  const pay = () => during(async () => {
    const r = await post('checkout', { session, tier, interval });
    if (!live.current) return;
    if (!r.ok || !r.checkoutUrl) return setNotice(r.error || 'The payment page could not be opened.');
    setPhase({ at: 'paying', url: r.checkoutUrl });
    // A new tab opened after an await is a pop-up to most browsers; the link
    // below is the way through when this one is blocked.
    window.open(r.checkoutUrl, '_blank', 'noopener');
  });

  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim());

  return (
    <section aria-label="SUB/WAVE account" className="grid gap-3 border border-ink bg-bg p-4">
      {phase.at === 'email' && (
        <>
          <p className="text-sm text-ink">
            Sign in to SUB/WAVE, or make an account, with a code sent to your email. No password, and no key to copy.
          </p>
          <div className="flex flex-col gap-1">
            <label htmlFor="cloud-email" className={LABEL}>Your email</label>
            <div className="flex flex-wrap items-stretch gap-2">
              <Input
                id="cloud-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  if (emailOk && !busy) void sendCode();
                }}
                placeholder="you@example.com"
                className="max-w-[320px] flex-1"
              />
              <Button type="button" variant="solid" onClick={() => void sendCode()} disabled={!emailOk || busy}>
                {busy ? 'Sending…' : 'Send a code'}
              </Button>
            </div>
          </div>
        </>
      )}

      {phase.at === 'code' && (
        <>
          <p className="text-sm text-ink">A 6-digit code is on its way to {email.trim().toLowerCase()}. It lasts 10 minutes.</p>
          <div className="flex flex-col gap-1">
            <label htmlFor="cloud-code" className={LABEL}>Sign-in code</label>
            <div className="flex flex-wrap items-stretch gap-2">
              <Input
                id="cloud-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  if (code.length === 6 && !busy) void signIn();
                }}
                placeholder="000000"
                className="max-w-[160px] font-mono tracking-[0.3em]"
              />
              <Button type="button" variant="solid" onClick={() => void signIn()} disabled={code.length !== 6 || busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </Button>
              <Button type="button" variant="outline" onClick={() => { setNotice(''); setPhase({ at: 'email' }); }} disabled={busy}>
                Use another email
              </Button>
            </div>
          </div>
        </>
      )}

      {phase.at === 'plans' && (
        <>
          <p className="text-sm text-ink">
            Signed in as {email.trim().toLowerCase()}. This account has no DJ Brain yet.
            {phase.plans.length > 0 ? ' Pick a plan; you pay at Stripe, in another tab, and the key arrives here.' : ''}
          </p>
          {phase.closed && <p role="status" className="text-sm text-muted">{phase.closed}</p>}
          {phase.plans.length > 0 && (
            <>
              <ChoiceCards
                label="DJ Brain plan"
                value={phase.plans.some((p) => p.tier === tier) ? tier : phase.plans[0]!.tier}
                onChange={setTier}
                options={phase.plans.map((p) => ({ value: p.tier, title: p.name, body: planBody(p, interval) }))}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="solid" onClick={() => void pay()} disabled={busy}>
                  {busy ? 'Opening…' : 'Continue to payment'}
                </Button>
                <Button type="button" variant="outline" onClick={() => setIntervalChoice(interval === 'month' ? 'year' : 'month')} disabled={busy}>
                  {interval === 'month' ? 'Show yearly prices' : 'Show monthly prices'}
                </Button>
              </div>
            </>
          )}
        </>
      )}

      {phase.at === 'paying' && (
        <>
          <p role="status" className="text-sm text-ink">
            Waiting for the payment. The page is open in another tab; the key arrives here as soon as it goes through.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline">
              <a href={phase.url} target="_blank" rel="noreferrer">Open the payment page again</a>
            </Button>
            <Button type="button" variant="outline" onClick={() => void during(async () => { await readBrain(session); })} disabled={busy}>
              I&apos;ve paid, check now
            </Button>
          </div>
        </>
      )}

      {phase.at === 'done' && (
        <p role="status" className="text-sm text-ink">
          ✓ Signed in as {email.trim().toLowerCase()}. Your {phase.plan} key is in place
          {phase.voice ? ', and it includes the studio voice.' : '; the DJ speaks with this station’s own voice.'}
        </p>
      )}

      {notice && <p role="alert" className="text-sm text-destructive">{notice}</p>}
    </section>
  );
}
