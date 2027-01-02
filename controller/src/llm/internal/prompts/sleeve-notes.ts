// Deterministic, listener-safe facts assembled after a track is selected.
// This deliberately knows nothing about picker reasoning, tool transcripts, or
// the model prompt: it is a small trusted packet for the main DJ link path.

import { trackEraYear } from '../../../music/show-filter.js';
import { albumIsCompilation } from '../../../music/album-facts.js';
import { unairedFlag, type AiredIndex } from '../../../music/airing.js';
import { releaseYearAgo } from '../../../broadcast/date-policy.js';
import * as library from '../../../music/library.js';
import { crowdTagGroups } from '../../../music/crowd-tags-policy.js';
import { soundWords, trackAcoustics } from '../../../music/sound-line.js';

export const RELEASE_YEAR_MENTION_FREQUENCIES = ['regular', 'occasional', 'rare'] as const;
export type ReleaseYearMentionFrequency = (typeof RELEASE_YEAR_MENTION_FREQUENCIES)[number];

function text(value: unknown, max = 180): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Facts derived from controller/library state, safe to hand to the DJ as facts.
 * The release year carries how long ago it was, counted from the station's
 * year (`stationYear`, date-policy.ts): "Release year: 2025 (last year)." A
 * model that assumes its training year cannot then take a recent release for
 * one "from the future" (#2513). A year after the station's is bad metadata and
 * is dropped. With no station year the note is the bare year, and nothing is
 * judged against the controller host's clock.
 */
export function sleeveNotesFor(track: any, stationYear: number | null = null): string[] {
  const notes: string[] = [];
  const album = text(track?.album);
  const title = text(track?.title);
  if (album && album.toLocaleLowerCase() !== title.toLocaleLowerCase() && !albumIsCompilation(track)) {
    notes.push(`Album: ${album}.`);
  }
  const year = trackEraYear(track);
  if (year != null && Number.isInteger(year) && year >= 1880 && (stationYear == null || year <= stationYear)) {
    const ago = releaseYearAgo(year, stationYear);
    notes.push(ago ? `Release year: ${year} (${ago}).` : `Release year: ${year}.`);
  }
  return notes;
}

// A first station play is useful on air only as a current-music cue, never as
// routine station bookkeeping. Vanilla Subwave has a trusted *year*, not a
// reliable original-release date, so use a conservative editorial window:
// Jan–Jun admits this and the preceding year; Jul–Dec admits this year only.
// `nowMs` is derived from the station date where available, rather than the
// controller host's timezone.
export function stationHistoryNoteFor(
  track: any,
  index: AiredIndex,
  nowMs = Date.now(),
): string | null {
  if (!unairedFlag(track, index)) return null;
  const releaseYear = trackEraYear(track);
  if (releaseYear == null) return null;
  const now = new Date(nowMs);
  const currentYear = now.getUTCFullYear();
  const earliestYear = now.getUTCMonth() <= 5 ? currentYear - 1 : currentYear;
  return releaseYear >= earliestYear && releaseYear <= currentYear
    ? 'First station play.'
    : null;
}

// Station history supplements the track's library facts, never model knowledge.
export function contextSleeveNotesFor(
  track: any,
  stationHistoryNote: string | null = null,
  stationYear: number | null = null,
): string[] {
  const notes = sleeveNotesFor(track, stationYear);
  // A qualifying first play is a deliberately scarce current-music cue, so it
  // takes one of the two link slots ahead of routine album/year metadata.
  if (stationHistoryNote) notes.unshift(stationHistoryNote);
  // The default Sleeve Notes packet is track/library/station history only.
  // Show identity and an explicit near-boundary handover remain available in
  // Current Context; themes, episode angles and festivals are editorial
  // steering, not facts about the selected track, and must not leak into this
  // isolated listener-facing writer when metadata happens to be sparse.
  return notes;
}

/**
 * A link needs enough verified detail to avoid filling gaps from model memory,
 * not a metadata checklist. The identity fact is added separately; retain the
 * first two supplemental facts in their deterministic priority order.
 */
export function selectSleeveNotes(
  notes: readonly string[],
  includeReleaseYear = true,
): string[] {
  return (includeReleaseYear ? notes : notes.filter((note) => !note.startsWith('Release year:'))).slice(0, 2);
}

// A release year remains a verified library fact even when it is not useful
// copy for this particular link. The gate is deterministic rather than random:
// retries and a controller restart make the same editorial choice, while the
// track/time seed distributes eligible links through a show instead of fixing
// a track permanently as a "year" or "no year" track.
export function releaseYearMentionEligible(
  track: any,
  context: any,
  frequency: ReleaseYearMentionFrequency = 'regular',
): boolean {
  if (frequency === 'regular') return true;
  const divisor = frequency === 'occasional' ? 4 : 6;
  const seed = [
    text(track?.id || track?.title),
    text(track?.artist),
    text(context?.date?.iso || context?.date?.dayLabel),
    text(context?.clock?.hhmm || context?.clock?.display),
  ].join('|');
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % divisor === 0;
}

// Verified musical facts about the recording itself: library genre tags, the
// crowd tags (Discogs / Last.fm) and the measured non-mood acoustics
// (sound-line.ts `soundWords().measured`: tempo band, key mode, instrumental).
// The link writer used to receive none of this (#2934), so once factual
// grounding ruled out model memory and the rules ruled out unreceived audio
// properties, the only safe subjects left were the clock, the day, the show and
// the release age — every link converged on that filler.
//
// Mood and energy labels are deliberately EXCLUDED: the verified-facts writer
// exists to stop the DJ leaning on mood/energy phrasing (#1633, #2934), and a
// model handed them treats them as copy. Deterministic library/analysis data
// only — never the picker's note, candidates or reasoning (#1633). Empty when
// the library has nothing on the track, so an unknown track builds the same
// prompt it always did.
export function musicalFactsFor(track: any): string[] {
  if (!track) return [];
  let rec: any = null;
  try {
    rec = track?.id ? library.get(track.id) : null;
  } catch {
    rec = null;
  }
  // Track object values first (queue rows, Subsonic children), then the library
  // row. A non-empty array on either beats an empty one; scalars take the first
  // non-null. Vocal evidence keeps [] as a measurement, null as unknown.
  const read = <T>(field: string, fallback: T): T => {
    const own = track?.[field];
    if (own != null && (!Array.isArray(own) || own.length > 0)) return own as T;
    const stored = rec?.[field];
    if (stored != null && (!Array.isArray(stored) || stored.length > 0)) return stored as T;
    return fallback;
  };
  const pickList = (field: string): string[] => {
    const value = read<unknown>(field, []);
    return Array.isArray(value) ? value.map((v) => text(v, 60)).filter(Boolean) : [];
  };
  const facts: string[] = [];

  const genreList = pickList('genres');
  const scalarGenre = text(read<string | null>('genre', null), 60);
  if (!genreList.length && scalarGenre) genreList.push(scalarGenre);
  if (genreList.length) facts.push(`Genre tags: ${[...new Set(genreList)].join(', ')}.`);

  for (const group of crowdTagGroups({ lastfmTags: read('lastfmTags', null), discogsTags: read('discogsTags', null) })) {
    const tags = group.tags.map((t) => text(t, 60)).filter(Boolean).slice(0, 8);
    if (tags.length) facts.push(`${group.label} tags: ${tags.join(', ')}.`);
  }

  const sound = soundWords(trackAcoustics({
    bpm: read('bpm', null),
    musicalKey: read('musicalKey', null),
    // Empty: soundWords() is read for `.measured` alone (the mood labels are
    // deliberately left out, above), and the field is required by the type.
    audioMoods: [],
    vocalRanges: track?.vocalRanges ?? rec?.vocalRanges ?? null,
    vocalRangesInvalid: track?.vocalRangesInvalid ?? rec?.vocalRangesInvalid,
    tailVocalRanges: track?.tailVocalRanges ?? rec?.tailVocalRanges ?? null,
    tailVocalRangesInvalid: track?.tailVocalRangesInvalid ?? rec?.tailVocalRangesInvalid,
  })).measured;
  if (sound.length) facts.push(`Measured sound: ${sound.join(', ')}.`);

  return facts;
}
