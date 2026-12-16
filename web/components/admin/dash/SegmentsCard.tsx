'use client';

// The Dash's fire pads, one strip across the page: the built-in segments
// (station ID, time check, track link, and banter while a show has guest
// co-hosts), then one pad per enabled skill, which the Skills page already
// runs on demand (`POST /dj/skill`). Above Steer and Takeover, so those two sit
// side by side at one height.
//
// However many skills a station enables, the strip stays two rows: the pads
// wrap at a fixed minimum width, and past a cap (two rows' worth: 4 on a
// phone, 10 wider up) the rest fold behind a "more" pad that opens them in
// place. The cap is a count, not a measurement, so it holds without a resize
// observer; the built-ins always come first and never fold.

import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { Card } from '../ui';
import { SegmentButton } from './bits';
import { iconFor, type Skill } from '../skills/shared';

export interface FirePad {
  key: string;
  label: string;
  icon: LucideIcon;
  onFire: () => void;
}

// Pads shown before the fold: two rows of two on a phone, two rows of five
// from `sm` up (a full-width strip fits five to seven at the minimum width).
export const FOLD_SMALL = 4;
export const FOLD_WIDE = 10;

// The skills worth a pad: enabled, with what they need (no missing key, no
// tool held for review), in the Skills page's alphabetical order.
export function firableSkills(skills: readonly Skill[] | undefined): Skill[] {
  return (skills ?? [])
    .filter((s) => s.enabled !== false && s.ready !== false && !s.toolPending)
    .sort((a, b) => (a.label || a.name).localeCompare(b.label || b.name));
}

export function skillPad(s: Skill, onFire: () => void): FirePad {
  return { key: `skill:${s.name}`, label: s.label || s.name, icon: iconFor(s), onFire };
}

export function SegmentsCard({ pads, busy }: { pads: FirePad[]; busy: string | null }) {
  const [open, setOpen] = useState(false);
  const hiddenSmall = Math.max(0, pads.length - FOLD_SMALL);
  const hiddenWide = Math.max(0, pads.length - FOLD_WIDE);
  return (
    <Card title="DJ segments" sub="fire on demand">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]">
        {pads.map((p, i) => (
          <div
            key={p.key}
            className={cn(
              'grid',
              !open && i >= FOLD_SMALL && 'max-sm:hidden',
              !open && i >= FOLD_WIDE && 'sm:hidden',
            )}
          >
            <SegmentButton label={p.label} icon={p.icon} busyHere={busy === p.key} anyBusy={!!busy} onFire={p.onFire} />
          </div>
        ))}
        {hiddenSmall > 0 ? (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className={cn(
              'flex min-h-11 items-center justify-center gap-1.5 border border-dashed border-separator-strong px-3 text-[9px] font-bold tracking-[0.2em] text-muted uppercase hover:bg-[var(--overlay)] hover:text-ink',
              // Wide screens fold later: no "more" pad there until it is needed.
              hiddenWide === 0 && 'sm:hidden',
            )}
          >
            {open ? <ChevronUp className="h-3 w-3" aria-hidden /> : <ChevronDown className="h-3 w-3" aria-hidden />}
            {open ? 'fewer' : (
              <>
                <span className="sm:hidden">{hiddenSmall} more</span>
                <span className="max-sm:hidden">{hiddenWide} more</span>
              </>
            )}
          </button>
        ) : null}
      </div>
    </Card>
  );
}
