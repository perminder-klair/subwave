// The Dash's layout, as rules over plain data: what a saved layout (or none)
// draws, how the widgets share their rows, and every edit. The stored shape is
// schemas/dash-layout.ts on the station.

import type { DashLayout, DashPlacement, DashWidgetSize } from '../../../lib/schemas.generated';

/** What the layout needs to know about a widget (widgets/registry.tsx). */
export interface WidgetSpec {
  id: string;
  /** The widths it works at, narrowest first. */
  sizes: readonly DashWidgetSize[];
  /** The width it is added at. */
  size: DashWidgetSize;
}

/** The page nobody has changed. A station that saves nothing follows this, so
 *  it can change with a release. */
export const DEFAULT_LAYOUT: DashLayout = {
  widgets: [
    { id: 'mixing-desk', size: 'full' },
    // The microphone, and the booth's own account beside it, so a line sent to
    // air is read back in the log.
    { id: 'talk-desk', size: 'large' },
    { id: 'booth-log', size: 'medium' },
    // The operator's hand on the music and the talk: fire a segment, steer it,
    // or pin a show.
    { id: 'segments', size: 'full' },
    { id: 'steer', size: 'large' },
    { id: 'takeover', size: 'medium' },
    // Who runs the station, and who is in the room.
    { id: 'broadcast', size: 'large' },
    { id: 'listeners', size: 'medium' },
    { id: 'requests', size: 'full' },
    { id: 'apps', size: 'full' },
  ],
  phone: null,
};

export function sameLayout(a: DashLayout, b: DashLayout): boolean {
  return JSON.stringify([a.widgets.map(w => [w.id, w.size]), a.phone])
    === JSON.stringify([b.widgets.map(w => [w.id, w.size]), b.phone]);
}

const ids = (layout: DashLayout) => layout.widgets.map(w => w.id);

/** The phone's order: its own where it has one, then whatever was added since. */
function phoneIds(layout: DashLayout): string[] {
  const all = ids(layout);
  if (!layout.phone) return all;
  const own = layout.phone.filter(id => all.includes(id));
  return [...own, ...all.filter(id => !own.includes(id))];
}

/** The widgets to draw, in order. One this console doesn't know is left out
 *  (and kept in the layout), and a width the widget can't take becomes its own. */
export function placed(layout: DashLayout, specs: readonly WidgetSpec[], phone: boolean): DashPlacement[] {
  const order = phone ? phoneIds(layout) : ids(layout);
  return order.flatMap(id => {
    const spec = specs.find(s => s.id === id);
    const size = layout.widgets.find(w => w.id === id)?.size;
    if (!spec || !size) return [];
    return [{ id, size: spec.sizes.includes(size) ? size : spec.size }];
  });
}

/* ── Rows ─────────────────────────────────────────────────────────────── */

// A large and a medium split a row 1.45 to 1, three small ones fill it.
const ROW = 2.45;
const WEIGHT: Record<DashWidgetSize, number> = { small: ROW / 3, medium: 1, large: 1.45, full: ROW };
const GAP_PX = 16;
const NEAR = 1e-6;

export interface Slot {
  id: string;
  /** CSS width, gaps taken off. */
  width: string;
  /** Its share of what rounding leaves over in a full row; 0 in a short one. */
  grow: number;
}

/**
 * Deals the widgets into rows, in order, and gives each its width. A row left
 * with too little room for even a small widget stretches to fill, so two mediums
 * are halves. One with more keeps the gap: that is where a widget would fit.
 *
 * `tight`: too narrow a page for thirds, so a small widget takes a medium's room.
 */
export function rowSlots(widgets: readonly DashPlacement[], { phone = false, tight = false } = {}): Slot[] {
  if (phone) return widgets.map(({ id }) => ({ id, width: '100%', grow: 0 }));
  const smallest = tight ? WEIGHT.medium : WEIGHT.small;
  const rows: { id: string; weight: number }[][] = [];
  let used = ROW;
  for (const { id, size } of widgets) {
    const weight = Math.max(WEIGHT[size], smallest);
    if (used + weight > ROW + NEAR) {
      rows.push([]);
      used = 0;
    }
    rows[rows.length - 1]!.push({ id, weight });
    used += weight;
  }
  return rows.flatMap(row => {
    const sum = row.reduce((n, w) => n + w.weight, 0);
    const full = ROW - sum < smallest - NEAR;
    return row.map(({ id, weight }) => {
      // A short row's widgets are as wide as in the full row they'd be part of.
      const share = full ? weight / sum : weight / ROW;
      const gaps = full ? row.length - 1 : Math.round(ROW / weight) - 1;
      return { id, width: `calc((100% - ${gaps * GAP_PX}px) * ${share.toFixed(5)})`, grow: full ? weight : 0 };
    });
  });
}

/* ── Edits ────────────────────────────────────────────────────────────── */

export type Side = 'before' | 'after';

function moveId(order: string[], id: string, target: string, side: Side): string[] {
  if (id === target || !order.includes(id) || !order.includes(target)) return order;
  const rest = order.filter(x => x !== id);
  rest.splice(rest.indexOf(target) + (side === 'after' ? 1 : 0), 0, id);
  return rest;
}

/** Puts a widget beside another. On a phone only the phone's order moves. */
export function moveWidget(layout: DashLayout, id: string, target: string, side: Side, phone: boolean): DashLayout {
  if (phone) {
    const order = moveId(phoneIds(layout), id, target, side);
    // The same order as the wide page is no order of its own.
    return { ...layout, phone: order.join() === ids(layout).join() ? null : order };
  }
  const order = moveId(ids(layout), id, target, side);
  return { ...layout, widgets: order.map(x => layout.widgets.find(w => w.id === x)!) };
}

export function resizeWidget(layout: DashLayout, id: string, size: DashWidgetSize): DashLayout {
  return { ...layout, widgets: layout.widgets.map(w => (w.id === id ? { ...w, size } : w)) };
}

/** Adds a widget at the end, at its own width. */
export function addWidget(layout: DashLayout, spec: WidgetSpec): DashLayout {
  if (ids(layout).includes(spec.id)) return layout;
  return { ...layout, widgets: [...layout.widgets, { id: spec.id, size: spec.size }] };
}

export function removeWidget(layout: DashLayout, id: string): DashLayout {
  return {
    widgets: layout.widgets.filter(w => w.id !== id),
    phone: layout.phone?.filter(x => x !== id) ?? null,
  };
}
