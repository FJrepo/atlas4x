#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT

mkdir "$scratch/scripts"
cp "$root/scripts/release-notes.sh" "$scratch/scripts/"
cat >"$scratch/CHANGELOG.md" <<'EOF'
# Changelog

## [Unreleased]

**Preview.**
- 🗺️ [Guide](./docs/guide.md#start)
<!-- TODO: Future changes belong here. -->

## [1.2.3] - 2026-12-02

**Launch.**

- 🗺️ [Guide](docs/guide.md#start), [README](README.md), [site](https://example.test/), [anchor](#fixed).

### Fixed

- A fix with `[example](docs/guide.md)` as literal text.

## [1.2.2] - 2026-12-01

<!-- This entry is empty.
Even with a comment on several lines. -->

[1.2.2]: https://example.test/tag/v1.2.2
[Unreleased]: https://example.test/compare/v1.2.3...main
EOF

export GITHUB_REPOSITORY=example/atlas GITHUB_SERVER_URL=https://github.com
notes="$scratch/scripts/release-notes.sh"
cat >"$scratch/expected" <<'EOF'
**Launch.**

- 🗺️ [Guide](https://github.com/example/atlas/blob/v1.2.3/docs/guide.md#start), [README](https://github.com/example/atlas/blob/v1.2.3/README.md), [site](https://example.test/), [anchor](#fixed).

### Fixed

- A fix with `[example](docs/guide.md)` as literal text.
EOF
bash "$notes" 1.2.3 >"$scratch/actual"
diff -u "$scratch/expected" "$scratch/actual"

cat >"$scratch/expected" <<'EOF'
**Preview.**
- 🗺️ [Guide](https://github.com/example/atlas/blob/main/docs/guide.md#start)
EOF
bash "$notes" Unreleased >"$scratch/actual"
diff -u "$scratch/expected" "$scratch/actual"

for version in 1.2.2 1.2.4 01.2.3; do
  if bash "$notes" "$version" >"$scratch/actual" 2>"$scratch/error"; then
    printf 'Expected rendering to fail for %s\n' "$version" >&2
    exit 1
  fi
  [[ ! -s "$scratch/actual" && -s "$scratch/error" ]]
done

bash "$root/scripts/release-notes.sh" 1.0.0 >/dev/null
printf 'PASS release notes extraction and links\n'
