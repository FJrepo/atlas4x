#!/usr/bin/env bash
# Starts the shared PostGIS (127.0.0.1:47321), waits until it is healthy and ensures this worktree's database.
# Safe to run from any worktree: a healthy running stack is reused, not recreated.
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

TIMEOUT_SECONDS="${ATLAS_DB_START_TIMEOUT:-180}"
db="$(worktree_db_name)"

require_docker
load_env

if [[ "$(db_health)" == "healthy" ]]; then
  info "PostGIS is already running and healthy (shared atlas4x stack)."
else
  info "Starting PostGIS ..."
  compose --progress quiet up -d --wait --wait-timeout "$TIMEOUT_SECONDS" "$ATLAS_DB_SERVICE" \
    || die "PostGIS did not become healthy within ${TIMEOUT_SECONDS}s. See: docker compose -f docker/compose.yml logs postgis"
fi

[[ "$(db_health)" == "healthy" ]] || die "PostGIS is not healthy (status: $(db_health))."

ensure_db "$db"

info "PostGIS healthy on 127.0.0.1:${ATLAS_DB_PORT}; worktree database: $db"
info "  psql:          scripts/psql.sh"
# shellcheck disable=SC2016 # Print the command for the caller to run.
info '  shell exports: atlas_env="$(scripts/worktree-env.sh)" && eval "$atlas_env"'
