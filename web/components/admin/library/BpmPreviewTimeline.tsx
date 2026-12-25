'use client';

import type { PreviewPlayer, PreviewSnapshot } from './preview-player';

export type BpmTimeline = { duration: number; headEnd: number; tailStart: number; tailEnd: number };
export type BpmRegion = 'head' | 'track' | 'tail';

// Short recordings can have overlapping analysis windows. Split their overlap
// at the midpoint so seeking has a single active reading.
export function timelineRegions(t: BpmTimeline) {
  let headEnd = Math.max(0, Math.min(t.duration, t.headEnd));
  let tailStart = Math.max(0, Math.min(t.duration, t.tailStart));
  if (headEnd > tailStart) headEnd = tailStart = (headEnd + tailStart) / 2;
  return { headEnd, tailStart };
}

export function bpmRegionAt(time: number, t: BpmTimeline): BpmRegion {
  const { headEnd, tailStart } = timelineRegions(t);
  return time < headEnd ? 'head' : time < tailStart ? 'track' : 'tail';
}

export function BpmPreviewTimeline({ snap, player, timeline }: {
  snap: PreviewSnapshot; player: PreviewPlayer; timeline: BpmTimeline;
}) {
  const duration = snap.duration || timeline.duration;
  const { headEnd, tailStart } = timelineRegions(timeline);
  const pct = (v: number) => duration ? Math.min(100, Math.max(0, v / duration * 100)) : 0;
  const active = bpmRegionAt(snap.time, timeline);
  const sections: { id: BpmRegion; label: string; start: number; end: number }[] = [
    { id: 'head', label: 'Head', start: 0, end: headEnd },
    { id: 'track', label: 'Track', start: headEnd, end: tailStart },
    { id: 'tail', label: 'Tail', start: tailStart, end: Math.min(timeline.tailEnd, duration) },
  ];
  return <span className="flex min-w-0 flex-1 flex-col gap-1">
    <input type="range" min={0} max={duration || 1} step={0.1} value={Math.min(snap.time, duration || 1)}
      disabled={!duration} onChange={e => player.seek(Number(e.target.value))} aria-label="Preview position"
      className="w-full cursor-pointer accent-[var(--accent)]" />
    <svg aria-hidden viewBox="0 0 100 1" preserveAspectRatio="none" className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--separator-strong)]">
      {sections.map(s => <rect key={s.id} x={pct(s.start)} width={Math.max(0, pct(s.end) - pct(s.start))} height={1}
        className={active === s.id ? 'fill-[var(--accent)]' : 'fill-[var(--accent-2)] opacity-60'} />)}
    </svg>
    <span className="flex justify-between gap-1 text-xs">
      {sections.map(s => <button key={s.id} type="button" disabled={s.end <= s.start}
        aria-pressed={active === s.id} className={active === s.id ? 'font-semibold text-[var(--accent)]' : 'text-muted'}
        onClick={() => player.seek((s.start + s.end) / 2)}>{s.label}</button>)}
    </span>
  </span>;
}
