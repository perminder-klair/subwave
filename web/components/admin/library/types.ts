 
import type { TaggerState, LibraryStatsLite, BudgetMode } from '../LibraryTaggingPanel';
import type { TransitionDrop } from '../../../lib/transitionStats';

export interface Track {
  id: string;
  title?: string;
  artist?: string;
  album?: string;
  year?: number | string | null;
  // Era surface (#842/#1418). `year` is the FILE's year (a reissue's date on an
  // anthology); `originalYear` is the resolved recording year and
  // `originalYearSource` is 'album-tag' | 'musicbrainz' | 'discogs' | 'manual' (manual wins).
  // Absent on an older controller.
  originalYear?: number | null;
  originalYearSource?: string | null;
  // Navidrome's raw compilation flag plus the station's derived verdict (#1418);
  // an anthology can have the flag unset. Era resolution treats either as
  // "the year is the release's".
  isCompilation?: boolean | null;
  eraUntrusted?: boolean | null;
  genre?: string | null;
  language?: { primaryLanguage: string | null; languages: string[]; mode: 'single' | 'mixed' | 'instrumental' | 'unknown'; source?: string; confidence?: string } | null;
  languages?: string[];
  languageMode?: 'single' | 'mixed' | 'instrumental' | 'unknown' | null;
  duration?: number | null;
  moods?: string[];
  energy?: string | null;
  source?: string | null;
  taggedAt?: string;
  // Null/undefined until the analyze pass runs.
  bpm?: number | null;
  musicalKey?: string | null;
  loudnessLufs?: number | null;
  paceMean?: number | null;
  instrumental?: boolean | null;
  // Cosine match vs the query — only on sounds-like search results.
  similarity?: number | null;
  // Likes (#1253). The admin listings stamp these inline in their routes
  // (likes.annotate); a row without them takes its heart state from the shared
  // LikeIndex. queries.ts applyLikeChange keeps both current after a press.
  likeCount?: number;
  likedByOperator?: boolean;
  lastLikedAt?: string;
  // Which never-play entry keeps this row off air, null when clear. Stamped
  // server-side (music/blocklist.ts). Absent on an older controller: treat
  // undefined and null the same.
  blockedBy?: BlockRef | null;
}

// GET /likes/index, one entry per liked song (the store caps at 5000 records).
export type LikeIndex = Record<string, { count: number; operator: boolean }>;

export interface LikedResponse { rows: Track[]; total: number }

// Why search text ran as plain text. `syntax`: no query at all ("AC/DC"), so
// the box offers to search it as written; `incomplete`: it stops mid-query,
// most often while still being typed; `meaning`: a query we do not run.
export interface QueryError { message: string; offset: number; kind: 'syntax' | 'incomplete' | 'meaning' }

export interface BrowseResponse {
  rows: Track[];
  total: number;
  // The search text was not a valid query and ran as plain text.
  queryError?: QueryError | null;
  readsAs?: string;
  // The search text the feedback above belongs to.
  searched?: string;
  // The search's stored keys are still being rebuilt after a bulk change, so
  // its answer may be missing tracks.
  reindexing?: boolean;
  moodVocab: string[];
  stats: {
    total: number;
    byMood: Record<string, number>;
    byEnergy: Record<string, number>;
    byGenre: Record<string, number>;
    byLanguage: Record<string, number>;
    languageUnknown: number;
    languageMixed: number;
    languageInstrumental: number;
    updatedAt: string | null;
  };
}

export interface UntaggedResponse { rows: Track[]; nextCursor: string | null }

// GET /dj/recent?albums=N&offset=M (controller music/recent-albums.ts): whole
// albums, newest first. Each header owns `trackCount` rows from `firstTrackId`.
export interface RecentAlbumHead {
  id: string;
  name: string | null;
  artist: string | null;
  year: number | null;
  addedAt: string | null;
  trackCount: number;
  firstTrackId: string;
}
export interface RecentPage { rows: Track[]; albums: RecentAlbumHead[]; nextOffset: number | null }

// Never-play blocklist (GET /library/blocklist). name/artist/album are display
// snapshots taken at block time, so rendering needs no Navidrome re-lookup.
export type BlockType = 'track' | 'album' | 'artist';

// What POST /dj/queue-block queues as one action (#1622 FR 4). Distinct from
// BlockType above, which is the never-play list's granularity — one puts a
// record ON air, the other keeps it off.
export type QueueBlockKind = 'album' | 'artist';

// POST /dj/queue-block's answer. Every caveat is a field rather than something
// the caller re-derives: `skipped` is what the never-play list refused (a block
// does NOT bypass it), `truncated` what the 30-track cap took, and
// `runsPastShowChange` a warning only — nothing was cut.
export interface QueueBlockResult {
  kind: QueueBlockKind;
  blockId: string;
  label: string;
  queued: number;
  queuePosition: number | null;
  truncated: number;
  skipped: { title: string | null; artist: string | null; reason: string }[];
  runsPastShowChange: { at: string; show: string | null; bySec: number } | null;
}

// What blocks a row: an id entry or an attribute rule (#1300 FR 1). `kind` is
// optional on the entry variant because an older controller omits it — treat
// absent as 'entry'; `ref.kind === 'rule'` is the discriminant either way.
export type BlockRef =
  | { kind?: 'entry'; type: BlockType; id: string; name: string | null }
  | { kind: 'rule'; field: RuleField; id: string; label: string; seasonal: boolean };

export interface BlockEntry {
  type: BlockType;
  id: string;
  name: string | null;
  artist: string | null;
  album: string | null;
  addedAt: string;
}

// Rule entries: attribute/tag predicates beside the id entries, with an optional
// seasonal allow-window and show scope. `active`/`matchCount` are listing stats
// stamped per rule by GET /library/blocklist. The shape comes from the mirrored
// schema, never re-declared here, so a server-side field addition cannot drift.
export type { RuleField, SeasonWindow } from '@/lib/schemas.generated';

import type { RuleField, SeasonWindow } from '@/lib/schemas.generated';

export interface BlockRule {
  id: string;
  label: string;
  field: RuleField;
  values: string[];
  season: SeasonWindow | null;
  showIds: string[];
  addedAt: string;
}

export interface BlockRuleStat extends BlockRule {
  active: boolean;
  matchCount: number;
}

// What a manual tag save or single-track retag did, applied across every cached
// row list by applyTagEvent (queries.ts). Handling differs per list: Search and
// Tracks patch in place, Needs-tags drops the row, Browse refetches because its
// membership can change.
export interface TagEvent {
  track: Track;
  moods: string[];
  energy: string | null;
  cleared: boolean;
  applyToAlbum: boolean;
  // Mirrors what the server stamped: 'manual' for the inline editor,
  // 'llm' for a single-track retag.
  source: string;
}

// GET /library/history. Title/artist/album are air-time snapshots.
export interface PlayEntry {
  id: number;
  trackId: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  playedAt: string;
  source: string | null;       // 'ai' | 'request' | 'operator' | 'auto'
  requestedBy: string | null;
  showId: string | null;
  showName: string | null;
  // The seam record. `transition` is the label of the seam INTO this track as
  // the controller armed it ('Normal', 'Washout + Sweep', 'Stem blend', …);
  // `transitionAsk` is the DJ's own ask on the pick; `transitionDrops` are the
  // effects it asked for that did not air, each with a MixDropReason code. All
  // three are null on rows written before the record existed. Optional so an
  // older controller that omits them reads the same as null.
  transition?: string | null;
  transitionAsk?: string | null;
  transitionDrops?: TransitionDrop[] | null;
}

export interface SettingsResponse {
  tagger?: TaggerState;
  libraryStats?: LibraryStatsLite;
  values?: {
    audio?: {
      embeddings?: boolean;
      vocalActivity?: boolean;
      // The whole-file lane's saved toggle; absent on an older controller.
      wholeFile?: boolean;
      analyzeQuietOnly?: boolean;
      analyzeQuietMinutes?: number;
    };
    // Cost-preview attribution (#1162): seed calls bill to the chat LLM, embedding
    // calls to the embedding provider (blank = follows the LLM provider).
    llm?: { provider?: string; model?: string };
    embedding?: {
      provider?: string;
      model?: string;
      // Tags from Discogs: the Run tab offers a whole-library lookup while on.
      enrichment?: { discogsTags?: boolean };
    };
  };
  // Absent on an old controller → treated as 'normal'.
  budget?: { mode: BudgetMode };
  // The whole-file lane as it runs: `env` means ANALYZE_WHOLE_FILE decides and
  // the toggle is locked. Absent on an older controller, which has no toggle.
  wholeFileLane?: { on: boolean; source: 'env' | 'setting' | 'default' };
  // The music server's address from Settings → Navidrome (the Music server figure's link).
  navidrome?: { url?: string | null };
}

export type Tab = 'tracks' | 'browse' | 'albums' | 'artists' | 'mixes' | 'search' | 'suspect-bpm' | 'era' | 'genres' | 'history' | 'blocked';
// TableVariant keys TrackTable's per-view behaviour (empty-state copy, accent Tag
// button) on what's actually shown, independent of the tab's All / Needs-tags toggle.
export type TrackMode = 'all' | 'needs' | 'liked';
export type TableVariant = 'recent' | 'browse' | 'search' | 'untagged' | 'language' | 'liked';
export type LikedSort = 'recent' | 'count' | 'artist';
export type Sort = 'artist' | 'title' | 'year' | 'taggedAt' | 'bpm' | 'loudness' | 'pace';
export type Energy = 'any' | 'low' | 'medium' | 'high';
export type Vocal = 'any' | 'instrumental' | 'vocal';
// 'library' = Navidrome metadata search (/dj/search); 'sound' = CLAP sounds-like
// search (/library/search-sound), offered only when coverage reports the capability.
export type SearchMode = 'library' | 'sound';

export const PAGE_SIZE = 50;
export const SEARCH_PAGE = 30;

export const TABS: Tab[] = ['tracks', 'browse', 'albums', 'artists', 'mixes', 'search', 'suspect-bpm', 'era', 'genres', 'history', 'blocked'];
export const SORTS: Sort[] = ['artist', 'title', 'year', 'taggedAt', 'bpm', 'loudness', 'pace'];


// One row of GET /playlists, the music server's and the station's own, that the
// Add-to-playlist bar offers.
export interface PlaylistSummary {
  id: string;
  name: string;
  // Absent from an older controller, whose playlists are all the server's.
  source?: string;
  songCount: number;
  durationSec: number;
  owner: string;
  public: boolean;
}


// Scene vocabulary (#1577) — the genre tag set as one curatable list.
// Mirrors controller `music/library-db/scenes.ts SceneCount` and
// `music/scene-vocab.ts SceneAlias`.

/** One distinct genre value in the mirror, with the tracks carrying it. */
export interface SceneCount {
  value: string;
  tracks: number;
}

/** One consolidation rule. `from` is the FOLDED key (case-insensitive,
 *  whitespace-collapsed) matched against ingested values, so it does not read
 *  back as any one retired spelling; `to` is the stored value written. */
export interface SceneAlias {
  from: string;
  to: string;
  at: string;
}

/** The referenced-by warning a merge carries (#1593), from the schema mirror. */
export type { SceneReference, SceneReferenceKind } from '@/lib/schemas.generated';

// ── Albums, Artists and Mixes (routes/library/catalogue.ts, mixes.ts) ──────

/** A row of GET /library/albums (music/library-catalogue.ts AlbumRow). */
export interface AlbumRow {
  id: string;
  name: string | null;
  artist: string | null;
  artistId: string | null;
  year: number | null;
  trackCount: number;
  /** Null when any track's length is unknown. */
  durationSec: number | null;
  /** One of its track ids: `GET /cover/:id` takes it. */
  coverId: string;
  /** How many of its tracks the never-play list keeps off air. */
  blockedCount: number;
  taggedAt?: string | null;
}

/** A row of GET /library/artists. */
export interface ArtistRow {
  id: string;
  name: string | null;
  albumCount: number;
  trackCount: number;
  genres: string[];
  coverId: string | null;
}

export const ALBUM_SORTS = ['recent', 'name', 'artist', 'year'] as const;
export type AlbumSort = (typeof ALBUM_SORTS)[number];
export const ARTIST_SORTS = ['name', 'tracks'] as const;
export type ArtistSort = (typeof ARTIST_SORTS)[number];

/** A catalogue track: Browse's row plus the ids that open its album and artist. */
export interface CatalogueTrack extends Track {
  albumId?: string | null;
  artistId?: string | null;
  /** Album pages only: the music server's numbers, null when it gave none. */
  discNumber?: number | null;
  trackNumber?: number | null;
}

/** GET /library/albums/:id, normalised to the Track-list cache shape. */
export interface AlbumPage {
  album: AlbumRow;
  rows: CatalogueTrack[];
  total: number;
  genres: string[];
  moods: string[];
}

/** GET /library/artists/:id, one page of tracks, in the Track-list shape. */
export interface ArtistPage {
  artist: ArtistRow;
  albums: AlbumRow[];
  rows: CatalogueTrack[];
  total: number;
}

/** A row of GET /library/mixes: a track and how well it mixes after the target
 *  (music/mix-fit.ts: `fit` is a band, 5 best). */
export interface MixRow extends CatalogueTrack {
  fit: 1 | 2 | 3 | 4 | 5;
  closeEnough: boolean;
  compat: number;
  deltaBpm: number;
  keySteps: number;
  why: string;
}

/** GET /library/mixes, in the Track-list shape. */
export interface MixesPage {
  target: CatalogueTrack;
  analysed: boolean;
  missing: Array<'bpm' | 'key'>;
  against: { bpm: number; key: string } | null;
  rows: MixRow[];
  total: number;
}
