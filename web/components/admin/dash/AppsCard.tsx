'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Apple, KeyRound, Monitor, Smartphone } from 'lucide-react';
import { APP_STORE_URL, DESKTOP_DOWNLOAD_PATH, GOOGLE_PLAY_URL, STUDIO_PATH } from '../../../lib/appLinks';
import { Card } from '../ui';

// The dashboard's pointer to the apps: what each one is for, where to get it,
// and where a pairing code comes from. Operators who have read it can put it
// away; that is kept in this browser only, so it comes back on a new one. What
// the apps do is told in full on /studio; keep this card in step with it.

const HIDE_KEY = 'subwave.admin.appsCardHidden';

const linkClass = 'inline-flex items-center gap-1.5 font-bold text-ink underline underline-offset-2';

export function AppsCard() {
  // Hidden until the stored choice is read, so a dismissed card never flashes.
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(HIDE_KEY);
    } catch {
      // Storage refused (private mode): show the card.
    }
    setHidden(stored === '1');
  }, []);

  if (hidden) return null;

  const hide = () => {
    setHidden(true);
    try {
      window.localStorage.setItem(HIDE_KEY, '1');
    } catch {
      // Not kept; the card returns on the next visit.
    }
  };

  return (
    <Card
      title="Apps"
      foldKey="dash-apps"
      foldShut
      sub="run the station away from this page"
      right={
        <button type="button" className="caption cursor-pointer text-muted underline max-sm:min-h-9 max-sm:px-2" onClick={hide}>
          hide
        </button>
      }
    >
      <div className="grid gap-4 md:grid-cols-3">
        <div className="grid content-start gap-1.5">
          <div className="flex items-center gap-2 font-extrabold text-ink">
            <Monitor size={15} strokeWidth={2} aria-hidden="true" />
            Desktop app
          </div>
          <p className="text-[13px] text-muted">
            A player for macOS, Windows and Linux, with the Studio built in: the desk, the
            library, the on-air queue, a live mic, and the switch between Auto and Manual.
          </p>
          <Link href={DESKTOP_DOWNLOAD_PATH} target="_blank" rel="noopener noreferrer" className={linkClass}>
            Download it ↗
          </Link>
        </div>
        <div className="grid content-start gap-1.5">
          <div className="flex items-center gap-2 font-extrabold text-ink">
            <Smartphone size={15} strokeWidth={2} aria-hidden="true" />
            Phone and tablet app
          </div>
          <p className="text-[13px] text-muted">
            The listener app, with CarPlay, Android Auto and the watch. Sign in as the operator
            and it opens a console: the desk, the queue, the library, the host and the cart.
          </p>
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
              <Apple size={13} strokeWidth={2} aria-hidden="true" />
              App Store ↗
            </a>
            <a href={GOOGLE_PLAY_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
              Google Play ↗
            </a>
          </span>
        </div>
        <div className="grid content-start gap-1.5">
          <div className="flex items-center gap-2 font-extrabold text-ink">
            <KeyRound size={15} strokeWidth={2} aria-hidden="true" />
            Pair one
          </div>
          <p className="text-[13px] text-muted">
            Make a six-digit code, tick what that device may do, and type the code into the
            app. Each device holds its own key, and you can revoke one without touching the
            rest.
          </p>
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            <Link href="/admin/connect?tab=access" className={linkClass}>
              Make a pairing code
            </Link>
            <Link href={STUDIO_PATH} target="_blank" rel="noopener noreferrer" className={linkClass}>
              See what the Studio does ↗
            </Link>
          </span>
        </div>
      </div>
    </Card>
  );
}
