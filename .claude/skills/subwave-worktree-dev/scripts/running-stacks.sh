#!/usr/bin/env bash
# running-stacks.sh — which SUB/WAVE stacks are running, and from which checkout.
#
# Read from the containers' own compose labels, never from a compose file:
# `docker compose down` acts only on the project of the checkout it runs from, so
# it cannot stop a stack another checkout started, and a stack whose checkout was
# deleted while it ran (an orphan) has no compose file left to stop it with.
# Every SUB/WAVE dev and prod file fixes the container names (sub-wave-*), so any
# of these stacks blocks starting another one.
#
# Read-only: it lists containers and checks paths, nothing else.
#
# Usage:
#   running-stacks.sh [worktree-path]
#
# Exit status:
#   0  nothing is running, or only this worktree's own stack
#   3  a stack from another, live checkout is running: stop it from there
#   4  an ORPHANED stack is running (its checkout or compose file is gone):
#      download a backup first, then ask the user before removing anything
#
# SUBWAVE_CONTAINER_PREFIX overrides the name prefix (default sub-wave-), for tests.

set -uo pipefail

PREFIX="${SUBWAVE_CONTAINER_PREFIX:-sub-wave-}"
TARGET=""
if [ -n "${1:-}" ]; then
  TARGET="$(cd "$1" 2>/dev/null && pwd)" || TARGET="$1"
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "[stacks] docker not found: nothing to check"
  exit 0
fi

rows="$(docker ps --format '{{.Names}}	{{.Label "com.docker.compose.project"}}	{{.Label "com.docker.compose.project.working_dir"}}	{{.Label "com.docker.compose.project.config_files"}}' 2>/dev/null)" || {
  echo "[stacks] docker ps failed: is the daemon up? Nothing was checked." >&2
  exit 0
}

# One line per project: project<TAB>working_dir<TAB>config_files<TAB>names
projects="$(printf '%s\n' "$rows" | awk -F'\t' -v prefix="$PREFIX" '
  index($1, prefix) == 1 {
    k = $2 "\t" $3 "\t" $4
    if (k in names) names[k] = names[k] " " $1; else names[k] = $1
  }
  END { for (k in names) print k "\t" names[k] }' | sort)"

if [ -z "$projects" ]; then
  echo "[stacks] no SUB/WAVE containers are running"
  exit 0
fi

status=0
while IFS=$'\t' read -r project dir files names; do
  [ -n "$project" ] || continue
  missing=""
  if [ ! -d "$dir" ]; then
    missing="its checkout ($dir) no longer exists"
  else
    IFS=',' read -r -a list <<< "$files"
    for f in "${list[@]}"; do
      [ -f "$f" ] || { missing="its compose file ($f) no longer exists"; break; }
    done
  fi

  if [ -n "$missing" ]; then
    cat <<EOM
[stacks] ORPHANED stack "$project": $missing.
         containers: $names
         Its checkout was removed while it ran. docker compose down from another checkout acts
         on that checkout's own project, so it cannot stop these containers.
         Do NOT stop or remove anything yet. While its controller still runs, it may hold the
         only copy of that station's library (its file can be deleted under it), so download a
         backup first, with that station's admin user and password:
           curl -fsS -u "\$ADMIN_USER:\$ADMIN_PASS" http://localhost:7701/backup/export -o subwave-backup.zip
         Then ask the user before removing anything. Only once they agree:
           docker stop $names && docker rm $names
EOM
    status=4
  elif [ -n "$TARGET" ] && [ "$dir" = "$TARGET" ]; then
    echo "[stacks] this worktree's stack is running ($names)"
  else
    first="${files%%,*}"
    cat <<EOM
[stacks] a stack from another checkout is running: "$project" from $dir
         containers: $names
         Stop it from its own checkout (down from here cannot reach it):
           cd "$dir" && docker compose -f "$first" down
EOM
    [ "$status" = 4 ] || status=3
  fi
done <<< "$projects"

exit "$status"
