---
name: subwave-deploy
description: Set up, deploy, or update SUB/WAVE (a personal internet radio station). On a fresh checkout, runs scripts/setup.sh, brings the stack up, hands the operator to the /onboarding wizard for their music source and LLM, and generates jingles. On an already-running stack, pulls the latest, rebuilds only the Docker services whose code actually changed, recreates them, and verifies the stream is on-air. Use this skill any time the user wants to install, set up, bootstrap, deploy, update, sync, redeploy, refresh, restart, or "pull and restart" SUB/WAVE — including phrases like "set up subwave", "install subwave", "first boot", "bootstrap the radio", "pull subwave", "update the radio", "deploy subwave", "rebuild controller", "restart sub-wave", "redeploy after pull", "git pull and restart as needed", "check if the stream is healthy", or simply "deploy" / "install" / "set up" while in the subwave repo. Trigger proactively whenever the user is working in the subwave repo and mentions setting up, installing, deploying, updating, rebuilding, restarting, or checking the running stack — even if they don't name the skill. Free to pull, rebuild, recreate, generate jingles, and run health probes; confirm before destructive ops like wiping `state/`, removing volumes, full `down -v`, or overwriting an existing root .env or the saved setup in state/.
---

# SUB/WAVE deploy

Bring the SUB/WAVE radio stack up — from a fresh checkout or from an already-running install — with the minimum churn the situation needs. A first-time setup takes a few minutes (build + first jingle render). A clean update with no rebuild takes seconds; a full rebuild a minute or two.

The user has authorised free action on this hot path — `scripts/setup.sh`, `git pull`, `docker compose build`, `up -d`, `generate-jingles.sh`, log scans, health probes. Pause and confirm only for the genuinely destructive moves listed at the bottom.

## The five facts the workflow turns on

1. **The compose file sets the shape.**
   - `docker-compose.dev.yml` — dev variant: broadcast (icecast2 + liquidsoap), controller, analyzer, music router. Web runs separately via `npm run dev`. State at `./state`.
   - `docker-compose.yml` — production single-host: adds `web` and `caddy`. **Only Caddy binds a host port.** State at `${STATE_DIR:-<repo>/state}` — repo-local by default, same as dev.
   - `docker-compose.byo.yml` — prod without `caddy`, for an operator's own reverse proxy. Web, controller and Icecast bind `7700`–`7702`.
   - All three share one compose project name, so `ps` under the wrong file can still list the running containers. The file they were launched from is the `com.docker.compose.project.config_files` label (Step 0). Caddy maps to host port `${CADDY_PORT:-7700}` (`0.0.0.0:7700->80/tcp` by default). Always read the actual port from `ps`, never hardcode — operators can override via `CADDY_PORT` in the root `.env`.

2. **Controller and Broadcast COPY their assets at build time, they do not bind-mount them in prod.** `docker compose restart <svc>` reruns the *same baked-in code/config* and does nothing for source changes. Source changes need `up -d --build <svc>`. This is the single most common deploy mistake. (Liquidsoap lives inside the broadcast image, so `radio.liq` edits in prod also need `--build broadcast`, not a plain restart.)

3. **Dev hot-reloads.** The controller runs under `tsx watch` on a bind-mounted `controller/src`, and web under `npm run dev`; `radio.liq` is bind-mounted too and needs a `broadcast` restart. Web in prod is a built standalone image and needs `--build` on any `web/**` change.

4. **The IPC between Controller and Broadcast (liquidsoap side) is file-based** through the shared `state/` (mounted at `/var/sub-wave`). When you recreate one of them, in-flight `next.txt`/`say.txt`/`now-playing.json` may be mid-write — accept a few-second blip; don't keep recreating to "fix" it. **But there is a worse failure here, and it has bitten in production:** a near-simultaneous recreate of *both* `controller` and `broadcast` (which is exactly what `up -d --build controller web` triggers, because the `depends_on` graph also recreates `broadcast`) can have Liquidsoap pick up a bad/empty IPC request and **wedge a source into a `fail`/`blank` loop**. The result is silent but invisible: `/api/health` still says `on-air`, `/stream.mp3` still flows bytes, `/api/now-playing` still rotates tracks — but the audio is digital silence (~-91 dB). The cure is a plain `docker compose ... restart` (no rebuild — code is already baked in); it clears the wedged source state. The detector is an **audio-level probe**, not the health endpoint — see Step 5.

5. **Compose rebuilds dependencies, but should no longer recreate them.** `up -d --build controller` also BUILDS `broadcast` (the controller `depends_on` it). Before the compose files set `provenance: false` / `sbom: false`, BuildKit's per-build attestation gave that unchanged, cached image a new id on the containerd image store, so compose recreated the mixer and dropped every listener on a controller-only deploy. With the attestation off the rebuild is byte-identical and broadcast stays up. If broadcast IS recreated with no `liquidsoap/`, `sounds/` or `docker/` change, compare `docker inspect sub-wave-broadcast -f '{{.Image}}'` before and after — a new id with an old `Created` time means the build stopped being reproducible again.

## Workflow

This skill is checked into the SUB/WAVE repo. `$REPO` below is the repo root —
derive it once, don't hardcode it:

```bash
REPO=$(git -C "<this skill's base directory>" rev-parse --show-toplevel)
```

`<this skill's base directory>` is the absolute path shown as "Base directory
for this skill" when the skill loads. Shell state does not persist between
commands, so re-derive `$REPO` (or substitute its value) in each block below.

### Step 0 — Detect the install state

Before anything else, figure out which mode you're in. Three possibilities:

```bash
cd "$REPO"

# Are containers up?
RUNNING_PROD=$(docker compose -f docker-compose.yml ps -q 2>/dev/null)
RUNNING_DEV=$(docker compose -f docker-compose.dev.yml      ps -q 2>/dev/null)
# Which file were they launched from?
docker ps --filter name=sub-wave --format '{{.Names}} {{.Label "com.docker.compose.project.config_files"}}'

# Has setup.sh been run, and has a wizard finished?
[ -f .env ] && echo "root .env present"

# Resolve the real STATE_DIR. Compose reads the root .env itself; your shell
# does NOT, so derive it, falling back to the repo-local default.
STATE_DIR=$(grep -E '^STATE_DIR=' .env 2>/dev/null | cut -d= -f2- | tr -d '"')
STATE_DIR=${STATE_DIR:-state}
[ -f "$STATE_DIR/setup-config.json" ] && echo "configured ($STATE_DIR)"
```

Three modes:

- **Fresh checkout** — no containers, no root `.env`. Go to the **initial-setup path** (Steps F1–F4 below).
- **Configured but down** — the root `.env` and `setup-config.json` exist, but no containers running. Go to **first-boot path** (Steps B1–B3 below).
- **Running** — at least one container up. Go to the **update path** (Steps 1–6 below). This is the normal everyday case.

A user saying "set up subwave" or "first boot" almost certainly means fresh checkout; "deploy" or "pull and restart" almost certainly means running. When ambiguous, ask once.

---

### Initial-setup path — fresh checkout

#### F1 — Prerequisites

The host needs `docker` (with the `compose` plugin), `git` and `openssl` (`setup.sh` generates the admin password with it). `ffmpeg` is worth having: the health check measures the stream with it.

```bash
for c in docker git openssl ffmpeg; do
  command -v $c >/dev/null && echo "ok: $c" || echo "MISSING: $c"
done
docker compose version
```

If anything's missing, surface it. Don't auto-install system packages — that's a sudo-level human decision.

#### F2 — Run setup.sh

```bash
./scripts/setup.sh
```

Idempotent, and it never overwrites an existing `.env`. It creates `state/`, writes the root `.env` (`ADMIN_USER`, a random `ADMIN_PASS`, an empty `SITE_URL`, the host's `TZ`) and writes `web/.env.local` for `npm run dev`. Icecast passwords are generated by the broadcast container on first boot, into `state/icecast-secrets.env`.

For a public station, ask the user for `SITE_URL` and set it in `.env` before the first build. To relocate state, export `STATE_DIR` for the script **and** set it in `.env`. If the target needs sudo, surface that; don't run sudo without asking.

#### F3 — Boot the stack and finish setup

```bash
# Prod (single host with Caddy)
docker compose -f docker-compose.yml up -d --build

# OR Dev (no web container, no Caddy — runs npm run dev separately)
docker compose -f docker-compose.dev.yml up -d --build
```

First boot will spend a minute or two pulling images and compiling. Then send the user to `/onboarding` (prod: `http://<host>:7700/onboarding`), which collects the music source, LLM, voices and DJ persona, tests each connection, and saves them under `state/`. The login is `ADMIN_USER` / `ADMIN_PASS` from `.env`; point at the file rather than echoing the password. `npm install && npm run setup` is the terminal equivalent, for the user to run.

#### F4 — Generate jingles

The wizard can render these too. Otherwise, once the controller is up:

```bash
./scripts/generate-jingles.sh
```

This `docker compose exec`s into the controller and uses Piper to render the default set of station IDs into `${STATE_DIR}/jingles/`, then writes a fresh `jingles.m3u`. The script then sends the mixer `jingles.reload`, so the new renders are picked up without a restart.

After F4, fall through to **Step 5 — Verify** below.

---

### First-boot path — already configured, just not running

The state and env files exist (a previous setup ran, the operator brought the stack down deliberately or after a reboot). No bootstrapping needed; just `up` it.

#### B1 — Sanity-check before booting

```bash
docker info >/dev/null  # daemon up?
[ -f .env ]              # written by setup.sh
```

If any of those are missing, fall back to the initial-setup path — something was wiped.

#### B2 — Up

```bash
docker compose -f docker-compose.yml up -d --build
```

`--build` is cheap when nothing changed (BuildKit short-circuits via cache). Including it covers the case where the operator's been editing source between sessions.

#### B3 — Jingles

```bash
# STATE_DIR derived from the root .env (see Step 0).
STATE_DIR=$(grep -E '^STATE_DIR=' .env 2>/dev/null | cut -d= -f2- | tr -d '"')
STATE_DIR=${STATE_DIR:-state}
[ -s "$STATE_DIR/jingles.m3u" ] || ./scripts/generate-jingles.sh
```

Only re-render if the M3U is empty. Re-rendering when it isn't is harmless but slow.

Fall through to **Step 5 — Verify**.

---

### Update path — stack is running

This is the everyday case. Steps 1 through 6 below are the deploy workflow.

### Step 1 — Locate the repo and detect the stack

```bash
cd "$REPO"

# Which compose file is live? Whichever has containers up.
docker compose -f docker-compose.yml ps
docker compose -f docker-compose.dev.yml      ps
```

For the rest of this skill, `COMPOSE` means whichever file is live. Almost always `docker-compose.yml`.

### Step 2 — See what's incoming

```bash
git fetch
git status -sb                          # branch tracking + dirty files
git log HEAD..@{u} --oneline            # commits about to be pulled
git diff --name-only HEAD..@{u}         # files about to change
```

- Local clean and zero incoming commits → skip to Step 5 (verify only).
- Uncommitted local changes → `git status` will show them. Don't `git pull` blindly over them. Surface to the user and ask whether to stash, commit, or abort.
- Diverged history (local ahead AND behind) → pause and ask; don't auto-merge or rebase.

### Step 3 — Map changed files to services

Run through the diff and bucket files into actions. Mapping table (paths are relative to repo root):

| Changed path                              | Action                                    |
|-------------------------------------------|-------------------------------------------|
| `controller/src/**`                       | DEV: nothing, `tsx watch` reloads. PROD: rebuild + recreate `controller` |
| `router/**`                               | rebuild + recreate `router`               |
| `docker/analyzer/**`, `docker/Dockerfile.analyzer`, `controller/scripts/*.py` | rebuild + recreate `analyzer` |
| `docker/Dockerfile.controller`            | rebuild + recreate `controller`           |
| `controller/package*.json`                | rebuild + recreate `controller`           |
| `liquidsoap/radio.liq`                    | DEV: `docker compose ... restart broadcast` — radio.liq is bind-mounted in dev. PROD: rebuild + recreate `broadcast` (baked into the image). |
| `docker/Dockerfile.broadcast`             | rebuild + recreate `broadcast`            |
| `docker/broadcast-entrypoint.sh`          | rebuild + recreate `broadcast`            |
| `web/**` (prod stack)                     | rebuild + recreate `web`                  |
| `web/**` (dev stack, separate `npm run dev`) | no docker action — hot-reloads in user's terminal |
| `docker/Caddyfile`                        | rebuild + recreate `caddy` (Caddyfile is baked into the image — no host bind mount in prod) |
| `docker-compose*.yml`                     | `docker compose ... up -d` (compose re-applies; will only recreate what diff-affected services) |
| `docker/icecast.xml.template`             | rebuild + recreate `broadcast` (template is baked into the image; the supervisor re-renders it at every container start) |
| `scripts/**` (other), `state/**` (excluding code), `.env.example`, `*.md` outside `controller/src` (its `.md` files are prompts, baked into the image) | no action needed (the example is never read at runtime; mention new keys) |
| `.env` at repo root                       | `docker compose ... up -d` to pick up new env values (compose detects env-changes and recreates affected services) |

If the diff is empty after categorising (e.g. only docs changed), the right answer is `git pull` and *no* docker action. Pull anyway so the working tree matches `origin` — it makes the next deploy faster.

### Step 4 — Pull, rebuild, recreate

```bash
git pull --ff-only
```

If `--ff-only` refuses (non-fast-forward), pause and ask — don't auto-rebase.

Then rebuild **only** the services from the mapping. Pass them all in one `up -d --build` call so compose orders them correctly:

```bash
# Example: controller and web both changed in prod stack
docker compose -f docker-compose.yml up -d --build controller web
```

Do not use `docker compose restart` for code changes — it will appear to succeed and silently run the old code (see Fact #2).

If you only need to apply a config change (Caddyfile, compose YAML, env), prefer the minimal command:

```bash
# Caddyfile edited - it's baked into the image, so rebuild + recreate
docker compose -f docker-compose.yml up -d --build caddy

# Compose YAML edited - let compose figure out what to recreate
docker compose -f docker-compose.yml up -d

# Icecast template edited - it's baked into the broadcast image, rebuild
docker compose -f docker-compose.yml up -d --build broadcast
```

### Step 5 — Verify

Run the bundled health-check script — it batches the canonical probes:

```bash
.claude/skills/subwave-deploy/scripts/health-check.sh
```

What healthy looks like:

- Every container in the live compose file (prod: `caddy`, `broadcast`, `controller`, `web`, `router`, `analyzer`, `docker-socket-proxy`; dev has no `caddy` and runs `web` as a host-side `npm run dev`) `Up` with no `(unhealthy)` or restarting.
- `GET /api/health` → `{"status":"on-air"}`.
- `GET /api/now-playing` → an object with `nowPlaying.title` and `nowPlaying.artist` populated (silence is a yellow flag, not necessarily failed — the stream may just be between tracks), `context.dominantMood` set, and a sane `weather` block.
- **The audio-level probe reports a non-silent `mean_volume`.** The script captures a few seconds of `/stream.mp3` and measures it with `ffmpeg volumedetect`. Real broadcast audio sits around −8 to −16 dB; a wedged/silent stream reads ~−91 dB. **This is the only check that proves the stream carries sound** — `/api/health` and byte flow do not (see Fact #4). If the probe says `SILENT`, the deploy is *not* done: `docker compose -f <COMPOSE> restart` to clear the wedged Liquidsoap source, then re-run the probe.
- No `error|fail|exception` lines in `docker compose logs --since 2m` for any service.

**Always end a deploy by confirming the audio-level probe is non-silent — not just that `/api/health` says `on-air`.** A green health endpoint over a silent stream is the exact production failure this skill exists to catch. If `health-check.sh` reports `SILENT` (or you're verifying by hand and a captured sample reads below ~−50 dB), restart the stack and probe again before reporting success.

Things that look like failure but aren't:
- `HEAD /stream.mp3` returns `400 Bad Request`. That's normal — Icecast only answers `GET`, not `HEAD`. Use `curl -sI` only to confirm the route exists; don't treat `400` as broken.
- Broadcast recreated on a controller-only deploy with no broadcast-side change: no longer expected (see Fact #5). The audio probe still decides whether it matters; the cause is worth a look.
- A few seconds of "Empty queue" or silence right after recreating Liquidsoap — the controller will re-feed `next.txt` on the next 1-second poll. (A *few seconds* — not a steady ~−91 dB. Persistent silence is the wedged-source bug in Fact #4, not this.)
- On a brand-new install: an empty `nowPlaying.title` for the first minute. The controller is still discovering the library and rendering the first DJ link. Wait one cycle (~10-30s).

If a container is restarting, fetch its last ~80 log lines and report the failure. Don't auto-recreate; the user wants to see the error, not a flapping container.

### Step 6 — Report back

Keep the summary tight. A good shape:

- **Setup mode**: what state was detected (fresh / configured-but-down / running) and what work was done (setup.sh ran, X containers built, etc.). Skip this line entirely for routine updates.
- What was pulled (commit range or "already up to date").
- What was rebuilt (or "no rebuild needed").
- Health status: containers up + endpoint outputs + the live track / DJ name from `/api/now-playing` (this proves the full pipeline end-to-end, not just that the container is running).
- Any anomalies surfaced in the log scan or pre-flight (music server or LLM unreachable, missing prerequisites).

## When to pause and ask

Free to act on: prerequisite checks, `scripts/setup.sh` on a fresh checkout, `git fetch`, `git pull --ff-only`, `docker compose build`, `up -d`, `restart`, `logs`, `generate-jingles.sh`, all health probes, log scans.

**Confirm first** before any of these:

- Overwriting an existing root `.env`, `state/setup-config.json` or `state/secrets.env` — they hold working credentials.
- Echoing or logging the admin password, music-server credentials or API keys back to the chat at any point.
- Running `scripts/setup.sh` with `sudo` — surface the command, let the user run it themselves if they prefer.
- Auto-installing missing host prerequisites (docker, etc.) via the package manager — that's a sudo-level decision and depends on the distro.
- `git pull` refusing fast-forward (merge/rebase needed) — diverged history is a human decision.
- Local uncommitted changes that would conflict with the pull.
- `docker compose down` of any kind, especially `down -v` (volumes wipe).
- Force-recreating the whole stack (`up -d --force-recreate` with no service argument).
- Removing or pruning `state/` contents — that directory carries the IPC files, voice WAVs, jingles, and the hourly archive. Losing it is a real loss.
- Removing named volumes or running `docker system prune`.
- Editing the live Caddyfile / compose / `.env` in place when the diff didn't ask for it.

## Helper

`scripts/health-check.sh` (relative to this skill folder) runs the standard probes and emits a compact report. It auto-detects which compose file is live and which host port Caddy is mapped to, so it works whether the user has Caddy on `:80`, `:7700`, or any `CADDY_PORT` override. It includes the **audio-level probe** — it captures a few seconds of `/stream.mp3` and fails (non-zero exit, `SILENT` line) if the mean volume is below ~−50 dB, catching the wedged-source silent-stream bug that `/api/health` cannot see. Needs `ffmpeg` on PATH; if absent, the probe is skipped with a warning rather than silently passing.

## Notes for working on the project (worth carrying forward)

- Metadata comes from `music_meta` in `radio.liq`, captured before the crossfade and the jingle rotate. A diff that moves that capture downstream drops now-playing fidelity — surface it as a yellow flag.
- The files Liquidsoap polls (`next.txt`, `say.txt`, `intro.txt`, `sfx.txt`, `jingle-now.txt`) are written only by the controller's `Queue`. A diff that adds a second writer is a red flag.
