#!/usr/bin/env bash
# Keep the publisher lock in the calling shell until the Pages tree is promoted.
lock_site_edition() {
  # Java FileChannel.lock uses POSIX record locks. An OFD read lock conflicts
  # with the publisher's write lock and covers both the recheck and promotion.
  exec 8<"$1/.publish.lock"
  flock --fcntl -s 8
  [[ "$(jq -er '."at-public"' "$1/aliases.json")" == "$2" ]] ||
    die "at-public changed during the build."
}

# Resolve the provenance of these exact ZIP bytes, including an edition that
# left the previous catalogue but whose immutable local archive still exists.
edition_source_commit() {
  local id=$1 checksum=$2 current=$3 artifacts=$4 prior=$5
  local record candidate original=''
  for record in "$artifacts/$id.build.json" "$prior"; do
    [[ -n "$record" ]] || continue
    [[ ! -L "$record" ]] || die "Unexpected provenance symlink for $id."
    [[ -e "$record" ]] || continue
    candidate="$(jq -er --arg id "$id" --arg hash "$checksum" \
      'select(.edition == $id and .zipSha256 == $hash) | .sourceCommit | select(test("^[a-f0-9]{40}$"))' \
      "$record")" || die "Invalid build provenance for $id."
    [[ -z "$original" || "$original" == "$candidate" ]] || die "Conflicting build provenance for $id."
    original="$candidate"
  done
  if [[ -z "$original" && ( -n "$prior" || -e "$artifacts/$id.zip" ) ]]; then
    # Older builds kept one record for the active edition. It can identify
    # that ZIP when the saved archive and its edition both match.
    [[ -f "$artifacts/$id.zip" && "$(sha256sum <"$artifacts/$id.zip" | cut -d ' ' -f 1)" == "$checksum" ]] ||
      die "Recover the original archive and build record for $id."
    original="$(jq -er --arg id "$id" 'select(.edition == $id) | .commit | select(test("^[a-f0-9]{40}$"))' \
      "$artifacts/build.json")" || die "Recover the original build record for $id."
  fi
  printf '%s\n' "${original:-$current}"
}
