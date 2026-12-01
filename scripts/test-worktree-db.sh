#!/usr/bin/env bash
# Verify database inventory, prune and shutdown using isolated Git and Docker fixtures.
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
repo="$(mktemp -d)"
trap 'rm -rf -- "${repo:?}"' EXIT
cd "$repo"
git init -q
mkdir -p bin scripts/lib
cp "$root"/scripts/{dev-down,worktree-db}.sh scripts/
cp "$root/scripts/lib/common.sh" scripts/lib/
cp "$root/Makefile" .
printf 'POSTGRES_USER=atlas\nPOSTGRES_PASSWORD=fixture-only\nPOSTGRES_DB=atlas\n' >.env

export REAL_GIT
REAL_GIT="$(command -v git)"
export PATH="$repo/bin:$PATH"
export FIXTURE_LOG="$repo/calls" FIXTURE_ROOT="$repo" LINKED="$repo/linked with space"
export LINKED_DB
LINKED_DB="atlas_$(printf '%s' "$LINKED" | sha256sum | cut -c1-8)"

cat >bin/git <<'SH'
#!/usr/bin/env bash
if [[ "$*" == *'worktree list --porcelain -z' ]]; then
  if [[ "${FIXTURE_GIT_FAILURE:-0}" == 1 ]]; then exit 73; fi
  printf 'worktree %s\0HEAD sha\0branch refs/heads/main\0\0' "$FIXTURE_ROOT"
  if [[ "${FIXTURE_LINKED:-1}" == 1 ]]; then printf 'worktree %s\0HEAD sha\0detached\0\0' "$LINKED"; fi
  exit 0
fi
exec "$REAL_GIT" "$@"
SH
cat >bin/docker <<'SH'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  info) ;;
  inspect*) printf 'healthy\n' ;;
  *' ps -q postgis'|*' ps -aq') printf 'fixture-container\n' ;;
  *' down') printf 'down\n' >>"$FIXTURE_LOG" ;;
  *'SELECT string_agg'*)
    if [[ "${FIXTURE_SQL_FAILURE:-0}" == 1 ]]; then exit 74; fi
    if [[ "${FIXTURE_BUSY:-0}" == 1 ]]; then printf 'atlas_deadbeef\n'; fi
    ;;
  *'SELECT d.datname, d.oid'*)
    printf 'atlas_main\t1\t0\t38 MB\n%s\t2\t0\t25 MB\n' "$LINKED_DB"
    printf 'atlas_aaaaaaaa\t3\t2\t12 MB\natlas_bbbbbbbb\t4\t0\t2 MB\natlas_cccccccc\t5\t0\t3 MB\n'
    ;;
  *"datname = 'atlas_bbbbbbbb' AND oid = 4"*) printf '1\n' ;;
  *"datname = 'atlas_cccccccc' AND oid = 5"*) ;; # A new session joined after confirmation.
  *'DROP DATABASE "atlas_bbbbbbbb"') printf 'drop atlas_bbbbbbbb\n' >>"$FIXTURE_LOG" ;;
  *) printf 'Unexpected Docker command: %s\n' "$*" >&2; exit 98 ;;
esac
SH
chmod +x bin/{git,docker}

scripts/worktree-db.sh list >inventory.txt
grep -F "$LINKED_DB" inventory.txt | grep -Fq 'linked\ with\ space'
grep -Eq 'atlas_aaaaaaaa +12 MB +2 +orphan' inventory.txt
grep -Fq 'Orphan databases: 3 (2 with no connections)' inventory.txt
[[ "$(scripts/worktree-db.sh list --count)" == 3 ]]
scripts/worktree-db.sh prune --dry-run >plan
grep -Fq 'atlas_bbbbbbbb (2 MB)' plan
grep -Fq 'atlas_cccccccc (3 MB)' plan
if grep -Eq "atlas_aaaaaaaa|atlas_main|$LINKED_DB" plan; then exit 1; fi
[[ ! -e "$FIXTURE_LOG" ]]

# Only the stub receives the simulated DROP. Piped stdin must never authorize a prune.
if printf 'prune\n' | scripts/worktree-db.sh prune >refused 2>&1; then
  printf 'Expected prune to require a terminal\n' >&2
  exit 1
fi
grep -Fq 'requires interactive confirmation' refused
[[ ! -e "$FIXTURE_LOG" ]]
printf 'no\n' | SHELL=/bin/bash script -qec 'scripts/worktree-db.sh prune' /dev/null >cancelled
grep -Fq 'Prune cancelled.' cancelled
[[ ! -e "$FIXTURE_LOG" ]]
printf 'prune\n' | SHELL=/bin/bash script -qec 'scripts/worktree-db.sh prune' /dev/null >confirmed
grep -Fq 'Kept atlas_cccccccc' confirmed
[[ "$(cat calls)" == 'drop atlas_bbbbbbbb' ]]

make down 2>linked-warning
grep -Fq 'linked worktrees: 1' linked-warning
FIXTURE_LINKED=0 FIXTURE_BUSY=1 scripts/dev-down.sh 2>busy-warning
grep -Fq 'databases in use: atlas_deadbeef' busy-warning
if FIXTURE_LINKED=0 FIXTURE_SQL_FAILURE=1 scripts/dev-down.sh 2>sql-error; then exit 1; fi
grep -Fq 'Cannot check database connections' sql-error
if FIXTURE_GIT_FAILURE=1 scripts/dev-down.sh 2>git-error; then exit 1; fi
grep -Fq 'Cannot enumerate worktrees' git-error
[[ "$(cat calls)" == 'drop atlas_bbbbbbbb' ]]
FIXTURE_LINKED=0 scripts/dev-down.sh 2>alone
FIXTURE_BUSY=1 make down FORCE=1 2>forced
[[ "$(cat calls)" == 'drop atlas_bbbbbbbb'$'\ndown\ndown' ]]
printf 'PASS worktree database inventory, prune and shutdown regression tests\n'
