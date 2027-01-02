# CLAUDE.md

SUB/WAVE is a personal internet radio station: one Icecast stream that every listener hears, with an AI DJ that picks the tracks and talks between them.

This file loads into every session, so it holds only the map, the commands and the invariants that hold everywhere. Each area's invariants are in the `CLAUDE.md` of its folder, one line each. The reasoning behind an invariant lives in the doc named beside it, or in the module's own header comment, and you read it before changing the thing it describes: most of those paragraphs exist because the obvious fix shipped first and was wrong.

A new rule goes in the same shape, one line with the reasoning in the doc, in the `CLAUDE.md` of the folder it governs. It goes here only when it binds more than one of them.

## Where the detail lives

**Read the folder's `CLAUDE.md` before changing anything in its area.** A folder's file loads by itself only when the Read tool opens a file in that folder. If you work through the shell, or from another folder (a route in `controller/src/routes/`, a worker in `controller/scripts/`), open it yourself.

| Before changing | Read its invariants |
| --- | --- |
| `controller/**` | [`controller/CLAUDE.md`](controller/CLAUDE.md) |
| queue, talk, timing, shows, requests, station modes, live mic, stem mixes, and any words the DJ says on air | [`controller/src/broadcast/CLAUDE.md`](controller/src/broadcast/CLAUDE.md) |
| library, tagging, picking, playlists, audio measurement, stem cache, the Python analysis workers | [`controller/src/music/CLAUDE.md`](controller/src/music/CLAUDE.md) |
| `liquidsoap/radio.liq`, the sound of a transition, ducking, Hot Mix | [`liquidsoap/CLAUDE.md`](liquidsoap/CLAUDE.md) |
| `web/**` | [`web/CLAUDE.md`](web/CLAUDE.md) |
| `router/**`, music sources beyond Navidrome, plugins | [`router/CLAUDE.md`](router/CLAUDE.md) |
| `docker/**`, image tags, the edge, tunnels | [`docker/CLAUDE.md`](docker/CLAUDE.md) |
| `cli/**` | [`cli/CLAUDE.md`](cli/CLAUDE.md) |

| For the reasoning on | Read |
| --- | --- |
| music sources and plugins | [`docs/internals/music-sources.md`](docs/internals/music-sources.md) |
| queue, talk scheduling, speech timing, transitions, TTS, personas | [`docs/internals/broadcast.md`](docs/internals/broadcast.md) |
| show changes and sign-off/greeting handoffs | [`docs/internals/show-boundary-handoffs.md`](docs/internals/show-boundary-handoffs.md) |
| Sub/Shows: generated episodes, takeover previews, skill notebooks | [`docs/internals/sub-shows.md`](docs/internals/sub-shows.md) |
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

- **Lint is the merge gate.** `npm run lint` in `controller/`, `web/`, `mcp-subwave/`, `router/` and `cli/` runs in `.github/workflows/lint.yml`, alongside the theme-token, schema-mirror, zod-parity and publish-matrix checks. Only the controller and web lint jobs are required to merge.
- **CI does not run the test suites** (apart from `cli/`'s, in `lint.yml`, and two ffmpeg tests in `audio-tests.yml`). Run `npm test` yourself in `controller/`, `web/` or `router/` before pushing changes there. The controller's router tests (`router-contract`, `music-source-route`) spawn the real router, so they need `npm --prefix router install`.
- **Always run tests through `npm test`** (`npm test -- <substring>` filters). The controller runner gives each file its own temp `STATE_DIR`; `node --test` or `tsx <file>` can write into the repo's `state/`, the dev station's own. The controller runs 4 files at a time by default (`--jobs N`, `--jobs 1` for serial); web and router run one at a time. Dropping in `controller/scripts/*.test.ts`, or a web test under a root listed in `web/scripts/run-tests.mjs`, is the whole registration. The `controller/scripts/run-tests.ts` header covers the rest (`node:test`, reserved ports, `createTempDir`). A test removes its temp dir with `await removeTempDir(dir)` (`scripts/test-utils/temp-dir.ts`), never a bare `rmSync`, which races in-flight writes into `ENOTEMPTY`. The images leave the tests out (`.dockerignore`), so a script that runs in one never imports a `*.test.ts` or a Python test.
- **After moving code, check the tests that read source as text.** Some controller tests open a `src/` file by path and search it. One that asserts a string is absent still passes once the code it guards has moved away, so `git grep` the old file's name (some tests build the path from pieces, so not the whole path) in `controller/scripts` and point each hit at the new file.
- **Run heavy commands one at a time, never in parallel.** A full test suite, `npm ci`/`npm install`, a build and a browser run (Playwright, the `verify` skill's admin check) each get the machine to themselves: no two in one message, no second one while a background one runs, and one package's suite at a time. Together they have OOM-killed a 16 GB dev box. Light commands may run beside each other and beside one heavy one: lint, `tsc`, `npm run gen:schemas` and a filtered `npm test -- <substring>`. Several agents on one machine share the queue through a lock: `flock -o /tmp/subwave-heavy.lock <command>`. Keep the `-o`, and never start a server inside the lock: without it, a process the command leaves running holds the lock after the command ends.
- The scale benches (`npm run bench:admin`, `bench:lookups`, `bench:observatory`) are outside `npm test` because they seed GB-sized libraries (`bench:observatory` peaks at ~1.3 GB RSS plus a ~0.9 GB DB at its default 200k rows). Run one only when asked or after touching its read path, alone, with its `*_TMP` on real disk (`/tmp` is tmpfs on some hosts, and a full one fails the seed with `SQLITE_IOERR_WRITE`).

## Pull requests target `develop`

Use `gh pr create --base develop`. `main` is the release branch, and `enforce-main-source.yml` fails any PR into it from anything but `develop` or release-please. Ignore the session preamble's "Main branch: main" line: it is computed locally and is wrong for this repo. The release PR (`develop` → `main`) is merged with a merge commit, never squashed (CONTRIBUTING.md explains), and is cut with the `subwave-release-pr` skill, which now lives in the maintainers' shared skills repo.

## Architecture

The pieces are Broadcast (Icecast + Liquidsoap), Controller (Express, ESM, TypeScript), Web (Next.js) and the music router (`router/`, #692), a sidecar that serves the Subsonic API `music/subsonic.ts` already speaks, answered by music-source plugins. The native iOS + Android app is developed in a private repo, with its issues and releases at [getsubwave/app](https://github.com/getsubwave/app), and talks to the controller over the same HTTP API as the web player. Controller and Liquidsoap share the `state/` dir (`/var/sub-wave` in containers) and must mount the same host path. Data passes as files in it; control (reloads, restart, skip, probes) goes over Liquidsoap's telnet on `broadcast:1234` (`broadcast/liquidsoap-control.ts`).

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

These hold everywhere. An area's own are in its folder's `CLAUDE.md` (the first table above).

**Structure**
- **One writer per file**: `queue.playJingle()` is the only writer of `jingle-now.txt` (the automatic rotate calls it), and `queue.onSpoken()` is the only place post-air bookkeeping happens.
- **Policy lives in its own module** (`*-policy.ts`, `dj-budget.ts`, `talk-scheduler.ts`, `util/request-guard.ts`, `music/blocklist-rules.ts`, …). A decision reached from several call sites is made in one place, and a second copy of the check is the bug.
- **A gate's failure direction is deliberate; never unify two.** `POST /listener-auth` fails open while listener auth is off; `POST /station-auth` and `middleware/station-auth.ts` fail closed. The listener-count gates fail open on an unknown count; `presentListeners()` fails closed; the idle wake probe (`peekListeners()`) commits nothing and acts only on a positive reading. `validate*Strict` throws, `normalize*` repairs or drops, and neither restates a rule.
- **A validated shape is defined once**, in `controller/src/schemas/<feature>.ts`, and mirrored to `web/lib/schemas.generated.ts` by `npm run gen:schemas` (CI diffs it; never hand-edit it). Those files import only `zod`; impure rules go in a `*-server.ts` sibling.
- **A behaviour-preserving refactor preserves behaviour, accidental leniency included.** Tightening it is a separate PR, stated as a behaviour change (`schemas.md`, on the patch registry).
- **State bootstrap is never fatal.** Guard each step and warn; Icecast and the dead-air guard must still come up.

**Timing**
- **Published timestamps are live-edge**, and listeners sit `stream.bufferSeconds` (22 s) behind. `/now-playing` advertises the burst the running mounts were rendered with (`stream-mounts.json`), never a setting saved since. Listener surfaces add the offset (`useStationFeed.leadMs`, less whatever the web player skipped); operator surfaces don't. `<burst-size>` is bytes, computed per mount from the bitrate liquidsoap is handed. Never judge the cushion with `buffered.end − currentTime`.
- **Anything that detects starvation fires immediately and ramps the level**: a guard that waits before firing does not fire.
- **Degrade silently and immediately, never through a timeout.** An unmeasured value is `estimated: true`, with its timestamps absent, not zeroed.

**Product behaviour**
- The station keeps making sound: the token cap, a muted voice and an LLM outage never stop the music.
- Manual operator triggers are exempt from every automatic gate (frequency, budget, voice switch, clock switch).
- Gate before generation, never at `speak()`.
- Public reads are explicit allowlists: never widen one to TTS config, skills or behaviour dials. A persona's `soul` is a system prompt, published only behind `publishPersonaSouls`, and absent (not empty) when off.
- **Absent or malformed settings coerce to the pre-existing behaviour, so an upgrade is byte-identical.** Each exception is announced and listed in `schemas.md` (Upgrades that change behaviour); add a new one there.
- Listeners never get a skip. `POST /dj/skip` is admin-only, and listener remote controls omit it.
