'use client';

// Settings → Music source: the Music source page's Source tab
// (music/SourceTab.tsx), shown inside Settings so the Settings section list
// stays on the left. The page itself (Admin → Music source, /admin/music)
// keeps the same tab beside the router's diagnostics (Channels, Signal path,
// Service matrix), which this section links to. The section used to forward
// to that page, and the redirect dropped Settings' section list.
//
// The read is the page's own (same key, same request), so a switch made here
// or there is one cached view.

import Link from 'next/link';
import { adminJson, useAdminQuery, type AdminFetch } from '../../../lib/admin-query';
import { errorMessage } from '../../../lib/notify';
import { SourceTab } from '../music/SourceTab';
import { MUSIC_SOURCE_KEY, type MusicSourceView } from '../music/queries';
import { cardAnchor } from '../ui';

export const MUSIC_SOURCE_PAGE = '/admin/music?tab=source';
const DIAGNOSTICS_PAGE = '/admin/music?tab=channels';
// The Music source page's own poll (router/RouterPanel.tsx HEALTH_POLL_MS).
const HEALTH_POLL_MS = 30_000;

export function MusicSourceSection({ adminFetch, enabled }: { adminFetch: AdminFetch; enabled: boolean }) {
  const statusQuery = useAdminQuery<MusicSourceView>({
    key: MUSIC_SOURCE_KEY,
    adminFetch,
    enabled,
    refetchInterval: () => HEALTH_POLL_MS,
    request: (fetcher, signal) => adminJson<MusicSourceView>(fetcher, '/settings/music-source', undefined, signal),
  });
  const viewError = statusQuery.isError ? errorMessage(statusQuery.error) : null;
  return (
    <div data-card={cardAnchor('Music source page')} className="grid gap-4">
      <SourceTab adminFetch={adminFetch} view={statusQuery.data} viewError={viewError} />
      <div className="text-[13px] text-muted">
        The router&rsquo;s channels, signal path and service matrix are on the{' '}
        <Link href={DIAGNOSTICS_PAGE} className="underline">Music source page</Link>.
      </div>
    </div>
  );
}
