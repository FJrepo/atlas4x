#!/usr/bin/env bash
# The public guides use named sections. Ruleset YAML is byte-pinned, including comments.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
if git grep -nEi 'architecture(\.md)? §[0-9]|phase 0 exit criterion [0-9]' -- \
    .gitignore scripts '*.java' canaries worlds; then
  echo 'Replace the retired section number with the current guide and anchor.' >&2
  exit 1
else
  [[ $? == 1 ]] || exit 1
fi
echo 'PASS documentation references in code, configuration and scripts'
