# CLAUDE.md

SUB/WAVE is a personal internet radio station: one Icecast stream that every listener hears, with an AI DJ that picks the tracks and talks between them.

This file loads into every session, so it holds the map, the commands and one line per invariant. The reasoning behind each invariant lives in the doc named beside it, or in the module's own header comment, and you read it before changing the thing it describes: most of those paragraphs exist because the obvious fix shipped first and was wrong. New rules go in the same shape: one line here, the reasoning in the doc.

## Where the detail lives

| Working on | Read |
| --- | --- |
| `controller/src/**` | [`controller/CLAUDE.md`](controller/CLAUDE.md) |
| `liquidsoap/radio.liq` | [`liquidsoap/CLAUDE.md`](liquidsoap/CLAUDE.md) |
| `web/**` | [`web/CLAUDE.md`](web/CLAUDE.md) |
| `router/**`, music sources beyond Navidrome, plugins | [`router/CLAUDE.md`](router/CLAUDE.md) + [`docs/internals/music-sources.md`](docs/internals/music-sources.md) |
| queue, talk scheduling, speech timing, transitions, TTS, personas | [`docs/internals/broadcast.md`](docs/internals/broadcast.md) |
| show changes and sign-off/greeting handoffs | [`docs/internals/show-boundary-handoffs.md`](docs/internals/show-boundary-handoffs.md) |
| library, tagging, picker, requests, blocklist | [`docs/internals/music.md`](docs/internals/music.md) |
| zod schemas, the `/settings` patch registry | [`docs/internals/schemas.md`](docs/internals/schemas.md) |
| analyzer, Icecast rendering, auth gates, privacy, multi-station, state layout | [`docs/internals/infrastructure.md`](docs/internals/infrastructure.md) |

## Commands

```bash
docker compose -f docker-compose.dev.yml up -d   # dev stack: broadcast, controller (tsx watch), analyzer, socket proxy
cd web && npm install && npm run dev             # web UI on :7700, a separate process
docker compose logs -f controller
curl http://localhost:7700/api/health            # liveness through the Caddy edge (prod)
```

**Dev hot-reloads; prod needs a rebuild.** Dev bind-mounts `controller/src`, `controller/scripts`, `radio.liq` and `sounds/`: the controller restarts itself, and a `radio.liq` edit needs `docker compose -f docker-compose.dev.yml restart broadcast`. Prod images `COPY` the source, so `restart` reruns the old code and a change needs `docker compose up -d --build <service>`.

The compose files sit at the repo root: `docker-compose.yml` (prod, with Caddy as the only host port), `docker-compose.byo.yml` (your own reverse proxy, which must replicate `docker/Caddyfile`'s routes on one hostname) and `docker-compose.dev.yml`. Each one's header explains it. Operators drive them through the standalone `subwave` CLI, raw `docker compose`, or `npm start` in a clone.

## Lint and tests

- **Lint is the merge gate.** `npm run lint` in `controller/`, `web/`, `mcp-subwave/` and `router/` runs in `.github/workflows/lint.yml`, alongside the theme-token, schema-mirror, zod-parity and publish-matrix checks. Only the controller and web lint jobs are required to merge.
- **CI does not run the test suites** (apart from two ffmpeg tests in `audio-tests.yml`). Run `npm test` yourself in `controller/`, `web/` or `router/` before pushing changes there. The controller's router tests (`router-contract`, `music-source-route`) spawn the real router, so they need `npm --prefix router install`.
- **Always run tests through `npm test`** (`npm test -- <substring>` filters). The controller runner gives each file its own temp `STATE_DIR`; `node --test` or `tsx <file>` can write into the repo's `state/`, the dev station's own. The controller runs 4 files at a time by default (`--jobs N`, `--jobs 1` for serial); web and router run one at a time. Dropping in `controller/scripts/*.test.ts`, or a web test under a root listed in `web/scripts/run-tests.mjs`, is the whole registration. The `controller/scripts/run-tests.ts` header covers the rest (`node:test`, reserved ports, `createTempDir`). A test removes its temp dir with `await removeTempDir(dir)` (`scripts/test-utils/temp-dir.ts`), never a bare `rmSync`, which races in-flight writes into `ENOTEMPTY`.
- **Run heavy commands one at a time, never in parallel.** A full test suite, `npm ci`/`npm install`, a build and a browser run (Playwright, the `verify` skill's admin check) each get the machine to themselves: no two in one message, no second one while a background one runs, and one package's suite at a time. Together they have OOM-killed a 16 GB dev box. Light commands may run beside each other and beside one heavy one: lint, `tsc`, `npm run gen:schemas` and a filtered `npm test -- <substring>`. Several agents on one machine share the queue through a lock: `flock /tmp/subwave-heavy.lock <command>`.
- The scale benches (`npm run bench:admin`, `bench:lookups`, `bench:observatory`) are outside `npm test` because they seed GB-sized libraries (`bench:observatory` peaks at ~1.3 GB RSS plus a ~0.9 GB DB at its default 200k rows). Run one only when asked or after touching its read path, alone, with its `*_TMP` on real disk (`/tmp` is tmpfs on some hosts, and a full one fails the seed with `SQLITE_IOERR_WRITE`).

## Pull requests target `develop`

Use `gh pr create --base develop`. `main` is the release branch, and `enforce-main-source.yml` fails any PR into it from anything but `develop` or release-please. Ignore the session preamble's "Main branch: main" line: it is computed locally and is wrong for this repo. The release PR (`develop` → `main`) is merged with a merge commit, never squashed (CONTRIBUTING.md explains), and is cut with the `subwave-release-pr` skill, which now lives in the maintainers' shared skills repo.

## Architecture

The pieces are Broadcast (Icecast + Liquidsoap), Controller (Express, ESM, TypeScript), Web (Next.js) and the music router (`router/`, #692), a sidecar that serves the Subsonic API `music/subsonic.ts` already speaks, answered by music-source plugins. The native iOS + Android app is its own repo, [getsubwave/app](https://github.com/getsubwave/app), and talks to the controller over the same HTTP API as the web player. Controller and Liquidsoap share the `state/` dir (`/var/sub-wave` in containers) and must mount the same host path. Data passes as files in it; control (reloads, restart, skip, probes) goes over Liquidsoap's telnet on `broadcast:1234` (`broadcast/liquidsoap-control.ts`).

**Controller → Liquidsoap.** Liquidsoap reads; the controller only writes. The five polled files are written only by `Queue` methods, each through its own serialised `writeHandoff` chain, which waits for Liquidsoap to consume the previous write. Each poll interval caps the latency it adds.

| File | Read | Purpose |
| --- | --- | --- |
| `next.txt` | 1.0 s poll | one annotated track URI → `dj_queue` |
| `jingle-now.txt` | 0.5 s poll | one jingle URI → a priority queue for the next safe boundary (an operator press, or the controller-owned rotate) |
| `say.txt` | 0.5 s poll | voice WAV → `voice_queue`, heavy duck (`ducking.voice`, 0.22): idents, time, weather, request intros |
| `intro.txt` | 0.5 s poll | between-track link → `intro_queue`, light duck (`ducking.intro`, 0.30) |
| `sfx.txt` | 0.5 s poll | sound effect → `sfx_queue` |
| `auto.m3u` | telnet `auto.reload` | the coast playlist for the current mood |
| `jingles.m3u` | telnet `jingles.reload` | the mixer's own jingle rotate: the on-air show's jingle list, rebuilt by `broadcast/jingles.ts` |
| `liquidsoap_*.txt` | once, at startup | crossfade, jingle ratio, duck depths, per-mount enable…, written by `settings.update()`; a change needs `/restart-mixer`. The Icecast renderers read the stream bitrates and hand them on as `SUBWAVE_*_BITRATE` (`infrastructure.md`) |

**Liquidsoap → Controller.** Marker files written by `radio.liq` (the rules are in `liquidsoap/CLAUDE.md`):
- `now-playing.json`: the live track, from `music_meta`, the pre-cross handle.
- `jingle-playing.json`: a jingle is on air, so `airVoice` holds speech until its window passes.
- `bed-playing.json`: an instrumental bed started. Beds never reach `now-playing.json`, so this is the only signal that airs the link over one.
- `voice-playing.json`: a spoken clip started, which is what makes air-time stamps real (#1382).
- `pause-talk-playing.json` → `pause-talk-voice-accepted.json` → `pause-talk-voice-started.json`: the ordered pause-and-talk handshake that makes a controller-only restart exactly-once.
- `mic-hold-playing.json`: a live mic's hold reached air (S20). The controller polls `mic_status` for it, the file is for diagnosis.
- `music-starved.json`: the dead-air guard's state, with a heartbeat. Surfaced as `musicStarved` on `GET /state`.

**Controller → browsers** is HTTP: `web/hooks/useStationFeed.ts` polls `/now-playing`, `/state` and `/session` every 5 s. **Browsers → Icecast** is a direct `<audio>` on `/stream.mp3`, which must always be served (Sonos, hardware radios, cars, older Safari); `web/CLAUDE.md` has the Opus upgrade rules.

**DJ session.** `state/session.json` is the DJ's live chat-history session (`broadcast/session.ts`), archived on roll. Prompt memory follows that session, never the station-wide booth log (`Queue.djLog`); the roll and handoff rules are in `broadcast.md`. Never offer the outgoing show's raw speech to the incoming prompt. Words no model wrote (a RAW `/dj/say`, a jingle's script) are stamped `meta.verbatim` and withheld from every prompt by `broadcast/prompt-memory.ts` `withheldFromPrompts()`. `Session.boothCarry` is display-only.

**Config.** Three root `.env` vars boot the stack (`ADMIN_USER`, `ADMIN_PASS`, `SITE_URL`). `npm run setup` and `/onboarding` persist everything else to one layer: Navidrome credentials to `state/setup-config.json`, cloud keys to `state/secrets.env` (0600), the rest through `settings.update()` to `state/settings.json`. Env beats the wizards, except Navidrome env in multi-station mode.

## Invariants

**Structure**
- **One writer per file**: `queue.playJingle()` is the only writer of `jingle-now.txt` (the automatic rotate calls it), and `queue.onSpoken()` is the only place post-air bookkeeping happens.
- **A pushed track is "handed over", never "playable".** Resolution is the `proto_subhttp` probe outcome, consumed by `queue.verifyPushResolved()`; never infer it from `dj_queue.queue()` membership.
- **Policy lives in its own module** (`*-policy.ts`, `dj-budget.ts`, `talk-scheduler.ts`, `util/request-guard.ts`, `music/blocklist-rules.ts`, …). A decision reached from several call sites is made in one place, and a second copy of the check is the bug.
- **A gate's failure direction is deliberate; never unify two.** `POST /listener-auth` fails open while listener auth is off; `POST /station-auth` and `middleware/station-auth.ts` fail closed. The listener-count gates fail open on an unknown count; `presentListeners()` fails closed; the idle wake probe (`peekListeners()`) commits nothing and acts only on a positive reading. `validate*Strict` throws, `normalize*` repairs or drops, and neither restates a rule.
- **A validated shape is defined once**, in `controller/src/schemas/<feature>.ts`, and mirrored to `web/lib/schemas.generated.ts` by `npm run gen:schemas` (CI diffs it; never hand-edit it). Those files import only `zod`; impure rules go in a `*-server.ts` sibling.
- **A behaviour-preserving refactor preserves behaviour, accidental leniency included.** Tightening it is a separate PR, stated as a behaviour change (`schemas.md`, on the patch registry).
- **Keep the broadcast entrypoint and the AIO supervisor in lockstep.** `docker/broadcast-entrypoint.sh` and the AIO duplicate six things (`infrastructure.md` lists them, and six tests drive both copies), so fix one, fix both.
- **A CUDA architecture tag names a GPU, not a wheel.** `:pascal`, `:blackwell`, … on each `subwave-*-cuda` image points at the newest build that still supports that GPU: never at a build that dropped it, never one tag for several GPUs. Only the `primary` build takes `:latest`. The AIO and analyzer keep the same tags on the same builds and the same onnxruntime wheel per build; tts-heavy stays out of that lockstep. `check-publish-matrix.ts` enforces it (`infrastructure.md`, the CUDA tag table).
- **A replaced coast never airs ahead of a current one, and an off-coast play is only warned about**, never skipped (`broadcast/off-coast-policy.ts`). `auto.reload` drops a replaced file's fallback request only once a current one is queued, never the last (`broadcast.md`, #2213).
- **A `fetchWithTimeout` whose body is read passes `bodyDeadline: true`** (`util/fetch-timeout.ts`): without it the timer stops at the headers (`infrastructure.md`).
- **State bootstrap is never fatal.** Guard each step and warn; Icecast and the dead-air guard must still come up.
- **A debounced state save is flushed at exit, and an unreadable store is set aside, never written over** (`state-flush.ts`, `util/set-aside.ts`, `infrastructure.md`). A new debounced store adds itself to `flushPendingState()`, which writes only what is pending.
- **The Hot Mix mixer is built only from `liquidsoap_hotmix.txt` = `true`, read once at startup**; absent or anything else renders every seam bit-identical to the mixer without it (`fx-render-test.sh hmoff`). Its capabilities (`hotmix_status`, `hotmix_bass`, `hotmix_pots`, `hotmix_safe`) fail closed in `broadcast/liquidsoap-control.ts` (`liquidsoap/CLAUDE.md`, HOT MIX SEAMS).
- **The CLI's image cleanup removes only SubWave's own images no container uses**, never the whole GHCR owner's, never one also tagged outside our prefix, and only after an update that landed. Older releases go only on `--prune`, which keeps the running release and the one before it (`cli/src/image-prune.ts` header, `docs/updating.md`, #2608).
- **An operator token is checked by one scope rule, closed by default** (`access/scope-policy.ts`): an unknown route needs `admin`, only the password makes or revokes tokens, a wrong token strikes its own counter, and its name rides `meta.by`, never a public read (`infrastructure.md`).
- **The admin lockout counts distinct guesses, never requests**, and `ADMIN_LOCKOUT=off` (env only) is the operator's final say. Only routes behind `requireAdminUi` (`GET /admin-auth`, `GET /geocode`) say how many guesses are left, and only at three or fewer. The web console sends `X-Subwave-Console` so it is never answered with a Basic challenge (`infrastructure.md`).
- **The edge drops Icecast's Basic challenge only for a client that can't answer it** (`?auth=`, or `Sec-Fetch-Dest: audio|video` from the same origin), in both Caddyfiles and every `docs/reverse-proxy.md` recipe. Unconditional either way is the bug (`infrastructure.md`).
- **A "no art" cover answer is never believed on one answer, never cached `immutable`, and never kept during a scan** or within 60 s of one. A failed second ask leaves the first miss, never a 502 (`music/cover-policy.ts`; `infrastructure.md`, Cover art proxy).
- **A plugin fetched from the admin page runs only after the operator confirms the digest they were shown** (`setup/plugin-install.ts`): fetched only from the GitHub hosts the module names, never a URL the request supplies, re-digested from disk at install, and rolled back if the router refuses it. The routes take the admin password, never a token, and are off on a hosted station and under `MUSIC_PLUGIN_INSTALL=off` (`music-sources.md`).
- **Only the tunnel listener trusts private addresses** (`docker/Caddyfile` `:8080`, unpublished): the tunnel network's container range and loopback, never its gateway, which is this host. It takes the client from `CF-Connecting-IP`, never cloudflared's appended `X-Forwarded-For`; `:80` trusts no private or loopback range, and both drop `CF-Connecting-IP` from untrusted peers. An older tunnel is moved only once its dashboard names `http://caddy:8080` and Caddy is on that network (`infrastructure.md`, #2462, #2513).
- **The listener-country chain fails open link by link** (`broadcast/listener-country.ts`). A later link runs when an earlier one misses (`XX`/`T1`), not only when it is absent.

**Timing** (`broadcast.md`)
- **Published timestamps are live-edge**, and listeners sit `stream.bufferSeconds` (22 s) behind. `/now-playing` advertises the burst the running mounts were rendered with (`stream-mounts.json`), never a setting saved since. Listener surfaces add the offset (`useStationFeed.leadMs`, less whatever the web player skipped); operator surfaces don't. `<burst-size>` is bytes, computed per mount from the bitrate liquidsoap is handed. Never judge the cushion with `buffered.end − currentTime`.
- **The web player skips only stale idle silence, never music, and only on the MP3 mount** (`web/lib/idleSkip.ts`): it cannot tell a CBR Opus mount from an older image's VBR one.
- **Every scheduled spoken segment is a row in one slot table** (`broadcast/talk-scheduler.ts`), driven by one per-minute `talkTick`, one talker per minute. A slot is a window, and a held row postpones, never cancels. A second talk cron is the bug.
- **Two sanctioned exceptions.** The over-music jingle ID (`jinglePlacement: over | both`) is offered once per song, at the opening, and stands down to any speech. A per-skill `cron:` timer (`scheduler.speakSkillCron`) claims the one boundary before generating when `djTalkOnlyBetweenTracks` is on, and stands down until its next tick if it is taken; off, it speaks at once, outside any talk-air scope.
- **A rendered segment is placed, not trimmed**: the lever at a boundary is which boundary it takes (`broadcast/vocal-runway.ts`).
- **A skill segment is worded for where it lands on the track on air**, decided before it is written from `queue.remainingSecOnAir()` and the talk-air scope, never a second clock: mid-track, ending or after (`broadcast/segment-position-policy.ts`, #2756). An automatic now-playing dig with too little left stands down before it is written, and a held one airs only at the change out of the track it is about, never a later one.
- **A pause-and-talk break is silence on the music timeline.** The voice still goes through `say.txt`.
- **A live mic break is a hold on the music timeline too** (`routes/mic.ts`): a silent item as long as the mic's limit, ended by `mic_hold_end`, and it ends at that limit even with the controller gone. The voice reaches the mixer's harbor through the controller only, from a token with the `mic` scope, never the admin password. The station closes a mic itself when its audio stops for 300 ms or its socket stops answering pings. A disarm never leaves a hold to air, and a restart undoes every hold left behind (`queue.recoverMicHolds`).
- **A mic talk-over (`over: true`, #2684) has no hold**: the mixer ducks the music and keeps jingles off until a deadline, never a flag, and automatic speech yields at its handoff to the mixer (`voice-policy.ts` `micYields`), never as the mic opens.
- **A show handoff is prepared for the confirmed final outgoing track**, never by look-ahead alone (`show-boundary-handoffs.md`).
- **A handoff or a station ident names only the part of the day, never a clock time**: the reading is withheld and the ban stated together (`handoffClockClause`, `stationIdPrompt`), because a model only denied the time invents one, and prompt memory drops every sentence that states a time (`broadcast/clock-phrases.ts`; `show-boundary-handoffs.md`, `broadcast.md`, #2724, #2763).
- **The mixer's jingle list becomes the incoming show's at the confirmed final outgoing track**; the roll only re-applies it. Between stingers `jingles.reload` replaces the mixer's playlist, because a reload in place airs the old list's prepared clip first (`show-boundary-handoffs.md`, #2367).
- **A programme plan waits for its episode preparation to settle** (`preparationSettled`), and the greeting uses a plan's angle only while the occurrence and subject it was written from still match (`preparedPlanAngle`); before then it names only a subject the skill already chose (`preparationOpening`). A plan whose tool failed for good is kept honest by its no-subject brief (`NO_SUBJECT_LINE`), so every beat trusts its angle alike (#2321).
- **A spoken clock is a forecast**, guarded by two paired checks in `broadcast/queue/pure.ts`.
- **`airsAt` is the fade-start, and every forecast reads one walk** (`queue.runningOrder`), which takes off what the mixer overlaps at each seam (`queue/pure.ts` `seamStartSec`). A second clock that adds whole spans is the bug (#2472).
- **A show-boundary cut is a fade through the existing `liq_cue_out` path.** It is measured from the pick's expected air time, and that forecast must count the bed.
- **Off air is an idle pause with no mounts**: Stop stream freezes the programme, Start stream resumes the same track, and the mixer's clock never stops in between. The DJ writes nothing meanwhile, and a skip or fade on a frozen programme is refused `programme-paused` (also `liquidsoap/CLAUDE.md`).
- **Anything that detects starvation fires immediately and ramps the level**: a guard that waits before firing does not fire.
- **Degrade silently and immediately, never through a timeout.** An unmeasured value is `estimated: true`, with its timestamps absent, not zeroed.
- **A Hot Mix seam is aligned like a clip seam**: B waits `d − lead + late / r − aLate / q`, and the stretch's clock is the audio it has produced, never `st.time()` (`liquidsoap/CLAUDE.md`, HOT MIX SEAMS).

**Audio** (`liquidsoap/CLAUDE.md`)
- Keep fade duration equal to the cross buffer; vary the buffer, not the fade.
- Ducking is `smooth_add_track` (the pinned Liquidsoap version's stdlib `smooth_add`, copied to run on tracks), never an RMS follower and never the source-level stdlib one; `p` is the fraction of the music left up.
- Every transition effect runs on Liquidsoap's single streaming thread, so its cost is its shape: the dissolve sums its combs and subtracts the dry once, never per tap.
- The washout's tail is the un-faded track thrown into a doubling comb cascade, the send subtracted once. Any change to a fade or an effect is rendered through the mixer's own `dj_transition` (`scripts/fx-render-test.sh gestures`).
- A blend length is bar-snapped inside its range, never clamped after the snap (`music/mix.ts` `snapWithin`), and an entry gesture needs six seconds of the previous track's exit (`seam-ask-policy.ts` `entryVeto`, `broadcast.md`).
- Both sides of a rendered seam are gained by `music/loudness.ts` `resolveGainDb`, never from the analyzer's LUFS.
- The Opus encoder is hard CBR (`vbr="none"`), because `<burst-size>` is bytes (#2138).
- Loudness and peak are one whole-file measurement (`loudness` v2 and later, stamped `loudness_version`); nothing that measures less may overwrite it. The `edges` facet outranks the window figures in silence trim.
- **A rendered stem clip is measured, never judged, and never made late** (`clip_qa.py`, log only until #2636's later steps). Kick drift has one sign on every path, Hot Mix included (B − A, positive when the incoming kick is late); its metre is the grid's own count (`music/bar-metre.ts`), never 4/4 by default; and the verifier spends only what is left of the request's `answer_within_ms`, nothing without one (`broadcast.md`, Clip verifier).
- **Two basslines never play at once on a Hot Mix seam**: bass moves on each track's DESK BASS POT (a 70 Hz shelf to −26 dB, never a blend into a high-pass) and swaps in 140 ms ending 10 ms before the incoming punch; the safe out cuts the outgoing pot once, fast.

**Library** (`music.md`)
- Write `genres`, never `genre` (a generated column); `subsonic.songGenres()` is the one ingest normaliser. Genre matching is one-directional.
- Judge era with `resolveEraYear` and `yearUntrusted`, never raw `year`, and keep the JS and SQL era filters in agreement.
- A not-found original year expires. Which lookups are due is `original-year-policy.yearDue` alone (due query and planner), aged from `original_year_checked_at`, never the facet row's `at`; the automatic passes share one daily cap on answers asked again (#2681).
- Silence trim measures against an absolute floor, and `music/silence-trim.ts` owns every onset shift. The one relative level is a fade's audible end (`transitions.fadeAudibleEnd`), only ever earlier than the floor's cut (tail v3).
- Track peaks (`GET /library/track/:id/peaks`) are a read of what the whole-file pass stored (`music/track-peaks.ts`), never a decode on the read path. Only a request naming `from` or `to` can get the 25 ms levels (`scale: 'rms'`); `/now-playing/peaks` never does. A track the pass has not read answers `peaks: null` with a reason, never zeros (#2465, #2691).
- `tracks` rows are read with `wideTrackColumns`, never `SELECT *`: `fine_levels` is up to a megabyte a row and is read by id (#2691).
- `ANALYZE_DOWNBEATS=beat-this` opts in to Beat This for the head and tail window grids only. Whole-track grids, and their timing on air, are the `audio.wholeTrackBeatGrids` setting alone (off by default), and a stored one needs an exact complete-source fingerprint, a registered model and preprocessing version that is not revoked, and ordered source-relative timestamps. Only a `current` model measures; an upgrade moves the previous file to `older` in both registers, never out of them, so no stored grid is dropped at a restart (`schemas/beat-grid.ts` header). Models and devices: `infrastructure.md`.
- A track's instrumental verdict is `isInstrumental` over both measured windows, each judged alone (`music/lyric-vocal.ts`). A row carrying `vocalRanges` carries the tail evidence too, and SQL reads it through `SQL_TAIL_VOCAL_RANGES`, never the whole `outro_json`.
- The opening and closing vocal gates have their own mix floors (`HEAD_`/`TAIL_VOCAL_MIX_FLOOR`); never unify them. Demucs separates with `shifts=0`, so one file gives one verdict (#2237).
- A write that moves a `Sound:` word marks the vector through `markTextVectorDirtyIfSoundChanged`: by part (measured or moods), against the words stored with the vector (`text_vector_sound`), never the row before the write. An unknown part never marks (#2236, #2313; the relabel-all and new-track cases are in `music.md`).
- Library coverage never counts on the read path; only `refresh()` counts it.
- The Library's album and artist listings page one cached pass over covering indexes (`music/library-catalogue.ts`), never the wide rows, and an album page takes its running order from the read and the sort an album block queues with.
- An admin listing stamps likes with `likes.annotate` in its route, never in a row mapper a pick path shares. `stats.byBpm` on browse is opt-in (`byBpm=1`), leaves the search's own required `bpm` term out, and reads tempos from `idx_tracks_analysed`, never the wide rows (#2465).
- **A new music backend is a router plugin, never a branch in the controller**, and every plugin id goes through `router/src/host/ids.ts`. A source switch carries rows across through the existing adoption journal (`music/source-switch.ts`), never a second id-migration path, and goes live only once every source answers. Held-back rows are kept but out of picks and analysis (`music/held-rows.ts`). While a switch is pending, only rows a walk after it saw are served, and a walk that began before it neither prunes nor holds (`music-sources.md`, #2423).
- **Scheduled tagging** (`tagger.auto`, off by default) starts at most one run per station day, never over a run already going, and never answers a replaced-file hold. Every decision is `music/tag-schedule-policy.ts`; `broadcast/tag-schedule.ts` only reads, writes and logs. Work counts only what the run can close (`music.md`, Scheduled tagging: holds, catch-up and the baseline).
- Show filters answer from the row they are given: a library-row mapper writes each `energy`, `genre`/`genres` and vocal-window column it selects even when unknown (an explicit `null`, or `[]`), and never emits one of these keys for a column it did not select.
- The sound map fits UMAP on a seeded sample of at most `SAMPLE_CAP` tracks and places the rest at their nearest sampled neighbours (`music/map-placement.ts`). An out-of-heap run holds the boot retry, any other failure holds after one retry, and a manual run is never held (`music/map-projection-policy.ts`, #2314).
- Track-level Last.fm tags are opt-in and `lastfm_tags` stays the one list: `lastfm.getMergedTags` is the one read, `db.recordLastfmTrackTags` the one write. Only a genuine answer stamps `lastfm_track_tags_at`, never a failure; the merge is additive; and only tags replace a stored list, so an empty or failed lookup keeps it (`lastfm-tag-policy.ts`).
- LRCLIB lyrics reach the listener Lyrics panel only, never the analyzer, and are looked up when a track is queued and again at air time, never on the read path (`music/lyrics-sources.ts`).
- **`getLocalPath()` is for Liquidsoap**: it answers only for a mount the mixer proved it can read (`music/library-mount.ts`), and anything short of that proof streams. The drain also asks about each pick's own file (`mixerReadablePath`), once per handoff, and streams on anything but a timely yes. A reader in the controller uses `findLibraryFile()`. **A file existing is not proof it is the track**: a guessed path plays only when its size and tag title match (`music/tag-title.ts`).
- Anything going to Liquidsoap uses `getAnnotatedUri`.

**Tagging and sound words** (`music.md`)
- An LLM tag answer with no usable mood is untaggable, never tagged. Every answer, bulk or Retag, is stored by `recordTagAnswer` (`tag-library/tag-input.ts`), with `untaggable_key` naming what was asked, and the bulk run doesn't re-send it while that still matches; which held-back rows a forward run asks once more is `tag-library/reask-policy.ts` (#2283). An answer naming moods but no energy writes nothing, never a NULL over a stored energy, and is asked again (#2488).
- The tagger's own `moods`/`energy` never enter the embed text. Bump `TAGGER_CONTRACT_VERSION` (`music/tagger-core.ts`) when the prompt asks for something different.
- The tagging prompt hears a track's audio only through `tagInputFor`: `taggerSoundWords` (tempo word, key mode, `isInstrumental`) and its Last.fm tags, never raw BPM, audio moods, `audioEnergy`, LUFS, lyrics or descriptors. `tracks.tagged_measured` records whether it heard the audio, and only a Re-decide the operator starts revisits a blind row (#2281).
- CLAP cosines are not comparable across moods, so calibrate per mood.
- Sound descriptors (`music/audio-descriptors.ts`) are CLAP guesses, stored and read only through `usableDescriptors`, by the admin dossier: never the embed text, the `Sound:` line, Sleeve Notes, fact packets, the picker payload or a public read. Below the baseline floor they select nothing, and `isInstrumental` alone owns the vocal question.

**Picker, requests and playlists** (`music.md`)
- A show's mood, energy or vocal filter applies only when enough of the tracks it can draw from carry that data: 10% or 100 of them, whichever is fewer (`MIN_FILTER_COVERAGE_SHARE`, `MIN_FILTER_COVERAGE_TRACKS`), counted over its strict pinned playlist, else the library, inside its genres and eras. It is decided only in `music/filter-coverage-policy.ts` for the editor's count, both pick paths, the journey destination, the auto.m3u coast and the in-order walk, with no full-library read of its own, and a playlist's raw Subsonic rows are swapped for library rows first. A prepared artist episode is judged on its own tracks, and both pick paths take its decision while it steers (`show-recency.pickFilters`, #2709). It judges data, never matches: a covered show whose moods match nothing still filters to 0 (`music.md`, #2701).
- Enforce variety (artist spacing, album cooldown) at the point of choice, never inside the discovery tools.
- The track-length cap and floor are different mechanisms; never unify them. A never-starve filter never returns its input array.
- Tempo-derived timing is octave-safe: fold, then halve, never clamp.
- The DJ's searches lean towards the predecessor's tempo only while New Style Stem Blend can run (`music/tempo-lean.ts`): a reorder after every show filter, over at most 60 tracks, never a filter (`music.md`, Tempo lean).
- The Library's Mixes fit is `mix.mixCompat` in bands (`music/mix-fit.ts`), never thresholds of its own; its candidate read stays on `idx_tracks_mix`, never the wide rows; and it lists one row per recording (`music/recording-dedupe.ts`), before the limit.
- The playlist editor reads a playlist whole, never-play tracks flagged and kept (`subsonic.getPlaylistDetail`), because it saves back the list it was shown. A recipe with nothing to match on is never stored (`playlistHasIntent`), because the pool reads it as the whole library. A deck seam is the Mixes fit (`music/playlist-flow.ts`), never a score of its own.
- Playlists are read and written through `music/playlists.ts`, never `subsonic.ts` directly: an id starting `station_` is the station's own (`state/playlists.db`, outside `library.db` so a reset keeps it), any other the music server's. A station playlist's track the library lost is flagged and skipped, never removed, and still counts for a never-play rule or a show exclusion.
- A playlist sync never deletes its recipe: a playlist this source doesn't have is skipped, and any other failure is an error. A playlist write answers what landed (`added`, `skipped`), read back from the server, never the number sent.
- The seed track id is not a pick (`util/pick-seed.ts`).
- A clean show (`show.excludeExplicit`) holds back only a positive `explicit` tag; no tag and unknown pass (`music/explicit-policy.ts`). It filters before every never-starve step, is hard on the pick paths and requests, and only the coast may relax it, last, in the booth log. The drain judges an unsent automatic pick again.
- The blocklist is absolute, with no never-starve anywhere, requests included. Its rules ride the existing chokepoints, and every name tier keys through one fold (`recency.nameKey`).
- A prepared artist episode's tracks are one set whichever path builds the catalogue: the mirror and the albums path both judge credits with `music/artist-credit.ts` `creditsArtist` (when the mirror is trusted: `music.md`, #2333).

**Stems** (`broadcast.md`)
- The analyzer writes shared folders 777 and files 666 whatever its umask, and a folder the sweep cannot delete leaves the budget check.
- The stem cache's scan order and eviction order are one rule (`music/stem-priority.ts`).
- A stem window is used only beside a stamp naming the same recording (`head-meta.json`/`tail-meta.json`, written last; `music/stem-provenance.ts`, mirrored in the worker) and with the row's `tracks.file_size`, which every stems request sends the worker to stamp (`analyzer.ts` `withStemSource`). A mismatch is a miss, never an eviction, and a folder from before the stamps matches. A proven tail that did not land leaves `stems_at` unset, up to a bound (`music/stem-stamp-policy.ts`), and accepting a replaced file with a new size clears it.
- The stored stem cache size is trusted only at a usage-journal position that holds every change: a writer outside the analysis pass opens each stem dir in the journal before changing it and settles after (`StemDirWrites`), and a missing or unwritable journal vouches for nothing (`music/stem-usage-policy.ts`, #2317).
- Pick-time stems start only after the pair is sent, for the held track, and the drain never awaits them. They may take a full cache over budget by a bounded allowance, judged on the bytes it can evict (`unevictableBytes` aside), and never touch the pass's own budget rule. Quiet-only analysis switches them off, and the blend render stands down while one runs unless the sidecar pool has a spare member (`broadcast/pick-stems-policy.ts`).
- A New Style Stem Blend is tempo-matched only behind `transitions.newStyleTempoMatch` (off by default): the outgoing side is stretched, never the incoming, off a line fitted through the beats, never single beats, and a pair it cannot lock gets the normal transition, never an unsynced overlap (`broadcast/stem-tempo-match.ts`). Singers who would overlap for more than a second are swapped at one moment, chosen on the real vocal stems in the renderer (`stem_beats_audition.py` `_vocal_swap`), never by the blend style.
- The orphan purge moves only what reads as a stem dir and deletes only from its quarantine, only what still reads as stems, and only past the grace (one exception: a newer live copy replaces a quarantined one of the same id, on a fresh stamp). It releases only stems proven to be the returning row's audio (`sameAudio`, failing closed), and quarantine bytes stay outside the budget (`music/orphan-purge.ts`).

**LLM** (`music.md`)
- LLM calls go through the `llm/sdk` primitives, and provider quirks live only in `llm/internal/provider/capabilities.ts`. The default provider is a slow homelab Ollama, so add no aggressive retry.
- A per-call model (`schemas/llm-call-models.ts`) swaps only the model, on the stored leg before its compatible mode is resolved. An LLM failure is held where it belongs: an unreachable host or a refusal of the key itself (`isKeyRefusal`) on the host and key, every other held failure on that model, and a request timeout is not held at all (`core/hold.ts` `failureScope`; Per-call models).
- **A call that times out is sent at most twice: primary, then backup, never back** (`llm/internal/core/failover.ts`, Timeouts). Both the provider request timeout and the agent deadline fail over. Only a primary silent for its whole budget is marked down (`hung`), never one cut at its first-answer share (`isFirstAnswerCut`) or one that answered. The resend bar, the first-answer cut and `timeLeftMs` apply only to a two-leg call, and each leg's tools write caller-owned state through their own journaled view (`legToolState`) (#2621).

**Speech and TTS** (`broadcast.md`)
- TTS goes through `tts.speak(text, {kind})`. The rescue chain is a list of voice slots, and a rescue target is engine + provider.
- PocketTTS's language model follows the station override, then the speaking persona's language, then English, never the voice (`audio/pocket-tts-language.ts`).
- **A whole line that is a listed stand-in (`placeholder`, `TBD`, template text) is dropped before TTS** by `queue.speakable` (`broadcast/stand-in-policy.ts`), and `push()` reports a dropped intro so no caller records it as said. The list is a net, not a guarantee: `[laughs] placeholder` and `{text}` still air.
- **A word from a writing system the speaker's languages do not use never airs** (`util/script-leak-policy.ts`): a free-text writer regenerates once (`djText` `speaker`), then `queue.speakable` drops the line; a pick note, never aired, only loses the stray runs. Latin is always allowed, names supplied for the line are exempt (`util/script-leak-sources.ts`), and an unknown language or a mostly-foreign line fails open. A look-alike run inside a word is mended in place, and a native particle or case ending on a Latin word is kept. The per-surface verdict is `scriptLeakVerdict`.
- **A model-written spoken line naming a station persona who is not on the air never airs** (`util/host-name-policy.ts`): one shared `djText` regeneration, then `queue.speakable` drops it. The roster, the exchange cast, the handoff kinds and names supplied for the line are exempt; the next presenter only when the line's own prompt offered them (`previewedShowHandover`, passed as `handover`), never by the live clock alone; untransliterable scripts fail open. After a mid-show host change the previous host's lines leave every prompt (`prompt-memory.ts` `heldByHostChange`).
- The hourly check and the station ident say no request is attached, credit nobody and name no listener; links, solo segments, the solo programme open and close, sign-offs and handoff greetings may not invent a requester. An operator's styled announcement and the request writers carry neither clause (`llm/internal/prompts/requester-grounding.ts`, appended in code, never in the DJ template; #2644).

**Product behaviour**
- The station keeps making sound: the token cap, a muted voice and an LLM outage never stop the music.
- Manual operator triggers are exempt from every automatic gate (frequency, budget, voice switch, clock switch).
- **The station mode is the outer gate on the AI acting by itself** (`broadcast/station-mode.ts` `aiOnAir()`, decided on only by `queue.pickGateClosed()` and `voice-policy.autoVoiceAllowed()`). Manual, and Assist until it exists, closes both whatever the switches hold, withdraws a pick still being chosen as it lands (`queue.stationHoldsPicks()`), and refuses a write to either switch; absent state is Auto. It is its own state file, switched by `POST /dj/mode`, never a settings field, and its change record stays off the public `GET /state` (`broadcast.md`).
- **Auto-return is one clock, in `broadcast/auto-return-policy.ts`**: it runs only while the mode runs as Manual and no DJ track is queued or on air, any operator on-air write resets it (`middleware/operator-on-air.ts`, never a read), and when due it switches through `setStationMode`, asking again in that write's turn. Its minutes may change, never to off, and it rides only the admin `/dj/mode`, never the public `/state` (`broadcast.md`).
- **Queue edits name the revision they read** (`broadcast/queue-edit-policy.ts`, `queueRev` on `/state`): a stale one moves nothing (409 `queue-changed`, with the order now). Nothing goes ahead of the row that has left `dj_queue`, and in Auto the AI's own picks keep their places (`broadcast.md`).
- An operator block (`POST /dj/queue-block`) reuses `queue.push()` and its existing opt-outs, with no new bypass; the never-play list still applies.
- **A named song or artist the library lacks ends as `no-match` in both request lanes**, never a stand-in recorded as `matched` (`broadcast/dj-agent/named-miss-policy.ts`). Only an ask for a kind of music keeps a stand-in, recorded `substituted` (`music.md`, #2552, #2614).
- **One exact recording a listener asks to play ends the request agent's search** (`llm/internal/tools/picker/exact-request.ts`): a pin is evidence, and a stop needs the words to ask for it (`requestedRecording().asksToPlay`). The model's own `done` still stands, and whether it can air is `requestRefusalFor` (`music.md`, #2528).
- `requestedBy` says which exemptions a track gets, not who is waiting. Count waiting listeners as `queue.pendingListenerRequests()` plus the requests still resolving in `routes/request.ts`, which hold no queue slot yet.
- Gate before generation, never at `speak()`.
- Public reads are explicit allowlists: never widen one to TTS config, skills or behaviour dials. A persona's `soul` is a system prompt, published only behind `publishPersonaSouls`, and absent (not empty) when off.
- A DJ template without `{location}` withholds the place from every model: prompts and skill tools see the live context only through `settings.spokenContext()` (`buildContextLines`, `segment-tools.ts`); display and operator surfaces keep it (#2099).
- **Absent or malformed settings coerce to the pre-existing behaviour, so an upgrade is byte-identical.** Each exception is announced and listed in `schemas.md` (Upgrades that change behaviour); add a new one there.
- A multi-station switch is a pointer write + mixer restart + controller `process.exit`; never hot-swap state paths in-process.
- A scheduled job deletes only files it wrote itself, matched on an anchored name (`backup/pure.ts`).
- Operator curation outranks listener signal: an operator heart skips the `topLiked` cutoff and survives the trim.
- **An operator's on-air press writes one booth line** (`broadcast/operator-lines.ts`): `role: 'event'`, `kind: 'operator'`, stamped verbatim so no prompt reads it, in public words with no person, token or skill name (`broadcast.md`).
- **Fade out now ramps the music bus in the mixer, then the mixer skips** (`fade_out`, `broadcast/fade-policy.ts`): the controller only asks, and refuses a fade still running when the track's own crossfade starts (`broadcast.md`).
- **A skip ends the music's track, never the speech or effect on air**: the mixer skips `music_bus`, never the final source (`liquidsoap/CLAUDE.md`, #2750).
- **Stop speech fades only the DJ, and stops one segment** (`speech_stop`, `queue.stopSpeech`, #2759): effects and an over-music jingle ID play on, the next song starts only under a pause-and-talk break or a bed, and the cut line keeps its booth entry (`meta.cut`, `GET /dj/session`) but leaves every prompt (`withheldFromPrompts`) and the public `/session`. `endSpeechHold` is the one early release of the voice chain (`broadcast.md`).
- Listeners never get a skip. `POST /dj/skip` is admin-only, and listener remote controls omit it.
