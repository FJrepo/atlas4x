#!/usr/bin/env bash
# Assemble the browser inputs for the first-map benchmark without packaging a distribution ZIP.
set -euo pipefail

site=${1:?expected a benchmark site directory}
repo=${2:-example/atlas4x}
[[ ! -e "$site" ]] || { echo "Choose a fresh benchmark site directory" >&2; exit 1; }
parent=$(dirname -- "$site")
mkdir -p -- "$parent"
stage=$(mktemp -d "$parent/.first-map-site.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT

edition=$(jq -er '."at-public"' data/releases/aliases.json)
npm --prefix web run build -- --stats-json
scripts/atlas.sh public-advisors --input web/dist/atlas4x/browser/assets/advisors/advisors.json --output "$stage/advisors.json"
node web/scripts/assemble-site.mjs assemble "$stage/site" "$edition" '' "$repo" false "$stage/advisors.json" https://atlas4x.example
node web/scripts/share-previews.mjs build "$stage/site" "$edition" '' https://atlas4x.example
cp web/dist/atlas4x/browser-stats.json "$site.stats.json"
mv -T "$stage/site" "$site"
