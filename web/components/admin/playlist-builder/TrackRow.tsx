'use client';


import { useCallback, useRef } from 'react';
import type { ReactNode } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AlertTriangle, ArrowDown, ArrowUp, GripVertical, Loader2, Pause, Play, Shuffle, X } from 'lucide-react';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { useCoverThumb } from '../../../hooks/useCoverThumb';
import { cn } from '../../../lib/cn';
import { vocalBadge } from '../../../lib/vocalBadge';
import type { PreviewStatus } from '../library/preview-player';
import { IconBtn, SeamMark, energyBgClass, energyLabel } from './bits';
import type { DraftTrack, Seam } from './types';
import { API, fmtAt, fmtDur } from './types';

const TAG = 'border border-separator-soft px-[5px] py-px font-mono text-[9px] tracking-[0.04em] text-muted uppercase';

// The cover is the row's play button, as in the Library (PreviewControls.tsx):
// no extra column, so the row fits a phone as it is.
export function CoverPlay({ track: t, status, onPress, size = 'md' }: {
  track: DraftTrack;
  status: PreviewStatus | null;
  onPress: () => void;
  size?: 'md' | 'sm';
}) {
  // A failed cover asks again a bounded number of times, then shows a letter
  // (hooks/useCoverThumb.ts).
  const cover = useCoverThumb(t.id ? `${API}/cover/${encodeURIComponent(t.id)}` : null);
  const name = t.title || 'track';
  const label = status === 'playing' ? `Pause ${name}` : status === 'loading' ? `Loading ${name}` : `Play ${name}`;
  const box = size === 'sm' ? 'size-9' : 'size-11';
  return (
    <button
      type="button"
      className={cn('lib-play', status && 'lib-play-on')}
      onClick={onPress}
      aria-label={label}
      title={status === 'error' ? 'Could not play this track. Press to try again.' : label}
    >
      {cover.src ? (
        <img
          key={cover.src}
          src={cover.src}
          alt=""
          loading="lazy"
          onLoad={cover.onLoad}
          onError={cover.onError}
          className={cn(box, 'block border border-ink bg-ink-soft object-cover')}
        />
      ) : (
        <span aria-hidden className={cn(box, 'grid place-items-center border border-ink bg-ink-soft font-mono text-xs text-muted')}>
          {(t.album || t.title || t.artist || '?').trim()[0]?.toUpperCase() || '?'}
        </span>
      )}
      <span className="lib-play-icon" aria-hidden>
        {status === 'playing' ? <Pause size={16} />
          : status === 'loading' ? <Loader2 size={16} className="animate-spin" />
          : status === 'error' ? <AlertTriangle size={16} />
          : <Play size={16} />}
      </span>
    </button>
  );
}

export function TrackRow({
  id, track: t, index: i, total, duplicate, hot, selected, startSec, seam, bpm, musicalKey,
  previewStatus, swapOpen, onSelect, onPreview, onSwap, onMove, onRemove, children,
}: {
  id: string;
  track: DraftTrack;
  index: number;
  total: number;
  duplicate: boolean;
  hot: boolean;
  selected: boolean;
  // Where this track starts in the set.
  startSec: number;
  // How this track mixes into the next one: undefined on the last row and
  // while the read is out, null when the station could not score the pair.
  seam: Seam | null | undefined;
  bpm: number | null;
  musicalKey: string | null;
  previewStatus: PreviewStatus | null;
  swapOpen: boolean;
  onSelect: (i: number, range: boolean) => void;
  onPreview: (t: DraftTrack) => void;
  onSwap: (i: number) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (i: number) => void;
  // The swap panel, under the row it belongs to.
  children?: ReactNode;
}) {
  const {
    attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging,
  } = useSortable({ id });
  // A hand-added or older row arrives without the verdict, so an unknown one
  // shows nothing (lib/vocalBadge.ts).
  const vocal = vocalBadge(t.instrumental, { unknown: 'hide' });

  // dnd-kit owns the node ref; useDynamicStyle needs one of its own, because
  // inline `style={...}` is lint-forbidden here (#50).
  const rowRef = useRef<HTMLDivElement | null>(null);
  const setRefs = useCallback((node: HTMLDivElement | null) => {
    rowRef.current = node;
    setNodeRef(node);
  }, [setNodeRef]);
  useDynamicStyle(rowRef, {
    // Translate, not Transform: the sortable transform carries a scale factor
    // for size-mismatched neighbours, and rows here are uniform.
    transform: CSS.Translate.toString(transform),
    transition,
    zIndex: isDragging ? 20 : null,
  });

  return (
    <div
      ref={setRefs}
      data-row={i}
      className={cn(
        'group relative border-b border-separator-soft transition-colors',
        hot && 'bg-vermilion/10',
        selected && 'bg-ink-soft',
        // Dragging: lift it off the list rather than hiding it, so the keyboard
        // user can still see what they are carrying.
        isDragging && 'bg-bg opacity-90 shadow-drawer',
      )}
    >
      <div className="grid grid-cols-[26px_16px_44px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 px-3 py-[10px] hover:bg-ink-soft sm:grid-cols-[18px_16px_22px_44px_minmax(0,1fr)_auto_auto] sm:gap-3 sm:px-6">
        {/* Prevent browser scrolling while dragging this handle. */}
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Reorder ${t.title || 'track'}`}
          className="grid h-full cursor-grab touch-none place-items-center self-stretch text-muted focus-visible:ring-1 focus-visible:ring-[var(--accent)] focus-visible:outline-none active:cursor-grabbing"
        >
          <GripVertical className="size-4" />
        </button>
        <input
          type="checkbox"
          checked={selected}
          // onClick, not onChange: a shift-click selects the run since the last one.
          onClick={e => onSelect(i, e.shiftKey)}
          onChange={() => {}}
          aria-label={`Select ${t.title || 'track'}`}
          className="size-3.5 cursor-pointer accent-[var(--accent)]"
        />
        <div className="hidden text-right font-mono text-xs text-muted sm:block">{i + 1}</div>
        <CoverPlay track={t} status={previewStatus} onPress={() => onPreview(t)} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold">{t.title}</span>
            {duplicate && (
              <span className="flex-none border border-[var(--accent)] px-1 py-px font-mono text-[9px] font-bold tracking-[0.08em] text-vermilion">DUPLICATE</span>
            )}
            {t.blocked && (
              <span
                title={`On the never-play list (${t.blocked}): the station will not air it`}
                className="flex-none border border-[var(--accent)] bg-[var(--accent)] px-1 py-px font-mono text-[9px] font-bold tracking-[0.08em] text-white"
              >
                NEVER-PLAY
              </span>
            )}
            {t.missing && (
              <span
                title="Not in the music library now, so the station skips it. It keeps its place here and plays again if the track comes back."
                className="flex-none border border-separator-strong px-1 py-px font-mono text-[9px] font-bold tracking-[0.08em] text-muted"
              >
                NOT IN LIBRARY
              </span>
            )}
          </div>
          <div className="mt-[3px] truncate font-mono text-[11px] text-muted">
            {t.artist}{t.album ? ` · ${t.album}` : ''}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {(t.moods || []).slice(0, 2).map(m => (
              <span key={m} className={TAG}>{m}</span>
            ))}
            {vocal && <span title={vocal.title} className={TAG}>{vocal.label}</span>}
            {bpm != null && <span className={cn(TAG, 'md:hidden')}>{Math.round(bpm)} bpm</span>}
            {musicalKey && <span className={cn(TAG, 'md:hidden')}>{musicalKey}</span>}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="hidden w-[74px] flex-col items-end gap-[3px] md:flex" title="tempo and key, as the station measured them">
            <span className="font-mono text-xs text-ink">{bpm != null ? `${Math.round(bpm)} bpm` : '—'}</span>
            <span className="font-mono text-[10px] text-muted">{musicalKey || 'no key'}</span>
          </div>
          <div className="flex flex-col items-end gap-[3px]">
            <span className="font-mono text-xs text-ink">{fmtDur(t.durationSec || 0)}</span>
            <span className="flex items-center gap-[5px] font-mono text-[10px] text-muted">
              <span className={cn('inline-block size-[7px]', energyBgClass(t.energy))} />
              {energyLabel(t.energy)}{t.year ? ` · ${t.year}` : ''}
            </span>
            <span className="font-mono text-[9px] text-muted/80" title="where this track starts in the set">at {fmtAt(startSec)}</span>
          </div>
        </div>
        {/* A phone gets the actions on their own line, so the title keeps its width.
            Reveal hover actions when their buttons receive keyboard focus. */}
        <div className={cn(
          'col-span-full flex items-center justify-end gap-0.5 transition-opacity sm:col-span-1 lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100',
          swapOpen && 'lg:opacity-100',
        )}>
          <IconBtn
            className={cn('size-9 sm:size-[30px]', swapOpen && 'border-ink text-ink')}
            onClick={() => onSwap(i)}
            title="Swap for a similar track"
          >
            <Shuffle className="size-[15px]" />
          </IconBtn>
          <IconBtn className="size-9 sm:size-[30px]" onClick={() => onMove(i, i - 1)} disabled={i === 0} title="Move up"><ArrowUp className="size-[15px]" /></IconBtn>
          <IconBtn className="size-9 sm:size-[30px]" onClick={() => onMove(i, i + 1)} disabled={i === total - 1} title="Move down"><ArrowDown className="size-[15px]" /></IconBtn>
          <IconBtn className="size-9 sm:size-[30px]" onClick={() => onRemove(i)} title="Remove"><X className="size-[15px]" /></IconBtn>
        </div>
      </div>
      {children}
      {/* The seam into the next track sits on the line between the two rows. */}
      {seam !== undefined && !isDragging && (
        <div className="pointer-events-none absolute bottom-0 left-3 z-10 translate-y-1/2 sm:left-6">
          <SeamMark seam={seam} />
        </div>
      )}
    </div>
  );
}
