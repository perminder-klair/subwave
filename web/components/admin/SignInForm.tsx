'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Input } from '../ui/input';
import { Button } from '../ui/button';
import { FieldGroup, Field, FieldDescription, FieldError, FieldLabel } from '../ui/field';
import { Spinner } from '../ui/spinner';
import { lockRemaining } from '../../lib/admin-lock';
import type { SignInResult } from '../../lib/adminAuth';

export interface SignInFormProps {
  onSubmit: (user: string, pass: string) => Promise<SignInResult>;
  lockedUntil?: number | null;
}

export default function SignInForm({ onSubmit, lockedUntil = null }: SignInFormProps) {
  const [failure, setFailure] = useState<{ message: string; rejected: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const passRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!lockedUntil) return;
    const timer = setInterval(() => setTick(t => t + 1), 1_000);
    return () => clearInterval(timer);
  }, [lockedUntil]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    // Read from the form, not from state: a browser's autofill can fill both
    // fields without the change event a controlled input waits for. The same
    // goes for the button, which stays live and leaves empty fields to `required`.
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setFailure(null);
    // Password managers offer to save only a field that is a password again.
    setShown(false);
    const res = await onSubmit(String(data.get('username') ?? ''), String(data.get('password') ?? ''));
    // On success the gate swaps this form out; only handle failure here.
    if (res.ok) return;
    setBusy(false);
    setFailure(res.error ? { message: res.error, rejected: !!res.rejected } : null);
    if (res.rejected) {
      passRef.current?.focus();
      passRef.current?.select();
    }
  };

  const readCapsLock = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState('CapsLock'));
  const clearFailure = () => setFailure(null);

  const userId = `${id}-username`;
  const passId = `${id}-password`;
  const errorId = `${id}-error`;
  const invalid = failure?.rejected
    ? { 'aria-invalid': true, 'aria-describedby': errorId }
    : undefined;

  return (
    // aria-busy lives here, on the element that owns the pending state, rather
    // than being duplicated into every gate that renders this form.
    <form onSubmit={submit} aria-busy={busy} className="mx-auto w-full max-w-[420px] border border-ink bg-surface">
      <div className="border-b border-ink bg-bar px-5 py-2.5">
        <h2 className="v3-eyebrow text-[11px]">Admin sign-in</h2>
      </div>
      <FieldGroup className="gap-4 p-5">
        <Field className="gap-2">
          <FieldLabel htmlFor={userId}>Username</FieldLabel>
          <Input
            id={userId}
            name="username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            autoFocus
            onChange={clearFailure}
            {...invalid}
          />
        </Field>
        <Field className="gap-2">
          <FieldLabel htmlFor={passId}>Password</FieldLabel>
          <div className="relative">
            <Input
              ref={passRef}
              id={passId}
              name="password"
              type={shown ? 'text' : 'password'}
              autoComplete="current-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              className="pr-16"
              onChange={clearFailure}
              onKeyDown={readCapsLock}
              onKeyUp={readCapsLock}
              onBlur={() => setCapsLock(false)}
              {...invalid}
            />
            <button
              type="button"
              // Keeps the caret, and a phone's keyboard, in the field.
              onPointerDown={e => e.preventDefault()}
              onMouseDown={e => e.preventDefault()}
              onClick={() => setShown(s => !s)}
              className="absolute inset-y-0 right-0 cursor-pointer px-3 text-[12px] text-muted hover:text-ink focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            >
              {shown ? 'Hide' : 'Show'}
              <span className="sr-only"> password</span>
            </button>
          </div>
          {capsLock && (
            <p role="status" className="text-[13px] text-ink">
              Caps Lock is on.
            </p>
          )}
        </Field>
        {failure && <FieldError id={errorId} className="text-balance">{failure.message}</FieldError>}
        {/* The button stays live: a try can't extend the lock, and after a
            restart it is the way back in. */}
        {lockedUntil ? (
          <p role="alert" className="border-l-2 border-destructive pl-3 text-sm text-ink">
            Sign-in is locked for {lockRemaining(lockedUntil)} after too many wrong passwords, and
            the right one won&apos;t work until then. Restarting the controller clears it now.
          </p>
        ) : null}
        {/* aria-disabled, not disabled, so focus isn't dropped mid-check. */}
        <Button
          type="submit"
          variant="accent"
          size="lg"
          aria-disabled={busy}
          className="w-full aria-disabled:cursor-progress aria-disabled:opacity-70"
        >
          {busy && <Spinner aria-hidden="true" />}
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
        <FieldDescription className="text-[13px]">
          You stay signed in on this browser until you sign out.
        </FieldDescription>
      </FieldGroup>
    </form>
  );
}
