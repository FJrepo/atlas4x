#!/usr/bin/env bash
# Inspect per-worktree databases on the shared PostGIS. Prune requires a terminal and confirmation.
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  printf 'Usage: scripts/worktree-db.sh list [--count] | prune [--dry-run]\n'
}

case "$#:${1:-}:${2:-}" in
  1:list:|2:list:--count|1:prune:|2:prune:--dry-run) ;;
  1:--help:|1:-h:) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

mode="$1"
option="${2:-}"
size_sql='pg_size_pretty(pg_database_size(d.oid))'
if [[ "$option" == --count ]]; then size_sql="'-'"; fi

require_docker
load_env
require_db_running

# Only inventory names produced by worktree_db_name. Never select templates or the maintenance DB.
inventory() {
  db_admin_psql -d "$POSTGRES_DB" -F $'\t' -tAc "
    SELECT d.datname, d.oid, pg_stat_get_db_numbackends(d.oid), $size_sql
    FROM pg_database d
    WHERE d.datname ~ '^atlas_(main|[0-9a-f]{8})$'
      AND NOT d.datistemplate AND d.datname <> current_database()
    ORDER BY d.datname"
}

load_worktrees() {
  local mapping row name path
  mapping="$(worktree_db_map)" || die "Cannot enumerate Git worktrees."
  [[ -n "$mapping" ]] || die "Git returned no worktrees."
  live=([atlas_main]='reserved for main')
  while IFS=$'\t' read -r name path; do
    row="${live[$name]:-}"
    if [[ -n "$row" && "$name" != atlas_main ]]; then path="$row, $path"; fi
    live[$name]="$path"
  done <<<"$mapping"
}

declare -A live=()
load_worktrees
rows="$(inventory)" || die "Cannot inspect the worktree databases."
orphans=0
declare -a candidates=()
if [[ "$mode:$option" == list: ]]; then
  printf '%-22s %12s %12s  %s\n' DATABASE SIZE CONNECTIONS WORKTREE
fi
while IFS=$'\t' read -r name oid connections size; do
  [[ -n "$name" ]] || continue
  owner="${live[$name]:-}"
  if [[ -z "$owner" ]]; then
    owner='orphan'
    orphans=$((orphans + 1))
    if [[ "$connections" == 0 ]]; then candidates+=("$name $oid $size"); fi
  fi
  if [[ "$mode:$option" == list: ]]; then
    printf '%-22s %12s %12s  %s\n' "$name" "${size:--}" "$connections" "$owner"
  fi
done <<<"$rows"

if [[ "$option" == --count ]]; then
  printf '%s\n' "$orphans"
  exit
fi

printf 'Orphan databases: %d (%d with no connections)\n' "$orphans" "${#candidates[@]}"
if [[ "$mode" == list || ${#candidates[@]} -eq 0 ]]; then exit 0; fi
for candidate in "${candidates[@]}"; do
  read -r name oid size <<<"$candidate"
  printf '  %s (%s)\n' "$name" "$size"
done
if [[ "$option" == --dry-run ]]; then
  printf 'Dry run: these databases would be eligible for removal.\n'
  exit
fi

[[ -t 0 ]] || die "Prune requires interactive confirmation. Use prune --dry-run to preview."
printf 'Type prune to drop the listed databases: ' >&2
if ! IFS= read -r answer || [[ "$answer" != prune ]]; then
  info "Prune cancelled."
  exit 0
fi

for candidate in "${candidates[@]}"; do
  read -r name oid _ <<<"$candidate"
  [[ "$name" =~ ^atlas_[0-9a-f]{8}$ && "$oid" =~ ^[0-9]+$ ]] || die "Unexpected database identity."
  load_worktrees
  if [[ -v 'live[$name]' ]]; then
    info "Kept $name: it now belongs to a worktree."
    continue
  fi
  eligible="$(db_admin_psql -d "$POSTGRES_DB" -tAc "
    SELECT 1 FROM pg_database
    WHERE datname = '$name' AND oid = $oid AND NOT datistemplate AND datname <> current_database()
      AND pg_stat_get_db_numbackends(oid) = 0")" || die "Cannot recheck $name."
  if [[ "$eligible" != 1 ]]; then
    info "Kept $name: database identity or connections changed."
    continue
  fi
  # Plain DROP also refuses databases that acquire connections after the last check.
  db_admin_psql -d "$POSTGRES_DB" -qc "DROP DATABASE \"$name\"" || die "Could not drop $name."
  printf 'Dropped %s\n' "$name"
done
