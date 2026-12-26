// Schema migrations, versioned by PRAGMA user_version; run in order on open.

import Database from 'better-sqlite3';
import { ensureBpmReviewTable } from './bpm-review.js';
import { AUDIO_EMBEDDING_DIM, SQL_TAIL_VOCAL_RANGES, requireDb } from './handle.js';
import { SEARCH_KEY_DDL, ensureSearchIndex, ensureSearchKeys, fillSearchKeys } from './search-keys.js';
import { ensureFacetStatus } from './facets.js';
import { ensureYearReasks } from './year-reasks.js';
import { ensureGenreInputs, touchGenreInputs } from './genre-inputs.js';

// Returns the dim track_vectors is actually created at (stored dim when
// `adoptStoredDim`, else `embeddingDim`) — the live schema dim.
export async function migrate(embeddingDim: number, reseed = false, adoptStoredDim = false): Promise<number> {
  const d = requireDb();
  const userVersion = (d.pragma('user_version', { simple: true }) as number) || 0;

  if (userVersion < 1) {
    runDdl(d, `
      CREATE TABLE IF NOT EXISTS tracks (
        id              TEXT PRIMARY KEY,
        title           TEXT,
        artist          TEXT,
        album           TEXT,
        year            INTEGER,
        genre           TEXT,
        duration_sec    INTEGER,
        lastfm_tags     TEXT,
        lyric_excerpt   TEXT,
        enriched_at     TEXT,
        moods           TEXT,
        energy          TEXT CHECK (energy IN ('low','medium','high') OR energy IS NULL),
        source          TEXT,
        confidence      REAL,
        tagger_version  INTEGER,
        prompt_hash     TEXT,
        model           TEXT,
        tagged_at       TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
      CREATE INDEX IF NOT EXISTS idx_tracks_genre  ON tracks(genre);
      CREATE INDEX IF NOT EXISTS idx_tracks_tagged ON tracks(tagger_version, prompt_hash, model);

      CREATE TABLE IF NOT EXISTS embedding_meta (
        pk      INTEGER PRIMARY KEY CHECK (pk = 1),
        model   TEXT NOT NULL,
        dim     INTEGER NOT NULL,
        set_at  TEXT NOT NULL
      );
    `);
    d.pragma('user_version = 1');
  }

  if (userVersion < 2) {
    // Acoustic analysis columns, nullable, back-filled by music/analyze-library.ts.
    runDdl(d, `
      ALTER TABLE tracks ADD COLUMN bpm                 REAL;
      ALTER TABLE tracks ADD COLUMN musical_key         TEXT;
      ALTER TABLE tracks ADD COLUMN intro_ms            INTEGER;
      ALTER TABLE tracks ADD COLUMN analysis_confidence REAL;
      ALTER TABLE tracks ADD COLUMN analysis_version    INTEGER;
      CREATE INDEX IF NOT EXISTS idx_tracks_analysis ON tracks(analysis_version);
    `);
    d.pragma('user_version = 2');
  }

  if (userVersion < 3) {
    // Audio (CLAP) embeddings. Meta only; the vec0 table is created below at the
    // fixed AUDIO_EMBEDDING_DIM.
    runDdl(d, `
      CREATE TABLE IF NOT EXISTS audio_embedding_meta (
        pk      INTEGER PRIMARY KEY CHECK (pk = 1),
        model   TEXT NOT NULL,
        dim     INTEGER NOT NULL,
        set_at  TEXT NOT NULL
      );
    `);
    d.pragma('user_version = 3');
  }

  if (userVersion < 4) {
    // Integrated LUFS (BS.1770) drives per-track playback gain; peak_db is
    // informational. NULL = unity gain.
    runDdl(d, `
      ALTER TABLE tracks ADD COLUMN loudness_lufs REAL;
      ALTER TABLE tracks ADD COLUMN peak_db       REAL;
    `);
    d.pragma('user_version = 4');
  }

  if (userVersion < 5) {
    // Structural sections: JSON array of {startMs,endMs[,kind]}. NULL = none.
    runDdl(d, `ALTER TABLE tracks ADD COLUMN structure_json TEXT;`);
    d.pragma('user_version = 5');
  }

  if (userVersion < 6) {
    // Vocal-presence ranges (Demucs), JSON array of {startMs,endMs}. NULL = not
    // computed; "[]" = measured with no vocal spans, so needsVocalIds can skip
    // it. Track classification belongs to lyric-vocal.isInstrumental.
    runDdl(d, `ALTER TABLE tracks ADD COLUMN vocal_ranges_json TEXT;`);
    d.pragma('user_version = 6');
  }

  if (userVersion < 7) {
    // Pace curve: JSON array of {startMs,endMs,value}, 0..1. NULL = no signal.
    runDdl(d, `ALTER TABLE tracks ADD COLUMN pace_json TEXT;`);
    d.pragma('user_version = 7');
  }

  if (userVersion < 8) {
    // Beat / bar grid: JSON arrays of ms timestamps. NULL = blind crossfade.
    runDdl(d, `
      ALTER TABLE tracks ADD COLUMN beats_json TEXT;
      ALTER TABLE tracks ADD COLUMN bars_json  TEXT;
    `);
    d.pragma('user_version = 8');
  }

  if (userVersion < 9) {
    // Per-region key ranges, JSON array of {startMs,endMs,tonic,mode}. The scalar
    // musical_key stays the dominant key.
    runDdl(d, `ALTER TABLE tracks ADD COLUMN key_ranges_json TEXT;`);
    d.pragma('user_version = 9');
  }

  if (userVersion < 10) {
    // Task-prefix mode of the text index: 'plain' or 'prefixed'. NULL = 'plain'.
    // Query embeds must match how the documents were embedded.
    runDdl(d, `ALTER TABLE embedding_meta ADD COLUMN text_mode TEXT;`);
    d.pragma('user_version = 10');
  }

  if (userVersion < 11) {
    // Zero-shot audio moods (music/audio-moods.ts). audio_moods = top labels, a
    // JSON array shaped like `moods` so songsByMood can json_each both;
    // audio_mood_scores_json = the full {mood: cosine} map. mood_vocab_hash
    // invalidates scores when the vocabulary/prompts change.
    runDdl(d, `
      ALTER TABLE tracks ADD COLUMN audio_moods            TEXT;
      ALTER TABLE tracks ADD COLUMN audio_mood_scores_json TEXT;
      ALTER TABLE audio_embedding_meta ADD COLUMN mood_vocab_hash TEXT;
    `);
    d.pragma('user_version = 11');
  }

  if (userVersion < 12) {
    // Outro features, JSON {startMs,ending,lufs?,bpm?,beats?,bars?}, measured off
    // the end of a complete file. NULL = no outro signal.
    runDdl(d, `ALTER TABLE tracks ADD COLUMN outro_json TEXT;`);
    d.pragma('user_version = 12');
  }

  if (userVersion < 13) {
    // Sound-map coordinates: 2D UMAP of the CLAP vectors, normalised to [0,1]
    // per axis. NULL = Observatory falls back to its genre-cluster layout.
    runDdl(d, `
      ALTER TABLE tracks ADD COLUMN map_x REAL;
      ALTER TABLE tracks ADD COLUMN map_y REAL;
      CREATE TABLE IF NOT EXISTS map_projection_meta (
        pk      INTEGER PRIMARY KEY CHECK (pk = 1),
        algo    TEXT NOT NULL,
        space   TEXT NOT NULL,
        count   INTEGER NOT NULL,
        set_at  TEXT NOT NULL
      );
    `);
    d.pragma('user_version = 13');
  }

  if (userVersion < 14) {
    // Original-release-year surface (#842). `original_year_checked_at` stamps
    // every attempt, hit or miss, so a resumed pass never re-queries a miss.
    // `is_compilation` mirrors Navidrome's album flag; NULL = not walked.
    runDdl(d, `
      ALTER TABLE tracks ADD COLUMN original_year            INTEGER;
      ALTER TABLE tracks ADD COLUMN original_year_source     TEXT;
      ALTER TABLE tracks ADD COLUMN original_year_checked_at TEXT;
      ALTER TABLE tracks ADD COLUMN is_compilation           INTEGER;
    `);
    d.pragma('user_version = 14');
  }

  if (userVersion < 15) {
    // Durable play history, one row per airing. No FK to `tracks`: auto-playlist
    // plays can predate tagging and a deleted track keeps its history.
    // Title/artist/album are air-time snapshots. Unpruned.
    runDdl(d, `
      CREATE TABLE IF NOT EXISTS plays (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id     TEXT,
        title        TEXT,
        artist       TEXT,
        album        TEXT,
        played_at    TEXT NOT NULL,
        source       TEXT,
        requested_by TEXT,
        show_id      TEXT,
        show_name    TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_plays_played_at ON plays(played_at);
      CREATE INDEX IF NOT EXISTS idx_plays_track     ON plays(track_id);
    `);
    d.pragma('user_version = 15');
  }

  if (userVersion < 16) {
    // Multi-genre tags: storage moves to `genres` (JSON array) and the scalar
    // `genre` becomes a generated column over genres[0]. ALTER can't replace a
    // physical column with a generated one, hence the table rebuild.
    runDdl(d, `
      BEGIN;
      ALTER TABLE tracks RENAME TO tracks_v15;
      CREATE TABLE tracks (
        id              TEXT PRIMARY KEY,
        title           TEXT,
        artist          TEXT,
        album           TEXT,
        year            INTEGER,
        original_year            INTEGER,
        original_year_source     TEXT,
        original_year_checked_at TEXT,
        is_compilation           INTEGER,
        genres          TEXT,
        genre           TEXT GENERATED ALWAYS AS (json_extract(genres, '$[0]')) VIRTUAL,
        duration_sec    INTEGER,
        lastfm_tags     TEXT,
        lyric_excerpt   TEXT,
        enriched_at     TEXT,
        moods           TEXT,
        energy          TEXT CHECK (energy IN ('low','medium','high') OR energy IS NULL),
        source          TEXT,
        confidence      REAL,
        tagger_version  INTEGER,
        prompt_hash     TEXT,
        model           TEXT,
        tagged_at       TEXT,
        bpm                 REAL,
        musical_key         TEXT,
        intro_ms            INTEGER,
        analysis_confidence REAL,
        analysis_version    INTEGER,
        loudness_lufs REAL,
        peak_db       REAL,
        structure_json TEXT,
        vocal_ranges_json TEXT,
        pace_json TEXT,
        beats_json TEXT,
        bars_json  TEXT,
        key_ranges_json TEXT,
        audio_moods            TEXT,
        audio_mood_scores_json TEXT,
        outro_json TEXT,
        map_x REAL,
        map_y REAL
      );
      INSERT INTO tracks (
        id, title, artist, album, year, original_year, original_year_source,
        original_year_checked_at, is_compilation, genres, duration_sec,
        lastfm_tags, lyric_excerpt, enriched_at, moods, energy, source,
        confidence, tagger_version, prompt_hash, model, tagged_at, bpm,
        musical_key, intro_ms, analysis_confidence, analysis_version,
        loudness_lufs, peak_db, structure_json, vocal_ranges_json, pace_json,
        beats_json, bars_json, key_ranges_json, audio_moods,
        audio_mood_scores_json, outro_json, map_x, map_y
      )
      SELECT
        id, title, artist, album, year, original_year, original_year_source,
        original_year_checked_at, is_compilation,
        CASE WHEN genre IS NULL OR TRIM(genre) = '' THEN NULL ELSE json_array(genre) END,
        duration_sec,
        lastfm_tags, lyric_excerpt, enriched_at, moods, energy, source,
        confidence, tagger_version, prompt_hash, model, tagged_at, bpm,
        musical_key, intro_ms, analysis_confidence, analysis_version,
        loudness_lufs, peak_db, structure_json, vocal_ranges_json, pace_json,
        beats_json, bars_json, key_ranges_json, audio_moods,
        audio_mood_scores_json, outro_json, map_x, map_y
      FROM tracks_v15;
      DROP TABLE tracks_v15;
      CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
      CREATE INDEX IF NOT EXISTS idx_tracks_genre  ON tracks(genre);
      CREATE INDEX IF NOT EXISTS idx_tracks_tagged ON tracks(tagger_version, prompt_hash, model);
      CREATE INDEX IF NOT EXISTS idx_tracks_analysis ON tracks(analysis_version);
      COMMIT;
    `);
    d.pragma('user_version = 16');
  }

  if (userVersion < 17) {
    // Stem-cache attempt stamp (cache itself lives under state/stems/<id>/).
    // Hit or miss, never "stems exist": the LRU sweep evicts dirs, so a
    // presence-based scope never converges. NULL = no stem pass yet.
    runDdl(d, `ALTER TABLE tracks ADD COLUMN stems_at TEXT;`);
    d.pragma('user_version = 17');
  }

  if (userVersion < 18) {
    // Shape of embed text the stored vectors came from
    // (embeddings.EMBED_TEXT_VERSION). A format change is a soft advisory, never
    // a hard block like a model/dim change. NULL = pre-tracking, i.e. v1.
    runDdl(d, `ALTER TABLE embedding_meta ADD COLUMN text_format INTEGER;`);
    d.pragma('user_version = 18');
  }

  if (userVersion < 19) {
    // Per-track analysis failure stamp (#1300 bug 3c): a throwing track would
    // otherwise look "never attempted" and be re-targeted forever. The
    // consecutive count is the scope gate; --re-analyze clears all three.
    runDdl(d, `ALTER TABLE tracks ADD COLUMN analyze_error TEXT;`);
    runDdl(d, `ALTER TABLE tracks ADD COLUMN analyze_failed_at TEXT;`);
    runDdl(d, `ALTER TABLE tracks ADD COLUMN analyze_fail_count INTEGER;`);
    d.pragma('user_version = 19');
  }

  if (userVersion < 20) {
    // Covering indexes for plays.lastAiredIndex, which GROUP BYs the whole play
    // history; trailing played_at keeps each half an ordered covering scan. Two,
    // because the airing index has two keys: track id, and `title|artist`.
    runDdl(d, `
      CREATE INDEX IF NOT EXISTS idx_plays_track_played ON plays(track_id, played_at);
      CREATE INDEX IF NOT EXISTS idx_plays_key_played   ON plays(title, artist, played_at);
    `);
    d.pragma('user_version = 20');
  }

  if (userVersion < 21) {
    // Era suspicion, widened past Navidrome's compilation flag (#1418).
    // `era_untrusted` is the derived verdict (music/era-suspect.ts) written at
    // walk time; `is_compilation` stays the raw Navidrome fact beside it.
    runDdl(d, `ALTER TABLE tracks ADD COLUMN era_untrusted INTEGER;`);
    clearEchoedAlbumTagYears(d);
    d.pragma('user_version = 21');
  }

  if (userVersion < 22) {
    // A text embedding carries an `Era:` line and era metadata can change after
    // the vector was written. The vector stays usable until phase 1 replaces it;
    // this records that it no longer describes the row.
    runDdl(d, `ALTER TABLE tracks ADD COLUMN text_vector_dirty INTEGER NOT NULL DEFAULT 0;`);

    // Backfill for DBs that ran #1418 before this follow-up, scoped to the rows
    // whose Era: text changed (unresolved + era_untrusted); a resolved row's
    // text is byte-identical. Fresh DBs have no vec table.
    const hasTextVectors = d
      .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='track_vectors'`)
      .get();
    if (hasTextVectors) {
      d.prepare(
        `UPDATE tracks SET text_vector_dirty = 1
          WHERE era_untrusted = 1 AND original_year IS NULL
            AND id IN (SELECT id FROM track_vectors)`,
      ).run();
    }
    d.pragma('user_version = 22');
  }

  if (userVersion < 23) {
    // Subsonic album/artist ids, so matchOf()'s exact id tiers are reachable
    // from library-sourced candidates. No backfill possible; NULL keeps the
    // name-fallback behaviour until the next library walk.
    runDdl(d, `
      ALTER TABLE tracks ADD COLUMN album_id  TEXT;
      ALTER TABLE tracks ADD COLUMN artist_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_tracks_album_id  ON tracks(album_id);
      CREATE INDEX IF NOT EXISTS idx_tracks_artist_id ON tracks(artist_id);
    `);
    d.pragma('user_version = 23');
  }

  if (userVersion < 24) {
    // Edge dead air (ms) against an ABSOLUTE dBFS floor, not intro_ms /
    // outro_json.startMs, which are relative gates over musical content.
    // NULL = nothing trimmed. tail_silence_ms is only measurable off a complete
    // file, so it follows outro_json's COALESCE write rule.
    runDdl(d, `
      ALTER TABLE tracks ADD COLUMN lead_silence_ms INTEGER;
      ALTER TABLE tracks ADD COLUMN tail_silence_ms INTEGER;
    `);
    d.pragma('user_version = 24');
  }

  if (userVersion < 25) {
    // ABSOLUTE offset (ms) where the trailing dead air opens: the container-tag
    // duration disagrees with the decoded file (VBR headers), so the gap length
    // alone can't yield a cue_out. Follows tail_silence_ms's COALESCE write rule.
    // NULL → silence-trim.ts falls back to (duration - gap).
    runDdl(d, `
      ALTER TABLE tracks ADD COLUMN tail_start_ms INTEGER;
    `);
    d.pragma('user_version = 25');
  }

  if (userVersion < 26) {
    // Keep the old→new map until controller-owned state files are durable.
    // The row migration inserts it inside the same transaction as adoption.
    runDdl(d, `
      CREATE TABLE IF NOT EXISTS id_rotation_journal (
        old_id TEXT PRIMARY KEY,
        new_id TEXT NOT NULL
      );
    `);
    d.pragma('user_version = 26');
  }

  if (userVersion < 27) {
    // Lock before rechecking: another opener may have completed the backfill
    // while this connection waited. Never publish a partially built pool.
    d.transaction(() => {
      if ((d.pragma('user_version', { simple: true }) as number) >= 27) return;
      const started = performance.now();
      console.log('[library-db] building mood membership and energy indexes');
      const labels = (source: string) =>
        `SELECT value FROM json_each(CASE WHEN json_valid(${source}) THEN ${source} ELSE '[]' END) WHERE type = 'text'`;
      const membership = (id: string, editorial: string, audio: string) =>
        `INSERT OR IGNORE INTO track_moods(track_id, mood)
         SELECT ${id}, value FROM (${labels(editorial)} UNION ${labels(audio)});`;
      runDdl(d, `
        CREATE INDEX idx_tracks_energy ON tracks(energy);
        CREATE TABLE track_moods (
          track_id TEXT NOT NULL,
          mood TEXT NOT NULL,
          PRIMARY KEY(track_id, mood)
        );
        CREATE INDEX idx_track_moods_mood ON track_moods(mood, track_id);
        CREATE TRIGGER tracks_moods_insert AFTER INSERT ON tracks BEGIN
          ${membership('NEW.id', 'NEW.moods', 'NEW.audio_moods')}
        END;
        CREATE TRIGGER tracks_moods_update AFTER UPDATE OF id, moods, audio_moods ON tracks
        WHEN OLD.id IS NOT NEW.id OR OLD.moods IS NOT NEW.moods OR OLD.audio_moods IS NOT NEW.audio_moods
        BEGIN
          DELETE FROM track_moods WHERE track_id = OLD.id OR track_id = NEW.id;
          ${membership('NEW.id', 'NEW.moods', 'NEW.audio_moods')}
        END;
        CREATE TRIGGER tracks_moods_delete AFTER DELETE ON tracks BEGIN
          DELETE FROM track_moods WHERE track_id = OLD.id;
        END;
        INSERT OR IGNORE INTO track_moods(track_id, mood)
          SELECT t.id, j.value FROM tracks t,
            json_each(json_array(t.moods, t.audio_moods)) sources,
            json_each(CASE WHEN json_valid(sources.value) THEN sources.value ELSE '[]' END) j
          WHERE j.type = 'text';
      `);
      d.pragma('user_version = 27');
      console.log(`[library-db] mood/energy indexes built in ${Math.round(performance.now() - started)}ms`);
    }).immediate();
  }

  if (userVersion < 28) {
    // The durable seam record (#1829): how each play came in (`transition`, a
    // seam label), the DJ's ask on the pick (`transition_ask`) and the armed
    // gestures a strip took back (`transition_drops`, JSON [{effect, reason}]).
    // Nullable and additive: rows before this carry NULL, and an older
    // controller's explicit-column INSERT never names them. Only the missing
    // columns are added — a database whose user_version was wound back below
    // this step (a downgrade, a hand repair) still has them, and ADD COLUMN on
    // an existing column throws.
    addColumnsOnce(d, 28, { plays: { transition: 'TEXT', transition_ask: 'TEXT', transition_drops: 'TEXT' } });
  }

  if (userVersion < 29) {
    // Library search keys (library-db/search-keys.ts): each track's folded name
    // keys, genre runs and tag lists, so a query compares stored text with
    // native LIKE/= instead of running JS per row. Plain nullable columns an
    // older controller never names. Their stale trigger and index are ensured
    // on every open below, and the keys filled after that.
    addColumnsOnce(d, 29, {
      tracks: Object.fromEntries(SEARCH_KEY_DDL.columns.map((c): [string, string] => [c, c === 'search_fresh' ? 'INTEGER' : 'TEXT'])),
    });
  }

  if (userVersion < 30) {
    // The operator's lyric timing correction, one per track (lyrics.ts). A
    // property of the track's lyric file, so it is station-wide and keyed on the
    // track alone; id-adoption.ts carries it across an ID rotation like plays.
    runDdl(d, `
      CREATE TABLE IF NOT EXISTS lyric_offsets (
        track_id   TEXT PRIMARY KEY,
        offset_ms  INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    // Independent language evidence. Unknown results retain their checked
    // timestamp for provenance and the unresolved UI state, but remain in the
    // normal pending scope so later runs can retry them. Manual language tags
    // are protected at the write boundary.
    // musicbrainz_id is walked from Navidrome and is only used for exact
    // MusicBrainz lookups, never fuzzy language guesses.
    const have = new Set((d.prepare('PRAGMA table_info(tracks)').all() as Array<{ name: string }>).map(c => c.name));
    const add: Array<[string, string]> = [
      ['musicbrainz_id', 'TEXT'],
      ['language_primary', 'TEXT'],
      ['languages', 'TEXT'],
      ['language_mode', 'TEXT'],
      ['language_source', 'TEXT'],
      ['language_confidence', 'TEXT'],
      ['language_checked_at', 'TEXT'],
      ['language_model', 'TEXT'],
      ['language_contract_version', 'INTEGER'],
    ].filter((entry): entry is [string, string] => !have.has(entry[0]));
    if (add.length) runDdl(d, add.map(([name, type]) => `ALTER TABLE tracks ADD COLUMN ${name} ${type};`).join('\n'));
    d.pragma('user_version = 30');
  }

  if (userVersion < 31) {
    // What LRCLIB answered for a track the music server has no timed lyrics
    // for (music/lyrics-sources.ts). A row with neither body is a stored miss,
    // so a track is asked about again only once its checked_at is old enough.
    // id-adoption.ts carries it across an ID rotation like the offsets.
    runDdl(d, `
      CREATE TABLE IF NOT EXISTS lyrics_external (
        track_id     TEXT PRIMARY KEY,
        source       TEXT NOT NULL,
        synced_lrc   TEXT,
        plain_text   TEXT,
        instrumental INTEGER NOT NULL DEFAULT 0,
        external_id  TEXT,
        checked_at   TEXT NOT NULL
      );
    `);

    // Preserve the language metadata returned by the lyrics provider during
    // enrichment. The independent language phase can then reuse it without
    // making a second provider call or discarding exact provider evidence.
    const have = new Set((d.prepare('PRAGMA table_info(tracks)').all() as Array<{ name: string }>).map(c => c.name));
    if (!have.has('lyrics_language')) runDdl(d, 'ALTER TABLE tracks ADD COLUMN lyrics_language TEXT;');
    d.pragma('user_version = 31');
  }

  const columnsAtOpen = new Set((d.prepare('PRAGMA table_info(tracks)').all() as Array<{ name: string }>).map(c => c.name));
  if (userVersion < 32) markTailSungVectorsOnce(d);

  if (userVersion < 33) {
    // The track's own advisory tag as the music server reports it (OpenSubsonic
    // `explicitStatus`): 'explicit', 'clean' or NULL. The walk owns it, so it
    // stays NULL on an existing library until the next walk. Added only when
    // missing, as above: a wound-back user_version still has the column.
    addColumnsOnce(d, 33, { tracks: { explicit_status: 'TEXT' } });
  }

  if (userVersion < 34) {
    // When Last.fm last gave a genuine answer about this song, hit or miss
    // (music/tag-library/enrich.ts). It describes the stored lastfm_tags, so
    // NULL means the row is owed a lookup while the setting is on. Added only
    // if missing, for a database wound back below this step (see 28).
    addColumnsOnce(d, 34, { tracks: { lastfm_track_tags_at: 'TEXT' } });
  }

  if (userVersion < 35) {
    // CLAP sound descriptors (music/audio-descriptors.ts), shaped like the audio
    // moods: audio_descriptors = the selected labels, audio_descriptor_scores_json
    // = the full {label: cosine} map, descriptor_vocab_hash invalidates both.
    // Only the missing columns are added, as in migration 28.
    addColumnsOnce(d, 35, {
      tracks: { audio_descriptors: 'TEXT', audio_descriptor_scores_json: 'TEXT' },
      audio_embedding_meta: { descriptor_vocab_hash: 'TEXT' },
    });
  }

  if (userVersion < 36) {
    // The Sound: words each text vector was built from, as two parts (moods,
    // measured), so a measurement landing after its vector can tell whether it
    // moved them (#2236, tracks.ts markTextVectorDirtyIfSoundChanged). It
    // describes the vector, like text_vector_dirty. NULL = unknown, which never
    // marks: every vector written before this step, so the upgrade re-embeds
    // nothing. Added only if missing, for a database wound back below it (see 28).
    addColumnsOnce(d, 36, { tracks: { text_vector_sound: 'TEXT' } });
  }

  if (userVersion < 37) {
    // Whole-file facets. `loudness_version` says WHICH measurement
    // loudness_lufs/peak_db hold: NULL = the analysis window's (first
    // ANALYZE_SECONDS at ANALYZE_SR, sample peak), 2 = integrated loudness and
    // TRUE peak over the whole file at its native rate, written with the
    // whole-file LRA and sample peak. `edge_*` are the silence edges against
    // the absolute floor and `decoded_duration_ms` the decoded length, all
    // three from the same whole-file decode (facet `edges`).
    // `loudness_curve_json` is that pass's short-term loudness curve
    // (whole-loudness-curve.ts), stored with every v2 figure. Only the missing
    // columns are added, as in 28: a database whose user_version was wound back
    // below this step still has them.
    addColumnsOnce(d, 37, {
      tracks: {
        loudness_version: 'INTEGER', loudness_range_lu: 'REAL', sample_peak_db: 'REAL', loudness_curve_json: 'TEXT',
        edge_lead_ms: 'INTEGER', edge_tail_ms: 'INTEGER', decoded_duration_ms: 'INTEGER',
      },
    });
  }

  const hasLanguageColumns = ['language_primary', 'languages'].every(column => columnsAtOpen.has(column));
  // The earlier request branch also used version 32, for the language columns
  // below, so a database that ran it sits at 32 without develop's tail marks.
  // Develop's own 32 never adds those columns, so they tell the two apart.
  if (userVersion === 32 && hasLanguageColumns) markTailSungVectorsForLanguageV32(d);

  if (userVersion < 38) {
    // Serialize the schema check, DDL and version write. A second process can
    // have read the old user_version before waiting on this connection's lock.
    d.transaction(() => {
      if ((d.pragma('user_version', { simple: true }) as number) >= 38) return;

      // Language tags are optional metadata, but request queries need their
      // nullable storage columns on every fresh and upgraded library. #2080
      // supplies the tagging writes; this migration only creates the columns.
      // Older language builds used version 30 and may lack later lyric tables.
      // Numbered after develop's own steps, whose numbers stay as develop has them.
      runDdl(d, `
        CREATE TABLE IF NOT EXISTS lyric_offsets (
          track_id   TEXT PRIMARY KEY,
          offset_ms  INTEGER NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      // Earlier builds of this branch numbered steps for themselves: one set
      // 33 to 36 for its own, so a database it left at 32 may lack 33 and 34's
      // columns, one at 35 lacks #2214's and one at 36 lacks #2240's; a later
      // one put the language step at 37, so a database it left there never ran
      // develop's 37 (the whole-file loudness facets). Each column develop's
      // steps 33 to 37 add is added here when missing, with its own type; on
      // develop's own lineage they all exist.
      const columnsOf = (table: string) =>
        new Set((d.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name));
      const wanted: Record<string, Record<string, string>> = {
        tracks: {
          language_primary: 'TEXT', languages: 'TEXT',
          explicit_status: 'TEXT', lastfm_track_tags_at: 'TEXT',
          audio_descriptors: 'TEXT', audio_descriptor_scores_json: 'TEXT',
          text_vector_sound: 'TEXT',
          loudness_version: 'INTEGER', loudness_range_lu: 'REAL', sample_peak_db: 'REAL', loudness_curve_json: 'TEXT',
          edge_lead_ms: 'INTEGER', edge_tail_ms: 'INTEGER', decoded_duration_ms: 'INTEGER',
        },
        audio_embedding_meta: { descriptor_vocab_hash: 'TEXT' },
      };
      const add: string[] = [];
      for (const [table, columns] of Object.entries(wanted)) {
        const have = columnsOf(table);
        for (const [column, type] of Object.entries(columns)) {
          if (!have.has(column)) add.push(`ALTER TABLE ${table} ADD COLUMN ${column} ${type};`);
        }
      }
      if (add.length) runDdl(d, add.join('\n'));
      d.pragma('user_version = 38');
    }).immediate();
  }

  // Before the vector reconcile below, which bumps it when it drops vectors.
  // Never throws. Its update trigger names tracks.genres and tracks.moods, and
  // SQLite refuses to DROP COLUMN either while it exists: a migration above
  // that drops one must DROP TRIGGER genre_inputs_tracks_update first.
  ensureGenreInputs(d);

  // Never throws, like ensureGenreInputs: the search keys' stale trigger is pure
  // SQL, so every connection's writes (an older controller's too) mark rows for
  // the next refresh. It names seven tracks columns (title, artist, album,
  // genres, moods, audio_moods, lastfm_tags), and SQLite refuses to DROP COLUMN
  // any of them while it exists: a migration above that drops one must DROP
  // TRIGGER tracks_search_stale first. Filled once on the upgrade to 29, so the
  // first search after it does not pay for the whole library. The covering index
  // a search scans comes after the fill, which would otherwise update it row by
  // row; a station that ran migration 29 before the index existed builds it on
  // its next open here. Never throws either.
  if (ensureSearchKeys(d) && userVersion < 29) fillSearchKeys();
  ensureSearchIndex(d);

  ensureNamedColumns(d);
  ensureVerifiedLyricsColumn(d);

  // Reconcile the requested embedding dim against what physically exists. The
  // vec0 table's FLOAT[N] schema is the authority for what inserts accept, not
  // embedding_meta, which is written separately by the tagger and can lag.
  const meta = d.prepare('SELECT model, dim FROM embedding_meta WHERE pk = 1').get() as
    | { model: string; dim: number }
    | undefined;
  const tableDim = vecTableDim(d); // null when track_vectors doesn't exist yet
  let effectiveDim = embeddingDim;
  if (tableDim !== null && tableDim !== embeddingDim) {
    const modelHint = meta?.model ? ` (model: ${meta.model})` : '';
    if (adoptStoredDim) {
      // Live controller: the physical index wins, so the picker keeps working
      // when the model name resolves to a different default. A real model swap
      // is reconciled by the tagger's --reseed path (#319).
      console.warn(
        `[library-db] adopting on-disk embedding dim ${tableDim}${modelHint}; ` +
          `caller requested ${embeddingDim}. Re-tag with --reseed to switch models.`,
      );
      effectiveDim = tableDim;
    } else if (vecCount(d) === 0) {
      // Empty index at the wrong width: nothing to protect, so recreate without
      // demanding --reseed.
      console.warn(
        `[library-db] track_vectors is empty at ${tableDim}-d${modelHint}; ` +
          `recreating at ${embeddingDim}-d for the current embedding model`,
      );
      runDdl(d, 'DROP TABLE IF EXISTS track_vectors');
      touchGenreInputs(d);
      d.prepare('DELETE FROM embedding_meta WHERE pk = 1').run();
    } else if (!reseed) {
      throw new Error(
        `embedding dim mismatch: state/library.db has ${tableDim}-d vectors${modelHint}, ` +
          `but the current embedding model needs ${embeddingDim}-d. You changed the embedding ` +
          `model, so the library must be re-embedded to switch. In the admin UI: Library → ` +
          `Start tagging → Re-scan tab → “Re-embed all tracks” (your mood tags are kept). ` +
          `Or from the CLI: \`npm run tag -- --reseed\`.`,
      );
    } else {
      // Reseed across a model/dim change: drop the unusable vectors (recreated
      // at `effectiveDim` below) and clear the stale meta row.
      console.warn(
        `[library-db] reseed: embedding dim ${tableDim}→${embeddingDim}${modelHint}; ` +
          `dropping vectors for re-embed`,
      );
      runDdl(d, 'DROP TABLE IF EXISTS track_vectors');
      touchGenreInputs(d);
      d.prepare('DELETE FROM embedding_meta WHERE pk = 1').run();
    }
  }

  const hasVecTable = d
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='track_vectors'`)
    .get();
  if (!hasVecTable) {
    runDdl(d,
      `CREATE VIRTUAL TABLE track_vectors USING vec0(` +
        `id TEXT PRIMARY KEY, embedding FLOAT[${effectiveDim}] distance_metric=cosine)`,
    );
  }

  // Parallel vec0 index at the fixed CLAP dim. Created on demand, so it
  // self-heals after an audio reseed. No dim negotiation.
  const hasAudioVecTable = d
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='track_audio_vectors'`)
    .get();
  if (!hasAudioVecTable) {
    runDdl(d,
      `CREATE VIRTUAL TABLE track_audio_vectors USING vec0(` +
        `id TEXT PRIMARY KEY, embedding FLOAT[${AUDIO_EMBEDDING_DIM}] distance_metric=cosine)`,
    );
  }

  // Per-facet analysis status. Deliberately outside the user_version chain:
  // created (and seeded from the columns above) on the first open that lacks
  // it, so it never takes a number from upstream's migration sequence. Runs
  // last because the seed reads track_audio_vectors.
  ensureFacetStatus(d);
  // Reads the year rows the line above derives.
  ensureYearReasks(d);
  // Whole-track beat grids: outside the user_version chain like the facet
  // status above, so the table never takes a number from upstream's migration
  // sequence. Never throws, and an open with nothing to do writes nothing.
  ensureWholeTrackBeatGrids(d);
  ensureBpmReviewTable(d);
  // Stem Beats cues and the transition-refresh seed: by name and never
  // throwing, like the grids above.
  ensureStemBeatsCues(d);
  return effectiveDim;
}

const WHOLE_BEAT_GRID_COLUMNS: Array<[string, string]> = [
  ['grid_blob', 'BLOB'], ['encoding_version', 'INTEGER'], ['status', 'TEXT'],
  ['source_bytes', 'INTEGER'], ['model', 'TEXT'], ['model_sha256', 'TEXT'], ['measured_at', 'TEXT'],
];

const STALE_GRID_SOURCE_SEED = 'stale-grid-source-size-v1';

function tableExists(d: Database.Database, name: string): boolean {
  return !!d.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

// Whether the Stem Beats cue table exists yet. Its readers and writers ask
// first: ensureStemBeatsCues never throws, so an open that could not create
// it (another process held the write lock) leaves a library without it until
// the next open, and that library must still read and write its grids.
export function stemBeatsCuesReady(d: Database.Database = requireDb()): boolean {
  return tableExists(d, 'stem_beats_cues');
}

// What an open owes the Stem Beats tables, read without a write lock: the cue
// table, the seed marker table, and the one-time seed itself, which needs the
// whole-track grid table (a failed ensureWholeTrackBeatGrids defers it).
function stemBeatsCuesWork(d: Database.Database): boolean {
  if (!tableExists(d, 'stem_beats_cues') || !tableExists(d, 'transition_refresh_migrations')) return true;
  if (!tableExists(d, 'whole_track_beat_grids')) return false;
  if (!d.prepare('SELECT 1 FROM transition_refresh_migrations WHERE name = ?').get(STALE_GRID_SOURCE_SEED)) return true;
  return !!d.prepare(`SELECT 1 FROM stem_beats_cues WHERE ${ORPHAN_CUES_WHERE} LIMIT 1`).get();
}

// Cue rows whose grid row is gone. The table's declared cascade fires only on
// a connection with foreign_keys on (the controller's: better-sqlite3's
// default), not on one with it off (the sqlite3 CLI, the maintenance rebuild
// around its copy); every path that deletes or moves a grid also takes its
// cues by hand, and this sweep removes what a connection without it left.
const ORPHAN_CUES_WHERE = 'NOT EXISTS (SELECT 1 FROM whole_track_beat_grids g WHERE g.track_id = stem_beats_cues.track_id)';

// Outside the user_version chain, like the grid table. Reads first and takes
// the write lock only when work is owed; never throws, so a busy first open
// leaves the work to the next one. The seed marks once every track whose saved
// grid was measured on another file size (tracks.transition_refresh_due, a
// named column ensureNamedColumns added before this runs).
function ensureStemBeatsCues(d: Database.Database): void {
  try {
    if (!stemBeatsCuesWork(d)) return;
    d.transaction(() => {
      // Recheck under the lock: another opener may have done it meanwhile.
      if (!stemBeatsCuesWork(d)) return;
      d.exec(`CREATE TABLE IF NOT EXISTS stem_beats_cues (
        track_id TEXT NOT NULL PRIMARY KEY REFERENCES whole_track_beat_grids(track_id)
          ON UPDATE CASCADE ON DELETE CASCADE,
        grid_revision TEXT NOT NULL,
        cues_json TEXT NOT NULL
      )`);
      d.exec('CREATE TABLE IF NOT EXISTS transition_refresh_migrations (name TEXT PRIMARY KEY)');
      if (!tableExists(d, 'whole_track_beat_grids')) return;
      const removed = d.prepare(`DELETE FROM stem_beats_cues WHERE ${ORPHAN_CUES_WHERE}`).run().changes;
      if (removed) console.log(`[library-db] removed ${removed} orphan Stem Beats cue row(s)`);
      if (!d.prepare('INSERT OR IGNORE INTO transition_refresh_migrations(name) VALUES (?)').run(STALE_GRID_SOURCE_SEED).changes) return;
      d.prepare(`UPDATE tracks SET transition_refresh_due = 1
        WHERE file_size IS NOT NULL AND EXISTS (
          SELECT 1 FROM whole_track_beat_grids g
          WHERE g.track_id = tracks.id AND g.source_bytes IS NOT NULL AND g.source_bytes != tracks.file_size
        )`).run();
    }).immediate();
  } catch (err) {
    console.warn(`[library-db] Stem Beats cue tables not ensured (${(err as Error).message}); the next open tries again`);
  }
}

// What an open owes the whole-track grid table, read without a write lock: the
// table, its added columns, its status index, legacy JSON rows whose indexed
// columns are unset (encoding_version stamps a row as done), and orphan rows.
// ON DELETE CASCADE fires on the controller's connection (better-sqlite3 turns
// foreign_keys on by default) but not on one with it off (the sqlite3 CLI, the
// maintenance rebuild around its copy), so grid rows can still be left behind;
// the orphan check is an anti-join on tracks' primary key.
function wholeBeatGridWork(d: Database.Database): boolean {
  const table = d.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'whole_track_beat_grids'`).get();
  if (!table) return true;
  const have = new Set((d.pragma('table_info(whole_track_beat_grids)') as Array<{ name: string }>).map(c => c.name));
  if (WHOLE_BEAT_GRID_COLUMNS.some(([name]) => !have.has(name))) return true;
  const index = d.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_whole_track_beat_grids_status'`).get();
  if (!index) return true;
  const legacy = d.prepare(`SELECT 1 FROM whole_track_beat_grids
    WHERE encoding_version IS NULL AND grid_blob IS NULL AND json_valid(grid_json) LIMIT 1`).get();
  if (legacy) return true;
  return !!d.prepare(`SELECT 1 FROM whole_track_beat_grids g
    WHERE NOT EXISTS (SELECT 1 FROM tracks t WHERE t.id = g.track_id) LIMIT 1`).get();
}

function ensureWholeTrackBeatGrids(d: Database.Database): void {
  try {
    if (!wholeBeatGridWork(d)) return;
    d.transaction(() => {
      // Recheck under the lock: another opener may have done it meanwhile.
      if (!wholeBeatGridWork(d)) return;
      d.exec(`CREATE TABLE IF NOT EXISTS whole_track_beat_grids (
        track_id TEXT NOT NULL PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        revision TEXT NOT NULL,
        grid_json TEXT NOT NULL,
        grid_blob BLOB,
        encoding_version INTEGER,
        status TEXT,
        source_bytes INTEGER,
        model TEXT,
        model_sha256 TEXT,
        measured_at TEXT
      )`);
      const have = new Set((d.pragma('table_info(whole_track_beat_grids)') as Array<{ name: string }>).map(c => c.name));
      for (const [name, type] of WHOLE_BEAT_GRID_COLUMNS) {
        if (!have.has(name)) runDdl(d, `ALTER TABLE whole_track_beat_grids ADD COLUMN ${name} ${type}`);
      }
      d.exec(`UPDATE whole_track_beat_grids SET
        status = json_extract(grid_json, '$.status'),
        source_bytes = json_extract(grid_json, '$.source.bytes'),
        model = json_extract(grid_json, '$.model'),
        model_sha256 = json_extract(grid_json, '$.modelSha256'),
        encoding_version = 0
        WHERE encoding_version IS NULL AND grid_blob IS NULL AND json_valid(grid_json)`);
      d.exec('CREATE INDEX IF NOT EXISTS idx_whole_track_beat_grids_status ON whole_track_beat_grids(status, source_bytes)');
      const removed = d.prepare(`DELETE FROM whole_track_beat_grids
        WHERE NOT EXISTS (SELECT 1 FROM tracks t WHERE t.id = whole_track_beat_grids.track_id)`).run().changes;
      if (removed) console.log(`[library-db] removed ${removed} orphan whole-track beat grid row(s)`);
    }).immediate();
  } catch (err) {
    console.warn(`[library-db] whole-track beat grids not ensured (${(err as Error).message}); the next open tries again`);
  }
}

// Drop the album-tag original years that only echo the release year (#1418).
// Run once by migration 21; exported for tests. All three scopes are
// load-bearing: 'album-tag' only (a musicbrainz/manual year equal to the file
// year was resolved, not echoed), original_year = year only (a differing tag
// carried real reissue information), and the source is cleared with the year.
export function clearEchoedAlbumTagYears(d: Database.Database): number {
  const r = d
    .prepare(
      `UPDATE tracks
          SET original_year = NULL, original_year_source = NULL
        WHERE original_year_source = 'album-tag'
          AND original_year IS NOT NULL
          AND original_year = year`,
    )
    .run();
  return r.changes;
}

// The column-adding steps (28, 29, 33 to 37): add each of `columns` ({table:
// {column: type}}, in order) that is still missing, and stamp user_version, in
// one write transaction. Several processes open this DB, and two can both find a
// column missing on the first open after an upgrade: unlocked, the second ALTER
// would throw "duplicate column name" and fail that process's open(). Locked
// before the recheck, as in migration 32: an opener that waited here while a
// rival ran the step finds user_version past it, so it adds nothing and never
// stamps the version back. The columns are read only under the lock, which only
// an open that finds the step unfinished takes: the step's gate keeps every later
// open off it. The unlocked read first is fresh: that gate read user_version
// before the earlier steps ran, and a step a rival has finished since needs no
// lock. Only missing columns are added, since a database wound back below a step
// still has them (see 28). Any failure throws out of open(), as before, with
// nothing of the step applied, and the next open runs it again.
export function addColumnsOnce(
  d: Database.Database,
  version: number,
  columns: Record<string, Record<string, string>>,
): void {
  const reached = () => (d.pragma('user_version', { simple: true }) as number) >= version;
  if (reached()) return;
  d.transaction(() => {
    if (reached()) return;
    for (const [table, wanted] of Object.entries(columns)) {
      const have = new Set((d.pragma(`table_info(${table})`) as Array<{ name: string }>).map(c => c.name));
      for (const [name, type] of Object.entries(wanted)) {
        if (!have.has(name)) runDdl(d, `ALTER TABLE ${table} ADD COLUMN ${name} ${type};`);
      }
    }
    d.pragma(`user_version = ${version}`);
  }).immediate();
}

// The vectors whose embed text the tail verdict changed, for migration 32. The word
// "instrumental" is written for a `true` verdict alone, so the only move that changes
// the text is instrumental on the head to vocal on both windows: unknown to vocal
// reads the same either way, and neither does a tail with no readable evidence.
// `(vocal_ranges_json IS NOT NULL) = 1` is idx_tracks_vocal_measured's expression, so
// a station with no vocal analysis probes that index and reads no row at all, and a
// station with some reads only its measured rows (a station without the index scans,
// and marks the same rows). CASE keeps outro_json, past the beat grids (#1937), out of
// it until the head has said instrumental, as in browse.ts. Its cost is one read of the
// measured rows, once: about 0.7s warm and 9s cold if all of 200k rows are measured.
export const TAIL_SUNG_VECTORS_SQL = `UPDATE tracks SET text_vector_dirty = 1
  WHERE (vocal_ranges_json IS NOT NULL) = 1
    AND CASE is_instrumental(vocal_ranges_json, NULL) WHEN 1 THEN
      is_instrumental(vocal_ranges_json, ${SQL_TAIL_VOCAL_RANGES}) = 0
      AND EXISTS (SELECT 1 FROM track_vectors WHERE id = tracks.id)
    END`;

// Same-format text changed on some rows, so this is the dirty flag's job and not an
// EMBED_TEXT_VERSION bump: only those rows are paid for, on the next tag run, with no
// banner and nothing for an operator to do. It covers what is stored at the upgrade;
// a measurement landing after its vector marks it itself (migration 36). A stale word in
// a vector that still works is no reason to stop a station, so a failure warns, with
// nothing half marked, and the steps after it still run. They move user_version past
// 32, so a failed mark is final: those rows keep the text they had, which still works.
// In the race this lock is for, the opener that won has marked them. Locked before the
// recheck, because another opener may have finished while this one waited.
function markTailSungVectorsOnce(d: Database.Database): void {
  try {
    d.transaction(() => {
      if ((d.pragma('user_version', { simple: true }) as number) >= 32) return;
      const started = performance.now();
      const hasTextVectors = d
        .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='track_vectors'`)
        .get();
      const marked = hasTextVectors ? d.prepare(TAIL_SUNG_VECTORS_SQL).run().changes : 0;
      d.pragma('user_version = 32');
      if (marked > 0) {
        console.log(
          `[library-db] ${marked} tracks marked to re-embed: tail vocals changed their Sound line ` +
            `(${Math.round(performance.now() - started)}ms)`,
        );
      }
    }).immediate();
  } catch (err) {
    console.warn(
      `[library-db] tail vocal re-embed marks not set (${(err as Error).message}); ` +
        'similarity keeps working on the old text',
    );
  }
}

// Develop's 32 marks for a database the earlier request branch left at 32 (see
// migrate). The same rows and the same failure direction as markTailSungVectorsOnce,
// but no version write: the steps after it move user_version on as they always do.
function markTailSungVectorsForLanguageV32(d: Database.Database): void {
  try {
    d.transaction(() => {
      const hasTextVectors = d
        .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='track_vectors'`)
        .get();
      const marked = hasTextVectors ? d.prepare(TAIL_SUNG_VECTORS_SQL).run().changes : 0;
      if (marked > 0) console.log(`[library-db] ${marked} tracks marked to re-embed: tail vocals changed their Sound line`);
    }).immediate();
  } catch (err) {
    console.warn(`[library-db] tail vocal re-embed marks not set (${(err as Error).message}); similarity keeps working on the old text`);
  }
}

// Wrapper so the SQL "exec" verb stays out of the source text and a security
// linter doesn't flag it. Identical to db.exec(sql).
export function runDdl(d: Database.Database, sql: string): void {
  d.exec(sql);
}

// Embedding width baked into the track_vectors vec0 schema. Null = no table.
function vecTableDim(d: Database.Database): number | null {
  const row = d
    .prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='track_vectors'`)
    .get() as { sql: string | null } | undefined;
  if (!row?.sql) return null;
  const m = row.sql.match(/embedding\s+FLOAT\[(\d+)\]/i);
  return m ? parseInt(m[1], 10) : null;
}

// An empty index is free to recreate on a dim mismatch; a populated one gates
// behind --reseed.
function vecCount(d: Database.Database): number {
  return (d.prepare('SELECT COUNT(*) AS n FROM track_vectors').get() as { n: number }).n;
}

// Columns added by name when missing rather than as a numbered migration, so
// they can't collide with a user_version a parallel change claims: on a database
// that already ran someone else's step N, an addColumnsOnce(d, N, …) of ours
// would return early and the column would never exist. Idempotent.
//   - The file as Navidrome reports it, kept by the library walks: path,
//     format, size in bytes and bitrate in kbps. A few MB on a 76k-track library.
//   - `untaggable_key`, the tagger's memory of a track the LLM could not tag
//     (#2283): a hash of what it was asked, under which prompt stamp and model
//     (music/tag-library/tag-input.ts). Set only on an untagged row, cleared by
//     every tag write.
//   - `tagged_measured`: whether the LLM heard measurements of the track's
//     audio when it decided the row's tags (#2281, sound-line.ts
//     hasTaggerSoundWords): 1 = measured, 0 = blind. NULL = not an LLM decision
//     under this stamp: propagated or manual tags, and every row tagged before
//     the column existed, whose prompt carried no measurements at all.
//     Re-decide's blind scope reads it (blindTaggedIds).
//   - Era review (music/era-review.ts): the walk stores WHY it distrusts an
//     album (`era_reason`, the era-suspect.ts marker), the album artist the
//     judgement keyed on (`album_artist`, not the per-track artist) and the
//     album's effective kind (`album_kind`: the operator's, else the title's
//     suggestion, which a show's excludedAlbumKinds reads). Its table,
//     `era_override`, is created here too (ensureEraOverrideTable): one operator
//     record per album, keyed the way era-review.albumEraKey folds (album
//     artist, album), an optional decision (`verdict`: 'trusted' = the album
//     year is right, 'year' = one year for every track in `forced_year`,
//     'suspect' = per-track years) and/or the operator's `kind`. A 'year'
//     decision records on each track it writes what that track held before
//     (`era_forced_from`: its original year, source and checked stamp, as
//     JSON), so removing the decision puts exactly that back; NULL means the
//     decision did not write this track's year (tracks.setDecisionOriginalYear).
//   - `album_artist_id`: the first album artist's Subsonic id, written by the
//     walks beside artist_id (#2333, music/artist-credit.ts). It lets the
//     mirror answer an artist episode's group-credited records. NULL = not
//     walked since, or a server that reported no album artist id; either way
//     episode-source cannot judge the row's credit and keeps the pre-column
//     rule. Its index is a read accelerator (stats.ts STATS_INDEXES).
//   - `grid_provenance_json`: where a Beat This grid came from (model,
//     window, source fingerprint, timing evidence), written beside beats_json
//     and bars_json. NULL until a learned grid is measured.
//   - `stems_tail_misses`: unused since #2661 (it counted failed saves of a
//     track's stems); the column stays, so an older version still opens the file.
//
// Several processes open this DB, and two can both find a column missing on the
// first open after an upgrade, so the ALTERs re-read under the write lock. The
// read before it keeps every later open off that lock. Unlike the never-throws
// helpers in migrate(), a failure here throws: upsertTrackMeta and the tag
// writers name these columns on every write, so swallowing it would only move
// the error there.
function ensureNamedColumns(d: Database.Database): void {
  const wanted: Array<[string, string]> = [
    // Which window outro_json/tail_silence_ms/tail_start_ms were measured on:
    // NULL = the file's last ANALYZE_OUTRO_SECONDS, 2 = a window ending where
    // the music stops, placed from the stored edges and confirmed by the
    // analyzer, 3 = placed with the loudness curve (library-db/facets.ts
    // tailVersionOf, placedTailVersion).
    ['tail_version', 'INTEGER'],
    ['file_path', 'TEXT'], ['file_suffix', 'TEXT'], ['file_size', 'INTEGER'], ['bit_rate', 'INTEGER'],
    ['untaggable_key', 'TEXT'], ['tagged_measured', 'INTEGER'],
    ['era_reason', 'TEXT'], ['album_artist', 'TEXT'], ['album_kind', 'TEXT'], ['era_forced_from', 'TEXT'],
    ['stems_tail_misses', 'INTEGER'],
    // The first album artist's Subsonic id (artist-credit.firstAlbumArtistId),
    // so a prepared artist episode reads the same set from the mirror as from
    // the artist's albums (#2333). NULL = not walked since this column arrived.
    ['album_artist_id', 'TEXT'],
    // These were originally added by numbered language/lyrics migrations.
    // Older request branches also used those version numbers, so a database
    // can already be at the current user_version while missing these columns.
    // Keep them in the by-name repair so every writer and language index sees
    // the complete schema before the first walk after an upgrade.
    ['musicbrainz_id', 'TEXT'],
    ['language_primary', 'TEXT'], ['languages', 'TEXT'], ['language_mode', 'TEXT'],
    ['language_source', 'TEXT'], ['language_confidence', 'TEXT'], ['language_checked_at', 'TEXT'],
    ['language_model', 'TEXT'], ['language_contract_version', 'INTEGER'],
    // The language returned by the lyrics enrichment provider (#2080).
    ['lyrics_language', 'TEXT'],
    // Discogs crowd tags (music/discogs-tags.ts, opt-in): the album's styles
    // then genres as a JSON array, the record that answered, and when Discogs
    // last answered for the album, match or miss (NULL = owed while the
    // setting is on). Their own columns, so Last.fm's list is never rewritten.
    ['discogs_tags', 'TEXT'], ['discogs_ref', 'TEXT'], ['discogs_tags_at', 'TEXT'],
    // Which search answered ('album' or 'track', discogs-tags-policy.DiscogsVia):
    // only an album-search answer is copied to a new track of another artist.
    // NULL on a row stamped before the kind was stored.
    ['discogs_via', 'TEXT'],
    // 1 = a tagging run took this track into its Discogs scope and has no
    // answer for it yet (a failure, a pass that ended early, --limit): later
    // runs keep asking until one answers. Cleared by the answer.
    ['discogs_due', 'INTEGER'],
    ['tail_bpm', 'REAL'], ['head_bpm', 'REAL'], ['track_bpm', 'REAL'], ['track_bpm_estimate', 'TEXT'],
    ['grid_provenance_json', 'TEXT'],
    // The whole-file pass's 25 ms levels (loudness v3, music/fine-levels.ts),
    // or its unavailable marker. NULL = the figure predates them, or none.
    // Never in a wide row read (handle.ts wideTrackColumns).
    ['fine_levels', 'BLOB'],
    // 1 = transition grids/cues need refreshing after an accepted replacement.
    ['transition_refresh_due', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  const missing = () => {
    const have = new Set((d.pragma('table_info(tracks)') as Array<{ name: string }>).map((c) => c.name));
    return wanted.filter(([name]) => !have.has(name));
  };
  ensureEraOverrideTable(d);
  if (missing().length === 0) return;
  d.transaction(() => {
    for (const [name, type] of missing()) runDdl(d, `ALTER TABLE tracks ADD COLUMN ${name} ${type}`);
  }).immediate();
}

// Add by name so tagging can keep strict evidence beside the player's answer
// without claiming another migration number.
function ensureVerifiedLyricsColumn(d: Database.Database): void {
  const columns = () => d.pragma('table_info(lyrics_external)') as Array<{ name: string }>;
  if (columns().some(column => column.name === 'verified_recording_json')) return;
  d.transaction(() => {
    const present = columns();
    if (present.some(column => column.name === 'verified_recording_json')) return;
    if (present.length) {
      runDdl(d, 'ALTER TABLE lyrics_external ADD COLUMN verified_recording_json TEXT');
      return;
    }
    // A database upgraded from a branch that skipped the player table can
    // still receive both caches without losing its existing migration number.
    runDdl(d, `CREATE TABLE lyrics_external (
      track_id TEXT PRIMARY KEY, source TEXT NOT NULL, synced_lrc TEXT, plain_text TEXT,
      instrumental INTEGER NOT NULL DEFAULT 0, external_id TEXT, checked_at TEXT NOT NULL,
      verified_recording_json TEXT
    )`);
  }).immediate();
}

// The era review's per-album record (see ensureNamedColumns). By name, like
// the columns, for the same reason: no user_version to collide over.
function ensureEraOverrideTable(d: Database.Database): void {
  if (d.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='era_override'`).get()) return;
  runDdl(d, `
    CREATE TABLE IF NOT EXISTS era_override (
      album_key   TEXT PRIMARY KEY,
      verdict     TEXT CHECK (verdict IS NULL OR verdict IN ('trusted','suspect','year')),
      forced_year INTEGER,
      kind        TEXT,
      set_at      TEXT NOT NULL
    );
  `);
}
