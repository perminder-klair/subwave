# Deploy

Production deploy of SUB/WAVE on a single Linux host, from a clone.
Cloudflare in front terminates TLS; Caddy serves plain HTTP on host port
`:7700` (`CADDY_PORT` in `.env`) and routes to the three internal services
(web, controller, broadcast). For an install without a clone, and how the
compose files differ, see [`docs/deployment.md`](docs/deployment.md).

```
Internet ── HTTPS ──▶ Cloudflare ── HTTP ──▶ host :7700 (Caddy)
                                                ├── /          → web:7700
                                                ├── /api/*     → controller:7701
                                                └── /stream.mp3 → broadcast:7702
                                                                  (icecast2 + liquidsoap
                                                                   in one container)
```

## 1. Host prerequisites

```bash
sudo apt update
sudo apt install -y docker.io docker-compose-plugin git openssl
sudo usermod -aG docker "$USER"
# re-login so the group takes effect
```

Outbound network requirements from the host:
- Your LLM: whatever you set in the setup wizard or Admin → Settings
- Your music server: Navidrome (Subsonic API), Jellyfin or Plex
- Open-Meteo (`api.open-meteo.com`) — public, no auth

Inbound: only the edge port, from Cloudflare's IP ranges (and SSH for you).

## 2. Clone and seed state

```bash
git clone https://github.com/perminder-klair/subwave.git
cd subwave
./scripts/setup.sh
```

This creates `state/` and a root `.env` with a random `ADMIN_PASS` and the
host's timezone. It never overwrites a `.env` that exists. The containers fill
in the rest of `state/` on first boot.

State lives in `<repo>/state` by default. `docker compose down -v` won't touch
it — it's a bind mount, not a named volume — but `git clean -fdx` **will**, so
keep it clear of destructive clean runs and back it up to preserve archives and
idents. To keep state on a separate disk, export `STATE_DIR=/path/to/state`
before running `setup.sh`, and set the same `STATE_DIR` in the root `.env` so
compose mounts it.

## 3. Configuration

One file, the root `.env`, which is not in git. Three values matter:

- `ADMIN_USER` and `ADMIN_PASS` gate the admin console. The controller won't
  start in production without them.
- `SITE_URL` is the public address (e.g. `https://radio.example.com`), used for
  share cards, canonical URLs, `robots.txt` and the sitemap. The web service
  takes it as both a build arg and a runtime variable, because the static pages
  bake their share tags at build, so changing it on a clone needs
  `up -d --build web`. Unset, social previews and search indexing point at
  localhost.

Everything else (music source, LLM, voices, DJ persona) is collected by the
wizard at `/onboarding` after first boot, or by `npm run setup` in the terminal,
and saved under `state/`. Any of it can be set in `.env` instead, where it wins:
see `.env.example` and
[configuration precedence](docs/deployment.md#configuration-precedence).

The Icecast passwords are generated into `state/icecast-secrets.env` on first
boot, so there is nothing to set.

Older checkouts kept these values in `controller/.env` and `docker/.env`. Compose
reads neither any more; `setup.sh` warns when it finds one.

## 4. First boot

```bash
docker compose -f docker-compose.yml up -d --build
docker compose -f docker-compose.yml ps
docker compose -f docker-compose.yml logs -f
```

Then open `/onboarding` on the station to finish setup. Health checks:

```bash
curl -fsS http://localhost:7700/api/health         # → {"status":"on-air"}
curl -fsS --max-time 3 http://localhost:7700/stream.mp3 | wc -c   # → bytes, then curl's timeout
curl -fsSI http://localhost:7700/                  # → 200, Next.js page
```

If `/api/health` works but `/stream.mp3` doesn't, check Liquidsoap connected
to Icecast: `docker compose -f docker-compose.yml logs broadcast`
and look for `Source ... started`. (Both processes log to the same container,
so a single `logs broadcast` interleaves icecast2 and liquidsoap output.)

## 5. Render jingles

After the stack is up:

```bash
./scripts/generate-jingles.sh
```

Edit the `JINGLES` array at the top of the script to taste, then re-run.
The script tells the mixer to reload its jingles playlist, so new renders are
picked up live — no restart.

## 6. Cloudflare

### Cloudflare Tunnel (recommended)

A tunnel (`cloudflared`) connects out from the host, so the whole path from
listener to station is encrypted, no inbound port is open and there is no
firewall to maintain. On a `prod` install the CLI runs it for you:
`subwave tunnel start --quick` for a temporary `trycloudflare.com` address, or
`subwave tunnel start` with a tunnel token from the Cloudflare dashboard for your
own hostname, which the CLI keeps and docker brings back after a reboot. See
[`docs/reverse-proxy.md`](docs/reverse-proxy.md#cloudflare-tunnel) for the
dashboard steps, `SITE_URL`, and the per-listener limits.

The tunnel shares a private network with Caddy only and comes in on a listener
that trusts it alone and takes each listener's address from Cloudflare, so
per-IP limits and the Listeners table see real listener IPs with nothing to set
([#2462](https://github.com/perminder-klair/subwave/issues/2462),
[#2513](https://github.com/perminder-klair/subwave/issues/2513)).

### Proxied DNS (fallback)

Use this if you can't run a tunnel. Add an `A` record for
`subwave.<your-domain>` pointing at the host's public IPv4, with proxy status
**proxied** (orange cloud). Cloudflare reaches the origin on port 80, so set
`CADDY_PORT=80` in `.env` and recreate Caddy.

SSL/TLS mode: **Flexible**, since Caddy is plain HTTP on the origin.

> **Flexible leaves the hop from Cloudflare to your server unencrypted**, admin
> password included, even though the browser shows HTTPS. Full and Full (strict)
> encrypt it, but need a TLS listener of your own in front of Caddy (an origin
> cert from Cloudflare will do).

Lock origin port `:80` to Cloudflare IP ranges only:
[cloudflare.com/ips](https://www.cloudflare.com/ips/). Example with `ufw`:

```bash
for cidr in $(curl -s https://www.cloudflare.com/ips-v4); do
  sudo ufw allow from "$cidr" to any port 80 proto tcp
done
sudo ufw enable
```

Docker publishes container ports ahead of ufw's rules, so check from another
machine that the port really is closed.

The Caddyfile already trusts Cloudflare's IP ranges, so `X-Forwarded-For` gives
you real listener IPs in logs.

### Make the station private (Cloudflare Access)

The player, stream, and API are all public by default. SUB/WAVE has its own
station password for the player and the stream
([`docs/private-station.md`](docs/private-station.md)), which apps and hardware
radios can use. To gate the whole hostname at the edge instead, use **Cloudflare
Access** (Zero Trust). A private station is also the cleanest way to stay clear
of public-performance licensing (see the README "Music licensing" section).

1. Cloudflare dashboard → **Zero Trust → Access → Applications → Add a
   self-hosted application**.
2. Application domain: `subwave.<your-domain>` (cover all paths — this protects
   `/`, `/stream.mp3`, and `/api/*` in one policy).
3. Add a policy: **Allow** by emails (one-time PIN), a Google/GitHub identity
   provider, or a shared **service token**.

Notes:

- **Browser listeners** authenticate once via Cloudflare's login page; a
  session cookie then rides along to the `<audio>` stream request. No SUB/WAVE
  change needed.
- **Native apps / hardware radios** can't do the interactive login. Issue a
  **service token** and send `CF-Access-Client-Id` / `CF-Access-Client-Secret`
  headers (the native player passes them via the track-player `headers`
  option). Pure-URL devices (Sonos, car receivers) can't authenticate — keep
  one bypass path or accept they won't connect on a locked station.
- This sits in front of the origin, so it works with the firewall / Tunnel
  setup above — no ports change.

For a self-hosted alternative (no Cloudflare), put the stack behind a VPN such
as Tailscale and don't expose the edge port publicly.

## 7. Updates

```bash
./scripts/update.sh
```

This runs:
1. `git pull --ff-only`
2. `docker compose pull --ignore-buildable` (images this checkout doesn't build)
3. `docker compose build --pull` (rebuild the local images on fresh bases)
4. `docker compose up -d --remove-orphans` — only services whose image or
   config actually changed get recreated. Listeners on `/stream.mp3` only
   notice if the broadcast container is one of them.
5. `docker image prune -f --filter label=com.docker.compose.project=<project>`
   — this stack's own dangling images, the builds step 3 replaced. Never
   another stack's.

If a deploy goes wrong, roll back:

```bash
git log --oneline -5
git checkout <previous-tag-or-sha>
docker compose -f docker-compose.yml up -d --build
```

Take a backup **before** you update, and read the state caveats before rolling
back more than one release: settings the newer version added are dropped on the
older version's first save, and the library database migrates forward only.
Those, plus recovery for a broken login, a silent stream and a restart-looping
controller, are in [`docs/updating.md`](docs/updating.md), along with updating and
rolling back an install that has no clone.

## 8. Operations

```bash
# Tail logs
docker compose -f docker-compose.yml logs -f controller
docker compose -f docker-compose.yml logs -f broadcast
docker compose -f docker-compose.yml logs -f caddy

# Restart just one service
docker compose -f docker-compose.yml restart controller

# What's queued / playing / in the DJ log
curl -s http://localhost:7700/api/state | jq

# Disk usage of archives + voice renders
du -sh state/*
```

Logs Liquidsoap writes go to `state/logs/radio.log`.
Hourly stream archives (off by default) go to
`state/archive/YYYY-MM-DD/HH-00.mp3` and are kept for 30 days unless you change
it in Admin.
Old SubWave images grow too, outside `state/`: `subwave update --prune` removes
the releases older than the one before the running release
([docs/updating.md](docs/updating.md#old-images)), and `docker builder prune`
clears a clone's build cache.

## 9. Bring your own reverse proxy

If you already run Traefik, nginx, an existing Caddy, or another reverse
proxy in your homelab, the bundled Caddy will either clash on `:7700` or
duplicate work you already have. Use the BYO-proxy compose variant instead:

```bash
docker compose -f docker-compose.byo.yml up -d
```

It drops the bundled Caddy and binds each user-facing service directly to a
host port:

| Port (default) | Service | What your proxy should forward |
|---|---|---|
| `${WEB_PORT:-7700}` | Next.js web UI | everything not matched below |
| `${CONTROLLER_PORT:-7701}` | controller HTTP API | `/api/*` (with the `/api` prefix stripped), plus `/listen.pls` and `/listen.m3u` with their paths unchanged |
| `${ICECAST_PORT:-7702}` | Icecast | the whole `/stream*` family (disable buffering for live audio) |

Liquidsoap stays internal-only — it has no public surface.

Override any of the host ports by setting `WEB_PORT`, `CONTROLLER_PORT`, or
`ICECAST_PORT` in the root `.env`.

**Single-origin routing is the default.** The web UI is built to call `/api`
and `/stream.mp3` relative to its own origin, so the cleanest setup is one
hostname (e.g. `https://radio.example.com`) where your proxy fronts all three.
`docker/Caddyfile` is a working reference for what that route table looks
like — replicate it in your Traefik labels, nginx `location` blocks, or
existing Caddyfile. Complete nginx, Nginx Proxy Manager, Traefik, and
Cloudflare Tunnel configurations are in
[`docs/reverse-proxy.md`](docs/reverse-proxy.md).

If you instead want separate hostnames per surface (e.g. `api.example.com`
and `stream.example.com`), you'll have to rebuild the `web` image with
`NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_STREAM_URL` set — those values are
baked into the client bundle at build time, not read at runtime.

Everything else in this guide still applies: the root `.env`,
`./scripts/setup.sh`, jingle rendering, updates, and backup. Skip section 6
(Cloudflare + Caddy firewall); your own proxy handles that.

## 10. Backup

The only stateful path is `state/` (under the repo). Three things matter, in
this order:

- `settings.json` + `schedule.json` + `library.db` — your configuration, your
  show grid, and every LLM enrichment pass over your library. The expensive
  one is `library.db`: rebuilding it costs hours and tokens, not just a rescan.
  **Admin → Settings → Backup → Export** zips all three (plus jingles, SFX,
  custom voices, themes, skills and persona avatars) with a WAL-safe copy of
  the database. API keys are redacted, so re-enter cloud keys after a restore.
  `library.db` holds each track's file path as Navidrome reports it, so a backup
  you share shows your folder layout.
- `archive/` — your show recordings. Big, and deliberately **not** in the
  export. Back up or rotate separately.
- `jingles/` + `jingles.m3u` — re-derivable from `scripts/generate-jingles.sh`,
  so backup is optional.

Everything else (`voice/`, `auto.m3u`, `now-playing.json`, the queue files)
is ephemeral and regenerates within minutes of a fresh boot.

A nightly tar of `state/` to an external box covers everything, archives
included. If that's too big, tar `state/archive/` on its own schedule and take
the admin export before each update — see
[`docs/updating.md`](docs/updating.md#before-you-update).
