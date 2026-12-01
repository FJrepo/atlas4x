#!/usr/bin/env bash
# psql inside the PostGIS container, connected to this worktree's database (atlas_main / atlas_<hash>).
# All arguments go to psql. Examples:
#   scripts/psql.sh
#   scripts/psql.sh -c 'select postgis_full_version()'
#   scripts/psql.sh -f some.sql            # path as seen inside the container; prefer stdin:
#   scripts/psql.sh < some.sql
# Set ATLAS_DB_NAME to target another database.
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

require_docker
load_env
require_db_running

db="${ATLAS_DB_NAME:-$(worktree_db_name)}"
ensure_db "$db"

exec_flags=(-T)
if [[ -t 0 && -t 1 ]]; then
  exec_flags=()
fi

exec docker compose -f "$ATLAS_COMPOSE_FILE" exec "${exec_flags[@]}" "$ATLAS_DB_SERVICE" \
  psql -X -U "$POSTGRES_USER" -d "$db" "$@"
