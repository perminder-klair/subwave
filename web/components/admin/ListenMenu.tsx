'use client';

import Link from 'next/link';
import { Apple, ArrowRight, ArrowUpRight, ChevronDown, Headphones, KeyRound, Monitor, Smartphone } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { APP_STORE_URL, DESKTOP_DOWNLOAD_PATH, GOOGLE_PLAY_URL, STUDIO_PATH } from '../../lib/appLinks';
import type { ComponentType } from 'react';

// The admin header's Listen menu, in three bands: hear the station now (the
// accent, the one thing most people open it for), get an app, and run the
// station from one. The dashboard's Apps card (dash/AppsCard.tsx) says what
// each app is for; /studio tells it in full.

type Icon = ComponentType<{ size?: number; strokeWidth?: number; className?: string; 'aria-hidden'?: boolean | 'true' }>;

const APPS: { href: string; label: string; where: string; icon: Icon }[] = [
  { href: APP_STORE_URL, label: 'iPhone · iPad', where: 'App Store', icon: Apple },
  { href: GOOGLE_PLAY_URL, label: 'Android', where: 'Google Play', icon: Smartphone },
  { href: DESKTOP_DOWNLOAD_PATH, label: 'Desktop', where: 'Mac · Win · Linux', icon: Monitor },
];

const bandLabel = 'px-0 py-0 font-mono text-[10px] font-bold tracking-[0.16em] uppercase';

export default function ListenMenu() {
  return (
    // Disable Radix scroll locking to avoid shifting the sticky header.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        className="caption inline-flex min-h-9 cursor-pointer items-center gap-1 text-muted focus:outline-none sm:min-h-0"
        aria-label="Listen and get the apps"
        title="Listen and apps"
      >
        <Headphones size={15} strokeWidth={2} aria-hidden="true" />
        <ChevronDown size={11} strokeWidth={2} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-[21rem] max-w-[calc(100vw-1rem)] rounded-none border-2 border-ink bg-bg p-0 text-ink"
      >
        <DropdownMenuGroup>
          <DropdownMenuItem
            asChild
            className="group cursor-pointer items-stretch gap-3 rounded-none bg-[var(--accent)] px-4 py-3.5 text-bg focus:bg-ink focus:text-bg"
          >
            <Link href="/listen" target="_blank" rel="noopener noreferrer">
              <span className="grid flex-1 gap-0.5">
                <span className="flex items-center gap-1.5 font-mono text-[10px] font-bold tracking-[0.16em] uppercase">
                  <span className="size-1.5 animate-pulse rounded-full bg-bg" aria-hidden="true" />
                  On air now
                </span>
                <span className="text-[19px] leading-tight font-extrabold">Listen in the browser</span>
                <span className="text-[12px] opacity-85">The station’s own player, in a new tab.</span>
              </span>
              <span className="flex size-11 shrink-0 items-center justify-center self-center rounded-full border-2 border-bg">
                <Headphones size={20} strokeWidth={2} aria-hidden="true" />
              </span>
            </Link>
          </DropdownMenuItem>
        </DropdownMenuGroup>

        <DropdownMenuGroup className="grid gap-2 border-t-2 border-ink px-4 py-3">
          <DropdownMenuLabel className={`${bandLabel} text-muted`}>Get the app</DropdownMenuLabel>
          <div className="grid grid-cols-3 gap-2">
            {APPS.map(app => {
              const AppIcon = app.icon;
              return (
                <DropdownMenuItem
                  asChild
                  key={app.href}
                  className="cursor-pointer flex-col items-start gap-1.5 rounded-none border border-ink px-2.5 py-2.5 focus:bg-ink focus:text-bg"
                >
                  <a href={app.href} target="_blank" rel="noopener noreferrer">
                    <AppIcon size={20} strokeWidth={1.75} aria-hidden="true" />
                    <span className="grid gap-0.5">
                      <span className="text-[13px] leading-none font-extrabold">{app.label}</span>
                      <span className="text-[10px] leading-tight opacity-70">{app.where}</span>
                    </span>
                  </a>
                </DropdownMenuItem>
              );
            })}
          </div>
        </DropdownMenuGroup>

        <DropdownMenuGroup className="grid gap-1 bg-ink px-4 py-3 text-bg">
          <DropdownMenuLabel className={`${bandLabel} pb-1 opacity-70`}>Run the station from one</DropdownMenuLabel>
          <DropdownMenuItem
            asChild
            className="cursor-pointer gap-3 rounded-none border border-bg px-3 py-2.5 focus:bg-[var(--accent)] focus:text-bg"
          >
            <Link href="/admin/connect?tab=access">
              <KeyRound size={18} strokeWidth={2} aria-hidden="true" />
              <span className="grid flex-1 gap-0.5">
                <span className="text-[14px] leading-none font-extrabold">Pair an app</span>
                <span className="text-[11px] leading-tight opacity-75">A six-digit code, good for five minutes.</span>
              </span>
              <ArrowRight size={16} strokeWidth={2} aria-hidden="true" />
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            asChild
            className="cursor-pointer gap-1.5 rounded-none px-0 py-1.5 text-[12px] font-bold underline underline-offset-2 focus:bg-transparent focus:text-[var(--accent)]"
          >
            <Link href={STUDIO_PATH} target="_blank" rel="noopener noreferrer">
              What the Studio and the phone console do
              <ArrowUpRight size={13} strokeWidth={2} aria-hidden="true" />
            </Link>
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
