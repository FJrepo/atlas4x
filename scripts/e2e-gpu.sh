#!/usr/bin/env bash
# Run the opt-in hardware WebGL suite, optionally behind a local concurrency limiter.
# ATLAS_E2E_LIMITER (environment or data/local/gpu.env) is a command prefix that reserves browser
# slots on a shared host, e.g. a wrapper that waits for two free Playwright slots. Empty = no limiter.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
limiter=${ATLAS_E2E_LIMITER:-}
if [[ -z "$limiter" && -f data/local/gpu.env ]]; then
  limiter=$(sed -n 's/^ATLAS_E2E_LIMITER=//p' data/local/gpu.env | tail -n 1)
fi
read -r -a prefix <<<"$limiter"
exec "${prefix[@]}" scripts/test-run.sh e2e python3 scripts/e2e-gpu.py "$@"
