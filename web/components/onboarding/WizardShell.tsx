'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AdminQueryProvider from '@/components/admin/AdminQueryProvider';
import SignInForm from '@/components/admin/SignInForm';
import { Button } from '@/components/ui/button';
import { useWizard, STEP_LABELS } from './useWizard';
import { DjStep, LlmStep, NavidromeStep, ReviewStep, TtsStep } from './steps';
import { SignalChain } from './SignalChain';
import OnAir from './OnAir';
import { hasMusic, musicFailed } from './wizardMusic';

// Outer chrome for the first-run wizard: sign-in gate (admin creds from .env),
// the signal chain, the step's body, Back. The last step calls `onDone`, and
// the wizard gives way to the station playing (OnAir).
export default function WizardShell({
  hosted = false,
  fresh = false,
  startAt = null,
}: {
  hosted?: boolean;
  fresh?: boolean;
  /** A stage to open on, from `?step=`. */
  startAt?: string | null;
}) {
  const w = useWizard(hosted, fresh, startAt);
  const [done, setDone] = useState(false);

  // Each stage opens at its top: a long stage left scrolled down would open
  // the next one halfway, with the chain out of sight.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [w.stepIdx, done]);

  if (!w.auth.hydrated) {
    return <div className="p-8 text-sm text-muted">Loading…</div>;
  }
  if (!w.auth.auth) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <p className="font-mono text-[11px] font-bold tracking-eyebrow text-vermilion uppercase">SUB/WAVE · sound check</p>
        <h1 className="mt-1 font-display text-2xl font-bold text-ink">Let&apos;s get your station on air</h1>
        <p className="mt-2 text-sm text-muted">
          A few minutes: name it, point it at your music, pick who talks, and listen.
        </p>
        <p className="mt-4 mb-6 text-sm text-muted">
          {hosted ? (
            <>First, sign in with the station&apos;s admin username and password from your SUB/WAVE account.</>
          ) : (
            <>
              First, sign in as the station&apos;s operator: the <code>ADMIN_USER</code> and{' '}
              <code>ADMIN_PASS</code> from the install&apos;s <code>.env</code>.
            </>
          )}
        </p>
        <SignInForm onSubmit={w.auth.signIn} lockedUntil={w.auth.lockedUntil} />
      </div>
    );
  }

  // A step fills its form in once, when it opens, so none opens before the
  // saved station is known (useWizard.ts stationRead).
  if (!w.stationRead) {
    return (
      <div role="status" className="p-8 text-sm text-muted">
        {w.stationError ? `Couldn't read the station's settings (${w.stationError}). Trying again…` : 'Loading…'}
      </div>
    );
  }

  if (done) {
    return (
      <AdminQueryProvider key={w.auth.auth}>
        <OnAir
          stationName={w.data.dj.stationName}
          hosted={hosted}
          noMusic={!hasMusic(w.data.music, w.data.navidrome, w.data.saved.navidrome) || musicFailed(w.data.music, w.data.navidromeTest)}
        />
      </AdminQueryProvider>
    );
  }

  const body =
    w.step === 'navidrome' ? <NavidromeStep w={w} /> :
    w.step === 'llm' ? <LlmStep w={w} /> :
    w.step === 'tts' ? <TtsStep w={w} /> :
    w.step === 'dj' ? <DjStep w={w} /> :
    <ReviewStep w={w} onDone={() => setDone(true)} />;

  return (
    <AdminQueryProvider key={w.auth.auth}>
      <div className="mx-auto max-w-2xl px-4 py-10">
        <div className="mb-6">
          <p className="font-mono text-[11px] font-bold tracking-eyebrow text-vermilion uppercase">
            SUB/WAVE · sound check
          </p>
          <h1 className="mt-1 font-display text-2xl font-bold text-ink">
            {w.step ? STEP_LABELS[w.step] : ''}
            <span className="ml-2 align-middle font-mono text-xs font-normal text-ink-faint">
              {w.stepIdx + 1} of {w.steps.length}
            </span>
          </h1>
        </div>

        <SignalChain steps={w.steps} current={w.stepIdx} reached={w.reached} onGo={w.goto} />

        {w.step && w.retype.includes(w.step) && (
          <p role="status" className="mb-3 border-l-2 border-vermilion bg-accent-soft px-4 py-2 text-sm text-ink">
            The page was reloaded. Your answers are still here, but passwords and keys aren&apos;t kept: type this one again.
          </p>
        )}
        <div className="border border-ink bg-surface p-6">{body}</div>

        {/* Each step owns its validated submit button. A shell-level Next would bypass validation. */}
        <div className="mt-6 flex items-center gap-3">
          <Button variant="outline" onClick={w.back} disabled={w.stepIdx === 0}>
            ← Back
          </Button>
          {w.step === 'review' && (
            <Link href="/setup" className="bs-link text-xs text-muted">
              read the docs instead
            </Link>
          )}
        </div>
      </div>
    </AdminQueryProvider>
  );
}
