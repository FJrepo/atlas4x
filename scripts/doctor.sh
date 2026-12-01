#!/usr/bin/env bash
# Checks the local toolchain and environment. Prints one PASS/WARN/FAIL line per check and exits 1 on any FAIL.
set -euo pipefail

# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
# shellcheck source=scripts/lib/web.sh
source "$ATLAS_ROOT/scripts/lib/web.sh"

# Angular 22.x engines field (npm registry, @angular/core@22.3.0, checked 2026-11-26).
NODE_RANGE_TEXT="^22.22.3 || ^24.15.0 || >=26.0.0"
MIN_FREE_GB_FAIL=5
MIN_FREE_GB_WARN=30

fails=0
warns=0
pass() { printf 'PASS  %s\n' "$*"; }
warn() { printf 'WARN  %s\n' "$*"; warns=$((warns + 1)); }
fail() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }

# version_ge A B: A >= B for dotted numeric versions.
version_ge() {
  [[ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" == "$2" ]]
}

check_java() {
  if ! command -v java >/dev/null 2>&1; then
    fail "Java: not found (need Java 25 LTS, e.g. 'sdk install java 25.0.5-tem')"
    return
  fi
  local line version major
  line="$(java -version 2>&1 | head -n1)"
  version="$(sed -n 's/.*version "\([^"]*\)".*/\1/p' <<<"$line")"
  major="${version%%.*}"
  if [[ "$major" == "25" ]]; then
    pass "Java $version"
  else
    fail "Java: found '${version:-$line}', need Java 25 (LTS)"
  fi
}

check_maven_wrapper() {
  if [[ ! -x "$ATLAS_ROOT/mvnw" || ! -f "$ATLAS_ROOT/.mvn/wrapper/maven-wrapper.properties" ]]; then
    fail "Maven wrapper: ./mvnw or .mvn/wrapper/maven-wrapper.properties missing"
    return
  fi
  local version
  if version="$(cd "$ATLAS_ROOT" && ./mvnw -B --version 2>/dev/null | sed -n 's/^Apache Maven \([^ ]*\).*/\1/p' | head -n1)" \
    && [[ -n "$version" ]]; then
    pass "Maven wrapper (Maven $version)"
  else
    fail "Maven wrapper: ./mvnw --version failed (network needed on first run to download Maven)"
  fi
}

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    fail "Node.js: not found (Angular 22 needs $NODE_RANGE_TEXT)"
    return
  fi
  local version major ok=false
  version="$(node --version 2>/dev/null)"
  version="${version#v}"
  major="${version%%.*}"
  case "$major" in
    22) version_ge "$version" "22.22.3" && ok=true ;;
    24) version_ge "$version" "24.15.0" && ok=true ;;
    *) [[ "$major" =~ ^[0-9]+$ ]] && ((major >= 26)) && ok=true ;;
  esac
  if [[ "$ok" == true ]]; then
    pass "Node.js $version (Angular 22 supports $NODE_RANGE_TEXT)"
  else
    fail "Node.js $version is not supported by Angular 22 (need $NODE_RANGE_TEXT)"
  fi
  if command -v npm >/dev/null 2>&1; then
    pass "npm $(npm --version 2>/dev/null)"
  else
    fail "npm: not found"
  fi
}

check_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    fail "Docker: CLI not found"
    return 1
  fi
  local server
  if ! server="$(docker version --format '{{.Server.Version}}' 2>/dev/null)"; then
    fail "Docker: daemon not reachable (start Docker Desktop)"
    return 1
  fi
  pass "Docker daemon $server (context: $(docker context show 2>/dev/null || echo default))"
  local compose_version
  if compose_version="$(docker compose version --short 2>/dev/null)"; then
    pass "Docker Compose $compose_version"
  else
    fail "Docker Compose v2 plugin not found"
  fi
}

# Prints "pid cmd" of the local listener on a TCP port, if it is visible to this user.
port_listener() {
  ss -ltnpH "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)",pid=\([0-9]*\).*/\2 \1/p' | head -n1
}

port_in_use() {
  if command -v ss >/dev/null 2>&1; then
    [[ -n "$(ss -ltnH "sport = :$1" 2>/dev/null)" ]]
  else
    (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
  fi
}

atlas_publishes_port() {
  local ports
  ports="$(docker ps --filter "label=com.docker.compose.project=atlas4x" --format '{{.Ports}}' 2>/dev/null || true)"
  [[ "$ports" == *":$1->"* ]]
}

check_port() {
  local port="$1" label="$2" listener pid cmd cwd
  if ! port_in_use "$port"; then
    pass "Port $port ($label) is free"
    return
  fi
  if atlas_publishes_port "$port"; then
    pass "Port $port ($label) is used by our atlas4x stack"
    return
  fi
  listener="$(port_listener "$port")"
  if [[ -n "$listener" ]]; then
    pid="${listener%% *}"
    cmd="${listener#* }"
    cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null || true)"
    if [[ -n "$cwd" && ( "$cwd/" == "$(main_worktree_root)/"* ) ]]; then
      pass "Port $port ($label) is used by our own $cmd (pid $pid, $cwd)"
      return
    fi
    fail "Port $port ($label) is taken by $cmd (pid $pid${cwd:+, cwd $cwd})"
  else
    fail "Port $port ($label) is taken by another process"
  fi
}

check_ports() {
  local kind
  kind="$(worktree_kind)"
  check_port "$ATLAS_DB_PORT" "PostGIS"
  check_port "$ATLAS_WEB_PORT_MAIN" "Angular dev, main worktree"
  if [[ "$kind" == linked ]]; then
    resolve_web_port "$kind" "${ATLAS_WEB_PORT:-}"
    check_port "$WEB_PORT" "Angular dev, this worktree"
  fi
}

check_disk() {
  local dir="$ATLAS_CACHE_DIR" avail_kb avail_gb
  [[ -d "$dir" ]] || dir="$HOME"
  avail_kb="$(df -Pk "$dir" | awk 'NR == 2 { print $4 }')"
  avail_gb=$((avail_kb / 1024 / 1024))
  if ((avail_gb < MIN_FREE_GB_FAIL)); then
    fail "Disk: ${avail_gb} GB free at $dir (need >= ${MIN_FREE_GB_FAIL} GB, recommended >= ${MIN_FREE_GB_WARN} GB)"
  elif ((avail_gb < MIN_FREE_GB_WARN)); then
    warn "Disk: ${avail_gb} GB free at $dir (recommended >= ${MIN_FREE_GB_WARN} GB for raw data and PostGIS)"
  else
    pass "Disk: ${avail_gb} GB free at $dir"
  fi
}

check_cache_dir() {
  if [[ -d "$ATLAS_CACHE_DIR" && -w "$ATLAS_CACHE_DIR" ]]; then
    pass "Cache dir $ATLAS_CACHE_DIR exists and is writable"
  else
    fail "Cache dir $ATLAS_CACHE_DIR missing or not writable (run 'make setup')"
  fi
}

check_setup() {
  if [[ -f "$ATLAS_ENV_FILE" ]]; then
    local mode
    mode="$(stat -c %a "$ATLAS_ENV_FILE")"
    if [[ "$mode" == "600" ]]; then
      pass ".env present (mode 600)"
    else
      warn ".env has mode $mode; run 'chmod 600 .env'"
    fi
  else
    fail ".env missing (run 'make setup')"
  fi
  local hooks
  hooks="$(git -C "$ATLAS_ROOT" config --get core.hooksPath || true)"
  if [[ "$hooks" == ".githooks" ]]; then
    pass "Git hooks: core.hooksPath=.githooks"
  else
    fail "Git hooks not installed (run 'make setup')"
  fi
}

# The DB password is fixed when the volume is created; every worktree's .env must match it.
check_db_password() {
  [[ -f "$ATLAS_ENV_FILE" ]] || return 0
  local id env_pw container_pw
  id="$(compose ps -q "$ATLAS_DB_SERVICE" 2>/dev/null || true)"
  if [[ -z "$id" ]]; then
    pass "PostGIS not running (start with 'make up')"
    return 0
  fi
  env_pw="$(sed -n 's/^POSTGRES_PASSWORD=//p' "$ATLAS_ENV_FILE" | head -n1)"
  container_pw="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" | sed -n 's/^POSTGRES_PASSWORD=//p' | head -n1)"
  if [[ "$env_pw" == "$container_pw" ]]; then
    pass "PostGIS running ($(db_health)); .env password matches the container"
  else
    fail "PostGIS running, but this .env password differs from the container's (copy .env from the main worktree)"
  fi
  if [[ "$(db_health)" == healthy ]]; then
    local count
    if count="$("$ATLAS_ROOT/scripts/worktree-db.sh" list --count)"; then
      if [[ "$count" == 0 ]]; then
        pass "Orphan worktree databases: 0"
      else
        warn "Orphan worktree databases: $count (scripts/worktree-db.sh list)"
      fi
    else
      warn "Orphan worktree database count unavailable"
    fi
  fi
}

echo "Atlas4X doctor ($ATLAS_ROOT)"
check_jq() {
  if command -v jq >/dev/null 2>&1; then
    pass "jq $(jq --version 2>/dev/null | sed 's/^jq-//') (used by site and release scripts)"
  else
    warn "jq not found: install it for site and release scripts (e.g. sudo apt install jq)"
  fi
}

check_java
check_maven_wrapper
check_jq
check_node
docker_ok=true
check_docker || docker_ok=false
check_ports
check_disk
check_cache_dir
check_setup
if [[ "$docker_ok" == true ]]; then
  check_db_password
fi

echo
if ((fails > 0)); then
  echo "doctor: $fails check(s) FAILED, $warns warning(s)"
  exit 1
fi
echo "doctor: all checks passed ($warns warning(s))"
