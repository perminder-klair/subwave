'use client';

// The rail's nameplate: the live station's name over a tuning dial with one
// mark per station and the needle on the live one, under a Liquid Glass loupe
// where glass may draw. Opening it switches stations; pointing at one in the
// menu slides the needle there first.

import Link from 'next/link';
import { useRef, useState } from 'react';
import { ChevronsUpDown, Plus, RadioTower } from 'lucide-react';
import { DiscMark } from '../../lib/discMark';
import { useDynamicStyle } from '../../hooks/useDynamicStyle';
import { useGlassOn } from '../../hooks/useGlassOn';
import { useGlassRemeasure } from '../../hooks/useGlassRemeasure';
import { adminJson, type AdminFetch } from '../../lib/admin-query';
import { notify, errorMessage } from '../../lib/notify';
import { useStationSwitchPoll } from '../../hooks/useStationSwitch';
import { GlassLayer, type GlassOptics } from '../liquid-glass/glass-layer';
import { Pill } from './ui';
import { EmptyState } from '../ui/empty-state';
import { V3AlertDialog } from '../ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '../ui/sidebar';
import { STILL_TURN } from './page-turn';
import { useStationsQuery, type StationRow } from './operations-queries';

const PRODUCT = 'SUB / WAVE';
const isProductName = (name: string) => name.replace(/[^a-z]/gi, '').toLowerCase() === 'subwave';

const DIAL_TICKS = Array.from({ length: 41 }, (_, i) => i);

// Marks sit at even spacing in list order, never at a real frequency, so a lone
// station lands mid-dial.
const dialStop = (index: number, count: number) => `${((index + 1) / (count + 1)) * 100}%`;

// A small round-ended magnifier: it enlarges the ticks it stands on and bends
// the ones at its rim.
const LOUPE_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.6,
  zoom: 1.5,
  rimShine: 0.9,
  shadow: 0.6,
};

function TuningDial({ count, tuned }: { count: number; tuned: number }) {
  const glass = useGlassOn();
  const needleRef = useRef<HTMLSpanElement>(null);
  // The glass re-reads the dial every frame only while it travels.
  const [travelling, setTravelling] = useState(false);
  useDynamicStyle(needleRef, { left: dialStop(tuned, count) });
  useGlassRemeasure(needleRef, glass);
  return (
    <span
      data-tuning-dial=""
      className="relative block h-6 w-full group-data-[collapsible=icon]:hidden"
      aria-hidden="true"
    >
      {/* Attributes, not classes: the glass redraws this SVG without the stylesheet. */}
      <svg className="absolute inset-0 size-full" stroke="currentColor">
        {DIAL_TICKS.map(i => (
          <line
            key={i}
            x1={`${i * 2.5}%`}
            x2={`${i * 2.5}%`}
            y1={i % 5 === 0 ? 10 : 14}
            y2={19}
            strokeOpacity={0.4}
          />
        ))}
        {Array.from({ length: count }, (_, i) => (
          <circle key={i} cx={dialStop(i, count)} cy={6} r={1.75} fill="currentColor" stroke="none" />
        ))}
      </svg>
      <span
        ref={needleRef}
        data-glass-host={glass ? '' : undefined}
        onTransitionRun={() => setTravelling(true)}
        onTransitionEnd={() => setTravelling(false)}
        onTransitionCancel={() => setTravelling(false)}
        className="absolute inset-y-0 flex w-9 -translate-x-1/2 justify-center rounded-full transition-[left] duration-500 ease-out motion-reduce:transition-none"
      >
        {glass && (
          <GlassLayer
            material="clear"
            backdrop="[data-tuning-dial]"
            tint={0.12}
            swell={false}
            live={travelling}
            optics={LOUPE_OPTICS}
          />
        )}
        <span className="relative z-10 my-1 w-0.5 bg-[var(--accent)]" />
      </span>
    </span>
  );
}

export default function StationSwitcher({
  adminFetch,
  onNavigate,
}: {
  adminFetch: AdminFetch;
  onNavigate?: () => void;
}) {
  const { isMobile } = useSidebar();
  const stationsQuery = useStationsQuery(adminFetch);
  const data = stationsQuery.data ?? null;
  const [confirmLive, setConfirmLive] = useState<StationRow | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  useStationSwitchPoll(switching);

  const activate = async (id: string) => {
    try {
      await adminJson(adminFetch, `/stations/${id}/activate`, { method: 'POST' });
      setSwitching(id);
    } catch (e) {
      notify.err(`Switch failed: ${errorMessage(e)}`);
    }
  };

  const stations = data?.stations ?? [];
  const active = stations.find(s => s.active) ?? null;
  const others = stations.filter(s => !s.active);
  const name = active?.name ?? PRODUCT;

  // The needle stays on the target through the menu, the confirm and the restart.
  const tunedId = switching ?? confirmLive?.id ?? previewId;
  const target = tunedId ? stations.findIndex(s => s.id === tunedId) : -1;
  const tuned = target >= 0 ? target : Math.max(0, stations.findIndex(s => s.active));

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem className="flex flex-col gap-1.5">
          <Link
            href="/admin/dash"
            transitionTypes={isMobile ? STILL_TURN : undefined}
            onClick={onNavigate}
            aria-label="Go to the Dash"
            title="Dash"
            className="absolute top-2 left-2 z-10 inline-flex size-6 items-center justify-center group-data-[collapsible=icon]:static group-data-[collapsible=icon]:size-8"
          >
            <DiscMark size={20} />
          </Link>
          <DropdownMenu
            modal={false}
            onOpenChange={o => {
              if (o) void stationsQuery.refetch();
              else setPreviewId(null);
            }}
          >
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                tooltip={`${name}: switch station`}
                aria-label={`${name}: switch station`}
                className="h-auto flex-col items-stretch gap-2 px-2.5 pt-2 pb-1.5"
              >
                <RadioTower className="hidden group-data-[collapsible=icon]:block" aria-hidden="true" />
                <span className="flex min-h-6 items-center gap-1.5 pl-7 group-data-[collapsible=icon]:hidden">
                  <span className="line-clamp-2 min-w-0 flex-1 pb-[0.07em] text-[13px] leading-[1.15] font-extrabold tracking-[0.06em] break-words">
                    {name}
                  </span>
                  <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
                </span>
                <TuningDial count={Math.max(1, stations.length)} tuned={tuned} />
                {/* The maker's mark, dropped when the station already carries the name. */}
                {!isProductName(name) ? (
                  <span className="text-center text-[9px] font-medium tracking-[0.32em] text-muted group-data-[collapsible=icon]:hidden">
                    {PRODUCT}
                  </span>
                ) : null}
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="bottom" align="start" className="max-w-[calc(100vw-2rem)] min-w-[13rem]">
              <DropdownMenuLabel>Stations</DropdownMenuLabel>
              {active ? (
                <DropdownMenuItem disabled className="justify-between gap-2">
                  <span className="truncate">{active.name}</span>
                  <Pill tone="accent" dot>
                    Live
                  </Pill>
                </DropdownMenuItem>
              ) : null}
              {others.map(s => (
                <DropdownMenuItem
                  key={s.id}
                  className="justify-between gap-2"
                  onFocus={() => setPreviewId(s.id)}
                  onBlur={() => setPreviewId(null)}
                  onClick={() => setConfirmLive(s)}
                >
                  <span className="truncate">{s.name}</span>
                  {!s.configured ? <span className="caption">unconfigured</span> : null}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href="/admin/stations" transitionTypes={isMobile ? STILL_TURN : undefined} onClick={onNavigate}>
                  <Plus className="size-4" />
                  New / manage stations
                </Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>

      <V3AlertDialog
        open={confirmLive !== null}
        onOpenChange={o => {
          if (!o) setConfirmLive(null);
        }}
        title="Switch the live station"
        description={`Make “${confirmLive?.name ?? ''}” the live station? Every listener is dropped for ~10 seconds while the mixer and controller restart.`}
        confirmLabel="Make live"
        danger
        slideToConfirm
        onConfirm={() => {
          if (confirmLive?.id) void activate(confirmLive.id);
          setConfirmLive(null);
        }}
      />

      {switching ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 backdrop-blur-sm">
          <EmptyState
            icon={<RadioTower className="animate-pulse" />}
            title="Switching stations…"
            description="The mixer and controller are restarting against the new station. Listeners reconnect automatically — this page reloads on its own once the switch completes."
          />
        </div>
      ) : null}
    </>
  );
}
