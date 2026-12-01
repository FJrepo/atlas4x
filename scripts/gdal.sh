#!/usr/bin/env bash
# Runs a GDAL command in the pinned GDAL image (see docker/compose.yml, service "gdal").
#   scripts/gdal.sh gdalinfo --version
#   scripts/gdal.sh ogr2ogr -f PostgreSQL PG: data/in.gpkg -t_srs EPSG:3035 -nln stage.boundaries
#   scripts/gdal.sh gdal raster info ~/.cache/atlas4x/dem/tile.tif
#
# Host paths of the worktree, data/ and ~/.cache/atlas4x/ work unchanged inside the container.
# When the stack is up, PG* variables point at this worktree's database (host "postgis"), so the
# connection string "PG:" (empty) is enough for ogr2ogr/ogrinfo.
# Defaults (override by exporting them): OSR_DEFAULT_AXIS_MAPPING_STRATEGY=TRADITIONAL_GIS_ORDER
# (x = easting, y = northing; see docs/grid.md) and PROJ_NETWORK=OFF (offline, reproducible).
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

[[ $# -gt 0 ]] || die "Usage: scripts/gdal.sh <gdal command> [args ...]   e.g. scripts/gdal.sh gdalinfo --version"

require_docker
image="$(image_for gdal)"
tool_run_args

TOOL_RUN_ARGS+=(
  -e "OSR_DEFAULT_AXIS_MAPPING_STRATEGY=${OSR_DEFAULT_AXIS_MAPPING_STRATEGY:-TRADITIONAL_GIS_ORDER}"
  -e "PROJ_NETWORK=${PROJ_NETWORK:-OFF}"
)

if [[ -f "$ATLAS_ENV_FILE" ]] && docker network inspect "$ATLAS_DOCKER_NETWORK" >/dev/null 2>&1; then
  load_env
  db="${ATLAS_DB_NAME:-$(worktree_db_name)}"
  PGPASSWORD="$POSTGRES_PASSWORD"
  export PGPASSWORD
  TOOL_RUN_ARGS+=(
    -e PGHOST=postgis
    -e PGPORT=5432
    -e "PGUSER=$POSTGRES_USER"
    -e "PGDATABASE=$db"
    -e PGPASSWORD
  )
fi

exec docker "${TOOL_RUN_ARGS[@]}" "$image" "$@"
