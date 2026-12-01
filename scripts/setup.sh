#!/usr/bin/env bash
# One-time local setup for this worktree (idempotent):
#   - .env with the PostGIS credentials (chmod 600, never committed),
#   - the shared raw cache ~/.cache/atlas4x/,
#   - git hooks from .githooks/ (pre-commit runs scripts/check-repo.sh --staged).
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

random_password() {
  od -An -tx1 -N24 /dev/urandom | tr -d ' \n'
}

# Password of an existing atlas4x PostGIS container, if one exists (it was set when its volume was created).
container_password() {
  local id
  command -v docker >/dev/null 2>&1 || return 0
  docker info >/dev/null 2>&1 || return 0
  id="$(compose ps -aq "$ATLAS_DB_SERVICE" 2>/dev/null | head -n1 || true)"
  [[ -n "$id" ]] || return 0
  docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" \
    | sed -n 's/^POSTGRES_PASSWORD=//p' | head -n1
}

write_env_from_example() {
  local password="$1" tmp
  tmp="$(mktemp "$ATLAS_ROOT/.env.XXXXXX")"
  chmod 600 "$tmp"
  sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$password/" "$ATLAS_ROOT/.env.example" >"$tmp"
  mv "$tmp" "$ATLAS_ENV_FILE"
}

setup_env() {
  if [[ -f "$ATLAS_ENV_FILE" ]]; then
    chmod 600 "$ATLAS_ENV_FILE"
    info "ok   .env exists (kept; permissions set to 600)"
    return 0
  fi
  [[ -f "$ATLAS_ROOT/.env.example" ]] || die ".env.example is missing."

  local main_env password kind
  main_env="$(main_worktree_root)/.env"
  kind="$(worktree_kind)"
  if [[ "$kind" == linked && -f "$main_env" ]]; then
    install -m 600 "$main_env" "$ATLAS_ENV_FILE"
    info "ok   .env copied from the main worktree ($main_env): all worktrees share one PostGIS"
    return 0
  fi

  password="$(container_password || true)"
  if [[ -n "$password" ]]; then
    write_env_from_example "$password"
    info "ok   .env created with the password of the existing atlas4x PostGIS container"
  else
    write_env_from_example "$(random_password)"
    info "ok   .env created with a random database password"
  fi
}

setup_cache() {
  mkdir -p "$ATLAS_CACHE_DIR"
  info "ok   cache directory $ATLAS_CACHE_DIR"
}

setup_hooks() {
  chmod +x "$ATLAS_ROOT"/.githooks/* 2>/dev/null || true
  if [[ "$(git -C "$ATLAS_ROOT" config --local --get core.hooksPath)" != .githooks ]]; then
    git -C "$ATLAS_ROOT" config --local core.hooksPath .githooks
  fi
  info "ok   git hooks: core.hooksPath=.githooks"
}

setup_env
setup_cache
setup_hooks
mkdir -p "$ATLAS_ROOT/data/releases" "$ATLAS_ROOT/data/voice-packs"
info "ok   data/releases and data/voice-packs (git-ignored)"
info ""
info "Next: make mock && make web"
