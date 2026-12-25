#!/usr/bin/env bash
# running-stacks.sh — which SUB/WAVE stacks are running, and from which checkout.
#
# Read from the containers' own compose labels, never from a compose file.
# `docker compose down` acts on one compose project, which is named after the
# checkout's folder unless -p says otherwise: from another checkout it reaches a
# stack only when both folders have the same name, so this prints the stop
# command with the stack's own project name and compose files. A stack whose
# checkout was deleted while it ran (an orphan) has no compose file left at all.
# Every SUB/WAVE dev and prod file fixes the container names (sub-wave-*), so any
# of these stacks blocks starting another one.
#
# Read-only: it lists and inspects containers and checks paths, nothing else.
#
# Usage:
#   running-stacks.sh [worktree-path]
#
# Exit status:
#   0  nothing is running, or only this worktree's own stack
#   3  a stack from another, live checkout is running: stop it from there
#   4  an ORPHANED stack is running (its checkout or compose file is gone):
#      back up, check the backup holds the library, then ask before removing anything
#   5  docker could not be asked: nothing is known, so do not assume nothing runs
#   6  a sub-wave-* container docker compose did not start (no compose labels):
#      nothing here knows what it is, so ask the user; never stop it unasked
#
# Precedence when several apply: 4, then 6, then 3.
#
# SUBWAVE_CONTAINER_PREFIX (default sub-wave-) and SUBWAVE_DOCKER (default docker)
# are for tests.

set -uo pipefail

PREFIX="${SUBWAVE_CONTAINER_PREFIX:-sub-wave-}"
DOCKER="${SUBWAVE_DOCKER:-docker}"
TARGET=""
if [ -n "${1:-}" ]; then
  TARGET="$(cd "$1" 2>/dev/null && pwd)" || TARGET="$1"
fi

if ! command -v "$DOCKER" >/dev/null 2>&1; then
  echo "[stacks] docker was not found, so nothing could be checked. Do not assume nothing is running." >&2
  exit 5
fi

# Fields are split on a unit separator, never a tab: read splits on tabs as
# whitespace and folds empty fields together, which shifted a container with no
# compose labels into the project column.
US=$'\x1f'
FORMAT="{{.Names}}$US{{.Label \"com.docker.compose.project\"}}$US{{.Label \"com.docker.compose.project.working_dir\"}}$US{{.Label \"com.docker.compose.project.config_files\"}}"
rows="$("$DOCKER" ps --format "$FORMAT" 2>/dev/null)" || {
  echo "[stacks] docker ps failed (is the daemon up, and may this user reach it?). Nothing was" >&2
  echo "         checked, so do not assume nothing is running." >&2
  exit 5
}

# One line per project: project, working_dir, config_files, names (US-separated).
projects="$(printf '%s\n' "$rows" | awk -F "$US" -v prefix="$PREFIX" -v us="$US" '
  index($1, prefix) == 1 {
    k = $2 us $3 us $4
    if (k in names) names[k] = names[k] " " $1; else names[k] = $1
  }
  END { for (k in names) print k us names[k] }' | sort)"

if [ -z "$projects" ]; then
  echo "[stacks] no SUB/WAVE containers are running"
  exit 0
fi

# The library.db an orphan's controller has open: under the host folder mounted at
# /var/sub-wave, or under stations/<id>/ when that folder holds several stations.
library_of() {
  local name station id
  for name in "$@"; do
    station="$("$DOCKER" inspect --format '{{range .Mounts}}{{if eq .Destination "/var/sub-wave"}}{{.Source}}{{end}}{{end}}' "$name" 2>/dev/null)"
    [ -n "$station" ] && break
  done
  [ -n "$station" ] || return 1
  if [ -f "$station/stations/active.json" ]; then
    id="$(sed -n 's/.*"activeId"[[:space:]]*:[[:space:]]*"\([A-Za-z0-9_-]*\)".*/\1/p' "$station/stations/active.json" | head -1)"
    [ -n "$id" ] && station="$station/stations/$id"
  fi
  printf '%s/library.db' "$station"
}

# The same folder, through whatever symlinks either path takes.
same_dir() {
  local a b
  a="$(cd "$1" 2>/dev/null && pwd -P)" || return 1
  b="$(cd "$2" 2>/dev/null && pwd -P)" || return 1
  [ "$a" = "$b" ]
}

status=0
unlabelled=""
while IFS="$US" read -r project dir files names; do
  [ -n "$names" ] || continue
  if [ -z "$project" ]; then
    # Started by hand (docker run), not by compose: no checkout to name.
    unlabelled="${unlabelled:+$unlabelled }$names"
    continue
  fi
  missing=""
  IFS=',' read -r -a list <<< "$files"
  if [ ! -d "$dir" ]; then
    missing="its checkout ($dir) no longer exists"
  else
    for f in "${list[@]}"; do
      [ -f "$f" ] || { missing="its compose file ($f) no longer exists"; break; }
    done
  fi

  if [ -n "$missing" ]; then
    # shellcheck disable=SC2086 # names is a space-separated list of container names
    lib="$(library_of $names)" || lib="<the station folder>/library.db (its controller's /var/sub-wave mount)"
    cat <<EOM
[stacks] ORPHANED stack "$project": $missing.
         containers: $names
         Its checkout was removed while it ran, so no compose file is left to stop it with.
         Do NOT stop or remove anything yet: its controller may hold the only copy of that
         station's library, open from a file that may no longer be at $lib.
         1. Download a backup while it still runs, with that station's admin user and password:
              curl -fsS -u "\$ADMIN_USER:\$ADMIN_PASS" http://localhost:7701/backup/export -o subwave-backup.zip
         2. Check that the backup holds the library:
              unzip -l subwave-backup.zip library.db
            Only if it is listed, ask the user before stopping or removing anything. Once they agree:
              docker stop $names && docker rm $names
         3. If it is not listed, do NOT stop anything. A controller older than the fix leaves the
            library out of the backup when no file is at that path, though it still holds it open.
            Put an empty file there, download again, then take the empty file away again:
              [ -e "$lib" ] || touch "$lib"
              curl -fsS -u "\$ADMIN_USER:\$ADMIN_PASS" http://localhost:7701/backup/export -o subwave-backup-2.zip
              [ -s "$lib" ] || rm -f "$lib"
              unzip -l subwave-backup-2.zip library.db
            If that one lists it, go back to step 2's question. If not, leave the stack running and
            ask the user: that controller is still the only copy of the library.
EOM
    status=4
  elif [ -n "$TARGET" ] && { [ "$dir" = "$TARGET" ] || same_dir "$dir" "$TARGET"; }; then
    echo "[stacks] this worktree's stack is running ($names)"
  else
    stop="cd \"$dir\" && docker compose -p \"$project\""
    for f in "${list[@]}"; do stop="$stop -f \"$f\""; done
    cat <<EOM
[stacks] a stack from another checkout is running: "$project" from $dir
         containers: $names
         Stop it with its own project and compose files:
           $stop down
EOM
    [ "$status" = 4 ] || [ "$status" = 6 ] || status=3
  fi
done <<< "$projects"

if [ -n "$unlabelled" ]; then
  cat <<EOM
[stacks] running containers with SUB/WAVE names that were not started by docker compose:
         $unlabelled
         They hold the names a SUB/WAVE stack needs, so no stack can start beside them. Nothing
         here knows what they are or what they hold (one could be a station's only copy of its
         library), so ask the user about them; do not stop or remove them unasked.
EOM
  [ "$status" = 4 ] || status=6
fi

exit "$status"
