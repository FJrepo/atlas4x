#!/usr/bin/env bash
# Run the atlas CLI from anywhere in this worktree, with this worktree's database environment.
# Usage: scripts/atlas.sh <subcommand> [args…]   (build first: ./mvnw -B -DskipTests package)
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$root"
jar="${ATLAS_CLI_JAR:-atlas-cli/target/quarkus-app/quarkus-run.jar}"
if [[ ! -f "$jar" ]]; then
  echo "atlas: $jar not found; build first: ./mvnw -B -DskipTests package" >&2
  exit 1
fi
atlas_env="$(scripts/worktree-env.sh)" || exit 1
eval "$atlas_env"
: "${ATLAS_JDBC_URL:?worktree-env.sh did not set the JDBC URL}"
# ATLAS_JAVA_OPTS replaces the default JVM options. Split on whitespace without shell expansion.
read -r -a java_opts <<<"${ATLAS_JAVA_OPTS--Xmx2g}"
exec java "${java_opts[@]}" -jar "$jar" "$@"
