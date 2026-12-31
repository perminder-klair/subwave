'use client';


import type {
  ComponentPropsWithoutRef, DragEvent, KeyboardEvent, PointerEvent,
  ReactNode,
} from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CircleHelp, Clock, Copy, FoldHorizontal, GripVertical, Redo2, Rows2, Rows4, Undo2 } from 'lucide-react';
import {
  DndContext, KeyboardSensor, MouseSensor, TouchSensor,
  useDraggable, useSensor, useSensors,
} from '@dnd-kit/core';
import type {
  DragEndEvent, DragMoveEvent, DragStartEvent, KeyboardCoordinateGetter,
} from '@dnd-kit/core';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { CSS } from '@dnd-kit/utilities';
import FoldChips from '../FoldChips';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { cn } from '../../../lib/cn';
import type { BoardDensity } from '../../../lib/adminView';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { ScrollArea, ScrollBar } from '../../ui/scroll-area';
import { Seg } from '../ui';
import { ColorChip, Mu } from './bits';
import { CopyDay } from './CopyDay';
import type {
  Block, DragPlan, GeneratedTemplateId, RunDragResult, RunPlacement, Schedule, ScheduleShow,
} from './lib';
import {
  DAYS, GENERATED_SHOW_COLORS, GENERATED_SHOW_TEMPLATES, HOURS,
  applyRunDrag, blockKeys, bookedHours, dayBlocks, generatedShowColor, generatedShowLabel, hh, planRunDrag, resizedRun,
} from './lib';

/** Hour zero's distance from the board's top: a day head and its body padding. */
const HEAD_PX = 44;
const DND_TYPE = 'text/x-subwave-show';
const DND_TEMPLATE_TYPE = 'text/x-subwave-show-template';
const RUN_DRAG_MODIFIERS = [restrictToVerticalAxis];

function readDraggedShow(e: DragEvent): string {
  return e.dataTransfer.getData(DND_TYPE) || e.dataTransfer.getData('text/plain');
}

function readDraggedTemplate(e: DragEvent): GeneratedTemplateId | null {
  const id = e.dataTransfer.getData(DND_TEMPLATE_TYPE);
  return GENERATED_SHOW_TEMPLATES.some(template => template.id === id)
    ? id as GeneratedTemplateId
    : null;
}

function rankIn(order: string[], key: string): number {
  const i = order.indexOf(key);
  return i < 0 ? order.length : i;
}

interface DragRun {
  block: Block;
  /** Pointer offset within its grabbed hour, so hour changes land at the same threshold. */
  withinHour: number;
  /** Keyboard movement is counted in hours; browser auto-scroll must not alter it. */
  keyboard: boolean;
}

function grabHour(rect: { top: number; height: number }, clientY: number, span: number): number {
  const frac = rect.height > 0 ? (clientY - rect.top) / rect.height : 0;
  return Math.min(span - 1, Math.max(0, Math.floor(frac * span)));
}

function activationClientY(event: Event): number | null {
  if ('touches' in event) {
    const touchEvent = event as TouchEvent;
    return touchEvent.touches[0]?.clientY ?? touchEvent.changedTouches[0]?.clientY ?? null;
  }
  return 'clientY' in event ? (event as MouseEvent).clientY : null;
}

export interface BoardProps {
  schedule: Schedule;
  shows: ScheduleShow[];
  personas: { id: string; name?: string }[];
  folded: Record<number, boolean>;
  onToggleFold: (day: number) => void;
  todayKey: number;
  /** The station's clock as minutes since midnight (1265 = 21:05), for the now line. */
  nowMinute: number;
  colorOf: (id: string | null | undefined) => string;
  hoursOf: (id: string) => number;
  onPick: (b: Block) => void;
  onRemove: (b: Block) => void;
  /** The run moves to [start, end); the hours it vacates fall silent. */
  onResize: (b: Block, start: number, end: number) => void;
  onDropShow: (b: Block, showId: string) => void;
  onDropTemplate: (b: Block, templateId: GeneratedTemplateId) => void;
  onDragRun: (b: Block, plan: DragPlan) => RunDragResult | null;
  armedShowId: string | null;
  armedTemplateId: GeneratedTemplateId | null;
  /** The same id twice disarms. */
  onArmShow: (id: string) => void;
  onArmTemplate: (templateId: GeneratedTemplateId) => void;
  /** Only reachable with a show armed; both toggle off when the target already
   *  runs it. */
  onFillDay: (day: number) => void;
  onFillHour: (hour: number) => void;
  density: BoardDensity;
  hourPx: number;
  onDensity: (d: BoardDensity) => void;
  /** The edit each would take back or redo, in words. null = none. */
  undoLabel: string | null;
  redoLabel: string | null;
  onUndo: () => void;
  onRedo: () => void;
  /** The day the copy form starts from: the last one worked on. */
  copyFrom: number;
  onCopyDay: (from: number, to: number[]) => void;
  /** A card is being dragged or resized. Undo waits: the gesture holds the week
   *  it started from and would write over the undone one. */
  onGesture: (active: boolean) => void;
}

export default function Board({
  schedule, shows, personas, folded, onToggleFold, todayKey, nowMinute,
  colorOf, hoursOf, onPick, onRemove, onResize, onDropShow, onDropTemplate, onDragRun,
  armedShowId, armedTemplateId, onArmShow, onArmTemplate, onFillDay, onFillHour,
  density, hourPx, onDensity,
  undoLabel, redoLabel, onUndo, onRedo, copyFrom, onCopyDay, onGesture,
}: BoardProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  useDynamicStyle(gridRef, { '--hour-px': `${hourPx}px` });
  const armedShow = shows.find(s => s.id === armedShowId);
  const armedName = (armedShow?.generation?.mode === 'generated'
    ? generatedShowLabel(armedShow, personas)
    : armedShow?.name)
    ?? GENERATED_SHOW_TEMPLATES.find(template => template.id === armedTemplateId)?.label
    ?? null;

  const silent = 168 - bookedHours(schedule);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  const [copyOpen, setCopyOpen] = useState(false);
  const copyId = useId();

  // From sm up the board scrolls inside itself, and opens on the hour on air with
  // the page left at the top. A density change keeps the hour that was in view.
  // On a phone the board is as tall as the week and the page scrolls: this does
  // nothing there, and the Now button is the way down.
  const openedAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    const view = gridRef.current?.closest<HTMLElement>('[data-radix-scroll-area-viewport]');
    if (!view) return;
    if (openedAt.current == null) {
      view.scrollTop = HEAD_PX + (hourPx * nowMinute) / 60 - view.clientHeight * 0.4;
    } else if (openedAt.current !== hourPx) {
      view.scrollTop *= hourPx / openedAt.current;
    }
    openedAt.current = hourPx;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the clock ticking must not scroll the board
  }, [hourPx]);

  const showNow = () => {
    const line = gridRef.current?.querySelector('[data-schedule-now="line"]')
      ?? gridRef.current?.querySelector('[data-schedule-now="tag"]');
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    line?.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center', inline: 'center' });
  };

  const [dragRun, setDragRun] = useState<DragRun | null>(null);
  const [plan, setPlan] = useState<DragPlan | null>(null);
  const [focusAfterMove, setFocusAfterMove] = useState<{
    week: Schedule;
    day: number;
    start: number;
    showId: string;
  } | null>(null);
  const [runIdentities, setRunIdentities] = useState<{
    week: Schedule;
    day: number;
    placements: RunPlacement[];
  } | null>(null);
  const activeDrag = useRef<DragRun | null>(null);
  const keyboardSteps = useRef(0);
  const keyboardCoordinates = useCallback<KeyboardCoordinateGetter>((event, { currentCoordinates }) => {
    if (event.code === 'ArrowUp') {
      keyboardSteps.current--;
      return { ...currentCoordinates, y: currentCoordinates.y - hourPx };
    }
    if (event.code === 'ArrowDown') {
      keyboardSteps.current++;
      return { ...currentCoordinates, y: currentCoordinates.y + hourPx };
    }
    return undefined;
  }, [hourPx]);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    // A short move before this delay remains an ordinary page/board swipe.
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: keyboardCoordinates }),
  );
  const endDrag = () => {
    onGesture(false);
    activeDrag.current = null;
    keyboardSteps.current = 0;
    setDragRun(null);
    setPlan(null);
  };
  const preview = dragRun && plan ? applyRunDrag(schedule, dragRun.block, plan) : null;
  const dragDay = dragRun?.block.day ?? null;
  const identitiesFor = (day: number): RunPlacement[] => (
    runIdentities?.week === schedule && runIdentities.day === day
      ? runIdentities.placements
      : []
  );
  const composeIdentities = (day: number, placements: RunPlacement[]): RunPlacement[] => {
    const stableStartAt = new Map(identitiesFor(day).map(p => [p.start, p.fromStart]));
    return placements.map(p => ({
      fromStart: stableStartAt.get(p.fromStart) ?? p.fromStart,
      start: p.start,
    }));
  };
  const previewIdentities = preview && dragDay != null
    ? composeIdentities(dragDay, preview.placements)
    : null;
  const dragOrder = dragRun
    ? blockKeys(dayBlocks(schedule, dragRun.block.day), identitiesFor(dragRun.block.day))
    : null;

  const commitRun = (block: Block, nextPlan: DragPlan) => {
    if (!block.showId) return;
    const result = onDragRun(block, nextPlan);
    if (!result || result.week === schedule) return;
    const placements = composeIdentities(block.day, result.placements);
    setRunIdentities({ week: result.week, day: block.day, placements });
    setFocusAfterMove({
      week: result.week,
      day: block.day,
      start: result.start,
      showId: block.showId,
    });
  };

  const planAtDelta = (moving: DragRun, deltaY: number): DragPlan | null => {
    const steps = Math.floor((moving.withinHour + deltaY) / hourPx);
    return planRunDrag(schedule, moving.block, moving.block.start + steps);
  };

  const onRunDragStart = (event: DragStartEvent) => {
    const activeId = String(event.active.id);
    const card = Array.from(
      gridRef.current?.querySelectorAll<HTMLButtonElement>('[data-schedule-key]') ?? [],
    ).find(el => el.dataset.scheduleKey === activeId);
    const [dayPart, startPart] = card?.dataset.scheduleRun?.split(':') ?? [];
    const day = Number(dayPart);
    const currentStart = Number(startPart);
    const block = activeId.startsWith('run:') && Number.isInteger(day) && Number.isInteger(currentStart)
      ? dayBlocks(schedule, day).find(b => b.showId && b.start === currentStart)
      : undefined;
    const rect = card?.getBoundingClientRect();
    if (!block?.showId || !rect) return;
    const keyboardActivation = event.activatorEvent.type === 'keydown';
    const clientY = keyboardActivation
      ? rect.top
      : activationClientY(event.activatorEvent) ?? rect.top + rect.height / 2;
    const grab = keyboardActivation ? 0 : grabHour(rect, clientY, block.span);
    const moving = {
      block,
      withinHour: keyboardActivation ? 0 : clientY - rect.top - grab * hourPx,
      keyboard: keyboardActivation,
    };
    keyboardSteps.current = 0;
    activeDrag.current = moving;
    setDragRun(moving);
    onGesture(true);
  };

  const onRunDragMove = (event: DragMoveEvent) => {
    const moving = activeDrag.current;
    // Firefox can include KeyboardSensor auto-scroll in event.delta while
    // Chromium does not. Arrow presses are the stable unit the planner needs.
    const deltaY = moving?.keyboard ? keyboardSteps.current * hourPx : event.delta.y;
    const nextPlan = moving ? planAtDelta(moving, deltaY) : null;
    setPlan(nextPlan);
  };

  const onRunDragEnd = (event: DragEndEvent) => {
    const moving = activeDrag.current;
    // Pointer/touch keep the active node anchored, so the final sensor delta is
    // authoritative even after a fast last movement. Keyboard uses arrow count
    // because Firefox includes its auto-scroll distance in the reported delta.
    const deltaY = moving?.keyboard ? keyboardSteps.current * hourPx : event.delta.y;
    const nextPlan = moving ? planAtDelta(moving, deltaY) : null;
    if (moving && nextPlan) commitRun(moving.block, nextPlan);
    endDrag();
  };

  useEffect(() => {
    if (!focusAfterMove || schedule !== focusAfterMove.week) return;
    const card = Array.from(
      gridRef.current?.querySelectorAll<HTMLButtonElement>('[data-schedule-run]') ?? [],
    ).find(el =>
      el.dataset.scheduleRun === `${focusAfterMove.day}:${focusAfterMove.start}`
      && el.dataset.scheduleShow === focusAfterMove.showId,
    );
    card?.focus({ preventScroll: true });
    setFocusAfterMove(null);
  }, [focusAfterMove, schedule]);

  return (
    <DndContext
      sensors={sensors}
      modifiers={RUN_DRAG_MODIFIERS}
      accessibility={{ restoreFocus: false }}
      onDragStart={onRunDragStart}
      onDragMove={onRunDragMove}
      onDragEnd={onRunDragEnd}
      onDragCancel={endDrag}
    >
      <section>
      <div className="mb-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-2 px-5 sm:px-[30px]">
        <Mu className={cn('min-w-0 flex-1 tracking-[0.08em] max-sm:basis-full', armedName && 'text-ink')}>
          {armedName
            ? `${armedName} is picked up — press an hour, a day name or an hour on the left to book it · Esc puts it down`
            : silent > 0
              ? `${silent} silent hour${silent === 1 ? '' : 's'} — press one to book a show`
              : 'Every hour of the week is booked'}
        </Mu>
        <span className="ml-auto flex flex-wrap items-center gap-2 sm:flex-none sm:flex-nowrap">
          <button
            type="button"
            disabled={!undoLabel}
            onClick={onUndo}
            aria-label="Undo"
            title={undoLabel ? `Undo (Ctrl+Z): ${undoLabel}` : 'Nothing to undo'}
            className={TOOL_BUTTON}
          >
            <Undo2 size={14} strokeWidth={1.75} aria-hidden />
          </button>
          <button
            type="button"
            disabled={!redoLabel}
            onClick={onRedo}
            aria-label="Redo"
            title={redoLabel ? `Redo (Ctrl+Shift+Z): ${redoLabel}` : 'Nothing to redo'}
            className={TOOL_BUTTON}
          >
            <Redo2 size={14} strokeWidth={1.75} aria-hidden />
          </button>
          <button
            type="button"
            aria-expanded={copyOpen}
            aria-controls={copyOpen ? copyId : undefined}
            onClick={() => setCopyOpen(o => !o)}
            className={cn(TOOL_BUTTON, copyOpen && 'border-ink text-ink')}
          >
            <Copy size={13} strokeWidth={1.75} aria-hidden />
            Copy a day
          </button>
          <button type="button" onClick={showNow} className={TOOL_BUTTON} title="Scroll to the hour on air">
            <Clock size={13} strokeWidth={1.75} aria-hidden />
            Now
          </button>
          <button
            type="button"
            aria-expanded={helpOpen}
            aria-controls={helpId}
            onClick={() => setHelpOpen(o => !o)}
            className={cn(TOOL_BUTTON, helpOpen && 'border-ink text-ink')}
          >
            <CircleHelp size={13} strokeWidth={1.75} aria-hidden />
            Help
          </button>
          <Mu className="hidden text-[8.5px] sm:inline">Rows</Mu>
          <Seg
            value={density}
            onChange={v => onDensity(v === 'compact' ? 'compact' : 'comfortable')}
            options={[
              // Icon-only: the sr-only span carries the name; min-h is the tap target.
              {
                id: 'comfortable',
                title: 'Roomy rows — the full hour range on every card',
                label: (
                  <span className="flex min-h-[22px] items-center sm:min-h-0">
                    <Rows2 size={15} strokeWidth={1.75} aria-hidden />
                    <span className="sr-only">Roomy</span>
                  </span>
                ),
              },
              {
                id: 'compact',
                title: 'Compact rows — a shorter board that clears the fold',
                label: (
                  <span className="flex min-h-[22px] items-center sm:min-h-0">
                    <Rows4 size={15} strokeWidth={1.75} aria-hidden />
                    <span className="sr-only">Compact</span>
                  </span>
                ),
              },
            ]}
          />
        </span>
      </div>

      {copyOpen && (
        <CopyDay
          id={copyId}
          schedule={schedule}
          initialDay={copyFrom}
          onCopy={onCopyDay}
          onClose={() => setCopyOpen(false)}
        />
      )}

      <div id={helpId} hidden={!helpOpen} className="mx-5 mb-3 border border-separator-strong bg-[var(--page-bg)] p-4 sm:mx-[30px]">
        <dl className="grid grid-cols-1 gap-x-8 gap-y-2.5 text-[12px] leading-[1.5] text-ink sm:grid-cols-2">
          <HelpItem term="Book">Press a silent hour and choose a show, or drag one onto it from the shelf.</HelpItem>
          <HelpItem term="Fill">Press a show on the shelf to pick it up, then press hours, a day name for the whole day, or an hour on the left for the whole week.</HelpItem>
          <HelpItem term="Edit">Press a card to load it into the order above.</HelpItem>
          <HelpItem term="Move">Drag a card by its grip, within its day. Drop it on another show and they change places.</HelpItem>
          <HelpItem term="Resize">Drag a card’s top or bottom edge.</HelpItem>
          <HelpItem term="Remove">Press the × on a card.</HelpItem>
          <HelpItem term="Copy a day">Make other days the same as one, silent hours included.</HelpItem>
          <HelpItem term="Undo">Ctrl+Z takes back the last edit and Ctrl+Shift+Z puts it back (⌘ on a Mac). It still works after a save; save again to put it on air.</HelpItem>
          <HelpItem term="Silent hours">The station runs itself and picks its own music.</HelpItem>
          <HelpItem term="Saving">Nothing changes on air until you save the week.</HelpItem>
        </dl>
      </div>

      <div className="mx-5 mb-3 border border-ink bg-[var(--page-bg)] sm:mx-[30px]">
        <FoldChips
          className="gap-2 px-3 py-2.5"
          limit={6}
          oneRow
          noun="shows"
          keep={i => shows[i]?.id === armedShowId}
          lead={<span className="eyebrow mr-1 flex-none text-ink">The shelf</span>}
        >
          {shows.length === 0 && (
            <Mu className="text-[9px] normal-case">
              No regular shows yet. Drag a template below or{' '}
              <Link href="/admin/shows" className="text-vermilion underline">
                define one on the Shows page
              </Link>.
            </Mu>
          )}
          {shows.filter(show => show.generation?.mode !== 'generated').map(s => {
            const armed = s.id === armedShowId;
            return (
              <button
                key={s.id}
                type="button"
                draggable
                aria-pressed={armed}
                onDragStart={e => {
                  e.dataTransfer.setData(DND_TYPE, s.id);
                  e.dataTransfer.setData('text/plain', s.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => onArmShow(s.id)}
                title={armed
                  ? `“${s.name}” is armed — click hours on the board to book it, or click here to put the brush down`
                  : `Click to arm “${s.name}” as a brush, or drag it onto the board`}
                className={cn(
                  'flex min-h-9 max-w-full flex-none cursor-grab items-center gap-1.5 border px-2.5 py-1.5 active:cursor-grabbing sm:min-h-0',
                  armed
                    ? 'border-ink bg-[var(--ink-soft)] outline-2 -outline-offset-2 outline-[var(--accent)]'
                    : 'border-separator-strong bg-[var(--card-bg)] hover:border-ink',
                )}
              >
                <ColorChip color={colorOf(s.id)} />
                <span className="min-w-0 truncate text-[11.5px] font-semibold text-ink">{s.name}</span>
                <Mu className="text-[8px]">{hoursOf(s.id)}h</Mu>
              </button>
            );
          })}
        </FoldChips>
        <div className="flex flex-wrap items-center gap-2 border-t border-separator-soft px-3 py-2">
          <span className="eyebrow mr-1 flex-none text-ink">Sub/Shows</span>
          {GENERATED_SHOW_TEMPLATES.map(template => {
            const armed = armedTemplateId === template.id;
            return (
              <button
                key={`new-${template.id}`}
                type="button"
                draggable
                aria-pressed={armed}
                onDragStart={e => {
                  e.dataTransfer.setData(DND_TEMPLATE_TYPE, template.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => onArmTemplate(template.id)}
                title={`Choose ${template.label} options, then drag into the grid`}
                className={cn(
                  'flex min-h-9 flex-none cursor-grab items-center gap-1.5 border border-dashed px-2.5 py-1.5 active:cursor-grabbing sm:min-h-0',
                  armed
                    ? 'border-ink outline-2 -outline-offset-2 outline-[var(--accent)]'
                    : 'border-separator-strong hover:border-ink',
                  template.stripeClassName,
                )}
              >
                <ColorChip color={GENERATED_SHOW_COLORS[template.id]} />
                <span className="text-[11.5px] font-semibold whitespace-nowrap text-ink">+ {template.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <Mu className="mb-1.5 flex items-center gap-1.5 px-5 tracking-[0.08em] sm:hidden">
        <span aria-hidden="true">◂</span>
        Swipe the board — Mon through Sun
        <span aria-hidden="true">▸</span>
      </Mu>

      {/* Radix lays the content out as a table, which grows to its longest show name
          and pushes Sunday off the edge; as a block the seven days share the width.
          Its overscroll containment would trap the page's wheel at either end. The
          scroll padding keeps a card reached by Tab clear of the day names. */}
      <ScrollArea className="sm:max-h-[max(26rem,calc(100dvh-25rem))] sm:[&>[data-radix-scroll-area-viewport]]:scroll-pt-11 sm:[&>[data-radix-scroll-area-viewport]]:overscroll-y-auto! sm:[&>[data-radix-scroll-area-viewport]>div]:block!">
        <div ref={gridRef} className="flex w-max min-w-full items-start gap-2.5 pr-5 pb-1.5 sm:w-full sm:pr-[30px]">
          <div className="sticky left-0 z-10 w-[42px] flex-none bg-[var(--card-bg)]">
            <div aria-hidden="true" className="h-[43px] bg-[var(--card-bg)] sm:sticky sm:top-0 sm:z-10" />
            <NowTag minute={nowMinute} />
            {HOURS.map(h => (
              // aria-disabled, not disabled: Firefox drops the tooltip and focus
              // on a disabled control, and the title is the only explanation here.
              <button
                key={h}
                type="button"
                aria-disabled={!armedShowId}
                onClick={armedShowId ? () => onFillHour(h) : undefined}
                title={armedName
                  ? armedShowId
                    ? `Put “${armedName}” on ${hh(h)}:00 every day (again to clear it)`
                    : `Place “${armedName}” in one silent slot first`
                  : `${hh(h)}:00 — arm a show on the shelf to fill this hour all week`}
                className={cn(
                  'flex h-[var(--hour-px)] w-full items-start justify-end border-0 bg-transparent pr-[7px] font-mono text-[9px] font-bold text-muted opacity-80',
                  armedShowId
                    ? 'cursor-pointer hover:text-vermilion hover:opacity-100'
                    : 'cursor-default',
                )}
              >
                {hh(h)}
              </button>
            ))}
          </div>

          {DAYS.map(d =>
            folded[d.key] ? (
              <FoldedRail
                key={d.key}
                label={d.label}
                name={d.name}
                count={dayBlocks(schedule, d.key).filter(b => b.showId).length}
                onClick={() => onToggleFold(d.key)}
              />
            ) : (
              <DayColumn
                key={d.key}
                label={d.label}
                name={d.name}
                today={d.key === todayKey}
                nowMinute={nowMinute}
                blocks={dayBlocks(preview && d.key === dragDay ? preview.week : schedule, d.key)}
                colorOf={colorOf}
                shows={shows}
                personas={personas}
                density={density}
                hourPx={hourPx}
                armedShowId={armedShowId}
                armedTemplateId={armedTemplateId}
                armedName={armedName}
                onToggleFold={() => onToggleFold(d.key)}
                onFillDay={() => onFillDay(d.key)}
                onPick={onPick}
                onRemove={onRemove}
                onResize={onResize}
                onGesture={onGesture}
                onDropShow={onDropShow}
                onDropTemplate={onDropTemplate}
                templates={GENERATED_SHOW_TEMPLATES}
                dragRun={dragRun}
                dragStart={d.key === dragDay ? (preview?.start ?? dragRun?.block.start ?? null) : null}
                domOrder={d.key === dragDay ? dragOrder : null}
                runPlacements={d.key === dragDay
                  ? previewIdentities ?? identitiesFor(d.key)
                  : identitiesFor(d.key)}
                onRunNudge={(b, step) => {
                  const p = planRunDrag(schedule, b, b.start + step);
                  if (p) commitRun(b, p);
                }}
              />
            ),
          )}
        </div>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
      </section>
    </DndContext>
  );
}

function DayColumn({
  label, name, today, nowMinute, blocks, colorOf, shows, density, hourPx, armedShowId, armedName,
  personas,
  armedTemplateId, onToggleFold, onFillDay, onPick, onRemove, onResize, onGesture, onDropShow, onDropTemplate,
  templates,
  dragRun, dragStart, domOrder,
  runPlacements,
  onRunNudge,
}: {
  label: string;
  name: string;
  today: boolean;
  nowMinute: number;
  blocks: Block[];
  colorOf: (id: string | null | undefined) => string;
  shows: ScheduleShow[];
  personas: { id: string; name?: string }[];
  density: BoardDensity;
  hourPx: number;
  armedShowId: string | null;
  armedTemplateId: GeneratedTemplateId | null;
  armedName: string | null;
  onToggleFold: () => void;
  onFillDay: () => void;
  onPick: (b: Block) => void;
  onRemove: (b: Block) => void;
  onResize: (b: Block, start: number, end: number) => void;
  onGesture: (active: boolean) => void;
  onDropShow: (b: Block, showId: string) => void;
  onDropTemplate: (b: Block, templateId: GeneratedTemplateId) => void;
  templates: typeof GENERATED_SHOW_TEMPLATES;
  dragRun: DragRun | null;
  dragStart: number | null;
  domOrder: string[] | null;
  runPlacements: RunPlacement[] | null;
  onRunNudge: (b: Block, step: number) => void;
}) {
  const showById = (id: string | null) => shows.find(s => s.id === id) ?? null;
  const booked = blocks.reduce((a, b) => a + (b.showId ? b.span : 0), 0);
  const count = blocks.filter(b => b.showId).length;

  const hoursRef = useRef<HTMLDivElement>(null);

  useDynamicStyle(hoursRef, { height: `calc(var(--hour-px) * ${HOURS.length} - 4px)` });

  const keys = blockKeys(blocks, runPlacements ?? []);
  const keyed = blocks.map((block, i) => ({ block, key: keys[i] ?? `${block.start}` }));
  const ordered = domOrder
    ? [...keyed].sort((a, b) => rankIn(domOrder, a.key) - rankIn(domOrder, b.key))
    : keyed;

  return (
    // Phone: fixed-width strip so the next day peeks past the edge. From sm up
    // `min-w-0` lets the seven columns divide the board's width.
    <div className="flex min-w-[164px] flex-1 flex-col border-x border-b border-ink bg-[var(--page-bg)] sm:min-w-0">
      {/* Stays put while the hours scroll under it; z-30 clears a card mid-drag (z-20). */}
      <div className="@container flex h-[39px] flex-none items-stretch border-y border-solid border-y-ink bg-[var(--page-bg)] sm:sticky sm:top-0 sm:z-30">
        <button
          type="button"
          aria-disabled={Boolean(armedTemplateId)}
          onClick={armedTemplateId ? undefined : armedShowId ? onFillDay : onToggleFold}
          title={armedTemplateId
            ? `Place “${armedName}” in one silent slot first`
            : armedName
            ? `Put “${armedName}” on all of ${name} (again to clear it)`
            : `Fold ${name} out of the way`}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent px-2.5',
            armedTemplateId ? 'cursor-default' : 'cursor-pointer hover:bg-[var(--ink-soft)]',
          )}
        >
          <span
            aria-hidden="true"
            className={cn('size-[7px] flex-none rounded-full @max-[5rem]:hidden', today ? 'bg-[var(--accent)]' : 'bg-ink')}
          />
          <span className={cn('font-mono text-[11px] font-bold tracking-[0.16em]', today ? 'text-vermilion' : 'text-ink')}>
            {label}
            {today && <span className="sr-only"> (today)</span>}
          </span>
        </button>
        <button
          type="button"
          onClick={onToggleFold}
          aria-label={`Fold ${name} out of the way`}
          title={`Fold ${name} out of the way`}
          className="flex w-7 flex-none cursor-pointer items-center justify-center border-0 border-l border-solid border-l-separator-strong bg-transparent p-0 text-muted hover:bg-[var(--ink-soft)] hover:text-ink @max-[5rem]:hidden"
        >
          <FoldHorizontal size={13} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {/* Measure landing positions and the ghost from the inner box at hour zero. */}
      <div className="@container p-[5px]">
        <div
          ref={hoursRef}
          className="relative"
        >
          <NowLine minute={nowMinute} today={today} />
          {ordered.map(({ block: b, key }) =>
            b.showId ? (
              <BoardCard
                key={key}
                runKey={key}
                block={b}
                name={showById(b.showId)?.generation?.mode === 'generated'
                  ? generatedShowLabel(showById(b.showId)!, personas)
                  : showById(b.showId)?.name ?? 'unknown show'}
                color={colorOf(b.showId)}
                striped={showById(b.showId)?.generation?.mode === 'generated'}
                density={density}
                hourPx={hourPx}
                previewing={dragStart != null && b.start === dragStart}
                dragOriginStart={dragStart != null && b.start === dragStart
                  ? dragRun?.block.start ?? null
                  : null}
                runDragging={!!dragRun}
                onPick={onPick}
                onRemove={onRemove}
                onResize={onResize}
                onGesture={onGesture}
                onDropShow={onDropShow}
                onDropTemplate={onDropTemplate}
                onRunNudge={onRunNudge}
              />
            ) : (
              <DropSlot
                key={key}
                block={b}
                shows={shows}
                personas={personas}
                colorOf={colorOf}
                armedShowId={armedShowId}
                armedTemplateId={armedTemplateId}
                armedName={armedName}
                runDragging={!!dragRun}
                onDropShow={onDropShow}
                onDropTemplate={onDropTemplate}
                templates={templates}
              />
            ),
          )}
        </div>
      </div>
      <div className="@container flex items-center gap-2 border-t border-separator-strong px-2.5 py-2">
        <Mu className="min-w-0 truncate text-[8px] tracking-[0.06em]">{booked} h<span className="@max-[5rem]:hidden"> · {count} show{count === 1 ? '' : 's'}</span></Mu>
        <button
          type="button"
          onClick={onToggleFold}
          title={`Fold ${name} out of the way`}
          className="ml-auto min-h-9 cursor-pointer border-0 bg-transparent p-0 font-mono text-[8px] tracking-[0.16em] text-muted uppercase hover:text-ink sm:min-h-0 @max-[7rem]:hidden"
        >
          Fold
        </button>
      </div>
    </div>
  );
}

function FoldedRail({
  label, name, count, onClick,
}: {
  label: string;
  name: string;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Open ${name}`}
      className="flex w-12 flex-none cursor-pointer flex-col items-center gap-3 self-stretch border border-ink bg-[var(--card-bg)] py-2.5 hover:bg-[var(--page-bg)]"
    >
      <span className="flex items-center gap-2 font-mono text-[11px] font-bold tracking-[0.18em] text-ink uppercase [writing-mode:vertical-rl] sm:sticky sm:top-2.5">
        {label}
        <span className="text-[9px] tracking-[0.1em] text-muted">{count} show{count === 1 ? '' : 's'}</span>
      </span>
    </button>
  );
}

// One scheduled run as a card, positioned by hour: `top` is its start and its
// height encodes its duration (one `--hour-px` per hour). A short card prints
// the name alone and leaves the range to the tooltip.
//
// Declared coordinates rather than flow order are what make the reorder
// animate — a displaced card's `top` changes and CSS tweens it — and they are
// also why a resize draft can just draw at the drafted geometry: it overlaps
// its neighbours instead of displacing them, with no margin arithmetic.
//
// An edge drag is a pure preview: the grid is written once, on release. Writing
// per step would remount the handle holding the pointer capture and kill the
// gesture.
function BoardCard({
  runKey, block, name, color, striped, density, hourPx, previewing, dragOriginStart, runDragging,
  onPick, onRemove, onResize, onGesture, onDropShow, onRunNudge,
  onDropTemplate,
}: {
  runKey: string;
  block: Block;
  name: string;
  color: string;
  striped: boolean;
  density: BoardDensity;
  hourPx: number;
  previewing: boolean;
  dragOriginStart: number | null;
  runDragging: boolean;
  onPick: (b: Block) => void;
  onRemove: (b: Block) => void;
  onResize: (b: Block, start: number, end: number) => void;
  onGesture: (active: boolean) => void;
  onDropShow: (b: Block, showId: string) => void;
  onDropTemplate: (b: Block, templateId: GeneratedTemplateId) => void;
  onRunNudge: (b: Block, step: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [draft, setDraft] = useState<{ start: number; end: number } | null>(null);
  const drag = useRef<{ edge: ResizeEdge; y0: number } | null>(null);
  const {
    attributes, listeners, setActivatorNodeRef, setNodeRef, transform,
  } = useDraggable({ id: runKey, data: { block } });
  const setRefs = useCallback((node: HTMLDivElement | null) => {
    ref.current = node;
    setNodeRef(node);
  }, [setNodeRef]);

  const blockEnd = block.start + block.span;
  const start = draft?.start ?? block.start;
  const end = draft?.end ?? blockEnd;
  const span = end - start;
  const visualStart = draft?.start ?? dragOriginStart ?? block.start;

  useDynamicStyle(ref, {
    // The active node stays anchored at its original top and follows the
    // sensor transform. Other cards take their preview tops. This avoids a
    // feedback loop where dnd-kit's layout compensation erases finger delta.
    top: `calc(var(--hour-px) * ${visualStart})`,
    height: `calc(var(--hour-px) * ${span} - 4px)`,
    background: striped
      ? `repeating-linear-gradient(135deg, color-mix(in oklab, var(--bg) 24%, transparent) 0 5px, transparent 5px 10px), ${color}`
      : color,
    transform: CSS.Translate.toString(transform),
  });

  const commit = (r: { start: number; end: number }) => {
    if (r.start !== block.start || r.end !== blockEnd) onResize(block, r.start, r.end);
  };

  const edgeHour = (edge: ResizeEdge) => (edge === 'top' ? block.start : blockEnd);

  const draftAt = (clientY: number) => {
    const d = drag.current;
    if (!d) return null;
    return resizedRun(block, d.edge, edgeHour(d.edge) + Math.round((clientY - d.y0) / hourPx));
  };

  const handleProps = (edge: ResizeEdge) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { edge, y0: e.clientY };
      onGesture(true);
      setDraft({ start: block.start, end: blockEnd });
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const next = draftAt(e.clientY);
      if (next) setDraft(next);
    },
    // Read from the release itself: a fast drag can let go before the last move
    // has rendered, and `draft` would still be the size it started at.
    onPointerUp: (e: PointerEvent<HTMLButtonElement>) => {
      const next = draftAt(e.clientY);
      if (next) commit(next);
      drag.current = null;
      setDraft(null);
      onGesture(false);
    },
    // A cancelled pointer abandons the draft rather than committing it.
    onPointerCancel: () => { drag.current = null; setDraft(null); onGesture(false); },
    onKeyDown: (e: KeyboardEvent) => {
      const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      if (!step) return;
      e.preventDefault();
      commit(resizedRun(block, edge, edgeHour(edge) + step));
    },
  });

  // Two lines need both hour units; compact only has the room from three up.
  const showRange = density === 'comfortable' ? span > 1 : span > 2;
  const range = `${hh(start)} – ${hh(end)}`;
  // The name wraps to as many whole lines as the card has room for.
  const lines = Math.floor((hourPx * span - 4 - (showRange ? 26 : 4)) / 12.6);
  return (
    <div
      ref={setRefs}
      onDragOver={e => {
        if (runDragging) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={e => {
        if (runDragging) return;
        e.preventDefault();
        setOver(false);
        const template = readDraggedTemplate(e);
        if (template) {
          onDropTemplate(block, template);
          return;
        }
        const id = readDraggedShow(e);
        if (id) onDropShow(block, id);
      }}
      className={cn(
        'group absolute inset-x-0 text-white',
        'hover:outline-2 hover:-outline-offset-1 hover:outline-ink',
        !draft && !previewing
          && 'transition-[top,height] duration-150 ease-out motion-reduce:transition-none',
        over && 'outline-2 -outline-offset-1 outline-ink',
        // Lifted while drafting so the overlap reads as on top of its neighbours.
        draft && 'z-20 outline-2 -outline-offset-1 outline-[var(--accent)]',
        previewing && 'z-20 outline-2 -outline-offset-1 outline-[var(--accent)] outline-dashed',
      )}
    >
      <button
        type="button"
        data-schedule-key={runKey}
        data-schedule-run={`${block.day}:${block.start}`}
        data-schedule-show={block.showId}
        onClick={() => onPick(block)}
        onKeyDown={e => {
          const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
          if (!step) return;
          e.preventDefault();
          onRunNudge(block, step);
        }}
        title={`${name} · ${hh(block.start)} – ${hh(blockEnd)} — click to edit this order, drag its grip (or use the up and down arrow keys) to move these hours, or drag an edge to change them`}
        className={cn(
          // A phone keeps the grip on screen, so the name starts after it. From sm up
          // the name has the card's full width: touch keeps the grip in the free
          // corner, a mouse gets the grip and × over the name on hover.
          'flex size-full cursor-pointer flex-col overflow-hidden border-0 bg-inherit pr-2 pl-7 text-left text-inherit sm:pl-2 @max-[4.5rem]:px-1.5',
          !showRange && 'sm:pointer-coarse:pr-7',
          showRange ? 'justify-between py-1.5' : 'justify-center py-0.5',
        )}
      >
        <span
          className={cn(
            // Over the now line (z-5) with the card's colour behind it, so the line
            // breaks round the words instead of striking them out.
            'relative z-[6] max-w-full self-start bg-inherit font-mono text-[10.5px] leading-[1.2] font-bold tracking-[0.02em] break-words uppercase',
            '@max-[4.5rem]:text-[9.5px] @max-[4.5rem]:tracking-normal',
            lines >= 3 ? 'line-clamp-3 @max-[4.5rem]:line-clamp-4' : lines === 2 ? 'line-clamp-2' : 'line-clamp-1 break-all',
          )}
        >
          {name}
        </span>
        {showRange && (
          <span className="relative z-[6] self-start bg-inherit font-mono text-[9px] tracking-[0.06em] whitespace-nowrap @max-[4.5rem]:hidden">
            {range}
          </span>
        )}
      </button>
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        data-schedule-drag-handle
        aria-label={`Move “${name}” scheduled ${hh(block.start)}:00 – ${hh(blockEnd)}:00`}
        title={`Drag “${name}” within this day. Hold, then drag on a touch screen.`}
        className={cn(
          'absolute top-1/2 left-0 z-10 grid h-8 w-7 -translate-y-1/2 cursor-grab touch-none place-items-center border-0 bg-transparent p-0 text-inherit opacity-70 focus-visible:ring-1 focus-visible:ring-white focus-visible:outline-none active:cursor-grabbing',
          'sm:top-auto sm:right-0 sm:bottom-[6px] sm:left-auto sm:h-7 sm:translate-y-0',
          'sm:pointer-fine:top-[3px] sm:pointer-fine:right-[22px] sm:pointer-fine:bottom-auto sm:pointer-fine:h-[18px] sm:pointer-fine:w-5 sm:pointer-fine:bg-black/55',
          'sm:pointer-fine:opacity-0 sm:pointer-fine:group-hover:opacity-100 sm:pointer-fine:focus-visible:opacity-100',
        )}
      >
        <GripVertical size={12} strokeWidth={2} aria-hidden />
      </button>
      {draft && !showRange && (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-[rgba(0,0,0,0.45)] px-1 text-center font-mono text-[8.5px] tracking-[0.06em] whitespace-nowrap">
          {range}
        </span>
      )}
      <ResizeHandle
        edge="top"
        label={`Move the start of “${name}” — currently ${hh(block.start)}:00`}
        dragging={drag.current?.edge === 'top'}
        {...handleProps('top')}
      />
      <ResizeHandle
        edge="bottom"
        label={`Move the end of “${name}” — currently ${hh(blockEnd)}:00`}
        dragging={drag.current?.edge === 'bottom'}
        {...handleProps('bottom')}
      />
      <button
        type="button"
        onClick={() => onRemove(block)}
        aria-label={`Take “${name}” off the air`}
        title={`Take “${name}” off the air`}
        className="absolute top-[3px] right-[3px] z-10 flex size-[18px] cursor-pointer items-center justify-center border-0 bg-black/55 p-0 font-mono text-[13px] leading-none font-bold text-inherit opacity-0 group-hover:opacity-100 hover:bg-black/80 focus-visible:opacity-100 max-sm:bg-black/35"
      >
        ×
      </button>
    </div>
  );
}

type ResizeEdge = 'top' | 'bottom';

// 7px so it fits either side of a one-hour card (22px of box at the compact
// unit); `touch-action: none` hands the gesture to the pointer handlers.
function ResizeHandle({
  edge, label, dragging, ...rest
}: {
  edge: ResizeEdge;
  label: string;
  dragging: boolean;
} & ComponentPropsWithoutRef<'button'>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={`${label}. Drag, or use the up and down arrow keys.`}
      className={cn(
        'absolute inset-x-0 z-20 flex h-[7px] cursor-ns-resize touch-none items-center justify-center border-0 bg-transparent p-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
        edge === 'top' ? 'top-0' : 'bottom-0',
        // A capture can carry the pointer off the card, dropping `group-hover`.
        dragging && 'opacity-100',
      )}
      {...rest}
    >
      <span aria-hidden="true" className="h-[2px] w-6 max-w-[55%] bg-[rgba(246,242,234,0.8)]" />
    </button>
  );
}

// One silent run as a hatched slot. With a show armed the click books it; with
// nothing armed it opens a picker. Same write either way, and the same a drop makes.
function DropSlot({
  block, shows, personas, colorOf, armedShowId, armedTemplateId, armedName, runDragging,
  onDropShow, onDropTemplate, templates,
}: {
  block: Block;
  shows: ScheduleShow[];
  personas: { id: string; name?: string }[];
  colorOf: (id: string | null | undefined) => string;
  armedShowId: string | null;
  armedTemplateId: GeneratedTemplateId | null;
  armedName: string | null;
  runDragging: boolean;
  onDropShow: (b: Block, showId: string) => void;
  onDropTemplate: (b: Block, templateId: GeneratedTemplateId) => void;
  templates: typeof GENERATED_SHOW_TEMPLATES;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [over, setOver] = useState(false);
  useDynamicStyle(ref, {
    top: `calc(var(--hour-px) * ${block.start})`,
    height: `calc(var(--hour-px) * ${block.span} - 4px)`,
  });
  const span = `${hh(block.start)} – ${hh(block.start + block.span)}`;

  const slot = (
    <button
      ref={ref}
      type="button"
      onClick={armedTemplateId
        ? () => onDropTemplate(block, armedTemplateId)
        : armedShowId ? () => onDropShow(block, armedShowId) : undefined}
      onDragOver={e => {
        if (runDragging) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={e => {
        if (runDragging) return;
        e.preventDefault();
        setOver(false);
        const template = readDraggedTemplate(e);
        if (template) {
          onDropTemplate(block, template);
          return;
        }
        const id = readDraggedShow(e);
        if (id) onDropShow(block, id);
      }}
      title={armedName
        ? `Silent ${span} — click to put “${armedName}” here`
        : `Silent ${span} — click to book a show here, or drop one in`}
      className={cn(
        'absolute inset-x-0 flex cursor-pointer flex-col items-center justify-center overflow-hidden border border-dashed bg-[repeating-linear-gradient(45deg,transparent_0_5px,var(--ink-soft)_5px_10px)] px-1.5 font-mono text-[9px] tracking-[0.12em] text-ellipsis whitespace-nowrap uppercase',
        'transition-[top,height] duration-150 ease-out motion-reduce:transition-none',
        over
          ? 'border-ink text-ink'
          : 'border-[color-mix(in_oklab,var(--ink)_32%,transparent)] text-muted hover:border-ink hover:text-ink',
      )}
    >
      {armedName ? `+ ${armedName}` : '+ Add a show'}
    </button>
  );

  // Armed, the slot writes on click — there is no menu to open.
  if (armedShowId || armedTemplateId) return slot;

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={shows.length === 0 && templates.length === 0}>
        {slot}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 min-w-[10rem] overflow-y-auto">
        <DropdownMenuGroup>
          {shows.filter(show => show.generation?.mode !== 'generated').map(s => (
            <DropdownMenuItem key={s.id} onClick={() => onDropShow(block, s.id)}>
              <ColorChip color={colorOf(s.id)} />
              {s.name}
            </DropdownMenuItem>
          ))}
          {shows.filter(show => show.generation?.mode === 'generated').map(show => (
            <DropdownMenuItem key={show.id} onClick={() => onDropShow(block, show.id)}>
              <ColorChip color={generatedShowColor(show.generation!.template)} />
              {generatedShowLabel(show, personas)}
            </DropdownMenuItem>
          ))}
          {templates.map(template => (
            <DropdownMenuItem key={`template-${template.id}`} onClick={() => onDropTemplate(block, template.id)}>
              <ColorChip color={GENERATED_SHOW_COLORS[template.id]} />
              New · {template.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The station's current time across the board: solid in today's column, dashed in
// the others, with the time itself in the hour rail (`NowTag`), where it covers no
// card. Show colours span every hue, so the line is white with a dark halo to read
// on any of them.
function NowLine({ minute, today }: { minute: number; today: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useDynamicStyle(ref, { top: `calc(var(--hour-px) * ${minute} / 60)` });
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-schedule-now={today ? 'line' : undefined}
      className={cn(
        // above the cards, below the sticky hour rail (z-10) and the page header
        'pointer-events-none absolute -inset-x-[5px] z-[5] [filter:drop-shadow(0_0_1px_rgb(0_0_0/0.9))_drop-shadow(0_1px_3px_rgb(0_0_0/0.5))]',
        today ? 'h-[3px] bg-white' : 'border-t-2 border-dashed border-white/60',
      )}
    />
  );
}

/** The time on the hour rail, level with the now line. The rail is sticky, so it
 *  stays on screen whichever day a phone is showing. */
function NowTag({ minute }: { minute: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useDynamicStyle(ref, { top: `calc(${HEAD_PX}px + var(--hour-px) * ${minute} / 60 + 1.5px)` });
  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-schedule-now="tag"
      className="pointer-events-none absolute right-0 z-[5] -translate-y-1/2 bg-vermilion px-1 py-[3px] font-mono text-[10.5px] leading-none font-bold tracking-[0.02em] text-white"
    >
      {hh(Math.floor(minute / 60))}:{hh(minute % 60)}
    </span>
  );
}

const TOOL_BUTTON = 'flex min-h-9 cursor-pointer items-center gap-1.5 border border-separator-strong bg-transparent px-2.5 font-mono text-[9px] font-bold tracking-[0.12em] text-muted uppercase hover:border-ink hover:text-ink disabled:cursor-default disabled:opacity-40 disabled:hover:border-separator-strong disabled:hover:text-muted sm:min-h-7';

function HelpItem({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-[84px] flex-none font-bold">{term}</dt>
      <dd className="m-0 min-w-0 flex-1 text-muted">{children}</dd>
    </div>
  );
}
