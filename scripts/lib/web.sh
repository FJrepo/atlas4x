#!/usr/bin/env bash
# Dev-server discovery. Callers source common.sh first.

# Read start time and process group from fields 22 and 5. The comm field can contain spaces or ')'.
proc_identity() {
  local pid="$1" stat
  local -a fields
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  IFS= read -r stat 2>/dev/null <"/proc/$pid/stat" || return 1
  read -ra fields <<<"${stat##*) }"
  [[ "${fields[0]:-}" != Z && "${fields[19]:-}" =~ ^[0-9]+$ && "${fields[2]:-}" =~ ^[1-9][0-9]*$ ]] || return 1
  printf '%s %s\n' "${fields[19]}" "${fields[2]}"
}

process_in_worktree() {
  local pid="$1" cwd root
  cwd="$(readlink -e "/proc/$pid/cwd")" || return 1
  [[ "$cwd" == "$ATLAS_ROOT" || "$cwd" == "$ATLAS_ROOT/"* ]] || return 1
  root="$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null)" || return 1
  [[ "$root" == "$ATLAS_ROOT" ]] || return 1
}

# Angular changes its process title after startup. The reported CWD must belong to this exact worktree.
web_identity() {
  local pid="$1" expected_start="${2:-}" identity exe
  local -a args
  identity="$(proc_identity "$pid")" || return 1
  [[ -z "$expected_start" || "${identity%% *}" == "$expected_start" ]] || return 1
  process_in_worktree "$pid" || return 1
  exe="$(readlink "/proc/$pid/exe")" || return 1
  [[ "${exe##*/}" == node || "${exe##*/}" == nodejs ]] || return 1
  mapfile -d '' -t args 2>/dev/null <"/proc/$pid/cmdline" || return 1
  case "${args[0]:-}" in
    'ng serve'|'ng serve '*) ;;
    node|*/node)
      [[ "${args[1]:-}" == "$ATLAS_ROOT/web/node_modules/@angular/cli/bin/ng.js" && "${args[2]:-}" == serve ]] || return 1
      ;;
    *) return 1 ;;
  esac
  [[ "$(proc_identity "$pid")" == "$identity" ]] || return 1
  printf '%s %s\n' "$pid" "$identity"
}

# Take one socket snapshot for the whole range. A listener with no visible PID still occupies its port.
read_tcp_listeners() {
  local sockets address owner port
  sockets="$(ss -ltnpH)" || return
  TCP_LISTENERS=()
  while read -r _ _ _ address _ owner; do
    port="${address##*:}"
    [[ "$port" =~ ^[0-9]+$ ]] || continue
    TCP_LISTENERS[$port]+="$owner"$'\n'
  done <<<"$sockets"
}

# Require exactly one visible PID across all listener sockets on the port.
sole_listener_pid() {
  local owners="$1" owner pids pid='' next
  [[ -n "$owners" ]] || return 1
  while IFS= read -r owner; do
    pids="$(grep -oE ',pid=[0-9]+' <<<"$owner")" || return 1
    while IFS= read -r next; do
      next="${next#,pid=}"
      [[ -z "$pid" || "$pid" == "$next" ]] || return 1
      pid="$next"
    done <<<"$pids"
  done <<<"${owners%$'\n'}"
  printf '%s\n' "$pid"
}

valid_tcp_port() {
  [[ "$1" =~ ^[1-9][0-9]{0,4}$ ]] && (( $1 <= 65535 ))
}

# Set WEB_PORT. Keep an existing server on its probed port if the original slot becomes free.
# shellcheck disable=SC2034 # WEB_PORT is read by the callers.
resolve_web_port() {
  local kind="$1" override="${2:-}" offset hash slot web pid first_web=''
  WEB_PORT="$ATLAS_WEB_PORT_MAIN"
  if [[ "$kind" == linked ]]; then
    hash="$(worktree_hash)" || return
    slot=$((16#$hash % 200))
    read_tcp_listeners || die "Cannot inspect TCP listeners for worktree ports."
    for ((offset = 0; offset < 200; offset++)); do
      web=$((47700 + (slot + offset) % 200))
      if [[ -n "${TCP_LISTENERS[$web]:-}" ]] &&
        pid="$(sole_listener_pid "${TCP_LISTENERS[$web]}")" && web_identity "$pid" >/dev/null; then
        first_web="$web"
        break
      fi
      if [[ -z "$first_web" && -z "${TCP_LISTENERS[$web]:-}" ]]; then
        first_web="$web"
      fi
    done
    if [[ -z "$first_web" ]]; then
      [[ -n "$override" ]] || die "No free linked-worktree web port in 47700–47899."
    fi
    WEB_PORT="$first_web"
  fi
  if [[ -n "$override" ]]; then
    valid_tcp_port "$override" || die "Invalid ATLAS_WEB_PORT: $override"
    WEB_PORT="$override"
  fi
}

declare -A TCP_LISTENERS=()
