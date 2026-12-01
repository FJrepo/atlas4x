#!/usr/bin/env bash
# Publish the site build's ZIPs as GitHub Release assets, or verify a live Pages deployment.
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() {
  printf '%s\n' 'Usage: ATLAS_PUBLIC_COMMIT=SHA scripts/release-zip.sh upload OWNER/REPO EDITION' \
    '       scripts/release-zip.sh check https://SITE'
}

valid_edition_tag() {
  [[ "$1" =~ ^at-[0-9]+\.[0-9]+\+rules-[0-9]+\.[0-9]+\.[0-9]+(\.r([2-9]|[1-9][0-9]+))?-public$ ]] &&
    git check-ref-format "refs/tags/$1"
}

tag_commit() {
  local object
  object="$(gh api "repos/$repo/git/matching-refs/tags/$encoded" |
    jq -c --arg ref "refs/tags/$id" '.[] | select(.ref == $ref) | .object')" || return 1
  [[ -n "$object" ]] || return 0
  while [[ "$(jq -r '.type' <<<"$object")" == tag ]]; do
    object="$(gh api "repos/$repo/git/tags/$(jq -er '.sha' <<<"$object")" --jq .object)" || return 1
  done
  jq -er 'select(.type == "commit") | .sha' <<<"$object"
}

if [[ ${1:-} == --help || ${1:-} == -h ]]; then usage; exit 0; fi
case "${1:-}" in
  upload) (( $# == 3 )) || { usage >&2; exit 2; } ;;
  check) (( $# == 2 )) || { usage >&2; exit 2; } ;;
  *) usage >&2; exit 2 ;;
esac

cd "$ATLAS_ROOT"
site=data/site
artifacts=data/site-artifacts
exec 9>data/.build-site.lock
flock -s 9
asset=atlas4x-odbl.zip
action=$1
ids="$(jq -er '.[].id | strings' "$site/releases/index.json")" || die "Build the public site first."
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT

if [[ "$action" == upload ]]; then
  repo=$2
  valid_edition_tag "$3" || die "Invalid public edition tag: $3"
  public_commit=${ATLAS_PUBLIC_COMMIT:-}
  [[ "$public_commit" =~ ^[a-f0-9]{40}$ ]] ||
    die "Set ATLAS_PUBLIC_COMMIT to the full commit SHA of this edition's pushed public source export."
  require_cmd gh
  unset GH_DEBUG
  [[ "$(jq -er '.githubRepo' "$artifacts/build.json")" == "$repo" ]] ||
    die "The requested repository differs from the site's build record."
  [[ "$(gh repo view "$repo" --json visibility --jq .visibility)" == PUBLIC ]] ||
    die "The GitHub destination must be publicly accessible."
  [[ $'\n'"$ids"$'\n' == *$'\n'"$3"$'\n'* ]] || die "Edition is absent from the Pages catalogue: $3"
  ids=$3
else
  origin=${2%/}
  [[ "$origin" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "Pass an HTTPS site origin."
  curl --proto '=https' -fsS "$origin/releases/index.json" -o "$scratch/index.json"
  cmp -s "$site/releases/index.json" "$scratch/index.json" || die "The live release catalogue differs."
  curl --proto '=https' -fsS "$origin/releases/aliases.json" -o "$scratch/aliases.json"
  cmp -s "$site/releases/aliases.json" "$scratch/aliases.json" || die "The live release aliases differ."
fi

while IFS= read -r id; do
  valid_edition_tag "$id" || die "Invalid public edition tag: $id"
  encoded="$(jq -rn --arg id "$id" '$id | @uri')"
  read -r expected filename <"$site/releases/$id.zip.sha256"
  [[ "$expected" =~ ^[a-f0-9]{64}$ && "$filename" == "$asset" ]] || die "Invalid checksum for $id."

  if [[ "$action" == upload ]]; then
    source_commit="$(jq -er --arg id "$id" --arg hash "$expected" \
      'select(.edition == $id and .zipSha256 == $hash) | .sourceCommit | select(test("^[a-f0-9]{40}$"))' \
      "$artifacts/$id.build.json")" || die "Invalid build provenance for $id."
    snapshot="$(gh api -H 'Accept: application/vnd.github.raw+json' "repos/$repo/contents/SOURCE_COMMIT?ref=$public_commit")"
    [[ "$snapshot" == "$source_commit" ]] || die "The public snapshot SOURCE_COMMIT differs from the build provenance for $id."
    actual="$(sha256sum <"$artifacts/$id.zip" | cut -d ' ' -f 1)"
    [[ "$actual" == "$expected" ]] || die "Local ZIP checksum mismatch for $id."
    cp -- "$artifacts/$id.zip" "$scratch/$asset"
    endpoint="repos/$repo/releases/tags/$encoded"
    asset_digest='.assets[] | select(.name == "atlas4x-odbl.zip") | .digest // "missing"'
    target="$(tag_commit)" || die "Could not resolve the GitHub tag for $id."
    [[ -z "$target" || "$target" == "$public_commit" ]] ||
      die "Existing tag $id points to $target, expected $public_commit."
    if draft="$(gh release view "$id" --repo "$repo" --json isDraft --jq .isDraft 2>/dev/null)"; then
      [[ "$draft" == false ]] || die "Publish the existing draft GitHub release for $id before deploying."
      [[ "$target" == "$public_commit" ]] || die "Existing GitHub release for $id is missing its source tag."
      digest="$(gh api "$endpoint" --jq "$asset_digest")"
      if [[ -z "$digest" ]]; then
        gh release upload "$id" "$scratch/$asset" --repo "$repo"
      else
        [[ "$digest" == "sha256:$expected" ]] || die "Existing GitHub asset has a different or unavailable digest for $id."
      fi
    else
      tag_args=(--target "$public_commit")
      if [[ -n "$target" ]]; then tag_args+=(--verify-tag); fi
      gh release create "$id" "$scratch/$asset" --repo "$repo" --title "$id" --latest=false \
        "${tag_args[@]}" \
        --notes 'Atlas4X public database (ODbL 1.0). Source notices and attribution are included in the archive.'
    fi
    [[ "$(tag_commit)" == "$public_commit" ]] || die "GitHub tag $id does not resolve to $public_commit."
    [[ "$(gh api "$endpoint" --jq "$asset_digest")" == "sha256:$expected" ]] ||
      die "GitHub asset checksum mismatch for $id."
    printf 'GitHub ZIP verified for %s (%s)\n' "$id" "$expected"
  else
    curl --proto '=https' -fsS "$origin/releases/$encoded.zip.sha256" -o "$scratch/checksum"
    cmp -s "$scratch/checksum" "$site/releases/$id.zip.sha256" || die "Live checksum differs for $id."
    # The app links the literal "+" form; Pages does not match %2B against redirect rules.
    url="$origin/releases/$id.zip"
    curl --proto '=https' --proto-redir '=https' --location --max-redirs 5 --fail --silent --show-error \
      --suppress-connect-headers --dump-header "$scratch/headers" --output "$scratch/$asset" "$url"
    read -r _ status _ <"$scratch/headers"
    status="${status%$'\r'}"
    [[ "$status" == 302 ]] || die "Expected 302 from $url, got $status."
    actual="$(sha256sum <"$scratch/$asset" | cut -d ' ' -f 1)"
    [[ "$actual" == "$expected" ]] || die "Downloaded ZIP checksum mismatch from $url."
    printf 'Live 302 and full ZIP verified for %s (%s bytes, %s)\n' \
      "$url" "$(stat -c %s "$scratch/$asset")" "$actual"
  fi
done <<<"$ids"
