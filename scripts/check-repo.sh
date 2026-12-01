#!/usr/bin/env bash
# Repository guards (CONTRIBUTING.md#checks). Code goes into git, data never does.
#
#   scripts/check-repo.sh            full check (make check): index + untracked non-ignored files,
#                                    gitleaks over this branch's history and over the current files
#   scripts/check-repo.sh --staged   pre-commit check: the index (= the next commit) + gitleaks on staged changes
#   scripts/check-repo.sh --snapshot public export: check indexed files and scan contents in a new repository
#
# Blocks:
#   - any file under data/,
#   - files larger than 1 MB unless listed in .repo-allow-large (paths or bash globs),
#   - data/archive extensions: .tif .tiff .pbf .osm .gpkg .shp .dbf .shx .zip .parquet,
#   - quoted ISO country literals in generic Java (see check-iso-literals.sh),
#   - machine-specific path tokens in tracked files (see check-local-paths.sh),
#   - secrets found by gitleaks (pinned image, config docker/gitleaks.toml).
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

MAX_BYTES=$((1024 * 1024))
FORBIDDEN_EXTENSIONS=(tif tiff pbf osm gpkg shp dbf shx zip parquet)
ALLOW_FILE="$ATLAS_ROOT/.repo-allow-large"
GITLEAKS_CONFIG_FILE="$ATLAS_ROOT/docker/gitleaks.toml"

mode="all"
case "${1:-}" in
  "") ;;
  --staged) mode="staged" ;;
  --snapshot) mode="snapshot" ;;
  -h | --help)
    sed -n '2,/^set -euo pipefail/{ /^#/s/^# \{0,1\}//p; }' "${BASH_SOURCE[0]}"
    exit 0
    ;;
  *) die "Unknown argument: $1 (see --help)" ;;
esac

cd "$ATLAS_ROOT"
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$ATLAS_ROOT is not a git work tree."

if [[ "$mode" == snapshot && -n ${ATLAS_PRIVATE_DENYLIST:-} ]]; then
  scripts/private-scan.sh --snapshot
fi

violations=()

allow_patterns=()
if [[ -f "$ALLOW_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%%#*}"
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [[ -n "$line" ]] && allow_patterns+=("$line")
  done <"$ALLOW_FILE"
fi

is_allowed_large() {
  local path="$1" pattern
  for pattern in "${allow_patterns[@]}"; do
    # shellcheck disable=SC2053 # the pattern is intentionally a glob
    [[ "$path" == $pattern ]] && return 0
  done
  return 1
}

check_path() {
  local path="$1" size="$2" origin="$3" lower ext
  lower="${path,,}"
  if [[ "$path" == data/* ]]; then
    violations+=("$origin  $path: files under data/ are never committed (see docs/pipeline.md)")
  fi
  for ext in "${FORBIDDEN_EXTENSIONS[@]}"; do
    if [[ "$lower" == *."$ext" ]]; then
      violations+=("$origin  $path: forbidden data/archive extension .$ext")
      break
    fi
  done
  if [[ "$size" =~ ^[0-9]+$ ]] && ((size > MAX_BYTES)) && ! is_allowed_large "$path"; then
    violations+=("$origin  $path: $size bytes > 1 MB (list it in .repo-allow-large only if it truly belongs in git)")
  fi
}

# 1. The index: everything that is or will be committed. Sizes are the staged blob sizes.
#    Honours GIT_INDEX_FILE, so `git commit -a` / `git commit <paths>` hooks check the real next commit.
index_count=0
while IFS=$'\t' read -r -d '' size path; do
  check_path "$path" "$size" "index    "
  index_count=$((index_count + 1))
done < <(git ls-files -z --cached --format='%(objectsize)%x09%(path)')

# 2. Untracked, non-ignored files (full mode only): about to be added by `git add -A`.
untracked_count=0
if [[ "$mode" == "all" ]]; then
  while IFS= read -r -d '' path; do
    size=0
    if [[ -f "$path" && ! -L "$path" ]]; then
      size="$(stat -c %s -- "$path")"
    fi
    check_path "$path" "$size" "untracked"
    untracked_count=$((untracked_count + 1))
  done < <(git ls-files -z --others --exclude-standard)
fi

if ((${#violations[@]} > 0)); then
  printf 'FAIL repository guard (%d problem(s)):\n' "${#violations[@]}" >&2
  printf '  %s\n' "${violations[@]}" >&2
  exit 1
fi
if [[ "$mode" == "all" ]]; then
  info "PASS file guard: $index_count indexed + $untracked_count untracked file(s); no data/, no data extensions, nothing > 1 MB"
else
  info "PASS file guard: $index_count indexed file(s); no data/, no data extensions, nothing > 1 MB"
fi

# 3. Country-agnostic Java.
if [[ "$mode" == "staged" ]]; then
  scripts/check-iso-literals.sh --staged
else
  scripts/check-iso-literals.sh
fi

# 3b. No absolute home-directory paths in tracked files.
if [[ "$mode" == "staged" ]]; then
  scripts/check-local-paths.sh --staged
else
  scripts/check-local-paths.sh
fi

# 4. Secret scan with gitleaks.
require_docker
GITLEAKS_IMAGE="$(image_for gitleaks)"
GITLEAKS_CONFIG_TOML="$(cat "$GITLEAKS_CONFIG_FILE")"
export GITLEAKS_CONFIG_TOML
GITLEAKS_FLAGS=(--no-banner --no-color --redact --verbose --log-level warn)

# gitleaks reading the repository itself (history or staged diff). The worktree and the shared git
# directory are mounted read-only at their host paths, so linked worktrees work too.
gitleaks_git() {
  local common_dir index_env=()
  common_dir="$(git rev-parse --path-format=absolute --git-common-dir)"
  if [[ -n "${GIT_INDEX_FILE:-}" ]]; then
    local index_file="$GIT_INDEX_FILE"
    [[ "$index_file" == /* ]] || index_file="$ATLAS_ROOT/$index_file"
    index_env=(-e "GIT_INDEX_FILE=$index_file")
  fi
  docker run --rm \
    --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -e GITLEAKS_CONFIG_TOML \
    -e GIT_OPTIONAL_LOCKS=0 \
    -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
    "${index_env[@]}" \
    -v "$ATLAS_ROOT:$ATLAS_ROOT:ro" \
    -v "$common_dir:$common_dir:ro" \
    -w "$ATLAS_ROOT" \
    "$GITLEAKS_IMAGE" git "${GITLEAKS_FLAGS[@]}" "$@" "$ATLAS_ROOT"
}

# gitleaks over the current content of tracked + untracked non-ignored files (catches unstaged edits).
# The files are streamed into the container as a tar archive, so nothing else on disk is visible to it.
gitleaks_current_files() {
  local path
  while IFS= read -r -d '' path; do
    if [[ -f "$path" && ! -L "$path" ]]; then
      printf '%s\0' "$path"
    fi
  done < <(git ls-files -z --cached --others --exclude-standard) \
    | tar --null -T - -cf - \
    | docker run --rm -i -e GITLEAKS_CONFIG_TOML --entrypoint sh "$GITLEAKS_IMAGE" -c \
      'mkdir -p /tmp/scan && tar -xf - -C /tmp/scan && cd /tmp/scan && exec gitleaks dir "$@" .' \
      gitleaks "${GITLEAKS_FLAGS[@]}"
}

if [[ "$mode" == "staged" ]]; then
  gitleaks_git --pre-commit --staged || die "gitleaks found secrets in the staged changes (see above)."
  info "PASS gitleaks: staged changes"
elif [[ "$mode" == "all" ]]; then
  gitleaks_git --log-opts=HEAD || die "gitleaks found secrets in the history of HEAD (see above)."
  info "PASS gitleaks: history of HEAD"
fi
if [[ "$mode" != "staged" ]]; then
  gitleaks_current_files || die "gitleaks found secrets in the working tree (see above)."
  info "PASS gitleaks: current tracked and untracked files"
fi
