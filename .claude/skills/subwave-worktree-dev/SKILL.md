---
name: subwave-worktree-dev
description: >-
  Stage a SUB/WAVE git worktree so the dev stack can run from it, then start it.
  A git worktree only checks out tracked files — the dev stack also needs
  gitignored files (the root .env, web/.env.local, web/node_modules,
  and a station data directory kept outside the worktree) that this skill copies
  or scaffolds from the main working tree. Use this skill whenever the user wants to test branch changes in
  a worktree, run subwave from a worktree, "prep"/"set up" a worktree for dev
  mode, or asks to copy env files / node_modules / state into a worktree —
  phrases like "test this worktree in dev mode", "start subwave from the
  worktree", "prep the worktree", "run my branch locally", "copy the required
  files into the worktree". Do NOT use it for the main checkout (that's
  subwave-control) or for production.
---

# SUB/WAVE worktree dev setup

Get the SUB/WAVE dev stack running from inside a **git worktree** so branch
changes can be tested without touching the main checkout.

## Why a worktree needs prep

A worktree checks out every **tracked** file, so all source is already there.
But the dev stack also depends on **gitignored** files that do not travel with
a worktree checkout:

| File | Why the stack needs it |
|---|---|
| `.env` | Root `.env` — the controller's **only** `env_file` in dev compose (`./.env`), and compose's substitution source. `ADMIN_USER` / `ADMIN_PASS` / `SITE_URL`, plus `NAVIDROME_*` and LLM/TTS keys. Compose refuses to start without it. Copied from main **without** main's `STATE_DIR` and `STEMS_DIR`, which name the main station's data; the script then adds this worktree's own `STATE_DIR`. |
| `controller/.env` | **Legacy — nothing reads it.** Older checkouts still keep `NAVIDROME_*` and API keys here; the script folds any key it has into the worktree's root `.env` (root wins; `ICECAST_*`, `STATE_DIR` and `STEMS_DIR` skipped). Without that, the station boots with `needsSetup: true` and "could not reach http://navidrome:4533". |
| `web/.env.local` | Dev API/stream URL overrides (`NEXT_PUBLIC_API_URL` etc.). Without it the web UI defaults to same-origin `/api` and cannot reach the controller. Copied from main if present, otherwise written against `$SUBWAVE_DEV_HOST` (default `localhost`). |
| `docker/.env` | **Legacy — nothing reads it.** Copied if main has one; harmless. |
| `state/setup-config.json` | Navidrome creds the wizard saved on main. Without this the controller reports `needsSetup: true` and the player redirects to `/onboarding` on every load. |
| `state/secrets.env` | Cloud LLM / TTS API keys (if main has any). Sourced into the controller's `process.env` on boot. |
| `state/settings.json` | Operator's full config — LLM provider/model, personas, shows, TTS. Without it the controller boots with default settings (`llm.model = ''`), every LLM call returns "fetch failed", and the new skills cannot run. |
| `state/moods.json` | Pre-SQLite mood tags, imported once into `library.db`. Main's current tags are in its `library.db`, which the script does **not** copy, so the worktree starts with an untagged library unless you copy that file yourself. |
| `state/sfx.json` + `sfx/` | Sound-effects catalogue metadata + rendered WAVs the admin UI lists and liquidsoap mixes in. |
| `state/jingles.json` + `jingles.m3u` + `jingles/` | Pre-rendered station idents. Liquidsoap reads the M3U with `reload_mode="watch"`. |
| `state/recent-plays.json` | 24h play log — the picker and the `library-deep-cut` skill key off it for dedup. |
| `state/sessions/` | Archived DJ sessions (the live one is regenerated on boot). |
| `state/voice/` | Rendered speech clips. Voice-cloning references live in `state/voices/`, which the script does **not** copy. |
| `web/node_modules` | Needed by `npm run dev`. |
| the station data dir | Bind-mounted into the containers. It lives **outside** the worktree (next section) and starts empty. |

In the table, `state/` means the station data dir. Its declarative files are **mirrored
from main's station** (main's `.env` `STATE_DIR`, else main's `./state`), so the
worktree boots into the same configured station — same LLM provider, same personas,
same jingles — ready to test branch changes against real data. Runtime state (`queue.json`,
`session.json`, `archive/`, `logs/`, `listeners.jsonl`, `now-playing.json`) is
**not** copied, since those would clash with what the worktree's own containers
produce fresh on first boot. The broadcast container generates its own
`state/icecast-secrets.env` on first boot, so worktrees never need to copy
icecast config either.

## Three load-bearing facts

1. **One stack at a time.** Both compose files use fixed container names
   (`sub-wave-broadcast`, …) and host ports (Web `7700`, Controller `7701`,
   Icecast `7702`). A worktree stack and the main-checkout stack collide — stop
   whatever is running before starting another. `docker compose down` acts on one
   compose project, named after the checkout's folder unless `-p` says otherwise, so
   from another checkout it reaches a stack only when both folders share a name.
   Step 1 finds the stack's checkout from the containers' own labels and prints the
   stop command with its own project name and compose files.
2. **Dev hot-reloads the worktree's source.** The dev compose bind-mounts
   `controller/src`, and the controller runs under `tsx watch`; `npm run dev` does
   the same for the web app. Only a dependency or Dockerfile change needs
   `--build`.
3. **The station's data lives outside the worktree.** The script writes
   `STATE_DIR=<folder>` into the worktree's `.env`, a folder of its own under
   `${SUBWAVE_WORKTREE_STATE_ROOT:-~/.local/state/subwave/worktree-stations}`,
   named after the worktree's path, so two worktrees never share one and none
   ever uses the main checkout's. A worktree gets removed when its work is done,
   sometimes while its stack still runs. That delete walks the tree and stops at
   the first file the containers own, so a `./state` inside the worktree loses
   whatever it reached first, including the library the running controller has
   open: the next restart boots an empty library. Outside, the station survives the
   worktree; delete its folder yourself when you are done with it. Run every
   compose command here as `env -u STATE_DIR -u STEMS_DIR docker compose …`: a
   shell that exports either (say, for the main station) would outrank the
   worktree's `.env`.

## Workflow

### Step 0 — Identify the worktree

The target worktree is usually the session's current directory. Confirm it is a
linked worktree and not the main checkout:

```bash
git rev-parse --absolute-git-dir          # a worktree's is <main>/.git/worktrees/<name>
git worktree list                         # shows the main tree + every linked worktree
```

If the user named a specific worktree path, use that.

### Step 1 — Find and stop any running stack

Only one stack can run. Find out what is up, and from which checkout, from the
containers' own compose labels:

```bash
bash "<skill base directory>/scripts/running-stacks.sh" <worktree-path>
```

| Exit | Meaning | Do |
|---|---|---|
| `0` | nothing running, or only this worktree's own stack | go on |
| `3` | a stack from **another, live checkout** (often main's) | stop it with the command the script prints (`cd <that checkout> && docker compose -p <project> -f … down`) |
| `4` | an **orphaned** stack: its checkout or compose file is gone | **stop here and tell the user.** No compose file is left to stop it with, and its controller may hold the only copy of that station's library (the file can be deleted under it). Follow the script's numbered steps: download a backup while it still runs (the admin user and password are that station's), and check with `unzip -l` that it lists `library.db`. Only then **ask the user before stopping or removing anything**. If it is not listed, an older controller left the library out because no file is at its path: the script's step 3 puts an empty file there, downloads again and takes the empty file away. If that backup still lacks it, **do not stop the stack**; leave it running and ask the user |
| `5` | docker could not be asked | nothing is known: say so and stop. Do not assume nothing runs |
| `6` | a `sub-wave-*` container **docker compose did not start** (no compose labels, so no checkout) | **stop here and ask the user** what it is. It blocks the names a stack needs, and nothing tells what it holds; never stop or remove it unasked |

Then free `:7700`, but only if `node` holds it, never macOS ControlCenter/AirPlay:

```bash
WEB_PID=$(lsof -nP -iTCP:7700 -sTCP:LISTEN -t 2>/dev/null | head -1)
[ -n "$WEB_PID" ] && ps -p "$WEB_PID" -o comm= | grep -qi node && kill "$WEB_PID"
```

### Step 2 — Prep the worktree

Run the bundled script. It copies the env files, gives the worktree its own
station folder outside it (`STATE_DIR` in the worktree's `.env`), mirrors the
operator's declarative state from main's station into it (settings, moods, sfx,
jingles, sessions, voice), and runs `npm install` for the web app. `<skill base directory>` is the
absolute path shown as "Base directory for this skill" when the skill loads.

```bash
bash "<skill base directory>/scripts/prep-worktree.sh" <worktree-path>
```

Flags: `--reset-state` wipes and re-scaffolds the worktree's station folder (use
when the user wants a clean slate); `--skip-npm` skips the dependency install (use
when `node_modules` is already good); `--move-state` moves an old worktree's
`./state` out (below). The script is idempotent — re-running it only fills in what
is missing, never overwrites a file the worktree already has.

What it does with `STATE_DIR`:

- **No `STATE_DIR` yet**: it adds one, naming this worktree's own folder.
- **Already set, to a folder of the worktree's own**: kept as it is.
- **Set to the main checkout's station** (an older prep copied main's `.env` whole):
  replaced with the worktree's own folder outside it, and it says so. A `./state`
  that older prep scaffolded is left in place, unused (its stack ran on the main
  station). A main `STEMS_DIR` copied the same way is dropped. Prep refuses outright
  if the result would still be the main station's data.
- **Read the way Compose reads it**: any leading `~` (`~name` is `$HOME/name`, as
  `docker compose config` shows), `$HOME` or `${HOME}` is the home folder (in main's
  `.env` and the worktree's), and a relative path is from the checkout. Any other `$` in `STATE_DIR` or `STEMS_DIR` stops prep: it could not
  tell where Compose would put that.
- **A worktree staged the old way**, with its station inside it (a `./state` and no
  `STATE_DIR`, or a `STATE_DIR` naming a folder in the worktree): left where it is,
  and it says so. Nothing is moved unless the user asks. To move it out, stop its
  stack and rerun with `--move-state`. That refuses while any stack uses the folder,
  when docker cannot be asked, when the target already exists, or when the target is
  on another disk (the containers' files are root-owned, so only a same-disk move
  works; set `SUBWAVE_WORKTREE_STATE_ROOT` to a folder on the worktree's disk).

`--reset-state` empties only a real folder prep made for this worktree. Prep marks each
one it creates (`.prep-worktree-station`, naming the worktree and the folder's own
path), so a folder without a matching mark is refused: one the user chose, one an older
prep made, or a copy (`cp -a` carries the mark, but not the path). A `STATE_DIR` that
is a symlink is refused too. It also refuses while any stack uses the folder, whichever
checkout started it, and when docker cannot be asked.

A station that has run a stack usually holds folders root made: Docker creates
`router/` as root, and the controller writes others. When something can't be removed
as the user, reset says so **before removing anything** and prints `sudo rm -rf <folder>`
for the user, then prep again (which makes and marks a new folder). Reset keeps the folder
and its mark, emptying around them, so a reset cut short anyway can simply be run again.

Files in main's station that only root can read (the stack writes `settings.json`,
`setup-config.json` and `secrets.env` as 0600) are skipped, never read. Prep prints a
`sudo cp -p …` line for each (for a folder, `sudo mkdir -p <dst> && sudo cp -pR <src>/.
<dst>/`, which fills the folder prep already made, dotfiles included), and a note of
what the station lacks without them.
Give those lines to the user to run: they need sudo, which this skill never runs.
Copies of those three files stay readable by their owner only.

If the user opens the player from another device (e.g. over Tailscale), pass
that host as `SUBWAVE_DEV_HOST=<ip>` so a scaffolded `web/.env.local` points
there, and start the web server with `SUBWAVE_DEV_ORIGINS=<ip> npm run dev` —
Next dev blocks `/_next/*` for non-localhost origins otherwise.

If `/state` still reports `needsSetup: true` after boot, the root `.env` has no
`NAVIDROME_*` and main had no `state/setup-config.json` — that is a fresh
station headed for `/onboarding`, not a fault. Add the creds to the worktree's
root `.env` and `env -u STATE_DIR -u STEMS_DIR docker compose -f docker-compose.dev.yml up -d controller`
(env_file changes need a recreate, not a restart).

### Step 3 — Start the stack from the worktree

The compose files sit at the worktree root:

```bash
cd <worktree-path> && env -u STATE_DIR -u STEMS_DIR docker compose -f docker-compose.dev.yml up -d --build
```

`--build` makes the images match the branch's dependencies and Dockerfiles. The
first build is slow (all services); later builds only rebuild changed layers. Then start the web dev server **in the background** (it is a
long-running foreground process):

```bash
cd <worktree-path>/web && npm run dev
```

### Step 4 — Verify on-air

Give Liquidsoap ~5s to connect to Icecast, then probe the controller:

```bash
sleep 5
curl -sf http://localhost:7701/health                               # expect {"status":"on-air"}
curl -sf -o /dev/null -w '%{http_code}\n' http://localhost:7700      # expect 200
```

If `/health` fails, peek at `docker compose -f docker-compose.dev.yml logs --tail=30 controller broadcast`
and surface the error. A fresh station folder is normal — an empty queue and default
settings on first boot are expected, not faults.

### Step 5 — Tear down before the worktree goes

Before the worktree is removed, or its herdr workspace is closed (closing a
worktree workspace removes the worktree), stop its stack and its web server:

```bash
cd <worktree-path> && env -u STATE_DIR -u STEMS_DIR docker compose -f docker-compose.dev.yml down
WEB_PID=$(lsof -nP -iTCP:7700 -sTCP:LISTEN -t 2>/dev/null | head -1)
[ -n "$WEB_PID" ] && ps -p "$WEB_PID" -o comm= | grep -qi node && kill "$WEB_PID"
bash "<skill base directory>/scripts/running-stacks.sh" <worktree-path>   # expect exit 0, nothing of this worktree's left
```

**Warn the user if they are about to close it with the stack still up.** The
removal deletes the checkout while the containers still use it, in no particular
order, and stops at the first file the containers own. That leaves a half-deleted
folder: the bind-mounted `controller/src` or `router/src` can vanish (the router
then serves no music and the station airs its emergency loop), and in a worktree
that still keeps `./state`, part of the station goes too, including the
`library.db` the running controller has open. The containers keep running from a
checkout that no longer exists, and `compose down` from anywhere else cannot stop
them (Step 1's exit `4`). The station folder outside the worktree is not touched by
the removal; delete it yourself when you no longer want that station.

## Iterating

- **Web/UI change** — nothing to do; `npm run dev` hot-reloads it.
- **Controller source change** — nothing to do; `tsx watch` restarts it. For a
  changed `package.json`, rebuild just that service:
  `cd <worktree-path> && env -u STATE_DIR -u STEMS_DIR docker compose -f docker-compose.dev.yml up -d --build controller`.
- **`liquidsoap/radio.liq` change** — it is bind-mounted in dev; just
  `env -u STATE_DIR -u STEMS_DIR docker compose -f docker-compose.dev.yml restart broadcast`.

## Allowed without confirmation

- Running `scripts/prep-worktree.sh` (copies env files, scaffolds the station folder, `npm install`)
- Running `scripts/running-stacks.sh` (read-only)
- `docker compose up -d --build` / `down` against a worktree's dev compose file
- `npm run dev` / killing a `node` process on `:7700`
- Reading logs, `curl` health probes, downloading a backup (`GET /backup/export`)

## Confirm before running

- `--reset-state` when the station folder already has real data the user may want
- `--move-state` (moves a station's data; run it only when the user asked)
- Stopping or removing an **orphaned** stack's containers (Step 1 exit `4`), and only after a backup
- Deleting a worktree's station folder
- Any `sudo` line prep prints (hand it to the user; never run it for them)
- `docker compose down -v` (wipes volumes)
- Killing a non-`node` process on `:7700`
- Touching the **main checkout's** `.env`, its station data, or config

## When NOT to use this skill / hand off

- **Main checkout**, not a worktree → use `subwave-control` to start/stop.
- **Production** (`docker-compose.yml` or `docker-compose.byo.yml`) → use `subwave-control`.
- First-time repo setup, `git pull` + rebuild, jingle generation, config
  changes → use `subwave-deploy`.
