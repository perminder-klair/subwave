// Row → record mapping and the JSON column parsers. Everything stored in a TEXT
// column as JSON is parsed here, defensively — a row written by an older schema
// version must degrade to null rather than throw a query.

import type { ExplicitStatus, LanguageMode, LanguageSource, MoodPoolRecord, MoodPoolRow, EnergyPoolRecord, EnergyPoolRow, TrackKeyRange, TrackLanguageTag, TrackOutro, TrackPaceSpan, TrackRecord, TrackRow, TrackSection } from './types.js';
import { parseBeatGridProvenance } from '../../schemas/beat-grid.js';
import { parseOutroVocalJson, parseTailVocalRangesJson, parseVocalRangesJson } from '../lyric-vocal.js';
import { parseLoudnessCurve } from '../loudness-curve.js';
import { storedYearUntrusted } from '../era-suspect.js';

export function rowToTrack(row: TrackRow): TrackRecord {
  const language = row.language_checked_at && row.language_mode && row.language_source && row.language_confidence
    ? {
        primaryLanguage: row.language_primary ?? null,
        languages: row.languages ? safeParseArray(row.languages) : [],
        mode: row.language_mode as LanguageMode,
        source: row.language_source as LanguageSource,
        confidence: row.language_confidence as TrackLanguageTag['confidence'],
        contractVersion: row.language_contract_version ?? 1,
        model: row.language_model ?? null,
        checkedAt: row.language_checked_at,
      }
    : null;
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    musicBrainzId: row.musicbrainz_id ?? null,
    albumId: row.album_id ?? null,
    artistId: row.artist_id ?? null,
    year: row.year,
    originalYear: row.original_year ?? null,
    originalYearSource: row.original_year_source ?? null,
    originalYearCheckedAt: row.original_year_checked_at ?? null,
    isCompilation: row.is_compilation == null ? null : !!row.is_compilation,
    eraUntrusted: row.era_untrusted == null ? null : !!row.era_untrusted,
    // The composed answer every era consumer reads (era-suspect's stored
    // verdict: the walk's, else the raw flag on a row not yet re-walked since
    // the #1418 migration, which behaves exactly as it did under #842).
    yearUntrusted: storedYearUntrusted(row.is_compilation, row.era_untrusted),
    genres: row.genres ? safeParseArray(row.genres) : [],
    genre: row.genre,
    durationSec: row.duration_sec,
    lastfmTags: row.lastfm_tags ? safeParseArray(row.lastfm_tags) : null,
    lastfmTrackTagsAt: row.lastfm_track_tags_at ?? null,
    discogsTags: row.discogs_tags ? safeParseArray(row.discogs_tags) : null,
    discogsRef: row.discogs_ref ?? null,
    discogsTagsAt: row.discogs_tags_at ?? null,
    lyricExcerpt: row.lyric_excerpt,
    lyricLanguage: row.lyrics_language ?? null,
    enrichedAt: row.enriched_at,
    language,
    moods: row.moods ? safeParseArray(row.moods) : [],
    energy: row.energy ?? null,
    source: row.source ?? null,
    confidence: row.confidence,
    taggerVersion: row.tagger_version,
    promptHash: row.prompt_hash,
    model: row.model,
    taggedAt: row.tagged_at,
    taggedMeasured: row.tagged_measured == null ? null : !!row.tagged_measured,
    tailBpm: row.tail_bpm ?? null,
    headBpm: row.head_bpm ?? null,
    bpm: row.bpm ?? null,
    musicalKey: row.musical_key ?? null,
    introMs: row.intro_ms ?? null,
    analysisConfidence: row.analysis_confidence ?? null,
    analysisVersion: row.analysis_version ?? null,
    loudnessLufs: row.loudness_lufs ?? null,
    peakDb: row.peak_db ?? null,
    structure: row.structure_json ? safeParseSections(row.structure_json) : null,
    ...parseVocalRangesJson(row.vocal_ranges_json),
    pace: row.pace_json ? parsePaceSpans(row.pace_json) : null,
    beats: row.beats_json ? parseMsArray(row.beats_json) : null,
    bars: row.bars_json ? parseMsArray(row.bars_json) : null,
    gridProvenance: parseGridProvenanceJson(row.grid_provenance_json),
    keyRanges: row.key_ranges_json ? parseKeyRanges(row.key_ranges_json) : null,
    audioMoods: row.audio_moods ? safeParseArray(row.audio_moods) : [],
    audioDescriptors: row.audio_descriptors ? safeParseArray(row.audio_descriptors) : [],
    outro: row.outro_json ? parseOutroJson(row.outro_json, row.tail_bpm) : null,
    ...parseOutroVocalJson(row.outro_json),
    leadSilenceMs: row.lead_silence_ms ?? null,
    tailSilenceMs: row.tail_silence_ms ?? null,
    tailStartMs: row.tail_start_ms ?? null,
    edgeLeadMs: row.edge_lead_ms ?? null,
    edgeTailMs: row.edge_tail_ms ?? null,
    decodedDurationMs: row.decoded_duration_ms ?? null,
    mapX: row.map_x ?? null,
    mapY: row.map_y ?? null,
    explicitStatus: row.explicit_status ?? null,
  };
}

// Parse an outro_json column into TrackOutro or null. Malformed → null.
export function parseOutroJson(s: string, tailBpm?: number | null): TrackOutro | null {
  try {
    const v = JSON.parse(s);
    const startMs = Number(v?.startMs);
    const ending = v?.ending;
    if (!Number.isFinite(startMs) || startMs < 0) return null;
    if (ending !== 'fade' && ending !== 'cold') return null;
    const msList = (x: unknown): number[] | null =>
      Array.isArray(x) && x.length ? x.filter((n): n is number => Number.isFinite(n)) : null;
    // Gate on KEY PRESENCE: absent stays null (not computed), present-but-empty
    // survives as [] (no detected tail vocals). Malformed entries drop
    // span-by-span — a wholesale [] would fake "no tail vocals" and
    // permanently satisfy the backfill's tail-missing probe.
    let vocalRanges: Array<{ startMs: number; endMs: number }> | null = null;
    if (Array.isArray(v?.vocalRanges)) {
      vocalRanges = [];
      for (const r of v.vocalRanges as Record<string, unknown>[]) {
        const s = Number(r?.startMs);
        const e = Number(r?.endMs);
        if (Number.isFinite(s) && Number.isFinite(e) && e > s) vocalRanges.push({ startMs: s, endMs: e });
      }
    }
    // The tail's loudness curve (tail v3): kept when valid, ABSENT when
    // missing or malformed (a bad point would shift every later one).
    const loudnessCurve = parseLoudnessCurve(v?.loudnessCurve);
    const gridProvenance = parseBeatGridProvenance(v?.gridProvenance);
    return {
      startMs: Math.round(startMs),
      ending,
      lufs: Number.isFinite(v?.lufs) ? v.lufs : null,
      bpm: tailBpm ?? (Number.isFinite(v?.bpm) ? v.bpm : null),
      beats: msList(v?.beats),
      bars: msList(v?.bars),
      vocalRanges,
      ...(loudnessCurve ? { loudnessCurve } : {}),
      ...(gridProvenance ? { gridProvenance } : {}),
    };
  } catch {
    return null;
  }
}

// Parse a key_ranges_json column into TrackKeyRange[] or null. Empty/malformed → null.
function parseKeyRanges(s: string): TrackKeyRange[] | null {
  try {
    const v = JSON.parse(s);
    if (!Array.isArray(v)) return null;
    const out: TrackKeyRange[] = [];
    for (const x of v as Record<string, unknown>[]) {
      const startMs = Number(x?.startMs);
      const endMs = Number(x?.endMs);
      const tonic = x?.tonic;
      const mode = x?.mode;
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
      if (typeof tonic !== 'string' || (mode !== 'major' && mode !== 'minor')) continue;
      out.push({ startMs, endMs, tonic, mode });
    }
    return out.length ? out : null;
  } catch {
    return null;
  }
}

// Parse a JSON array of ms timestamps → finite number[] or null (empty → null).
function parseMsArray(s: string): number[] | null {
  try {
    const v = JSON.parse(s);
    if (!Array.isArray(v)) return null;
    const out = v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
    return out.length ? out : null;
  } catch {
    return null;
  }
}

// Parse a pace_json column into TrackPaceSpan[] or null. Empty/malformed → null.
export function parsePaceSpans(s: string): TrackPaceSpan[] | null {
  try {
    const v = JSON.parse(s);
    if (!Array.isArray(v)) return null;
    const out: TrackPaceSpan[] = [];
    for (const x of v as Record<string, unknown>[]) {
      const startMs = Number(x?.startMs);
      const endMs = Number(x?.endMs);
      const value = Number(x?.value);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !Number.isFinite(value) || endMs <= startMs) continue;
      out.push({ startMs, endMs, value });
    }
    return out.length ? out : null;
  } catch {
    return null;
  }
}

// Parse a JSON span column into clean TrackSection[] (possibly empty). Drops
// malformed/zero-length spans; returns [] on any parse error.
function parseSpans(s: string): TrackSection[] {
  try {
    const v = JSON.parse(s);
    if (!Array.isArray(v)) return [];
    const out: TrackSection[] = [];
    for (const x of v as Record<string, unknown>[]) {
      const startMs = Number(x?.startMs);
      const endMs = Number(x?.endMs);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
      const kind = typeof x?.kind === 'string' ? x.kind : undefined;
      out.push(kind ? { startMs, endMs, kind } : { startMs, endMs });
    }
    return out;
  } catch {
    return [];
  }
}

// structure_json: empty collapses to null ("no structure"), unlike vocal ranges.
function safeParseSections(s: string): TrackSection[] | null {
  const out = parseSpans(s);
  return out.length ? out : null;
}

export function safeParseArray(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

// The spec's values, exact. Everything else, its own '' included, is no tag.
export function normaliseExplicitStatus(v: unknown): ExplicitStatus | null {
  return v === 'explicit' || v === 'clean' ? v : null;
}

export function normaliseYear(y: unknown): number | null {
  if (y == null) return null;
  if (typeof y === 'number' && Number.isFinite(y)) return Math.trunc(y);
  if (typeof y === 'string') {
    const n = parseInt(y, 10);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}


export function rowToMoodPool(row: MoodPoolRow): MoodPoolRecord {
  return {
    id: row.id, title: row.title, artist: row.artist, album: row.album,
    albumId: row.album_id ?? null, artistId: row.artist_id ?? null, year: row.year,
    genres: row.genres ? safeParseArray(row.genres) : [], genre: row.genre,
    moods: row.moods ? safeParseArray(row.moods) : [], energy: row.energy ?? null,
    durationSec: row.duration_sec,
    explicitStatus: row.explicit_status ?? null,
    language: row.language_primary ?? null,
    languages: row.languages ? safeParseArray(row.languages) : [],
  };
}

export function rowToEnergyPool(row: EnergyPoolRow): EnergyPoolRecord {
  return {
    ...rowToMoodPool(row),
    originalYear: row.original_year ?? null,
    isCompilation: row.is_compilation == null ? null : !!row.is_compilation,
    yearUntrusted: storedYearUntrusted(row.is_compilation, row.era_untrusted),
    audioMoods: row.audio_moods ? safeParseArray(row.audio_moods) : [],
    bpm: row.bpm ?? null, musicalKey: row.musical_key ?? null,
    introMs: row.intro_ms ?? null, loudnessLufs: row.loudness_lufs ?? null,
    structure: row.structure_json ? safeParseSections(row.structure_json) : null,
    ...parseVocalRangesJson(row.vocal_ranges_json),
    ...parseTailVocalRangesJson(row.tail_vocal_ranges_json),
    pace: row.pace_json ? parsePaceSpans(row.pace_json) : null,
  };
}

function parseGridProvenanceJson(value: string | null | undefined) {
  try { return value ? parseBeatGridProvenance(JSON.parse(value)) : null; }
  catch { return null; }
}
