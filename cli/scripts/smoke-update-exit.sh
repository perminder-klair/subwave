#!/usr/bin/env bash
# Regression check for #2205: `subwave update` must exit non-zero when any step
# fails (stack not running, git pull, image pull, build, up), so a script or cron
# job can tell that an update didn't land. A failed image pull still runs build
# and up, but ends with a stale-images warning instead of "update complete".
#
# Usage: cli/scripts/smoke-update-exit.sh <path-to-subwave>
#
# Works with a compiled binary or a wrapper around `tsx src/cli.ts`, and needs no
# tagged version. Never talks to a daemon or a real station: it uses scratch
# installs, a scratch HOME and fake `docker` and `git` first on PATH. The fakes
# log each verb they're asked for and fail on request:
#   FAKE_STACK_DOWN=1   `docker compose ps -q` reports no containers
#   FAKE_PULL_EXIT=n    exit code of `docker compose pull`
#   FAKE_BUILD_EXIT=n   exit code of `docker compose build`
#   FAKE_UP_EXIT=n      exit code of `docker compose up`
#   FAKE_GIT_EXIT=n     exit code of `git`
#   FAKE_INSPECT_PARTIAL=1  `docker image inspect` leaves out the running image
#                       and exits 1
# The fake also answers the image cleanup's reads (#2608) from fixtures: a station
# running release 1.37.0, with 1.36.0, 1.35.0 and an untagged 1.34.0 beside it,
# one dangling build of its own, and another project's image under the same GHCR
# owner. It logs each `rmi` it's asked for, so the checks can say what went.

set -euo pipefail

if [ "$#" -ne 1 ] || [ ! -x "$1" ]; then
  echo "usage: $0 <path-to-subwave>" >&2
  exit 2
fi
binary="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"

scratch="$(mktemp -d)"
trap 'rm -rf -- "${scratch:?}"' EXIT
mkdir -p "$scratch/bin" "$scratch/home" "$scratch/fixtures"

GHCR=ghcr.io/perminder-klair
SRC=https://github.com/perminder-klair/subwave
ID137=sha256:1370000000000000000000000000000000000000000000000000000000000000
ID136=sha256:1360000000000000000000000000000000000000000000000000000000000000
ID135=sha256:1350000000000000000000000000000000000000000000000000000000000000
ID134=sha256:1340000000000000000000000000000000000000000000000000000000000000
IDBUILD=sha256:b000000000000000000000000000000000000000000000000000000000000000
IDOTHER=sha256:0e00000000000000000000000000000000000000000000000000000000000000
printf '%s\n' "$ID137" "$ID136" "$ID135" "$ID134" "$IDBUILD" "$IDOTHER" >"$scratch/fixtures/ids"
release() { # release <id> <version> <tag|"">
  local tags='[]'
  [ -n "$3" ] && tags="[\"$GHCR/subwave-controller:$3\"]"
  printf '{"Id":"%s","RepoTags":%s,"RepoDigests":["%s/subwave-controller@sha256:%s"],"Config":{"Labels":{"org.opencontainers.image.source":"%s","org.opencontainers.image.version":"%s"}},"Size":1000000000}' \
    "$1" "$tags" "$GHCR" "${1#sha256:}" "$SRC" "$2"
}
images() { # images [--without-running]
  echo '['
  [ "${1:-}" = --without-running ] || { release "$ID137" 1.37.0 1.37.0; echo ','; }
  release "$ID136" 1.36.0 1.36.0; echo ','
  release "$ID135" 1.35.0 1.35.0; echo ','
  release "$ID134" 1.34.0 ''; echo ','
  printf '{"Id":"%s","RepoTags":[],"RepoDigests":[],"Config":{"Labels":{"com.docker.compose.project":"smoke"}},"Size":500000000},' "$IDBUILD"
  printf '{"Id":"%s","RepoTags":["%s/substudio-web:latest"],"RepoDigests":[],"Config":{"Labels":{"org.opencontainers.image.source":"https://github.com/perminder-klair/substudio"}},"Size":200000000}' "$IDOTHER" "$GHCR"
  echo ']'
}
images >"$scratch/fixtures/images.json"
images --without-running >"$scratch/fixtures/images-partial.json"
echo "$ID137|smoke" >"$scratch/fixtures/containers"

cat >"$scratch/bin/docker" <<'FAKE'
#!/usr/bin/env bash
fx="$SMOKE_FIXTURES"
case " $* " in
  *" rmi "*) echo "$*" >>"$SMOKE_LOG" ;;
  *" image ls "*) cat "$fx/ids" ;;
  *" image inspect --format "*) exit 1 ;;
  *" image inspect "*)
    if [ "${FAKE_INSPECT_PARTIAL:-0}" = 1 ]; then cat "$fx/images-partial.json"; exit 1; fi
    cat "$fx/images.json" ;;
  *" ps -a -q --no-trunc "*) echo fake-container ;;
  *" container inspect "*) cat "$fx/containers" ;;
  *" system df "*) echo '{"Type":"Images","Size":"10GB"}' ;;
  *'com.docker.compose.project"}}'*) echo smoke ;;
  *" ps -q "*) [ "${FAKE_STACK_DOWN:-0}" = 1 ] || echo fake-container ;;
  *" ps --format "*) ;;
  *" inspect "*) ;;
  *" pull "*) echo pull >>"$SMOKE_LOG"; exit "${FAKE_PULL_EXIT:-0}" ;;
  *" build "*) echo build >>"$SMOKE_LOG"; exit "${FAKE_BUILD_EXIT:-0}" ;;
  *" up "*) echo up >>"$SMOKE_LOG"; exit "${FAKE_UP_EXIT:-0}" ;;
esac
exit 0
FAKE

cat >"$scratch/bin/git" <<'FAKE'
#!/usr/bin/env bash
echo git >>"$SMOKE_LOG"
exit "${FAKE_GIT_EXIT:-0}"
FAKE
chmod +x "$scratch/bin/docker" "$scratch/bin/git"

guard=()
if command -v timeout >/dev/null 2>&1; then guard=(timeout 60); fi

failures=0

check() { # check <label> <wanted> <got>
  if [ "$2" = "$3" ]; then
    echo "ok   - $1"
  else
    echo "FAIL - $1: wanted '$2', got '$3'"
    failures=$((failures + 1))
  fi
}

# Scaffolds a standalone or clone install and runs `subwave update` from inside
# it. Extra args are VAR=value pairs for the run's environment. Leaves the exit
# code in $scratch/<name>.code, the output in .out and the verbs in .log.
# UPDATE_ARGS (an array) goes after `update`; ENV_LINE is added to the .env.
UPDATE_ARGS=()
ENV_LINE=
run_update() { # run_update <name> <standalone|clone> [VAR=value...]
  local name="$1" mode="$2" install="$scratch/$1" code=0
  shift 2
  mkdir -p "$install"
  cat >"$install/docker-compose.yml" <<'COMPOSE'
services:
  controller:
    image: ghcr.io/perminder-klair/subwave-controller:${SUBWAVE_VERSION:-latest}
COMPOSE
  printf 'ADMIN_USER=admin\nADMIN_PASS=smoke\n' >"$install/.env"
  [ -n "$ENV_LINE" ] && echo "$ENV_LINE" >>"$install/.env"
  if [ "$mode" = clone ]; then
    mkdir -p "$install/controller" "$install/web"
    echo '{}' >"$install/controller/package.json"
    echo '{}' >"$install/web/package.json"
  fi
  : >"$scratch/$name.log"

  (
    cd "$install"
    env -u SUBWAVE_VERSION \
      HOME="$scratch/home" \
      XDG_CONFIG_HOME="$scratch/home/.config" \
      SUBWAVE_HOME="$install" \
      PATH="$scratch/bin:$PATH" \
      SMOKE_LOG="$scratch/$name.log" \
      SMOKE_FIXTURES="$scratch/fixtures" \
      "$@" ${guard[@]+"${guard[@]}"} "$binary" update ${UPDATE_ARGS[@]+"${UPDATE_ARGS[@]}"}
  ) </dev/null >"$scratch/$name.out" 2>&1 || code=$?
  echo "$code" >"$scratch/$name.code"
  UPDATE_ARGS=()
  ENV_LINE=
}

exit_of() { cat "$scratch/$1.code"; }
ran() { if grep -qx "$2" "$scratch/$1.log"; then echo yes; else echo no; fi; }
says() { if grep -qF "$2" "$scratch/$1.out"; then echo yes; else echo no; fi; }
# Every image the run removed, sorted, on one line.
removed() { grep '^rmi ' "$scratch/$1.log" | sed 's/^rmi //' | sort | tr '\n' ' ' | sed 's/ $//'; }
OLDER="$(printf '%s\n' "$GHCR/subwave-controller:1.35.0" "$ID134" | sort | tr '\n' ' ' | sed 's/ $//')"

# 1. Standalone, everything works.
run_update sa-ok standalone
check "standalone ok: exits 0" 0 "$(exit_of sa-ok)"
check "standalone ok: says update complete" yes "$(says sa-ok 'update complete')"
check "standalone ok: pulled" yes "$(ran sa-ok pull)"
check "standalone ok: ran up" yes "$(ran sa-ok up)"
check "standalone ok: removes nothing unasked" "" "$(removed sa-ok)"
check "standalone ok: points at --prune" yes "$(says sa-ok 'subwave update --prune')"

# 2. Standalone, stack not running: nothing happens, and that's a failure.
run_update sa-down standalone FAKE_STACK_DOWN=1
check "stack down: exits 1" 1 "$(exit_of sa-down)"
check "stack down: no pull" no "$(ran sa-down pull)"
check "stack down: no up" no "$(ran sa-down up)"

# 3. Standalone, image pull fails but up works: the misleading case.
run_update sa-pull standalone FAKE_PULL_EXIT=1
check "standalone pull fails: exits 1" 1 "$(exit_of sa-pull)"
check "standalone pull fails: still runs up" yes "$(ran sa-pull up)"
check "standalone pull fails: no update complete" no "$(says sa-pull 'update complete')"
check "standalone pull fails: warns images may be stale" yes "$(says sa-pull 'images may be stale')"

# 4. Standalone, up fails.
run_update sa-up standalone FAKE_UP_EXIT=1
check "standalone up fails: exits 1" 1 "$(exit_of sa-up)"
check "standalone up fails: no update complete" no "$(says sa-up 'update complete')"

# 5. Clone, git pull fails: stops before compose.
run_update cl-git clone FAKE_GIT_EXIT=1
check "clone git pull fails: exits 1" 1 "$(exit_of cl-git)"
check "clone git pull fails: ran git" yes "$(ran cl-git git)"
check "clone git pull fails: no pull" no "$(ran cl-git pull)"
check "clone git pull fails: no build" no "$(ran cl-git build)"
check "clone git pull fails: no up" no "$(ran cl-git up)"

# 6. Clone, build fails: stops before up.
run_update cl-build clone FAKE_BUILD_EXIT=1
check "clone build fails: exits 1" 1 "$(exit_of cl-build)"
check "clone build fails: ran build" yes "$(ran cl-build build)"
check "clone build fails: no up" no "$(ran cl-build up)"

# 7. Clone, image pull fails: build and up still run, verdict is a warning.
run_update cl-pull clone FAKE_PULL_EXIT=1
check "clone pull fails: exits 1" 1 "$(exit_of cl-pull)"
check "clone pull fails: still builds" yes "$(ran cl-pull build)"
check "clone pull fails: still runs up" yes "$(ran cl-pull up)"
check "clone pull fails: no update complete" no "$(says cl-pull 'update complete')"
check "clone pull fails: warns images may be stale" yes "$(says cl-pull 'images may be stale')"

# 8. Clone, everything works.
run_update cl-ok clone
check "clone ok: exits 0" 0 "$(exit_of cl-ok)"
check "clone ok: says update complete" yes "$(says cl-ok 'update complete')"
check "clone ok: ran git" yes "$(ran cl-ok git)"
check "clone ok: pulled" yes "$(ran cl-ok pull)"
check "clone ok: built" yes "$(ran cl-ok build)"
check "clone ok: ran up" yes "$(ran cl-ok up)"
check "clone ok: removes only its own dangling build" "$IDBUILD" "$(removed cl-ok)"

# 9. --prune: releases older than the one before the running one go, nothing
# else does: not 1.36.0, not 1.37.0, not the other project's image.
UPDATE_ARGS=(--prune)
run_update sa-prune standalone
check "standalone --prune: exits 0" 0 "$(exit_of sa-prune)"
check "standalone --prune: removes the older releases only" "$OLDER" "$(removed sa-prune)"
check "standalone --prune: says what it freed" yes "$(says sa-prune 'removed 2 images')"

# 10. The setting, from the shell or the install's .env, is --prune.
run_update sa-env-shell standalone SUBWAVE_PRUNE_ON_UPDATE=1
check "SUBWAVE_PRUNE_ON_UPDATE=1 (shell): prunes" "$OLDER" "$(removed sa-env-shell)"
ENV_LINE=SUBWAVE_PRUNE_ON_UPDATE=1
run_update sa-env-file standalone
check "SUBWAVE_PRUNE_ON_UPDATE=1 (.env): prunes" "$OLDER" "$(removed sa-env-file)"
ENV_LINE=SUBWAVE_PRUNE_ON_UPDATE=1
run_update sa-env-off standalone SUBWAVE_PRUNE_ON_UPDATE=0
check "SUBWAVE_PRUNE_ON_UPDATE=0 (shell) beats the .env" "" "$(removed sa-env-off)"

# 11. A failed pull or up prunes nothing.
UPDATE_ARGS=(--prune)
run_update sa-prune-pull standalone FAKE_PULL_EXIT=1
check "--prune, pull fails: exits 1" 1 "$(exit_of sa-prune-pull)"
check "--prune, pull fails: removes nothing" "" "$(removed sa-prune-pull)"
check "--prune, pull fails: says it skipped" yes "$(says sa-prune-pull 'image cleanup skipped')"
UPDATE_ARGS=(--prune)
run_update sa-prune-up standalone FAKE_UP_EXIT=1
check "--prune, up fails: exits 1" 1 "$(exit_of sa-prune-up)"
check "--prune, up fails: removes nothing" "" "$(removed sa-prune-up)"
run_update cl-pull-builds clone FAKE_PULL_EXIT=1
check "clone, pull fails: leaves its builds" "" "$(removed cl-pull-builds)"

# 12. A clone with --prune: its build and the older releases.
UPDATE_ARGS=(--prune)
run_update cl-prune clone
check "clone --prune: build and older releases" \
  "$(printf '%s\n' $OLDER "$IDBUILD" | sort | tr '\n' ' ' | sed 's/ $//')" "$(removed cl-prune)"

# 13. Docker's answer leaves out the running image: the release line the cleanup
# keeps is drawn from it, so nothing is removed, and the update still landed.
UPDATE_ARGS=(--prune)
run_update sa-prune-unread standalone FAKE_INSPECT_PARTIAL=1
check "--prune, running image unread: exits 0" 0 "$(exit_of sa-prune-unread)"
check "--prune, running image unread: removes nothing" "" "$(removed sa-prune-unread)"
check "--prune, running image unread: says so" yes "$(says sa-prune-unread 'removed nothing')"
run_update cl-unread clone FAKE_INSPECT_PARTIAL=1
check "clone, running image unread: leaves its build" "" "$(removed cl-unread)"

if [ "$failures" -ne 0 ]; then
  echo
  echo "$failures check(s) failed against $binary. subwave update output:"
  for out in "$scratch"/*.out; do
    echo "--- $(basename "$out" .out) (exit $(cat "${out%.out}.code"))"
    cat "$out"
  done
  exit 1
fi
echo "all checks passed against $binary"
