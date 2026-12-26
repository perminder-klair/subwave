'use client';

// The Dash's fire pads, one strip across the page: the built-in segments
// (station ID, time check, track link, and banter while a show has guest
// co-hosts), then one pad per enabled skill, which the Skills page already
// runs on demand (`POST /dj/skill`). Above Steer and Takeover, so those two sit
// side by side at one height.
//
// Past a cap, the rest fold behind an "N more" pad that opens them in place
// (fire-pads.ts `shownBeforeFold`). The cap counts cells, and the more pad
// takes the last of them, so the pads before it are one fewer than the cap;
// a fold that would hide one pad shows it instead.
// - On a phone the strip is two pads wide and the cap is 4: two rows. While a
//   show has guest co-hosts the four built-ins fill those, and whatever comes
//   after them (one more pad, or the more pad) starts a third row, because a
//   built-in never folds.
// - From `sm` up the cap is 10. A strip narrower than 720px wraps the pads at a
//   9.5rem minimum; a wider one takes the column count that leaves its rows
//   even (fire-pads.ts `stripColumns`), so ten pads are two rows of five.
// The cap is a count, not a measurement, so it needs no resize observer, and
// it holds the strip to a known number of pads rather than rows.

import { useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { cn } from '../../../lib/cn';
import { Card } from '../ui';
import { SegmentButton } from './bits';
import { iconFor, type Skill } from '../skills/shared';
import { FOLD_SMALL, FOLD_WIDE, shownBeforeFold, stripColumns } from './fire-pads';

export interface FirePad {
  key: string;
  label: string;
  icon: LucideIcon;
  onFire: () => void;
}

export function skillPad(s: Skill, onFire: () => void): FirePad {
  return { key: `skill:${s.name}`, label: s.label || s.name, icon: iconFor(s), onFire };
}

export function SegmentsCard({ segments, skills, busy, className }: { segments: FirePad[]; skills: FirePad[]; busy: string | null; className?: string }) {
  const [open, setOpen] = useState(false);
  // The built-ins first: they are the pinned ones that never fold.
  const pads = [...segments, ...skills];
  const shownSmall = shownBeforeFold(pads.length, FOLD_SMALL, segments.length);
  const shownWide = shownBeforeFold(pads.length, FOLD_WIDE, segments.length);
  const hiddenSmall = pads.length - shownSmall;
  const hiddenWide = pads.length - shownWide;
  const stripRef = useRef<HTMLDivElement>(null);
  // The more pad (or "fewer", once open) is a cell too.
  useDynamicStyle(stripRef, {
    '--strip-columns': stripColumns((open ? pads.length : shownWide) + (hiddenWide > 0 ? 1 : 0)),
  });
  return (
    <Card title="DJ segments" className={className} foldKey="dash-segments" sub="fire on demand" bodyClass="@container">
      <div
        ref={stripRef}
        className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] sm:@min-[720px]:grid-cols-[repeat(var(--strip-columns),minmax(0,1fr))]"
      >
        {pads.map((p, i) => (
          <div
            key={p.key}
            className={cn(
              'grid',
              !open && i >= shownSmall && 'max-sm:hidden',
              !open && i >= shownWide && 'sm:hidden',
            )}
          >
            <SegmentButton label={p.label} icon={p.icon} busyHere={busy === p.key} anyBusy={!!busy} onFire={p.onFire} />
          </div>
        ))}
        {hiddenSmall > 0 || hiddenWide > 0 ? (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className={cn(
              'flex min-h-11 items-center justify-center gap-1.5 border border-dashed border-separator-strong px-3 text-[9px] font-bold tracking-[0.2em] text-muted uppercase hover:bg-[var(--overlay)] hover:text-ink',
              // Only where something folds: wide screens fold later.
              hiddenSmall === 0 && 'max-sm:hidden',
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
