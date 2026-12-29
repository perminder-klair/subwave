'use client';

import { useAdminQuery } from '../../../../lib/admin-query';
import { fmtClockMinute, zonedDayHour } from '../../../../lib/format';
import { stationHourInstant } from '../../../../lib/scheduleClock';
import { takeoverShowId } from '../../../../lib/schemas.generated';
import { useTalking } from '../../../../hooks/useTalking';
import { blockAt } from '../../schedule/lib';
import { useDash } from '../DashContext';
import { dashKeys, fetchTakeover, type TakeoverData } from '../queries';
import { SkylineCard, type Billboard } from '../SkylineCard';
import { hoursInto } from '../today';
import { useNow } from '../useNow';

export function SkylineWidget() {
  const { adminFetch, ready, status, tz, locale } = useDash();
  const now = useNow();
  const talking = useTalking(status?.sessionMessages, 0);
  // The programme, from the read the Takeover card shares.
  const { data } = useAdminQuery<TakeoverData>({
    key: dashKeys.takeover(), adminFetch, enabled: ready, staleTime: 0,
    refetchInterval: () => 30_000,
    request: fetchTakeover,
  });

  const zone = tz ?? null;
  const today = zonedDayHour(now, zone).dow;
  const count = status?.listeners;
  const weather = status?.context?.weather;
  const track = status?.nowPlaying;
  const onAir = status?.streamOnline === true;

  const programmeAt = (hour: number): Billboard => {
    const at = stationHourInstant(now, zone, 0, Math.floor(hour)).getTime() + (hour % 1) * 3_600_000;
    const over = fmtClockMinute(at, zone, locale);
    const pinned = data?.override && at >= now.getTime() && at < data.override.expiresAt;
    const showId = pinned ? takeoverShowId(data.override) : data?.week && blockAt(data.week, today, Math.floor(hour)).showId;
    const show = data?.shows.find(s => s.id === showId);
    if (!show) return { over, title: 'Default programming' };
    const host = data?.hosts[show.id];
    return { over, title: show.name, under: host && `with ${host}` };
  };

  return (
    <SkylineCard
      hour={hoursInto(now, stationHourInstant(now, zone, 0, 0)) % 24}
      listeners={!status ? null : typeof count === 'number' ? count : count?.current ?? 0}
      onAir={onAir}
      talking={onAir && talking}
      weather={weather?.condition}
      weatherText={weather?.condition && weather.condition !== 'unknown'
        ? `${weather.condition}${weather.temp != null ? ` ${Math.round(weather.temp)}°` : ''}`
        : null}
      now={track?.title
        ? { over: talking ? 'On the mic' : 'Now playing', title: track.title, under: track.artist }
        : { over: 'SUB/WAVE', title: status?.streamOnline === false ? 'Off air' : 'Stand by' }}
      programmeAt={programmeAt}
    />
  );
}
