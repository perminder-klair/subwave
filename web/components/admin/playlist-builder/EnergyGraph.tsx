'use client';

import { useMemo } from 'react';
import { ChevronUp, ChevronDown } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { ARCS, EN_HIGH_BG, EN_LOW_BG, EN_MED_BG } from './types';
import type { ArcShape, DraftTrack, Seam } from './types';
import { energyPct } from './generate';
import { Eyeb, energyColor, energyKnown } from './bits';

// Slim per-track bars under a dashed target arc; every bar is a jump-link that
// scrolls its track row into view. Over them, the set's tempo as a line (drawn
// only through tracks the station measured) and a tick above each rough seam,
// so the shape of the whole set and its weak joins read at one glance.

export function EnergyGraph({ tracks, arc, open, onToggle, onBarClick, bpms, seams }: {
  tracks: DraftTrack[]; arc: ArcShape; open: boolean; onToggle: () => void; onBarClick: (i: number) => void;
  // Tempo per track and the seam after each, in deck order; either may be
  // shorter than the deck while its read is out.
  bpms?: ReadonlyArray<number | null>;
  seams?: ReadonlyArray<Seam | null>;
}) {
  const n = tracks.length;
  const arcLabel = ARCS.find(a => a.id === arc)?.label || 'Steady';
  const noneTagged = useMemo(() => tracks.every(t => !energyKnown(t.energy)), [tracks]);
  const targetPts = useMemo(() => {
    const f = (p: number): number => {
      if (arc === 'build') return p;
      if (arc === 'wind-down') return 1 - p;
      if (arc === 'peak-then-cool') return p < 0.6 ? p / 0.6 : 1 - ((p - 0.6) / 0.4) * 0.65;
      return 0.5;
    };
    return tracks.map((_, i) => {
      const p = n > 1 ? i / (n - 1) : 0;
      return `${(i + 0.5).toFixed(2)},${(82 - f(p) * 64).toFixed(2)}`;
    }).join(' ');
  }, [tracks, arc, n]);
  // The tempo line, scaled to the deck's own range and broken where a track
  // has no tempo: a gap drawn straight through would invent one.
  const bpmRuns = useMemo(() => {
    const known = (bpms || []).filter((b): b is number => typeof b === 'number' && b > 0);
    if (known.length < 2) return [];
    const lo = Math.min(...known);
    const span = Math.max(...known) - lo || 1;
    const runs: string[][] = [];
    let run: string[] = [];
    for (let i = 0; i < n; i++) {
      const b = bpms?.[i];
      if (typeof b === 'number' && b > 0) {
        run.push(`${(i + 0.5).toFixed(2)},${(88 - ((b - lo) / span) * 70).toFixed(2)}`);
      } else if (run.length) { runs.push(run); run = []; }
    }
    if (run.length) runs.push(run);
    return runs.filter(r => r.length > 1).map(r => r.join(' '));
  }, [bpms, n]);
  if (n === 0) return null;
  return (
    <div className="flex-none border-b border-separator-soft px-4 sm:px-6">
      <button
        type="button"
        onClick={onToggle}
        className="flex h-7 w-full items-center justify-between gap-3 text-left"
        title={open ? 'collapse the energy strip' : 'expand the energy strip'}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Eyeb muted>Flow</Eyeb>
          {noneTagged && open && (
            <span className="truncate font-mono text-[9px] text-muted/80">
              untagged — run the library tagger (Library → Tag) to chart the real arc
            </span>
          )}
        </span>
        <span className="flex flex-none items-center gap-3 font-mono text-[9px] text-muted">
          {open && !noneTagged && (
            <>
              <span className="hidden items-center gap-1 sm:flex"><span className={cn('inline-block size-2', EN_LOW_BG)} />low</span>
              <span className="hidden items-center gap-1 sm:flex"><span className={cn('inline-block size-2', EN_MED_BG)} />med</span>
              <span className="hidden items-center gap-1 sm:flex"><span className={cn('inline-block size-2', EN_HIGH_BG)} />high</span>
            </>
          )}
          {open && bpmRuns.length > 0 && (
            <span className="hidden items-center gap-1 sm:flex">
              <svg width="14" height="8" aria-hidden><line x1="0" y1="4" x2="14" y2="4" stroke="var(--ink)" strokeWidth="1.5" /></svg>
              tempo
            </span>
          )}
          {open && (
            <span className="flex items-center gap-1">
              <svg width="14" height="8" aria-hidden><line x1="0" y1="4" x2="14" y2="4" stroke="var(--accent-2)" strokeWidth="1.5" strokeDasharray="3 2" /></svg>
              target · {arcLabel}
            </span>
          )}
          {open ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
        </span>
      </button>
      {open && (
        <div className="relative h-14 pb-1.5">
          <svg viewBox={`0 0 ${n} 100`} preserveAspectRatio="none" className="block h-full w-full">
            {tracks.map((t, i) => {
              const pct = energyPct(t.energy);
              return (
                <rect
                  key={`${t.id}-${i}`}
                  x={(i + 0.1).toFixed(3)}
                  y={(100 - pct).toFixed(2)}
                  width={0.8}
                  height={pct}
                  fill={energyColor(t.energy)}
                  onClick={() => onBarClick(i)}
                  className={cn('cursor-pointer hover:opacity-70', !energyKnown(t.energy) && 'opacity-35')}
                >
                  <title>{i + 1}. {t.title} — {t.artist}</title>
                </rect>
              );
            })}
            {(seams || []).map((seam, i) => (seam && seam.fit <= 2 && i + 1 < n ? (
              <rect key={`seam-${i}`} x={(i + 0.92).toFixed(3)} y={0} width={0.16} height={14} fill="var(--accent)" className="pointer-events-none">
                <title>rough seam · {seam.why}</title>
              </rect>
            ) : null))}
            {bpmRuns.map((points, i) => (
              <polyline
                key={`bpm-${i}`}
                points={points}
                fill="none"
                stroke="var(--ink)"
                strokeWidth="1.25"
                vectorEffect="non-scaling-stroke"
                className="pointer-events-none opacity-70"
              />
            ))}
            <polyline
              points={targetPts}
              fill="none"
              stroke="var(--accent-2)"
              strokeWidth="1.5"
              strokeDasharray="3 2"
              vectorEffect="non-scaling-stroke"
              className="pointer-events-none opacity-80"
            />
          </svg>
        </div>
      )}
    </div>
  );
}


