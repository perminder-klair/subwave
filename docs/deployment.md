# Deploying SUB/WAVE

The shortest path is the standalone CLI (`curl -fsSL https://cli.getsubwave.com | sh`, see [`cli/README.md`](../cli/README.md)). This page covers doing it with `docker compose` yourself. Three things to pick:

1. **Mode** — `dev` (local hacking), `prod` (single-host, bundled Caddy), or `prod-byo` (you bring your own reverse proxy).
2. **Install style** — `no-clone` (curl two files) or `cloned` (git clone the repo).
3. **Wizard** — finish setup in the **browser** (`/onboarding`) or in the **terminal** (`npm run setup`).

The wizard is independent of the install style — both wizards write to the same files and a cloned install can finish in either (or both, at different times).

---

## The 30-second version

| You want… | Run |
|---|---|
| **Hack on the code locally** (Mac smoke test, branch testing) | `git clone … && cd subwave && npm install && npm run setup` → pick **dev** |
| **Run a public station** on a Linux box, no source clone | `mkdir subwave && cd subwave && curl -O .../docker-compose.yml && curl -O .../.env.example && mv .env.example .env && $EDITOR .env && docker compose up -d && open https://your-host/onboarding` |
| **Run a public station** but you already have Traefik / nginx / your own Caddy | Same as above, but `docker-compose.byo.yml` |
| **Prefer the terminal wizard, but want a prod install** | `git clone … && cd subwave && npm install && npm run setup` → pick **prod** |
| **Already cloned, but prefer the browser** | `./scripts/setup.sh && docker compose up -d --build && open http://localhost:7700/onboarding` |

Everything below is the longer version.

---

## Modes: dev vs prod vs prod-byo

The three compose files at the repo root.

### `docker-compose.yml` — production with bundled Caddy (default)

For a public single-host deploy — the file a fresh `docker compose up -d`
picks up. Spins up Caddy, Broadcast (Icecast + Liquidsoap in one container),
Controller, Web, the acoustic analyzer, the music router and a Docker socket
proxy. **Only Caddy binds a host port** (default `:7700`);
everything else is internal to the docker network and reachable through
Caddy's reverse proxy. Cloudflare is expected to terminate TLS in front.
`radio.liq`, `sounds/`, and the Caddyfile are **baked into images** — no
bind mounts, no clone needed.

```bash
docker compose up -d
```

### `docker-compose.byo.yml` — production, your own reverse proxy

Same as prod, but **without the bundled Caddy**. If you already run Traefik,
nginx, your own Caddy, etc., use this variant. Web (`:7700`), Controller
(`:7701`), and Icecast (`:7702`) bind directly to host ports for your proxy
to front. Use `docker/Caddyfile` as the reference route table to replicate.

```bash
docker compose -f docker-compose.byo.yml up -d
```

**Route the whole `/stream*` family, not just `/stream.mp3`.** The web image
is baked for same-origin paths, and everything the proxy doesn't send to
Icecast falls through to the Next.js catch-all and 404s. On one hostname:

| Path | Upstream | Notes |
|---|---|---|
| `/api/listener-auth*` | — | Return 404 at the edge, matched as a case-insensitive prefix (the controller also answers a trailing slash and any case). Icecast calls it directly over the internal network; exposed publicly it's an unthrottled password oracle (#478). This rule must win before the general `/api/*` rule. |
| `/stream.mp3` `/stream.opus` `/stream.flac` `/stream.aac` | Icecast `:7702` | Opus/FLAC/AAC are off by default but **still need routing** — enabling one in admin must not also need a proxy edit. Disable response buffering on these (Caddy `flush_interval -1`, nginx `proxy_buffering off`) or the audio arrives in lumps. Drop `WWW-Authenticate` from the response only for a client that can't answer it: see [the stream's 401 challenge](reverse-proxy.md#the-streams-401-challenge). |
| `/listen.pls` `/listen.m3u` | Controller `:7701` | Playlist files for hardware radios / VLC. Keep the path unchanged: they are controller routes served at the **root**, not under `/api`. |
| `/api/*` | Controller `:7701` | Strip the `/api` prefix (Caddy `handle_path`). |
| everything else | Web `:7700` | |

A path-prefix rule matching `^/stream` covers the stream row and any mount
added later. Splitting the player across two hostnames is a different job —
it needs a web rebuild with `NEXT_PUBLIC_*` pointing at each.

Copy-paste nginx, Nginx Proxy Manager, Traefik, and Cloudflare Tunnel
configurations live in [Reverse-proxy recipes](reverse-proxy.md).

### `docker-compose.dev.yml` — local development

For local hacking. The same services as prod without Caddy and Web. The web UI runs **outside Docker** as a Next.js dev server
(`npm run dev` on :7700) so JSX edits hot-reload instantly.
`controller/src/`, `radio.liq`, and `sounds/` are **bind-mounted** so
editing the controller, the mixer script, or dropping in new audio doesn't
need a rebuild — the controller container runs under `tsx watch`.

```bash
docker compose -f docker-compose.dev.yml up -d   # broadcast, controller, analyzer, router
cd web && npm run dev                             # web UI on :7700, separate process
```

State lives at `./state/` (repo-local).

---

## Two independent choices

Setting up SUB/WAVE is two separate decisions:

1. **How do the files get on disk?** — either `curl` two files (no-clone) or `git clone` the repo (cloned).
2. **How do you finish configuration?** — either the **browser wizard** at `/onboarding`, or the **CLI wizard** via `npm run setup`.

Almost every combination is valid:

|  | Browser wizard (`/onboarding`) | CLI wizard (`npm run setup`) |
|---|:---:|:---:|
| **No-clone** (curl two files) | ✓ | — (no code on disk) |
| **Cloned** (git clone) | ✓ | ✓ |

The browser wizard is just an HTTP surface on the controller — it doesn't care how the stack got there. The CLI wizard needs the code present, so it's cloned-installs only.

### No-clone install + browser wizard

The headline path. Two `curl`s, three env vars, then a browser wizard.

```bash
mkdir subwave && cd subwave
curl -O https://raw.githubusercontent.com/perminder-klair/subwave/main/docker-compose.yml
curl -O https://raw.githubusercontent.com/perminder-klair/subwave/main/.env.example
mv .env.example .env
$EDITOR .env                                  # set ADMIN_USER, ADMIN_PASS, SITE_URL
docker compose up -d
open https://your-host/onboarding             # browser wizard finishes setup
```

### Cloned install + browser wizard

Same browser wizard, just from a local clone (handy when you want the operator console + scripts but prefer clicking to typing).

```bash
git clone https://github.com/perminder-klair/subwave.git
cd subwave
./scripts/setup.sh                            # scaffolds 3-var root .env + state/
docker compose up -d --build                              # prod (builds images locally)
# or for dev:
docker compose -f docker-compose.dev.yml up -d && (cd web && npm run dev &)
open http://localhost:7700/onboarding
```

### Cloned install + CLI wizard

Best when you're on a remote SSH session, scripting an install, or just prefer the terminal.

```bash
git clone https://github.com/perminder-klair/subwave.git
cd subwave
npm install
npm run setup                                 # pick mode, answer prompts, done
```

The CLI wizard prompts for mode (dev / prod / prod-byo), runs preflight (node, docker), collects Navidrome + LLM + admin creds + SITE_URL (prod only) + timezone, then brings the stack up and renders jingles. To play from Jellyfin, Plex, a source plugin or the demo library instead, choose it in the browser wizard or Admin → Music source afterwards; the CLI wizard asks only for Navidrome.

### What every path writes to

All three paths converge on the same files:

- `state/setup-config.json` — the music source (Navidrome creds, or the router's selected sources) + the "setup complete" timestamp
- `state/secrets.env` (mode 0600) — cloud LLM/TTS API keys
- `state/settings.json` — DJ persona, jingle ratio, TTS choices (via the existing admin settings flow)
- root `.env` — `ADMIN_USER`, `ADMIN_PASS`, `SITE_URL`, `TZ`, etc.

Env vars in `.env` always win when set — the wizards only fill in fields env doesn't supply.

---

## The two wizards, side by side

| | CLI wizard (`npm run setup`) | Browser wizard (`/onboarding`) |
|---|---|---|
| Where it runs | Your terminal | A browser, anywhere on the network |
| Requires | Node 20+, npm, a cloned repo | A browser + the stack up |
| Collects | Mode + Navidrome + LLM + admin + SITE_URL + TZ | Music source (Navidrome, Jellyfin, Plex, a plugin or the demo library) + LLM + TTS + DJ persona + jingles |
| Probes | Live (Navidrome ping, LLM tag call from the host) | Live (via controller endpoints and the music router, run inside the container) |
| Persists to | `state/setup-config.json`, `state/secrets.env`, `.env`, POST `/settings` | Same |
| Renders jingles | Optional final step | One-click button on the Jingles step |
| Bypass with | `node bin/subwave setup` (skips npm's buffering) | Visit `/onboarding` after the stack is up |

**They write the same files.** Use whichever fits the situation — terminal during a remote SSH session, browser when you'd rather click than type, or both at different times (the second one detects what the first one wrote and skips the redundant prompts).

---

## Day-to-day

Once installed, these are the everyday commands:

```bash
# Operator console (cloned installs)
npm start                       # status + menu
npm start -- status             # snapshot of stack + now-playing + recent events
npm start -- doctor             # full diagnostic sweep
npm start -- logs controller    # tail one service
npm start -- restart broadcast  # plain restart (radio.liq is bind-mounted in dev)
npm start -- restart controller # prod: rebuild + recreate (source is COPY-d at build)

# Updates (cloned prod installs)
./scripts/update.sh             # git pull + rebuild changed services + recreate

# Render station idents
./scripts/generate-jingles.sh   # writes WAVs into state/jingles/

# Health probe (cron-friendly, exits 0/1)
./scripts/health-check.sh
```

For no-clone installs, the equivalents are:

```bash
docker compose logs -f controller   # logs
docker compose up -d                # restart after .env edit
docker compose pull                 # pull newer images
docker compose up -d                # recreate with new images
```

…or visit `/admin` (after signing in with `ADMIN_USER` / `ADMIN_PASS`) for
the graphical operator UI.

---

## Replacing music files

Navidrome builds a track's id from its path, so a file replaced at the same path
looks like the same track, with the old file's analysis. A tagger run or a
reconcile spots the replacement and clears that analysis, so the next analysis
run measures the new audio. Tags, the year and plays stay.

It looks for a changed file size, and on Navidrome for a file dated after the
track was last measured. Navidrome has to have re-read the file first, and a
replacement that keeps its folder's date is only seen by a full scan.

### When a replacement is held

A tag editor's "save all", or a restore that reset file dates, makes a whole
library look replaced. So above 200 tracks or 2% of the library, whichever is
larger, a walk clears nothing, logs a warning, and leaves a banner on the admin
Library page saying the files are on hold. The banner stays after the run ends,
until the next run starts. Until you answer, every walk finds the same files
again and raises it again, and any real replacement waits with them.

**The audio did not change** (only tags or dates did). Accept the files. This
keeps their analysis and stems, and they are not found again:

```bash
curl -u "$ADMIN_USER:$ADMIN_PASS" -X POST https://radio.example.com/api/library/reconcile \
  -H 'Content-Type: application/json' -d '{"acceptReplaced": true}'
```

**The files really were replaced.** Confirm the clear. This throws away their
analysis and stems, and measuring them again can take days on a large library:

```bash
curl -u "$ADMIN_USER:$ADMIN_PASS" -X POST https://radio.example.com/api/library/reconcile \
  -H 'Content-Type: application/json' -d '{"confirmReplaced": true}'
```

Then start an analysis run from the admin Library page. To clear and measure in
one go, send the same body to `/api/tag-library` instead, for a full tagger run.
That run needs embeddings on, and stops before the walk without them.

**Some of each.** The hold message says how the files were found, for example
`67 by size, 222 by change time`. A file whose size stayed the same but whose
change time moved is almost always a tag write in place: Lidarr's "keep in sync
with MusicBrainz", or a tagger "save all" that fits the existing padding. A file
whose size changed is often a real replacement, such as a quality upgrade at the
same path or a re-rip. To clear the files whose size changed and keep the
analysis of the rest:

```bash
curl -u "$ADMIN_USER:$ADMIN_PASS" -X POST https://radio.example.com/api/library/reconcile \
  -H 'Content-Type: application/json' -d '{"confirmReplaced": "size"}'
```

`{"acceptReplaced": "time"}` is the same answer. `{"confirmReplaced": "time"}`
is the other way round: it clears the change-time files and keeps the files
whose size changed. A file found both ways counts as a size change. If two
answers disagree about one kind of file, it is accepted, since that loses
nothing: naming both (`--confirm-replaced=size --confirm-replaced=time`) accepts
everything, not clears it, so use the bare `--confirm-replaced` to clear all.
Any other value is no answer: a held walk stays held, and below the threshold
the files clear as they would with no answer at all. On the command line the
value may follow a space too (`--confirm-replaced size`). While a run
is held, `GET /api/library/tagger` has the split as `tagger.replacedHold`
(`{"bySize": 67, "byChangeTime": 222}`), until the next run starts.

These answers cover every file the walk finds that time, not just a held batch.
A named answer counts even when nothing is held: below the threshold, files
nobody answered for are cleared, as they always were, while
`{"acceptReplaced": "time"}` keeps the change-time ones. Only one run happens
at a time, and a request made during another answers 409. The same answers
work from inside the controller container, as flags:

```bash
docker compose exec controller npx tsx src/music/tag-library.ts --reconcile-only --accept-replaced
docker compose exec controller npx tsx src/music/tag-library.ts --reconcile-only --confirm-replaced
docker compose exec controller npx tsx src/music/tag-library.ts --reconcile-only --confirm-replaced=size
```

### What it can miss

Each of these only affects a replacement of exactly the same size. A different
size is found once the track has a stored size to compare with: the first walk
after an upgrade only stores it, and a server that reports no sizes never does.

- **An old file date.** A file copied with `cp -p` or `rsync -t`, moved in with
  `mv`, or restored from a backup keeps its date. If that date is older than the
  newest change the last walk saw, less 6 hours, it isn't read.
- **Navidrome on a large library.** It stops answering past about 51,000 rows of
  this list, so an older change isn't reached. A walk logs when its read was
  partial.
- **A server other than Navidrome.** Only Navidrome reports change times.
- **Navidrome over plain http on a public address.** Reading change times needs
  the password, which the station only sends over https or to a local address.
  The Doctor says so under "real file paths".

---

## State layout

Everything that survives `docker compose down` lives in `state/`:

| File / dir | Written by | What it's for |
|---|---|---|
| `setup-config.json` | Wizards | Navidrome creds + setup-complete timestamp |
| `secrets.env` (0600) | Wizards | Cloud LLM/TTS API keys, sourced into the controller's `process.env` on boot |
| `settings.json` | Admin UI / wizard | DJ personas, shows, schedule, TTS choices, weather location |
| `icecast-secrets.env` | `subwave-broadcast` image | Auto-generated Icecast passwords on first boot (mode 0600 — only the root broadcast entrypoint + controller read it) |
| `session.json` + `sessions/` | Controller | Live DJ session + archived past sessions |
| `queue.json` | Controller | Track queue snapshot (survives a controller restart) |
| `jingles/`, `jingles.m3u`, `jingles.json` | Controller / `generate-jingles.sh` | Rendered station idents |
| `voice/` | Controller | TTS WAVs rendered for each spoken segment |
| `archive/` | Liquidsoap | Hourly MP3 archive (`YYYY-MM-DD/HH-00.mp3`) |
| `logs/` | Controller + Liquidsoap | Event logs |
| `stems/` | Analyzer | Cached Demucs stem windows for stem-blend transitions — byte-budgeted by `audio.stemCacheGb` (Settings → Stems) |
| `stem-cache-usage.json`, `stem-cache-usage.journal` | Controller + tagger | The stem cache's stored size, so the hourly sweep need not walk it, and the journal of stem-folder changes that keeps it true. Not backed up (re-measured on the next walk); safe to delete, which costs one walk |
| `transitions/` | Analyzer | Rendered stem-blend clips (swept after ~1h) |
| `next.txt`, `jingle-now.txt`, `say.txt`, `intro.txt`, `auto.m3u`, `now-playing.json` | Controller ⇄ Liquidsoap | File-based IPC (see `CLAUDE.md`) |

Back up `state/` to back up everything. Don't `git clean -dffx` without
checking — `state/` lives inside the repo by default (`STATE_DIR=./state`)
and contains all of the above.

Docker's images are outside `state/`, and they grow too: an update never deletes
the release it replaced, so old SubWave images can outweigh everything above (one
station had 167 GB of them). `subwave doctor` reports how much there is, and
`subwave update --prune` (or `SUBWAVE_PRUNE_ON_UPDATE=1` in `.env`) removes the
releases older than the one before the running release
([Old images](updating.md#old-images)). On a clone, `docker builder prune` clears
the build cache, which nothing here touches.

### Putting the stem cache or the archive on another disk

`stems/` and `archive/` are the two dirs that grow without bound — the stem
cache to whatever `audio.stemCacheGb` allows (up to 1 TB), the archive by
about 1.4 GB a day at 128 kbps. Both are usually the reason someone wants
part of `state/` on a bigger, cheaper disk.

Set `STEMS_DIR` in `.env` to the host folder you want to use. Compose mounts
that folder into all three services at one fixed container path and hands them
that path as `SUBWAVE_STEMS_DIR`, which is what the controller resolves the
cache against:

```dotenv
# .env
STEMS_DIR=/mnt/bigdisk/subwave-stems
```

Move what is already cached across first — nothing migrates it for you, and
the old copy is simply orphaned where it sits:

```sh
docker compose down
mv state/stems/* /mnt/bigdisk/subwave-stems/    # multi-station: state/stations/<id>/stems
docker compose up -d
```

If the stack is already on the new setting, recreating the three services is
enough:

```sh
docker compose up -d --force-recreate broadcast controller analyzer
```

If `STEMS_DIR` is unset, the cache remains at `${STATE_DIR:-./state}/stems` —
removing the line is a clean undo.

**Multi-station installs get a folder per station under it**
(`/mnt/bigdisk/subwave-stems/stations/<id>/`). Compose cannot read
`state/stations/active.json`, so the mount has to address the install rather
than the station; the per-station segment is re-appended on the other side.
It has to stay split, because Navidrome credentials are per-station: two
stations can index different libraries, and this cache is keyed by track id
alone.

Before you do it, know this:

- **Mount it in the controller *and* the analyzer, at the identical path.**
  The controller hands the analyzer a filesystem *path*, not audio (the same
  fast handoff a remote analyzer can fall back from for ordinary analysis, but
  not for stem output — see
  ["Running the analyzer on another machine"](tts-heavy.md)). A stems mount
  that only one of them can see fails every write.
- **Ownership sorts itself out on boot.** A fresh bind mount lands root-owned
  and the analyzer runs as uid 10001, so it could not write there. The
  broadcast entrypoint now opens `stems/` and `transitions/` to mode 777 on
  every boot, exactly as it already did for `voice/`, `sfx/` and the rest —
  and, when `STEMS_DIR` is set, the relocated root as well, which the in-state
  loop never reaches.
- **What the analyzer writes inside the cache stays deletable.** The
  per-track folders (`stems/<id>/`) and the stem files are created 777 / 666
  whatever the analyzer's umask, so a controller that is a different user on
  the share (a remote analyzer, or NFS squashing root to `nobody`) can still
  evict them. Before, they came out 755 / 644 and eviction failed with
  `dir delete(s) failed — check ownership/permissions on state/stems`; a
  `umask 0000` override on the analyzer's command was the workaround, and can
  go.

  Folders already on disk keep their old mode, because a cached track is not
  written again. If you saw that error, open them once after upgrading, from
  inside the analyzer, which is the user that owns them. Run this wherever the
  analyzer runs. With a remote analyzer that is the GPU host, not the station:
  `ANALYZER_REPLICAS=0` removes the station's `analyzer` container, and the
  [compose file on the GPU host](tts-heavy.md#running-the-analyzer-on-another-machine)
  uses the same service name and mount, so the command is the same:

  ```sh
  docker compose exec analyzer find /var/sub-wave/stems -mindepth 1 -type d ! -perm 777 -exec chmod 777 {} +
  ```

  On a multi-station install without `STEMS_DIR`, run it once per station on
  `/var/sub-wave/stations/<id>/stems`. A `chmod` error names a folder the
  analyzer cannot change: run `chmod 777` on it as root on the machine that
  holds the files (the file server, on NFS). Until a stuck folder is opened the
  sweep leaves it out of the budget check and warns, but its bytes still count
  as used. A folder the sweep's permission check catches costs no other track.
  One that passes the check and then refuses its delete leaves the budget check
  only when that delete fails, so the tracks the sweep deleted before reaching
  it may have gone in its place. A cache held over budget by stuck folders alone
  writes no new stems.
- **Transition clips are not part of this cache.** The rendered clips live in
  `state/transitions` (multi-station: `state/stations/<id>/transitions`), so
  `STEMS_DIR` does not move them and they do not count against the stem
  budget. The analyzer writes them 666 too. The controller's hourly sweep
  removes any clip over an hour old, unless it is still queued for a seam that
  hasn't aired.
- **A mount that refuses `chmod` no longer stops the station.** Read-only
  binds, some NFS exports and exFAT/NTFS disks won't take the permission
  change. That used to abort the broadcast entrypoint before Icecast started,
  which compose reported as `dependency failed to start: container
  sub-wave-broadcast is unhealthy` and nothing else (#1300 bug 10). It now
  warns, naming the path, and boots:

  ```
  broadcast: WARNING state dir /var/sub-wave/stems is mode 755 and chmod could not
  change it — the controller and analyzer containers write there as other uids;
  chown/chmod it on the host
  ```

  Fix it on the host (`chown -R 10001 /mnt/bigdisk/subwave-stems`, or mount
  the share with the right `uid=`/`gid=` options) — a stem cache the analyzer
  can't write just means transitions fall back to a plain crossfade, but the
  same warning on `voice/` or `logs/` is worth acting on.
- **An unmounted share is not read as an empty cache.** The cache root
  carries a marker file, `.subwave-stems`, written the first time the analysis
  pass uses the cache (an existing cache gets one on its next pass). If the
  share is not mounted, the mount point is still there with no marker and no
  stems in it while the library still has stems recorded, so the controller
  treats the cache as offline: no stems are written, backfilled or swept, the
  analysis pass and the hourly sweep log why, and the doctor warns. Mount the
  share and everything resumes. An analyzer on another machine checks the
  same marker on its own mount before writing. If you emptied the cache on
  purpose and want to start again, create the file yourself:
  `touch /mnt/bigdisk/subwave-stems/.subwave-stems`.

---

## Configuration precedence

Three places config can come from. They win in this order:

1. **Env vars in the root `.env`** — `NAVIDROME_URL=…`, `ANTHROPIC_API_KEY=…`, etc.
2. **`state/setup-config.json`** (Navidrome) and **`state/secrets.env`** (API keys) — what the wizards write
3. **Built-in defaults** in `controller/src/config.ts`

So an operator who wants 12-factor-style deploys can put everything in
`.env` and never run a wizard. The wizard exists for everyone else.

For runtime config (DJ personas, jingle ratio, crossfade duration, TTS
engines, shows, schedule) — that's `state/settings.json`, edited live via
the admin UI at `/admin/settings`. No env-var equivalent for those; they
need to be UI-managed because the schema is too rich for env vars.

---

## When to pick what

| You're… | Install style | Wizard |
|---|---|---|
| Bootstrapping a new homelab box | No-clone prod | Browser at `/onboarding` |
| Demoing on a Mac before a real deploy | Cloned dev | Either — CLI is faster to drive, browser shows you the actual UI |
| Adding a feature to the controller | Cloned dev (web via `npm run dev` for hot-reload) | Either |
| Already running Traefik / nginx / Caddy | No-clone byo-proxy *or* cloned byo-proxy | Browser, or CLI if cloned |
| Want every config knob in env files for CI | Cloned prod | Skip both — hand-edit `.env` and `state/setup-config.json` |
| Remote SSH session, no port-forward set up | Cloned (any mode) | CLI — it's in the same terminal |
| Recovering a backup | Either install style | Skip both — restore `state/` first, then `docker compose up -d`. Wizards detect `setup-config.json` and stay out of your way. |

---

## Real listener IPs behind a proxy

Admin → **Listeners** shows one row per connection, with an IP. Behind a reverse
proxy, that IP is the *proxy's* — the `172.x` container address of the bundled
Caddy — because the proxy is the only peer Icecast ever talks to.

Icecast will believe the `X-Forwarded-For` header, but only from proxies you name
explicitly. Two facts about the Icecast build shipped here (icecast-KH 2.4.0-kh22)
shape how you configure it:

- **It matches on an exact IP.** A CIDR like `172.16.0.0/12` is accepted without
  any error and then silently never matches. There is no "trust this subnet".
- **It reads the left-most entry** of the forwarded chain, which is the original
  client — correct even though Caddy appends its own peer on the way through.

One consequence of the left-most read: when Cloudflare fronts the stack (proxied
DNS, or a tunnel you run yourself), a client can seed its own `X-Forwarded-For`
and Cloudflare *appends* the real IP rather than replacing it — so the left-most
entry, and the row in the Listeners table, is whatever the client claimed. Treat
the IPs as advisory in that setup. The `subwave tunnel` one is the exception:
Caddy's tunnel listener replaces the chain with the address Cloudflare set
(below). Listener *counts* are unaffected either way (they never
key on IP), and direct-to-Caddy connections can't spoof (an untrusted peer's
header is discarded and rewritten).

### Bundled Caddy (default compose)

Nothing to do for the steady state: the broadcast container resolves `caddy` by
name every time it starts, so listener rows are correct after the first restart.

The gap is the *first* cold `docker compose up` — Caddy waits on broadcast's
healthcheck, so it isn't running yet when broadcast renders its config, and rows
read as the proxy IP until the next bounce. If you want it right immediately, pin
the edge to a static address and name it:

```yaml
# docker-compose.yml
services:
  caddy:
    networks:
      default:
        ipv4_address: 172.20.0.100

networks:
  default:
    ipam:
      config:
        - subnet: 172.20.0.0/24
```

```bash
# .env
ICECAST_TRUSTED_PROXY_IPS=172.20.0.100
```

Pick a subnet that isn't already allocated on the host — `docker compose up` fails
with a pool-overlap error if it collides, and `docker network ls` plus
`docker network inspect` will tell you what's taken.

### Your own proxy (`docker-compose.byo.yml`)

There's no bundled edge to resolve, so set the address your proxy reaches Icecast
from. On a host-network nginx that's usually the Docker bridge gateway:

```bash
ICECAST_TRUSTED_PROXY_IPS=172.17.0.1
```

If you're unsure what Icecast is actually seeing, the current (wrong) IP in the
Listeners table *is* the address to trust.

### Cloudflare Tunnel

**With `subwave tunnel`, nothing to configure.** The CLI runs `cloudflared` on
the compose file's tunnel network, which holds only it and Caddy, against
Caddy's tunnel listener on `:8080`, which isn't published. That listener trusts
only the tunnel network's container range (never its gateway, which is how this
host reaches a container), and there it takes the listener's address from
`CF-Connecting-IP` (which Cloudflare sets itself, where it appends to a
client's `X-Forwarded-For`) and hands it on as the whole `X-Forwarded-For`. Any
other peer that reaches it, a container on the compose network, is its own
client, and its `CF-Connecting-IP` is dropped. The controller and Icecast both
see each listener apart, with no `TRUST_CF_CONNECTING_IP` and no
`private_ranges`. The public listener on `:80` still trusts no private or
loopback address, so the LAN and the host itself can't forge either header
(a rootless Docker or Podman port forwarder that delivers host-port traffic
from `127.0.0.1` lands there, not on the tunnel listener).
[reverse-proxy.md](reverse-proxy.md#with-the-subwave-cli) covers the dashboard
address, the network's addresses and moving a tunnel from an older CLI.

**Running `cloudflared` yourself**, you can do the same: run it with
`--network sub-wave-tunnel-net` and point it at `http://caddy:8080`.
Otherwise a tunnel needs one extra step, because there are two hops to fix
rather than one. `cloudflared` runs as its own container, so the peer reaching
Caddy is a private
Docker address — not one of the Cloudflare ranges `docker/Caddyfile` trusts — and
Caddy discards the forwarded header it arrived with. Append `private_ranges` to
the public listener's `trusted_proxies` list so Caddy keeps it:

```caddy
servers :80 {
    trusted_proxies static \
        173.245.48.0/20 ... 2c0f:f248::/32 \
        private_ranges
}
```

then configure the Icecast hop as above.

> **Weigh this one.** Trusting private ranges means anything that can reach Caddy
> from private address space can forge `X-Forwarded-For` — which fakes rows in the
> Listeners table *and* defeats the controller's per-IP rate limiting, since that
> keys on the left-most entry. Fine when the tunnel is the only way in; not fine
> when the host port is also exposed to a shared LAN.

That's what `TRUST_CF_CONNECTING_IP` is for. It doesn't replace `private_ranges`
above — the Listeners table still needs that for Icecast's own IP display — but
it undoes the damage the blockquote describes for the controller's side: set
`TRUST_CF_CONNECTING_IP=1` in the root `.env` and `clientIp()` — the identity
every per-IP gate keys on — reads `CF-Connecting-IP` instead of
`X-Forwarded-For`. Cloudflare sets that header itself from the real edge
connection; a client can't seed it the way it can seed a chain that a
private-range peer is now trusted to pass through untouched. The bundled Caddy
drops a `CF-Connecting-IP` from any peer its public listener doesn't trust, so
there only a Cloudflare edge, or a peer you trusted yourself, can deliver one.
A proxy of your own must do the same before you set it. **Leave it unset
(the default) for every other topology on this page** — on the bundled-Caddy
and BYO setups above, `trusted_proxies` names only Cloudflare's own ranges or
your proxy's fixed address, so Caddy already replaces a client-supplied
`X-Forwarded-For` for any peer it doesn't trust, and the left-most entry is
already genuine; trusting the CF header there too would just add a second
forgeable one for no reason. Either way, both headers rest on the same
guarantee: the origin is reachable *only* through the edge that sets the one
you trust.

*(Thanks to the community member who worked this out and wrote it up on Discord.)*

### All-in-one image

Nothing to configure — Caddy is in the same container, so loopback is trusted
automatically.

---

## Listener country on the Stats page

Admin → **Stats** rolls listener sessions up by country. That geography comes
from whatever the edge could work out, resolved as a chain — each link is tried
only when the one before it came up empty:

1. **`CF-IPCountry`.** Cloudflare sets it on every request it proxies. Nothing to
   configure, and it is why the column has always been populated on the default
   topology (Cloudflare in front of the bundled Caddy).
2. **A header you name.** Most reverse proxies can add one — nginx with a GeoIP2
   module, Traefik behind a CDN, Cloudflare Tunnel with a transform rule. Put its
   name in Admin → Settings → Broadcast & mixer → **Listener country → Country header**
   (`stream.countryHeader`). Empty by default.
3. **An offline GeoIP database.** Admin → Settings → Broadcast & mixer → **Listener
   country → GeoIP database** (`stream.geoipDbPath`), or `GEOIP_DB_PATH` in the
   environment, which wins. See below.

If none of them answers, the country is simply left out of the rollup — the
Stats page shows the sessions without geography. **Nothing here can fail a
request**: this runs inside the player's first-load beacon, so a header that
isn't a country, a database that can't be read, an address that isn't in the
tree — each is a miss that falls through, never an error.

### Supplying a GeoIP database

Nothing is bundled. Every IP-to-country database is a licensed download with its
own attribution terms, so you fetch one yourself. Any file in **MaxMind's MMDB
format** works, which includes the free tiers of all three of the usual sources:

| Database | Cost | Notes |
| --- | --- | --- |
| [MaxMind GeoLite2 Country](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data) | Free, account + licence key | Weekly updates; attribution required |
| [DB-IP IP-to-Country Lite](https://db-ip.com/db/download/ip-to-country-lite) | Free, no account | Monthly; CC-BY 4.0 attribution |
| [IP2Location LITE DB1](https://lite.ip2location.com/database/db1-ip-country) | Free, account | Monthly; attribution required |

Put the `.mmdb` file somewhere the **controller** container can read — the state
dir is already mounted, so that is the easy answer:

```bash
mkdir -p state/geoip
curl -fsSL 'https://download.db-ip.com/free/dbip-country-lite-2026-09.mmdb.gz' \
  | gunzip > state/geoip/country.mmdb
```

Then point the station at it. Either set it in the admin UI, or — for AIO/Unraid
and anywhere you prefer environment config — put it in the root `.env`:

```bash
# .env — path as the CONTROLLER container sees it
GEOIP_DB_PATH=/var/sub-wave/geoip/country.mmdb
```

`docker compose up -d controller` to pick the variable up. The database is read
once, on the first beacon after a restart; a refreshed file needs a controller
restart to take effect. If the path is wrong, the controller logs one line
naming it and carries on with the header links:

```
[geoip] cannot read /var/sub-wave/geoip/country.mmdb: ENOENT … — listener country falls back to headers only
```

A note on order: the chain asks the database only when neither header answered,
so configuring one behind Cloudflare costs nothing. `XX` (Cloudflare's own
"couldn't tell") and `T1` (Tor exit) count as *not answering*, which is exactly
when a fallback is worth having.

---

## Exporting the LLM call log

Admin → **Debug** → *LLM recent calls* keeps the last 120 model calls since the
controller started: the prompts, the tool trail, the response, the latency and
the token usage. **Export JSON** downloads all of them as one document;
**NDJSON** writes one call per line, for `jq` and `grep`:

```bash
# every call that failed, newest first
jq -c 'select(.ok == false) | {t, kind, model, error}' subwave-llm-calls-*.ndjson

# how long each pick took
jq -r 'select(.kind == "djAgentPick") | [.t, .ms, .model] | @tsv' subwave-llm-calls-*.ndjson
```

The file holds exactly what the panel shows — same admin credential, same
records, no extra fields and no extra filtering. That also means it holds
whatever your prompts hold (persona souls, house rules, track metadata, listener
request text), so read one before attaching it to a public issue. The ring is
in-memory and since-boot: a restart empties it, and call 121 pushes call 1 out.

---

## What's intentionally not included

- **A fully arm64 stack.** The split-stack core — `subwave-{caddy,broadcast,controller,web}` — and the lean `subwave-analyzer` ARE published for `linux/arm64` as well as `linux/amd64`, so a Pi 5 / arm64 NAS runs them natively (Dockerfile.controller picks its Piper build off `$TARGETARCH`; Kokoro/onnx have arm64 wheels). What is amd64-only: the `subwave-aio` all-in-one images (the bundled Next.js build fails its arm64 cross-build under QEMU), `subwave-tts-heavy` (Chatterbox), and the heavy/CUDA analyzer variants. On arm64, run the split stack and leave those opt-ins off — or set `DOCKER_DEFAULT_PLATFORM=linux/amd64` and accept emulation.
- **Multi-host / k8s.** SUB/WAVE is a personal radio station — one Icecast mount, one broadcast. Scaling horizontally would mean per-listener streams, which defeats the design.
