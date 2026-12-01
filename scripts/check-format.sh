#!/usr/bin/env bash
# Formatting guard for the web app (Prettier, config in web/.prettierrc.json). Fix with: npm --prefix web run format
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
if [[ ! -x web/node_modules/.bin/prettier ]]; then
  if [[ "${ATLAS_ALLOW_NO_PRETTIER:-}" == 1 ]]; then
    printf 'WARN format guard: Prettier missing; skipped (ATLAS_ALLOW_NO_PRETTIER=1)\n' >&2
    exit 0
  fi
  printf 'FAIL format guard: Prettier missing (run npm --prefix web ci)\n' >&2
  exit 1
fi
if ! out="$(npm --prefix web run -s format:check 2>&1)"; then
  printf 'FAIL format guard: files not in Prettier style (fix: npm --prefix web run format):\n' >&2
  printf '%s\n' "$out" | grep -E '^\[warn\]' | head -20 | sed 's/^/  /' >&2
  exit 1
fi
printf 'PASS format guard: web sources use Prettier style\n'
