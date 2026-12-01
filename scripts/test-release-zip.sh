#!/usr/bin/env bash
# Isolated release ZIP regression tests. All remote responses come from mocks.
set -euo pipefail

root="$(cd -- "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"
mkdir -p scripts/lib data/site/releases data/site-artifacts bin
cp "$root/scripts/release-zip.sh" scripts/
cp "$root/scripts/lib/common.sh" scripts/lib/
git init --quiet --template=
edition='at-2026.16+rules-0.4.0.r2-public'
repo='example/atlas4x'
export ATLAS_PUBLIC_COMMIT=1111111111111111111111111111111111111111
export branch_tip=2222222222222222222222222222222222222222
export calls="$scratch/gh-calls" remote_tag="$scratch/remote-tag"
printf '[{"id":"%s"}]\n' "$edition" >data/site/releases/index.json
printf '{"githubRepo":"%s"}\n' "$repo" >data/site-artifacts/build.json
printf 'edition ZIP' >"data/site-artifacts/$edition.zip"
export digest
digest="$(sha256sum <"data/site-artifacts/$edition.zip" | cut -d ' ' -f 1)"
printf '{"edition":"%s","zipSha256":"%s","sourceCommit":"%s"}\n' "$edition" "$digest" "$branch_tip" >"data/site-artifacts/$edition.build.json"
printf '%s  atlas4x-odbl.zip\n' "$digest" >"data/site/releases/$edition.zip.sha256"

cat >bin/gh <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"$calls"
case "$1/$2" in
  api/-H) [[ "${4:-}" == "repos/example/atlas4x/contents/SOURCE_COMMIT?ref=$ATLAS_PUBLIC_COMMIT" ]]; echo "${snapshot:-$branch_tip}" ;;
  repo/view) echo PUBLIC ;;
  release/view) exit 1 ;;
  release/create)
    target=$branch_tip
    while (($#)); do
      if [[ $1 == --target ]]; then target=$2; shift; fi
      shift
    done
    [[ -f "$remote_tag" ]] || printf '%s\n' "$target" >"$remote_tag"
    ;;
  api/*/git/matching-refs/tags/*)
    if [[ -f "$remote_tag" ]]; then
      ref="$(printf '%s' "${2##*/}" | sed 's/%2B/+/g')"
      printf '[{"ref":"refs/tags/%s","object":{"type":"commit","sha":"%s"}}]\n' "$ref" "$(cat "$remote_tag")"
    else
      echo '[]'
    fi
    ;;
  api/*/releases/tags/*) printf 'sha256:%s\n' "$digest" ;;
  *) printf 'Unexpected gh call: %s\n' "$*" >&2; exit 1 ;;
esac
MOCK
chmod +x bin/gh
export PATH="$scratch/bin:$PATH"

cp "data/site-artifacts/$edition.zip" atlas4x-odbl.zip
sha256sum -c "data/site/releases/$edition.zip.sha256"
if snapshot="$ATLAS_PUBLIC_COMMIT" scripts/release-zip.sh upload "$repo" "$edition"; then exit 1; fi
if rg -q 'release (create|upload)' "$calls"; then exit 1; fi
scripts/release-zip.sh upload "$repo" "$edition"
[[ "$(cat "$remote_tag")" == "$ATLAS_PUBLIC_COMMIT" ]]
rg -q -- "--target $ATLAS_PUBLIC_COMMIT" "$calls"

: >"$calls"
scripts/release-zip.sh upload "$repo" "$edition"
rg -q -- '--verify-tag' "$calls"

: >"$calls"
printf '%s\n' "$branch_tip" >"$remote_tag"
if scripts/release-zip.sh upload "$repo" "$edition" >wrong-tag.log 2>&1; then
  echo 'An existing tag at the advanced branch tip was accepted.' >&2
  exit 1
fi
rg -q 'tag .* points to .* expected' wrong-tag.log
if rg -q 'release (create|upload)' "$calls"; then
  echo 'Upload attempted after finding the wrong tag.' >&2
  exit 1
fi

: >"$calls"
rm -- "$remote_tag"
next='at-2026.17+rules-0.4.0-public'
printf '[{"id":"%s"},{"id":"%s"}]\n' "$edition" "$next" >data/site/releases/index.json
if scripts/release-zip.sh upload "$repo" "$edition"$'\n'"$next" >multi-edition.log 2>&1; then
  echo 'Multiple editions were accepted under one public commit.' >&2
  exit 1
fi
rg -q 'Invalid public edition tag' multi-edition.log
if rg -q 'release (create|upload)' "$calls"; then
  echo 'Upload attempted with multiple editions in one argument.' >&2
  exit 1
fi
echo 'PASS release ZIP tag target (new, existing, mismatched, and multiple tags)'

printf '[{"id":"%s"}]\n' "$edition" >data/site/releases/index.json
printf '{"at-public":"%s"}\n' "$edition" >data/site/releases/aliases.json
export edition encoded zip_calls="$scratch/curl-calls"
encoded="${edition/+/%2B}"
cat >bin/curl <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
url='' output='' headers=''
while (($#)); do
  case "$1" in
    https://*) url="$1" ;;
    -o|--output) output="$2"; shift ;;
    --dump-header) headers="$2"; shift ;;
  esac
  shift
done
printf '%s\n' "$url" >>"$zip_calls"
case "${url#https://atlas.example/releases/}" in
  index.json|aliases.json) cp "data/site/releases/${url##*/}" "$output" ;;
  "$encoded.zip.sha256") cp "data/site/releases/$edition.zip.sha256" "$output" ;;
  "$edition.zip"|"$encoded.zip")
    printf 'HTTP/2 302\r\n\r\nHTTP/2 200\r\n\r\n' >"$headers"
    cp "data/site-artifacts/$edition.zip" "$output"
    ;;
  *) exit 1 ;;
esac
MOCK
chmod +x bin/curl
scripts/release-zip.sh check https://atlas.example
rg -Fx "https://atlas.example/releases/$edition.zip" "$zip_calls"
rg -Fx "https://atlas.example/releases/$encoded.zip" "$zip_calls"
echo 'PASS release ZIP checks both URL spellings'
