'use client';

// The Appearance menu's last section on the player: where a listener finds the
// phone and desktop apps, with the one for the device in their hand first. The
// apps open on the public station, not this one, so it also gives the address
// to add. Rendered only inside the open menu, so it can read the browser as it
// renders. Links open in a new tab: following one must never stop the music.

import { useState } from 'react';
import { Apple, ArrowUpRight, Check, Copy, Monitor, Smartphone, type LucideIcon } from 'lucide-react';
import { APP_STORE_URL, DESKTOP_DOWNLOAD_PATH, GOOGLE_PLAY_URL } from '@/lib/appLinks';
import { cn } from '@/lib/cn';
import { detectOs, type VisitorOs } from '@/lib/desktopDownloads';
import { isIOSDevice } from '@/lib/platform';
import { stationAddress, useStationOrigin } from '@/lib/stationOrigin';

interface AppLink {
  href: string;
  label: string;
  where: string;
  icon: LucideIcon;
  fits: readonly VisitorOs[];
}

const APPS: readonly AppLink[] = [
  { href: APP_STORE_URL, label: 'iPhone · iPad', where: 'App Store', icon: Apple, fits: ['ios'] },
  { href: GOOGLE_PLAY_URL, label: 'Android', where: 'Google Play', icon: Smartphone, fits: ['android'] },
  { href: DESKTOP_DOWNLOAD_PATH, label: 'Desktop', where: 'Mac · Win · Linux', icon: Monitor, fits: ['mac', 'windows', 'linux'] },
];

export default function GetTheApps() {
  const origin = useStationOrigin();
  const [copied, setCopied] = useState(false);
  // An iPad asking for desktop sites calls itself a Mac.
  const os = isIOSDevice() ? 'ios' : detectOs(navigator.userAgent);
  const apps = [...APPS].sort((a, b) => Number(b.fits.includes(os)) - Number(a.fits.includes(os)));
  const address = stationAddress(origin, window.location.origin);
  // Browsers offer the clipboard over https (and localhost) only; elsewhere the
  // address still selects whole with one tap.
  const canCopy = !!navigator.clipboard;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Refused: the address is there to select.
    }
  };

  return (
    <section className="grid gap-1.5" aria-labelledby="appearance-apps">
      <div className="flex items-center justify-between gap-3 border-b border-soft-border px-1 pb-1">
        <span id="appearance-apps" className="v3-eyebrow text-[10px] tracking-[0.3em]">Get the app</span>
        <span className="shrink-0 text-[9px] tracking-[0.2em] text-muted uppercase">Free to listen</span>
      </div>
      <div className="mx-1 mt-1.5 grid grid-cols-3 gap-2">
        {apps.map(app => {
          const mine = app.fits.includes(os);
          const Icon = app.icon;
          return (
            <a
              key={app.href}
              href={app.href}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                'v3-focus group flex min-w-0 flex-col items-start gap-1.5 border px-2 py-2 text-ink no-underline transition-colors duration-150 sm:flex-row sm:items-center sm:gap-2.5 sm:px-3',
                mine ? 'border-vermilion bg-[var(--accent-soft)]' : 'border-ink bg-bg hover:bg-[var(--overlay)]',
              )}
            >
              <Icon className={cn('size-4 shrink-0', mine ? 'text-vermilion' : 'text-muted')} aria-hidden="true" />
              <span className="grid w-full min-w-0 flex-1 gap-0.5">
                <span className={cn('truncate text-[9px] font-bold tracking-[0.02em] uppercase sm:text-[10px] sm:tracking-[0.14em]', mine && 'text-vermilion')}>
                  {app.label}
                </span>
                <span className="truncate text-[10px] leading-[1.3] text-muted">{app.where}</span>
              </span>
              <ArrowUpRight className="hidden size-3.5 shrink-0 text-muted group-hover:text-ink sm:block" aria-hidden="true" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          );
        })}
      </div>
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pt-0.5 text-[10px] leading-[1.4] text-muted">
        <span>To hear this station in the app, add its address:</span>
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <code className="font-mono font-bold break-all text-ink select-all">{address}</code>
          {canCopy && (
            <button
              type="button"
              onClick={() => void copy()}
              aria-label="Copy the station address"
              title="Copy"
              className="v3-focus -my-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-muted hover:text-ink"
            >
              {copied ? <Check className="size-3.5 text-vermilion" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
            </button>
          )}
          <span className="sr-only" role="status">{copied ? 'Copied' : ''}</span>
        </span>
      </p>
    </section>
  );
}
