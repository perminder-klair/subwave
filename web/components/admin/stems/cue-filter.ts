// Which songs the Stem Beats list shows. A "mix point" is a saved cue: an
// incoming one lets the station mix INTO the song, an outgoing one OUT of it.
import type { StemBeatsCandidate } from '../StemBeatsCueReadyList';

export const CUE_FILTERS = [
  { id: 'ready', label: 'Ready', is: t => t.incomingReady || t.outgoingReady },
  { id: 'both', label: 'Ready both ways', is: t => t.incomingReady && t.outgoingReady },
  { id: 'incoming', label: 'Can come in', is: t => t.incomingReady },
  { id: 'outgoing', label: 'Can go out', is: t => t.outgoingReady },
  { id: 'one-way', label: 'One way only', is: t => t.incomingReady !== t.outgoingReady },
  { id: 'none', label: 'No mix points', is: t => t.scanned && !t.incomingReady && !t.outgoingReady },
  { id: 'unchecked', label: 'Not checked yet', is: t => !t.scanned },
  { id: 'everything', label: 'Everything', is: () => true },
] as const satisfies readonly { id: string; label: string; is: (track: StemBeatsCandidate) => boolean }[];
export type CueFilter = typeof CUE_FILTERS[number]['id'];

export const cueCounts = (tracks: readonly StemBeatsCandidate[]) =>
  Object.fromEntries(CUE_FILTERS.map(f => [f.id, tracks.filter(f.is).length])) as Record<CueFilter, number>;

/** Every word has to appear somewhere in the title, artist or album. */
export function filterCueTracks(tracks: readonly StemBeatsCandidate[], filter: CueFilter, search: string): StemBeatsCandidate[] {
  const { is } = CUE_FILTERS.find(f => f.id === filter)!;
  const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return tracks.filter(t => {
    if (!is(t)) return false;
    const text = `${t.title} ${t.artist} ${t.album}`.toLocaleLowerCase();
    return words.every(word => text.includes(word));
  });
}
