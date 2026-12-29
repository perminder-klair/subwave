'use client';

// The Dash's layout, read from the station, and the draft while it is edited.
// Every edit is a rule in dash/layout.ts over the draft; nothing reaches the
// station until Save. The two one-press changes made outside the editor (Hide on
// the Apps card, putting back a card a link asked for) save at once.

import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useAdminMutation, useAdminQuery } from '../../../lib/admin-query';
import { notify, errorMessage } from '../../../lib/notify';
import type { DashLayout, DashPlacement, DashWidgetSize } from '../../../lib/schemas.generated';
import { useDash } from './DashContext';
import {
  addWidget, DEFAULT_LAYOUT, moveWidget, placed, removeWidget, resizeWidget, sameLayout, type Side,
} from './layout';
import { dashKeys, fetchDashLayout, type DashLayoutRead } from './queries';
import { DASH_WIDGETS, dashWidget } from './widgets/catalog';

/** How much width the page has: `phone` is one column (globals.css folds the
 *  cards at the same width), `tight` has no room for thirds. */
export type DashWidth = 'phone' | 'tight' | 'wide';

const PHONE = '(max-width: 640px)';
const TIGHT = '(max-width: 1100px)';

function watchWidth(onChange: () => void): () => void {
  const queries = [PHONE, TIGHT].map(q => window.matchMedia(q));
  queries.forEach(q => q.addEventListener('change', onChange));
  return () => queries.forEach(q => q.removeEventListener('change', onChange));
}

function readWidth(): DashWidth {
  if (window.matchMedia(PHONE).matches) return 'phone';
  return window.matchMedia(TIGHT).matches ? 'tight' : 'wide';
}

// Before layouts, Hide on the Apps card was kept in the browser. It still holds
// here until this station has a layout, which then says for itself.
const APPS_HIDDEN_KEY = 'subwave.admin.appsCardHidden';

function appsHiddenHere(): boolean {
  try {
    return window.localStorage.getItem(APPS_HIDDEN_KEY) === '1';
  } catch {
    return false; // private-mode browsers throw on getItem
  }
}

function forgetAppsHidden(): void {
  try {
    window.localStorage.removeItem(APPS_HIDDEN_KEY);
  } catch { /* as above */ }
}

export interface DashLayoutControls {
  width: DashWidth;
  /** The widgets to draw, in order; null until the station has answered. */
  widgets: DashPlacement[] | null;
  /** The widgets not on the page. */
  available: (typeof DASH_WIDGETS)[number][];
  /** The station can keep a layout, and its own has been read. */
  canEdit: boolean;
  editing: boolean;
  /** The editor is opening, or a save is out. */
  busy: boolean;
  /** The phone has an order of its own. */
  ownPhoneOrder: boolean;
  edit: () => Promise<void>;
  save: () => Promise<void>;
  cancel: () => void;
  reset: () => void;
  move: (id: string, target: string, side: Side) => void;
  resize: (id: string, size: DashWidgetSize) => void;
  add: (id: string) => void;
  remove: (id: string) => void;
  /** Drops the phone's own order. */
  followWide: () => void;
  removeNow: (id: string) => Promise<void>;
  addNow: (id: string) => Promise<boolean>;
}

const LayoutContext = createContext<DashLayoutControls | null>(null);

export function useDashLayout(): DashLayoutControls {
  const layout = useContext(LayoutContext);
  if (!layout) throw new Error('useDashLayout needs DashLayoutProvider (DashPanel)');
  return layout;
}

export function DashLayoutProvider({ children }: { children: ReactNode }) {
  const { adminFetch, ready } = useDash();
  const width = useSyncExternalStore<DashWidth>(watchWidth, readWidth, () => 'wide');
  const phone = width === 'phone';
  const [draft, setDraft] = useState<DashLayout | null>(null);
  const [opening, setOpening] = useState(false);

  // Polled, so a Dash left open follows a change made on another device.
  const layoutQuery = useAdminQuery<DashLayoutRead>({
    key: dashKeys.layout(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 60_000,
    request: fetchDashLayout,
  });

  /** What a station's answer draws. */
  const effective = (saved: DashLayout | null | undefined): DashLayout => (
    saved ?? (appsHiddenHere() ? removeWidget(DEFAULT_LAYOUT, 'apps') : DEFAULT_LAYOUT)
  );

  const saveMutation = useAdminMutation<{ layout: DashLayout | null }, DashLayout>({
    adminFetch,
    toastOnError: false,
    request: async (layout, fetcher) => {
      const response = await fetcher('/dash/layout', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        // The default is saved as no layout, so the page goes on following it.
        body: JSON.stringify({ layout: sameLayout(layout, DEFAULT_LAYOUT) ? null : layout }),
      });
      const body = await response.json().catch(() => ({})) as { layout?: DashLayout | null; error?: string };
      if (!response.ok) throw new Error(body.error || `failed (${response.status})`);
      return { layout: body.layout ?? null };
    },
    onDone: async ({ layout }, _vars, client) => {
      forgetAppsHidden();
      // A poll already out must not land over the answer with the old layout.
      await client.cancelQueries({ queryKey: dashKeys.layout(), exact: true }, { silent: true });
      client.setQueryData<DashLayoutRead>(dashKeys.layout(), { layout, canSave: true });
    },
  });

  const saveLayout = async (layout: DashLayout): Promise<boolean> => {
    try {
      await saveMutation.mutateAsync(layout);
      return true;
    } catch (e) {
      notify.err(`dashboard layout: ${errorMessage(e)}`);
      return false;
    }
  };

  /** The station's layout as it is now, never the last poll's: an edit starts
   *  from it and replaces it whole. Null when it could not be read. */
  const readNow = async (): Promise<DashLayout | null> => {
    const read = await layoutQuery.refetch();
    if (read.isError || !read.data) {
      notify.err(`dashboard layout: ${read.error ? errorMessage(read.error) : 'not read'}`);
      return null;
    }
    return effective(read.data.layout);
  };

  // A layout that can't be read must not cost the operator the page.
  const settled = layoutQuery.isSuccess || layoutQuery.isError;
  const current = draft ?? (settled ? effective(layoutQuery.data?.layout) : null);
  const onPage = current?.widgets.map(w => w.id) ?? [];
  const change = (fn: (layout: DashLayout) => DashLayout) => setDraft(d => d && fn(d));

  return (
    <LayoutContext.Provider
      value={{
        width,
        widgets: current && placed(current, DASH_WIDGETS, phone),
        available: current ? DASH_WIDGETS.filter(w => !onPage.includes(w.id)) : [],
        canEdit: layoutQuery.isSuccess && layoutQuery.data.canSave,
        editing: draft !== null,
        busy: opening || saveMutation.isPending,
        ownPhoneOrder: !!current?.phone,
        edit: async () => {
          setOpening(true);
          const now = await readNow();
          if (now) setDraft(now);
          setOpening(false);
        },
        save: async () => {
          if (draft && await saveLayout(draft)) setDraft(null);
        },
        cancel: () => setDraft(null),
        reset: () => setDraft(DEFAULT_LAYOUT),
        move: (id, target, side) => change(l => moveWidget(l, id, target, side, phone)),
        resize: (id, size) => change(l => resizeWidget(l, id, size)),
        add: id => {
          const widget = dashWidget(id);
          if (widget) change(l => addWidget(l, widget));
        },
        remove: id => change(l => removeWidget(l, id)),
        followWide: () => change(l => ({ ...l, phone: null })),
        removeNow: async id => {
          const now = await readNow();
          if (now && await saveLayout(removeWidget(now, id))) {
            notify.ok(`${dashWidget(id)?.title ?? 'Card'} is off the dashboard. Edit dashboard puts it back.`);
          }
        },
        addNow: async id => {
          const widget = dashWidget(id);
          const now = widget && await readNow();
          return !!now && saveLayout(addWidget(now, widget));
        },
      }}
    >
      {children}
    </LayoutContext.Provider>
  );
}
