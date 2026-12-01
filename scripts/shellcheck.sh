#!/usr/bin/env bash
# Lints all Bash scripts (scripts/, tools/, .githooks/) with the pinned shellcheck image (docker/compose.yml).
# Uses a local shellcheck only when Docker is unavailable.
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

cd "$ATLAS_ROOT"
mapfile -t files < <(
  {
    find scripts tools -type f -name '*.sh'
    find .githooks -type f
  } 2>/dev/null | sort
)
((${#files[@]} > 0)) || die "No shell scripts found."

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  image="$(image_for shellcheck)"
  docker run --rm -v "$ATLAS_ROOT:/mnt:ro" -w /mnt "$image" --external-sources --source-path=SCRIPTDIR:/mnt "${files[@]}"
elif command -v shellcheck >/dev/null 2>&1; then
  info "note: Docker unavailable, using local $(shellcheck --version | sed -n 's/^version: //p')"
  shellcheck --external-sources --source-path=SCRIPTDIR:"$ATLAS_ROOT" "${files[@]}"
else
  die "Neither Docker nor shellcheck is available."
fi
info "PASS shellcheck: ${#files[@]} file(s)"
