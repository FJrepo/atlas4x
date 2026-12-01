#!/usr/bin/env bash
# Runs the pinned Blender release (official Linux build from blender.org) for scripted, headless asset generation,
# e.g. the landmark sprites. Arguments go to `blender`.
#   scripts/blender.sh --version
#   scripts/blender.sh -b --factory-startup --python-exit-code 1 -P tools/landmarks/build.py -- <args>
#   (always pass --python-exit-code 1 before -P: otherwise a failing script still exits 0)
#
# The release lives in the shared tool cache (~/.cache/atlas4x/tools/), never in the repository and never as a system
# package. On first use it is downloaded from an official blender.org mirror (download.blender.org itself refuses
# automated clients), verified against the pinned SHA-256 and unpacked. Upgrade: change BLENDER_VERSION, BLENDER_SERIES and
# BLENDER_SHA256 together (the .sha256 file next to each release on the mirrors lists the value).
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

BLENDER_VERSION="5.3.0"
BLENDER_SERIES="Blender5.3"
BLENDER_SHA256="dacb8264197a3f7fda6001285a5a506fc97ee943881261c2c3bd63c882f22e05"
BLENDER_MIRRORS=(
  "https://ftp.halifax.rwth-aachen.de/blender/release"
  "https://mirrors.dotsrc.org/blender/release"
  "https://ftp.nluug.nl/pub/graphics/blender/release"
  "https://mirror.clarkson.edu/blender/release"
)

[[ $# -gt 0 ]] || die "Usage: scripts/blender.sh <blender args ...>   e.g. scripts/blender.sh --version"

tools_dir="$ATLAS_CACHE_DIR/tools"
name="blender-$BLENDER_VERSION-linux-x64"
install_dir="$tools_dir/$name"
archive="$tools_dir/dl/$name.tar.xz"

install_blender() {
  require_cmd curl
  require_cmd sha256sum
  require_cmd tar
  mkdir -p "$tools_dir/dl"
  if [[ ! -f "$archive" ]] || ! echo "$BLENDER_SHA256  $archive" | sha256sum -c --status -; then
    rm -f "$archive"
    local mirror ok=false
    for mirror in "${BLENDER_MIRRORS[@]}"; do
      info "Downloading Blender $BLENDER_VERSION from $mirror ..."
      if curl -fL --retry 3 -sS -o "$archive.part" "$mirror/$BLENDER_SERIES/$name.tar.xz"; then
        mv "$archive.part" "$archive"
        ok=true
        break
      fi
      rm -f "$archive.part"
    done
    [[ "$ok" == true ]] || die "could not download $name.tar.xz from any mirror"
  fi
  echo "$BLENDER_SHA256  $archive" | sha256sum -c --status - \
    || die "SHA-256 mismatch for $archive (expected $BLENDER_SHA256); delete it and retry"
  info "Unpacking into $install_dir ..."
  tar -xf "$archive" -C "$tools_dir"
  [[ -x "$install_dir/blender" ]] || die "unpacked archive has no $install_dir/blender"
}

[[ -x "$install_dir/blender" ]] || install_blender

exec "$install_dir/blender" "$@"
