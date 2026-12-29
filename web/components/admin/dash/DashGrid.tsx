'use client';

// The widgets, laid out, and the editor that moves them.
//
// Every widget sits in one flat, keyed list whatever its row, and keeps the same
// boxes around it in and out of the editor, so a move, a resize or opening the
// editor never remounts one: a half-typed line on the talk desk survives. The
// rows are only widths (layout.ts rowSlots) for flex-wrap to break.
//
// While editing, a widget is cut to a strip and takes no presses, so the page is
// short enough to arrange and nothing goes to air by a slip.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  DndContext, DragOverlay, MouseSensor, TouchSensor, closestCenter, pointerWithin,
  useDraggable, useDroppable, useSensor, useSensors,
  type Collision, type CollisionDetection,
} from '@dnd-kit/core';
import { ArrowDown, ArrowUp, GripVertical, LayoutDashboard, Plus, X } from 'lucide-react';
import { useAdminQuery } from '../../../lib/admin-query';
import { cn } from '../../../lib/cn';
import type { DashPlacement, DashWidgetSize } from '../../../lib/schemas.generated';
import { Modal } from '../../ui/modal';
import { Btn, Seg } from '../ui';
import { useDash } from './DashContext';
import { useDashLayout } from './DashLayout';
import { Glide, movesStill } from './Glide';
import { rowSlots, type Side, type Slot } from './layout';
import { dashKeys, fetchSteer, fetchTakeover, type SteerData, type TakeoverData } from './queries';
import { dashWidget, type DashWidget, type DashWidgetId } from './widgets/catalog';
import { DASH_COMPONENTS } from './widgets/registry';
import { WidgetSketch } from './widgets/sketches';

const SIZE_NAME: Record<DashWidgetSize, string> = {
  small: 'Small: a third of the row',
  medium: 'Medium: under half the row',
  large: 'Large: over half the row',
  full: 'Full: the whole row',
};

// A row 32 wide, cut as a widget of each width cuts it. The first part is the
// widget, the rest is the room left beside it.
const SIZE_PARTS: Record<DashWidgetSize, number[]> = {
  small: [9, 9.5, 9.5],
  medium: [12, 18],
  large: [18, 12],
  full: [32],
};

/** A width, drawn: the row, with the widget's share of it filled in. */
function SizeGlyph({ size }: { size: DashWidgetSize }) {
  const parts = SIZE_PARTS[size];
  return (
    <span className="block">
      {/* The toggle sizes every svg in it as a square icon. */}
      <svg viewBox="0 0 32 14" className="block h-3.5! w-8!" aria-hidden="true">
        {parts.map((w, i) => {
          const x = parts.slice(0, i).reduce((sum, p) => sum + p + 2, 0);
          return i === 0
            ? <rect key={x} x={x} y="0" width={w} height="14" fill="currentColor" />
            : <rect key={x} x={x + 0.5} y="0.5" width={w - 1} height="13" fill="none" stroke="currentColor" opacity="0.6" />;
        })}
      </svg>
      <span className="sr-only">{SIZE_NAME[size]}</span>
    </span>
  );
}

/** A steer or a takeover that is running, whose card is not on the page. It is
 *  changing what airs, so its card is drawn anyway until it ends. `asking` names
 *  the ones the station has not answered for yet. */
export function useRunningOffPage(): { running: DashWidgetId[]; asking: DashWidgetId[] } {
  const { adminFetch, ready } = useDash();
  const { widgets } = useDashLayout();
  const off = (id: DashWidgetId) => ready && !!widgets && !widgets.some(w => w.id === id);
  const steerQuery = useAdminQuery<SteerData>({
    key: dashKeys.steer(), adminFetch, enabled: off('steer'), staleTime: 0,
    refetchInterval: () => 30_000,
    request: fetchSteer,
  });
  const takeoverQuery = useAdminQuery<TakeoverData>({
    key: dashKeys.takeover(), adminFetch, enabled: off('takeover'), staleTime: 0,
    refetchInterval: () => 30_000,
    request: fetchTakeover,
  });
  return {
    running: [
      ...(off('steer') && steerQuery.data?.steer ? ['steer' as const] : []),
      ...(off('takeover') && takeoverQuery.data?.override ? ['takeover' as const] : []),
    ],
    asking: [
      ...(off('steer') && steerQuery.isPending ? ['steer' as const] : []),
      ...(off('takeover') && takeoverQuery.isPending ? ['takeover' as const] : []),
    ],
  };
}

/** Brings a widget that was just put on the page into view. */
export function showWidget(id: string): void {
  window.requestAnimationFrame(() => {
    document.querySelector(`[data-widget="${id}"]`)?.scrollIntoView({ block: 'center', behavior: movesStill() ? 'auto' : 'smooth' });
  });
}

// How long after a step the page follows the widget: past the next press of a
// quick run, and soon enough to join its glide.
const FOLLOW_MS = 100;

// Which side of the widget under the pointer a drop lands on. One that fills its
// row is split across, any other down the middle.
const besidePointer: CollisionDetection = args => {
  const [hit] = pointerWithin(args).length ? pointerWithin(args) : closestCenter(args);
  const at = args.pointerCoordinates;
  const rect = hit && args.droppableRects.get(hit.id);
  if (!hit || !rect || !at) return [];
  const wholeRow = args.droppableContainers.find(c => c.id === hit.id)?.data.current?.wholeRow;
  const after = wholeRow ? at.y > rect.top + rect.height / 2 : at.x > rect.left + rect.width / 2;
  return [{ id: hit.id, data: { side: after ? 'after' : 'before' } }];
};

interface Drop { target: string; side: Side }

function dropOf(collisions: Collision[] | null, dragged: string): Drop | null {
  const hit = collisions?.[0];
  if (!hit || hit.id === dragged) return null;
  return { target: String(hit.id), side: hit.data?.side === 'after' ? 'after' : 'before' };
}

export function DashGrid() {
  const layout = useDashLayout();
  const { width, widgets, editing, move } = layout;
  const { running } = useRunningOffPage();
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  // The widget last moved, which glides over the ones it passes.
  const [lead, setLead] = useState<string | null>(null);
  // Moving a box in the document drops the focus inside it, so the button that
  // moved it is focused again once it is in its new place.
  const [refocus, setRefocus] = useState<{ id: string; way: 'up' | 'down' } | null>(null);
  const [said, setSaid] = useState('');
  const gridRef = useRef<HTMLDivElement>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    // A short move before this delay stays an ordinary swipe of the page.
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
  );

  useLayoutEffect(() => {
    if (!refocus) return;
    const box = gridRef.current?.querySelector(`[data-widget="${refocus.id}"]`);
    const button = (way: string) => box?.querySelector<HTMLButtonElement>(`[data-step="${way}"]:not(:disabled)`);
    (button(refocus.way) ?? button(refocus.way === 'up' ? 'down' : 'up'))?.focus({ preventScroll: true });
    // The page follows it, only as far as it has to, and not in the same breath:
    // a focus ends a smooth scroll under way, preventScroll or not, so in a run of
    // quick presses each would cut short the scroll of the one before.
    const id = window.setTimeout(() => {
      box?.scrollIntoView({ block: 'nearest', behavior: movesStill() ? 'auto' : 'smooth' });
    }, FOLLOW_MS);
    return () => window.clearTimeout(id);
  }, [refocus]);

  if (!widgets) return null;

  const drawn: DashPlacement[] = editing
    ? widgets
    : [...running.map(id => ({ id, size: 'full' as const })), ...widgets];
  const slots = rowSlots(drawn, { phone: width === 'phone', tight: width === 'tight' });

  const step = (i: number, way: 'up' | 'down') => {
    const target = widgets[i + (way === 'up' ? -1 : 1)];
    const widget = widgets[i];
    if (!target || !widget) return;
    move(widget.id, target.id, way === 'up' ? 'before' : 'after');
    setLead(widget.id);
    setRefocus({ id: widget.id, way });
    setSaid(`${dashWidget(widget.id)?.title}: place ${i + (way === 'up' ? 0 : 2)} of ${widgets.length}`);
  };

  return (
    <>
      <EditorBar />
      <p role="status" className="sr-only">{said}</p>
      <DndContext
        sensors={sensors}
        collisionDetection={besidePointer}
        // The buttons on each widget are the way to move one without a pointer.
        accessibility={{ screenReaderInstructions: { draggable: '' } }}
        onDragStart={({ active }) => setDragged(String(active.id))}
        onDragMove={({ active, collisions }) => setDrop(prev => {
          const next = dropOf(collisions, String(active.id));
          return prev?.target === next?.target && prev?.side === next?.side ? prev : next;
        })}
        onDragEnd={({ active, collisions }) => {
          const to = dropOf(collisions, String(active.id));
          if (to) {
            move(String(active.id), to.target, to.side);
            setLead(String(active.id));
          }
          setDragged(null);
          setDrop(null);
        }}
        onDragCancel={() => { setDragged(null); setDrop(null); }}
      >
        <div ref={gridRef}>
          <Glide
            className="flex flex-wrap gap-4"
            arrangement={[editing, ...drawn.map(w => `${w.id}:${w.size}`)].join()}
            lead={lead}
          >
            {drawn.map(({ id, size }, i) => {
              const widget = dashWidget(id);
              return widget && (
                <WidgetSlot
                  key={id}
                  widget={widget}
                  size={size}
                  slot={slots[i]!}
                  dragged={dragged === id}
                  drop={drop?.target === id ? drop.side : null}
                  onUp={i > 0 ? () => step(i, 'up') : undefined}
                  onDown={i < drawn.length - 1 ? () => step(i, 'down') : undefined}
                />
              );
            })}
          </Glide>
        </div>
        <DragOverlay dropAnimation={null}>
          {dragged && (
            <div className="inline-flex cursor-grabbing items-center gap-2 border border-ink bg-ink px-3 py-2 text-[11px] font-bold tracking-[0.16em] text-bg uppercase">
              <GripVertical size={14} aria-hidden />
              {dashWidget(dragged)?.title}
            </div>
          )}
        </DragOverlay>
      </DndContext>
      {editing && widgets.length === 0 && (
        <p className="border border-dashed border-ink/50 px-4 py-8 text-center text-muted">Nothing on the dashboard. Add a widget above.</p>
      )}
    </>
  );
}

function WidgetSlot({ widget, size, slot, dragged, drop, onUp, onDown }: {
  widget: DashWidget & { id: DashWidgetId };
  size: DashWidgetSize;
  slot: Slot;
  dragged: boolean;
  /** Where the widget being dragged would land, beside this one. */
  drop: Side | null;
  onUp?: () => void;
  onDown?: () => void;
}) {
  const { width, editing, resize, remove } = useDashLayout();
  const wholeRow = width === 'phone' || size === 'full';
  const { setNodeRef: dropRef } = useDroppable({ id: widget.id, disabled: !editing, data: { wholeRow } });
  const { setNodeRef: dragRef, listeners } = useDraggable({ id: widget.id, disabled: !editing });
  const Widget = DASH_COMPONENTS[widget.id];

  return (
    <div
      ref={dropRef}
      data-widget={widget.id}
      // The margin clears the top bar and the editor's own, for a step's scroll.
      className={cn('relative grid min-w-0 scroll-mt-52 scroll-mb-4 transition-opacity sm:scroll-mt-32', dragged && 'opacity-40')}
      // A pixel under its width, which `grow` gives back: rounding up by a hair
      // would wrap the row's last widget.
      // eslint-disable-next-line react/forbid-dom-props -- the width is worked out per row in layout.ts
      style={{ flex: slot.grow ? `${slot.grow} 0 calc(${slot.width} - 1px)` : `0 0 ${slot.width}` }}
    >
      <div data-glide={widget.id} className={cn('grid min-w-0 grid-cols-1', editing && 'grid-rows-[auto_1fr] border border-ink bg-[var(--card-bg)]')}>
        {editing && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-ink bg-bar py-1.5 pr-1.5 pl-1">
            <div
              ref={dragRef}
              {...listeners}
              className="flex min-h-9 min-w-0 flex-[1_1_7rem] cursor-grab touch-manipulation items-center gap-1.5 text-[11px] font-bold tracking-[0.16em] uppercase select-none sm:min-h-7"
            >
              <GripVertical size={14} className="shrink-0 text-muted" aria-hidden />
              <span className="truncate">{widget.title}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              {width !== 'phone' && widget.sizes.length > 1 && (
                <Seg
                  aria-label={`${widget.title} width`}
                  value={size}
                  options={widget.sizes.map(s => ({ id: s, label: <SizeGlyph size={s} />, title: SIZE_NAME[s] }))}
                  onChange={s => resize(widget.id, s as DashWidgetSize)}
                />
              )}
              <span className="flex">
                <SlotButton label={`Move ${widget.title} earlier`} step="up" onClick={onUp}><ArrowUp size={14} aria-hidden /></SlotButton>
                <SlotButton label={`Move ${widget.title} later`} step="down" onClick={onDown}><ArrowDown size={14} aria-hidden /></SlotButton>
                <SlotButton label={`Remove ${widget.title}`} onClick={() => remove(widget.id)}><X size={14} aria-hidden /></SlotButton>
              </span>
            </div>
          </div>
        )}
        <div
          key="body"
          inert={editing}
          className={cn(
            'grid min-w-0 grid-cols-1 transition-opacity duration-300',
            // Sized by the strip, not by the card in it, so it follows the frame
            // while that glides.
            editing && 'min-h-[132px] overflow-hidden [mask-image:linear-gradient(black_55%,transparent)] opacity-60 [contain:size] select-none',
          )}
        >
          <Widget />
        </div>
      </div>
      {drop && (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute z-10 bg-vermilion',
            wholeRow ? 'inset-x-0 h-1' : 'inset-y-0 w-1',
            wholeRow ? (drop === 'before' ? '-top-[10px]' : '-bottom-[10px]') : (drop === 'before' ? '-left-[10px]' : '-right-[10px]'),
          )}
        />
      )}
    </div>
  );
}

function SlotButton({ label, step, onClick, children }: {
  label: string;
  step?: 'up' | 'down';
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-step={step}
      disabled={!onClick}
      onClick={onClick}
      className="v3-focus inline-flex size-9 cursor-pointer items-center justify-center text-ink hover:bg-[var(--overlay)] disabled:cursor-default disabled:opacity-30 sm:size-7"
    >
      {children}
    </button>
  );
}

/** The way into the editor, and its controls while it is open. */
function EditorBar() {
  const {
    width, editing, busy, canEdit, available, ownPhoneOrder, edit, save, cancel, reset, add, followWide,
  } = useDashLayout();
  const [gallery, setGallery] = useState(false);

  if (!editing) {
    return canEdit && (
      <div className="-my-2 flex justify-end">
        <button
          type="button"
          onClick={() => { void edit(); }}
          disabled={busy}
          className="caption v3-focus inline-flex min-h-9 cursor-pointer items-center gap-1.5 hover:text-ink disabled:opacity-50 sm:min-h-6"
        >
          <LayoutDashboard size={13} aria-hidden />
          Edit dashboard
        </button>
      </div>
    );
  }

  const phone = width === 'phone';
  return (
    <div className="sticky top-[calc(env(safe-area-inset-top)_+_3.5rem)] z-10 flex flex-wrap items-center gap-2 border border-ink bg-bar px-3 py-2">
      <span className="mr-auto grid min-w-0 gap-0.5 max-sm:w-full">
        <b className="text-[11px] tracking-[0.2em] uppercase">Edit dashboard</b>
        <span className="text-[11px] text-muted">
          {phone
            ? 'The order here is for phones only. What you add or remove goes for every screen.'
            : `Drag a widget by its name, or use its arrows.${ownPhoneOrder ? ' Phones keep their own order.' : ''}`}
        </span>
      </span>
      <Btn
        sm
        aria-haspopup="dialog"
        onClick={() => setGallery(true)}
        disabled={busy || available.length === 0}
        title={available.length ? undefined : 'Every widget is on the page'}
      >
        <Plus size={13} aria-hidden />
        Add widget
      </Btn>
      <Modal open={gallery} onOpenChange={setGallery} title="Add a widget" sub="goes at the end">
        <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-3">
          {available.map(w => (
            <li key={w.id} className="grid">
              <button
                type="button"
                onClick={() => { add(w.id); setGallery(false); showWidget(w.id); }}
                className="v3-focus grid cursor-pointer content-start gap-2 border border-separator-strong bg-transparent p-2.5 text-left text-ink transition-colors hover:border-ink hover:bg-[var(--ink-soft)]"
              >
                <WidgetSketch id={w.id} />
                <span className="grid gap-0.5">
                  <span className="text-[14px] font-bold">{w.title}</span>
                  <span className="text-[12px] text-muted">{w.about}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Modal>
      {ownPhoneOrder && phone && <Btn sm onClick={followWide} disabled={busy}>Same order as desktop</Btn>}
      <Btn sm onClick={reset} disabled={busy}>Reset</Btn>
      <Btn sm onClick={cancel} disabled={busy}>Cancel</Btn>
      <Btn sm tone="accent" onClick={() => { void save(); }} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
    </div>
  );
}
