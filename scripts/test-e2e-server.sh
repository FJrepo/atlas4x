#!/usr/bin/env bash
# Exercise the three E2E mounts with a tiny isolated build and store.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
fixture="$(mktemp -d)"
pid=''
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf -- "${fixture:?}"
}
trap cleanup EXIT

mkdir -p "$fixture"/{web/scripts,web/dist/e2e/browser,data/releases/demo+rules,data/voice-packs/demo}
cp "$root/web/scripts/serve-e2e.mjs" "$fixture/web/scripts/"
printf 'app' >"$fixture/web/dist/e2e/browser/index.html"
printf '{}' >"$fixture/data/releases/demo+rules/manifest.json"
printf 'tile' >"$fixture/data/releases/demo+rules/tile.webp"
printf 'void 0;' >"$fixture/web/dist/e2e/browser/main.js"
printf 'clip' >"$fixture/data/voice-packs/demo/clip.opus"
printf 'outside' >"$fixture/private"
ln -s "$fixture/private" "$fixture/data/releases/escape"
port="$("$root/scripts/worktree-env.sh" --e2e-port)"
url="http://127.0.0.1:$port"
node "$fixture/web/scripts/serve-e2e.mjs" "$port" >"$fixture/log" 2>&1 &
pid=$!
for ((attempt=0; attempt<50; attempt++)); do
  grep -q 'Serving E2E at' "$fixture/log" && break
  kill -0 "$pid"
  sleep 0.1
done
grep -q 'Serving E2E at' "$fixture/log"
[[ "$(curl -fsS "$url/")" == app ]]
[[ "$(curl -fsS "$url/releases/demo%2Brules/manifest.json")" == '{}' ]]
[[ "$(curl -fsS -o /dev/null -w '%{content_type}' "$url/releases/demo%2Brules/manifest.json")" == application/json ]]
[[ "$(curl -fsS -o /dev/null -w '%{content_type}' "$url/releases/demo%2Brules/tile.webp")" == image/webp ]]
[[ "$(curl -fsS -o /dev/null -w '%{content_type}' "$url/main.js")" == text/javascript ]]
[[ "$(curl -sSI "$url/voice-packs/demo/clip.opus" | tr -d '\r')" == *'Content-Type: audio/ogg'* ]]
for path in releases/missing.json releases/escape releases/%2e%2e%2fprivate; do
  [[ "$(curl -sS -o /dev/null -w '%{http_code}' "$url/$path")" == 404 ]]
done
printf 'PASS static E2E mounts, MIME types and missing files\n'
