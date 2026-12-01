#!/usr/bin/env bash
# Stops the shared PostGIS stack. Data stays in the named volume atlas4x_pgdata.
# Usage: scripts/dev-down.sh [--force]
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

force=false
case "$#:${1:-}" in
  0:) ;;
  1:--force) force=true ;;
  *) die "Usage: scripts/dev-down.sh [--force]" ;;
esac

require_docker
containers="$(compose ps -aq)" || die "Cannot inspect the shared PostGIS stack."
if [[ -z "$containers" ]]; then
  info "The atlas4x stack is not running."
  exit 0
fi

if [[ "$force" == false ]]; then
  worktrees="$(worktree_db_map)" || die "Cannot enumerate worktrees. PostGIS left running."
  [[ -n "$worktrees" ]] || die "Git returned no worktrees. PostGIS left running."
  count="$(wc -l <<<"$worktrees")"
  running="$(compose ps -q "$ATLAS_DB_SERVICE")" || die "Cannot inspect PostGIS. PostGIS left running."
  busy=''
  if [[ -n "$running" ]]; then
    load_env
    busy="$(busy_other_dbs)" || die "Cannot check database connections. PostGIS left running."
  fi
  if [[ -n "$busy" ]] || ((count > 1)); then
    info "PostGIS left running: linked worktrees or connections to other databases were found."
    if [[ -n "$busy" ]]; then info "  databases in use: $busy"; fi
    if ((count > 1)); then info "  linked worktrees: $((count - 1)) (git worktree list)"; fi
    info "  stop it anyway with: make down FORCE=1"
    exit 0
  fi
fi

info "Stopping the shared atlas4x stack (all worktrees) ..."
compose --progress quiet down
info "Stopped. Data is kept in the volume atlas4x_pgdata."
