# `subwave` — operator CLI

A single self-contained binary for installing and running a SUB/WAVE station.
No clone, no Node on the host: it carries the compose files inside itself and
materialises them into an install directory.

Everything here is optional. The CLI drives the same compose files and the same
`state/` layout as raw `docker compose` — see the root [`README.md`](../README.md)
for the no-CLI path.

## Install

```bash
curl -fsSL https://cli.getsubwave.com | sh
```

The binary lands in `/usr/local/bin` (escalating with sudo if needed; pass
`--dir ~/.local/bin` to avoid that) and the installer offers to run `init` +
`start`. After that:

```bash
subwave setup        # connect Navidrome + your LLM
subwave status       # is it on air?
```

`subwave self-update` replaces the binary with the latest release. `subwave
uninstall` tears the stack down and removes the install, keeping `state/` unless
you pass `--purge`.

To update a station, run `subwave self-update`, `subwave sync` and `subwave
update`, in that order ([why](../docs/updating.md#update)).

## Commands

| Command | What it does |
| --- | --- |
| `subwave` | interactive menu (Esc goes back, Ctrl-C exits) |
| `init` | scaffold a fresh install: compose files, `.env`, recorded home (re-running keeps existing `.env` settings). A flag such as `--mode` or `--admin-user` answers its own prompt; `--home` pre-fills the directory |
| `setup` | configuration wizard — Navidrome, LLM, timezone, jingles |
| `start [dev\|prod\|prod-byo]` | `docker compose up -d`; dev also starts the web dev server. Exits non-zero when the stack didn't come up |
| `stop` | `docker compose down`; dev also kills the web dev server. Asks first; `--yes` skips the question, for scripts |
| `restart [svc\|all]` | rebuild, recreate or restart one service, per the policy below, or recreate them all; `--build` forces a rebuild on a clone |
| `logs [svc\|all]` | tail compose logs |
| `status` | glance-able stack + now-playing snapshot; `--json` prints one object for scripts and desktop widgets, and answers even with nothing installed (`installed` is true only when the home has a `.env`) |
| `doctor` | full diagnostic sweep — host, compose, controller, Icecast, state, logs, and how much old SubWave images take |
| `update` | pull new images and recreate what changed; exits non-zero if any step fails. Leaves a `SUBWAVE_VERSION` pin newer than this CLI alone. Once it lands, a clone removes its own replaced builds; `--prune` (or `SUBWAVE_PRUNE_ON_UPDATE=1` in `.env`) also removes SubWave releases older than the one before the running release ([Old images](../docs/updating.md#old-images)) |
| `sync` | refresh compose files that have fallen behind this binary (`--check` to dry-run) |
| `source list` / `add <src>` / `remove <name>` | music-source plugins: list them with the router's load errors; install one from a folder, git URL, GitHub folder link or archive URL (shown, confirmed, copied in as root, rescanned, rolled back if the router refuses it); remove one that isn't selected |
| `listen` / `admin` | open the player or admin console in a browser |
| `tunnel` / `tunnel start` / `stop` / `status` | put a home-hosted `prod` station on the public internet through a Cloudflare Tunnel: `--quick` for a temporary `trycloudflare.com` address, or `--token` + `--url` for your own domain (saved in `.env` once it connects). It joins a network it shares only with Caddy (`<SUBWAVE_NAME_PREFIX:-sub-wave>-tunnel-net`), so each listener keeps their own address, and it depends on no other container: it survives a Caddy restart and comes back by itself after a reboot. A tunnel from an older CLI keeps working as it was (`start`, `restart` and `update` still reattach one in Caddy's namespace when Caddy is recreated), and `status`/`doctor` say how to move it, and flag one cut off from Caddy or one docker failed to start. `subwave stop` closes a quick tunnel and pauses a named one, and `start` resumes it. `stop --forget` also removes the saved token |
| `self-update` | replace this binary with the latest release; exits non-zero if the installer couldn't be fetched or failed |
| `uninstall` | tear down and remove the install; `--images` also removes every SubWave image no container uses, older releases included |

`subwave --help` has the full flag list, and `--help` after any command prints it too, without running the command. `--home <path>` overrides the install
location for a single invocation.

`init` takes `--yes` for a fully non-interactive scaffold, which is what the
`curl | sh` installer uses — see [Prompts and piped stdin](#prompts-and-piped-stdin).

## Where the install lives

Commands resolve `SUBWAVE_HOME` on first use, highest priority first:

1. `--home <path>`
2. `SUBWAVE_HOME` in the environment
3. `home` in `~/.config/subwave/config.json` (written by `init`)
4. the current directory, if it has a `docker-compose.yml`
5. `~/subwave`, if it exists

Step 4 is what makes `cd subwave-repo && npm start` work in a clone with no
config at all. If none match, the command points you at `subwave init`.

Two shapes of install exist and several commands branch on the difference:

- **Standalone** — `docker-compose.yml` + `.env` + `state/`, images pulled from
  GHCR. Nothing to build from source.
- **Clone** — a git checkout with `controller/` and `web/` alongside. `start dev`,
  local rebuilds, and the host-side web dev server only exist here.

## Notes for contributors

Run from source with `tsx`; there is no build step for development:

```bash
npm install
npx tsx src/cli.ts status
npm run typecheck        # tsc --noEmit
npm test                 # scripts/*.test.ts
```

`scripts/commands.test.ts` runs the CLI itself against a fake `docker` and a
scratch HOME. Set `SUBWAVE_TEST_BIN` to a compiled binary to run the same checks
on it. CI runs neither these nor the typecheck for this package, so run both
yourself before pushing. Two CI jobs do look at `cli/`: the embedded-asset check
below, and `cli-smoke.yml`, which compiles the binary on a pull request and runs
`scripts/smoke-update-pin.sh`, `scripts/smoke-update-exit.sh` and
`scripts/smoke-tty-prompt.sh` against it.

### Embedded assets

`src/assets.generated.ts` holds the repo-root compose files and `.env.example`
as string constants, because a compiled binary can't read the repo at runtime —
`init` writes those strings into the operator's install directory.

**After editing any root compose file or `.env.example`, regenerate and commit:**

```bash
npm run embed-assets
```

CI fails if the committed copy is stale. Import from `src/assets.ts`, never from
the generated module directly.

Because `init` writes those files once and nothing rewrites them afterwards, an
install scaffolded before a service existed keeps a compose file without it —
hence `sync`, and the drift warnings in `update` and `doctor` that point at it.

### Version pinning

`init` writes `SUBWAVE_VERSION=<this CLI's release>` into the install's `.env`,
so images track the binary rather than floating on `:latest` and drifting ahead
of the frozen compose files it carries. `update` moves that pin forward, never
back: `library.db` only migrates forward, so an old binary leaves a newer pin
alone and says to run `self-update`. A dev build has no published tag and stays
on `:latest`.

By default a Bun-compiled binary loads the working directory's `.env` (and
`bunfig.toml`) at boot, which a `tsx` run doesn't. Compose prefers the
environment over `.env`, so that let another project's `.env` override the
install's pin and ports, and handed compose a stale copy of the install's own
`.env` (#2196, #2203). The binaries are built with `--no-compile-autoload-dotenv`
and `--no-compile-autoload-bunfig`, so the CLI never reads the working
directory's `.env`. It reads the install's `.env` explicitly, with a shell export
still winning, as in compose. Only a build can show whether the flags took, so
the regression check runs against a compiled binary, in `cli-smoke.yml` on a pull
request and on the linux-x64 release build in `publish-cli.yml`:

```bash
npm run build:linux-x64
scripts/smoke-update-pin.sh dist/subwave-linux-x64
```

`CLI_VERSION` is baked in at embed time and carries an
`x-release-please-version` marker so release-please bumps it during the release
PR. Keep the marker on the same line as the version.

### Prompts and piped stdin

On macOS, Bun's `process.stdin` delivers no bytes when the binary is launched
from a piped parent ([oven-sh/bun#13374](https://github.com/oven-sh/bun/issues/13374)) —
exactly the `curl … | sh` path. A prompt renders and then hangs un-killably.

Three things guard against it, and they work together:

- On macOS, `src/tty.ts` opens `/dev/tty` directly and hands it to Clack as the
  prompt's `input`, sidestepping `process.stdin`. Linux doesn't have the bug and
  keeps `process.stdin`: Bun's `/dev/tty` stream reads with `pread`, which a Linux
  tty rejects with `ESPIPE: invalid seek` ([#2262](https://github.com/perminder-klair/subwave/issues/2262)).
  `scripts/smoke-tty-prompt.sh` checks a Linux binary's prompts under a pty.
- `scripts/patch-clack.mjs` runs at build time, because `@clack/prompts`'
  high-level wrappers don't forward that `input` option. Every build path must
  run it; `scripts/check-clack-patch.mjs` checks the compiled binary.
- `src/ui.ts` arms a watchdog on the first prompt, but only when launched from a
  piped parent, turning any remaining hang into a fast, actionable exit.

The installer avoids the problem entirely by using `init --yes`, which prompts
for nothing. Keep it that way.

### Restart policy

`restart` encodes the rebuild-vs-restart split from the root
[`CLAUDE.md`](../CLAUDE.md); `src/restart-policy.ts` holds the table:

- **Prod, clone:** `controller`, `broadcast`, `web`, `router` and `caddy` are
  rebuilt, since their images COPY this repo's source and a plain restart reruns
  the old code. `analyzer` and `tts-heavy` are only recreated, because building
  one is a multi-GB torch install: ask for it with `--build`.
- **Prod, standalone:** there is nothing to build from, so every service is
  recreated.
- **Dev:** the source is bind-mounted, so nothing is rebuilt without `--build`.
  `controller` is recreated and the rest are restarted.

Recreating (`up -d --force-recreate`) is what re-reads `.env`; a plain restart
never does. One service is recreated with `--no-deps`, so restarting `web` can't
rebuild or bounce the mixer it depends on. `restart all` recreates every
container on the images already there; on a clone, `--build` rebuilds them first.

### Building binaries

Bun compiles one self-contained executable per target:

```bash
npm run build:all           # linux + darwin, x64 + arm64 → dist/
npm run build:linux-x64     # or just one
```

`npm run build:*` runs `prebuild` (`embed-assets` + `patch-clack`) first, so a
local build carries current assets and the Clack patch, then runs
`check-clack-patch` on the binary it wrote. CI doesn't use these scripts:
`publish-cli.yml` and `cli-smoke.yml` run `patch-clack` themselves after
`bun install`, then run `scripts/check-clack-patch.mjs` on every compiled
binary. The check fails the build if a binary doesn't forward `input` at the
prompt sites (#2202). Any new build path must do both.

Building needs Bun >= 1.3.3, the first release with the
`--no-compile-autoload-dotenv` and `--no-compile-autoload-bunfig` flags the build
scripts pass. An older Bun doesn't reject them: it ignores them and compiles a
binary that loads the working directory's `.env`, with no error. So
`scripts/check-bun-version.mjs` fails the build on an older Bun first: `prebuild`
runs it for every `build:*` target, and both workflows run it before their own
`bun build`. CI pins Bun 1.3.3 in `publish-cli.yml`
and `cli-smoke.yml`, and the two pins move together. Run all three smoke scripts
on a new Bun before bumping the pin: a Bun 1.4.4 Linux binary cancels `init`'s
first text prompt on Enter, which only `scripts/smoke-tty-prompt.sh` catches.

### Layout

```
src/
  cli.ts            argv parsing and dispatch
  menu.ts           interactive menu loop
  commands/         one file per command
  compose.ts        which compose file is up; URL helpers per env
  docker.ts         docker compose wrappers
  api.ts            controller HTTP client (admin auth from .env)
  doctor.ts         diagnostics as pure data; commands/doctor.ts renders it
  tunnel.ts         the Cloudflare tunnel container
  sources.ts        music-source plugins, fetched and installed
  image-cleanup.ts  removes old images; image-prune.ts decides which
  compose-sync.ts   drift detection + re-materialisation
  home.ts           SUBWAVE_HOME resolution
  probes.ts         Navidrome / LLM reachability checks for the wizard
  version.ts        the release this CLI matches, and the .env pin
  ui.ts, tty.ts     Clack + colour, and the stdin workaround
```
