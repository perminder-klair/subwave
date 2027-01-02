'use client';

import { useAdminQuery } from '../../../../lib/admin-query';
import { errorMessage } from '../../../../lib/notify';
import { useDash } from '../DashContext';
import { dashKeys, fetchRequests } from '../queries';
import { RequestsCard } from '../RequestsCard';
import type { RequestEntry } from '../types';

export function RequestsWidget() {
  const { adminFetch, ready, tz, locale } = useDash();
  // A review surface, not a live ticker.
  const requestsQuery = useAdminQuery<RequestEntry[]>({
    key: dashKeys.requests(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 10_000,
    request: fetchRequests,
  });

  return (
    <RequestsCard
      requests={requestsQuery.data ?? null}
      err={requestsQuery.error ? errorMessage(requestsQuery.error) : null}
      tz={tz}
      locale={locale}
    />
  );
}
