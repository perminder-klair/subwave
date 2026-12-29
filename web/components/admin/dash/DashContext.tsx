'use client';

// What every Dash widget shares: the status poll, and the one action that may
// run at a time. A widget reads both here and asks for the rest of its data
// itself, so a widget that is not on the page costs no request.
//
// `busy` is one key for the whole Dash on purpose: while one action is out,
// every other control waits for it, whichever widget it is in.

import { createContext, useContext, useState, type ReactNode } from 'react';
import { useAdminAuth } from '../../../lib/adminAuth';
import { useAdminMutation, useAdminQuery, type AdminFetch } from '../../../lib/admin-query';
import { notify, errorMessage } from '../../../lib/notify';
import type { StationLocale } from '../../../lib/types';
import type { SkillRunToast } from '../skills/skill-run';
import { dashKeys, fetchDashStatus, runDashAction } from './queries';
import type { ActResponse, DashStatus, QueueState } from './types';

interface DashAction {
  path: string;
  body: Record<string, unknown> | null;
}

export interface Dash {
  adminFetch: AdminFetch;
  /** Signed in, so reads may go out. */
  ready: boolean;
  /** Null until the first status read lands. */
  status: DashStatus | null;
  statusError: string | null;
  /** `status.queue`, or empty before it lands. */
  queue: QueueState;
  // On-air timestamps render in the station zone so they match what the DJ
  // speaks, not the operator's browser timezone (#418).
  tz: string | undefined;
  locale: StationLocale | undefined;
  /** The key of the action running now, or null. */
  busy: string | null;
  setBusy: (key: string | null) => void;
  /** Posts an action and re-reads the status. Throws; says nothing itself. */
  runAction: (action: DashAction) => Promise<ActResponse>;
  /** `runAction` holding `busy` under `key`, with the answer as a toast. Null
   *  when it failed. */
  act: (
    key: string,
    path: string,
    body: Record<string, unknown> | null,
    label: string,
    // How the answer reads, when the route has its own shapes: a skill's is
    // `skillRunToast`, the Skills page's own reading (skills/skill-run.ts).
    describe?: (j: ActResponse) => SkillRunToast,
  ) => Promise<ActResponse | null>;
}

const DashContext = createContext<Dash | null>(null);

export function useDash(): Dash {
  const dash = useContext(DashContext);
  if (!dash) throw new Error('useDash needs DashProvider (DashPanel)');
  return dash;
}

export function DashProvider({ children }: { children: ReactNode }) {
  const { adminFetch, needsAuth, hydrated } = useAdminAuth();
  const [busy, setBusy] = useState<string | null>(null);

  const ready = hydrated && !needsAuth;
  const statusQuery = useAdminQuery<DashStatus>({
    key: dashKeys.status(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 3_000,
    request: fetchDashStatus,
  });
  const status = statusQuery.data ?? null;

  const actionMutation = useAdminMutation<ActResponse, DashAction>({
    adminFetch,
    toastOnError: false,
    request: ({ path, body }, fetcher) => runDashAction(fetcher, path, body),
    onDone: (_data, _vars, client) => client.invalidateQueries({ queryKey: dashKeys.status() }),
  });

  const act: Dash['act'] = async (key, path, body, label, describe) => {
    setBusy(key);
    try {
      const j = await actionMutation.mutateAsync({ path, body });
      const t = describe?.(j);
      if (t) notify[t.tone](t.message);
      else notify.ok(j.spoken ? `on air: “${j.spoken}”` : `${label} done`);
      return j;
    } catch (e) {
      notify.err(`${label}: ${errorMessage(e)}`);
      return null;
    } finally {
      setBusy(null);
    }
  };

  return (
    <DashContext.Provider
      value={{
        adminFetch,
        ready,
        status,
        statusError: statusQuery.error ? errorMessage(statusQuery.error) : null,
        queue: status?.queue || {},
        tz: status?.timezone,
        locale: status?.locale,
        busy,
        setBusy,
        runAction: actionMutation.mutateAsync,
        act,
      }}
    >
      {children}
    </DashContext.Provider>
  );
}
