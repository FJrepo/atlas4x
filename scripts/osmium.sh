#!/usr/bin/env bash
# Runs osmium-tool in the pinned image (see docker/compose.yml, service "osmium"). Arguments go to `osmium`.
#   scripts/osmium.sh --version
#   scripts/osmium.sh extract -b 9.35,46.80,10.40,47.62 ~/.cache/atlas4x/osm/austria.osm.pbf \
#       -o data/fixture/osm.pbf --overwrite
# Host paths of the worktree, data/ and ~/.cache/atlas4x/ work unchanged inside the container.
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

[[ $# -gt 0 ]] || die "Usage: scripts/osmium.sh <osmium args ...>   e.g. scripts/osmium.sh --version"

require_docker
image="$(image_for osmium)"
tool_run_args

# The image's entrypoint is `osmium`.
exec docker "${TOOL_RUN_ARGS[@]}" "$image" "$@"
