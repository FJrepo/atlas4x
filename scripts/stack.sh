#!/usr/bin/env bash
# Local Atlas4X stack: Docker Desktop, the shared PostGIS (127.0.0.1:47321) and the web dev server.
#
#   scripts/stack.sh start            start Docker (if needed), PostGIS and the web dev server; print the URL
#   scripts/stack.sh stop [--force]   stop the web dev server; keep PostGIS if there are linked worktrees
#                                     or other databases in use, unless --force is given
#   scripts/stack.sh status           show what is running
#
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

# shellcheck source=scripts/lib/web.sh
source "$ATLAS_ROOT/scripts/lib/web.sh"

ROOT="$ATLAS_ROOT"
RUN_DIR="$ROOT/data/run"
LOG_DIR="$ROOT/data/logs"
WEB_PID_FILE="$RUN_DIR/web.pid"
WEB_LOG="$LOG_DIR/web.log"
DB_PORT="$ATLAS_DB_PORT"

docker_running() { docker info >/dev/null 2>&1; }

# Honour a verified recorded port for a server started with an explicit override.
select_web_port() {
  local kind override="${ATLAS_WEB_PORT:-}" pid start port extra listener
  kind="$(worktree_kind)"
  if [[ -z "$override" && -f "$WEB_PID_FILE" ]] &&
    read -r pid start port extra <"$WEB_PID_FILE" && [[ -z "$extra" ]] && valid_tcp_port "$port" &&
    web_identity "$pid" "$start" >/dev/null; then
    read_tcp_listeners || die "Cannot inspect TCP listeners."
    listener="$(sole_listener_pid "${TCP_LISTENERS[$port]:-}" || true)"
    if [[ "$listener" == "$pid" ]]; then override="$port"; fi
  fi
  resolve_web_port "$kind" "$override"
}

web_process() {
  local pid
  pid="$(sole_listener_pid "${TCP_LISTENERS[$WEB_PORT]:-}")" || return 1
  web_identity "$pid"
}

release_url() {
  local index="$ROOT/data/releases/index.json" aliases="$ROOT/data/releases/aliases.json" id
  id=""
  if [[ -f "$aliases" ]] && command -v jq >/dev/null 2>&1; then
    id="$(jq -r 'if (.at | type) == "string" then "at"
                 elif (.fixture | type) == "string" then "fixture"
                 else empty end' "$aliases" 2>/dev/null || true)"
  fi
  if [[ -z "$id" && -f "$index" ]] && command -v jq >/dev/null 2>&1; then
    # Prefer the Austria world, then the full fixture, then anything that is not a public copy (index is newest first).
    id="$(jq -r '[.[].id | select(test("-public$") | not)] as $ids
                 | (($ids | map(select(startswith("at-") and contains("+rules")))[0])
                    // ($ids | map(select(startswith("fixture-") and (startswith("fixture-at-") | not) and contains("+rules")))[0])
                    // $ids[0]) // empty' "$index" 2>/dev/null || true)"
  fi
  if [[ -n "$id" ]]; then
    printf 'http://localhost:%s/?release=%s&lens=terrain\n' "$WEB_PORT" "$(jq -rn --arg s "$id" '$s|@uri')"
  else
    printf 'http://localhost:%s/\n' "$WEB_PORT"
  fi
}

start_docker() {
  if docker_running; then return; fi
  info "Docker is not running; starting Docker Desktop ..."
  systemctl --user start docker-desktop 2>/dev/null || die "could not start docker-desktop (systemctl --user start docker-desktop)"
  local waited=0
  until docker_running; do
    ((waited >= 180)) && die "Docker did not come up within 180 s"
    sleep 2; waited=$((waited + 2))
  done
  info "Docker is up."
}

start_web() {
  local pid process identity start deadline
  select_web_port
  read_tcp_listeners || die "Cannot inspect TCP listeners."
  if process="$(web_process)"; then
    info "Web dev server already running (pid ${process%% *}) on port $WEB_PORT."
    return
  fi
  [[ -f "$ROOT/web/package.json" ]] || die "web/ is missing"
  if [[ ! -d "$ROOT/web/node_modules" ]]; then
    info "Installing web dependencies (npm ci) ..."
    npm --prefix "$ROOT/web" ci --silent
  fi
  select_web_port
  read_tcp_listeners || die "Cannot inspect TCP listeners."
  [[ -z "${TCP_LISTENERS[$WEB_PORT]:-}" ]] || die "Port $WEB_PORT already has a TCP listener."
  mkdir -p "$RUN_DIR" "$LOG_DIR"
  info "Starting the web dev server on port $WEB_PORT (log: data/logs/web.log) ..."
  # Launch Angular directly so the recorded PID is both ng serve and its process-group leader.
  (cd "$ROOT/web" && exec setsid nohup node "$ROOT/web/node_modules/@angular/cli/bin/ng.js" serve --port "$WEB_PORT") >"$WEB_LOG" 2>&1 </dev/null &
  pid=$!
  identity="$(proc_identity "$pid")" || die "could not record the web process (see data/logs/web.log)"
  start="${identity%% *}"
  deadline=$((SECONDS + 180))
  while ((SECONDS < deadline)); do
    if ! identity="$(proc_identity "$pid")" || [[ "${identity%% *}" != "$start" ]]; then
      die "Web dev server exited before readiness (see data/logs/web.log)."
    fi
    if read_tcp_listeners && process="$(web_process)" && [[ "${process% *}" == "$pid $start" ]] &&
      curl --max-time 2 -fs -o /dev/null "http://localhost:$WEB_PORT/" 2>/dev/null; then
      printf '%s %s %s\n' "$pid" "$start" "$WEB_PORT" >"$WEB_PID_FILE"
      info "Web dev server is up."
      return
    fi
    # A competing process may have acquired the port after selection.
    if [[ -n "${TCP_LISTENERS[$WEB_PORT]:-}" ]] &&
      [[ "$(sole_listener_pid "${TCP_LISTENERS[$WEB_PORT]}" || true)" != "$pid" ]]; then
      break
    fi
    sleep 1
  done
  if [[ "$(proc_identity "$pid" || true)" == "$start "* ]]; then
    kill -TERM -- "$pid" 2>/dev/null || true
  fi
  die "Web dev server did not become the ready listener on port $WEB_PORT (see data/logs/web.log)."
}

stop_web() {
  local pid start pgid process target own waited=0
  select_web_port
  read_tcp_listeners || die "Cannot inspect TCP listeners."
  if ! process="$(web_process)"; then
    info "Web dev server is not running in this worktree."
    return
  fi
  read -r pid start pgid <<<"$process"
  own="$(proc_identity "$$")"
  target="$pid"
  # Only signal a group when its leader is the verified server and it is outside our own group.
  if [[ "$pgid" == "$pid" && "$pgid" != "${own##* }" ]]; then
    target="-$pgid"
  fi
  # Recheck the listener and start time before signalling.
  read_tcp_listeners || die "Cannot inspect TCP listeners."
  [[ "$(web_process || true)" == "$process" ]] || die "Web listener on port $WEB_PORT changed."
  kill -TERM -- "$target" 2>/dev/null || true
  while ((waited < 20)) && web_identity "$pid" "$start" >/dev/null; do sleep 1; waited=$((waited + 1)); done
  if web_identity "$pid" "$start" >/dev/null; then kill -KILL -- "$pid" 2>/dev/null || true; fi
  rm -f "${WEB_PID_FILE:?}"
  info "Web dev server stopped (pid $pid)."
}

cmd_start() {
  start_docker
  "$ROOT/scripts/dev-up.sh"
  start_web
  echo
  info "Atlas4X is running:"
  info "  map:     $(release_url)"
  info "  picker:  http://localhost:$WEB_PORT/"
  info "  stop:    make stop"
}

cmd_stop() {
  [[ $# -eq 0 || ( $# -eq 1 && "$1" == --force ) ]] || die "Usage: scripts/stack.sh stop [--force]"
  stop_web
  if ! docker_running; then info "Docker is not running; nothing else to stop."; return; fi
  "$ROOT/scripts/dev-down.sh" "$@"
}

cmd_status() {
  echo "Atlas4X local stack ($ROOT)"
  if docker_running; then
    printf '  %-10s running (%s)\n' "Docker" "$(docker info --format 'server {{.ServerVersion}}' 2>/dev/null)"
  else
    printf '  %-10s NOT running   → make start\n' "Docker"
  fi

  if docker_running; then
    load_env
    local health cid
    health="$(db_health 2>/dev/null || echo absent)"
    cid="$(db_container_id 2>/dev/null || true)"
    if [[ -n "$cid" ]]; then
      local up dbs busy orphans
      up="$(docker ps --filter "id=$cid" --format '{{.Status}}' 2>/dev/null)"
      printf '  %-10s %s on 127.0.0.1:%s (%s)\n' "PostGIS" "$health" "$DB_PORT" "${up:-?}"
      if [[ "$health" == "healthy" ]]; then
        dbs="$(db_admin_psql -d "$POSTGRES_DB" -tAc "select string_agg(datname, ', ' order by datname) from pg_database where datname like 'atlas\\_%'" 2>/dev/null || true)"
        busy="$(busy_other_dbs || true)"
        orphans="$("$ROOT/scripts/worktree-db.sh" list --count)" || orphans=unavailable
        printf '  %-10s %s\n' "databases" "${dbs:-none}"
        printf '  %-10s %s\n' "orphans" "$orphans"
        [[ -n "$busy" ]] && printf '  %-10s %s (connections to other databases)\n' "in use" "$busy"
      fi
    else
      printf '  %-10s not running   → make start\n' "PostGIS"
    fi
  fi

  local pid process
  select_web_port
  read_tcp_listeners || die "Cannot inspect TCP listeners."
  if process="$(web_process)"; then
    pid="${process%% *}"
    local how="started outside stack.sh" record
    if [[ -f "$WEB_PID_FILE" ]] && record="$(cat "$WEB_PID_FILE")" &&
      [[ "$record" == "${process% *} $WEB_PORT" || "$record" == "${process% *}" ]]; then
      how="started by stack.sh"
    fi
    printf '  %-10s running on http://localhost:%s (pid %s, %s)\n' "Web" "$WEB_PORT" "$pid" "$how"
    printf '  %-10s %s\n' "open" "$(release_url)"
  else
    if [[ -n "${TCP_LISTENERS[$WEB_PORT]:-}" ]]; then
      printf '  %-10s port %s has a listener outside this worktree\n' "Web" "$WEB_PORT"
    else
      printf '  %-10s not running   → make start\n' "Web"
    fi
  fi

  local index="$ROOT/data/releases/index.json"
  if [[ -f "$index" ]] && command -v jq >/dev/null 2>&1; then
    printf '  %-10s %s\n' "releases" "$(jq -r 'map(.id) | join(", ")' "$index")"
  else
    printf '  %-10s none published yet\n' "releases"
  fi
  local worktrees
  worktrees="$(git -C "$ROOT" worktree list | wc -l)"
  ((worktrees > 1)) && printf '  %-10s %s linked\n' "worktrees" "$((worktrees - 1))"
  return 0
}

case "${1:-}" in
  start) cmd_start ;;
  stop) shift; cmd_stop "$@" ;;
  status) cmd_status ;;
  *) echo "usage: scripts/stack.sh start|stop [--force]|status" >&2; exit 2 ;;
esac
