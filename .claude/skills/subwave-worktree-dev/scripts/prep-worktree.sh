#!/usr/bin/env bash
# prep-worktree.sh — stage a SUB/WAVE git worktree so it can run the dev stack.
#
# A git worktree checks out every TRACKED file, but the dev stack also needs
# a handful of gitignored files that do NOT travel with the checkout:
#   - .env                       (root .env — the controller's ONLY env_file in dev compose:
#                                 ADMIN_*, SITE_URL, NAVIDROME_*, LLM/TTS keys)
#   - controller/.env            (LEGACY — no compose file reads it any more; its keys are
#                                 folded into the worktree's root .env where missing)
#   - web/.env.local             (dev API/stream URL overrides for the web UI; scaffolded
#                                 against $SUBWAVE_DEV_HOST, default localhost, if main has none)
#   - docker/.env                (compose variable substitution — legacy; harmless to copy if present)
#   - state/setup-config.json    (Navidrome creds the wizard saved; copying skips /onboarding)
#   - state/secrets.env          (cloud LLM/TTS API keys, if the main checkout has any)
#   - state/settings.json        (operator's LLM provider, personas, shows, TTS config)
#   - state/moods.json           (library mood tagging — produced by `npm run tag`, expensive to redo)
#   - state/sfx.json + sfx/      (sound-effects catalogue + rendered WAVs)
#   - state/jingles.json + .m3u + jingles/   (pre-rendered station idents)
#   - state/recent-plays.json    (24h play log — used by library-deep-cut + picker dedup)
#   - state/sessions/, voice/    (archived sessions + persona TTS reference voices)
#   - web/node_modules           (needed by `npm run dev`)
#   - the station's data dir     (bind-mounted into the containers): OUTSIDE the worktree,
#                                 named by STATE_DIR in the worktree's .env
#
# This copies the env files from the main working tree, runs npm install, and
# mirrors the operator's DECLARATIVE state — settings, mood-tagging, sfx,
# jingles, sessions, voice — so the worktree boots into the same station the
# operator already configured on main, with the same LLM provider, personas,
# library moods, and rendered jingles. RUNTIME state (current session, queue,
# archived hourly streams, listener logs, container-generated secrets) is NOT
# copied — those would clash with whatever the worktree's containers produce
# fresh on first boot. The broadcast container generates its own
# state/icecast-secrets.env on first boot, so there's nothing to copy there.
#
# Usage:
#   prep-worktree.sh [worktree-path]   # worktree-path defaults to $PWD
#   prep-worktree.sh --reset-state     # wipe + re-scaffold state/ first
#   prep-worktree.sh --skip-npm        # skip the npm install step
#   prep-worktree.sh --move-state      # move a worktree's old ./state out (only when asked)
#   SUBWAVE_WORKTREE_STATE_ROOT=/dir prep-worktree.sh   # where worktree stations live
#                                     # (default ~/.local/state/subwave/worktree-stations)
#   SUBWAVE_DEV_HOST=100.x.y.z prep-worktree.sh   # host baked into a scaffolded web/.env.local
#                                                 # (e.g. a Tailscale IP for viewing from another device)

set -euo pipefail

WORKTREE=""
RESET_STATE=0
SKIP_NPM=0
MOVE_STATE=0
for arg in "$@"; do
  case "$arg" in
    --reset-state) RESET_STATE=1 ;;
    --skip-npm)    SKIP_NPM=1 ;;
    --move-state)  MOVE_STATE=1 ;;
    -h|--help)     grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*)            echo "unknown flag: $arg" >&2; exit 2 ;;
    *)             WORKTREE="$arg" ;;
  esac
done

WORKTREE="${WORKTREE:-$PWD}"
[ -d "$WORKTREE" ] || { echo "error: no such directory: $WORKTREE" >&2; exit 1; }
WORKTREE="$(cd "$WORKTREE" && pwd)"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# The main working tree is the parent of the shared (common) .git directory.
# For a linked worktree, --git-common-dir points back at the main repo's .git.
GIT_COMMON="$(git -C "$WORKTREE" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || {
  echo "error: $WORKTREE is not inside a git repository" >&2; exit 1; }
MAIN="$(cd "$(dirname "$GIT_COMMON")" && pwd)"

if [ "$MAIN" = "$WORKTREE" ]; then
  echo "error: $WORKTREE IS the main working tree — there is nothing to prep." >&2
  echo "       Use the subwave-control skill to start the stack directly." >&2
  exit 1
fi

echo "[prep] main working tree: $MAIN"
echo "[prep] target worktree:   $WORKTREE"

# ── env files ───────────────────────────────────────────────────────────────
copy_env() {
  local rel="$1"
  local src="$MAIN/$rel"
  local dst="$WORKTREE/$rel"
  if [ ! -e "$src" ]; then
    echo "[prep] skip   $rel — not present in main; the stack may not work without it"
    return
  fi
  if [ -e "$dst" ]; then
    echo "[prep] keep   $rel — already in worktree (left untouched)"
    return
  fi
  mkdir -p "$(dirname "$dst")"
  cp "$src" "$dst"
  echo "[prep] copied $rel"
  # STATE_DIR and STEMS_DIR in main's .env name the MAIN station's data: a copy
  # that kept them would run this branch against it. Never carried over.
  if [ "$rel" = .env ] && grep -q -E '^[[:space:]]*(export[[:space:]]+)?(STATE_DIR|STEMS_DIR)[[:space:]]*=' "$dst"; then
    drop_env_keys "$dst" STATE_DIR,STEMS_DIR
    echo "[prep]        left out main's STATE_DIR/STEMS_DIR: they name the main station's data"
  fi
}

# Rewrite a dotenv file without these keys' records (env-keys.awk), in place, so
# its mode stays as it was.
drop_env_keys() {
  local file="$1" keys="$2" tmp
  tmp="$(mktemp "$file.XXXXXX")"
  awk -v mode=drop -v keys="$keys" -f "$SCRIPT_DIR/env-keys.awk" "$file" > "$tmp"
  cat "$tmp" > "$file"
  rm -f "$tmp"
}

env_get() { [ -f "$2" ] && awk -v mode=get -v keys="$1" -f "$SCRIPT_DIR/env-keys.awk" "$2" || true; }

copy_env .env
copy_env docker/.env

# Dev compose reads ONLY the root .env (`env_file: ./.env`) since the compose
# rename (8ec21021). A main checkout set up before that still keeps its
# Navidrome creds and API keys in controller/.env, which nothing reads — so a
# copied root .env boots a fresh station that can't reach Navidrome
# (needsSetup: true, "could not reach http://navidrome:4533"). Fold any key the
# legacy file has into the worktree's root .env, never overriding one it sets.
# ICECAST_* is skipped: the root .env also feeds compose substitution, so a
# folded password would override the one the broadcast container generates.
LEGACY_ENV="$MAIN/controller/.env"
ROOT_ENV="$WORKTREE/.env"
if [ -f "$LEGACY_ENV" ]; then
  touch "$ROOT_ENV"
  # Compare against the ORIGINAL root keys, not the growing destination.
  # Keep every eligible legacy assignment in order so Compose still resolves
  # duplicate keys and interpolation itself. Never source or re-quote values.
  merged="$(awk -f "$SCRIPT_DIR/merge-env.awk" "$ROOT_ENV" "$LEGACY_ENV")"
  if [ -n "$merged" ]; then
    printf '\n# Folded in from the main checkout'"'"'s legacy controller/.env by prep-worktree.sh\n%s\n' "$merged" >> "$ROOT_ENV"
    echo "[prep] folded legacy controller/.env into .env (root wins, ICECAST_*, STATE_DIR and STEMS_DIR skipped)"
  else
    echo "[prep] keep   .env — already has every key from legacy controller/.env"
  fi
fi

if [ -e "$MAIN/web/.env.local" ]; then
  copy_env web/.env.local
elif [ -e "$WORKTREE/web/.env.local" ]; then
  echo "[prep] keep   web/.env.local — already in worktree (left untouched)"
else
  # Without it the web UI calls same-origin /api, which only the prod Caddy
  # edge serves — the dev player loads but never reaches the controller.
  DEV_HOST="${SUBWAVE_DEV_HOST:-localhost}"
  printf 'NEXT_PUBLIC_API_URL=http://%s:7701\nNEXT_PUBLIC_STREAM_URL=http://%s:7702/stream.mp3\n' \
    "$DEV_HOST" "$DEV_HOST" > "$WORKTREE/web/.env.local"
  echo "[prep] wrote  web/.env.local (host $DEV_HOST — set SUBWAVE_DEV_HOST to view from another device)"
fi

# ── where this worktree's station data lives ────────────────────────────────
# Outside the worktree, named by STATE_DIR in its .env (the dev compose mounts
# ${STATE_DIR:-./state}). A worktree is removed when its work is done, sometimes
# while its stack still runs, and that delete walks the tree and stops at the
# first file the containers own: a ./state inside it loses whatever came first,
# the library the running controller has open included. Outside, removing the
# worktree never touches the station. One folder per worktree path, so two
# worktrees never share one, and never the main checkout's.
ROOT_ENV="$WORKTREE/.env"
touch "$ROOT_ENV"
DOCKER="${SUBWAVE_DOCKER:-docker}"   # overridable for tests only
MARKER=".prep-worktree-station"

# A path as a compose file in $2 reads it: relative paths are from that checkout.
abs_in() { case "$1" in /*) printf '%s' "$1" ;; "") ;; *) printf '%s/%s' "$2" "${1#./}" ;; esac; }
# Physical path of $1, symlinks resolved. A path that does not exist yet keeps its
# missing tail on its nearest existing folder, with . and .. taken out of it, so
# ../sibling is the sibling and not a folder inside this checkout. A folder this
# user cannot enter is left as written, quietly.
phys() {
  local p="$1" rest="" out part
  local -a parts=()
  case "$p" in /*) ;; *) p="$PWD/$p" ;; esac
  while [ ! -d "$p" ] && [ "$p" != "/" ] && [ -n "$p" ]; do
    rest="${p##*/}${rest:+/$rest}"
    p="${p%/*}"
    [ -n "$p" ] || p="/"
  done
  out="$(cd "$p" 2>/dev/null && pwd -P)" || out="$p"
  IFS=/ read -r -a parts <<< "$rest"
  for part in ${parts[@]+"${parts[@]}"}; do
    case "$part" in
      ""|.) ;;
      ..) out="${out%/*}"; [ -n "$out" ] || out="/" ;;
      *) out="${out%/}/$part" ;;
    esac
  done
  printf '%s' "$out"
}
dev_of() { stat -c %d "$1" 2>/dev/null || stat -f %d "$1"; }
# $1 is $2 or sits inside it (physical paths; "/" holds everything).
inside() { local a b; a="$(phys "$1")"; b="$(phys "$2")"; case "${a%/}/" in "${b%/}/"*) return 0 ;; esac; return 1; }
overlaps() { inside "$1" "$2" || inside "$2" "$1"; }

# The folder KEY in a dotenv FILE names, as Compose would mount it: any leading ~
# (any quoting; ~name is $HOME/name, as `docker compose config` shows) or $HOME /
# ${HOME} (unquoted or double-quoted) is the home folder,
# and a relative path is from BASE, the checkout. Any other $ stops prep: it
# cannot tell what Compose would make of it, so it cannot tell whether it is the
# main station.
env_path() {
  local key="$1" file="$2" base="$3" got q v
  [ -f "$file" ] || return 0
  got="$(awk -v mode=getq -v keys="$key" -f "$SCRIPT_DIR/env-keys.awk" "$file")" || return 1
  q="${got%%$'\t'*}"
  v="${got#*$'\t'}"
  [ -n "$v" ] || return 0
  case "$v" in
    "~"*) v="${v#\~}"; v="$HOME${v:+/${v#/}}" ;;
  esac
  if [ "$q" != "'" ]; then
    case "$v" in
      '$HOME') v="$HOME" ;;
      '$HOME/'*) v="$HOME/${v#\$HOME/}" ;;
      '${HOME}') v="$HOME" ;;
      '${HOME}/'*) v="$HOME/${v#\$\{HOME\}/}" ;;
    esac
  fi
  case "$v" in
    *'$'*)
      echo "error: $key in $file is \"$v\". Prep understands only a leading ~, \$HOME or \${HOME}," >&2
      echo "       so it cannot tell where Compose would put that, or whether it is the main station." >&2
      echo "       Write it as an absolute path." >&2
      return 1 ;;
  esac
  abs_in "$v" "$base"
}

MAIN_STATE="$(env_path STATE_DIR "$MAIN/.env" "$MAIN")" || exit 1
MAIN_STATE="${MAIN_STATE:-$MAIN/state}"
MAIN_STEMS="$(env_path STEMS_DIR "$MAIN/.env" "$MAIN")" || exit 1
STATE_ROOT="${SUBWAVE_WORKTREE_STATE_ROOT:-${XDG_STATE_HOME:-$HOME/.local/state}/subwave/worktree-stations}"
OWN_STATE="$STATE_ROOT/$(basename "$WORKTREE")-$(printf '%s' "$WORKTREE" | git hash-object --stdin | cut -c1-8)"
LEGACY_STATE="$WORKTREE/state"

# True when $1 is, holds or sits inside the main checkout's station data.
names_main() { overlaps "$1" "$MAIN_STATE" || overlaps "$1" "$MAIN/state"; }

append_state_dir() {
  if [ -s "$ROOT_ENV" ] && [ -n "$(tail -c1 "$ROOT_ENV")" ]; then printf '\n' >> "$ROOT_ENV"; fi
  printf '%s\n' \
    "# This worktree's station data, kept outside it by prep-worktree.sh. Removing the" \
    "# worktree leaves it: delete the folder yourself when you are done with it." \
    "STATE_DIR=$1" >> "$ROOT_ENV"
}

# How prep knows a station folder is its own: it writes this marker when it creates
# the folder (or moves one into place), naming the worktree it is for and the
# folder's own physical path. Both must match, so a copy of the folder (cp -a
# carries the marker along) is not prep's. A folder without a matching marker (one
# a user chose, one an older prep made, a marker from before it held the path, one
# Compose created as root) is never reset.
mark_own() {
  printf '%s\n' "This folder is the station data prep-worktree.sh made for one worktree." \
    "worktree=$WORKTREE" "path=$(phys "$1")" > "$1/$MARKER"
}
is_own() {
  [ -f "$1/$MARKER" ] && grep -qxF "worktree=$WORKTREE" "$1/$MARKER" \
    && grep -qxF "path=$(phys "$1")" "$1/$MARKER"
}

# Can this user remove everything inside $1? Every folder in it must be readable,
# and one with anything in it also writable and searchable (a sticky one this
# user's own); an empty folder goes with its parent. Docker makes a missing
# bind-mount folder as root (router/), and the root controller writes into it and
# makes others (skills/, tmp/, …), so a station that has run a stack usually fails
# this: a reset then refuses before removing anything.
removable_dir() {
  [ -r "$1" ] || return 1
  [ -z "$(ls -A "$1" 2>/dev/null)" ] && return 0
  { [ -w "$1" ] && [ -x "$1" ]; } || return 1
  if [ -k "$1" ] && [ ! -O "$1" ]; then return 1; fi
  return 0
}
all_removable() {
  local d
  { [ -r "$1" ] && [ -w "$1" ] && [ -x "$1" ]; } || return 1
  if [ -k "$1" ] && [ ! -O "$1" ]; then return 1; fi
  while IFS= read -r -d '' d; do
    removable_dir "$d" || return 1
  done < <(find "$1" -mindepth 1 -type d -print0 2>/dev/null)
  return 0
}

# Names of running containers with a bind mount at or inside $1, from any checkout.
# Status 2 when docker cannot be asked: callers refuse then, never assume nothing runs.
containers_using() {
  local ids out name src names=""
  command -v "$DOCKER" >/dev/null 2>&1 || return 2
  ids="$("$DOCKER" ps -q 2>/dev/null)" || return 2
  [ -n "$ids" ] || return 0
  # shellcheck disable=SC2086 # one argument per container id
  out="$("$DOCKER" inspect --format '{{$n := .Name}}{{range .Mounts}}{{$n}}{{"\t"}}{{.Source}}{{"\n"}}{{end}}' $ids 2>/dev/null)" || return 2
  while IFS=$'\t' read -r name src; do
    [ -n "$src" ] || continue
    if inside "$src" "$1"; then
      case " $names " in *" ${name#/} "*) ;; *) names="$names ${name#/}" ;; esac
    fi
  done <<< "$out"
  printf '%s' "${names# }"
}

# Refuse to change $2 (a station folder) while any stack uses it, or when docker
# cannot say. $1 names the flag, for the message.
refuse_if_in_use() {
  local using status=0
  using="$(containers_using "$2")" || status=$?
  if [ "$status" = 2 ]; then
    echo "[prep] $1: could not ask docker whether a stack uses $2, so nothing was changed." >&2
    echo "       Start docker (or fix access to it) and run this again." >&2
    exit 1
  fi
  if [ -n "$using" ]; then
    echo "[prep] $1: running containers use $2 ($using). Nothing was changed." >&2
    echo "       Stop that stack first (scripts/running-stacks.sh says from where)." >&2
    exit 1
  fi
}

# Move a station kept inside the worktree ($1) to its own folder outside it.
move_in_tree_state() {
  local src="$1"
  if [ -L "$src" ]; then
    echo "[prep] --move-state: $src is a symlink; move the folder it points to by hand." >&2
    exit 1
  fi
  if [ "$(phys "$src")" = "$(phys "$WORKTREE")" ]; then
    echo "[prep] --move-state: STATE_DIR names the worktree itself; move its station by hand." >&2
    exit 1
  fi
  refuse_if_in_use --move-state "$src"
  if [ -e "$OWN_STATE" ]; then
    echo "[prep] --move-state: $OWN_STATE already exists; nothing was moved into it." >&2
    exit 1
  fi
  mkdir -p "$(dirname "$OWN_STATE")"
  if [ "$(dev_of "$src")" != "$(dev_of "$(dirname "$OWN_STATE")")" ]; then
    echo "[prep] --move-state: $STATE_ROOT is on another disk, and a move there would copy files the" >&2
    echo "       containers own, which only root can read. Nothing was moved. Set" >&2
    echo "       SUBWAVE_WORKTREE_STATE_ROOT to a folder on the worktree's disk, or move it yourself." >&2
    exit 1
  fi
  mv "$src" "$OWN_STATE"
  mark_own "$OWN_STATE"
  if [ -n "$(env_get STATE_DIR "$ROOT_ENV")" ]; then drop_env_keys "$ROOT_ENV" STATE_DIR; fi
  append_state_dir "$OWN_STATE"
  echo "[prep] moved  ${src#"$WORKTREE"/} to $OWN_STATE (STATE_DIR set in .env)"
}

if [ -n "${STATE_DIR:-}${STEMS_DIR:-}" ]; then
  echo "[prep] note: this shell exports STATE_DIR or STEMS_DIR, which outrank the worktree's .env in"
  echo "       docker compose. Run this worktree's stack with: env -u STATE_DIR -u STEMS_DIR docker compose ..."
fi

CUR="$(env_path STATE_DIR "$ROOT_ENV" "$WORKTREE")" || exit 1
REPOINTED=0
# Staged by an older prep that copied main's .env whole: it names the main station.
if [ -n "$CUR" ] && names_main "$CUR"; then
  drop_env_keys "$ROOT_ENV" STATE_DIR
  echo "[prep] STATE_DIR in this worktree's .env named the main checkout's station ($CUR)."
  echo "       A stack started here would have run this branch against it. Pointed at its own folder instead."
  CUR=""
  REPOINTED=1
fi
CUR_STEMS="$(env_path STEMS_DIR "$ROOT_ENV" "$WORKTREE")" || exit 1
if [ -n "$CUR_STEMS" ] && { { [ -n "$MAIN_STEMS" ] && overlaps "$CUR_STEMS" "$MAIN_STEMS"; } || names_main "$CUR_STEMS"; }; then
  drop_env_keys "$ROOT_ENV" STEMS_DIR
  echo "[prep] left out STEMS_DIR: it named the main station's stem cache"
fi

# A station kept inside the worktree, the way older preps staged it: STATE_DIR
# naming a folder in it, or no STATE_DIR and a ./state with something in it.
IN_TREE=""
if [ -n "$CUR" ]; then
  if inside "$CUR" "$WORKTREE"; then IN_TREE="$CUR"; fi
elif [ "$REPOINTED" = 1 ]; then
  if [ -d "$LEGACY_STATE" ] && [ -n "$(ls -A "$LEGACY_STATE" 2>/dev/null)" ]; then
    echo "[prep] left   ./state where it is: an older prep scaffolded it, but with STATE_DIR naming the"
    echo "       main station no stack here used it. Delete it yourself if you do not want it."
  fi
elif [ -d "$LEGACY_STATE" ] && [ -n "$(ls -A "$LEGACY_STATE" 2>/dev/null)" ]; then
  IN_TREE="$LEGACY_STATE"
fi

if [ -n "$IN_TREE" ] && [ "$MOVE_STATE" = 1 ]; then
  move_in_tree_state "$IN_TREE"
  STATE="$OWN_STATE"
elif [ -n "$IN_TREE" ]; then
  # Its station stays where it is: nothing is moved unless asked.
  STATE="$IN_TREE"
  echo "[prep] keep   ${IN_TREE#"$WORKTREE"/} — this worktree keeps its station inside it (staged the old way); nothing is moved."
  echo "       Removing the worktree while its stack runs can delete part of that station. To move it"
  echo "       out: stop the stack, then rerun with --move-state."
elif [ -n "$CUR" ]; then
  STATE="$CUR"
  echo "[prep] keep   STATE_DIR=$CUR — already set in the worktree's .env"
else
  STATE="$OWN_STATE"
  append_state_dir "$OWN_STATE"
  echo "[prep] STATE_DIR=$OWN_STATE — this worktree's station data, outside it"
fi
if [ "$MOVE_STATE" = 1 ] && [ -z "$IN_TREE" ]; then
  echo "[prep] --move-state: nothing to move (the station is already outside the worktree, in $STATE)"
fi
if names_main "$STATE"; then
  echo "error: $STATE is the main checkout's station data; refusing to stage a worktree on it." >&2
  exit 1
fi

# ── fresh station scaffold ──────────────────────────────────────────────────
# --reset-state empties the station folder, so only a real folder prep made for
# this worktree (its marker), only while no stack uses it, and never on a guess.
# It refuses before removing anything when it can tell it would stop partway, and
# it keeps the folder and its marker, so a reset cut short anyway can be run again.
if [ "$RESET_STATE" = 1 ] && { [ -e "$STATE" ] || [ -L "$STATE" ]; }; then
  if [ -L "$STATE" ]; then
    echo "[prep] --reset-state: $STATE is a symlink. Prep resets only a real folder, so nothing was" >&2
    echo "       removed; reset the folder it points to yourself, or name that folder in STATE_DIR." >&2
    exit 1
  fi
  if ! is_own "$STATE"; then
    echo "[prep] --reset-state: $STATE was not made by prep for this worktree (it has no $MARKER" >&2
    echo "       naming this worktree and this folder), so it is not removed. Delete it yourself if" >&2
    echo "       you mean to start over." >&2
    exit 1
  fi
  refuse_if_in_use --reset-state "$STATE"
  if ! all_removable "$STATE"; then
    echo "[prep] --reset-state: parts of $STATE belong to root (the containers made them), so prep" >&2
    echo "       cannot remove them. Nothing was removed. To reset it, run" >&2
    echo "         sudo rm -rf \"$STATE\"" >&2
    echo "       then prep again: it makes and marks a new folder." >&2
    exit 1
  fi
  echo "[prep] --reset-state: emptying $STATE (its marker stays)"
  if ! find "$STATE" -mindepth 1 -maxdepth 1 ! -name "$MARKER" -exec rm -rf {} +; then
    echo "[prep] --reset-state: not everything in $STATE could be removed. Its marker is kept, so" >&2
    echo "       --reset-state can run again once that is fixed (or: sudo rm -rf \"$STATE\", then prep)." >&2
    exit 1
  fi
fi

if [ ! -e "$STATE" ]; then
  mkdir -p "$STATE"
  mark_own "$STATE"
fi
mkdir -p "$STATE"/logs "$STATE"/voice "$STATE"/jingles "$STATE"/sessions "$STATE"/archive "$STATE"/sfx
# router/ is deliberately not made here, though Docker then makes it as root: it
# holds the router's plugins/, and the router runs plugin code as ROUTER_UID
# (1000 by default), on most dev boxes this user's own uid. A router/ this user
# owned would let that process swap plugins/ out, which the router's rules forbid
# (router/CLAUDE.md). stems/ needs nothing: the broadcast entrypoint opens it 777.

# Liquidsoap inside the container runs as a non-host uid and writes
# state/logs/radio.log on boot. A fresh mkdir gives 755, which makes that write
# fail with EACCES and crash-loops the container. Widen the tree so every
# container uid can read+write. (The main checkout ends up 777 the same way
# after its first container run; this just front-loads it.)
#
# `|| true` because re-running prep against an established worktree hits files
# the container created as root — those are already 0666/0777 from the container's
# umask, so the chmod is a no-op but bash still errors on the EPERM. Don't bail
# the whole prep over cosmetic permission warnings on a re-run.
chmod -R a+rwX "$STATE" 2>/dev/null || true

# icecast-secrets.env — the broadcast container generates this on first boot
# if it doesn't exist (mode 0644 so liquidsoap inside the same container can
# source it), so worktrees don't need to copy anything. The file is just
# three ICECAST_*_PASSWORD lines; a fresh worktree gets fresh passwords on
# first `docker compose up -d`. Nothing to scaffold here.

# Liquidsoap starts BEFORE the controller, so these must exist at boot or
# radio.liq errors on the missing read. The controller would otherwise write
# them on startup (see controller/src/settings.ts). Values are the code
# defaults: jingleRatio 30, crossfadeDuration 10.0.
[ -f "$STATE/liquidsoap_jingle_ratio.txt" ] || { echo 30   > "$STATE/liquidsoap_jingle_ratio.txt"; echo "[prep] wrote state/liquidsoap_jingle_ratio.txt (30)"; }
[ -f "$STATE/liquidsoap_crossfade.txt" ]    || { echo 10.0 > "$STATE/liquidsoap_crossfade.txt";    echo "[prep] wrote state/liquidsoap_crossfade.txt (10.0)"; }

# Playlists liquidsoap watches with reload_mode="watch" — must exist as files.
[ -f "$STATE/auto.m3u" ]    || { : > "$STATE/auto.m3u";    echo "[prep] touched state/auto.m3u (empty — controller refills it)"; }
[ -f "$STATE/jingles.m3u" ] || { : > "$STATE/jingles.m3u"; echo "[prep] touched state/jingles.m3u (empty — run generate-jingles.sh later if wanted)"; }

# Mirror the operator's declarative state from main so the worktree boots
# into the same configured station (LLM provider, personas, shows, moods,
# sfx, jingles, sessions) instead of an empty default install. The helper
# below handles both files and directories; runtime state (queue.json,
# session.json, archive/, logs/, listeners.jsonl, now-playing.json) is
# deliberately NOT mirrored — those would clash with what the worktree's
# own containers produce on first boot.
copy_state_file() {
  local rel="$1"
  local src="$MAIN_STATE/$rel"
  local dst="$STATE/$rel"
  if [ ! -e "$src" ]; then
    echo "[prep] skip   state/$rel — not present in main"
    return
  fi
  if [ -e "$dst" ]; then
    # The mkdir above scaffolds sfx/jingles/sessions/voice as empty dirs
    # before the copy step runs, so treating "already exists" as "keep
    # untouched" would lock in those empties. If the worktree's copy is an
    # empty directory but main's is populated, replace it; otherwise honour
    # the keep so operator edits aren't clobbered.
    if [ -d "$dst" ] && [ -d "$src" ] && [ -z "$(ls -A "$dst" 2>/dev/null)" ] && [ -n "$(ls -A "$src" 2>/dev/null)" ]; then
      : # replaced below, once the copy has landed
    else
      echo "[prep] keep   state/$rel — already in worktree (left untouched)"
      return
    fi
  fi
  mkdir -p "$(dirname "$dst")"
  # The stack writes some of main's files readable only by root (settings.json,
  # setup-config.json and secrets.env are 0600). Prep does not use sudo, never
  # changes main's files, and never reads what it cannot: it skips them and says
  # how to copy each one privately. A folder is copied whole or not at all.
  # A file this user cannot read is skipped before any copy; a folder with one in
  # it fails the copy into a temporary name, which is then removed.
  if [ ! -r "$src" ]; then
    unreadable_skip "$rel" "$src" "$dst"
    return
  fi
  local tmp="$dst.prep-$$"
  if ! cp -R "$src" "$tmp" 2>/dev/null; then
    rm -rf "$tmp"
    unreadable_skip "$rel" "$src" "$dst"
    return
  fi
  if [ -d "$dst" ]; then rmdir "$dst"; fi
  mv "$tmp" "$dst"
  echo "[prep] copied state/$rel"
}

SKIPPED=""
unreadable_skip() {
  local rel="$1" src="$2" dst="$3"
  echo "[prep] skip   state/$rel — main's copy is readable only by its owner (root: the stack writes it"
  echo "       that way). Prep does not use sudo and did not read it. To copy it yourself, kept private:"
  if [ -d "$src" ]; then
    # Its contents, dotfiles included, into the folder the scaffold already made,
    # or a new one: never the folder nested inside it.
    echo "         sudo mkdir -p \"$dst\" && sudo cp -pR \"$src/.\" \"$dst/\""
  else
    echo "         sudo cp -p \"$src\" \"$dst\""
  fi
  SKIPPED="$SKIPPED $rel"
}

# Files that hold keys or passwords stay readable by their owner alone. Run after
# every copy, and after the scaffold's chmod -R above, which would otherwise open
# them up again on every rerun. A file root owns (the stack's own) is left as it is.
keep_private() {
  local f
  for f in settings.json setup-config.json secrets.env; do
    if [ -f "$STATE/$f" ] && [ -O "$STATE/$f" ]; then chmod 0600 "$STATE/$f"; fi
  done
}

# Onboarding shortcut: skip the /onboarding flow per branch.
copy_state_file setup-config.json
copy_state_file secrets.env

# Operator-configured station: LLM provider, personas, shows, TTS config.
# Without this the controller boots with default settings (llm.model empty),
# every LLM call returns "fetch failed", and the new skills don't run.
copy_state_file settings.json

# Library mood tagging — expensive to regenerate (`npm run tag` walks the
# whole library through the LLM). Copy as-is so the picker has the same
# mood pool the operator already tagged on main.
copy_state_file moods.json

# Sound-effects + jingles catalogue and rendered WAVs. The .json files
# carry the metadata the admin UI lists; the directories carry the actual
# audio liquidsoap mixes in.
copy_state_file sfx.json
copy_state_file sfx
copy_state_file jingles.json
copy_state_file jingles.m3u
copy_state_file jingles

# 24h play log — the picker and the new library-deep-cut skill key off
# this for dedup. Without it the worktree behaves as if nothing has ever
# been played.
copy_state_file recent-plays.json

# Archived DJ sessions + Chatterbox reference voices.
copy_state_file sessions
copy_state_file voice

keep_private
echo "[prep] state/ mirrored — operator's declarative settings/moods/sfx/jingles copied; runtime state (queue, current session, archive, logs) stays fresh."
if [ -n "$SKIPPED" ]; then
  echo "[prep] NOTE: not copied, because only root can read them:$SKIPPED. Run the sudo cp lines above,"
  echo "       or the worktree's station starts without them (no setup-config.json: the /onboarding"
  echo "       wizard; no settings.json: default settings, no LLM model; no secrets.env: no cloud keys)."
fi

# ── web dependencies ────────────────────────────────────────────────────────
if [ "$SKIP_NPM" = 1 ]; then
  echo "[prep] --skip-npm: leaving web/node_modules as-is"
elif [ -d "$WORKTREE/web/node_modules" ]; then
  echo "[prep] web/node_modules already present — skipping npm install"
else
  echo "[prep] installing web dependencies (npm install — can take a few minutes)…"
  ( cd "$WORKTREE/web" && npm install )
  echo "[prep] web dependencies installed"
fi

cat <<EOM

[prep] done. Station data: $STATE
Start the dev stack from the worktree (env -u: only the worktree's .env names its data):
  cd "$WORKTREE" && env -u STATE_DIR -u STEMS_DIR docker compose -f docker-compose.dev.yml up -d --build
  cd "$WORKTREE/web" && npm run dev                                           # web hot-reloads — run this in the background

Verify on-air (give Liquidsoap ~5s to connect):
  curl -sf http://localhost:7701/health    # expect {"status":"on-air"}
  curl -sf -o /dev/null -w '%{http_code}\\n' http://localhost:7700   # expect 200

Before this worktree or its herdr workspace is closed, stop its stack first:
  cd "$WORKTREE" && env -u STATE_DIR -u STEMS_DIR docker compose -f docker-compose.dev.yml down
EOM
