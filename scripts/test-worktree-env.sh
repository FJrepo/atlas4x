#!/usr/bin/env bash
# Exercise environment and failure propagation without launching Maven or Chromium.
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
repo="$(mktemp -d)"
trap 'rm -rf -- "${repo:?}"' EXIT
cd "$repo"
git init -q
mkdir -p bin scripts/lib atlas-cli/target/quarkus-app
cp "$root"/scripts/{atlas,e2e,test-run,worktree-env}.sh scripts/
cp "$root"/scripts/lib/{common,web}.sh scripts/lib/
cp "$root/Makefile" .
touch atlas-cli/target/quarkus-app/quarkus-run.jar
unset ATLAS_E2E_PUBLIC ATLAS_E2E_PORT ATLAS_WEB_PORT
export REAL_GIT
REAL_GIT="$(command -v git)"
export PATH="$repo/bin:$PATH"
export FIXTURE_LOG="$repo/calls"
export FIXTURE_EVAL="$repo/evaluated"

cat >bin/git <<'SH'
#!/usr/bin/env bash
if [[ "${*: -1}" == "${FAIL_GIT:-never}" ]]; then exit 73; fi
exec "$REAL_GIT" "$@"
SH
cat >bin/java <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$ATLAS_JDBC_URL" >>"$FIXTURE_LOG"
SH
cp bin/java mvnw
chmod +x bin/{git,java} mvnw

for option in --show-toplevel --git-dir --git-common-dir; do
  if output="$(FAIL_GIT="$option" scripts/worktree-env.sh 2>git-error)"; then
    printf 'Expected Git error for %s\n' "$option" >&2
    exit 1
  fi
  [[ -z "$output" ]]
  grep -q 'Cannot resolve' git-error
done
mkdir nested
cp -r scripts nested/
if output="$(nested/scripts/worktree-env.sh 2>git-error)"; then
  printf 'Nested directory inherited its parent worktree\n' >&2
  exit 1
fi
[[ -z "$output" ]]
grep -q 'does not match checkout' git-error

expected='jdbc:postgresql://127.0.0.1:47321/atlas_main'
scripts/atlas.sh grid
make test-java >make-output
[[ "$(cat calls)" == "$expected"$'\n'"$expected" ]]
mv calls passing-calls

# The summary filter and process cleanup must pass Maven's status to Make.
cat >mvnw <<'SH'
#!/usr/bin/env bash
[[ "$MAVEN_OPTS" == *-Xmx768m ]] || exit 99
exit 37
SH
if make test-java >make-output 2>&1; then exit 1; fi
grep -q 'Error 37' make-output
# Exercise the actual npm entry point with a failing build and no installed browser.
mkdir -p web/node_modules
node -e '
const { e2e } = require(process.argv[1]).scripts;
process.stdout.write(JSON.stringify({ scripts: { e2e, "build:e2e": "exit 41" } }));
' "$root/web/package.json" >web/package.json
if make e2e >make-output 2>&1; then exit 1; fi
grep -q 'Error 41' make-output
# A detached child must also be collected when its parent has already exited.
scripts/test-run.sh build bash -c 'setsid sleep 60 </dev/null >/dev/null 2>&1 & echo "$!" >detached.pid'
read -r detached <detached.pid
# shellcheck source=scripts/lib/web.sh
source scripts/lib/web.sh
if proc_identity "$detached" >/dev/null; then
  printf 'Detached child survived a completed run\n' >&2
  exit 1
fi
if timeout --foreground --preserve-status --signal=INT --kill-after=5 1 scripts/test-run.sh build \
  bash -c 'setsid sleep 30 & echo "$!" >interrupt.pid; wait'; then
  exit 1
else
  [[ $? == 130 ]]
fi
read -r interrupted <interrupt.pid
if proc_identity "$interrupted" >/dev/null; then exit 1; fi
make clean-procs
make clean-procs

cat >scripts/worktree-env.sh <<'SH'
#!/usr/bin/env bash
printf 'touch -- %q\n' "$FIXTURE_EVAL"
exit 37
SH
export ATLAS_JDBC_URL="$expected"
if scripts/atlas.sh grid; then
  printf 'CLI wrapper accepted a failed worktree environment\n' >&2
  exit 1
fi
if make test-java >make-output 2>&1; then
  printf 'Make accepted a failed worktree environment\n' >&2
  exit 1
fi
[[ ! -e "$FIXTURE_LOG" && ! -e "$FIXTURE_EVAL" ]]
printf 'PASS worktree environment regression tests\n'
