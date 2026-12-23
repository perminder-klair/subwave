// Each row has a full-width box or two independently stacked columns.
export const STORAGE_KEY = 'subwave:admin:dash-layout:v1';
export type GridSize = 'desktop' | 'mobile';
export type Slot = 'full' | 'left' | 'right';
export type DashRow = {
  full: string[];
  left: string[];
  right: string[];
  heights?: Record<string, number>;
  locked?: boolean;
};
export const CUSTOM_CARD_TYPES = {
  artwork: 'Now Playing Artwork',
  persona: 'On-Air DJ Persona Avatar',
  cartwall: 'Cartwall',
} as const;
export type CustomCardKind = keyof typeof CUSTOM_CARD_TYPES;
export type CartRef = { kind: 'jingles' | 'sfx'; file: string };
export type CustomDashCard = { id: string; kind: CustomCardKind; name: string; carts?: CartRef[] };
export type PlayheadStyle = 'magnifier' | 'plain';
export type SavedDashLayouts = Partial<Record<GridSize, DashRow[]>> & {
  hidden?: string[];
  customCards?: CustomDashCard[];
  playhead?: PlayheadStyle;
};
export type DashDefaultRows = readonly (readonly string[])[];
export type DashDefaultStacks = Readonly<Record<string, readonly string[]>>;
export const DEFAULT_ROWS: DashDefaultRows = [
  ['station'], ['mixing'], ['voice', 'booth'], ['segments'],
  ['steer', 'takeover'], ['broadcast', 'listeners'], ['requests'], ['apps'],
];

const emptyRow = (): DashRow => ({ full: [], left: [], right: [] });

export function defaultRows(
  size: GridSize, ids: readonly string[], rows: DashDefaultRows = DEFAULT_ROWS,
  stacks: DashDefaultStacks = {},
): DashRow[] {
  if (size === 'mobile') return ids.map(id => ({ ...emptyRow(), full: [id] }));
  const available = new Set(ids);
  const placed = new Set<string>();
  const result: DashRow[] = [];
  for (const row of rows) {
    const columns = row.map(id => (stacks[id] ?? [id]).filter(child => available.has(child)));
    const nonempty = columns.filter(column => column.length);
    if (!nonempty.length) continue;
    const next = emptyRow();
    if (row.length === 1) next.full = nonempty[0] ?? [];
    else {
      next.left = columns[0] ?? [];
      next.right = columns[1] ?? [];
    }
    for (const id of [...next.full, ...next.left, ...next.right]) placed.add(id);
    result.push(next);
  }
  for (const id of ids) if (!placed.has(id)) result.push({ ...emptyRow(), full: [id] });
  return result;
}

// Keep unavailable boxes in storage and append newly registered boxes.
export function mergeRows(saved: DashRow[] | undefined, defaults: DashRow[]): DashRow[] {
  if (!saved) return defaults;
  const present = new Set(saved.flatMap(row => [...row.full, ...row.left, ...row.right]));
  const missing = defaults.flatMap(row => [...row.full, ...row.left, ...row.right]).filter(id => !present.has(id));
  return [...saved, ...missing.map(id => ({ ...emptyRow(), full: [id] }))];
}

// Narrow layouts use their own ordering and never apply desktop sizing.
export function singleColumnRows(rows: DashRow[]): DashRow[] {
  return rows.flatMap(row => [...row.full, ...row.left, ...row.right]
    .map(id => ({ ...emptyRow(), full: [id] })));
}

export type DropTarget = { row: number; slot: Slot; index?: number; insert?: boolean };

export function moveBox(rows: DashRow[], id: string, target: DropTarget): DashRow[] {
  const previous = rows.find(row => [...row.full, ...row.left, ...row.right].includes(id));
  const height = previous?.heights?.[id];
  const next: DashRow[] = rows.map(row => {
    const heights = { ...row.heights };
    delete heights[id];
    return {
      full: row.full.filter(item => item !== id),
      left: row.left.filter(item => item !== id),
      right: row.right.filter(item => item !== id),
      ...(Object.keys(heights).length ? { heights } : {}),
      ...(row.locked !== undefined ? { locked: row === previous ? false : row.locked } : {}),
    };
  });
  const row = next[target.row];
  if (row && !target.insert && target.slot !== 'full' && row.full.length) {
    const opposite = target.slot === 'left' ? 'right' : 'left';
    row[opposite] = row.full;
    row.full = [];
  }
  if (target.insert || !row || (target.slot === 'full' && (row.left.length || row.right.length))) {
    const added = emptyRow();
    added[target.slot].push(id);
    next.splice(Math.max(0, Math.min(next.length, target.row)), 0, added);
  } else {
    const column = row[target.slot];
    column.splice(Math.max(0, Math.min(column.length, target.index ?? column.length)), 0, id);
  }
  const destination = next.find(r => [...r.full, ...r.left, ...r.right].includes(id));
  if (destination && height !== undefined) destination.heights = { ...destination.heights, [id]: height };
  if (destination?.locked) destination.locked = false;
  return next.filter(r => r.full.length || r.left.length || r.right.length);
}

export function parseLayouts(raw: string | null): SavedDashLayouts {
  if (!raw) return {};
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object') return {};
    const result: SavedDashLayouts = {};
    const settings = data as Record<string, unknown>;
    if (settings.playhead === 'magnifier' || settings.playhead === 'plain') result.playhead = settings.playhead;
    if (Array.isArray(settings.customCards)) {
      const seenCards = new Set<string>();
      result.customCards = settings.customCards.filter((card): card is CustomDashCard => {
        if (!card || typeof card !== 'object' || typeof card.id !== 'string'
          || !/^custom-[a-z0-9-]{1,56}$/.test(card.id) || seenCards.has(card.id)
          || typeof card.kind !== 'string' || !Object.hasOwn(CUSTOM_CARD_TYPES, card.kind)
          || typeof card.name !== 'string' || !card.name.trim() || card.name.length > 80) return false;
        if (card.carts !== undefined && (!Array.isArray(card.carts) || card.carts.length > 1000
          || !card.carts.every((cart: CartRef | null) => cart && (cart.kind === 'jingles' || cart.kind === 'sfx')
            && typeof cart.file === 'string' && cart.file.length > 0 && cart.file.length <= 255
            && !/[\\/]/.test(cart.file)))) return false;
        seenCards.add(card.id);
        return true;
      });
    }
    const hidden = settings.hidden;
    if (Array.isArray(hidden)) {
      result.hidden = [...new Set(hidden.filter((id): id is string =>
        typeof id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(id)))];
    }
    for (const size of ['desktop', 'mobile'] as const) {
      const list: unknown = (data as Record<string, unknown>)[size];
      if (!Array.isArray(list) || list.length > 100) continue;
      const seen = new Set<string>();
      const validId = (id: unknown) => {
        if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(id) || seen.has(id)) return false;
        seen.add(id);
        return true;
      };
      // Read layouts saved by the earlier free-form grid.
      if (list.length && list[0] && typeof list[0].i === 'string') {
        const old = list as { i: string; x: number; y: number; w: number; baseH?: number; fixedH?: number }[];
        if (!old.every(p => p && validId(p.i) && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.w))) continue;
        const rows: DashRow[] = [];
        let rowBottom = -1;
        for (const p of [...old].sort((a, b) => a.y - b.y || a.x - b.x)) {
          const slot: Slot = size === 'mobile' || p.w >= 165 ? 'full' : p.x + p.w / 2 < 130 ? 'left' : 'right';
          let row = rows.at(-1);
          if (!row || p.y >= rowBottom || slot === 'full' || row.full.length) {
            row = emptyRow();
            rows.push(row);
            rowBottom = p.y + (p.fixedH ?? p.baseH ?? 47);
          } else rowBottom = Math.max(rowBottom, p.y + (p.fixedH ?? p.baseH ?? 47));
          row[slot].push(p.i);
        }
        result[size] = rows;
      } else if (list.every((row: DashRow | null) => row && Array.isArray(row.full)
        && Array.isArray(row.left) && Array.isArray(row.right)
        && !(row.full.length && (row.left.length || row.right.length))
        && (row.locked === undefined || typeof row.locked === 'boolean')
        && (row.heights === undefined || (row.heights && typeof row.heights === 'object'
          && Object.entries(row.heights).every(([id, h]) => [...row.full, ...row.left, ...row.right].includes(id)
            && typeof h === 'number' && Number.isFinite(h) && h >= MIN_HEIGHT && h <= MAX_HEIGHT)))
        && [...row.full, ...row.left, ...row.right].every(validId))) {
        result[size] = list;
      }
    }
    return result;
  } catch { return {}; }
}

export const MIN_HEIGHT = 96;
export const MAX_HEIGHT = 8000;
export const COLUMN_GAP = 16;
export type BoxMeasure = Record<string, number>;

const clampHeight = (height: number) => Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(height)));
const measuredHeight = (row: DashRow, id: string, measured: BoxMeasure) =>
  row.heights?.[id] ?? measured[id] ?? MIN_HEIGHT;

// Locking captures the current content heights and stretches the shorter column.
export function setRowLock(rows: DashRow[], index: number, measured: BoxMeasure, locked: boolean): DashRow[] {
  return rows.map((row, i) => {
    if (i !== index || !row.left.length || !row.right.length) return row;
    if (!locked) return { ...row, locked: false };
    const heights: Record<string, number> = { ...row.heights };
    const visible = (ids: string[]) => ids.filter(id => measured[id] !== undefined);
    const leftIds = visible(row.left);
    const rightIds = visible(row.right);
    if (!leftIds.length || !rightIds.length) return row;
    for (const id of [...leftIds, ...rightIds]) heights[id] = clampHeight(measuredHeight(row, id, measured));
    const total = (ids: string[]) => ids.reduce((sum, id) => sum + (heights[id] ?? MIN_HEIGHT), 0)
      + Math.max(0, ids.length - 1) * COLUMN_GAP;
    const left = total(leftIds);
    const right = total(rightIds);
    const shorter = left < right ? leftIds : rightIds;
    const last = shorter.at(-1);
    if (last) heights[last] = clampHeight((heights[last] ?? MIN_HEIGHT) + Math.abs(left - right));
    return { ...row, heights, locked: true };
  });
}

// A locked divider compensates within its column. A single box grows with
// the opposite column's last box so the two column totals stay equal.
export function resizeBox(rows: DashRow[], index: number, id: string, delta: number, measured: BoxMeasure): DashRow[] {
  return rows.map((row, i) => {
    if (i !== index) return row;
    const column = [row.full, row.left, row.right].find(ids => ids.includes(id));
    if (!column) return row;
    const heights = { ...row.heights };
    const start = measuredHeight(row, id, measured);
    let change = Math.round(delta);
    let partner: string | undefined;
    let direction = -1;
    if (row.locked && column !== row.full) {
      const visibleColumn = column.filter(item => measured[item] !== undefined);
      const position = visibleColumn.indexOf(id);
      partner = visibleColumn[position + 1] ?? visibleColumn[position - 1];
      if (!partner) {
        partner = (column === row.left ? row.right : row.left).filter(item => measured[item] !== undefined).at(-1);
        direction = 1;
      }
    }
    const other = partner ? measuredHeight(row, partner, measured) : 0;
    change = Math.max(MIN_HEIGHT - start, Math.min(MAX_HEIGHT - start, change));
    if (partner) {
      const low = direction === 1 ? MIN_HEIGHT - other : other - MAX_HEIGHT;
      const high = direction === 1 ? MAX_HEIGHT - other : other - MIN_HEIGHT;
      change = Math.max(low, Math.min(high, change));
      heights[partner] = Math.round(other + direction * change);
    }
    heights[id] = Math.round(start + change);
    return { ...row, heights };
  });
}

// Resize both column totals together, leaving the internal dividers in place.
export function resizeLockedRow(rows: DashRow[], index: number, delta: number, measured: BoxMeasure): DashRow[] {
  return rows.map((row, i) => {
    if (i !== index || !row.locked) return row;
    const left = row.left.filter(id => measured[id] !== undefined).at(-1);
    const right = row.right.filter(id => measured[id] !== undefined).at(-1);
    if (!left || !right) return row;
    const a = measuredHeight(row, left, measured);
    const b = measuredHeight(row, right, measured);
    const change = Math.max(MIN_HEIGHT - a, MIN_HEIGHT - b,
      Math.min(MAX_HEIGHT - a, MAX_HEIGHT - b, Math.round(delta)));
    return { ...row, heights: { ...row.heights, [left]: a + change, [right]: b + change } };
  });
}
