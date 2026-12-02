#!/usr/bin/env bash
# Exercise the exact operator commands with inherited identities in disposable repositories.
set -euo pipefail
root="$(cd -- "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
repo="$scratch/source"
mkdir -p "$repo/scripts/lib" "$repo/docker" "$repo/tools/relief"
cp "$root/scripts/"{public-export,check-repo,check-local-paths,check-iso-literals,private-scan}.sh "$repo/scripts/"
cp "$root/scripts/lib/common.sh" "$repo/scripts/lib/"
cp "$root/docker/"{compose.yml,gitleaks.toml} "$repo/docker/"
export GIT_AUTHOR_NAME='Example Author' GIT_COMMITTER_NAME='Example Committer'
export GIT_AUTHOR_EMAIL='author@example.invalid' GIT_COMMITTER_EMAIL='committer@example.invalid'
git -C "$repo" init -q --template=
excluded_paths=(
  scripts/phase0-check.sh scripts/phase1-check.sh scripts/record-visual-verdict.sh
  tools/relief/mockup.py tools/relief/mockup_lighting.py
)
touch "$repo/AGENTS.md" "$repo/CLAUDE.md"
cp "$root/CHANGELOG.md" "$repo/"
for path in "${excluded_paths[@]}"; do
  touch "$repo/$path"
done
term='example-private-marker'
printf '%s\n' "$term" >"$repo/README.md"
git -C "$repo" add .
git -C "$repo" commit -qm fixture
export ATLAS_PRIVATE_DENYLIST="$scratch/terms"
printf '\n%s\n' "$term" >"$ATLAS_PRIVATE_DENYLIST"
if "$repo/scripts/public-export.sh" "$scratch/export" >"$scratch/log" 2>&1; then exit 1; fi
grep -q 'Private denylist match' "$scratch/log"
[[ ! -e "$scratch/export" ]]
if "$repo/scripts/check-repo.sh" --snapshot >"$scratch/log" 2>&1; then exit 1; fi
grep -q 'Private denylist match' "$scratch/log"
if "$repo/scripts/private-scan.sh" "$repo" >"$scratch/log" 2>&1; then exit 1; fi
grep -q 'Private denylist match' "$scratch/log"
if ATLAS_PRIVATE_DENYLIST="$repo/README.md" "$repo/scripts/public-export.sh" "$scratch/export"; then exit 1; fi
mkdir -p "$repo/web/legal" "$repo/data/site/legal"
printf 'data/\n' >"$repo/.gitignore"
printf 'Atlas4X\n' >"$repo/README.md"
printf '%s\n' "$term" >"$repo/web/legal/index.html"
git -C "$repo" add .
git -C "$repo" commit -qm 'simulate a private term in the tracked legal template'
if "$repo/scripts/public-export.sh" "$scratch/export" >"$scratch/log" 2>&1; then exit 1; fi
grep -q 'Private denylist match' "$scratch/log"
printf '<p>{{operator}}</p>\n' >"$repo/web/legal/index.html"
printf '%s\n' "$term" >"$repo/data/site/legal/index.html"
git -C "$repo" add .
git -C "$repo" commit -qm 'include the blank template and ignore site output'
"$repo/scripts/public-export.sh" "$scratch/export" >"$scratch/commands"
[[ ! -e "$scratch/export/data" ]]
for path in "${excluded_paths[@]}"; do
  [[ ! -e "$scratch/export/$path" ]]
done
[[ -f "$scratch/export/AGENTS.md" && -f "$scratch/export/CLAUDE.md" ]]
[[ -x "$scratch/export/scripts/public-export.sh" ]]
[[ "$(cat "$scratch/export/SOURCE_COMMIT")" == "$(git -C "$repo" rev-parse HEAD)" ]]
cmp -s "$scratch/export/web/legal/index.html" "$repo/web/legal/index.html"
cmp -s "$scratch/export/CHANGELOG.md" "$repo/CHANGELOG.md"
sed -n '/^  cd -- /,$p' "$scratch/commands" | bash >"$scratch/commit-log"
grep -Fx 'Atlas4X <110668253+FJrepo@users.noreply.github.com> | Atlas4X <110668253+FJrepo@users.noreply.github.com>' "$scratch/commit-log"
env -u ATLAS_PRIVATE_DENYLIST "$repo/scripts/public-export.sh" "$scratch/warn" > /dev/null 2>"$scratch/warnings"
[[ "$(rg -c 'WARNING: Private scan skipped.*ATLAS_PRIVATE_DENYLIST' "$scratch/warnings")" == 1 ]]
ATLAS_PRIVATE_DENYLIST=none "$repo/scripts/public-export.sh" "$scratch/opt-out" > /dev/null 2>"$scratch/warnings"
if rg -q 'Private scan skipped' "$scratch/warnings"; then exit 1; fi
echo 'PASS snapshot identity, private denylist, scan warning, legal output isolation and export contents'
