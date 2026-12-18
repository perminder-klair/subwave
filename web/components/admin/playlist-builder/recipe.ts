// The recipe rail's form: its values, the wire body they make, and the way
// back from a stored recipe. Pure, so the round trip is tested without a
// browser (recipe.test.ts).
//
// The round trip matters: opening a synced playlist restores the rail from the
// recipe the controller stored, and the next save sends the rail back as that
// playlist's recipe. A field that did not survive the trip would be dropped
// from every sync after one Update.

import type { ArcShape, SeedChip } from './types';
import { BPM_MAX, BPM_MIN, LEN_MAX, YEAR_MAX, YEAR_MIN, fmtDur } from './types';

export type LengthUnit = 'tracks' | 'minutes';

export interface RecipeFormValues {
  prompt: string;
  seeds: SeedChip[];
  moods: string[];
  genres: string[];
  energies: string[];
  yearFrom: number;
  yearTo: number;
  bpmOn: boolean;
  minBpm: number;
  maxBpm: number;
  artists: string[];
  arc: ArcShape;
  lengthUnit: LengthUnit;
  count: number;
  minutes: number;
  artistSpacing: number;
  capOn: boolean;
  minSec: number;
  maxSec: number;
  excludeRecent: boolean;
  instrumentalOnly: boolean;
  recentlyAdded: boolean;
}

export const RECIPE_DEFAULTS: RecipeFormValues = {
  prompt: '',
  seeds: [],
  moods: [],
  genres: [],
  energies: [],
  yearFrom: YEAR_MIN,
  yearTo: YEAR_MAX,
  bpmOn: false,
  minBpm: BPM_MIN,
  maxBpm: BPM_MAX,
  artists: [],
  arc: 'flat',
  lengthUnit: 'tracks',
  count: 25,
  minutes: 60,
  artistSpacing: 2,
  capOn: false,
  minSec: 0,
  maxSec: LEN_MAX,
  excludeRecent: false,
  instrumentalOnly: false,
  recentlyAdded: false,
};

export const MINUTES_MIN = 10;
export const MINUTES_MAX = 240;

export interface RecipeBody {
  prompt?: string;
  seedTrackIds: string[];
  seedArtist?: string;
  knobs: Record<string, unknown>;
  sources: { recentlyAdded: boolean };
  excludeTrackIds: string[];
}

/** The body POST /playlists/generate takes, and the `recipe` a synced save stores. */
export function buildRecipeBody(v: RecipeFormValues, seedArtist: string, excludeTrackIds: string[] = []): RecipeBody {
  const byMinutes = v.lengthUnit === 'minutes';
  return {
    prompt: v.prompt.trim() || undefined,
    seedTrackIds: v.seeds.map(s => s.id),
    seedArtist: seedArtist || undefined,
    knobs: {
      // One or the other: the generator reads `targetCount ?? minutes`, so a
      // count sent beside the minutes would retire them.
      targetCount: byMinutes ? undefined : v.count,
      targetMinutes: byMinutes ? v.minutes : undefined,
      energyArc: v.arc,
      moods: v.moods,
      genres: v.genres,
      energies: v.energies,
      artists: v.artists,
      eras: v.yearFrom > YEAR_MIN || v.yearTo < YEAR_MAX
        ? [{ fromYear: v.yearFrom > YEAR_MIN ? v.yearFrom : null, toYear: v.yearTo < YEAR_MAX ? v.yearTo : null }]
        : [],
      artistSpacing: v.artistSpacing,
      excludeRecentlyPlayed: v.excludeRecent,
      instrumentalOnly: v.instrumentalOnly,
      minTrackSeconds: v.capOn && v.minSec > 0 ? v.minSec : undefined,
      maxTrackSeconds: v.capOn && v.maxSec < LEN_MAX ? v.maxSec : undefined,
      minBpm: v.bpmOn && v.minBpm > BPM_MIN ? v.minBpm : undefined,
      maxBpm: v.bpmOn && v.maxBpm < BPM_MAX ? v.maxBpm : undefined,
    },
    sources: { recentlyAdded: v.recentlyAdded },
    excludeTrackIds,
  };
}

const strings = (v: unknown): string[] =>
  (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ARCS: readonly ArcShape[] = ['flat', 'build', 'peak-then-cool', 'wind-down'];

/**
 * A stored recipe back into the rail. Lenient on every field, like the store
 * it came from: anything unreadable takes the rail's default.
 */
export function recipeToForm(
  recipe: unknown,
  seeds: SeedChip[] = [],
): { values: RecipeFormValues; seedArtist: string } {
  const r = (recipe && typeof recipe === 'object' ? recipe : {}) as Record<string, unknown>;
  const k = (r.knobs && typeof r.knobs === 'object' ? r.knobs : {}) as Record<string, unknown>;
  const src = (r.sources && typeof r.sources === 'object' ? r.sources : {}) as Record<string, unknown>;
  const d = RECIPE_DEFAULTS;

  let yearFrom: number | null = null;
  let yearTo: number | null = null;
  for (const e of Array.isArray(k.eras) ? k.eras : []) {
    const w = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
    const from = num(w.fromYear);
    const to = num(w.toYear);
    if (from != null) yearFrom = yearFrom == null ? from : Math.min(yearFrom, from);
    if (to != null) yearTo = yearTo == null ? to : Math.max(yearTo, to);
  }

  const minSec = num(k.minTrackSeconds) ?? 0;
  const maxSec = num(k.maxTrackSeconds) ?? 0;
  const minBpm = num(k.minBpm) ?? 0;
  const maxBpm = num(k.maxBpm) ?? 0;
  const count = num(k.targetCount);
  const minutes = num(k.targetMinutes);
  const seedIds = strings(r.seedTrackIds);
  const named = new Map(seeds.map(s => [s.id, s]));

  return {
    seedArtist: typeof r.seedArtist === 'string' ? r.seedArtist : '',
    values: {
      prompt: typeof r.prompt === 'string' ? r.prompt : '',
      seeds: seedIds.map(id => named.get(id) ?? { id, title: 'Seed track', artist: '' }),
      moods: strings(k.moods),
      genres: strings(k.genres),
      energies: strings(k.energies),
      yearFrom: yearFrom != null ? clamp(yearFrom, YEAR_MIN, YEAR_MAX) : YEAR_MIN,
      yearTo: yearTo != null ? clamp(yearTo, YEAR_MIN, YEAR_MAX) : YEAR_MAX,
      bpmOn: minBpm > 0 || maxBpm > 0,
      minBpm: minBpm > 0 ? clamp(minBpm, BPM_MIN, BPM_MAX) : BPM_MIN,
      maxBpm: maxBpm > 0 ? clamp(maxBpm, BPM_MIN, BPM_MAX) : BPM_MAX,
      artists: strings(k.artists),
      arc: ARCS.includes(k.energyArc as ArcShape) ? (k.energyArc as ArcShape) : d.arc,
      lengthUnit: count == null && minutes != null ? 'minutes' : 'tracks',
      count: count != null ? clamp(Math.round(count), 5, 60) : d.count,
      minutes: minutes != null ? clamp(Math.round(minutes), MINUTES_MIN, MINUTES_MAX) : d.minutes,
      artistSpacing: clamp(Math.round(num(k.artistSpacing) ?? d.artistSpacing), 0, 5),
      capOn: minSec > 0 || maxSec > 0,
      minSec: minSec > 0 ? clamp(minSec, 0, LEN_MAX) : 0,
      maxSec: maxSec > 0 ? clamp(maxSec, 0, LEN_MAX) : LEN_MAX,
      excludeRecent: k.excludeRecentlyPlayed === true,
      instrumentalOnly: k.instrumentalOnly === true,
      recentlyAdded: src.recentlyAdded === true,
    },
  };
}

// ---------------------------------------------------------------------------
// What each folded section of the rail says while it is shut.

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function soundSummary(v: RecipeFormValues): string[] {
  const out: string[] = [...v.moods];
  if (v.energies.length) out.push(`${v.energies.map(cap).join(' / ')} energy`);
  if (v.bpmOn) {
    const lo = v.minBpm > BPM_MIN;
    const hi = v.maxBpm < BPM_MAX;
    if (lo && hi) out.push(`${v.minBpm}–${v.maxBpm} bpm`);
    else if (lo) out.push(`≥ ${v.minBpm} bpm`);
    else if (hi) out.push(`≤ ${v.maxBpm} bpm`);
  }
  if (v.instrumentalOnly) out.push('instrumental');
  return out;
}

export function catalogueSummary(v: RecipeFormValues): string[] {
  const out: string[] = [];
  const from = v.yearFrom > YEAR_MIN;
  const to = v.yearTo < YEAR_MAX;
  if (from && to) out.push(`${v.yearFrom}–${v.yearTo}`);
  else if (from) out.push(`since ${v.yearFrom}`);
  else if (to) out.push(`until ${v.yearTo}`);
  out.push(...v.genres, ...v.artists);
  if (v.capOn) {
    const lo = v.minSec > 0;
    const hi = v.maxSec < LEN_MAX;
    if (lo && hi) out.push(`${fmtDur(v.minSec)}–${fmtDur(v.maxSec)} long`);
    else if (lo) out.push(`≥ ${fmtDur(v.minSec)} long`);
    else if (hi) out.push(`≤ ${fmtDur(v.maxSec)} long`);
  }
  if (v.recentlyAdded) out.push('new arrivals');
  return out;
}

export function rulesSummary(v: RecipeFormValues): string[] {
  const out: string[] = [];
  if (v.artistSpacing !== RECIPE_DEFAULTS.artistSpacing) {
    out.push(v.artistSpacing === 0 ? 'artist repeats allowed' : `artists ${v.artistSpacing} apart`);
  }
  if (v.excludeRecent) out.push('skip recent plays');
  return out;
}

/** Whether the rail carries a filter library.db can count (POST /playlists/match). */
export function hasCountableFilter(v: RecipeFormValues): boolean {
  return v.moods.length > 0 || v.energies.length === 1 || v.instrumentalOnly
    || v.yearFrom > YEAR_MIN || v.yearTo < YEAR_MAX;
}

// ---------------------------------------------------------------------------
// Starting points. Each is a partial rail: a preset sets what it names and
// leaves the rest as the operator has it. None names a mood, because the mood
// list is the station's own (/admin/moods) and a preset cannot know it.

export interface RecipePreset {
  id: string;
  label: string;
  hint: string;
  values: Partial<RecipeFormValues>;
}

export const PRESETS: RecipePreset[] = [
  {
    id: 'sunday', label: 'Sunday morning', hint: 'slow, warm, unhurried',
    values: { prompt: 'slow sunday morning — warm, acoustic, unhurried, coffee and daylight', energies: ['low', 'medium'], arc: 'build' },
  },
  {
    id: 'focus', label: 'Deep focus', hint: 'instrumental, steady',
    values: { prompt: 'deep focus — steady, textural, nothing that pulls attention', instrumentalOnly: true, energies: ['low', 'medium'], arc: 'flat' },
  },
  {
    id: 'peak', label: 'Peak hour', hint: 'high energy, rises then cools',
    values: { prompt: 'peak hour — driving, euphoric, built for a full room', energies: ['medium', 'high'], arc: 'peak-then-cool' },
  },
  {
    id: 'late', label: 'After midnight', hint: 'dark, slow, winding down',
    values: { prompt: 'after midnight — nocturnal, spacious, slow-burning', energies: ['low', 'medium'], arc: 'wind-down' },
  },
  {
    id: 'new', label: 'New arrivals', hint: 'what just landed in the library',
    values: { recentlyAdded: true },
  },
  {
    id: 'hour', label: 'Fill an hour', hint: 'a 60-minute set',
    values: { lengthUnit: 'minutes', minutes: 60 },
  },
];
