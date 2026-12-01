#!/usr/bin/env bash
# Exercise dev-server ownership and collision probing with real process identities and fake sockets.
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
fixture="$(mktemp -d)"
cleanup() {
  local file pid cwd
  for file in "$fixture/foreign.pid" "$fixture/server.pid"; do
    if [[ -f "$file" ]] && read -r pid <"$file" &&
      cwd="$(readlink -e "/proc/$pid/cwd")" && [[ "$cwd" == "$fixture/"* ]]; then
      kill -TERM -- "$pid" 2>/dev/null || true
    fi
  done
  wait || true
  rm -rf -- "${fixture:?}"
}
trap cleanup EXIT

main="$fixture/main"
linked="$main/nested worktree"
git clone -q --shared --no-checkout -- "$root" "$main"
git -C "$main" -c core.hooksPath=/dev/null worktree add -q --detach --no-checkout "$linked" HEAD
for repo in "$main" "$linked"; do
  mkdir -p "$repo/scripts/lib" "$repo/web/node_modules/@angular/cli/bin" "$repo/data/run"
  cp "$root"/scripts/{stack,test-run,worktree-env}.sh "$repo/scripts/"
  cp "$root"/scripts/lib/{common,web}.sh "$repo/scripts/lib/"
  cp "$root/Makefile" "$repo/"
  printf '#!/usr/bin/env bash\nexit 0\n' >"$repo/scripts/dev-up.sh"
  chmod +x "$repo/scripts/dev-up.sh"
  printf '{}\n' >"$repo/web/package.json"
  cat >"$repo/web/node_modules/@angular/cli/bin/ng.js" <<'JS'
const fs = require('node:fs');
process.title = 'ng serve';
fs.writeFileSync(process.env.FIXTURE_PID_FILE, process.pid + '\n');
setInterval(() => {}, 1000);
JS
done

mkdir "$fixture/bin"
export PATH="$fixture/bin:$PATH"
export FIXTURE_SOCKETS="$fixture/sockets" FIXTURE_PID_FILE="$fixture/server.pid"
export FIXTURE_CURL_LOG="$fixture/curl.log"
: >"$FIXTURE_SOCKETS"

cat >"$fixture/bin/ss" <<'SH'
#!/usr/bin/env bash
cat "$FIXTURE_SOCKETS"
if [[ -f "$FIXTURE_PID_FILE" ]] && read -r listener <"$FIXTURE_PID_FILE"; then
  printf 'LISTEN 0 511 127.0.0.1:47342 0.0.0.0:* users:(("ng serve",pid=%s,fd=11))\n' "${RACE_PID:-$listener}"
fi
SH
cat >"$fixture/bin/docker" <<'SH'
#!/usr/bin/env bash
[[ "$*" == info && "${FIXTURE_DOCKER:-0}" == 1 ]]
SH
cat >"$fixture/bin/curl" <<'SH'
#!/usr/bin/env bash
printf 'HTTP probe\n' >>"$FIXTURE_CURL_LOG"
SH
cat >"$fixture/bin/npm" <<'SH'
#!/usr/bin/env bash
printf '%s ATLAS_WEB_PORT=%s\n' "$*" "${ATLAS_WEB_PORT:-}"
SH
chmod +x "$fixture"/bin/*
unset ATLAS_WEB_PORT ATLAS_E2E_PORT

wait_for_pid_file() {
  local attempts
  for ((attempts = 0; attempts < 50; attempts++)); do
    [[ -s "$1" ]] && return
    sleep 0.1
  done
  return 1
}

cd "$linked/web"
FIXTURE_PID_FILE="$fixture/foreign.pid" node node_modules/@angular/cli/bin/ng.js serve &
foreign_pid=$!
wait_for_pid_file "$fixture/foreign.pid"

cd "$main"
# Even a valid recorded PID inside main's directory tree belongs to the nested worktree.
# shellcheck source=scripts/lib/web.sh
source "$root/scripts/lib/web.sh"
foreign_identity="$(proc_identity "$foreign_pid")"
printf '%s %s 47342\n' "$foreign_pid" "${foreign_identity%% *}" >data/run/web.pid
printf 'LISTEN 0 511 127.0.0.1:47342 0.0.0.0:* users:(("ng serve",pid=%s,fd=11))\n' "$foreign_pid" >"$FIXTURE_SOCKETS"
scripts/stack.sh status >"$fixture/status"
grep -Fq 'port 47342 has a listener outside this worktree' "$fixture/status"
scripts/stack.sh stop 2>"$fixture/stop"
grep -Fq 'Web dev server is not running in this worktree' "$fixture/stop"
kill -0 "$foreign_pid"

cd "$linked"
hash="$(printf '%s' "$linked" | sha256sum | cut -c1-8)"
slot=$((16#$hash % 200))
base=$((47700 + slot))
expected=$((47700 + (slot + 1) % 200))
# A web listener with a hidden PID still blocks its port. The former API port is irrelevant to the static app.
printf 'LISTEN 0 511 127.0.0.1:%s 0.0.0.0:*\n' "$base" "$((expected + 200))" >"$FIXTURE_SOCKETS"
[[ "$(scripts/worktree-env.sh --web-port)" == "$expected" ]]
make web | grep -Fq "start -- --port $expected"
make e2e >"$fixture/e2e"
grep -Fxq -- '--prefix web run e2e ATLAS_WEB_PORT=' "$fixture/e2e"
e2e_port="$(scripts/worktree-env.sh --e2e-port)"
[[ "$e2e_port" != "$expected" ]]
[[ "$(ATLAS_WEB_PORT="$expected" scripts/worktree-env.sh --e2e-port)" == "$expected" ]]
# Re-discover the owned listener after the originally blocked port becomes free.
printf 'LISTEN 0 511 127.0.0.1:%s 0.0.0.0:* users:(("ng serve",pid=%s,fd=11))\n' "$expected" "$foreign_pid" >"$FIXTURE_SOCKETS"
scripts/stack.sh status >"$fixture/status"
grep -Fq "running on http://localhost:$expected (pid $foreign_pid" "$fixture/status"
[[ "$(ATLAS_WEB_PORT="$expected" scripts/worktree-env.sh --e2e-port)" == "$e2e_port" ]]
if ATLAS_E2E_PORT="$expected" scripts/worktree-env.sh --e2e-port >"$fixture/occupied" 2>&1; then exit 1; fi
grep -Fq "E2E port $expected is occupied" "$fixture/occupied"

cd "$main"
: >"$FIXTURE_SOCKETS"
# A foreign HTTP listener arrives after launch. Never report it as the newly started server.
if FIXTURE_DOCKER=1 RACE_PID="$foreign_pid" scripts/stack.sh start >"$fixture/race" 2>&1; then
  printf 'Foreign listener passed startup readiness\n' >&2
  exit 1
fi
grep -Fq 'did not become the ready listener' "$fixture/race"
[[ ! -e "$FIXTURE_CURL_LOG" ]]
kill -0 "$foreign_pid"
read -r race_pid <"$FIXTURE_PID_FILE"
for ((attempts = 0; attempts < 50; attempts++)); do
  if ! proc_identity "$race_pid" >/dev/null; then break; fi
  sleep 0.1
done
if proc_identity "$race_pid" >/dev/null; then exit 1; fi
rm -f "${FIXTURE_PID_FILE:?}"

FIXTURE_DOCKER=1 scripts/stack.sh start >"$fixture/start" 2>&1
grep -Fq 'Web dev server is up' "$fixture/start"
read -r server_pid <"$FIXTURE_PID_FILE"
scripts/stack.sh status >"$fixture/status"
grep -Fq "pid $server_pid, started by stack.sh" "$fixture/status"
# Each checkout has an active owned run as well as its dev server. The main run
# has a child in another session, just like Playwright's server and browsers.
(cd "$linked" && exec scripts/test-run.sh build sleep 30) &
sibling_run=$!
scripts/test-run.sh build bash -c 'setsid sleep 30 & echo "$!" >data/run/child; wait' &
main_run=$!
wait_for_pid_file data/run/child
read -r child <data/run/child
make clean-procs
if wait "$main_run"; then exit 1; else [[ $? == 143 ]]; fi
if proc_identity "$child" >/dev/null; then exit 1; fi
make clean-procs
kill -0 "$server_pid" "$foreign_pid" "$sibling_run"
(cd "$linked" && make clean-procs)
if wait "$sibling_run"; then exit 1; else [[ $? == 143 ]]; fi
scripts/stack.sh stop 2>"$fixture/stop"
grep -Fq "Web dev server stopped (pid $server_pid)" "$fixture/stop"
if proc_identity "$server_pid" >/dev/null; then exit 1; fi
kill -0 "$foreign_pid"

printf 'PASS stack listener ownership, readiness and port collision regression tests\n'
