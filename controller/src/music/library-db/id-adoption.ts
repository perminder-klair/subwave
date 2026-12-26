// Before pruning, move derived data and vectors to a different canonical ID only when the walk
// confirms that ID exists. Deleted tracks and unchanged canonical IDs still prune normally.
// #5824.

import { BPM_STAMP_SQL } from './bpm-review.js';
import { requireDb } from './handle.js';
import { stemBeatsCuesReady } from './schema.js';
import { WHOLE_FILE_LOUDNESS_EXTRAS, moveFacetRows, syncTrackFacets } from './facets.js';
import { touchGenreInputs } from './genre-inputs.js';
import { canonicalId } from '../id-canonical.js';
import { matchByMetadata as matchByMetadata_, type TrackIdentityRow } from '../source-switch.js';
import { SEARCH_KEY_DDL } from './search-keys.js';
import { yearSourceKept } from '../original-year-policy.js';

// Carry physical track columns by default, excluding ID/generated columns and walk-owned
// metadata. columnPlan and the drift test require every column to be classified.
// scripts/id-adoption-columns.test.ts.
const NEVER_WRITTEN = ['id', 'genre'];

// Re-derived by the walk on every sync (upsertTrackMeta), so the freshly
// inserted row's copy is the current truth and adoption must leave it alone.
// original_year / original_year_source are walk-written too but are NOT here —
// they need the precedence rule below, not a blanket "new wins".
// The search keys (search-keys.ts) belong here too: they are derived, and the
// new row starts stale (search_fresh NULL, or reset by the stale trigger when
// adoption carries tags onto it), so the next search re-keys it from the merged
// sources. Carrying them could leave old keys marked fresh.
const WALK_OWNED = [
  'title', 'artist', 'album', 'musicbrainz_id', 'album_id', 'artist_id', 'album_artist_id', 'year',
  'genres', 'duration_sec', 'is_compilation', 'era_untrusted',
  'explicit_status',
  ...SEARCH_KEY_DDL.columns,
  // The era reason and album artist ride the same verdict: the walk
  // re-derives all three together, and an old id's pair is what its own walk
  // said about a file that may have moved.
  'era_reason', 'album_kind', 'album_artist',
  // The file as Navidrome reports it (walkFileInfo): the new id's own walk
  // writes them, and an old id's path may name a file that moved.
  'file_path', 'file_suffix', 'file_size', 'bit_rate',
];

// Carry each writer's column group atomically unless the new row has its anchor. Analysis
// failure counters follow analysis_version so successful new analysis does not inherit old
// failures.
const GROUPS: Array<{ anchor: string; cols: string[] }> = [
  // lastfm_track_tags_at describes lastfm_tags, so the two move together: a
  // stamp carried onto a new row's own artist-only list would falsely mark it done.
  { anchor: 'enriched_at', cols: ['lastfm_tags', 'lastfm_track_tags_at', 'lyric_excerpt', 'lyrics_language', 'enriched_at'] },
  // The Discogs answer is one record: list, source and stamp move together.
  { anchor: 'discogs_tags_at', cols: ['discogs_tags', 'discogs_ref', 'discogs_tags_at', 'discogs_via', 'discogs_due'] },
  // untaggable_key (#2283) is the tagger's answer for an untagged row, so it
  // moves with the tags: a rotated id keeps its metadata and is not re-asked.
  // tagged_measured (#2281) is the stamp on the tags themselves.
  {
    anchor: 'moods',
    cols: ['moods', 'energy', 'source', 'confidence', 'tagger_version', 'prompt_hash', 'model', 'tagged_at',
      'untaggable_key', 'tagged_measured'],
  },
  {
    anchor: 'language_checked_at',
    cols: ['language_primary', 'languages', 'language_mode', 'language_source',
      'language_confidence', 'language_checked_at', 'language_model', 'language_contract_version'],
  },
  {
    anchor: 'analysis_version',
    cols: ['bpm', 'head_bpm', 'track_bpm', 'track_bpm_estimate', 'musical_key', 'intro_ms', 'analysis_confidence', 'analysis_version', 'loudness_lufs',
      'peak_db', 'structure_json', 'pace_json', 'beats_json', 'bars_json', 'grid_provenance_json', 'key_ranges_json',
      'lead_silence_ms', 'analyze_error', 'analyze_failed_at', 'analyze_fail_count',
      // loudness_lufs/peak_db mean whatever loudness_version says, so the
      // stamp and the whole-file figures measured with it travel together.
      ...WHOLE_FILE_LOUDNESS_EXTRAS],
  },
  // The whole-file edges facet: one measurement, carried as a set.
  { anchor: 'decoded_duration_ms', cols: ['edge_lead_ms', 'edge_tail_ms', 'decoded_duration_ms'] },
  // Which window the outro was measured on: it follows the outro it describes
  // (outro_json itself is carried new ?? old, so this takes the same side).
  { anchor: 'outro_json', cols: ['tail_version'] },
  // An unused count (schema.ts), kept on the side its stamp comes from.
  { anchor: 'stems_at', cols: ['stems_tail_misses'] },
  { anchor: 'audio_moods', cols: ['audio_moods', 'audio_mood_scores_json'] },
  { anchor: 'audio_descriptors', cols: ['audio_descriptors', 'audio_descriptor_scores_json'] },
  { anchor: 'map_x', cols: ['map_x', 'map_y'] },
];

// Columns whose value can't be decided by "is it null" alone. Each is handled
// explicitly in mergeRow(); listed here so columnPlan() can account for them.
const SPECIAL = ['original_year', 'original_year_source', 'era_forced_from', 'text_vector_dirty', 'text_vector_sound', 'transition_refresh_due'];

// Default carried values to new ?? old. This list documents an explicit choice for columnPlan;
// unlisted carried columns use the same behavior.
const COALESCE_COLS = [
  'original_year_checked_at', 'vocal_ranges_json', 'outro_json', 'tail_bpm', 'stems_at',
  'tail_silence_ms', 'tail_start_ms', 'language_primary', 'languages',
];

type Row = Record<string, unknown>;

export interface ColumnPlan {
  /** Physical columns of `tracks`, in table order. */
  all: string[];
  /** Left to the freshly-walked row. */
  walkOwned: string[];
  /** Carried under an anchor, filtered to columns the table actually has. */
  grouped: Array<{ anchor: string; cols: string[] }>;
  /** Carried under a bespoke rule in mergeRow(). */
  special: string[];
  /** Carried as `new ?? old`. */
  coalesced: string[];
  /** Carried by the COALESCE default because no rule names them. Must be
   *  empty: the behaviour is safe, but an unclassified column means nobody
   *  decided whether the walk owns it. */
  unclassified: string[];
  /** Named by a rule but absent from the table — a rename or a dropped column
   *  that would silently stop being carried. Must be empty. */
  missing: string[];
}

// Live column names, in table order. PRAGMA table_info omits VIRTUAL generated
// columns, which is why `genre` never appears; NEVER_WRITTEN guards the case
// where one is made STORED.
function physicalColumns(): string[] {
  const rows = requireDb().pragma('table_info(tracks)') as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

export function columnPlan(): ColumnPlan {
  const all = physicalColumns();
  const present = new Set(all);
  const named = new Set<string>([
    ...NEVER_WRITTEN, ...WALK_OWNED, ...SPECIAL, ...COALESCE_COLS,
    ...GROUPS.flatMap((g) => g.cols),
  ]);

  const grouped = GROUPS
    .map((g) => ({ anchor: g.anchor, cols: g.cols.filter((c) => present.has(c)) }))
    .filter((g) => g.cols.length > 0 && present.has(g.anchor));
  const groupedCols = new Set(grouped.flatMap((g) => g.cols));
  const skip = new Set([...NEVER_WRITTEN, ...WALK_OWNED]);

  const coalesced = all.filter(
    (c) => !skip.has(c) && !groupedCols.has(c) && !SPECIAL.includes(c),
  );

  return {
    all,
    walkOwned: WALK_OWNED.filter((c) => present.has(c)),
    grouped,
    special: SPECIAL.filter((c) => present.has(c)),
    coalesced,
    unclassified: all.filter((c) => !named.has(c)),
    missing: [...named].filter((c) => !present.has(c) && c !== 'genre'),
  };
}

// The ordered column list the carry UPDATE writes, and the merge that produces
// its values. Split out so the statement is prepared once per adoption run.
function carriedColumns(plan: ColumnPlan): string[] {
  return [...plan.grouped.flatMap((g) => g.cols), ...plan.coalesced, ...plan.special];
}

function mergeRow(plan: ColumnPlan, oldRow: Row, newRow: Row, movedTextVector: boolean): Row {
  const merged: Row = {};
  for (const g of plan.grouped) {
    const take = newRow[g.anchor] == null;
    for (const c of g.cols) merged[c] = take ? oldRow[c] : newRow[c];
  }
  // Manual language evidence is an operator decision, not a cache. A newly
  // walked row must not displace it merely because the replacement id already
  // received an automatic answer in the same reconcile.
  if (oldRow.language_source === 'manual' && newRow.language_source !== 'manual') {
    for (const c of ['language_primary', 'languages', 'language_mode', 'language_source',
      'language_confidence', 'language_checked_at', 'language_model', 'language_contract_version']) {
      if (plan.all.includes(c)) merged[c] = oldRow[c];
    }
  }
  // A rotated id can point at a recording with a different MusicBrainz
  // identity. Do not carry automatic language evidence from the old recording
  // into the new one; a manual override remains protected above.
  const mbidChanged = plan.all.includes('musicbrainz_id')
    && oldRow.musicbrainz_id !== newRow.musicbrainz_id;
  if (mbidChanged && oldRow.language_source !== 'manual' && newRow.language_source == null) {
    for (const c of ['language_primary', 'languages', 'language_mode', 'language_source',
      'language_confidence', 'language_checked_at', 'language_model', 'language_contract_version']) {
      if (plan.all.includes(c)) merged[c] = null;
    }
  }
  for (const c of plan.coalesced) merged[c] = newRow[c] ?? oldRow[c];

  // Mirror upsertTrackMeta's precedence: a per-track looked-up ('musicbrainz',
  // 'discogs') or 'manual' resolution on the old row outranks the walk-time
  // album-tag year the new row just got. 'manual' is the operator reading the
  // sleeve (#1418), so it must not be dropped here either. One list for both
  // (original-year-policy.KEPT_YEAR_SOURCES).
  const resolved = yearSourceKept(oldRow.original_year_source as string | null);
  const oldWins = resolved || newRow.original_year == null;
  merged.original_year = oldWins ? oldRow.original_year : newRow.original_year;
  merged.original_year_source = oldWins ? oldRow.original_year_source : newRow.original_year_source;
  // An album decision's record (era_forced_from, tracks.setDecisionOriginalYear)
  // describes the year beside it, so it goes wherever that year goes.
  merged.era_forced_from = oldWins ? (oldRow.era_forced_from ?? null) : (newRow.era_forced_from ?? null);

  // text_vector_dirty is NOT NULL DEFAULT 0, so the null-anchor and COALESCE
  // rules both read a fresh row's 0 as a real answer and would drop the marker.
  // It describes the VECTOR, so it follows the vector: carried only when the
  // old row's embedding was the one moved across. Otherwise the new row keeps
  // its own flag — its vector is its own.
  merged.text_vector_dirty = movedTextVector ? (oldRow.text_vector_dirty ?? 0) : (newRow.text_vector_dirty ?? 0);
  // The Sound: words the vector was built from describe the vector too (#2236).
  merged.text_vector_sound = movedTextVector ? (oldRow.text_vector_sound ?? null) : (newRow.text_vector_sound ?? null);

  // A pending transition refresh follows the track across an ID rotation. A
  // replacement discovered by the walk may also need refresh, so retain either marker.
  merged.transition_refresh_due = Number(
    oldRow.transition_refresh_due === 1 || newRow.transition_refresh_due === 1,
  );

  return merged;
}

export interface AdoptionResult {
  adopted: number;
  map: Map<string, string>;
}

// `matchByMetadata` is set only for the first complete walk after a music-source
// switch (#692, music/source-switch.ts): orphans the canonical-id rule cannot
// place are then matched to live rows by artist/title/album/duration. Off, the
// adoption is exactly the Navidrome id-rotation path it always was.
export function adoptRotatedIds(
  liveIds: ReadonlySet<string>,
  { matchByMetadata = false }: { matchByMetadata?: boolean } = {},
): AdoptionResult {
  const d = requireDb();
  const all = (d.prepare('SELECT id FROM tracks').all() as Array<{ id: string }>).map((r) => r.id);
  const pairs: Array<[string, string]> = [];
  const claimed = new Set<string>();
  for (const old of all) {
    if (liveIds.has(old)) continue;
    const neu = canonicalId(old);
    // Dedupe by target (first wins): a years-old legacy row and its live
    // re-encode can map to the same id; the loser stays an orphan and prunes.
    if (neu === old || !liveIds.has(neu) || claimed.has(neu)) continue;
    claimed.add(neu);
    pairs.push([old, neu]);
  }
  if (matchByMetadata) {
    const paired = new Set(pairs.map(([old]) => old));
    const rows = d.prepare('SELECT id, title, artist, album, duration_sec FROM tracks').all() as TrackIdentityRow[];
    const orphans = rows.filter((r) => !liveIds.has(r.id) && !paired.has(r.id));
    // Only rows the walk just confirmed can receive data.
    const live = rows.filter((r) => liveIds.has(r.id));
    pairs.push(...matchByMetadata_(orphans, live, claimed));
  }
  if (pairs.length === 0) return { adopted: 0, map: new Map() };

  const plan = columnPlan();
  const cols = carriedColumns(plan);
  if (plan.unclassified.length) {
    // Not fatal — the default is to carry, which is the safe answer. Say so
    // loudly anyway: it means a migration landed without anyone deciding
    // whether the walk owns the column.
    console.warn(
      `[id-adoption] ${plan.unclassified.length} unclassified tracks column(s) carried by default: ` +
        `${plan.unclassified.join(', ')} — classify them in library-db/id-adoption.ts`,
    );
  }

  const getRow = d.prepare('SELECT * FROM tracks WHERE id = ?');
  const carry = d.prepare(
    `UPDATE tracks SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`,
  );
  const getVec = d.prepare('SELECT embedding FROM track_vectors WHERE id = ?');
  const putVec = d.prepare('INSERT INTO track_vectors (id, embedding) VALUES (?, ?)');
  const delVec = d.prepare('DELETE FROM track_vectors WHERE id = ?');
  const getAudioVec = d.prepare('SELECT embedding FROM track_audio_vectors WHERE id = ?');
  const putAudioVec = d.prepare('INSERT INTO track_audio_vectors (id, embedding) VALUES (?, ?)');
  const delAudioVec = d.prepare('DELETE FROM track_audio_vectors WHERE id = ?');
  // Only carry evidence that still describes the old recording. The new
  // row owns its own rowid, file metadata and any existing decision.
  const stamp = d.prepare(`SELECT ${BPM_STAMP_SQL} FROM tracks t WHERE t.id = ?`).pluck();
  const decided = d.prepare('SELECT 1 FROM bpm_review WHERE track_id=? AND stamp=? AND chosen_bpm IS NOT NULL');
  const moveReview = d.prepare('UPDATE OR IGNORE bpm_review SET track_id=?, stamp=? WHERE track_id=? AND stamp=?');
  const moveEvidence = d.prepare('UPDATE OR IGNORE bpm_listening_evidence SET track_id=?, stamp=? WHERE track_id=? AND stamp=?');
  const moveUpgrade = d.prepare(`UPDATE OR IGNORE bpm_upgrade SET track_id=?, stamp=?,
    prior=CASE WHEN json_type(prior, '$.review')='object'
      THEN json_set(prior, '$.review.track_id', ?, '$.review.stamp', ?) ELSE prior END
    WHERE track_id=? AND stamp=?`);
  const dropUpgrade = d.prepare('DELETE FROM bpm_upgrade WHERE track_id=?');
  const movePlays = d.prepare('UPDATE plays SET track_id = ? WHERE track_id = ?');
  // The operator's lyric timing fix follows the track. The new id's own row
  // wins when it already has one (the `new ?? old` rule the columns follow).
  const moveLyricOffset = d.prepare('UPDATE OR IGNORE lyric_offsets SET track_id = ? WHERE track_id = ?');
  const dropLyricOffset = d.prepare('DELETE FROM lyric_offsets WHERE track_id = ?');
  // The player answer and verified tagger sample each prefer the new ID's
  // own data. A tagger-only row has an empty player timestamp.
  const moveExternalLyrics = d.prepare(`INSERT INTO lyrics_external
    (track_id, source, synced_lrc, plain_text, instrumental, external_id, checked_at, verified_recording_json)
    SELECT ?, source, synced_lrc, plain_text, instrumental, external_id, checked_at, verified_recording_json
      FROM lyrics_external WHERE track_id = ?
    ON CONFLICT(track_id) DO UPDATE SET
      source = CASE WHEN lyrics_external.checked_at = '' THEN excluded.source ELSE lyrics_external.source END,
      synced_lrc = CASE WHEN lyrics_external.checked_at = '' THEN excluded.synced_lrc ELSE lyrics_external.synced_lrc END,
      plain_text = CASE WHEN lyrics_external.checked_at = '' THEN excluded.plain_text ELSE lyrics_external.plain_text END,
      instrumental = CASE WHEN lyrics_external.checked_at = '' THEN excluded.instrumental ELSE lyrics_external.instrumental END,
      external_id = CASE WHEN lyrics_external.checked_at = '' THEN excluded.external_id ELSE lyrics_external.external_id END,
      checked_at = COALESCE(NULLIF(lyrics_external.checked_at, ''), excluded.checked_at),
      verified_recording_json = COALESCE(lyrics_external.verified_recording_json, excluded.verified_recording_json)`);
  const dropExternalLyrics = d.prepare('DELETE FROM lyrics_external WHERE track_id = ?');
  const moveBeatGrid = d.prepare('UPDATE OR IGNORE whole_track_beat_grids SET track_id = ? WHERE track_id = ?');
  const dropBeatGrid = d.prepare('DELETE FROM whole_track_beat_grids WHERE track_id = ?');
  // A grid's Stem Beats cues follow it. The cue table declares ON UPDATE /
  // ON DELETE CASCADE, which fires on this connection (better-sqlite3 turns
  // foreign_keys on) but not on one with it off, so the moves and deletes are
  // also written out and are no-ops after a cascade. Absent until an open
  // could create the table (schema.ts ensureStemBeatsCues).
  const cueTable = stemBeatsCuesReady(d);
  const hasGrid = d.prepare('SELECT 1 FROM whole_track_beat_grids WHERE track_id = ?');
  const moveCues = cueTable ? d.prepare('UPDATE OR IGNORE stem_beats_cues SET track_id = ? WHERE track_id = ?') : null;
  const dropCues = cueTable ? d.prepare('DELETE FROM stem_beats_cues WHERE track_id = ?') : null;
  const delTrack = d.prepare('DELETE FROM tracks WHERE id = ?');
  const journal = d.prepare('INSERT OR REPLACE INTO id_rotation_journal (old_id, new_id) VALUES (?, ?)');

  // Only pairs the transaction actually applied. Reporting the CANDIDATE list
  // would hand the controller a manifest entry for a row that never received
  // anything (and whose old row the prune is about to delete), and tell the
  // operator we re-linked a track we didn't.
  const applied: Array<[string, string]> = [];

  const run = d.transaction((work: Array<[string, string]>) => {
    applied.length = 0;
    for (const [old, neu] of work) {
      const oldRow = getRow.get(old) as Row | undefined;
      const newRow = getRow.get(neu) as Row | undefined;
      // The walk upserted every live id before we run, so a missing new row
      // means something re-shaped the table mid-sync — leave the pair to the
      // prune rather than resurrect the old id.
      if (!oldRow || !newRow) continue;

      // sqlite-vec vec0 tables support neither INSERT OR REPLACE nor a pk
      // UPDATE — move the raw embedding buffer with delete + insert, the same
      // pattern upsertTrackVector uses. Done BEFORE the carry because
      // text_vector_dirty follows whichever text vector the new row ends up
      // holding.
      let movedTextVector = false;
      for (const [get, put, del, isText] of [
        [getVec, putVec, delVec, true] as const,
        [getAudioVec, putAudioVec, delAudioVec, false] as const,
      ]) {
        const oldVec = get.get(old) as { embedding: Buffer } | undefined;
        if (oldVec && !get.get(neu)) {
          put.run(neu, oldVec.embedding);
          if (isText) movedTextVector = true;
        }
        del.run(old);
      }

      const merged = mergeRow(plan, oldRow, newRow, movedTextVector);
      const oldStamp = stamp.get(old);
      const newStamp = stamp.get(neu);
      if (decided.get(neu, newStamp) || decided.get(old, oldStamp)) {
        const chosen = decided.get(neu, newStamp) ? newRow : oldRow;
        for (const key of ['bpm', 'track_bpm', 'track_bpm_estimate', 'head_bpm', 'tail_bpm']) merged[key] = chosen[key];
      }
      carry.run(...cols.map((c) => merged[c] ?? null), neu);

      moveReview.run(neu, newStamp, old, oldStamp);
      moveEvidence.run(neu, newStamp, old, oldStamp);
      moveUpgrade.run(neu, newStamp, neu, newStamp, old, oldStamp);
      dropUpgrade.run(old);
      movePlays.run(neu, old);
      moveLyricOffset.run(neu, old);
      dropLyricOffset.run(old);
      moveExternalLyrics.run(neu, old);
      dropExternalLyrics.run(old);
      // A grid carried with an adopted ID still needs a complete source match.
      // A cue row under an id with no grid is stale; cleared first so the
      // grid's cues can take its place (a cascade would otherwise collide).
      if (!hasGrid.get(neu)) dropCues?.run(neu);
      const gridMoved = moveBeatGrid.run(neu, old).changes > 0;
      // The cues go where the grid went (a cascade already moved them).
      if (gridMoved) moveCues?.run(neu, old);
      // If the new ID already had a grid, it wins; don't leave the old one
      // orphaned when the old track row is removed. Its cues described the
      // losing grid and go with it.
      dropBeatGrid.run(old);
      dropCues?.run(old);
      journal.run(old, neu);
      delTrack.run(old);
      // Facet rows follow the merged columns: carry the old id's rows where the
      // new id has none, then re-derive from what the carry left on the row.
      moveFacetRows(old, neu);
      syncTrackFacets(neu);
      applied.push([old, neu]);
    }
    if (applied.length) touchGenreInputs(d);
  });
  run(pairs);

  return { adopted: applied.length, map: new Map(applied) };
}
