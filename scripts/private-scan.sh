#!/usr/bin/env bash
# Scan without disclosing any private terms or matching content in logs.
set -euo pipefail

root="$(cd -- "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
case "${ATLAS_PRIVATE_DENYLIST:-}" in
  none) exit 0 ;;
  '')
    echo 'WARNING: Private scan skipped. Set ATLAS_PRIVATE_DENYLIST to an external denylist file, or set it to none to opt out.' >&2
    exit 0
    ;;
esac
list="$(realpath -e -- "$ATLAS_PRIVATE_DENYLIST")"
[[ -f "$list" && -r "$list" && "$list" != "$root/"* ]] || {
  echo 'Expected a readable private denylist outside the repository.' >&2; exit 1;
}
patterns="$(mktemp)"
trap 'rm -f -- "$patterns"' EXIT
sed -e 's/\r$//' -e '/^[[:space:]]*$/d' "$list" >"$patterns"
[[ -s "$patterns" ]] || exit 0

check_content() {
  if "$@"; then
    echo 'Private denylist match in distribution.' >&2; exit 1
  else
    [[ $? == 1 ]] || { echo 'Private denylist scan failed.' >&2; exit 1; }
  fi
}

snapshot_paths() {
  local path oid
  while IFS= read -r -d '' path; do
    printf '%s\0' "$path"
    if [[ -L "$path" ]]; then readlink -z -- "$path"; fi
  done < <(git ls-files -z --cached --others --exclude-standard)
  # git grep skips mode 120000 blobs. Include staged targets even if the
  # working-tree link was replaced after staging.
  git ls-files --format='%(objectmode) %(objectname)' | sed -n 's/^120000 //p' |
    while IFS= read -r oid; do git cat-file blob "$oid"; printf '\0'; done
}

if [[ "$1" == --snapshot ]]; then
  cd "$root"
  paths="$(snapshot_paths | grep -zicFf "$patterns" || [[ $? == 1 ]])"
  check_content git grep --cached -a -i -q -F -f "$patterns"
  check_content git grep --untracked -a -i -q -F -f "$patterns"
elif [[ "$1" == --site ]]; then
  cd -- "$2"
  # Skip the regular disclosure file only. Symlink names and targets still
  # participate in the path scan below.
  shopt -s dotglob nullglob
  site_paths=()
  for path in ./*; do
    [[ ! -L "$path" ]] || continue
    if [[ "$path" == ./legal && -d "$path" ]]; then
      for entry in "$path"/*; do
        [[ ! -L "$entry" ]] || continue
        [[ "$entry" != ./legal/index.html || ! -f "$entry" ]] || continue
        site_paths+=("$entry")
      done
    else
      site_paths+=("$path")
    fi
  done
  paths="$(find . -path ./legal/index.html -type f -prune -o \
    \( -type l -printf '%p\0%l\0' -o -print0 \) |
    grep -zicFf "$patterns" || [[ $? == 1 ]])"
  if ((${#site_paths[@]})); then
    check_content grep -ariqFf "$patterns" -- "${site_paths[@]}"
  fi
else
  cd -- "$1"
  paths="$(find . -type l -printf '%p\0%l\0' -o -print0 | grep -zicFf "$patterns" || [[ $? == 1 ]])"
  check_content grep -ariqFf "$patterns" -- .
fi
if [[ "$paths" != 0 ]]; then
  echo 'Private denylist match in distribution.' >&2; exit 1
fi
