#!/usr/bin/env bash
# Keep machine-specific paths and dash-encoded home paths out of tracked files.
# Use repository-relative paths, ~/ for user caches, or $ATLAS_CACHE_DIR / $ATLAS_DATA_DIR instead.
#   scripts/check-local-paths.sh            # all tracked files
#   scripts/check-local-paths.sh --staged   # staged changes only (pre-commit hook)
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"
export LC_ALL=C

# Use the site scan's local roots and URI/drive patterns for machine-specific paths.
# Plain system temp paths are also used for portable scratch examples in this repository.
# A slash may be JSON-escaped. Match at a token boundary, including bare home directories.
slash='[\\]?/'
boundary='(^|[^[:alnum:]_.:/\\-])'
pattern="${boundary}(file:${slash}${slash}${slash}[a-z0-9._~-]|"
pattern+="${slash}(home|users|root|workspace|private${slash}tmp|(private${slash})?var${slash}folders|mnt${slash}[a-z])"
pattern+="${slash}[a-z0-9._~-]|[a-z]:[\\\\/]+(users|temp)([^[:alnum:]_]|$))"
pattern+='|-home-[a-z_][a-z0-9_]*-[a-z0-9_.-]+'

grep_locations() {
  # Git separates the filename and line number with NULs, even for paths containing colons.
  { git grep --no-color -zaniE -e "$pattern" "$@" || [[ $? -eq 1 ]]; } |
    while IFS= read -r -d '' path && IFS= read -r -d '' line && IFS= read -r; do
      printf '%s:%s\n' "${path//$'\n'/\\n}" "$line"
    done
}

if [[ "${1:-}" == "--staged" ]]; then
  # Read the destination filename and the new-file line number from each zero-context hunk.
  hits="$(git diff --cached --no-color --no-ext-diff --no-textconv --diff-filter=ACMR \
    --dst-prefix=b/ -U0 --inter-hunk-context=0 -- . |
    PATH_TOKEN_PATTERN="$pattern" awk '
      BEGIN { pattern = ENVIRON["PATH_TOKEN_PATTERN"] }
      /^diff --git / { in_hunk = 0 }
      !in_hunk && /^\+\+\+ / {
        path = substr($0, 5)
        sub(/^b\//, "", path)
        sub(/^"b\//, "\"", path)
        sub(/\t$/, "", path)
      }
      /^@@ / { line = substr($3, 2) + 0; in_hunk = 1; next }
      in_hunk && /^\+/ {
        content = substr($0, 2)
        if (tolower(content) ~ pattern) printf "%s:%d\n", path, line
        line++
      }
    ')"
  # Binary diffs have no added lines. Scan only changed binary blobs, using the index.
  binary_hits="$(git diff --cached --numstat -z --no-renames --no-ext-diff --no-textconv --diff-filter=ACM -- . |
    while IFS= read -r -d '' row; do
      [[ "$row" == $'-\t-\t'* ]] || continue
      path="${row#$'-\t-\t'}"
      GIT_LITERAL_PATHSPECS=1 grep_locations --cached -- "$path"
    done)"
  hits="${hits}${hits:+${binary_hits:+$'\n'}}${binary_hits}"
else
  hits="$(grep_locations -- .)"
fi
if [[ -n "$hits" ]]; then
  printf 'FAIL local path guard: local paths in tracked content:\n' >&2
  printf '%s\n' "$hits" | sed 's/^/  /' >&2
  exit 1
fi
printf 'PASS local path guard: no machine-specific paths\n'
