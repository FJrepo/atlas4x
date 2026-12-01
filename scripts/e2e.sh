#!/usr/bin/env bash
# Called from web/ inside the owned E2E session. Return a failed build's status directly.
set -euo pipefail
# Headless Chromium otherwise uses the desktop bus to move into a sibling systemd scope.
export DBUS_SESSION_BUS_ADDRESS=unix:path=/dev/null
runner=(node node_modules/@playwright/test/cli.js test)
for arg in "$@"; do
  case "$arg" in --list|--help|-h) exec "${runner[@]}" "$@" ;; esac
done
if [[ "${ATLAS_E2E_PUBLIC:-}" != 1 ]]; then
  npm run build:e2e
  export ATLAS_E2E_BUILT=1
fi
exec "${runner[@]}" "$@"
