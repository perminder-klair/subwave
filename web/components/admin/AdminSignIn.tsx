'use client';

import { useCallback, useState } from 'react';
import { cn } from '@/lib/cn';
import { useStationFeed } from '@/hooks/useStationFeed';
import type { SignInResult } from '@/lib/adminAuth';
import { ConsoleDrawing } from './AdminLoading';
import SignInForm, { type SignInFormProps } from './SignInForm';

/** The console's signed-out page: which station this is and whether it is on
 *  air (public reads only), the form, and where the credentials live. */
export default function AdminSignIn({
  onSubmit,
  lockedUntil,
  hosted = false,
}: SignInFormProps & { hosted?: boolean }) {
  // The desk stays in construction lines until there is something to check.
  const [checking, setChecking] = useState(false);
  const submit = useCallback(
    async (user: string, pass: string): Promise<SignInResult> => {
      setChecking(true);
      try {
        return await onSubmit(user, pass);
      } finally {
        setChecking(false);
      }
    },
    [onSubmit],
  );

  return (
    <main className="mx-auto grid w-full max-w-[400px] grid-cols-1 gap-5">
      <div className="grid grid-cols-1 justify-items-center gap-2 text-center">
        <ConsoleDrawing inking={checking} className="w-[116px] sm:w-[160px]" />
        <StationLine />
      </div>
      <SignInForm onSubmit={submit} lockedUntil={lockedUntil} />
      <details className="text-[13px] leading-relaxed text-muted">
        <summary className="w-fit cursor-pointer py-1 text-ink underline-offset-4 hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none">
          Can&apos;t sign in?
        </summary>
        {hosted ? (
          <p className="mt-1">
            Use the station&apos;s admin username and password from your SUB/WAVE account.
          </p>
        ) : (
          <p className="mt-1">
            The username and password are <code>ADMIN_USER</code> and <code>ADMIN_PASS</code> in
            the <code>.env</code> file on the station&apos;s server, or in the container&apos;s
            settings on Unraid. After changing them, recreate the controller to apply them.
          </p>
        )}
      </details>
    </main>
  );
}

function StationLine() {
  const { dj, nowPlaying, streamOnline } = useStationFeed();
  const name = typeof dj?.station === 'string' ? dj.station.trim() : '';
  const track = [nowPlaying?.artist, nowPlaying?.title].filter(Boolean).join(' – ');
  const onAir = !!nowPlaying?.title;
  return (
    <>
      <h1 className="max-w-full font-display text-2xl leading-tight font-bold break-words text-ink">
        {name || 'SUB/WAVE'}
      </h1>
      {/* Holds its line before the first answer, so the form never jumps. */}
      <p className="flex h-5 max-w-full items-center gap-2 text-[13px] text-muted">
        {(onAir || streamOnline === false) && (
          <>
            <span
              aria-hidden="true"
              className={cn('size-2 shrink-0 rounded-full', onAir ? 'bg-[var(--accent)]' : 'bg-[var(--muted)]')}
            />
            <span className="truncate">{onAir ? `On air: ${track}` : 'Off air'}</span>
          </>
        )}
      </p>
    </>
  );
}
