#!/usr/bin/env bash
# Shared helpers for the Atlas4X scripts. Source it; do not execute it.
#   # shellcheck source=scripts/lib/common.sh
#   source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

if [[ -n "${_ATLAS_COMMON_LOADED:-}" ]]; then
  return 0
fi
_ATLAS_COMMON_LOADED=1

ATLAS_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
ATLAS_COMPOSE_FILE="$ATLAS_ROOT/docker/compose.yml"
ATLAS_ENV_FILE="$ATLAS_ROOT/.env"
ATLAS_CACHE_DIR="${ATLAS_CACHE_DIR:-$HOME/.cache/atlas4x}"
ATLAS_DOCKER_NETWORK="atlas4x"
ATLAS_DB_SERVICE="postgis"
ATLAS_DB_PORT="47321"
ATLAS_WEB_PORT_MAIN="47342"
export ATLAS_ROOT ATLAS_COMPOSE_FILE ATLAS_ENV_FILE ATLAS_CACHE_DIR ATLAS_DOCKER_NETWORK \
  ATLAS_DB_SERVICE ATLAS_DB_PORT ATLAS_WEB_PORT_MAIN

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

info() {
  printf '%s\n' "$*" >&2
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "'$1' is not installed or not on PATH."
}

require_docker() {
  require_cmd docker
  docker info >/dev/null 2>&1 || die "The Docker daemon is not reachable. Start Docker Desktop and retry."
}

# docker compose bound to our compose file, from any working directory.
compose() {
  docker compose -f "$ATLAS_COMPOSE_FILE" "$@"
}

# Pinned image of a service in docker/compose.yml (single source of truth for tool versions).
image_for() {
  local image
  image="$(compose --profile tools config --images "$1")" || die "Cannot resolve the image for '$1' from $ATLAS_COMPOSE_FILE."
  [[ -n "$image" ]] || die "No image for service '$1' in $ATLAS_COMPOSE_FILE."
  printf '%s\n' "$image"
}

# Reads KEY=VALUE lines from .env into the environment without executing the file.
load_env() {
  [[ -f "$ATLAS_ENV_FILE" ]] || die "$ATLAS_ENV_FILE is missing. Run 'make setup' first."
  local line key value
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    if [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      value="${BASH_REMATCH[2]}"
      value="${value%\"}"
      value="${value#\"}"
      printf -v "$key" '%s' "$value"
      export "${key?}"
    fi
  done <"$ATLAS_ENV_FILE"
  [[ -n "${POSTGRES_USER:-}" && -n "${POSTGRES_PASSWORD:-}" && -n "${POSTGRES_DB:-}" ]] \
    || die "$ATLAS_ENV_FILE must define POSTGRES_USER, POSTGRES_PASSWORD and POSTGRES_DB."
}

# Classify the checkout only after Git has resolved both directories.
worktree_kind() {
  local root git_dir common_dir
  root="$(git -C "$ATLAS_ROOT" rev-parse --show-toplevel)" ||
    die "Cannot resolve the Git worktree for $ATLAS_ROOT."
  [[ "$root" == "$ATLAS_ROOT" ]] || die "Git worktree $root does not match checkout $ATLAS_ROOT."
  git_dir="$(git -C "$ATLAS_ROOT" rev-parse --path-format=absolute --git-dir)" ||
    die "Cannot resolve the Git directory for $ATLAS_ROOT."
  common_dir="$(git -C "$ATLAS_ROOT" rev-parse --path-format=absolute --git-common-dir)" ||
    die "Cannot resolve the common Git directory for $ATLAS_ROOT."
  [[ "$git_dir" == /* && "$common_dir" == /* ]] || die "Git did not return absolute worktree directories."
  if [[ "$git_dir" == "$common_dir" ]]; then printf 'main\n'; else printf 'linked\n'; fi
}

# Root directory of the main worktree (where the shared .git directory lives).
main_worktree_root() {
  local common_dir
  common_dir="$(git -C "$ATLAS_ROOT" rev-parse --path-format=absolute --git-common-dir)" || return
  dirname "$common_dir"
}

# First 8 hex characters of sha256(worktree path).
worktree_hash() {
  printf '%s' "${1:-$ATLAS_ROOT}" | sha256sum | cut -c1-8
}

# Stable database name for this worktree: atlas_main or atlas_<hash>.
worktree_db_name() {
  local kind="${1:-}" hash
  if [[ -z "$kind" ]]; then kind="$(worktree_kind)" || return; fi
  if [[ "$kind" == main ]]; then
    printf 'atlas_main\n'
  else
    hash="$(worktree_hash)" || return
    printf 'atlas_%s\n' "$hash"
  fi
}

# One record per registered worktree, including paths with whitespace.
worktree_db_map() {
  local record main=true db hash
  git -C "$ATLAS_ROOT" worktree list --porcelain -z | while IFS= read -r -d '' record; do
    [[ "$record" == 'worktree '* ]] || continue
    if [[ "$main" == true ]]; then
      db=atlas_main
      main=false
    else
      hash="$(worktree_hash "${record#worktree }")" || return
      db="atlas_$hash"
    fi
    printf '%s\t%q\n' "$db" "${record#worktree }"
  done
}

# Container ID of the running PostGIS service, or empty.
db_container_id() {
  compose ps -q "$ATLAS_DB_SERVICE" 2>/dev/null || true
}

db_health() {
  local id
  id="$(db_container_id)"
  if [[ -z "$id" ]]; then
    printf 'absent\n'
    return 0
  fi
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null \
    || printf 'absent\n'
}

require_db_running() {
  [[ "$(db_health)" == "healthy" ]] || die "PostGIS is not running/healthy. Run 'make up' first."
}

# psql as the admin user inside the container (socket connection, no password needed). For -c commands
# only: stdin is detached so it cannot swallow input meant for the caller (e.g. `psql.sh < file.sql`).
db_admin_psql() {
  compose exec -T -e PGOPTIONS='-c client_min_messages=warning' "$ATLAS_DB_SERVICE" \
    psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$@" </dev/null
}

# Databases other than this worktree's with live client sessions.
busy_other_dbs() {
  local own
  own="$(worktree_db_name)" || return
  db_admin_psql -d "$POSTGRES_DB" -tAc "SELECT string_agg(DISTINCT datname, ', ' ORDER BY datname)
    FROM pg_stat_activity WHERE backend_type = 'client backend' AND datname <> '$own'
    AND pid <> pg_backend_pid()"
}

# Creates the database (from template_postgis, plus the postgis extension) if it does not exist.
ensure_db() {
  local db="$1" exists
  [[ "$db" =~ ^atlas_[a-z0-9_]+$ ]] || die "Refusing unexpected database name '$db'."
  exists="$(db_admin_psql -d "$POSTGRES_DB" -tAc "SELECT 1 FROM pg_database WHERE datname = '$db'")"
  if [[ "$exists" != "1" ]]; then
    info "Creating database $db (PostGIS) ..."
    db_admin_psql -d "$POSTGRES_DB" -qc "CREATE DATABASE \"$db\" TEMPLATE template_postgis" >/dev/null
  fi
  db_admin_psql -d "$db" -qc "CREATE EXTENSION IF NOT EXISTS postgis" >/dev/null
}

# Arguments for `docker run` of a one-shot tool container (GDAL, osmium):
#   - runs as the calling uid:gid, so output files belong to the user,
#   - mounts the worktree, its data/ and the raw cache at their host paths, so host paths work unchanged,
#   - starts in the current directory when it is inside one of those mounts,
#   - joins the atlas4x network when the stack is up (PostGIS is then reachable as host "postgis").
# Fills the global array TOOL_RUN_ARGS.
tool_run_args() {
  local cwd data_real cache_real
  mkdir -p "$ATLAS_ROOT/data" "$ATLAS_CACHE_DIR"
  cwd="$(pwd -P)"
  data_real="$(cd "$ATLAS_ROOT/data" && pwd -P)"
  cache_real="$(cd "$ATLAS_CACHE_DIR" && pwd -P)"

  TOOL_RUN_ARGS=(run --rm -i --user "$(id -u):$(id -g)" -e HOME=/tmp)
  if [[ -t 0 && -t 1 ]]; then
    TOOL_RUN_ARGS+=(-t)
  fi
  TOOL_RUN_ARGS+=(-v "$ATLAS_ROOT:$ATLAS_ROOT")
  if [[ "$data_real/" != "$ATLAS_ROOT/"* ]]; then
    TOOL_RUN_ARGS+=(-v "$data_real:$data_real")
  fi
  if [[ "$cache_real" != "$ATLAS_CACHE_DIR" ]]; then
    TOOL_RUN_ARGS+=(-v "$cache_real:$cache_real")
  fi
  TOOL_RUN_ARGS+=(-v "$ATLAS_CACHE_DIR:$ATLAS_CACHE_DIR")
  TOOL_RUN_ARGS+=(-e "ATLAS_ROOT=$ATLAS_ROOT" -e "ATLAS_DATA_DIR=$ATLAS_ROOT/data" -e "ATLAS_CACHE_DIR=$ATLAS_CACHE_DIR")

  local workdir="$ATLAS_ROOT"
  case "$cwd/" in
    "$ATLAS_ROOT"/* | "$data_real"/* | "$cache_real"/* | "$ATLAS_CACHE_DIR"/*) workdir="$cwd" ;;
    *) info "note: $cwd is not mounted in the container; working directory is $ATLAS_ROOT" ;;
  esac
  TOOL_RUN_ARGS+=(-w "$workdir")

  if docker network inspect "$ATLAS_DOCKER_NETWORK" >/dev/null 2>&1; then
    TOOL_RUN_ARGS+=(--network "$ATLAS_DOCKER_NETWORK")
  fi
}
