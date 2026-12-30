'use client';

import { useAdminQuery } from '../../../../lib/admin-query';
import { errorMessage } from '../../../../lib/notify';
import { useDash } from '../DashContext';
import { ListenersCard } from '../ListenersCard';
import { dashKeys, fetchConnections } from '../queries';
import type { ConnectionsState } from '../types';

export function ListenersWidget() {
  const { adminFetch, ready } = useDash();
  // Polled slower than status because it hits Icecast's admin interface.
  const connectionsQuery = useAdminQuery<ConnectionsState>({
    key: dashKeys.connections(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 10_000,
    request: fetchConnections,
  });

  return (
    <ListenersCard
      conns={connectionsQuery.data ?? null}
      err={connectionsQuery.error ? errorMessage(connectionsQuery.error) : null}
    />
  );
}
