import type { Station } from '@/lib/stations';

/** The name to print on the dial: the city, or the station where it gave none. */
export function cityOf(s: Pick<Station, 'name' | 'location'>): string {
  return s.location?.split(',')[0]?.trim() || s.name;
}

/** Dial order: west to east, and the stations with no coordinates after them. */
export function westToEast<T extends Pick<Station, 'lon'>>(stations: readonly T[]): T[] {
  return [...stations].sort((a, b) => (a.lon ?? Infinity) - (b.lon ?? Infinity) || 0);
}

/** A well-mixed 32-bit number from a string (FNV-1a, then murmur's finish). */
function draw(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The cards' order: drawn again each UTC day, so every station has the same
 *  chance of the top whatever it is called, and everyone sees one order all day. */
export function drawnFor<T extends Pick<Station, 'slug'>>(at: number, stations: readonly T[]): T[] {
  const day = Math.floor(at / 86_400_000);
  return stations
    .map((s) => ({ s, lot: draw(`${day}/${s.slug}`) }))
    .sort((a, b) => a.lot - b.lot || a.s.slug.localeCompare(b.s.slug))
    .map(({ s }) => s);
}

/** The bare host, for a link that says where it goes. */
export function hostLabel(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}
