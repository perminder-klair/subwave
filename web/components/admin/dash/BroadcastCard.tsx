'use client';

// Master control: who runs the station, as one console. First the
// MODE keys, three across with a lamp each (dash/mode.ts words them; the
// controller decides what a mode does), and under them what the mode means on
// air right now and who set it. Then the two things the DJ does by
// itself, each a lamp key that is a switch, and the fallback playlist's
// rebuild. A key is filled from the station's answer, never on the press: the
// poll after the write moves it. The two halves always stack: at its widest on
// the Dash the card has under 800 px inside, where side by side the switches'
// labels wrap. The row stretches the card to the Listeners beside it, so the
// keys grow to fill it. Three across, a key keeps two lines for its description,
// so the labels line up however each one wraps.

import type { ReactNode } from 'react';
import { Bot, Hand, Handshake, ListMusic, MessageSquareText, RefreshCw, type LucideIcon } from 'lucide-react';
import { fmtClockMinute } from '../../../lib/format';
import type { StationModePublic, StationModeView } from '../../../lib/schemas.generated';
import type { StationLocale } from '../../../lib/types';
import { cn } from '../../../lib/cn';
import { Card } from '../ui';
import { modeChangedBy, modeNote, modeOptions } from './mode';

const MODE_FACE: Record<string, { icon: LucideIcon; gloss: string }> = {
  auto: { icon: Bot, gloss: 'the DJ runs it' },
  assist: { icon: Handshake, gloss: 'you and the DJ' },
  manual: { icon: Hand, gloss: 'you run it' },
};

export function BroadcastCard({
  mode,
  modeRecord,
  autoPick,
  autoLink,
  busy,
  ready,
  onMode,
  onAutoPick,
  onAutoLink,
  onRefresh,
  tz,
  locale,
}: {
  /** The mode from the public /state; absent on a station from before modes. */
  mode?: StationModePublic;
  modeRecord: StationModeView | null;
  autoPick: boolean;
  autoLink: boolean;
  /** The Dash's one busy key, or null. */
  busy: string | null;
  /** The status read has landed. */
  ready: boolean;
  onMode: (next: string) => void;
  onAutoPick: () => void;
  onAutoLink: () => void;
  onRefresh: () => void;
  tz?: string;
  locale?: StationLocale;
}) {
  const manual = !!mode && mode.runsAs !== 'auto';
  const locked = !!busy || !ready || manual;
  return (
    <Card title="Broadcast" foldKey="dash-broadcast" sub="who runs the station" className="flex flex-col" bodyClass="@container flex flex-1 flex-col">
      <div className="flex flex-1 flex-col gap-4">
        {mode ? (
          <div className="flex grow flex-col gap-2">
            <span className="text-[9px] font-bold tracking-[0.2em] text-muted uppercase">Mode</span>
            <div role="radiogroup" aria-label="Station mode" className="grid grow grid-cols-3 border border-ink">
              {modeOptions(mode).map((option, i) => {
                const face = MODE_FACE[option.id];
                const Icon = face?.icon ?? Bot;
                const on = mode.mode === option.id;
                const unavailable = option.id === 'assist' && !mode.assistAvailable;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={!!busy}
                    title={option.title}
                    onClick={() => { if (!on) onMode(option.id); }}
                    className={cn(
                      'relative grid min-h-[68px] content-between gap-2 px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed',
                      i > 0 && 'border-l border-ink',
                      on ? 'bg-ink text-bg' : 'text-ink hover:bg-[var(--ink-soft)] disabled:opacity-60',
                    )}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <Icon className={cn('size-[18px]', on ? 'text-bg' : 'text-muted')} strokeWidth={1.5} aria-hidden />
                      <Lamp on={on} pulse={on && busy === 'mode'} />
                    </span>
                    <span className="grid gap-0.5">
                      <span className="text-[12px] font-bold tracking-[0.18em] uppercase">{option.label}</span>
                      <span className={cn('text-[10px] leading-tight', on ? 'text-bg/70' : 'text-muted')}>
                        {unavailable ? 'not here yet' : face?.gloss}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] leading-snug text-muted">
              {modeNote(mode, modeRecord?.autoReturn)}
              {modeRecord?.changedAt ? (
                <> · {modeChangedBy(modeRecord)} at {fmtClockMinute(modeRecord.changedAt, tz, locale)}</>
              ) : null}
            </p>
          </div>
        ) : null}

        <div className="flex grow flex-col gap-2">
          <span className="text-[9px] font-bold tracking-[0.2em] text-muted uppercase">
            By itself{manual ? ' · off while the station is in Manual' : ''}
          </span>
          <div className="grid grow grid-cols-2 gap-2 @min-[420px]:grid-cols-3">
            <LampKey
              icon={ListMusic}
              label="Auto-pick"
              desc="picks the next track when the queue runs dry"
              on={autoPick}
              disabled={locked}
              onPress={onAutoPick}
            />
            <LampKey
              icon={MessageSquareText}
              label="Auto-link"
              desc="talks between the tracks it plays"
              on={autoLink}
              disabled={locked}
              onPress={onAutoLink}
            />
            <button
              type="button"
              disabled={!!busy}
              onClick={onRefresh}
              title="Rebuild the playlist Liquidsoap falls back to when the queue is empty"
              className="col-span-2 grid min-h-[68px] content-start gap-2 border border-dashed border-ink/50 px-3 py-2.5 text-left transition-colors hover:border-solid hover:border-ink hover:bg-[var(--ink-soft)] disabled:cursor-not-allowed disabled:opacity-50 @min-[420px]:col-span-1 @min-[420px]:content-between"
            >
              <RefreshCw className={cn('size-[18px] text-muted', busy === 'refresh' && 'motion-safe:animate-spin')} strokeWidth={1.5} aria-hidden />
              <span className="grid gap-0.5">
                <span className="text-[11px] font-bold tracking-[0.14em] uppercase">
                  {busy === 'refresh' ? 'Rebuilding…' : 'Rebuild fallback'}
                </span>
                <span className="text-[10px] leading-tight text-muted @min-[420px]:min-h-[2lh]">the auto-playlist under the queue</span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </Card>
  );
}

/** The lamp on a key: lit in the accent, a hollow ring when dark. */
function Lamp({ on, pulse }: { on: boolean; pulse?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-2 shrink-0 rounded-full',
        on ? 'bg-vermilion shadow-[0_0_7px_1px_color-mix(in_oklab,var(--accent)_70%,transparent)]' : 'border border-ink/40',
        pulse && 'motion-safe:animate-pulse',
      )}
    />
  );
}

/** A switch drawn as a console key with a lamp. */
function LampKey({
  icon: Icon,
  label,
  desc,
  on,
  disabled,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  desc: ReactNode;
  on: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onPress}
      className={cn(
        'grid min-h-[68px] content-start gap-2 border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 @min-[420px]:content-between',
        on
          ? 'border-vermilion bg-[var(--accent-soft)] hover:bg-[color-mix(in_oklab,var(--accent)_20%,var(--bg))]'
          : 'border-ink/50 hover:bg-[var(--ink-soft)]',
      )}
    >
      <span className="flex items-start justify-between gap-2">
        <Icon className={cn('size-[18px]', on ? 'text-vermilion' : 'text-muted')} strokeWidth={1.5} aria-hidden />
        <span className="flex items-center gap-1.5">
          <span className={cn('text-[8px] font-bold tracking-[0.18em] uppercase', on ? 'text-vermilion' : 'text-muted')}>
            {on ? 'on' : 'off'}
          </span>
          <Lamp on={on} />
        </span>
      </span>
      <span className="grid gap-0.5">
        <span className="text-[11px] font-bold tracking-[0.14em] text-ink uppercase">{label}</span>
        <span className="text-[10px] leading-tight text-muted @min-[420px]:min-h-[2lh]">{desc}</span>
      </span>
    </button>
  );
}
