'use client';

// The first-run wizard; once setup is complete it falls through to an "already
// set up" card. Force-dynamic so the controller's /onboarding/status is checked
// per request and a stale "needs setup" view is never served.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import WizardShell from '@/components/onboarding/WizardShell';

const API_URL = process.env.NEXT_PUBLIC_API_URL || '/api';

type Status = { needsSetup: boolean; setupCompletedAt: string | null; hosted?: boolean };

// rerun=1 reopens the wizard; WizardShell and the save endpoint still require admin authentication.
function SetupPageInner() {
  const params = useSearchParams();
  const rerun = params.get('rerun') === '1';
  // A stage to open on (useWizard.ts openingStep); an unknown one is the first.
  const startAt = params.get('step');
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${API_URL}/onboarding/status`)
      .then(r => (r.ok ? r.json() : Promise.reject(`${r.status}`)))
      .then(setStatus)
      .catch(err => setError(String(err)));
  }, []);

  if (error) {
    return (
      <div role="alert" className="mx-auto max-w-2xl px-4 py-12">
        <h1 className="text-2xl font-semibold text-ink">Couldn&apos;t reach the controller</h1>
        <p className="mt-2 text-sm text-ink/70">
          Open <code>{API_URL}/onboarding/status</code> in another tab to confirm it&apos;s up. Error: <code>{error}</code>
        </p>
      </div>
    );
  }
  if (!status) return <div role="status" className="p-8 text-sm text-ink/60">Loading…</div>;
  if (status.needsSetup || rerun) {
    // Being set up for the first time: the wizard may offer guesses over its
    // defaults. `setupCompletedAt` alone can't say so, because a station set up
    // by the CLI or its environment never gets one; it has its music, though.
    // A named stage means setup was begun elsewhere and is still under way.
    const fresh = !status.setupCompletedAt && (status.needsSetup || startAt !== null);
    return <WizardShell hosted={status.hosted === true} fresh={fresh} startAt={startAt} />;
  }

  // Setup already complete.
  return (
    <div className="mx-auto max-w-2xl px-4 py-12">
      <h1 className="text-2xl font-semibold text-ink">SUB/WAVE is set up.</h1>
      <p className="mt-2 text-sm text-ink/70">
        Setup was finished
        {status.setupCompletedAt
          ? ` on ${new Date(status.setupCompletedAt).toLocaleString()}.`
          : '.'}{' '}
        Manage everything from the admin panel; read <Link href="/setup" className="bs-link">the setup docs</Link> if you want
        a deeper walk-through.
      </p>
      <div className="mt-6 flex gap-3">
        <Link
          href="/admin"
          className="rounded border border-ink bg-ink px-4 py-2 text-sm font-medium tracking-wide text-bg uppercase hover:opacity-90"
        >
          Admin
        </Link>
        <Link
          href="/listen"
          className="rounded border border-ink px-4 py-2 text-sm font-medium tracking-wide text-ink uppercase hover:bg-ink/10"
        >
          Player
        </Link>
        <Link
          href="/setup"
          className="rounded border border-ink/40 px-4 py-2 text-sm font-medium tracking-wide text-ink uppercase hover:bg-ink/10"
        >
          Docs
        </Link>
      </div>
      <p className="mt-6 text-sm text-ink/70">
        Changing music server, or switching the DJ to a hosted brain?{' '}
        <Link href="/onboarding?rerun=1" className="bs-link">Run the wizard again</Link>{' '}
        — it walks the same steps and overwrites what you confirm.
      </p>
    </div>
  );
}

// useSearchParams needs a Suspense boundary in the App Router.
export default function SetupPage() {
  return (
    <Suspense fallback={<div role="status" className="p-8 text-sm text-ink/60">Loading…</div>}>
      <SetupPageInner />
    </Suspense>
  );
}
