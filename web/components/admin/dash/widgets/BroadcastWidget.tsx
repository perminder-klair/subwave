'use client';

import { useAdminQuery } from '../../../../lib/admin-query';
import { BroadcastCard } from '../BroadcastCard';
import { useDash } from '../DashContext';
import { dashKeys, fetchStationMode } from '../queries';

export function BroadcastWidget() {
  const { adminFetch, ready, status, queue: q, tz, locale, busy, act } = useDash();
  // The public /state carries the mode alone. Who changed it and when, and the
  // auto-return clock (S19), are on the admin read, fetched again whenever the
  // mode moves (the key holds it) and polled outside Auto, where every press
  // moves the clock's deadline.
  const liveMode = status?.queue?.mode?.mode;
  const liveRunsAs = status?.queue?.mode?.runsAs;
  const modeQuery = useAdminQuery({
    key: dashKeys.mode(liveMode ?? 'auto'), adminFetch, enabled: ready && !!liveMode, staleTime: 0,
    refetchInterval: () => (liveRunsAs && liveRunsAs !== 'auto' ? 3_000 : false),
    request: fetchStationMode,
  });
  const modeRecord = modeQuery.data?.mode === liveMode ? modeQuery.data : null;

  return (
    <BroadcastCard
      mode={q.mode}
      modeRecord={modeRecord ?? null}
      autoPick={!!q.autoPick}
      autoLink={!!q.autoLink}
      busy={busy}
      ready={!!status}
      onMode={next => { void act('mode', '/dj/mode', { mode: next }, `${next} mode`); }}
      onAutoPick={() => { void act('autopick', '/auto-pick', { on: !q.autoPick }, 'auto-pick'); }}
      onAutoLink={() => { void act('autolink', '/dj/auto-link', { on: !q.autoLink }, 'auto-link'); }}
      onRefresh={() => { void act('refresh', '/dj/refresh-playlist', {}, 'auto-playlist refresh'); }}
      tz={tz}
      locale={locale}
    />
  );
}
