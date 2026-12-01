#!/usr/bin/env bash
# Prints `export` lines for this worktree. Usage:
#   atlas_env="$(scripts/worktree-env.sh)" && eval "$atlas_env"
#   --create-db   also create the worktree database if missing
#   --e2e-port   choose a free browser-test port (ATLAS_E2E_PORT overrides)
#   --web-port    print just the web port (honours an explicit ATLAS_WEB_PORT)
#
# All worktrees share one PostGIS (127.0.0.1:47321) with one database per worktree:
#   main worktree -> atlas_main, linked worktree -> atlas_<first 8 hex of sha256(worktree path)>.
# The main worktree uses web port 47342. Linked worktrees probe from a hash-based slot in 47700-47899.
# Tools read the database password from .env.
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
# shellcheck source=scripts/lib/web.sh
source "$ATLAS_ROOT/scripts/lib/web.sh"

create_db=false
e2e_port_only=false
web_port_only=false
for arg in "$@"; do
  case "$arg" in
    --create-db) create_db=true ;;
    --e2e-port) e2e_port_only=true ;;
    --web-port) web_port_only=true ;;
    -h | --help)
      sed -n '2,/^set -euo pipefail/{ /^#/p; }' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "Unknown argument: $arg (see --help)" ;;
  esac
done

kind="$(worktree_kind)"
if [[ "$e2e_port_only" == true ]]; then
  [[ "$create_db" == false && "$web_port_only" == false ]] || die "Use --e2e-port alone."
  read_tcp_listeners || die "Cannot inspect TCP listeners."
  if [[ -n "${ATLAS_E2E_PORT:-}" ]]; then
    if ! valid_tcp_port "$ATLAS_E2E_PORT" || ((ATLAS_E2E_PORT < 1024)); then die "Invalid ATLAS_E2E_PORT"; fi
    [[ -z "${TCP_LISTENERS[$ATLAS_E2E_PORT]:-}" ]] || die "E2E port $ATLAS_E2E_PORT is occupied"
    echo "$ATLAS_E2E_PORT"
    exit
  fi
  if [[ -n "${ATLAS_WEB_PORT:-}" ]]; then
    if ! valid_tcp_port "$ATLAS_WEB_PORT" || ((ATLAS_WEB_PORT < 1024)); then die "Invalid ATLAS_WEB_PORT"; fi
    if [[ -z "${TCP_LISTENERS[$ATLAS_WEB_PORT]:-}" ]]; then echo "$ATLAS_WEB_PORT"; exit; fi
  fi
  hash="$(worktree_hash)"
  for ((offset = 0; offset < 200; offset++)); do
    port=$((48100 + (16#$hash + offset) % 200))
    if [[ -z "${TCP_LISTENERS[$port]:-}" ]]; then echo "$port"; exit; fi
  done
  die "No free E2E port in 48100–48299."
fi
if [[ "$web_port_only" == true ]]; then
  [[ "$create_db" == false ]] || die "Use either --web-port or --create-db."
  resolve_web_port "$kind" "${ATLAS_WEB_PORT:-}"
  printf '%s\n' "$WEB_PORT"
  exit
fi
resolve_web_port "$kind"
db="$(worktree_db_name "$kind")"
db_user="atlas"
if [[ -f "$ATLAS_ENV_FILE" ]]; then
  load_env
  db_user="$POSTGRES_USER"
fi

if [[ "$create_db" == true ]]; then
  require_docker
  [[ -f "$ATLAS_ENV_FILE" ]] || die ".env is missing. Run 'make setup' first."
  require_db_running
  ensure_db "$db"
fi

emit() {
  printf 'export %s=%q\n' "$1" "$2"
}

printf '# Atlas4X environment for the %s worktree\n' "$kind"
emit ATLAS_ROOT "$ATLAS_ROOT"
emit ATLAS_WORKTREE_KIND "$kind"
emit ATLAS_DB_NAME "$db"
emit ATLAS_DB_HOST "127.0.0.1"
emit ATLAS_DB_PORT "$ATLAS_DB_PORT"
emit ATLAS_DB_USER "$db_user"
emit ATLAS_JDBC_URL "jdbc:postgresql://127.0.0.1:${ATLAS_DB_PORT}/${db}"
emit ATLAS_WEB_PORT "$WEB_PORT"
emit ATLAS_CACHE_DIR "$ATLAS_CACHE_DIR"
emit ATLAS_DATA_DIR "$ATLAS_ROOT/data"
