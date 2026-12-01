#!/usr/bin/env bash
# Build the Pages tree and verified ODbL downloads for the public Austria catalogue.
set -euo pipefail
umask 022

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
# shellcheck source=scripts/lib/site-promotion.sh
source "$ATLAS_ROOT/scripts/lib/site-promotion.sh"

usage() {
  printf '%s\n' 'Usage: scripts/build-site.sh --github-repo OWNER/REPO --public-origin https://HOST [--legal FILE] [--production] [--previous-site DIR] [--launched ID]... [--retire ID]... [--voices] [--allow-dirty-web] [--allow-oversize]'
}

was_launched() {
  local id
  for id in "${launched[@]}"; do
    [[ "$id" != "$1" ]] || return 0
  done
  return 1
}

voices=false
allow_dirty=false
allow_oversize=false
github_repo=${ATLAS_PUBLIC_GITHUB_REPO:-}
public_origin=${ATLAS_PUBLIC_ORIGIN:-}
previous=
launched=()
catalogue_args=()
legal_args=()
while (($#)); do
  case "$1" in
    --github-repo | --public-origin | --previous-site | --launched | --retire | --legal)
      (($# >= 2)) && [[ "$2" != --* ]] || die "$1 requires an argument."
      case "$1" in
        --github-repo) github_repo=$2 ;;
        --public-origin) public_origin=$2 ;;
        --legal)
          if [[ "$2" == /* ]]; then
            legal_args+=(--legal "$2")
          else
            legal_args+=(--legal "$PWD/$2")
          fi ;;
        --previous-site) previous="$(realpath -e -- "$2")" ;;
        --retire) catalogue_args+=(--retire "$2") ;;
        --launched) launched+=("$2"); catalogue_args+=(--launched "$2") ;;
      esac
      shift ;;
    --production) legal_args+=(--production) ;;
    --voices) voices=true ;;
    --allow-dirty-web) allow_dirty=true ;;
    --allow-oversize) allow_oversize=true ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "Unexpected argument: $1" ;;
  esac
  shift
done

cd "$ATLAS_ROOT"
[[ "$github_repo" =~ ^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] ||
  die "Set --github-repo OWNER/REPO (or ATLAS_PUBLIC_GITHUB_REPO) to the public GitHub repository."
public_origin="$(node web/scripts/share-previews.mjs origin "$public_origin")"
node web/scripts/legal.mjs "$public_origin" "${legal_args[@]}"
commit="$(git rev-parse --verify 'HEAD^{commit}')"
# A public export has its own Git history and carries the upstream source ID.
source_commit="$commit"
if git cat-file -e "$commit:SOURCE_COMMIT" 2>/dev/null; then
  source_commit="$(git show "$commit:SOURCE_COMMIT")"
  [[ "$source_commit" =~ ^[0-9a-f]{40}$ ]] || die "Invalid SOURCE_COMMIT in the build tree."
fi
web_status="$(git status --porcelain --untracked-files=all -- web)"
[[ -z "$web_status" || "$allow_dirty" == true ]] ||
  die "The web tree is dirty. Use --allow-dirty-web for a deliberate local build."
lock_hash="$(sha256sum <web/package-lock.json | cut -d ' ' -f 1)"

require_docker
exec 9>data/.build-site.lock
flock -x 9
[[ ! -L data/site ]] || die "data/site must be a regular directory."
if [[ -z "$previous" && -e data/site ]]; then previous="$ATLAS_ROOT/data/site"; fi
if [[ -n "$previous" ]]; then
  [[ -f "$previous/releases/index.json" ]] || die "Previous site has no release catalogue."
fi

release_id="$(jq -er '."at-public" | strings' data/releases/aliases.json)" ||
  die "No public Austria edition installed under at-public."
stage="$(mktemp -d "$ATLAS_ROOT/data/.site-build.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
pages="$stage/pages"
archives="$stage/archives"
mkdir -p "$pages" "$archives"

# Compile a fresh fast-jar from the recorded tree. The launcher loads code from
# sibling jars, so also identify the complete runtime used for both verifications.
mkdir "$stage/source"
git archive "$commit" -- .mvn mvnw pom.xml atlas-core atlas-cli | tar -x -C "$stage/source"
(cd "$stage/source" && ./mvnw -B -DskipTests package)
runtime="$stage/source/atlas-cli/target/quarkus-app"
jar="$runtime/quarkus-run.jar"
jar_hash="$(sha256sum <"$jar" | cut -d ' ' -f 1)"
runtime_hash="$(cd "$runtime" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d ' ' -f 1)"
export ATLAS_CLI_JAR="$jar"

npm --prefix web ci
npm --prefix web run build -- --configuration production --stats-json
scripts/atlas.sh public-advisors --input web/dist/atlas4x/browser/assets/advisors/advisors.json \
  --output "$stage/advisors.json"
node web/scripts/assemble-site.mjs assemble "$pages" "$release_id" "$previous" "$github_repo" "$voices" \
  "$stage/advisors.json" "$public_origin" "${catalogue_args[@]}" "${legal_args[@]}"

catalogue="$(jq -er '.[].id' "$pages/releases/index.json")"
while IFS= read -r id; do
  release="$pages/releases/$id"
  info "Verifying assembled edition $id"
  if ! scripts/atlas.sh verify --strict --no-db --release "$release"; then
    if was_launched "$id"; then
      die "Cannot retain $id: strict verification failed. A previous publisher may have rewritten the bytes; retention requires the original verified publication."
    fi
    die "Strict verification failed for $id."
  fi
  # Fix modes, timestamps and member order. Store no directory records or extra attributes.
  archive="$archives/$id.zip"
  (
    cd "$pages/releases"
    find "$id" -type f -exec chmod 644 {} +
    find "$id" -type f -exec env TZ=UTC touch -t 200001010000.00 {} +
    find "$id" -type f -print | LC_ALL=C sort | env -u ZIPOPT TZ=UTC zip -q -X -D "$archive" -@
  )
  extracted="$(mktemp -d "$stage/extracted.XXXXXX")"
  env -u UNZIP -u UNZIPOPT unzip -q "$archive" -d "$extracted"
  info "Verifying freshly extracted ZIP for $id"
  diff -qr -- "$release" "$extracted/$id"
  [[ "$(find "$extracted" -mindepth 1 -maxdepth 1 -printf '%f\n')" == "$id" ]] ||
    die "Unexpected ZIP root for $id."
  scripts/atlas.sh verify --strict --no-db --release "$extracted/$id"
  rm -rf -- "$extracted"

  checksum="$(sha256sum <"$archive" | cut -d ' ' -f 1)"
  if was_launched "$id" && [[ -n "$previous" && -f "$previous/releases/$id.zip.sha256" ]]; then
    read -r previous_checksum _ <"$previous/releases/$id.zip.sha256"
    [[ "$checksum" == "$previous_checksum" ]] || die "ZIP bytes changed for retained edition $id."
  fi
  prior_record=''
  if [[ -n "$previous" ]] && jq -e --arg id "$id" 'any(.[]; .id == $id)' "$previous/releases/index.json" >/dev/null; then
    prior_record="$previous/releases/$id.build.json"
  fi
  original="$(edition_source_commit "$id" "$checksum" "$source_commit" data/site-artifacts "$prior_record")"
  jq -n --arg id "$id" --arg commit "$original" --arg hash "$checksum" \
    '{edition:$id,sourceCommit:$commit,zipSha256:$hash}' >"$pages/releases/$id.build.json"
  printf '%s  atlas4x-odbl.zip\n' "$checksum" >"$pages/releases/$id.zip.sha256"
  printf 'ZIP %s — %s bytes, sha256 %s\n' "$id" "$(stat -c %s "$archive")" "$checksum"
done <<<"$catalogue"

node web/scripts/share-previews.mjs build "$pages" "$release_id" "$previous" "$public_origin"
node web/scripts/assemble-site.mjs scan "$pages" "$allow_oversize"

# The site-only allowlist keeps intended disclosure data out of scanner diagnostics.
GITLEAKS_CONFIG_TOML="$(
  cat docker/gitleaks.toml
  printf '\n[[allowlists]]\npaths = ["^/site/legal/index[.]html$"]\n'
)"
export GITLEAKS_CONFIG_TOML
docker run --rm -e GITLEAKS_CONFIG_TOML -v "$pages:/site:ro" "$(image_for gitleaks)" \
  dir --no-banner --no-color --redact /site
info "PASS gitleaks: assembled site"

[[ "$(git rev-parse --verify 'HEAD^{commit}')" == "$commit" &&
   "$(sha256sum <web/package-lock.json | cut -d ' ' -f 1)" == "$lock_hash" ]] ||
  die "HEAD or the web lockfile changed during the build."
if [[ "$allow_dirty" == false ]]; then
  [[ -z "$(git status --porcelain --untracked-files=all -- web)" ]] || die "The web tree changed during the build."
fi
dirty=false
if [[ -n "$web_status" || -n "$(git status --porcelain --untracked-files=all -- web)" ]]; then dirty=true; fi
jq -n --arg commit "$commit" --arg jar "$jar_hash" --arg runtime "$runtime_hash" --arg lock "$lock_hash" --arg edition "$release_id" \
  --arg githubRepo "$github_repo" --arg publicOrigin "$public_origin" --argjson dirty "$dirty" \
  '{commit: $commit, verifierJarSha256: $jar, verifierRuntimeSha256: $runtime, webLockfileSha256: $lock, dirtyWeb: $dirty, edition: $edition, githubRepo: $githubRepo, publicOrigin: $publicOrigin}' \
  >"$stage/build.json"

lock_site_edition data/releases "$release_id"

# Install immutable ZIPs before exposing their checksums and aliases in the Pages tree.
[[ ! -L data/site-artifacts ]] || die "data/site-artifacts must be a regular directory."
mkdir -p data/site-artifacts
for archive in "$archives/"*.zip; do
  destination="data/site-artifacts/${archive##*/}"
  id="$(basename -- "$archive" .zip)"
  if [[ -e "$destination" || -L "$destination" ]]; then
    if [[ ! -f "$destination" || -L "$destination" ]] || ! cmp -s -- "$archive" "$destination"; then
      die "ZIP bytes changed for ${archive##*/}."
    fi
  fi
  if [[ ! -e "data/site-artifacts/$id.build.json" ]]; then
    cp -- "$pages/releases/$id.build.json" "$archives/$id.build.json"
    mv -T -- "$archives/$id.build.json" "data/site-artifacts/$id.build.json"
  fi
  if [[ ! -e "$destination" ]]; then mv -T -- "$archive" "$destination"; fi
done
# Atomic exchange on the same filesystem preserves the last good site until all checks pass.
if [[ -e data/site ]]; then
  [[ -d data/site ]] || die "data/site must be a directory."
  mv -T --exchange --no-copy -- "$pages" data/site
else
  mv -T -- "$pages" data/site
fi
mv -T -- "$stage/build.json" data/site-artifacts/build.json
printf 'Assembled %s in data/site/ (%s voices). ZIPs and provenance are in data/site-artifacts/.\n' "$release_id" "$voices"
