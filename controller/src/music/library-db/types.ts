// Record shapes library-db reads and writes. TrackRow is the raw SQLite row;
// the rest are the consumer-facing shapes rows.ts maps it to.

import type { LoudnessCurve } from '../loudness-curve.js';
import type { BeatGridProvenance } from '../../schemas/beat-grid.js';

export type EnergyValue = 'low' | 'medium' | 'high' | null;
export type TagSource = 'llm' | 'propagated' | 'uncertain-llm' | 'legacy-v1' | 'manual';

export type LanguageMode = 'single' | 'mixed' | 'instrumental' | 'unknown';
export type LanguageSource = 'manual' | 'lyrics-tag' | 'local' | 'musicbrainz' | 'llm' | 'consensus' | 'lrclib';

export interface TrackLanguageTag {
  primaryLanguage: string | null;
  languages: string[];
  mode: LanguageMode;
  source: LanguageSource;
  confidence: 'high' | 'medium' | 'review';
  contractVersion: number;
  model: string | null;
  checkedAt: string;
}

export interface TrackRecord {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  musicBrainzId: string | null;
  // Subsonic ids, so the blocklist matches an album/artist entry exactly instead
  // of by normalised name. null = not walked since migration 23.
  albumId: string | null;
  artistId: string | null;
  year: number | null;
  // True first-release year when it differs from the file tag (#842). null =
  // unresolved; era filtering then falls back to `year`.
  originalYear: number | null;
  originalYearSource: string | null;      // 'album-tag' | 'musicbrainz' | 'discogs' | 'manual'
  originalYearCheckedAt: string | null;   // last lookup attempt, hit or miss
  isCompilation: boolean | null;          // Navidrome album FLAG; null = unknown
  // Derived era suspicion (#1418). Separate from isCompilation, which is false on
  // exactly the reissue anthologies this exists for.
  eraUntrusted: boolean | null;
  // Flag OR derived judgement, composed once. resolveEraYear takes this, never
  // `isCompilation`.
  yearUntrusted: boolean | null;
  // Source of truth; the scalar `genre` column is GENERATED from genres[0].
  genres: string[];
  genre: string | null;
  durationSec: number | null;
  lastfmTags: string[] | null;
  // Last genuine track.getTopTags answer, hit or miss. Set only while the opt-in
  // is on; null = owed a lookup then.
  lastfmTrackTagsAt: string | null;
  // The album's Discogs styles then genres, lower-cased (discogs-tags.ts); null
  // = none known. Read through crowd-tags-policy.crowdTags, never alone.
  discogsTags: string[] | null;
  // Which Discogs record answered ("master/1234", "release/5678"); null on a
  // miss or before any lookup.
  discogsRef: string | null;
  // When Discogs last answered for this row's album, match or miss; null =
  // owed a lookup while the opt-in is on.
  discogsTagsAt: string | null;
  lyricExcerpt: string | null;
  lyricLanguage: string | null;
  enrichedAt: string | null;
  language: TrackLanguageTag | null;
  moods: string[];
  energy: EnergyValue;
  source: TagSource | null;
  confidence: number | null;
  taggerVersion: number | null;
  promptHash: string | null;
  model: string | null;
  taggedAt: string | null;
  // The LLM saw the track's measured acoustics when it decided these tags
  // (#2281): false = blind, null = not an LLM decision under the stamp.
  taggedMeasured: boolean | null;
  // Acoustic analysis; null means no signal and consumers fall back to their
  // unanalysed behaviour.
  tailBpm?: number | null;
  headBpm?: number | null;
  bpm: number | null;
  musicalKey: string | null;   // Camelot code, e.g. '8A'
  introMs: number | null;
  analysisConfidence: number | null;
  analysisVersion: number | null;
  loudnessLufs: number | null; // integrated LUFS (BS.1770); null → unity gain
  peakDb: number | null;       // sample peak in dBFS over the analysis window
  structure: TrackSection[] | null; // structural sections over the analysed window
  vocalRanges: TrackSection[] | null; // clean timing spans; classify through isInstrumental
  vocalRangesInvalid: boolean;       // invalid stored spans cannot earn instrumental eligibility
  pace: TrackPaceSpan[] | null;     // perceptual energy curve (0..1 per span)
  beats: number[] | null;           // per-beat timestamps (ms)
  bars: number[] | null;            // downbeat (bar) timestamps (ms)
  gridProvenance?: BeatGridProvenance | null; // absent/null = unknown origin
  keyRanges: TrackKeyRange[] | null; // per-region key (tonic + mode) over time
  // Zero-shot audio moods; [] until scored. Complement the LLM `moods`.
  audioMoods: string[];
  // Zero-shot sound descriptors; [] until scored or selected. CLAP guesses, for
  // the operator's dossier only: never add this to a projection or the embed
  // text, and read it through audio-descriptors.usableDescriptors.
  audioDescriptors: string[];
  // null = no outro signal.
  outro: TrackOutro | null;
  // The tail's half of the instrumental verdict, read off outro_json's raw key so
  // it agrees with the SQL scalar. Timing reads outro.vocalRanges, never these.
  tailVocalRanges: TrackSection[] | null;
  tailVocalRangesInvalid: boolean;
  // Edge dead air (ms) against an ABSOLUTE dBFS floor, unlike introMs and
  // outro.startMs which are relative. null = not measured, so trim nothing.
  leadSilenceMs: number | null;
  tailSilenceMs: number | null;
  // Where the trailing gap opens, absolute ms from byte zero (the cue_out). null
  // on pre-column rows; silence-trim.ts falls back to duration - tailSilenceMs.
  tailStartMs: number | null;
  // Whole-file facet `edges`: silence at each end against the same absolute
  // floor, and the decoded length (not the container tag). null = not
  // measured; silence-trim.ts prefers them over the window figures above.
  edgeLeadMs: number | null;
  edgeTailMs: number | null;
  decodedDurationMs: number | null;
  // 2D UMAP of the CLAP audio vector, normalised to [0,1] per axis. null = not
  // projected.
  mapX: number | null;
  mapY: number | null;
  explicitStatus: ExplicitStatus | null;
}

// The measured ending the crossfade seam lands on. Timestamps are absolute ms.
export interface TrackOutro {
  startMs: number;           // where the wind-down starts
  ending: 'fade' | 'cold';   // fades to silence vs ends at level
  lufs: number | null;       // integrated tail loudness (BS.1770)
  bpm: number | null;        // tail tempo (outros drift/ritard vs the lead)
  beats: number[] | null;    // tail beat grid (ms)
  bars: number[] | null;     // tail downbeat grid (ms)
  gridProvenance?: BeatGridProvenance | null;
  // Tail vocal-activity spans, absolute ms. [] = no detected tail vocals,
  // null/absent = not computed. Optional because the analyzer OMITS the key when
  // not computed (the backfill probes the raw JSON for it); parseOutroJson
  // materialises it as null on read.
  vocalRanges?: Array<{ startMs: number; endMs: number }> | null;
  // Short-term loudness over the tail window (tail v3; music/loudness-curve.ts
  // has the stored form). ABSENT when not measured or malformed, never null.
  loudnessCurve?: LoudnessCurve;
  // The whole-track curve's 1 s series, set only at read time when
  // transitions.tailFromCurve is on (music/tail-levels.ts); never stored. The
  // audible-end cut searches it when `loudnessCurve` never reaches the
  // threshold.
  wholeLoudnessCurve?: LoudnessCurve;
}

// Tonic note (sharps) + mode over a time range.
export interface TrackKeyRange {
  startMs: number;
  endMs: number;
  tonic: string;
  mode: 'major' | 'minor';
}

// Local shape, so library-db imports no higher layer.
export interface TrackSection {
  startMs: number;
  endMs: number;
  kind?: string;
}

// A 0..1 perceptual-energy value over a time range.
export interface TrackPaceSpan {
  startMs: number;
  endMs: number;
  value: number;
}

// OpenSubsonic `explicitStatus`, normalised. NULL/null is "no tag", never "clean".
export type ExplicitStatus = 'explicit' | 'clean';

// The raw `tracks` row: snake_case, acoustic blobs still JSON strings. The write
// path validates energy/source into their unions, so those read back typed. A
// partial SELECT yields a subset and the mappers only touch selected columns.
export interface TrackRow {
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  musicbrainz_id: string | null;
  // NULL on any row not walked since migration 23; consumers fall back to names.
  album_id: string | null;
  artist_id: string | null;
  year: number | null;
  original_year: number | null;
  original_year_source: string | null;
  original_year_checked_at: string | null;
  is_compilation: number | null;
  era_untrusted: number | null;
  text_vector_dirty: number;
  // The Sound: words the text vector was built from (tracks.ts); NULL = unknown.
  text_vector_sound: string | null;
  genres: string | null; // JSON array; `genre` is generated from genres[0]
  genre: string | null;
  duration_sec: number | null;
  lastfm_tags: string | null;
  lastfm_track_tags_at: string | null;
  discogs_tags?: string | null;
  discogs_ref?: string | null;
  discogs_tags_at?: string | null;
  discogs_via?: string | null;
  discogs_due?: number | null;
  lyric_excerpt: string | null;
  lyrics_language: string | null;
  enriched_at: string | null;
  language_primary: string | null;
  languages: string | null;
  language_mode: LanguageMode | null;
  language_source: LanguageSource | null;
  language_confidence: TrackLanguageTag['confidence'] | null;
  language_checked_at: string | null;
  language_model: string | null;
  language_contract_version: number | null;
  moods: string | null;
  energy: EnergyValue;
  source: TagSource | null;
  confidence: number | null;
  tagger_version: number | null;
  prompt_hash: string | null;
  model: string | null;
  tagged_at: string | null;
  tagged_measured: number | null;
  bpm: number | null;
  tail_bpm?: number | null;
  head_bpm?: number | null;
  musical_key: string | null;
  intro_ms: number | null;
  analysis_confidence: number | null;
  analysis_version: number | null;
  loudness_lufs: number | null;
  peak_db: number | null;
  structure_json: string | null;
  vocal_ranges_json: string | null;
  pace_json: string | null;
  beats_json: string | null;
  bars_json: string | null;
  grid_provenance_json?: string | null;
  key_ranges_json: string | null;
  audio_moods: string | null;
  audio_descriptors: string | null;
  outro_json: string | null;
  lead_silence_ms: number | null;
  tail_silence_ms: number | null;
  tail_start_ms: number | null;
  edge_lead_ms?: number | null;
  edge_tail_ms?: number | null;
  decoded_duration_ms?: number | null;
  map_x: number | null;
  map_y: number | null;
  explicit_status: ExplicitStatus | null;
}

export interface TrackMeta {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  musicBrainzId?: string | null;
  /** Omitted by non-walk writers, which have no id to offer. The Navidrome walk
   *  passes null when its authoritative catalogue no longer has an MBID. */
  albumId?: string | null;
  artistId?: string | null;
  year?: number | string | null;
  genres?: string[] | null;
  duration?: number | null;
  // The album's originalReleaseDate.year, source 'album-tag' (#842/#1418). Passed
  // only when informative: not on an era-suspect album, and not when it echoes the
  // release year. Never overwrites a 'musicbrainz', 'discogs' or 'manual' value.
  originalYear?: number | null;
  isCompilation?: boolean | null;
  /** music/era-suspect.albumEraSuspect's verdict for this track's album. */
  eraUntrusted?: boolean | null;
  /** Which marker produced that verdict ('compilation-flag', 'title-year-range',
   *  ...). Walk-time audit truth; null when the walk flagged nothing. COALESCEd
   *  like the ids, so a non-walk writer never clears it. */
  eraReason?: string | null;
  /** The album's effective kind (era-review.eraWalkFields): the operator's,
   *  else the title's suggestion; null when the album is not flagged. Travels
   *  with eraUntrusted like eraReason. */
  albumKind?: string | null;
  /** The ALBUM artist the era judgement keyed on (Navidrome's album record),
   *  not the per-track `artist`. Walk only. */
  albumArtist?: string | null;
  /** The first album artist's Subsonic id (artist-credit.firstAlbumArtistId).
   *  COALESCEd like the other ids: the walks are its only writers. */
  albumArtistId?: string | null;
  /** The walk's answer, normalised on write. Unlike the ids, null CLEARS: only
   *  a walk can see a tag was removed, and it always passes a value. A writer
   *  with no opinion leaves it undefined and the stored value stands. */
  explicitStatus?: string | null;
  /** The file as Navidrome reports it (the tagger's and the analyzer's walks,
   *  which see the same Subsonic child). `filePath` is the real path
   *  when the client has "Report Real Path" on, else Navidrome's tag-built one.
   *  COALESCEd like the ids: a writer without them never clears a stored value.
   *  So read these as "last reported by a walk": one that stops reporting a field
   *  leaves the old figure, and a row can mix two walks, such as a replaced file's
   *  new path beside the old file's bitrate. */
  filePath?: string | null;
  fileSuffix?: string | null;
  fileSize?: number | null;
  bitRate?: number | null;
}

export type FileInfo = Required<Pick<TrackMeta, 'filePath' | 'fileSuffix' | 'fileSize' | 'bitRate'>>;

export interface TrackEnrichment {
  lastfmTags: string[] | null;
  lyricExcerpt: string | null;
  lyricLanguage?: string | null;
}

export interface LanguageWrite {
  primaryLanguage: string | null;
  languages: string[];
  mode: LanguageMode;
  source: LanguageSource;
  confidence: TrackLanguageTag['confidence'];
  contractVersion: number;
  model?: string | null;
}

export interface TagWrite {
  moods: string[];
  energy: EnergyValue;
  source: TagSource;
  confidence?: number | null;
  promptHash?: string | null;
  model?: string | null;
  // tracks.tagged_measured: only an LLM decision knows this; omitted
  // (propagated, manual) writes NULL.
  taggedMeasured?: boolean | null;
}

export interface FilterOpts {
  moods?: string[];
  energy?: string | null;
  genre?: string | null;
  language?: string | null;
  // Shared lyric-vocal duration classification. NULL
  // matches neither, so the facet only covers analysed tracks.
  vocal?: 'instrumental' | 'vocal' | null;
  yearFrom?: number | null;
  yearTo?: number | null;
  q?: string | null;
  // A compiled query-language WHERE (music/search-query). Only the admin browse
  // route sets it, so no other caller's plain text is read as a query.
  query?: { sql: string; params: unknown[] } | null;
  sort?: 'artist' | 'title' | 'taggedAt' | 'year' | 'bpm' | 'loudness' | 'pace';
  limit?: number;
  offset?: number;
}

export interface LibraryStats {
  // TAGGED tracks (moods present), the tagging-coverage figure.
  total: number;
  // Every row in the mirror, tagged or not; not to be conflated with `total`.
  mirrorTotal: number;
  distinctArtists: number;
  byMood: Record<string, number>;
  byEnergy: Record<string, number>;
  byGenre: Record<string, number>;
  byLanguage: Record<string, number>;
  languageUnknown: number;
  languageMixed: number;
  languageInstrumental: number;
  bySource: Record<string, number>;
  withEmbedding: number;
  withAudioEmbedding: number;
  updatedAt: string | null;
}


// Discovery pools deliberately exclude analysis that their consumers never read.
export type MoodPoolRecord = Pick<TrackRecord,
  'id' | 'title' | 'artist' | 'album' | 'albumId' | 'artistId' | 'year' |
  'genres' | 'genre' | 'moods' | 'energy' | 'durationSec' | 'explicitStatus'> & {
  language: string | null;
  languages: string[];
};
export type EnergyPoolRecord = MoodPoolRecord & Pick<TrackRecord,
  'originalYear' | 'isCompilation' | 'yearUntrusted' | 'audioMoods' | 'bpm' |
  'musicalKey' | 'introMs' | 'loudnessLufs' | 'structure' | 'vocalRanges' | 'vocalRangesInvalid' |
  'tailVocalRanges' | 'tailVocalRangesInvalid' | 'pace'>;
export type MoodPoolRow = Pick<TrackRow,
  'id' | 'title' | 'artist' | 'album' | 'album_id' | 'artist_id' | 'year' |
  'genres' | 'genre' | 'moods' | 'energy' | 'duration_sec' | 'explicit_status' | 'language_primary' | 'languages'>;
export type EnergyPoolRow = MoodPoolRow & Pick<TrackRow,
  'original_year' | 'is_compilation' | 'era_untrusted' | 'audio_moods' | 'bpm' |
  'musical_key' | 'intro_ms' | 'loudness_lufs' | 'structure_json' | 'vocal_ranges_json' | 'pace_json'> & {
    tail_vocal_ranges_json: string | null; // SQL_TAIL_VOCAL_RANGES, not a column
  };
