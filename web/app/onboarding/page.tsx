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

const RETRY_MS = 3000;
// Failures in a row before the page says something is wrong: about a minute.
const PATIENT_TRIES = 20;

type Status = { needsSetup: boolean; setupCompletedAt: string | null; hosted?: boolean };

// rerun=1 reopens the wizard; WizardShell and the save endpoint still require admin authentication.
function SetupPageInner() {
  const params = useSearchParams();
  const rerun = params.get('rerun') === '1';
  // A stage to open on (useWizard.ts openingStep); an unknown one is the first.
  const startAt = params.get('step');
  const [status, setStatus] = useState<Status | null>(null);
  // The last failed ask, and how many failed in a row.
  const [down, setDown] = useState<{ error: string; tries: number } | null>(null);

  // Asked until it answers: right after an install or an update the page is up
  // before the controller is.
  useEffect(() => {
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const r = await fetch(`${API_URL}/onboarding/status`, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const answer = (await r.json()) as Status;
        if (live) setStatus(answer);
      } catch (err: unknown) {
        if (!live) return;
        const error = err instanceof Error ? err.message : String(err);
        setDown((d) => ({ error, tries: (d?.tries ?? 0) + 1 }));
        retry = setTimeout(() => void ask(), RETRY_MS);
      }
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, []);

  if (!status && down) {
    const long = down.tries > PATIENT_TRIES;
    return (
      <div role={long ? 'alert' : 'status'} className="mx-auto max-w-2xl px-4 py-12">
        <h1 className="text-2xl font-semibold text-ink">{long ? "Couldn't reach the controller" : 'The station is starting'}</h1>
        <p className="mt-2 text-sm text-ink/70">
          {long ? (
            <>
              Still trying every few seconds. Open <code>{API_URL}/onboarding/status</code> in another tab to confirm it&apos;s up. Error:{' '}
              <code>{down.error}</code>
            </>
          ) : (
            'This can take a minute after an install or an update. Setup opens here as soon as it answers.'
          )}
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
