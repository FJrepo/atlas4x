#!/usr/bin/env bash
# Render a Keep a Changelog entry for GitHub Releases.
set -euo pipefail

version=${1:-}
semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
if [[ $# != 1 || ( "$version" != Unreleased && ! "$version" =~ $semver ) ]]; then
  printf 'Usage: %s X.Y.Z|Unreleased\n' "${0##*/}" >&2
  exit 2
fi

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
ref="v$version"
if [[ "$version" == Unreleased ]]; then
  ref=main
fi
repo_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-FJrepo/atlas4x}"

if ! awk -v version="$version" -v base="$repo_url/blob/$ref/" '
  BEGIN { version_prefix = "[" version "] - " }

  # Resolve inline links in the root changelog. Leave local anchors and URLs alone.
  function links(line,    result, token, dest) {
    while (match(line, /`[^`]*`|\]\([ \t]*<?[^<>() \t]+/)) {
      result = result substr(line, 1, RSTART - 1)
      token = substr(line, RSTART, RLENGTH)
      line = substr(line, RSTART + RLENGTH)
      if (match(token, /^\]\([ \t]*<?/)) {
        dest = substr(token, RLENGTH + 1)
        if (dest !~ /^(#|\/\/|[[:alpha:]][[:alnum:]+.-]*:)/) {
          token = substr(token, 1, RLENGTH)
          sub(/^(\.\/|\/)/, "", dest)
          token = token base dest
        }
      }
      result = result token
    }
    return result line
  }
  {
    sub(/\r$/, "")
    if (fence == "" && !comment && /^##[ \t]+/) {
      if (entry) exit
      heading = $0
      sub(/^##[ \t]+/, "", heading)
      sub(/[ \t]+$/, "", heading)
      entry = heading == "[" version "]" && version == "Unreleased"
      if (index(heading, version_prefix) == 1 && version != "Unreleased") {
        date = substr(heading, length(version_prefix) + 1)
        entry = date ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/
      }
      next
    }
    if (!entry) next

    if (!comment && match($0, /^ {0,3}(`{3,}|~{3,})/)) {
      marker = substr($0, RSTART, RLENGTH)
      suffix = substr($0, RLENGTH + 1)
      sub(/^ +/, "", marker)
      if (fence == "") fence = marker
      else if (index(marker, fence) == 1 && suffix ~ /^[ \t]*$/) fence = ""
    } else if (fence == "") {
      # Draft comments and footer definitions for release headings stay in the changelog.
      while (comment || (start = index($0, "<!--"))) {
        if (comment) prefix = ""
        else {
          prefix = substr($0, 1, start - 1)
          $0 = substr($0, start + 4)
        }
        end = index($0, "-->")
        comment = !end
        $0 = prefix (end ? substr($0, end + 3) : "")
        if (comment) break
      }
      if (/^[ \t]*\[(Unreleased|[0-9]+\.[0-9]+\.[0-9]+)\]:/) next
      $0 = links($0)
    }
    if (NF || count) lines[++count] = $0
    if (NF) {
      last = count
      if (!/^###[ \t]+/) content = 1
    }
  }
  END {
    if (!content) exit 1
    for (i = 1; i <= last; i++) print lines[i]
  }
' "$root/CHANGELOG.md"; then
  printf 'Cannot render %s: missing, empty, or unreadable CHANGELOG.md entry.\n' "$version" >&2
  exit 1
fi
