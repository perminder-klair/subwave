'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, GripVertical, MoveVertical, Ellipsis, Link2 } from 'lucide-react';
import { buttonVariants } from '../../ui/button';
import { useDynamicStyle } from '../../../hooks/useDynamicStyle';
import { useDashLayout } from './DashLayoutControls';
import { Sheet } from '../../ui/sheet';
import { PlaceBoxControl } from './PlaceBoxControl';
import { DashCustomCardsControls } from './DashCustomCardsControls';
import { defaultRows as makeRows, mergeRows, moveBox, singleColumnRows, resizeBox, resizeLockedRow, setRowLock, type CustomDashCard, type DashRow, type BoxMeasure, type DashDefaultRows, type DashDefaultStacks, type DropTarget, type Slot } from './grid-layout';
import styles from './DashGrid.module.css';

export type DashBox = { id: string; label: string; content: ReactNode };
const SLOTS: Slot[] = ['full', 'left', 'right'];

function BoxContent({ id, height, editing, dragging, children }: {
  id: string; height?: number; editing: boolean; dragging: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDynamicStyle(ref, { '--dash-height': height === undefined ? null : `${height}px` });
  return <div ref={ref} data-dash-content={id} inert={editing}
    className={[height === undefined ? styles.content : styles.fixed, dragging ? styles.dragging : ''].join(' ')}>
    {children}
  </div>;
}

function AlignmentGuide({ y }: { y: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useDynamicStyle(ref, { '--guide-y': `${y}px` });
  return <div ref={ref} className={styles.alignGuide} aria-hidden="true" />;
}

export function DashGrid({ boxes: baseBoxes, defaultRows, defaultStacks, renderCustom }: {
  boxes: DashBox[];
  defaultRows?: DashDefaultRows;
  defaultStacks?: DashDefaultStacks;
  renderCustom?: (card: CustomDashCard) => ReactNode;
}) {
  const { editing, layouts, update, toggleHidden, restore, narrow: mobile, setNarrow } = useDashLayout();
  const boxes = [...baseBoxes, ...(renderCustom ? (layouts.customCards ?? []).map(card => ({
    id: card.id, label: card.name, content: renderCustom(card),
  })) : [])];
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [previewRows, setPreviewRows] = useState<DashRow[] | null>(null);
  const [cardsOpen, setCardsOpen] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [guide, setGuide] = useState<number | null>(null);
  useEffect(() => {
    const open = () => setCardsOpen(true);
    window.addEventListener('subwave-open-dash-cards', open);
    return () => window.removeEventListener('subwave-open-dash-cards', open);
  }, []);
  const gridRef = useRef<HTMLDivElement>(null);
  const size = mobile ? 'mobile' : 'desktop';
  const ids = boxes.map(box => box.id);
  const rows = useMemo(() => {
    const merged = mergeRows(layouts[size], makeRows(size, ids, defaultRows, defaultStacks));
    return mobile ? singleColumnRows(merged) : merged;
  }, [layouts, size, mobile, ids, defaultRows, defaultStacks]);
  const hidden = new Set(layouts.hidden ?? []);
  const visible = new Set(ids.filter(id => !hidden.has(id)));

  // Observe the available content width, including sidebar changes.
  const observer = useRef<ResizeObserver | null>(null);
  const attach = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!node) return;
    gridRef.current = node;
    const read = () => setNarrow(node.getBoundingClientRect().width <= 640);
    observer.current = new ResizeObserver(read);
    observer.current.observe(node);
    read();
  }, [setNarrow]);

  const move = (id: string, destination: DropTarget) => update(size, moveBox(rows, id, destination));
  const focusControl = (id: string, selector: string, fallback?: string) => {
    requestAnimationFrame(() => {
      const box = [...(gridRef.current?.querySelectorAll<HTMLElement>('[data-dash-box]') ?? [])]
        .find(element => element.dataset.dashBox === id);
      (box?.querySelector<HTMLElement>(selector) ?? (fallback ? box?.querySelector<HTMLElement>(fallback) : null))?.focus();
    });
  };

  const findTarget = (x: number, y: number): DropTarget | null => {
    const grid = gridRef.current;
    if (!grid) return null;
    const bounds = grid.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null;
    const elements = [...grid.querySelectorAll<HTMLElement>('[data-dash-row]')];
    const hit = elements.find(el => {
      const r = el.getBoundingClientRect();
      return y >= r.top && y <= r.bottom;
    });
    if (!hit) {
      const following = elements.find(el => el.getBoundingClientRect().top > y);
      return { row: following ? Number(following.dataset.dashRow) : rows.length, slot: 'full', insert: true };
    }
    const row = Number(hit.dataset.dashRow);
    const rect = hit.getBoundingClientRect();
    if (y - rect.top < 12) return { row, slot: 'full', insert: true };
    if (rect.bottom - y < 12) return { row: row + 1, slot: 'full', insert: true };
    const leftColumn = hit.querySelector<HTMLElement>('[data-dash-slot="left"]');
    const split = leftColumn?.getBoundingClientRect().right ?? bounds.left + bounds.width * 130 / 220;
    const slot: Slot = mobile ? 'full' : x < split ? 'left' : 'right';
    const column = hit.querySelector<HTMLElement>(`[data-dash-slot="${slot}"]`);
    const items = column ? [...column.querySelectorAll<HTMLElement>('[data-dash-box]')] : [];
    const index = items.findIndex(el => {
      const r = el.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    return { row, slot, index: index < 0 ? items.length : index };
  };

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let destination: DropTarget | null = null;
    const onMove = (e: PointerEvent) => {
      if (!active && Math.hypot(e.clientX - startX, e.clientY - startY) < 5) return;
      active = true;
      setDragging(id);
      destination = findTarget(e.clientX, e.clientY);
      setTarget(destination);
      if (e.clientY < 60) window.scrollBy(0, -18);
      else if (e.clientY > window.innerHeight - 60) window.scrollBy(0, 18);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      setDragging(null);
      setTarget(null);
    };
    const onUp = () => {
      if (active && destination) move(id, destination);
      cleanup();
    };
    const onCancel = () => cleanup();
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const measure = (): BoxMeasure => {
    const measured: BoxMeasure = {};
    gridRef.current?.querySelectorAll<HTMLElement>('[data-dash-content]').forEach(el => {
      if (el.dataset.dashContent) measured[el.dataset.dashContent] = Math.round(el.getBoundingClientRect().height);
    });
    return measured;
  };

  const startResize = (event: ReactPointerEvent<HTMLButtonElement>, row: number, id?: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const start = event.clientY;
    const measured = measure();
    const initialEdge = id ? [...(gridRef.current?.querySelectorAll<HTMLElement>('[data-dash-box]') ?? [])]
      .find(el => el.dataset.dashBox === id)?.getBoundingClientRect().bottom : undefined;
    const candidates = [...(gridRef.current?.querySelectorAll<HTMLElement>('[data-dash-box]') ?? [])]
      .filter(el => el.dataset.dashBox !== id).map(el => el.getBoundingClientRect().bottom);
    let result = rows;
    const onMove = (e: PointerEvent) => {
      let delta = e.clientY - start;
      // The preview changes the DOM, so use the initial edge throughout the gesture.
      if (initialEdge !== undefined) {
        const near = candidates.find(y => Math.abs(y - (initialEdge + delta)) <= 6);
        if (near !== undefined) delta = near - initialEdge;
        setGuide(near ?? null);
      }
      result = id ? resizeBox(rows, row, id, delta, measured)
        : resizeLockedRow(rows, row, delta, measured);
      setPreviewRows(result);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      setPreviewRows(null);
      setGuide(null);
    };
    const onUp = () => { update(size, result); cleanup(); };
    const onCancel = () => cleanup();
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const autoHeight = (row: number, id: string) => {
    update(size, rows.map((item, i) => {
      if (i !== row) return item;
      const heights = { ...item.heights };
      delete heights[id];
      return { ...item, heights, locked: false };
    }));
  };

  const moveNarrow = (id: string, row: number, direction: -1 | 1) => {
    const visibleRows = rows.flatMap((item, index) => item.full.some(box => visible.has(box)) ? [index] : []);
    const position = visibleRows.indexOf(row);
    const neighbor = visibleRows[position + direction];
    if (neighbor === undefined) return;
    move(id, { row: neighbor + (direction === 1 ? 1 : 0), slot: 'full', insert: true });
    const up = 'button[aria-label$=" up"]:not(:disabled)';
    const down = 'button[aria-label$=" down"]:not(:disabled)';
    focusControl(id, direction === 1 ? down : up, direction === 1 ? up : down);
  };

  const renderBox = (id: string, row: number, slot: Slot) => {
    const box = boxes.find(item => item.id === id);
    if (!box) return null;
    return (
      <div key={id} data-dash-box={id} className={styles.box}>
        {editing && <div className={styles.editChrome}>
          {mobile ? <>
            <button type="button" onClick={() => moveNarrow(id, row, -1)} aria-label={`Move ${box.label} up`} disabled={!rows.slice(0, row).some(item => item.full.some(b => visible.has(b)))}><ArrowUp size={16} /></button>
            <button type="button" onClick={() => moveNarrow(id, row, 1)} aria-label={`Move ${box.label} down`} disabled={!rows.slice(row + 1).some(item => item.full.some(b => visible.has(b)))}><ArrowDown size={16} /></button>
          </> : <>
            <button type="button" className={styles.grip} onPointerDown={event => startDrag(event, id)}
              onClick={() => setMenu(menu === id ? null : id)} aria-label={`Drag or place ${box.label}`}><GripVertical size={16} /></button>
            <button type="button" aria-expanded={menu === id} aria-label={`Options for ${box.label}`} onClick={() => setMenu(menu === id ? null : id)}><Ellipsis size={16} /></button>
            {menu === id && <div className={styles.boxMenu}>
              <strong>{box.label}</strong>
              <PlaceBoxControl id={id} rows={rows} labels={new Map(boxes.map(b => [b.id, b.label]))}
                onPlace={destination => { move(id, destination); setMenu(null); }} />
              {SLOTS.map(option => <button type="button" key={option} aria-pressed={slot === option} onClick={() => {
                move(id, { row: option === 'full' ? row + 1 : row, slot: option, insert: option === 'full' && slot !== 'full' }); setMenu(null);
              }}>{option}</button>)}
              <button type="button" onClick={() => { autoHeight(row, id); setMenu(null); }}>Auto height</button>
              <button type="button" onClick={() => { toggleHidden(id); setMenu(null); }}>Hide card</button>
              <button type="button" onClick={() => setMenu(null)}>Close</button>
            </div>}
          </>}
        </div>}
        <BoxContent id={id} height={(previewRows ?? rows)[row]?.heights?.[id]} editing={editing} dragging={dragging === id}>
          {box.content}
        </BoxContent>
        {editing && !mobile && <div className={styles.heightTools}>
          <button type="button" className={styles.edgeHandle} onPointerDown={event => startResize(event, row, id)}
            onDoubleClick={() => autoHeight(row, id)}
            onKeyDown={event => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
              event.preventDefault();
              update(size, resizeBox(rows, row, id, event.key === 'ArrowUp' ? -16 : 16, measure()));
            }} aria-label={`Resize height of ${box.label}`} title="Drag or use arrow keys. Double-click for automatic height." />

        </div>}
      </div>
    );
  };

  return (
    <div ref={attach} className={styles.grid}>
      <Sheet open={editing && cardsOpen} onOpenChange={setCardsOpen} title="Dashboard cards">
        <div className={styles.visibilityTools}>
          {boxes.map(box => <label key={box.id}><input type="checkbox" checked={!hidden.has(box.id)}
            onChange={() => toggleHidden(box.id)} />{box.label}</label>)}
        </div>
        {renderCustom && <DashCustomCardsControls />}
        <button type="button" onClick={restore}>Restore default layout</button>
      </Sheet>
      {guide !== null && <AlignmentGuide y={guide} />}
      {(previewRows ?? rows).map((row, index) => {
        const full = row.full.filter(id => visible.has(id));
        const left = row.left.filter(id => visible.has(id));
        const right = row.right.filter(id => visible.has(id));
        if (!full.length && !left.length && !right.length) return null;
        const highlighted = target && !target.insert && target.row === index;
        return (
          <div key={index} data-dash-row={index}
            data-voice-row={left.includes('voice') && right.includes('booth') || undefined}
            data-drop-side={highlighted && full.length ? target.slot : undefined}
            className={full.length || mobile ? styles.fullRow : styles.row}>
            {editing && !mobile && left.length > 0 && right.length > 0 && <div className={styles.rowTools}>
              <button type="button" className={buttonVariants({ size: 'sm', variant: 'ghost' })} aria-pressed={!!row.locked}
                onClick={() => update(size, setRowLock(rows, index, measure(), !row.locked))}>
                <><Link2 size={14} aria-hidden /> {row.locked ? 'Heights linked' : 'Link heights'}</>
              </button>
              {row.locked && <button type="button" className={buttonVariants({ size: 'sm', variant: 'ghost', className: styles.resize })}
                onPointerDown={event => startResize(event, index)}
                onKeyDown={event => {
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                  event.preventDefault();
                  update(size, resizeLockedRow(rows, index, event.key === 'ArrowUp' ? -16 : 16, measure()));
                }} title="Drag to resize both columns" aria-label="Resize locked row"><MoveVertical aria-hidden /> Row height</button>}
            </div>}
            {full.length ? <div data-dash-slot="full" className={highlighted && target.slot === 'full' ? styles.highlight : undefined}>
              {full.map(id => renderBox(id, index, 'full'))}
            </div> : <>
              <div data-dash-slot="left" className={highlighted && target.slot === 'left' ? styles.highlight : undefined}>
                {left.map(id => renderBox(id, index, 'left'))}
              </div>
              <div data-dash-slot="right" className={highlighted && target.slot === 'right' ? styles.highlight : undefined}>
                {right.map(id => renderBox(id, index, 'right'))}
              </div>
            </>}
            {dragging && !mobile && <div className={styles.dropGuide} aria-hidden="true">
              <span>Left column</span><span>Right column</span>
            </div>}
            {target?.insert && target.row === index && <div className={styles.insert} />}
          </div>
        );
      })}
      {editing && !mobile && <div className={target?.insert && target.row === rows.length ? styles.endActive : styles.end}>Drop here for a new row</div>}
    </div>
  );
}
