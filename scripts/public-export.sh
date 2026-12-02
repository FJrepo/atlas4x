#!/usr/bin/env bash
# Assemble the source files from HEAD for the new public repository and check the result.
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

if [[ $# != 1 || "${1:-}" == --help || "${1:-}" == -h ]]; then
  printf 'Usage: scripts/public-export.sh TARGET_DIRECTORY\n'
  [[ $# == 1 ]] && exit 0
  exit 2
fi

parent="$(cd -- "$(dirname -- "$1")" && pwd -P)" || die "Target parent must exist."
target="$parent/$(basename -- "$1")"
[[ ! -e "$target" && ! -L "$target" ]] || die "Target already exists: $target"
stage="$(mktemp -d "$parent/.atlas4x-export.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
if [[ -n ${ATLAS_PRIVATE_DENYLIST:-} && "$ATLAS_PRIVATE_DENYLIST" != none ]]; then
  ATLAS_PRIVATE_DENYLIST="$(realpath -e -- "$ATLAS_PRIVATE_DENYLIST")"
  export ATLAS_PRIVATE_DENYLIST
  [[ "$ATLAS_PRIVATE_DENYLIST" != "$ATLAS_ROOT/"* ]] || die "Keep the denylist outside the repository."
fi
cd "$ATLAS_ROOT"
commit="$(git rev-parse --verify 'HEAD^{commit}')"
git diff --cached --quiet "$commit" -- || die "The Git index differs from HEAD. Export requires a clean index."

# Resolve the public pathspec against a temporary index seeded with the named commit.
export GIT_INDEX_FILE="$stage/.source-index"
git read-tree "$commit"
git ls-files --cached -z -- \
  .env.example .githooks .github .gitignore .mvn .repo-allow-large \
  AGENTS.md CHANGELOG.md CLAUDE.md CONTRIBUTING.md LICENSE LICENSE-ASSETS LICENSES \
  Makefile README.md SECURITY.md THIRD-PARTY-NOTICES.md \
  atlas-cli atlas-core canaries curation docker docs fixtures mvnw mvnw.cmd pom.xml \
  rulesets scripts sources.yaml tools web worlds \
  ':(exclude)docs/reviews/' ':(exclude,glob)docs/phase*-*.md' \
  ':(exclude)docs/demo-script.md' ':(exclude)docs/scaling-dach.md' ':(exclude)docs/web-performance.md' \
  ':(exclude)docs/backlog.md' ':(exclude)docs/archive/' \
  ':(exclude)scripts/phase0-check.sh' ':(exclude)scripts/phase1-check.sh' \
  ':(exclude)scripts/record-visual-verdict.sh' \
  ':(exclude)tools/relief/mockup.py' ':(exclude)tools/relief/mockup_lighting.py' >"$stage/.source-paths"
mapfile -d '' -t paths <"$stage/.source-paths"
rm -- "$stage/.source-index" "$stage/.source-paths"
unset GIT_INDEX_FILE
((${#paths[@]})) || die "No public source files found in $commit."
git archive "$commit" -- "${paths[@]}" | tar -x -C "$stage"
printf '%s\n' "$commit" >"$stage/SOURCE_COMMIT"

# Scan the exported bytes even when HEAD predates the standalone snapshot guard.
"$ATLAS_ROOT/scripts/private-scan.sh" "$stage"

# Give the existing guards an index of exactly the files they will check. Drop the
# temporary metadata before returning the export. The owner will create its history.
git -C "$stage" init --quiet --template= --initial-branch=main
git -C "$stage" add --force --all
placeholder='[maintainer to'
placeholder+=' add'
if git -C "$stage" grep --cached -I -i -l -F -e "$placeholder"; then
  die "The export contains unfinished maintainer placeholders."
else
  [[ $? == 1 ]] || die "Could not check the export for placeholders."
fi
while IFS= read -r -d '' link; do
  link_target="$(readlink -- "$link")"
  [[ "$link_target" != /* && "$(realpath -m -- "$link")" == "$stage/"* ]] \
    || die "Symlink leaves the export: ${link#"$stage/"}"
done < <(find "$stage" -type l -print0)
# The exported guard can come from an older commit. The bytes were scanned above.
ATLAS_PRIVATE_DENYLIST='' "$stage/scripts/check-repo.sh" --snapshot
rm -r -- "$stage/.git"
mv -nT -- "$stage" "$target"
[[ ! -d "$stage" ]] || die "Target appeared during export: $target"

printf 'Public source tree from %s ready at %s\n' "$commit" "$target"
printf 'After confirming asset licences, run these commands from the export:\n'
printf '  cd -- %q\n' "$target"
cat <<'COMMANDS'
  git init -b main
  git config core.hooksPath .githooks
  git add --all
  GIT_AUTHOR_NAME='Atlas4X' GIT_AUTHOR_EMAIL='110668253+FJrepo@users.noreply.github.com' \
  GIT_COMMITTER_NAME='Atlas4X' GIT_COMMITTER_EMAIL='110668253+FJrepo@users.noreply.github.com' git commit -m 'Initial public release'
  git log -1 --format='%an <%ae> | %cn <%ce>'
COMMANDS
