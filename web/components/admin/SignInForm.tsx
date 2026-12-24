'use client';

import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Input } from '../ui/input';
import { Button } from '../ui/button';
import { FieldGroup, Field, FieldDescription, FieldError } from '../ui/field';
import { lockRemaining } from '../../lib/admin-lock';
import type { SignInResult } from '../../lib/adminAuth';

export interface SignInFormProps {
  onSubmit: (user: string, pass: string) => Promise<SignInResult>;
  lockedUntil?: number | null;
}

export default function SignInForm({ onSubmit, lockedUntil = null }: SignInFormProps) {
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errId = useId();
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!lockedUntil) return;
    const id = setInterval(() => setTick(t => t + 1), 1_000);
    return () => clearInterval(id);
  }, [lockedUntil]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e?.preventDefault?.();
    if (!user || !pass || busy) return;
    setBusy(true);
    setErr(null);
    const res = await onSubmit(user, pass);
    // On success the gate swaps this form out; only handle failure here.
    if (res && !res.ok) {
      setErr(res.error ?? 'sign-in failed');
      setBusy(false);
    }
  };

  return (
    // aria-busy lives here, on the element that owns the pending state, rather
    // than being duplicated into every gate that renders this form.
    <form onSubmit={submit} aria-busy={busy} className="mx-auto max-w-[420px] border border-ink">
      <div className="border-b border-ink bg-bar px-4 py-2">
        <span className="v3-eyebrow text-[11px]">Admin sign-in</span>
      </div>
      <div className="p-5">
        <FieldGroup className="gap-3">
          <FieldDescription>
            The controller requires admin credentials for the admin panel.
            They&apos;re cached in this browser only.
          </FieldDescription>
          <Field>
            <Input
              type="text"
              autoComplete="username"
              placeholder="username"
              aria-label="Username"
              required
              value={user}
              onChange={e => setUser(e.target.value)}
              autoFocus
            />
          </Field>
          <Field data-invalid={err ? true : undefined}>
            <Input
              type="password"
              autoComplete="current-password"
              placeholder="password"
              aria-label="Password"
              required
              value={pass}
              onChange={e => setPass(e.target.value)}
              aria-invalid={err ? true : undefined}
              aria-describedby={err ? errId : undefined}
            />
            <FieldError id={errId}>{err}</FieldError>
          </Field>
          {/* The button stays live: a try can't extend the lock, and after a
              restart it is the way back in. */}
          {lockedUntil ? (
            <p role="alert" className="text-sm text-ink">
              Sign-in is locked for {lockRemaining(lockedUntil)} after too many wrong passwords, and
              the right one won&apos;t work until then. Restarting the controller clears it now.
            </p>
          ) : null}
          <Button type="submit" variant="accent" disabled={!user || !pass || busy}>
            {busy ? 'signing in…' : 'sign in'}
          </Button>
        </FieldGroup>
      </div>
    </form>
  );
}
