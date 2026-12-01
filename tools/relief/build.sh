#!/usr/bin/env bash
# Builds the relief product of a world from its staged Copernicus DEM (see tools/relief/README.md):
#   1. finds the dem_25m.tif recorded by the completed facts run and hashes it (the input digest);
#   2. averages it to the 50 m render grid with the pinned GDAL (cached per digest under data/relief/work/);
#   3. bakes Cycles shade on the selected device (or copies it from a verified product), computes normal and AO
#      maps from the same grid, and encodes the layers with Blender into data/relief/<world>/.
# `atlas publish --world <world>` then copies the product into the release (manifest.extensions.relief).
#
# Usage: tools/relief/build.sh [--world at] [--out DIR] [--work DIR] [--gpu N|all|cpu] [--backend optix|cuda]
#                              [--set key=value ...] [--preview X0,Y0,X1,Y1] [--baseline] [--reuse-shade DIR]
#   --world     world id (default at); coverage = the world's bbox.epsg3035 plus 5 km on every side
#   --out       product directory (default ${ATLAS_RELIEF_DIR:-data/relief}/<world>)
#   --work      DEM grid and render cache (default data/relief/work)
#   --gpu       render device (ATLAS_BLENDER_GPU, default cpu), see tools/landmarks/README.md
#   --set       override a render parameter (render.py PARAMS), e.g. --set passes=16 (recorded in relief.json)
#   --preview   render only this EPSG:3035 rectangle into <work>/preview-*.npy (no product)
#   --baseline  also write the gdaldem multidirectional hillshade baseline (<work>/<world>-<digest>/gdaldem-md.bil)
#   --reuse-shade  copy verified shade tiles from this product while generating normal and AO maps
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/../../scripts/lib/common.sh"
cd "$ATLAS_ROOT"

COVERAGE_MARGIN_M=5000
world="at"
out=""
work="data/relief/work"
gpu="${ATLAS_BLENDER_GPU:-cpu}"
backend="${ATLAS_BLENDER_BACKEND:-cuda}"
preview=""
reuse_shade=""
baseline=false
sets=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --world | --out | --work | --gpu | --backend | --set | --preview | --reuse-shade)
      [[ $# -ge 2 ]] || die "$1 needs a value"
      case "$1" in
        --world) world="$2" ;;
        --out) out="$2" ;;
        --work) work="$2" ;;
        --gpu) gpu="$2" ;;
        --backend) backend="$2" ;;
        --set) sets+=(--set "$2") ;;
        --preview) preview="$2" ;;
        --reuse-shade) reuse_shade="$2" ;;
      esac
      shift
      ;;
    --baseline) baseline=true ;;
    -h | --help)
      sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "Unknown argument: $1 (see --help)" ;;
  esac
  shift
done
[[ "$world" =~ ^[a-z0-9-]+$ ]] || die "bad world id: $world"
[[ -n "$out" ]] || out="${ATLAS_RELIEF_DIR:-data/relief}/$world"
require_cmd sha256sum

world_file="worlds/$world.yaml"
[[ -f "$world_file" ]] || die "no $world_file"
bbox="$(sed -n 's/^ *epsg3035: *\[\([-0-9., ]*\)\].*$/\1/p' "$world_file" | head -n 1 | tr -d ' ')"
IFS=, read -r bx0 by0 bx1 by1 <<<"$bbox"
[[ -n "${by1:-}" ]] || die "cannot read bbox.epsg3035 from $world_file"
coverage="$((bx0 - COVERAGE_MARGIN_M)),$((by0 - COVERAGE_MARGIN_M)),$((bx1 + COVERAGE_MARGIN_M)),$((by1 + COVERAGE_MARGIN_M))"

dem="$(scripts/atlas.sh relief --world "$world")"
[[ -f "$dem" ]] || die "DEM of the completed facts run for $world is unavailable"
info "Facts run DEM: $dem"
digest="$(sha256sum "$dem" | cut -d' ' -f1)"
info "Input digest: $digest"

grid_dir="$work/$world-${digest:0:16}"
mkdir -p "$grid_dir"
gdal_version="$(scripts/gdal.sh gdalinfo --version | tr -d '\r')"
grid_note="gdal_translate -r average -tr 50 50 -of ENVI -ot Float32 ($gdal_version)"
if [[ ! -f "$grid_dir/dem50.bil" ]]; then
  info "Averaging to the 50 m render grid ..."
  scripts/gdal.sh gdal_translate -q -r average -tr 50 50 -of ENVI -ot Float32 "$dem" "$grid_dir/dem50.part.bil"
  mv "$grid_dir/dem50.part.hdr" "$grid_dir/dem50.hdr"
  mv "$grid_dir/dem50.part.bil" "$grid_dir/dem50.bil"
  rm -f "$grid_dir/dem50.part.bil.aux.xml"
fi

if [[ "$baseline" == true ]]; then
  dem100="$(dirname "$dem")/dem_100m.tif"
  info "gdaldem baseline (multidirectional, z = 1.5) from $dem100 ..."
  scripts/gdal.sh gdaldem hillshade -q -multidirectional -compute_edges -z 1.5 -of ENVI "$dem100" \
    "$grid_dir/gdaldem-md.bil"
fi

args=(--dem "$grid_dir/dem50.bil" --coverage "$coverage" --out "$out" --work "$grid_dir" --world "$world"
  --input-name dem_25m.tif --input-sha256 "$digest" --input-grid "$grid_note" --gpu "$gpu" --backend "$backend")
[[ -z "$preview" ]] || args+=(--preview "$preview")
[[ -z "$reuse_shade" ]] || args+=(--reuse-shade "$reuse_shade")
info "Building relief (coverage $coverage, shade source ${reuse_shade:-GPU $gpu}) ..."
scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/relief/render.py -- "${args[@]}" "${sets[@]}"
