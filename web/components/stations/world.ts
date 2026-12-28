// The world map's arithmetic: where a place falls on it, and which half of it is
// in the dark. Pure, so the server draws the first frame and the browser keeps it
// honest as the night moves.

import type { Station } from '@/lib/stations';

/** The map's own units. The stylesheet carries the same ratio (`--a`). */
export const MAP_W = 360;
export const MAP_H = 110;

/** The part of the world it shows: no Antarctica, no pole. */
export const REGION = { lat: { min: -50, max: 71 }, lng: { min: -180, max: 180 } };

const RAD = Math.PI / 180;

// Web Mercator, which is what piri lays its land dots out in.
const mercator = (lat: number) => Math.log(Math.tan((90 + lat) * RAD * 0.5));
const TOP = mercator(REGION.lat.max);
const SPAN = TOP - mercator(REGION.lat.min);

export interface Spot {
  /** 0 at the left edge, 1 at the right. */
  x: number;
  /** 0 at the top edge, 1 at the bottom. */
  y: number;
}

const unit = (n: number) => Math.min(1, Math.max(0, n));

export function project(lat: number, lon: number): Spot {
  const safe = Math.min(85, Math.max(-85, lat));
  return { x: unit((lon + 180) / 360), y: unit((TOP - mercator(safe)) / SPAN) };
}

/** Where the sun is straight overhead. Good to about a degree, which is a third
 *  of a dot on the map. */
export function subsolar(at: number): { lat: number; lon: number } {
  const days = at / 86_400_000 - 10_957.5; // since 2000-01-01 12:00 UTC
  const anomaly = (357.529 + 0.98560028 * days) * RAD;
  const mean = 280.459 + 0.98564736 * days;
  const ecliptic = (mean + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD;
  const tilt = 23.439 * RAD;
  const lat = Math.asin(Math.sin(tilt) * Math.sin(ecliptic)) / RAD;
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(ecliptic), Math.cos(ecliptic)) / RAD;
  const sidereal = 280.46061837 + 360.98564736629 * days;
  return { lat, lon: wrap(ascension - sidereal) };
}

/** Degrees into -180..180. */
function wrap(deg: number): number {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

/** Degrees the sun stands above the horizon there, negative after dark. */
export function sunHeight(lat: number, lon: number, at: number): number {
  const sun = subsolar(at);
  const hour = (lon - sun.lon) * RAD;
  return (
    Math.asin(
      Math.sin(lat * RAD) * Math.sin(sun.lat * RAD) +
        Math.cos(lat * RAD) * Math.cos(sun.lat * RAD) * Math.cos(hour),
    ) / RAD
  );
}

export type Light = 'day' | 'night';

export interface Sky {
  light: Light;
  /** What it is like there, to start a line: "After dark in Bristol". */
  words: string;
}

/** The sky over a station, or null when it gave no coordinates. */
export function skyOver(station: Pick<Station, 'lat' | 'lon'>, at: number): Sky | null {
  if (station.lat == null || station.lon == null) return null;
  const height = sunHeight(station.lat, station.lon, at);
  const morning = wrap(station.lon - subsolar(at).lon) < 0;
  const light: Light = height > 0 ? 'day' : 'night';
  if (height > 6) return { light, words: 'Daylight' };
  if (height < -6) return { light, words: 'After dark' };
  return { light, words: morning ? 'Sunrise' : 'Sunset' };
}

/** The dark half of the map as one closed path, in map units. */
export function nightPath(at: number): string {
  const sun = subsolar(at);
  // At an equinox the edge of the night is two straight meridians, which this
  // curve reaches only at infinity; a tenth of a degree off is the same picture.
  const tilt = Math.abs(sun.lat) < 0.1 ? 0.1 * (sun.lat < 0 ? -1 : 1) : sun.lat;
  const edge: string[] = [];
  for (let lon = -180; lon <= 180; lon += 3) {
    const lat = Math.atan(-Math.cos((lon - sun.lon) * RAD) / Math.tan(tilt * RAD)) / RAD;
    const { x, y } = project(lat, lon);
    edge.push(`${(x * MAP_W).toFixed(1)} ${(y * MAP_H).toFixed(1)}`);
  }
  const darkPole = tilt > 0 ? MAP_H : 0;
  return `M0 ${darkPole}L${edge.join('L')}L${MAP_W} ${darkPole}Z`;
}
