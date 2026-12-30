// Deterministic, listener-safe facts assembled after a track is selected.
// This deliberately knows nothing about picker reasoning, tool transcripts, or
// the model prompt: it is a small trusted packet for the main DJ link path.

import { trackEraYear } from '../../../music/show-filter.js';
import { albumIsCompilation } from '../../../music/album-facts.js';
import { unairedFlag, type AiredIndex } from '../../../music/airing.js';
import { releaseYearAgo } from '../../../broadcast/date-policy.js';
import { cleanRuTrackTitle, formatRuGenres, formatRuInstruments, isRuPlaceholderAlbum } from './ru-speech-guard.js';
import fs from 'node:fs';
import path from 'node:path';

interface ClubTrackMeta {
  album?: string;
  country?: string;
  language?: string;
  instruments?: string[];
  acousticElectric?: string;
  vocalGender?: string;
  tags?: string[];
  year?: number;
  lyricsExcerpt?: string;
}

interface ClubTrackMetaCache {
  mtimeMs: number;
  byKey: Record<string, ClubTrackMeta>;
  byFile: Record<string, ClubTrackMeta>;
}

let clubMetaCache: ClubTrackMetaCache | null = null;
let clubMetaLastCheck = 0;

function normClubKey(artist: unknown, title: unknown): string {
  const clean = (v: unknown) =>
    String(v ?? '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  return `${clean(artist)}||${clean(title)}`;
}

function loadClubTrackMeta(): ClubTrackMetaCache | null {
  const now = Date.now();
  if (clubMetaCache && now - clubMetaLastCheck < 15_000) return clubMetaCache;
  clubMetaLastCheck = now;
  const metaPath = path.join(process.env.STATE_DIR || '/var/sub-wave', 'club-track-meta.json');
  try {
    const st = fs.statSync(metaPath);
    if (clubMetaCache && clubMetaCache.mtimeMs === st.mtimeMs) return clubMetaCache;
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (raw && typeof raw === 'object' && raw.byKey) {
      clubMetaCache = {
        mtimeMs: st.mtimeMs,
        byKey: raw.byKey || {},
        byFile: raw.byFile || {},
      };
      return clubMetaCache;
    }
  } catch {
    // Missing or unreadable sidecar is non-fatal (e.g. unit tests)
  }
  return clubMetaCache;
}

export function lookupClubTrackMeta(track: any): ClubTrackMeta | null {
  if (!track) return null;
  const cache = loadClubTrackMeta();
  if (!cache) return null;
  const key = normClubKey(track.artist, track.title);
  if (key !== '||' && cache.byKey[key]) return cache.byKey[key];
  const fp = String(track.file_path || track.filePath || track.path || '');
  if (fp) {
    const base = fp.split('/').pop() || '';
    if (base && cache.byFile[base]) return cache.byFile[base];
  }
  return null;
}

export function briefClubMetaSummary(track: any, russian = false): string {
  // RADIO-40: never attach previous track's album/instruments on Russian links —
  // avoids robotic instrument-list comparisons ("были струнные, а теперь банджо").
  if (russian) return '';
  const meta = lookupClubTrackMeta(track);
  if (!meta) return '';
  const parts: string[] = [];
  if (meta.album && !isRuPlaceholderAlbum(meta.album, track?.artist, track?.title)) {
    parts.push(`album "${cleanRuTrackTitle(meta.album, track?.artist)}"`);
  }
  const inst = distinctiveInstruments(meta.instruments);
  if (inst.length) parts.push(inst.slice(0, 2).join(', '));
  return parts.join('; ');
}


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
const PLACEHOLDER_ALBUMS = new Set([
  '[unknown album]', 'unknown album', 'unknown', 'jamendo', 'ccmixter', 'dogmazic', 'openverse',
]);

function parseTagList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => text(x, 40)).filter(Boolean);
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr.map((x) => text(x, 40)).filter(Boolean);
    } catch {}
  }
  return [];
}

const GENERIC_INSTRUMENTS = new Set([
  'electricguitar', 'guitar', 'acousticguitar', 'drums', 'bass', 'bassguitar',
  'synthesizer', 'synth', 'voice', 'vocal', 'vocals', 'beat', 'computer',
  'electroamplified',
]);

function distinctiveInstruments(list?: string[]): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((x) => text(x, 40).toLowerCase())
    .filter((x) => x && !GENERIC_INSTRUMENTS.has(x));
}

export function sleeveNotesFor(
  track: any,
  stationYear: number | null = null,
  opts: { russian?: boolean } = {},
): string[] {
  const notes: string[] = [];
  const club = lookupClubTrackMeta(track);
  const rawAlbum = text(track?.album);
  const title = text(track?.title);
  const rejectTitleDuplicate = opts.russian ? title : undefined;
  const album = cleanRuTrackTitle(
    rawAlbum && !PLACEHOLDER_ALBUMS.has(rawAlbum.toLocaleLowerCase()) && !isRuPlaceholderAlbum(rawAlbum, track?.artist, rejectTitleDuplicate)
      ? rawAlbum
      : text(club?.album),
    track?.artist,
  );
  const albumLower = album.toLocaleLowerCase();
  if (
    album &&
    albumLower !== title.toLocaleLowerCase() &&
    !PLACEHOLDER_ALBUMS.has(albumLower) &&
    !isRuPlaceholderAlbum(album, track?.artist, rejectTitleDuplicate) &&
    !albumIsCompilation(track)
  ) {
    notes.push(`Album: ${album}.`);
  }
  if (club?.country) {
    notes.push(`Country: ${club.country}.`);
  }
  const genres = parseTagList(track?.genres);
  if (genres.length) {
    const formattedGenres = opts.russian
      ? formatRuGenres(genres, club?.tags)
      : genres.map((g) => g.replace(/_/g, ' / '));
    if (formattedGenres.length) notes.push(`Genre: ${formattedGenres.join(', ')}.`);
  }
  if (club?.language === 'instrumental') {
    notes.push('Instrumental track (no vocals).');
  }
  const specialInst = opts.russian
    ? formatRuInstruments(club?.instruments, { notableOnly: true })
    : distinctiveInstruments(club?.instruments);
  if (specialInst.length) {
    notes.push(`Notable instruments: ${specialInst.slice(0, 3).join(', ')}.`);
  }
  // RADIO-39: omit raw Jamendo/external lyric snippets from routine link Sleeve
  // Notes — DeepSeek translated them word-for-word into clumsy Russian calques.
  const year = trackEraYear(track) ?? (typeof club?.year === 'number' ? club.year : null);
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
  opts: { russian?: boolean } = {},
): string[] {
  const notes = sleeveNotesFor(track, stationYear, opts);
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
  relevance: { showName?: unknown; showTopic?: unknown } = {},
): string[] {
  const topic = `${String(relevance.showName ?? '')} ${String(relevance.showTopic ?? '')}`
    .toLocaleLowerCase()
    .normalize('NFKC');
  const instrumentRelevant = (note: string) => {
    if (!note.startsWith('Notable instruments:')) return true;
    const instruments = note
      .replace(/^Notable instruments:\s*/i, '')
      .replace(/\.$/, '')
      .toLocaleLowerCase()
      .normalize('NFKC');
    const families = [
      /trumpet|труб|духов/,
      /saxophone|саксофон/,
      /guitar|гитар/,
      /piano|фортепиан|роял/,
      /keyboard|клавиш/,
      /violin|скрип/,
      /cello|виолонч/,
      /flute|флейт/,
      /banjo|банджо/,
      /harmonica|гармон/,
      /accordion|аккордеон/,
      /sitar|ситар/,
      /organ|орган/,
    ];
    return families.some(pattern => pattern.test(instruments) && pattern.test(topic));
  };
  return (includeReleaseYear ? notes : notes.filter((note) => !note.startsWith('Release year:')))
    .filter(instrumentRelevant)
    .slice(0, 1);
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
