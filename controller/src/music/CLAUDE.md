# CLAUDE.md — `controller/src/music/`

The library, tagging, picking, playlists and the stem cache: one line per invariant. The reasoning is in the doc or module header each line names; read it before changing the thing. Document names (`broadcast.md`, `music.md`, …) are files in `docs/internals/`. The Python analysis code in `controller/scripts/` (`analyze_worker.py` and its siblings) follows these rules too.

## Library reads and writes

- Write `genres`, never `genre` (a generated column); `subsonic.songGenres()` is the one ingest normaliser. Genre matching is one-directional.
- Judge era with `resolveEraYear` and `yearUntrusted`, never raw `year`, and keep the JS and SQL era filters in agreement.
- A not-found original year expires. Which lookups are due is `original-year-policy.yearDue` alone (due query and planner), aged from `original_year_checked_at`, never the facet row's `at`; the automatic passes share one daily cap on answers asked again (#2681).
- Show filters answer from the row they are given: a library-row mapper writes each `energy`, `genre`/`genres` and vocal-window column it selects even when unknown (an explicit `null`, or `[]`), and never emits one of these keys for a column it did not select.
- `tracks` rows are read with `wideTrackColumns`, never `SELECT *`: `fine_levels` is up to a megabyte a row and is read by id (#2691).
- Library coverage never counts on the read path; only `refresh()` counts it.
- The Observatory reads its map in two halves: the rows (`?shape=map`), built once per library change and tagged by their content (`music/observatory-map.ts`), and the history of them (`/library/observatory/history`), which moves with every airing. Nothing an airing changes goes in the rows, and a writer of a table the map never reads runs inside `offMapWrite` (`library-db/map-token.ts`).
- The Library's album and artist listings page one cached pass over covering indexes (`music/library-catalogue.ts`), never the wide rows, and an album page takes its running order from the read and the sort an album block queues with.
- An admin listing stamps likes with `likes.annotate` in its route, never in a row mapper a pick path shares. `stats.byBpm` on browse is opt-in (`byBpm=1`), leaves the search's own required `bpm` term out, and reads tempos from `idx_tracks_analysed`, never the wide rows (#2465).
- Track peaks (`GET /library/track/:id/peaks`) are a read of what the whole-file pass stored (`music/track-peaks.ts`), never a decode on the read path. Only a request naming `from` or `to` can get the 25 ms levels (`scale: 'rms'`); `/now-playing/peaks` never does. A track the pass has not read answers `peaks: null` with a reason, never zeros (#2465, #2691).
- Track-level Last.fm tags are opt-in and `lastfm_tags` stays the one list: `lastfm.getMergedTags` is the one read, `db.recordLastfmTrackTags` the one write. Only a genuine answer stamps `lastfm_track_tags_at`, never a failure; the merge is additive; and only tags replace a stored list, so an empty or failed lookup keeps it (`lastfm-tag-policy.ts`).
- LRCLIB lyrics reach the listener Lyrics panel only, never the analyzer, and are looked up when a track is queued and again at air time, never on the read path (`music/lyrics-sources.ts`).
- The sound map fits UMAP on a seeded sample of at most `SAMPLE_CAP` tracks and places the rest at their nearest sampled neighbours (`music/map-placement.ts`). An out-of-heap run holds the boot retry, any other failure holds after one retry, and a manual run is never held (`music/map-projection-policy.ts`, #2314).

## Files, sources and artwork

- **`getLocalPath()` is for Liquidsoap**: it answers only for a mount the mixer proved it can read (`music/library-mount.ts`), and anything short of that proof streams. The drain also asks about each pick's own file (`mixerReadablePath`), once per handoff, and streams on anything but a timely yes. A reader in the controller uses `findLibraryFile()`. **A file existing is not proof it is the track**: a guessed path plays only when its size and tag title match (`music/tag-title.ts`).
- Anything going to Liquidsoap uses `getAnnotatedUri`.
- **A new music backend is a router plugin, never a branch in the controller**, and every plugin id goes through `router/src/host/ids.ts`. A source switch carries rows across through the existing adoption journal (`music/source-switch.ts`), never a second id-migration path, and goes live only once every source answers. Held-back rows are kept but out of picks and analysis (`music/held-rows.ts`). While a switch is pending, only rows a walk after it saw are served, and a walk that began before it neither prunes nor holds (`music-sources.md`, #2423).
- **A capped analyzer download never stops short of an MP4's index**: a trailing `moov` is read on to the end of the file, up to `MP4_STAGE_MAX_BYTES`, by the same rule in both downloads (`music/mp4-index.ts`, `analyze_worker.py`), and past the ceiling the reason given is `index-past-cap`, never a bare decode error (`infrastructure.md`, #2782).
- **A "no art" cover answer is never believed on one answer, never cached `immutable`, and never kept during a scan** or within 60 s of one. A failed second ask leaves the first miss, never a 502 (`music/cover-policy.ts`; `infrastructure.md`, Cover art proxy).

## Audio measurement

- Loudness and peak are one whole-file measurement (`loudness` v2 and later, stamped `loudness_version`); nothing that measures less may overwrite it. The `edges` facet outranks the window figures in silence trim.
- Both sides of a rendered seam are gained by `music/loudness.ts` `resolveGainDb`, never from the analyzer's LUFS.
- A blend length is bar-snapped inside its range, never clamped after the snap (`music/mix.ts` `snapWithin`), and an entry gesture needs six seconds of the previous track's exit (`seam-ask-policy.ts` `entryVeto`, `broadcast.md`).
- Silence trim measures against an absolute floor, and `music/silence-trim.ts` owns every onset shift. The one relative level is a fade's audible end (`transitions.fadeAudibleEnd`), only ever earlier than the floor's cut (tail v3).
- `ANALYZE_DOWNBEATS=beat-this` opts in to Beat This for the head and tail window grids only. Whole-track grids, and their timing on air, are the `audio.wholeTrackBeatGrids` setting alone (off by default), and a stored one needs an exact complete-source fingerprint, a registered model and preprocessing version that is not revoked, and ordered source-relative timestamps. Only a `current` model measures; an upgrade moves the previous file to `older` in both registers, never out of them, so no stored grid is dropped at a restart (`schemas/beat-grid.ts` header). Models and devices: `infrastructure.md`.
- A Hybrid BPM is saved unasked only on an opt-in, and only as an increase to less than 1.9 times the old reading, ending at 180 BPM or less (`music/hybrid-review-reason.ts`): the check behind it accepts a double as readily as the true tempo. The operator can accept any suggestion, only as listed (`music.md`, Hybrid BPM).
- A track's instrumental verdict is `isInstrumental` over both measured windows, each judged alone (`music/lyric-vocal.ts`). A row carrying `vocalRanges` carries the tail evidence too, and SQL reads it through `SQL_TAIL_VOCAL_RANGES`, never the whole `outro_json`.
- The opening and closing vocal gates have their own mix floors (`HEAD_`/`TAIL_VOCAL_MIX_FLOOR`); never unify them. Demucs separates with `shifts=0`, so one file gives one verdict (#2237).

## Tagging and sound words

- **Scheduled tagging** (`tagger.auto`, off by default) starts at most one run per station day, never over a run already going, and never answers a replaced-file hold. Every decision is `music/tag-schedule-policy.ts`; `broadcast/tag-schedule.ts` only reads, writes and logs. Work counts only what the run can close (`music.md`, Scheduled tagging: holds, catch-up and the baseline).
- Tag batches run one at a time per LLM unless `embedding.llmConcurrency` says more, and a local Ollama leg always does. With several in flight, a call the leg could not keep up with closes its lane and requeues the batch, never a per-track salvage (`tag-library/tag.ts`; `music.md`).
- An LLM tag answer with no usable mood is untaggable, never tagged. Every answer, bulk or Retag, is stored by `recordTagAnswer` (`tag-library/tag-input.ts`), with `untaggable_key` naming what was asked, and the bulk run doesn't re-send it while that still matches; which held-back rows a forward run asks once more is `tag-library/reask-policy.ts` (#2283). An answer naming moods but no energy writes nothing, never a NULL over a stored energy, and is asked again (#2488).
- The tagger's own `moods`/`energy` never enter the embed text. Bump `TAGGER_CONTRACT_VERSION` (`music/tagger-core.ts`) when the prompt asks for something different.
- The tagging prompt hears a track's audio only through `tagInputFor`: `taggerSoundWords` (tempo word, key mode, `isInstrumental`) and its Last.fm tags, never raw BPM, audio moods, `audioEnergy`, LUFS, lyrics or descriptors. `tracks.tagged_measured` records whether it heard the audio, and only a Re-decide the operator starts revisits a blind row (#2281).
- A write that moves a `Sound:` word marks the vector through `markTextVectorDirtyIfSoundChanged`: by part (measured or moods), against the words stored with the vector (`text_vector_sound`), never the row before the write. An unknown part never marks (#2236, #2313; the relabel-all and new-track cases are in `music.md`).
- The tag spread's votes run one at a time in the run's order, each hearing the tags written before it; only the neighbour search runs ahead, on reader threads (`tag-library/propagate.ts`; `music.md`).
- CLAP cosines are not comparable across moods, so calibrate per mood.
- Sound descriptors (`music/audio-descriptors.ts`) are CLAP guesses, stored and read only through `usableDescriptors`, by the admin dossier: never the embed text, the `Sound:` line, Sleeve Notes, fact packets, the picker payload or a public read. Below the baseline floor they select nothing, and `isInstrumental` alone owns the vocal question.

## Picking

- A show's mood, energy or vocal filter applies only when enough of the tracks it can draw from carry that data: 10% or 100 of them, whichever is fewer (`MIN_FILTER_COVERAGE_SHARE`, `MIN_FILTER_COVERAGE_TRACKS`), counted over its strict pinned playlist, else the library, inside its genres and eras. It is decided only in `music/filter-coverage-policy.ts` for the editor's count, both pick paths, the journey destination, the auto.m3u coast and the in-order walk, with no full-library read of its own, and a playlist's raw Subsonic rows are swapped for library rows first. A prepared artist episode is judged on its own tracks, and both pick paths take its decision while it steers (`show-recency.pickFilters`, #2709). It judges data, never matches: a covered show whose moods match nothing still filters to 0 (`music.md`, #2701).
- Enforce variety (artist spacing, album cooldown) at the point of choice, never inside the discovery tools.
- The track-length cap and floor are different mechanisms; never unify them. A never-starve filter never returns its input array.
- Tempo-derived timing is octave-safe: fold, then halve, never clamp.
- The DJ's searches lean towards the predecessor's tempo only while stem mixes can run (`music/tempo-lean.ts`): a reorder after every show filter, over at most 60 tracks, never a filter (`music.md`, Tempo lean).
- **`GET /dj/next-tracks` is a read the next pick can't notice** (`broadcast/next-tracks.ts`): the pick's own scope with `readOnly` and the Shortlist's own sources, no model call, no session or booth write, no used-up warning or offer penalty, and one time limit over the scope and the sources together (`music.md`, Next tracks).
- The seed track id is not a pick (`util/pick-seed.ts`).
- A clean show (`show.excludeExplicit`) holds back only a positive `explicit` tag; no tag and unknown pass (`music/explicit-policy.ts`). It filters before every never-starve step, is hard on the pick paths and requests, and only the coast may relax it, last, in the booth log. The drain judges an unsent automatic pick again.
- The blocklist is absolute, with no never-starve anywhere, requests included. Its rules ride the existing chokepoints, and every name tier keys through one fold (`recency.nameKey`).
- A prepared artist episode's tracks are one set whichever path builds the catalogue: the mirror and the albums path both judge credits with `music/artist-credit.ts` `creditsArtist` (when the mirror is trusted: `music.md`, #2333).
- Operator curation outranks listener signal: an operator heart skips the `topLiked` cutoff and survives the trim.

## Playlists, mixes and matching

- The Library's Mixes fit is `mix.mixCompat` in bands (`music/mix-fit.ts`), never thresholds of its own; its candidate read stays on `idx_tracks_mix_track`, never the wide rows except those with a reviewed Head; and it lists one row per recording (`music/recording-dedupe.ts`), before the limit.
- **`POST /library/match` never calls the wrong recording `sure`** (`music/track-match.ts`), because the client saves a sure match unseen: any doubt is `likely`. Sure needs the same title, every credited act the same and lengths within 2 s, and a title many albums share needs its album (`music.md`, Finding a DJ's tracks).
- The playlist editor reads a playlist whole, never-play tracks flagged and kept (`subsonic.getPlaylistDetail`), because it saves back the list it was shown. A recipe with nothing to match on is never stored (`playlistHasIntent`), because the pool reads it as the whole library. A deck seam is the Mixes fit (`music/playlist-flow.ts`), never a score of its own.
- Playlists are read and written through `music/playlists.ts`, never `subsonic.ts` directly: an id starting `station_` is the station's own (`state/playlists.db`, outside `library.db` so a reset keeps it), any other the music server's. A station playlist's track the library lost is flagged and skipped, never removed, and still counts for a never-play rule or a show exclusion.
- A playlist sync never deletes its recipe: a playlist this source doesn't have is skipped, and any other failure is an error. A playlist write answers what landed (`added`, `skipped`), read back from the server, never the number sent.

## Stem cache

- Nothing writes per-track saved stems (`stems/<id>/`): the ones an older version left are only measured, evicted, moved and deleted (`broadcast.md`, #2661). The analyzer writes its files 666 whatever its umask, and a folder the sweep cannot delete leaves the budget check.
- The sweep evicts in one order (`music/stem-priority.ts`), the same score in JS and SQL.
- The stored stem cache size is trusted only at a usage-journal position that holds every change: every writer opens each stem dir in the journal before changing it and settles after (`StemDirWrites`), and a missing or unwritable journal vouches for nothing (`music/stem-usage-policy.ts`, #2317).
- The orphan purge moves only what reads as a stem dir and deletes only from its quarantine, only what still reads as stems, and only past the grace (one exception: a newer live copy replaces a quarantined one of the same id, on a fresh stamp). It releases only stems proven to be the returning row's audio (`sameAudio`, failing closed), and quarantine bytes stay outside the budget (`music/orphan-purge.ts`).
