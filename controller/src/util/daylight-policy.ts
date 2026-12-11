// Whether it is dark at the station, worked out from the sun's position at the
// moment being described (#2433). Open-Meteo's `is_day` flipped only at sunrise,
// was read off a 15-minute interval and then cached for 30 minutes, so the DJ
// was told "after dark" well into a light morning; a context moved to air time
// or a show boundary also inherited the reading unchanged. The sun's elevation
// needs no network and answers for any moment.
//
// Dark means the sun is below civil twilight (-6°), on both sides of the day:
// through civil twilight there is enough light that "dark" reads wrong. A dark
// moment with civil dawn less than DAWN_WINDOW_MS ahead is "before dawn", so an
// early-morning link doesn't talk as if it were night; any other dark moment is
// "after dark".

const RAD = Math.PI / 180;
const CIVIL_TWILIGHT_DEG = -6;
const DAWN_WINDOW_MS = 2 * 60 * 60 * 1000;
const J2000_MS = Date.UTC(2000, 0, 1, 12);
const DAY_MS = 86_400_000;

export type Darkness = 'after dark' | 'before dawn';
export type Daylight = { isDark: boolean; darkness?: Darkness };

// Solar elevation in degrees (USNO approximate algorithm, good to well under a
// degree between 1800 and 2200 — far finer than the twilight band it decides).
export function solarElevation(date: Date, lat: number, lng: number): number {
  const d = (date.getTime() - J2000_MS) / DAY_MS;
  const g = (357.529 + 0.98560028 * d) * RAD;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmstHours = 18.697374558 + 24.06570982441908 * d;
  const hourAngle = (gmstHours * 15 + lng) * RAD - ra;
  const phi = lat * RAD;
  const sinAlt = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(hourAngle);
  return Math.asin(Math.max(-1, Math.min(1, sinAlt))) / RAD;
}

// null when the coordinates can't place the station: the caller keeps its old
// behaviour rather than guess.
export function daylightAt(date: Date, lat: unknown, lng: unknown): Daylight | null {
  const la = Number(lat);
  const ln = Number(lng);
  if (lat == null || lng == null || !Number.isFinite(la) || !Number.isFinite(ln) || Math.abs(la) > 90 || Math.abs(ln) > 180) return null;
  if (Number.isNaN(date.getTime())) return null;
  const dark = (at: Date) => solarElevation(at, la, ln) < CIVIL_TWILIGHT_DEG;
  if (!dark(date)) return { isDark: false };
  const dawnSoon = !dark(new Date(date.getTime() + DAWN_WINDOW_MS));
  return { isDark: true, darkness: dawnSoon ? 'before dawn' : 'after dark' };
}
