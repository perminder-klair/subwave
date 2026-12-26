'use client';

import { createContext, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '../../ui/button';
import { Check, PanelsTopLeft, LayoutGrid, RotateCcw, X } from 'lucide-react';
import { parseLayouts, STORAGE_KEY, type GridSize, type SavedDashLayouts, type DashRow, CUSTOM_CARD_TYPES, type CustomCardKind, type CartRef } from './grid-layout';

const CHANGE_EVENT = 'subwave-dash-layout-change';
let unavailableStorage: string | null = null;

function readStorage(): string | null {
  try { return window.localStorage.getItem(STORAGE_KEY); }
  catch { return unavailableStorage; }
}

function subscribe(callback: () => void) {
  window.addEventListener('storage', callback);
  window.addEventListener(CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(CHANGE_EVENT, callback);
  };
}

function writeStorage(layouts: SavedDashLayouts) {
  const raw = JSON.stringify(layouts);
  try { window.localStorage.setItem(STORAGE_KEY, raw); }
  catch { unavailableStorage = raw; }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

type LayoutContextValue = {
  editing: boolean;
  narrow: boolean;
  setNarrow: (value: boolean) => void;
  layouts: SavedDashLayouts;
  update: (size: GridSize, positions: DashRow[]) => void;
  toggleHidden: (id: string) => void;
  addCustom: (kind: CustomCardKind, name: string) => void;
  renameCustom: (id: string, name: string) => void;
  removeCustom: (id: string) => void;
  setCarts: (id: string, carts: CartRef[] | undefined) => void;
  start: () => void;
  cancel: () => void;
  save: () => void;
  restore: () => void;
};
const LayoutContext = createContext<LayoutContextValue | null>(null);

export function DashLayoutProvider({ pathname, children }: { pathname: string | null; children: ReactNode }) {
  const raw = useSyncExternalStore(subscribe, readStorage, () => null);
  const saved = useMemo(() => parseLayouts(raw), [raw]);
  const [draft, setDraft] = useState<SavedDashLayouts | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [lastPath, setLastPath] = useState(pathname);
  // Discard an unfinished edit when leaving the Dash.
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setDraft(null);
  }
  const editing = pathname === '/admin/dash' && draft !== null;
  const value: LayoutContextValue = {
    editing,
    narrow,
    setNarrow,
    layouts: editing ? draft : saved,
    update: (size, positions) => setDraft(current => current && ({ ...current, [size]: positions })),
    addCustom: (kind, name) => setDraft(current => {
      if (!current) return current;
      const id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      return { ...current, customCards: [...(current.customCards ?? []),
        { id, kind, name: name.trim().slice(0, 80) || CUSTOM_CARD_TYPES[kind] }] };
    }),
    renameCustom: (id, name) => setDraft(current => current && ({
      ...current, customCards: current.customCards?.map(card => card.id === id
        ? { ...card, name: name.trim().slice(0, 80) || CUSTOM_CARD_TYPES[card.kind] } : card),
    })),
    setCarts: (id, carts) => setDraft(current => current && ({
      ...current, customCards: current.customCards?.map(card => card.id === id && card.kind === 'cartwall'
        ? { ...card, carts } : card),
    })),
    removeCustom: id => setDraft(current => {
      if (!current) return current;
      const next = { ...current, customCards: current.customCards?.filter(card => card.id !== id),
        hidden: current.hidden?.filter(item => item !== id) };
      for (const size of ['desktop', 'mobile'] as const) {
        if (!current[size]) continue;
        next[size] = current[size]?.map(row => {
          if (![...row.full, ...row.left, ...row.right].includes(id)) return row;
          const heights = { ...row.heights };
          delete heights[id];
          return { full: row.full.filter(x => x !== id), left: row.left.filter(x => x !== id),
            right: row.right.filter(x => x !== id), heights, locked: false };
        }).filter(row => row.full.length || row.left.length || row.right.length);
      }
      return next;
    }),
    toggleHidden: id => setDraft(current => {
      if (!current) return current;
      const hidden = new Set(current.hidden ?? []);
      if (hidden.has(id)) hidden.delete(id);
      else hidden.add(id);
      return { ...current, hidden: [...hidden] };
    }),
    start: () => { if (pathname === '/admin/dash') setDraft(saved); },
    cancel: () => setDraft(null),
    save: () => { if (draft) writeStorage(draft); setDraft(null); },
    restore: () => setDraft(current => current && ({ customCards: current.customCards })),
  };
  return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>;
}

export function useDashLayout() {
  const context = useContext(LayoutContext);
  if (!context) throw new Error('Dash layout controls require DashLayoutProvider');
  return context;
}

export function DashLayoutControls({ available }: { available: boolean }) {
  const { editing, narrow, start, cancel, save, restore } = useDashLayout();
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Dashboard layout">
      {editing ? <>
        <Button type="button" size="sm" variant="ghost" onClick={() => window.dispatchEvent(new Event('subwave-open-dash-cards'))}><PanelsTopLeft size={13} /> Cards</Button>
        <Button type="button" size="sm" variant="ghost" onClick={restore}><RotateCcw size={13} /> Default</Button>
        <Button type="button" size="sm" variant="ghost" onClick={cancel}><X size={13} /> Cancel</Button>
        <Button type="button" size="sm" variant="ghost" onClick={save}><Check size={13} /> Save</Button>
      </> : (
        <Button type="button" size="sm" variant="ghost" disabled={!available} onClick={start} aria-label="Edit layout"
          title={available ? 'Edit dashboard layout' : 'Layout editing is available on Dash'}>
          <LayoutGrid size={13} aria-hidden />
          <span className={available && narrow ? 'sr-only' : 'max-[640px]:sr-only'}>Edit layout</span>
        </Button>
      )}
    </div>
  );
}
