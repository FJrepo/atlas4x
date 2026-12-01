#!/usr/bin/env bash
# Reproducibility from stage (docs/pipeline.md#reproducibility-checks): runs TWO isolated offline builds from the pinned raw cache
# through fetch --offline (SHA-256 of every pinned file), stage, reconcile, derive and publish, each with its own
# database (<worktree db>_repro_a / _repro_b, created fresh) and its own data directory (data/repro/a, data/repro/b:
# staging generations, rasters, reconcile scratch, releases), and compares the sha256 of every release file of the
# two builds AND of the installed releases (data/releases): a missing or different installed release FAILS.
#
# Usage: scripts/repro-check.sh [--keep] [--builds-only] [--at] [--out <summary.json>]
#   --keep         keep both databases and build directories for inspection (default: removed after comparison)
#   --builds-only  compare the two builds only, not the installed releases (not closure evidence)
#   --at           build Austria instead of the fixtures (data/repro-at, databases ending _repro_at_a/_b)
#   --out          also write a JSON summary (result, commit, dirty, CLI distribution sha256, releases with file counts and tree
#                  hashes, installed comparison, databases, data dirs)
# Needs: make up, the pinned raw cache for the selected worlds, jq.
# Builds: fixture and fixture-at (facts only, default rules and public default rules),
# or with --at, at (facts only and default rules, both local).
# Logs: data/repro/logs/<build>-<step>.log (or data/repro-at/logs). Exit 0 when all release files are byte-identical.

# Identify the CLI distribution by hashing its relative paths and file contents in stable order.
closure_cli_dir=atlas-cli/target/quarkus-app
closure_cli_digest() (
  cd "$closure_cli_dir" || return
  [[ -s quarkus-run.jar ]] || return 1
  find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum --zero -- | sha256sum | cut -d' ' -f1
)

closure_cli_verify() {
  [[ "$(closure_cli_digest)" == "$1" ]] || die "CLI distribution digest mismatch ($closure_cli_dir)"
}

closure_cli_prepare() {
  local expected="$1" build_log="$2" git_status
  commit="$(git rev-parse HEAD)" || return
  git_status="$(git status --porcelain)" || return
  dirty=false
  [[ -z "$git_status" ]] || dirty=true
  if [[ -z "$expected" ]]; then
    echo "Building CLI from checkout (see $build_log)" >&2
    ./mvnw -B -q -DskipTests clean package >"$build_log" 2>&1 || die "CLI build failed (see $build_log)"
  fi
  cli_sha="$(closure_cli_digest)" || die "Cannot hash CLI distribution ($closure_cli_dir)"
  [[ -z "$expected" || "$expected" == "$cli_sha" ]] || die "CLI distribution digest mismatch ($closure_cli_dir)"
  [[ "$(git rev-parse HEAD)" == "$commit" && "$(git status --porcelain)" == "$git_status" ]] ||
    die "Checkout changed while preparing the CLI"
}

if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return; fi
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
cd "$ATLAS_ROOT"

keep=false
builds_only=false
austria=false
out=""
expected_cli=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep) keep=true ;;
    --builds-only) builds_only=true ;;
    --at) austria=true ;;
    --check-cli-sha256)
      [[ "${2:-}" =~ ^[0-9a-f]{64}$ ]] || die "--check-cli-sha256 needs a SHA-256 digest"
      expected_cli="$2"
      shift
      ;;
    --out)
      [[ $# -ge 2 ]] || die "--out needs a file"
      out="$2"
      shift
      ;;
    -h | --help)
      sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "Unknown argument: $1 (see --help)" ;;
  esac
  shift
done

jar="$closure_cli_dir/quarkus-run.jar"
require_cmd java
require_cmd sha256sum
require_cmd jq
require_docker
load_env
require_db_running

base_db="$(worktree_db_name)"
db_prefix="${base_db}_repro"
repro_data="data/repro"
if [[ "$austria" == true ]]; then
  db_prefix+="_at"
  repro_data+="-at"
fi
repro="$ATLAS_ROOT/$repro_data"
logs="$repro/logs"
builds=(a b)
read -r -a java_opts <<<"${ATLAS_JAVA_OPTS--Xmx2g}"
mkdir -p "$logs"
closure_cli_prepare "$expected_cli" "$logs/cli-build.log"

drop_db() {
  db_admin_psql -d "$POSTGRES_DB" -qc "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)" >/dev/null
}

cleanup() {
  if [[ "$keep" == false ]]; then
    for b in "${builds[@]}"; do
      drop_db "${db_prefix}_$b" || true
      rm -rf "${repro:?}/$b"
    done
  fi
}
trap cleanup EXIT

# atlas_in <build> <step name> <atlas args…>: runs the CLI against the build's database and data directory
atlas_in() {
  local b="$1" name="$2"
  shift 2
  local db="${db_prefix}_$b"
  printf '  … %-4s %-34s' "$b" "$name" >&2
  if env ATLAS_JDBC_URL="jdbc:postgresql://127.0.0.1:${ATLAS_DB_PORT}/$db" ATLAS_DB_NAME="$db" \
    ATLAS_DB_USER="$POSTGRES_USER" ATLAS_DATA_DIR="$repro/$b" \
    java "${java_opts[@]}" -jar "$jar" "$@" >"$logs/$b-$name.log" 2>&1; then
    echo " ok" >&2
  else
    local rc=$?
    echo " exit $rc (see $logs/$b-$name.log)" >&2
    return "$rc"
  fi
}

build_world() {
  local b="$1" w="$2"
  atlas_in "$b" "reconcile-$w" reconcile --world "$w"
  atlas_in "$b" "derive-$w" derive --world "$w" --ruleset default
  atlas_in "$b" "publish-facts-$w" publish --world "$w"
  atlas_in "$b" "publish-rules-$w" publish --world "$w" --ruleset default
}

build() {
  local b="$1" db="${db_prefix}_$1"
  drop_db "$db"
  ensure_db "$db"
  rm -rf "${repro:?}/$b"
  mkdir -p "$repro/$b"
  if [[ "$austria" == true ]]; then
    atlas_in "$b" fetch-offline fetch --world at --offline
    atlas_in "$b" stage stage --world at
    build_world "$b" at
  else
    atlas_in "$b" fetch-offline fetch --world fixture --offline
    atlas_in "$b" stage stage --world fixture
    build_world "$b" fixture
    build_world "$b" fixture-at
    atlas_in "$b" publish-public-fixture publish --world fixture --ruleset default --audience public
    atlas_in "$b" publish-public-fixture-at publish --world fixture-at --ruleset default --audience public
  fi
}

# hashes <releases dir>: "<release>/<file> <sha256>" for every file of every release, sorted
hashes() {
  (cd "$1" && find . -mindepth 2 -type f ! -path './.*' -printf '%P\n' | LC_ALL=C sort |
    while IFS= read -r f; do printf '%s %s\n' "$f" "$(sha256sum "$f" | cut -d' ' -f1)"; done)
}

echo "Reproducibility check: two isolated builds from the pinned raw cache ($ATLAS_CACHE_DIR)" >&2
for b in "${builds[@]}"; do
  echo "Build $b: database ${db_prefix}_$b, data directory $repro_data/$b" >&2
  build "$b"
done

hashes "$repro/a/releases" >"$logs/hashes-a.txt"
hashes "$repro/b/releases" >"$logs/hashes-b.txt"
files="$(wc -l <"$logs/hashes-a.txt")"
releases="$(cut -d/ -f1 "$logs/hashes-a.txt" | sort -u)"
nrel="$(wc -l <<<"$releases")"
result=PASS
if [[ "$files" -eq 0 ]] || ! diff -u "$logs/hashes-a.txt" "$logs/hashes-b.txt" >"$logs/hashes.diff"; then
  result=FAIL
fi
builds_equal=true
[[ "$result" == PASS ]] || builds_equal=false
# the two index files list the same releases in the same order
if ! cmp -s "$repro/a/releases/index.json" "$repro/b/releases/index.json"; then
  result=FAIL
  builds_equal=false
  echo "index.json differs between the builds" >>"$logs/hashes.diff"
fi

# of_release <release> <hash list>: the lines of one release
of_release() { awk -v p="$1/" 'index($0, p) == 1' "$2"; }

# The installed releases (data/releases of this worktree) must be byte-identical to both rebuilds: the closure
# evidence is about the installed trees. A missing or different installed release is a FAILURE (--builds-only skips
# this comparison; such a run is not closure evidence).
installed_json="{}"
installed_text=""
installed_ok=true
if [[ "$builds_only" == true ]]; then
  installed_text="not compared (--builds-only)"
  installed_ok=skipped
else
  if [[ -d data/releases ]]; then
    hashes data/releases >"$logs/hashes-installed.txt"
  else
    : >"$logs/hashes-installed.txt"
  fi
  : >"$logs/hashes-installed.diff"
  while IFS= read -r r; do
    if [[ ! -d "data/releases/$r" ]]; then
      state=missing
    elif [[ "$(of_release "$r" "$logs/hashes-installed.txt")" == "$(of_release "$r" "$logs/hashes-a.txt")" ]]; then
      state=identical
    else
      state=differs
      diff -u <(of_release "$r" "$logs/hashes-a.txt") <(of_release "$r" "$logs/hashes-installed.txt") \
        >>"$logs/hashes-installed.diff" || true
    fi
    [[ "$state" == identical ]] || installed_ok=false
    installed_text+="$r $state; "
    installed_json="$(jq -c --arg r "$r" --arg s "$state" '. + {($r): $s}' <<<"$installed_json")"
  done <<<"$releases"
  installed_text="${installed_text%; }"
  if [[ "$installed_ok" != true ]]; then
    result=FAIL
  fi
fi

closure_cli_verify "$cli_sha"
if [[ -n "$out" ]]; then
  mkdir -p "$(dirname "$out")"
  releases_json="{}"
  while IFS= read -r r; do
    n="$(of_release "$r" "$logs/hashes-a.txt" | wc -l)"
    tree="$(of_release "$r" "$logs/hashes-a.txt" | sha256sum | cut -d' ' -f1)"
    releases_json="$(jq -c --arg r "$r" --argjson n "$n" --arg t "$tree" '. + {($r): {files: $n, treeSha256: $t}}' \
      <<<"$releases_json")"
  done <<<"$releases"
  jq -n --arg result "$result" --argjson files "$files" --argjson releases "$releases_json" \
    --argjson buildsEqual "$builds_equal" --arg installedOk "$installed_ok" --argjson installed "$installed_json" \
    --arg commit "$commit" --argjson dirty "$dirty" --arg cli "$closure_cli_dir" --arg cliSha "$cli_sha" \
    --arg dbA "${db_prefix}_a" --arg dbB "${db_prefix}_b" --arg dataA "$repro_data/a" --arg dataB "$repro_data/b" \
    --arg cache "$ATLAS_CACHE_DIR" \
    '{result: $result, commit: $commit, dirty: $dirty, cliDistribution: {directory: $cli, sha256: $cliSha}, files: $files,
      releases: $releases, buildsIdentical: $buildsEqual,
      installed: {result: (if $installedOk == "skipped" then "skipped" elif $installedOk == "true" then "PASS"
                           else "FAIL" end), releases: $installed},
      databases: [$dbA, $dbB], dataDirs: [$dataA, $dataB], rawCache: $cache}' >"$out"
fi

dirty_note=""
[[ "$dirty" == false ]] || dirty_note=" (dirty)"
provenance="commit ${commit:0:12}$dirty_note, CLI distribution sha256 ${cli_sha:0:12}…"
if [[ "$result" == PASS ]]; then
  echo "PASS repro: $nrel releases, $files files byte-identical in two isolated builds from stage" \
    "(databases ${db_prefix}_a/_b, $repro_data/a|b); installed: $installed_text; $provenance"
elif [[ "$builds_equal" != true ]]; then
  echo "FAIL repro: release files differ between the two isolated builds (see $logs/hashes.diff); $provenance"
  head -40 "$logs/hashes.diff" >&2 || true
  exit 1
else
  echo "FAIL repro: the two isolated builds agree ($nrel releases, $files files), but the installed releases" \
    "do not: $installed_text (see $logs/hashes-installed.diff); $provenance"
  head -40 "$logs/hashes-installed.diff" >&2 2>/dev/null || true
  exit 1
fi
