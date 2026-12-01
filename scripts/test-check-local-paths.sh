#!/usr/bin/env bash
# Exercise working-tree and staged diagnostics in a temporary repository.
set -euo pipefail

guard="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/check-local-paths.sh"
repo="$(mktemp -d)"
trap 'rm -rf -- "${repo:?}"' EXIT
cd "$repo"
git init -q

# Build the fixtures from pieces so this test can itself be tracked.
encoded='-home-'
encoded+='atlas-tester-project'
home='/home/'
bare="${home}alice"
capital="${home}Alice/.cache"
escaped='\/home\/'
escaped+='Alice\/payload'
uri='file:///'
uri+='private/thing'
windows='C:'
windows+='\Users\Alice'
mkdir docs
printf 'Heading\nclean\n+++ %s\n' "$encoded" >'docs/review notes.md'
printf 'Heading\n%s\n{"path": "%s"}\n{"path": "%s"}\n%s\n%s\n' \
  "$capital" "$bare" "$escaped" "$uri" "$windows" >docs/absolute.md
printf '%s\n' "$encoded" >pins.lock
printf '%s\n' "$capital" >docs/pins.lock
printf 'PNG\0tEXt\0%s\0' "$capital" >'docs/path tokens.png'
printf 'Portable scratch: %s\nURL: %s\n' '/tmp/example' "https://example.invalid${home}archive" >docs/clean.md
git add .

assert_hits() {
  local hits expected
  if hits="$("$guard" "$@" 2>&1)"; then
    printf 'Expected local path violations\n' >&2
    exit 1
  fi
  for expected in "docs/review notes.md:3:+++ $encoded" "docs/absolute.md:2:$capital" \
    "docs/absolute.md:3:" "\"$bare\"" "docs/absolute.md:4:" "\"$escaped\"" \
    "docs/absolute.md:5:$uri" "docs/absolute.md:6:$windows" \
    "pins.lock:1:$encoded" "docs/pins.lock:1:$capital" 'Binary file docs/path tokens.png matches'; do
    if [[ "$hits" != *"$expected"* || "$hits" == *'docs/clean.md'* ]]; then
      printf 'Expected %s in diagnostics:\n%s\n' "$expected" "$hits" >&2
      exit 1
    fi
  done
}

assert_hits
# Make the working tree clean but preserve the staged violations.
for file in 'docs/review notes.md' docs/absolute.md pins.lock docs/pins.lock; do
  printf 'Heading\nclean\n' >"$file"
done
printf 'PNG\0clean\0' >'docs/path tokens.png'
"$guard"
assert_hits --staged

git add .
"$guard" --staged
printf 'PASS local path guard regression tests\n'
