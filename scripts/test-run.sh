#!/usr/bin/env bash
# Run Maven, build tools and Playwright in an owned session. The session leader is also
# a Linux child subreaper: even a detached Chromium process returns to it for cleanup.
set -euo pipefail
# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
# shellcheck source=scripts/lib/web.sh
source "$ATLAS_ROOT/scripts/lib/web.sh"

script="$ATLAS_ROOT/scripts/test-run.sh"
runs="$ATLAS_ROOT/data/run/tests"
kind=${1:?expected maven, build, test-web, e2e or clean}
shift

owned_leader() {
  local pid=$1 start=$2 record=$3
  local -a args
  [[ "$(proc_identity "$pid" || true)" == "$start $pid" ]] || return 1
  process_in_worktree "$pid" || return 1
  mapfile -d '' -t args 2>/dev/null <"/proc/$pid/cmdline" || return 1
  [[ "${args[1]:-}" == "$script" && "${args[2]:-}" == lead && "${args[3]:-}" == "$record" ]] || return 1
  [[ "$(proc_identity "$pid" || true)" == "$start $pid" ]]
}

stop_record() (
  local record=$1 leader start
  # A caller in a different PID namespace cannot signal the leader directly.
  # Ask the supervisor in its own namespace and wait for its lifetime lock to close.
  exec 7<"$record" || return 0
  read -r leader start <&7 || return 0
  if ! flock -n 7; then
    if [[ -p "$record.stop" && ! -L "$record.stop" ]]; then
      # A concurrent cleanup may already be reaping children and closing the pipe.
      printf '%s\n' "$leader $start $record" | timeout 2 tee -- "$record.stop" >/dev/null || true
    fi
    flock -w 12 7 || die "Timed out stopping $record"
  fi
  rm -f -- "$record" "$record.stop"
)

if [[ "$kind" == clean ]]; then
  shopt -s nullglob
  for record in "$runs"/*.pid; do stop_record "$record"; done
  exit 0
fi

if [[ "$kind" == lead ]]; then
  record=$1
  shift
  exec 8<>"$record"
  flock -x 8
  identity="$(proc_identity "$$")"
  [[ "${identity##* }" == "$$" ]] || die "Test supervisor must own its process group"

  # shellcheck disable=SC2329 # EXIT trap
  finish() {
    local status=$? deadline=$((SECONDS + 6)) signal pid
    local -a children
    trap '' INT TERM HUP
    kill -TERM -- "-$$" 2>/dev/null || true
    while :; do
      # procfs omits the final newline. Each orphan becomes our child when its parent exits.
      read -ra children <"/proc/$$/task/$$/children" || true
      ((${#children[@]})) || break
      signal=TERM
      if ((SECONDS >= deadline - 3)); then signal=KILL; fi
      for pid in "${children[@]}"; do
        if [[ " $(<"/proc/$$/task/$$/children") " == *" $pid "* ]]; then
          kill "-$signal" "$pid" 2>/dev/null || true
        fi
      done
      if ((SECONDS >= deadline)); then
        info "Timed out reaping children of $record"
        if ((status != 0)); then exit "$status"; fi
        exit 1
      fi
      sleep 0.05
    done
    rm -f -- "$record" "$record.stop"
    exit "$status"
  }
  trap finish EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  start="${identity%% *}"
  mkfifo -m 600 "$record.stop"
  (
    # The group cleanup closes this control listener when the foreground command exits.
    while IFS= read -r request; do
      if [[ "$request" == "$$ $start $record" ]] && owned_leader "$$" "$start" "$record"; then
        kill -TERM "$$"
        break
      fi
    done <>"$record.stop"
  ) 8>&- 9>&- &
  printf '%s %s\n' "$$" "$start" >"$record"
  "$@" 8>&- 9>&- &
  wait "$!"
  exit
fi

case "$kind" in
  maven) export MAVEN_OPTS="${MAVEN_OPTS:-} -Xmx768m" ;;
  build|test-web) ;;
  e2e)
    port="$("$ATLAS_ROOT/scripts/worktree-env.sh" --e2e-port)"
    export ATLAS_E2E_PORT="$port"
    ;;
  *) die "Unknown run kind: $kind" ;;
esac
mkdir -p "$runs"
# Maven invocations share target directories, and E2E invocations share their compiled bundle.
exec 9>"$runs/$kind.lock"
flock -n 9 || die "Another $kind run is active in this worktree"
record="$(mktemp "$runs/$kind.XXXXXXXX.pid")"
# The foreground wrapper forwards terminal signals to the private session. If the caller
# disappears, clean-procs can still reach the verified supervisor and its adopted children.
# shellcheck disable=SC2329 # EXIT trap
finish_wrapper() {
  local status=$? pid=${!:-}
  trap '' INT TERM HUP
  if [[ -n "$pid" && " $(<"/proc/$$/task/$$/children") " == *" $pid "* ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -f -- "$record" "$record.stop"
  exit "$status"
}
trap finish_wrapper EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
# PR_SET_CHILD_SUBREAPER survives exec. Bash then owns the command, signals, and waits.
setsid python3 -c '
import ctypes, os, sys
if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:
    sys.exit("Cannot register test supervisor as a child subreaper")
os.execv(sys.argv[1], sys.argv[1:])
' "$script" lead "$record" "$@" &
exec 9>&-
wait "$!"
